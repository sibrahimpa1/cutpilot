/*
 * Makes the demo's data by running the real app: the same routes, worker and FFmpeg renders, with offline services.
 * Everything in snapshot/ comes from here. Needs FFmpeg and espeak-ng:  scripts/demo-snapshot.sh
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const data = mkdtempSync(path.join(os.tmpdir(), "cutpilot-snapshot-"));
Object.assign(process.env, { DATA_DIR: data, DB_PATH: path.join(data, "app.db"), LLM_PROVIDER: "heuristic", VISUALS_PROVIDER: "placeholder", TTS_PROVIDER: "espeak-ng", STT_PROVIDER: "none" });
for (const k of ["ANTHROPIC_API_KEY", "OPENROUTER_API_KEY", "OPENAI_API_KEY", "ELEVENLABS_API_KEY", "PEXELS_API_KEY", "CUTPILOT_TOKEN"]) process.env[k] = "";

const core = await import("@cutpilot/core");
const { trackSubject } = await import("../../packages/core/src/media/tracking");
const { measureFile } = await import("../../packages/core/src/media/measure");
const route = {
  projects: await import("../web/app/api/projects/route"),
  demo: await import("../web/app/api/projects/demo/route"),
  state: await import("../web/app/api/projects/[id]/state/route"),
  draft: await import("../web/app/api/projects/[id]/draft/route"),
  proposals: await import("../web/app/api/projects/[id]/proposals/route"),
  render: await import("../web/app/api/projects/[id]/render/route"),
  run: await import("../web/app/api/projects/[id]/run/route"),
  budget: await import("../web/app/api/projects/[id]/budget/route"),
  providers: await import("../web/app/api/providers/route"),
};
const call = async (handler: any, id?: string, json?: unknown) => {
  const res: Response = await handler(new Request("http://localhost/", json === undefined ? {} : { method: "POST", body: JSON.stringify(json) }), { params: Promise.resolve({ id }) });
  const body = await res.json();
  if (!res.ok) throw new Error(`${res.status} ${JSON.stringify(body)}`);
  return body;
};
const ff = (...args: string[]) => execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-y", ...args]);
/** Let the worker finish everything that is queued. */
const work = async (id: string) => {
  while (core.listJobs(id, 50).some((j) => j.status === "queued")) await core.workerLoop({ once: true });
  const bad = core.listJobs(id, 50).find((j) => j.status === "error");
  if (bad) throw new Error(bad.error!);
};
const LIGHT = ["-c:v", "libx264", "-preset", "veryslow", "-pix_fmt", "yuv420p", "-movflags", "+faststart"];

// Lighter footage, made before the project exists, so every number in the demo describes the file that is served.
const footage = await core.makeDemoFootage();
ff("-i", footage.video, "-vf", "hqdn3d=6:6:9:9,scale=1280:-2", "-g", "30", "-crf", "28", ...LIGHT, "-c:a", "aac", "-ac", "1", "-b:a", "80k", `${footage.video}.light.mp4`);
renameSync(`${footage.video}.light.mp4`, footage.video);

const interview: string = (await call(route.demo.POST, undefined, {})).id;
await work(interview);
const edit = async (body: object) => call(route.draft.POST, interview, { rev: core.getDraft(interview)!.rev, ...body });
const assets = core.listAssets(interview);
const clipSaying = (text: string) => {
  const { clips } = core.getDraft(interview)!.timeline;
  const found = clips.find((c) => c.words.map((w) => w.text).join(" ").includes(text));
  if (!found) throw new Error(`No clip says "${text}":\n${clips.map((c) => c.words.map((w) => w.text).join(" ")).join("\n")}`);
  return found;
};
await edit({ ops: [{ op: "delete_clips", ids: [clipSaying("meeting for everything").id] }], label: "Removed clip 2" });
const doc = clipSaying("one page doc");
await edit({ ops: [{ op: "add_cutaway", assetId: assets.find((a) => a.name.startsWith("decision"))!.id, in: 0, out: 2.6, clip: doc.id, at: doc.in + 1 }], label: "Cutaway decision-doc.png" });
await edit({ ops: [{ op: "set_loudness", lufs: -14 }] });
await call(route.render.POST, interview, { rev: core.getDraft(interview)!.rev, formats: ["16:9", "9:16"] });
await work(interview);
await call(route.proposals.POST, interview, { instruction: "Make it 18 seconds and turn the music down" });
await work(interview);

const plants: string = (await call(route.projects.POST, undefined, { mode: "generate", name: "Desk plants", brief: "Three habits that keep desk plants alive. Water less than you think. Turn the pot every week. Repot in spring." })).id;
await call(route.run.POST, plants, { mode: "generate" });
await work(plants);

/* -------------------------------- files -------------------------------- */

const out = path.join(import.meta.dirname, "snapshot");
rmSync(out, { recursive: true, force: true });
mkdirSync(path.join(out, "public/media"), { recursive: true });
const pub = (p: string) => path.join(out, "public", p);
const served = new Map<string, string>();
const sizes = new Map<string, number>();
/** Put a file in the demo and return the address it gets there. */
function serve(file: string): string {
  if (served.has(file)) return served.get(file)!;
  const ext = path.extname(file);
  const stem = path.basename(file, ext).replace(/^[0-9a-f]{8}_/, "").replace(/[^\w-]+/g, "-");
  const wav = ext === ".wav";
  let to = "";
  for (let n = 0; !to || existsSync(pub(to)); n++) to = `media/${stem}${n ? `-${n}` : ""}${wav ? ".m4a" : ext}`;
  if (ext === ".mp4" && !file.includes("/assets/")) ff("-i", file, "-crf", "30", ...LIGHT, "-c:a", "copy", pub(to));
  else if (wav) ff("-i", file, "-c:a", "aac", "-ac", "1", "-b:a", "72k", "-movflags", "+faststart", pub(to));
  else writeFileSync(pub(to), readFileSync(file));
  served.set(file, to);
  sizes.set(to, statSync(pub(to)).size);
  return to;
}
/** Swap every path of this computer, and every media address of the server, for the demo's own. */
function relocate(o: any): any {
  if (Array.isArray(o)) return o.map(relocate);
  if (o && typeof o === "object") return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, relocate(v)]));
  if (typeof o !== "string") return o;
  const file = o.startsWith("/api/files?path=") ? decodeURIComponent(o.slice(16)) : o;
  if (file.startsWith(data) && existsSync(file) && statSync(file).isFile()) return serve(file);
  return o;
}
const names: Record<string, string> = { [interview]: "interview", [plants]: "desk-plants" };
const rename = (o: unknown) => JSON.parse(Object.entries(names).reduce((s, [from, to]) => s.replaceAll(from, to), JSON.stringify(o)));

const rows: any[] = await call(route.projects.GET);
const EVERY = 2;
let count = 0;
const projects = [];
for (const id of [interview, plants]) {
  const state = relocate(await call(route.state.GET, id));
  for (const r of state.renders) Object.assign(r, { measurement: await measureFile(pub(r.path)), sizeBytes: sizes.get(r.path) });
  const steps = core.db().prepare("SELECT n,label,actor,ts,timeline FROM draft_steps WHERE project_id=? ORDER BY n").all(id).map((s: any) => ({ ...s, timeline: relocate(JSON.parse(s.timeline)) }));
  const own = core.listAssets(id);
  const tracks: Record<string, unknown> = {};
  for (const a of own.filter((a) => a.kind === "video")) {
    tracks[a.id] = await trackSubject(a.path, 0, a.duration!);
    const stem = pub(serve(a.path)).replace(/\.\w+$/, "");
    mkdirSync(stem);
    count = Math.floor(a.duration! / EVERY);
    for (let n = 0; n < count; n++) await core.extractFrame(a.path, n * EVERY, `${stem}/${n}.jpg`, 180);
  }
  const heard = new Set([...own.filter((a) => a.hasAudio).map((a) => a.path), ...core.listRenders(id).flatMap((r) => r.timeline.clips.map((c) => c.audioSrc ?? ""))].filter(Boolean));
  for (const f of heard) writeFileSync(pub(serve(f)).replace(/\.\w+$/, ".peaks"), await core.audioPeaks(f));
  projects.push({
    state: { ...state, jobs: [], worker: true },
    row: relocate(rows.find((r) => r.id === id)),
    budget: await call(route.budget.GET, id),
    steps,
    words: Object.fromEntries(own.filter((a) => a.transcript).map((a) => [a.id, a.transcript!.words])),
    tracks,
  });
}
const snapshot = rename({ madeAt: Date.now(), stills: { every: EVERY, count }, providers: await call(route.providers.GET), projects });
const text = JSON.stringify(snapshot);
if (text.includes(data) || /\/(Users|home|root|work)\//.test(text)) throw new Error("A local path is left in the snapshot.");
writeFileSync(path.join(out, "data.json"), `${text}\n`);
rmSync(data, { recursive: true, force: true });
console.log([...sizes].map(([f, s]) => `${(s / 1024).toFixed(0).padStart(6)} KB  ${f}`).join("\n"), `\n${(text.length / 1024).toFixed(0)} KB data.json`);
process.exit(0);
