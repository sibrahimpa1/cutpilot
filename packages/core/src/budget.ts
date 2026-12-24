import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { config, projectDir } from "./config";
import { db, getNodeRuns, getProject, transaction } from "./db";
import { UserError } from "./errors";
import type { VisualsProvider } from "./providers/visuals";
import { Aspect, type Script } from "./types";

/*
 * Every paid media call goes through `paid`. It reserves the estimate against the project's cap before
 * the request leaves, records what the provider charged, and remembers the result, so an unchanged shot
 * is not bought twice and a restarted worker picks up a video job that is already running.
 */

type Scope = { projectId: string; fresh?: boolean; onSpend?: (usd: number, what: string) => void };
const scope = new AsyncLocalStorage<Scope>();
export const withBudget = <T>(s: Scope, fn: () => Promise<T>) => scope.run(s, fn);

export const callKey = (...parts: unknown[]) => createHash("sha1").update(JSON.stringify(parts)).digest("hex").slice(0, 20);

/** Rough prices for the estimate shown before a run. The provider's own figure replaces them afterwards. */
export const PRICES = { image: 0.07, voice: 0.02, music: 0.08, videoSecond: 0.15 };

const usd = (n: number) => `$${n.toFixed(2)}`;
const cap = (projectId: string) => getProject(projectId)?.budgetUsd ?? config.defaultBudgetUsd;

/** Money gone or promised. A call that never reported back counts at its estimate: it may have been billed. */
export function spentUsd(projectId: string): number {
  const r = db().prepare(`SELECT COALESCE(SUM(COALESCE(usd, estimate)),0) s FROM provider_calls WHERE project_id=? AND status<>'refused'`).get(projectId) as { s: number };
  return r.s;
}

type Row = { id: number; status: string; external_id: string | null; file: string | null };

/** The stored result of an identical earlier call, if its file is still there. */
export function cachedCall(projectId: string, key: string): string | null {
  const r = db().prepare(`SELECT file FROM provider_calls WHERE project_id=? AND key=? AND status='done' ORDER BY id DESC LIMIT 1`).get(projectId, key) as Row | undefined;
  return r?.file && existsSync(r.file) ? r.file : null;
}

export type PaidCall = {
  kind: "image" | "voice" | "music" | "video";
  model: string;
  /** Same key, same result: hash of everything that shapes it. Leave out when the result is not kept. */
  key?: string;
  estimate: number;
  what?: string;
  /** Where the result goes outside a project. Inside one, kept results get their own file that is never overwritten. */
  out: string;
  /** Write the result to `file` and return what it cost (null when the provider does not say). */
  run: (call: { file: string; externalId: string | null; submitted: (id: string) => void }) => Promise<number | null>;
};

export async function paid(c: PaidCall): Promise<{ file: string; cached: boolean }> {
  const s = scope.getStore();
  if (!s) {
    await c.run({ file: c.out, externalId: null, submitted: () => {} });
    return { file: c.out, cached: false };
  }
  const { projectId } = s;
  const what = c.what ?? c.kind;
  const row = transaction((): Row | string => {
    if (c.key && !s.fresh) {
      const file = cachedCall(projectId, c.key);
      if (file) return file;
    }
    if (c.key) {
      // Submitted earlier and never collected: it is paid for, so wait for it instead of ordering again.
      const running = db().prepare(`SELECT * FROM provider_calls WHERE project_id=? AND key=? AND status='submitted' ORDER BY id DESC LIMIT 1`).get(projectId, c.key) as Row | undefined;
      if (running) return running;
    }
    const spent = spentUsd(projectId);
    const limit = cap(projectId);
    if (spent + c.estimate > limit + 1e-9)
      throw new UserError(`Stopped before a paid call: ${usd(spent)} is spent or reserved, this ${what} needs about ${usd(c.estimate)}, and the cap is ${usd(limit)}. Raise the cap to continue.`, 402);
    return db()
      .prepare(`INSERT INTO provider_calls (project_id,kind,model,key,status,estimate,created_at,updated_at) VALUES (?,?,?,?,'started',?,?,?) RETURNING *`)
      .get(projectId, c.kind, c.model, c.key ?? "", c.estimate, Date.now(), Date.now()) as unknown as Row;
  });
  if (typeof row === "string") return { file: row, cached: true };
  const set = (cols: string, ...v: (string | number | null)[]) => db().prepare(`UPDATE provider_calls SET ${cols}, updated_at=? WHERE id=?`).run(...v, Date.now(), row.id);
  const file = c.key ? path.join(projectDir(projectId, "paid"), `${c.key}-${row.id}${path.extname(c.out)}`) : c.out;
  try {
    const charged = await c.run({ file, externalId: row.external_id, submitted: (id) => set(`status='submitted', external_id=?`, id) });
    const cost = charged ?? c.estimate;
    set(`status='done', usd=?, file=?`, cost, file);
    s.onSpend?.(cost, what);
    return { file, cached: false };
  } catch (e: any) {
    // Refused outright means not billed. Anything unclear keeps its reservation, and a running job stays collectable.
    if (e?.notBilled) set(`status='refused', usd=0`);
    else if (e?.failedJob) set(`status='failed'`);
    throw e;
  }
}

export type Budget = { capUsd: number; spentUsd: number; calls: { kind: string; model: string; status: string; usd: number; ts: number }[] };

export function getBudget(projectId: string): Budget {
  const calls = db().prepare(`SELECT kind,model,status,COALESCE(usd,estimate) usd,updated_at ts FROM provider_calls WHERE project_id=? ORDER BY id DESC LIMIT 50`).all(projectId) as Budget["calls"];
  return { capUsd: cap(projectId), spentUsd: spentUsd(projectId), calls };
}

export type Estimate = { totalUsd: number; shots: { shot: number; visual: string; seconds: number; usd: number; cached: boolean }[] };

/** What the visuals step would cost if it ran now. Shots that are already paid for count as free. */
export function estimateVisuals(projectId: string, visuals: VisualsProvider): Estimate | null {
  const p = getProject(projectId);
  if (!p) throw new UserError("Project not found", 404);
  const runs = getNodeRuns(projectId, "generate");
  const script = runs.script?.output as Script | undefined;
  if (!script) return null;
  const node = (type: string) => p.graphs.generate.nodes.find((n) => n.type === type)!;
  const voice: { audio: string | null; duration: number }[] = runs[node("voiceover").id]?.output?.scenes ?? [];
  const shots = shotRequests(script, voice);
  const aspect = Aspect.catch("9:16").parse(node("idea").params.aspect);
  const plan = visuals.plan?.(shots, aspect, shotOptions(script, node("visuals").params));
  const cost = (s: { key: string; estimate: number } | null) => (!s || cachedCall(projectId, s.key) ? 0 : s.estimate);
  const paidPer = visuals.id.startsWith("OpenAI") ? PRICES.image : 0;
  const rows = script.scenes.map((s, i) => {
    const step = plan?.[i];
    const usd = step ? cost(step.frame) + cost(step.video) : paidPer;
    return { shot: i + 1, visual: s.visual, seconds: Math.round(shots[i].seconds * 10) / 10, usd, cached: !!step && usd === 0 };
  });
  return { totalUsd: rows.reduce((s, r) => s + r.usd, 0), shots: rows };
}

/** Shots must cover the voice line (plus a beat) or the scripted duration. */
export const shotRequests = (script: Script, voice: { audio: string | null; duration: number }[]) =>
  script.scenes.map((s, i) => ({ visual: s.visual, seconds: voice[i]?.audio ? voice[i].duration + 0.6 : (s.duration ?? 5) }));

export const shotOptions = (script: Script, params: Record<string, any>) => ({
  subject: script.subject ?? "",
  look: script.look ?? "",
  resolution: String(params.resolution ?? "720p"),
  audio: params.nativeAudio !== false,
});
