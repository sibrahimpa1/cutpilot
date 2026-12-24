import type { Budget, Draft, Estimate, Job, Proposal } from "@cutpilot/core";
import {
  applyOps, bindPlan, CLEANUP, describeOp, findCleanup, itemStates, prepareTimeline, RevisionOp, samePlan, shiftCrop, Timeline, type Aspect, type CropKeyframe, type EditContext, type Word,
} from "@cutpilot/core/edit";
import { heuristicRevision } from "@cutpilot/core/rules";
import type { ProjectState } from "../../web/lib/types";

/*
 * Answers the app's requests in the browser, from a snapshot the real server made (snapshot.ts).
 * All editing is done by the shared core; only the bookkeeping is written again here, because the server
 * keeps it in SQLite. test/standin.test.ts sends the same requests to both and compares the answers.
 * Rendering, transcription and generated media need the server and are not here.
 */

type Step = Draft["steps"][number] & { timeline: Timeline };
type Saved = { name: string; updatedAt: number; rev: number; pos: number; steps: Step[]; proposals: Proposal[]; events: ProjectState["events"]; ask: Job | null };
export type SnapshotProject = {
  state: ProjectState;
  row: any;
  budget: Budget & { estimate: Estimate | null };
  steps: Step[];
  words: Record<string, Word[]>;
  /** Where the subject is over a whole source file, for narrow formats. */
  tracks: Record<string, CropKeyframe[]>;
};
export type Snapshot = { madeAt: number; stills: { every: number; count: number }; providers: unknown; projects: SnapshotProject[] };
export type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Reply = { status: number; body: any };

class Refusal extends Error {
  constructor(message: string, public status = 400, public extra: object = {}) {
    super(message);
  }
}

const MAX_STEPS = 60;
const STALE = "The edit changed in the meantime. Check it and try again.";
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const newId = () => Math.random().toString(16).slice(2, 10);

export function createStandIn(snap: Snapshot, store: Store, base = "/") {
  const prefix = "cutpilot-demo:";
  const memory = new Map<string, string>(); // when the browser refuses storage

  const project = (id: string) => {
    const p = snap.projects.find((x) => x.state.project.id === id);
    if (!p) throw new Refusal("Project not found", 404);
    return p;
  };
  const fresh = (p: SnapshotProject): Saved => ({
    name: p.state.project.name,
    updatedAt: p.state.project.updatedAt,
    rev: p.state.draft!.rev,
    pos: p.state.draft!.pos,
    steps: p.steps,
    proposals: p.state.proposals,
    events: p.state.events,
    ask: null,
  });
  // Read on every request: another tab may have changed it.
  const load = (p: SnapshotProject): Saved => {
    const key = prefix + p.state.project.id;
    let raw: string | null = memory.get(key) ?? null;
    try {
      raw ??= store.getItem(key);
      const s = raw && JSON.parse(raw);
      if (s?.madeAt === snap.madeAt && Timeline.safeParse(s.saved.steps.find((x: Step) => x.n === s.saved.pos)?.timeline).success) return s.saved;
    } catch {}
    return structuredClone(fresh(p));
  };
  const save = (p: SnapshotProject, saved: Saved) => {
    const key = prefix + p.state.project.id;
    const text = JSON.stringify({ madeAt: snap.madeAt, saved });
    try {
      store.setItem(key, text);
      memory.delete(key);
    } catch {
      memory.set(key, text);
    }
  };

  const context = (p: SnapshotProject): EditContext => ({ brief: p.state.project.brief, assets: Object.fromEntries(p.state.assets.map((a) => [a.id, { kind: a.kind, path: a.path, duration: a.duration, words: p.words[a.id] }])) });
  const draftOf = (s: Saved): Draft => ({ rev: s.rev, pos: s.pos, timeline: s.steps.find((x) => x.n === s.pos)!.timeline, steps: s.steps.map(({ timeline, ...x }) => x) });
  const log = (s: Saved, projectId: string, e: { actor: "user" | "ai"; tool: string; action: string; detail: string; durationMs: number | null }) => {
    s.events = [...s.events, { ...e, id: (s.events.at(-1)?.id ?? 0) + 1, projectId, ts: Date.now() } as Saved["events"][number]].slice(-300);
  };
  const push = (s: Saved, label: string, timeline: Timeline) => {
    s.steps = s.steps.filter((x) => x.n <= s.pos && x.n > s.pos - MAX_STEPS);
    s.steps.push({ n: ++s.pos, label: label.slice(0, 200), actor: "user", ts: Date.now(), timeline: prepareTimeline(timeline) });
  };
  const current = (s: Saved, rev: number) => {
    if (rev !== s.rev) throw new Refusal(STALE, 409, { draft: draftOf(s) });
    return draftOf(s);
  };

  function edit(p: SnapshotProject, s: Saved, rev: number, ops: RevisionOp[], label?: string): Draft {
    const d = current(s, rev);
    const r = applyOps(d.timeline, ops, context(p));
    if (same(r.timeline, d.timeline)) return { ...d, notes: r.notes };
    if (!Timeline.safeParse(r.timeline).success) throw new Refusal("That change would leave the edit in a broken state.");
    const text = label ?? ops.map(describeOp).join(", ");
    push(s, text, r.timeline);
    log(s, p.state.project.id, { actor: "user", tool: "Editor", action: "Edit", detail: text, durationMs: null });
    s.rev++;
    return { ...draftOf(s), ...(r.notes.length ? { notes: r.notes } : {}) };
  }
  /** The server lets a worker track the subject. Here the track of the whole file is known, so each clip takes its part. */
  function frame(p: SnapshotProject, s: Saved) {
    const t = s.steps.find((x) => x.n === s.pos)!.timeline;
    if (t.aspect === "16:9") return;
    for (const c of t.clips) if (c.kind === "video" && !c.crop && c.cx == null && c.assetId && p.tracks[c.assetId]) c.crop = shiftCrop(p.tracks[c.assetId], c.in, c.out - c.in);
  }
  function draft(p: SnapshotProject, s: Saved, b: any): Draft {
    let d: Draft;
    if (b.ops) {
      const ops = RevisionOp.array().safeParse(b.ops);
      if (!ops.success) throw new Refusal(`ops: ${ops.error.issues[0].message}`);
      d = edit(p, s, b.rev, ops.data, b.label);
    }
    else if (b.history != null) {
      d = current(s, b.rev);
      const n = b.history === "undo" ? s.pos - 1 : b.history === "redo" ? s.pos + 1 : b.history;
      if (!s.steps.some((x) => x.n === n)) throw new Refusal(b.history === "undo" ? "Nothing to undo." : b.history === "redo" ? "Nothing to redo." : "That step no longer exists.", 409);
      s.pos = n;
      s.rev++;
    } else {
      const r = p.state.renders.find((x) => x.id === b.version);
      if (!r) throw new Refusal("Version not found in this project", 404);
      current(s, b.rev);
      push(s, `Opened version ${r.version}`, structuredClone(r.timeline));
      s.rev++;
    }
    frame(p, s);
    return { ...draftOf(s), ...(b.ops && d!.notes?.length ? { notes: d!.notes } : {}) };
  }

  const propose = (s: Saved, projectId: string, request: string, note: string | null, items: Proposal["items"]) => {
    const made: Proposal = { id: newId(), projectId, request, planner: "rules", note, items, applied: [], status: "open", createdAt: Date.now() };
    s.proposals = [made, ...s.proposals];
    return made;
  };
  function ask(p: SnapshotProject, s: Saved, instruction: string): Job {
    const projectId = p.state.project.id;
    const text = instruction.trim();
    if (!text) throw new Refusal("instruction: Too small: expected string to have >=1 characters");
    const at = Date.now();
    const job = { id: newId(), projectId, type: "propose", payload: { instruction: text }, status: "done", progress: 1, message: null, error: null, createdAt: at, startedAt: at, finishedAt: at } as unknown as Job;
    log(s, projectId, { actor: "user", tool: "Chat", action: "Asked for a change", detail: text, durationMs: null });
    const t = draftOf(s).timeline;
    const plan = heuristicRevision(text, t);
    const { items, notes } = bindPlan(t, plan.ops, context(p));
    if (items.length) {
      propose(s, projectId, text, [...(plan.missed ?? []), ...notes].join(" ") || null, items);
      log(s, projectId, { actor: "ai", tool: "heuristic", action: "Suggested changes", detail: items.map((i) => i.label).join("; "), durationMs: Date.now() - at });
      job.message = `${items.length} change${items.length === 1 ? "" : "s"} to review`;
    } else Object.assign(job, { status: "error", message: "Failed", error: notes[0] || plan.missed?.join(" ") || plan.explanation || "Nothing to change." });
    s.ask = job;
    return job;
  }
  function answer(p: SnapshotProject, s: Saved, pid: string, b: any) {
    const x = s.proposals.find((q) => q.id === pid);
    if (b.action === "dismiss") {
      if (x?.status !== "open") throw new Refusal("This suggestion was already handled.", 409);
      x.status = "dismissed";
      return { ok: true };
    }
    if (!x) throw new Refusal("Suggestion not found", 404);
    if (x.status !== "open") throw new Refusal("This suggestion was already handled.", 409);
    const chosen = x.items.filter((i) => !x.applied.includes(i.id) && (!b.items || b.items.includes(i.id)));
    if (!chosen.length) throw new Refusal("Pick at least one change.");
    const d = current(s, b.rev);
    itemStates(d.timeline, chosen, context(p)).forEach((q, k) => {
      if (q.state === "gone") throw new Refusal(`"${chosen[k].label}" no longer applies: ${q.message}`, 409);
    });
    const next = edit(p, s, b.rev, chosen.flatMap((i) => i.ops), chosen.length === 1 ? chosen[0].label : `${x.request.slice(0, 80)} (${chosen.length} changes)`);
    x.applied = [...x.applied, ...chosen.map((i) => i.id)];
    if (x.applied.length === x.items.length) x.status = "applied";
    return next;
  }

  /** What makes two edits the same video. Tracked framing follows from the rest. */
  const content = (t: Timeline, aspect: Aspect) => {
    const p = prepareTimeline({ ...t, aspect });
    const sorted = (o: any): any => (Array.isArray(o) ? o.map(sorted) : o && typeof o === "object" ? Object.fromEntries(Object.keys(o).sort().filter((k) => k !== "crop").map((k) => [k, sorted(o[k])])) : o);
    return JSON.stringify(sorted(p));
  };
  /** Files are stored relative to the page's folder. */
  const urls = (o: any): any => {
    if (Array.isArray(o)) return o.map(urls);
    if (!o || typeof o !== "object") return o;
    return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "string" && /(^url|Url|^thumb)$/.test(k) && v.startsWith("media/") ? base + v : urls(v)]));
  };
  function state(p: SnapshotProject, s: Saved): ProjectState {
    const d = draftOf(s);
    const made = p.state.renders.map((r) => ({ id: r.id, is: content(r.timeline, r.timeline.aspect) }));
    return {
      ...urls(p.state),
      project: { ...p.state.project, name: s.name, updatedAt: s.updatedAt },
      jobs: s.ask ? [s.ask] : [],
      draft: d,
      current: Object.fromEntries((["16:9", "9:16", "1:1"] as Aspect[]).map((a) => [a, made.find((m) => m.is === content(d.timeline, a))?.id ?? null])) as ProjectState["current"],
      proposals: s.proposals.slice(0, 20).filter((x) => x.status === "open"),
      events: s.events,
    };
  }

  function route(method: string, url: string, b: any): Reply {
    const [, , head, id, tail, pid] = url.split("?")[0].split("/");
    const ok = (body: unknown, status = 200) => ({ status, body });
    if (head === "providers") return ok(snap.providers);
    if (head !== "projects") throw new Refusal("The demo has no server for this.", 501);
    if (!id && method === "GET") {
      return ok(snap.projects.map((p) => (({ name, updatedAt, proposals }) => ({ ...urls(p.row), name, updatedAt, suggestions: proposals.slice(0, 20).filter((x) => x.status === "open").length }))(load(p))).sort((x, y) => y.updatedAt - x.updatedAt));
    }
    const p = project(id);
    const s = load(p);
    if (method === "GET") {
      if (tail === "state") return ok(state(p, s));
      if (tail === "draft") return ok(draftOf(s));
      if (tail === "transcript") return ok(p.words);
      if (tail === "budget") return ok(p.budget);
    }
    const write = (body: unknown, status = 200) => {
      s.updatedAt = Date.now();
      save(p, s);
      return ok(body, status);
    };
    if (method === "PATCH" && !tail && typeof b.name === "string" && b.name.trim()) {
      s.name = b.name.trim().slice(0, 120);
      return write({ ok: true });
    }
    if (method === "POST" && tail === "draft") return write(draft(p, s, b));
    if (method === "POST" && tail === "proposals" && pid) return write(answer(p, s, pid, b));
    if (method === "POST" && tail === "proposals" && b.find === "cleanup") {
      const items = findCleanup(draftOf(s).timeline);
      const open = s.proposals.slice(0, 20).filter((x) => x.status === "open" && x.request === CLEANUP);
      const known = items.length ? open.find((x) => !x.applied.length && samePlan(x.items, items)) : undefined;
      for (const x of open) if (x !== known) x.status = "dismissed";
      const proposal = known ?? (items.length ? propose(s, id, CLEANUP, null, items) : null);
      return write({ proposal }, proposal ? 201 : 200);
    }
    if (method === "POST" && tail === "proposals") return write({ job: ask(p, s, String(b.instruction ?? "")) }, 202);
    throw new Refusal("The demo has no server for this.", 501);
  }

  return {
    first: snap.projects[0].state.project.id,
    request(method: string, url: string, json?: unknown): Reply {
      try {
        // As over the wire: nothing the caller holds is shared with what is stored.
        const r = route(method, url, json === undefined ? {} : JSON.parse(JSON.stringify(json)));
        return { status: r.status, body: JSON.parse(JSON.stringify(r.body)) };
      } catch (e) {
        if (e instanceof Refusal) return { status: e.status, body: { error: e.message, ...e.extra } };
        console.error(e);
        return { status: 500, body: { error: "Something went wrong." } };
      }
    },
    reset() {
      memory.clear();
      for (const p of snap.projects) {
        try {
          store.removeItem(prefix + p.state.project.id);
        } catch {}
      }
    },
  };
}
