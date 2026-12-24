import { cpSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { addProposal, db, workerLoop } from "@cutpilot/core";
import { requestHash } from "../../../packages/core/src/workflow/engine";
import * as draftRoute from "../../web/app/api/projects/[id]/draft/route";
import * as proposalRoute from "../../web/app/api/projects/[id]/proposals/[pid]/route";
import * as proposalsRoute from "../../web/app/api/projects/[id]/proposals/route";
import * as projectsRoute from "../../web/app/api/projects/route";
import * as stateRoute from "../../web/app/api/projects/[id]/state/route";
import * as transcriptRoute from "../../web/app/api/projects/[id]/transcript/route";
import * as projectRoute from "../../web/app/api/projects/[id]/route";
import { fitToLength, timelineDuration } from "@cutpilot/core/edit";
import data from "../snapshot/data.json";
import { createStandIn, type Snapshot } from "../src/standin";

/* The demo answers requests in the browser. Here the same requests go to it and to the real server, and the answers must match. */

const snap = data as unknown as Snapshot;
const MEDIA = path.join(process.env.DATA_DIR!, "media");
const P = "interview";
const own = snap.projects.find((p) => p.state.project.id === P)!;

const local = <T,>(o: T): T => JSON.parse(JSON.stringify(o).replaceAll('"media/', `"${MEDIA}/`));

/** Put the snapshot's project in a real database. */
function seed() {
  const { state } = local(own);
  const run = (sql: string, ...v: any[]) => db().prepare(sql).run(...v);
  run("DELETE FROM projects");
  const p = state.project;
  run("INSERT INTO projects (id,name,mode,brief,graphs,created_at,updated_at,budget_usd) VALUES (?,?,?,?,?,?,?,?)", P, p.name, p.mode, p.brief, JSON.stringify(p.graphs), p.createdAt, p.updatedAt, p.budgetUsd ?? null);
  for (const a of state.assets) {
    const words = own.words[a.id];
    run("INSERT INTO assets (id,project_id,kind,name,path,duration,width,height,has_audio,transcript,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)", a.id, P, a.kind, a.name, a.path, a.duration, a.width, a.height, a.hasAudio ? 1 : 0, words ? JSON.stringify({ provider: a.transcript!.provider, words }) : null, a.createdAt);
  }
  for (const s of local(own.steps)) run("INSERT INTO draft_steps (project_id,n,label,actor,timeline,ts) VALUES (?,?,?,?,?,?)", P, s.n, s.label, s.actor, JSON.stringify(s.timeline), s.ts);
  run("INSERT INTO drafts (project_id,rev,pos) VALUES (?,?,?)", P, state.draft!.rev, state.draft!.pos);
  for (const r of state.renders)
    run("INSERT INTO renders (id,project_id,version,label,mode,timeline,path,duration,width,height,size_bytes,created_at,request_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", r.id, P, r.version, r.label, r.mode, JSON.stringify(r.timeline), r.path, r.duration, r.width, r.height, r.sizeBytes, r.createdAt, requestHash(r.timeline));
  for (const q of state.proposals) addProposal({ projectId: P, request: q.request, planner: q.planner, note: q.note, items: q.items });
}

const routes: [RegExp, any][] = [
  [/^\/api\/projects\/(\w+)\/state$/, stateRoute],
  [/^\/api\/projects\/(\w+)\/draft$/, draftRoute],
  [/^\/api\/projects\/(\w+)\/proposals$/, proposalsRoute],
  [/^\/api\/projects\/(\w+)\/proposals\/(\w+)$/, proposalRoute],
  [/^\/api\/projects\/(\w+)\/transcript$/, transcriptRoute],
  [/^\/api\/projects\/(\w+)$/, projectRoute],
  [/^\/api\/projects$/, projectsRoute],
];
async function server(method: string, url: string, json?: unknown) {
  const [m, mod] = routes.map(([re, mod]) => [re.exec(url), mod] as const).find(([m]) => m)!;
  const res: Response = await mod[method](new Request(`http://localhost${url}`, { method, ...(json === undefined ? {} : { body: JSON.stringify(json) }) }), { params: Promise.resolve({ id: m![1]!, pid: m![2] }) });
  while (db().prepare("SELECT 1 FROM jobs WHERE status='queued'").get()) await workerLoop({ once: true }); // the demo answers at once
  return { status: res.status, body: await res.json() };
}

/** Leave out what may differ: generated ids, clock times, where files live, and which planner words the log uses. */
function plain(o: any): any {
  const ids = new Map<string, string>();
  const walk = (v: any, k = ""): any => {
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([k, x]) => x !== undefined && !["ts", "updatedAt", "createdAt", "startedAt", "finishedAt", "durationMs", "jobId"].includes(k)).map(([k, x]) => [k, walk(x, k)]));
    if (typeof v !== "string") return v;
    if (k === "id" && /^[0-9a-f]{8}$/.test(v)) return ids.get(v) ?? (ids.set(v, `id${ids.size}`), ids.get(v));
    return v.replaceAll(`${MEDIA}/`, "media/");
  };
  return walk(o);
}
/** The parts of the state that change while editing. */
const live = ({ body: s }: any) => plain({ name: s.project.name, draft: s.draft, current: s.current, proposals: s.proposals });

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

let demo: ReturnType<typeof createStandIn>;
beforeEach(() => {
  if (!existsSync(MEDIA)) cpSync(path.join(import.meta.dirname, "../snapshot/public/media"), MEDIA, { recursive: true });
  seed();
  demo = createStandIn(snap, memory());
});

type Get = (pick: (state: any) => any) => any;
/** Send one request to both and compare the answer and the state after it. The body may depend on the state. */
async function both(method: string, tail: string | ((g: Get) => string), json?: (g: Get) => unknown) {
  const url = `/api/projects/${P}`;
  const real = await server("GET", `${url}/state`);
  const fake = demo.request("GET", `${url}/state`);
  const send = (state: any): [string, string, unknown] => {
    const g: Get = (pick) => pick(state);
    return [method, url + (typeof tail === "string" ? tail : tail(g)), json?.(g)];
  };
  const a = await server(...send(real.body));
  const b = demo.request(...send(fake.body));
  expect(b.status).toBe(a.status);
  const answer = (r: any) => plain(r.body.job ? { type: r.body.job.type, payload: r.body.job.payload } : r.body);
  expect(answer(b)).toEqual(answer(a));
  expect(live(demo.request("GET", `${url}/state`))).toEqual(live(await server("GET", `${url}/state`)));
  return b;
}
const edit = (ops: (t: any) => unknown[], label?: string) => both("POST", "/draft", (g) => ({ rev: g((s) => s.draft.rev), ops: ops(g((s) => s.draft.timeline)), label }));
const go = (history: unknown) => both("POST", "/draft", (g) => ({ rev: g((s) => s.draft.rev), history }));

describe("the demo answers like the server", () => {
  it("starts from the same state", async () => {
    const url = `/api/projects/${P}/state`;
    expect(live(demo.request("GET", url))).toEqual(live(await server("GET", url)));
  });

  it("split, trim, move, remove, cut a word, fix a caption, lay a still over, undo and redo", async () => {
    await edit((t) => [{ op: "split_clip", id: t.clips[1].id, at: t.clips[1].in + 2 }]);
    await edit((t) => [{ op: "move_clip", index: 0, to: 2 }], "Moved clip 1");
    await edit((t) => [{ op: "delete_clips", ids: [t.clips[2].id] }]);
    await edit((t) => [{ op: "trim_to", id: t.clips[0].id, in: t.clips[0].in + 1, out: t.clips[0].out - 0.4 }]);
    await edit((t) => [{ op: "cut_range", clip: t.clips[1].id, from: t.clips[1].words[1].start, to: t.clips[1].words[2].end }]);
    await edit(() => [{ op: "remove_phrase", text: "remote team" }]);
    await edit((t) => [{ op: "add_cutaway", assetId: own.state.assets.at(-1)!.id, in: 0, out: 2, clip: t.clips[0].id, at: t.clips[0].in + 0.5 }]);
    await edit(() => [{ op: "add_title", text: "Hello", start: 1, end: 3 }]);
    await edit(() => [{ op: "replace_caption_text", find: "Friday", replace: "Thursday" }]);
    await edit(() => [{ op: "set_title", text: "Fewer meetings" }]);
    for (const h of ["undo", "undo", "redo", 0, "undo", 2]) await go(h);
    await edit(() => [{ op: "set_music_volume", volume: 0.3 }]);
    expect((await go("redo")).status).toBe(409);
    expect((await go(99)).status).toBe(409);
  });

  it("changes nothing, and says why, when a change does not apply", async () => {
    await edit(() => [{ op: "remove_phrase", text: "never said this" }]);
    await edit((t) => [{ op: "delete_clips", ids: t.clips.map((c: any) => c.id) }]);
  });

  it("refuses a change made on an outdated edit", async () => {
    await edit(() => [{ op: "set_loudness", lufs: -16 }]);
    const r = await both("POST", "/draft", () => ({ rev: 0, ops: [{ op: "remove_music" }] }));
    expect(r.status).toBe(409);
  });

  it("opens an older version", async () => {
    await both("POST", "/draft", (g) => ({ rev: g((s) => s.draft.rev), version: `${P}-v1` }));
    expect((await both("POST", "/draft", (g) => ({ rev: g((s) => s.draft.rev), version: "other-v1" }))).status).toBe(404);
  });

  it("asks for a change and applies part of it, then the rest", async () => {
    await both("POST", "/proposals", () => ({ instruction: "remove the second clip and turn the music down" }));
    const pid = (g: Get) => `/proposals/${g((s) => s.proposals[0].id)}`;
    const answer = (items?: number[]) => both("POST", pid, (g) => ({ action: "apply", rev: g((s) => s.draft.rev), items: items?.map((i) => g((s) => s.proposals[0].items[i].id)) }));
    await answer([1]);
    await answer();
    await both("POST", "/proposals", () => ({ instruction: "make me a sandwich" }));
    await both("POST", "/proposals", () => ({ instruction: "make it 15 seconds" }));
    await edit((t) => [{ op: "delete_clips", ids: [t.clips.at(-1).id] }]);
    await answer();
    await both("POST", pid, () => ({ action: "dismiss" }));
  });

  it("finds fillers and pauses, and handles a suggestion once", async () => {
    const { body } = await both("POST", "/proposals", () => ({ find: "cleanup" }));
    expect(body.proposal.items.length).toBeGreaterThan(0);
    await both("POST", "/proposals", () => ({ find: "cleanup" })); // pressed twice: still one suggestion
    await both("POST", (g) => `/proposals/${g((s) => s.proposals[0].id)}`, (g) => ({ action: "apply", rev: g((s) => s.draft.rev) }));
    const old = demo.request("POST", `/api/projects/${P}/proposals/${body.proposal.id}`, { action: "dismiss" });
    expect(old).toMatchObject({ status: 409, body: { error: "This suggestion was already handled." } });
  });

  it("fits the edit to a length, shorter and longer", async () => {
    const { body: words } = await both("GET", "/transcript", () => undefined);
    const assets = Object.fromEntries(own.state.assets.map((a) => [a.id, { kind: a.kind, path: a.path, duration: a.duration, words: words[a.id] }]));
    for (const seconds of [15, 45, 9]) {
      const ops = (g: Get) => {
        const s = g((x) => x);
        // Paths differ between the two, so each side gets its own.
        const of = Object.fromEntries(s.assets.map((a: any) => [a.id, { ...assets[a.id], path: a.path }]));
        return fitToLength(s.draft.timeline, seconds, { brief: s.project.brief, assets: of }).ops;
      };
      const { body } = await both("POST", "/draft", (g) => ({ rev: g((s) => s.draft.rev), ops: ops(g), label: `Fitted to ${seconds} s` }));
      expect(Math.abs(timelineDuration(body.timeline) - seconds)).toBeLessThan(3);
      expect(body.timeline.clips.at(-1).words.map((w: any) => w.text).join(" ")).toContain("try this for one month.");
    }
    await both("POST", "/proposals", () => ({ instruction: "make it 40 seconds" }));
  });

  it("renames the project, and lists it the same", async () => {
    await both("PATCH", "", () => ({ name: "  Fewer meetings " }));
    await both("POST", "/proposals", () => ({ find: "cleanup" }));
    const row = ({ body }: any) => (({ latest, ...r }) => ({ ...plain(r), latest: latest && { ...latest, thumb: null } }))(body.find((p: any) => p.id === P));
    expect(row(demo.request("GET", "/api/projects"))).toEqual(row(await server("GET", "/api/projects")));
  });

  it("frames a vertical cut on the speaker, close to where the worker finds them", async () => {
    const url = `/api/projects/${P}`;
    const ask = (s: any) => ({ rev: s.draft.rev, ops: [{ op: "set_aspect", aspect: "9:16" }] });
    demo.request("POST", `${url}/draft`, ask(demo.request("GET", `${url}/state`).body));
    await server("POST", `${url}/draft`, ask((await server("GET", `${url}/state`)).body));
    const a = (await server("GET", `${url}/state`)).body;
    const b = demo.request("GET", `${url}/state`).body;
    expect(b.current).toEqual(a.current);
    const { cropAt } = await import("@cutpilot/core/edit");
    const off: number[] = [];
    b.draft.timeline.clips.forEach((c: any, i: number) => {
      const real = a.draft.timeline.clips[i];
      for (let t = 0; t < c.out - c.in; t += 0.5) off.push(Math.abs(cropAt(c.crop, t) - cropAt(real.crop, t)));
    });
    // Of the frame width. A vertical frame shows 0.316 of it.
    expect(Math.max(...off)).toBeLessThan(0.08);
    expect(off.reduce((x, y) => x + y) / off.length).toBeLessThan(0.03);
  });
});

describe("the demo's own storage", () => {
  const url = `/api/projects/${P}`;
  const split = (d: typeof demo) => {
    const { draft } = d.request("GET", `${url}/state`).body;
    return d.request("POST", `${url}/draft`, { rev: draft.rev, ops: [{ op: "split_clip", id: draft.timeline.clips[0].id, at: draft.timeline.clips[0].in + 1 }] });
  };
  const clips = (d: typeof demo) => d.request("GET", `${url}/state`).body.draft.timeline.clips.length;

  it("survives a reload, refuses a second tab's outdated change, and resets", () => {
    const store = memory();
    const [one, two] = [createStandIn(snap, store), createStandIn(snap, store)];
    const n = clips(one);
    const rev = two.request("GET", `${url}/draft`).body.rev;
    split(one);
    expect(clips(createStandIn(snap, store))).toBe(n + 1);
    expect(two.request("POST", `${url}/draft`, { rev, history: "undo" }).status).toBe(409);
    one.reset();
    expect(clips(two)).toBe(n);
  });

  it("keeps working when the browser refuses storage, and ignores broken data", () => {
    const n = clips(demo);
    const full = createStandIn(snap, { getItem: () => null, setItem: () => { throw new Error("quota"); }, removeItem: () => {} });
    split(full);
    expect(clips(full)).toBe(n + 1);
    expect(clips(createStandIn(snap, { getItem: () => '{"madeAt":1,"saved":{}}', setItem: () => {}, removeItem: () => {} }))).toBe(n);
    expect(clips(createStandIn(snap, { getItem: () => "not json", setItem: () => {}, removeItem: () => {} }))).toBe(n);
  });

  it("says no to what needs the server", () => {
    expect(demo.request("POST", `${url}/render`, {}).status).toBe(501);
    expect(demo.request("GET", "/api/projects/none/state").status).toBe(404);
  });

  it("ships only files it has, and no local path", () => {
    const text = JSON.stringify(data);
    for (const [, f] of text.matchAll(/"(media\/[^"]+)"/g)) expect(existsSync(path.join(import.meta.dirname, "../snapshot/public", f)), f).toBe(true);
    expect(text).not.toMatch(/\/(Users|home|tmp|work)\//);
    expect(readFileSync(path.join(import.meta.dirname, "../index.html"), "utf8")).toContain("default-src 'none'");
  });
});
