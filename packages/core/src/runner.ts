import {
  claimNextJob,
  getJob,
  getProject,
  getRender,
  getRenderByJob,
  listRenders,
  logEvent,
  heartbeat,
  releaseJob,
  setMeasurement,
  updateJob,
  workerSeen,
  type Job,
} from "./db";
import { addProposal, editContext, fillFraming, getDraft, adoptRender } from "./draft";
import { prepareTimeline } from "./edit/anchors";
import { bindPlan } from "./edit/plan";
import { UserError } from "./errors";
import { measureFile } from "./media/measure";
import { CancelledError } from "./media/ffmpeg";
import { resolveProviders, type Providers } from "./providers";
import { applyOps, describeOp } from "./revise";
import { RevisionOp, type Aspect, type Mode, type Timeline } from "./types";
import { alreadyRendered, renderVersion, runWorkflow } from "./workflow/engine";
import { reframeTimeline } from "./workflow/nodes";

export type RevisePayload = { instruction?: string; ops?: RevisionOp[]; baseRenderId?: string };
/** A delivery is rendered from the edit as it was when it was ordered. Later edits do not leak into it. */
export type RenderPayload = { timeline: Timeline; aspect: Aspect; label?: string };
export type RunPayload = { mode?: Mode; fromNodeId?: string; onlyNodeId?: string; force?: boolean };

/** Run a claimed job. `stop` aborts it and puts it back in the queue (worker shutdown). */
export async function executeJob(job: Job, providers: Providers = resolveProviders(), stop?: AbortSignal) {
  const ctrl = new AbortController();
  const onStop = () => ctrl.abort();
  stop?.addEventListener("abort", onStop, { once: true });
  // Renew the lease and pick up cancel requests from the UI / MCP.
  let lost = false;
  const poll = setInterval(() => {
    const h = heartbeat(job);
    lost ||= h.lost;
    if (h.lost || h.cancelRequested) ctrl.abort();
  }, 700);
  let lastWrite = 0;
  const progress = (p: number, message: string) => {
    const t = Date.now();
    if (t - lastWrite < 250 && p < 1) return; // keep SQLite writes cheap
    lastWrite = t;
    updateJob(job.id, { progress: Math.min(0.999, p), message }, job.owner);
  };
  try {
    if (job.type === "run_workflow") {
      const p = job.payload as RunPayload;
      const project = getProject(job.projectId)!;
      const mode = p.mode ?? project.mode;
      const { render } = await runWorkflow(job.projectId, mode, p, providers, { signal: ctrl.signal, progress, jobId: job.id });
      updateJob(job.id, { status: "done", progress: 1, message: render ? `Rendered v${render.version}` : "Everything was up to date" }, job.owner);
    } else if (job.type === "revise") {
      const render = await revise(job.projectId, job.payload as RevisePayload, providers, ctrl.signal, progress, job.id);
      updateJob(job.id, { status: "done", progress: 1, message: `Rendered v${render.version}` }, job.owner);
    } else if (job.type === "render") {
      const { render, reused } = await deliver(job.projectId, job.payload as RenderPayload, ctrl.signal, progress, job.id);
      updateJob(job.id, { status: "done", progress: 1, message: reused ? `Same as v${render.version}, reused` : `Rendered v${render.version}` }, job.owner);
    } else if (job.type === "propose") {
      const p = await propose(job.projectId, String(job.payload.instruction ?? ""), providers, progress, job.id);
      updateJob(job.id, { status: "done", progress: 1, message: `${p.items.length} change${p.items.length === 1 ? "" : "s"} to review` }, job.owner);
    } else if (job.type === "frame") {
      const d = getDraft(job.projectId);
      if (d) {
        const { timeline } = await reframeTimeline(d.timeline, "track", ctrl.signal, (i, n) => progress(i / n, `Tracking the subject, clip ${i + 1} of ${n}`), true);
        fillFraming(job.projectId, timeline);
      }
      updateJob(job.id, { status: "done", progress: 1, message: "Framing tracked" }, job.owner);
    } else if (job.type === "measure") {
      const r = getRender(String(job.payload.renderId));
      if (!r || r.projectId !== job.projectId) throw new UserError("Version not found in this project", 404);
      progress(0.1, `Checking v${r.version}`);
      setMeasurement(r.id, await measureFile(r.path, ctrl.signal));
      updateJob(job.id, { status: "done", progress: 1, message: `Checked v${r.version}` }, job.owner);
    } else {
      throw new Error(`Unknown job type ${job.type}`);
    }
  } catch (e: any) {
    if (lost) return;
    if (stop?.aborted && !getJob(job.id)?.cancelRequested) releaseJob(job);
    else if (e instanceof CancelledError || ctrl.signal.aborted) updateJob(job.id, { status: "cancelled", message: "Cancelled" }, job.owner);
    else updateJob(job.id, { status: "error", error: String(e.message ?? e), message: "Failed" }, job.owner);
  } finally {
    clearInterval(poll);
    stop?.removeEventListener("abort", onStop);
  }
}

/** Render one format of an edit. The same edit in the same format is not encoded twice. */
export async function deliver(projectId: string, p: RenderPayload, signal: AbortSignal, progress: (p: number, m: string) => void, jobId: string | null = null) {
  const project = getProject(projectId);
  if (!project) throw new Error("Project not found");
  const own = p.aspect === p.timeline.aspect;
  const timeline: Timeline = structuredClone({ ...p.timeline, aspect: p.aspect });
  // Crops were tracked for one frame shape. Framing set by hand stays.
  if (!own) for (const c of timeline.clips) delete c.crop;
  const known = alreadyRendered(projectId, timeline);
  if (known) return { render: known, reused: true };
  progress(0.02, "Framing");
  await reframeTimeline(timeline, "track", signal, (i, n) => progress(0.02 + (0.18 * i) / n, `Tracking the subject, clip ${i + 1} of ${n}`), true);
  const render = await renderVersion(projectId, project.mode, timeline, p.label ?? `Export ${p.aspect}`, signal, (x, m) => progress(0.2 + 0.8 * x, m), jobId);
  return { render, reused: false };
}

/** Plan a requested change. Nothing is edited: the result waits as a suggestion. */
export async function propose(projectId: string, instruction: string, providers: Providers, progress: (p: number, m: string) => void, jobId: string | null = null) {
  const project = getProject(projectId);
  const draft = getDraft(projectId);
  if (!project || !draft) throw new Error("There is no edit yet. Run the workflow first.");
  const text = instruction.trim();
  if (!text) throw new Error("Describe the change you want.");
  progress(0.1, "Planning");
  logEvent({ projectId, actor: "user", tool: "Chat", action: "Asked for a change", detail: text, durationMs: null });
  const started = Date.now();
  const plan = await providers.llm.planRevision({ instruction: text, timeline: draft.timeline, brief: project.brief });
  const { items, notes } = bindPlan(draft.timeline, plan.ops, editContext(projectId));
  if (!items.length) throw new Error(notes[0] || plan.missed?.join(" ") || plan.explanation || "Nothing to change.");
  const p = addProposal({ projectId, request: text, planner: providers.llm.id === "heuristic" ? "rules" : providers.llm.id, note: [...(plan.missed ?? []), ...notes].join(" ") || null, items, jobId });
  logEvent({ projectId, actor: "ai", tool: providers.llm.id, action: "Suggested changes", detail: items.map((i) => i.label).join("; "), durationMs: Date.now() - started });
  return p;
}

/** Apply a revision (AI-planned from an instruction, or explicit ops from the editor) and render a new version. */
export async function revise(projectId: string, payload: RevisePayload, providers: Providers, signal: AbortSignal, progress: (p: number, m: string) => void, jobId: string | null = null) {
  const project = getProject(projectId);
  if (!project) throw new Error("Project not found");
  // This job already produced its version before it was interrupted: don't render it twice.
  const finished = jobId ? getRenderByJob(jobId) : null;
  if (finished) return finished;
  const base = payload.baseRenderId ? getRender(payload.baseRenderId) : listRenders(projectId)[0];
  if (!base) throw new Error("Render the workflow once before revising.");
  if (base.projectId !== projectId) throw new UserError("That version belongs to another project.", 404);
  const started = Date.now();
  let ops: RevisionOp[];
  let label: string;
  if (payload.ops?.length) {
    ops = payload.ops.map((o) => RevisionOp.parse(o));
    label = ops.map(describeOp).join(", ");
    logEvent({ projectId, actor: "user", tool: "Editor", action: "Manual edit", detail: label, durationMs: null });
  } else {
    const instruction = (payload.instruction ?? "").trim();
    if (!instruction) throw new Error("Describe the change you want.");
    progress(0.05, `Planning with ${providers.llm.id}`);
    logEvent({ projectId, actor: "user", tool: "Chat", action: "Revision request", detail: instruction, durationMs: null });
    const plan = await providers.llm.planRevision({ instruction, timeline: base.timeline, brief: project.brief });
    ops = plan.ops;
    label = instruction;
    logEvent({
      projectId,
      actor: "ai",
      tool: providers.llm.id,
      action: "Planned revision",
      detail: `${plan.explanation} Ops: ${ops.map(describeOp).join("; ") || "none"}`,
      durationMs: Date.now() - started,
    });
    if (!ops.length) throw new Error(plan.explanation || "Nothing to change.");
  }
  const result = applyOps(base.timeline, ops, editContext(projectId));
  for (const n of result.notes) logEvent({ projectId, actor: "system", tool: "Editor", action: "Note", detail: n, durationMs: null });
  let timeline = result.timeline;
  if (result.needsReframe) {
    progress(0.15, "Tracking subject for the new format");
    timeline = (await reframeTimeline(timeline, "track", signal)).timeline;
  }
  const draft = getDraft(projectId);
  const following = draft && JSON.stringify(draft.timeline) === JSON.stringify(prepareTimeline(base.timeline));
  const render = await renderVersion(projectId, base.mode, timeline, `Revision of v${base.version}: ${label}`.slice(0, 200), signal, (p, m) => progress(0.2 + 0.8 * p, m), jobId);
  // The working edit moves along unless it holds changes of its own.
  if (following) adoptRender(projectId, render.id, label);
  return render;
}

/** Long-running worker loop: one job at a time. Ends when `stop` fires and the current job has been handed back. */
export async function workerLoop(opts: { idleMs?: number; once?: boolean; onJob?: (j: Job) => void; stop?: AbortSignal } = {}) {
  workerSeen();
  const alive = setInterval(workerSeen, 5000);
  try {
    await loop(opts);
  } finally {
    clearInterval(alive);
  }
}

async function loop(opts: { idleMs?: number; once?: boolean; onJob?: (j: Job) => void; stop?: AbortSignal }) {
  while (!opts.stop?.aborted) {
    const job = claimNextJob();
    if (job) {
      opts.onJob?.(job);
      // Providers are resolved per job, so a freshly downloaded model or installed tool is picked up without a restart.
      await executeJob(job, resolveProviders(), opts.stop);
      const done = getJob(job.id);
      console.log(`[worker] ${job.type} ${job.id} → ${done?.status}${done?.error ? `: ${done.error}` : ""}`);
      if (opts.once) return;
      continue;
    }
    if (opts.once) return;
    await new Promise((r) => setTimeout(r, opts.idleMs ?? 600));
  }
}
