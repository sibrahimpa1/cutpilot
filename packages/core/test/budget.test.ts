import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callKey, estimateVisuals, getBudget, paid, spentUsd, withBudget } from "../src/budget";
import { createProject, resetDbForTests, updateProject, upsertNodeRun } from "../src/db";
import { ffmpeg } from "../src/media/ffmpeg";
import { commandExists } from "../src/providers/speech";
import { openrouterVisuals, planShots } from "../src/providers/visuals";

/* No network here: every request goes to a stand-in for the provider. */

let id: string;
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "cutpilot-budget-"));
  process.env.DATA_DIR = dir;
  resetDbForTests(path.join(dir, "t.db"));
  id = createProject({ name: "p", mode: "generate" }).id;
});
afterEach(() => vi.unstubAllGlobals());

const buy = (key: string, estimate: number, over: Partial<Parameters<typeof paid>[0]> = {}) =>
  paid({ kind: "image", model: "m", key, estimate, out: path.join(dir, "x.jpg"), run: async ({ file }) => (writeFileSync(file, key), estimate / 2), ...over });
const inProject = <T>(fn: () => Promise<T>, fresh = false) => withBudget({ projectId: id, fresh }, fn);

describe("spending cap", () => {
  it("stops before the call that would go over", async () => {
    updateProject(id, { budgetUsd: 1 });
    await inProject(() => buy("a", 0.8)); // charged 0.40
    const run = vi.fn();
    await expect(inProject(() => buy("b", 0.7, { run }))).rejects.toThrow(/\$0\.40 is spent.*about \$0\.70.*cap is \$1\.00/);
    expect(run).not.toHaveBeenCalled();
    updateProject(id, { budgetUsd: 2 });
    await inProject(() => buy("b", 0.7));
    expect(spentUsd(id)).toBeCloseTo(0.75);
  });

  it("counts calls that are still out, so parallel shots cannot slip past together", async () => {
    updateProject(id, { budgetUsd: 1 });
    const r = await inProject(() => Promise.allSettled(["a", "b", "c"].map((k) => buy(k, 0.4))));
    expect(r.map((x) => x.status)).toEqual(["fulfilled", "fulfilled", "rejected"]);
  });

  it("frees the money of a refused request, not of one that broke halfway", async () => {
    const fail = (extra: object) => ({ run: async () => { throw Object.assign(new Error("x"), extra); } });
    await expect(inProject(() => buy("a", 1, fail({ notBilled: true })))).rejects.toThrow();
    expect(spentUsd(id)).toBe(0);
    await expect(inProject(() => buy("a", 1, fail({})))).rejects.toThrow();
    expect(spentUsd(id)).toBe(1);
  });

  it("does not buy the same thing twice, unless asked for a fresh one", async () => {
    const first = await inProject(() => buy("a", 0.2));
    const second = await inProject(() => buy("a", 0.2));
    expect(second).toEqual({ file: first.file, cached: true });
    const fresh = await inProject(() => buy("a", 0.2), true);
    expect(fresh.file).not.toBe(first.file); // older versions keep pointing at the old file
    expect(getBudget(id).calls).toHaveLength(2);
  });
});

describe("shot plan", () => {
  const shots = [{ visual: "a harbour at dawn", seconds: 5 }, { visual: "a net being pulled in", seconds: 3 }, { visual: "gulls", seconds: 7 }];
  const o = { subject: "a red fishing boat", look: "", resolution: "720p", audio: true };
  it("re-keys only the shot that changed", () => {
    const a = planShots(shots, "16:9", "video", o);
    const b = planShots(shots.map((s, i) => (i === 1 ? { ...s, visual: "a rope" } : s)), "16:9", "video", o);
    expect(a.map((s, i) => s.video!.key === b[i].video!.key)).toEqual([true, false, true]);
    // The first frame is the reference for all others.
    const c = planShots([{ ...shots[0], visual: "a pier" }, ...shots.slice(1)], "16:9", "video", o);
    expect(a.some((s, i) => s.frame.key === c[i].frame.key)).toBe(false);
    expect(a.map((s) => s.video!.estimate)).toEqual([6, 4, 8].map((s) => expect.closeTo(s * 0.15)));
  });

  it("estimates a run and counts bought shots as free", async () => {
    const v = openrouterVisuals("k", "image");
    expect(estimateVisuals(id, v)).toBeNull();
    upsertNodeRun(id, "generate", "script", { status: "done", output: { title: "", subject: o.subject, look: "", musicPrompt: "", scenes: shots.map((s) => ({ narration: "", visual: s.visual, onScreen: "", duration: s.seconds })) } });
    expect(estimateVisuals(id, v)!.totalUsd).toBeCloseTo(0.21);
    const key = planShots(shots, "9:16", "image", o)[0].frame.key;
    await inProject(() => buy(key, 0.07));
    const e = estimateVisuals(id, v)!;
    expect(e.totalUsd).toBeCloseTo(0.14);
    expect(e.shots.map((s) => s.cached)).toEqual([true, false, false]);
  });
});

describe.skipIf(!commandExists("ffmpeg"))("video jobs", () => {
  it("collects a job that was already running instead of ordering it again", async () => {
    const jpg = path.join(dir, "f.png");
    const mp4 = path.join(dir, "v.mp4");
    await ffmpeg(["-f", "lavfi", "-i", "color=c=gray:s=64x36", "-frames:v", "1", jpg]);
    await ffmpeg(["-f", "lavfi", "-t", "1", "-i", "testsrc=s=64x36", "-pix_fmt", "yuv420p", mp4]);
    const orders: string[] = [];
    let down = true;
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      const post = init?.method === "POST";
      if (u.endsWith("/images")) return orders.push("image"), Response.json({ data: [{ b64_json: readFileSync(jpg).toString("base64") }], usage: { cost: 0.05 } });
      if (u.endsWith("/videos/models")) return Response.json({ data: [] });
      if (u.endsWith("/videos") && post) return orders.push("video"), Response.json({ id: `job${orders.length}` });
      if (u.includes("/content")) return new Response(readFileSync(mp4));
      if (/\/videos\/job\d+$/.test(u)) {
        if (down) throw new Error("the worker went away");
        return Response.json({ status: "completed", usage: { cost: 0.6 } });
      }
      throw new Error(`Unexpected request ${u}`);
    });
    const v = openrouterVisuals("test-key", "video");
    const stop = new AbortController();
    const go = (signal?: AbortSignal) => inProject(() => v.getAll!([{ visual: "a harbour", seconds: 4 }], "16:9", dir, { subject: "", look: "", resolution: "720p", audio: true, signal, pollMs: 5 }));
    setTimeout(() => stop.abort(), 150); // the worker is shut down while the video is being made
    await expect(go(stop.signal)).rejects.toThrow();
    expect(orders).toEqual(["image", "video"]);
    down = false;
    const [shot] = await go();
    expect(shot.kind).toBe("video");
    expect(orders).toEqual(["image", "video"]); // nothing new was ordered
    expect(spentUsd(id)).toBeCloseTo(0.65);
    await go();
    expect(orders).toHaveLength(2);
  });
});

it("keys depend on every part", () => expect(callKey("a", 1)).not.toBe(callKey("a", 2)));
