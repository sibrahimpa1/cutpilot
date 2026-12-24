/**
 * CutPilot MCP server: lets Claude Desktop (or any MCP client) run the whole video workflow
 * through conversation: create a project, import footage, run steps, revise, read the log.
 *
 * Jobs go through the same SQLite queue as the web app. If no worker picks a job up within a
 * few seconds, this server runs it itself, so it also works on its own.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  alreadyRendered,
  applyProposal,
  checkFile,
  checkTimeline,
  claimJob,
  createProject,
  describeTimeline,
  enqueueJob,
  executeJob,
  proposeCleanup,
  getDraft,
  getJob,
  getNodeRuns,
  getProject,
  importFile,
  listAssets,
  listProjects,
  listProposals,
  listRenders,
  loadEnv,
  moveInHistory,
  productionReport,
  resolveProviders,
  updateProject,
  type Job,
  type Mode,
} from "@cutpilot/core";

loadEnv();
const server = new McpServer({ name: "cutpilot", version: "0.1.0" });
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const json = (v: unknown) => text(JSON.stringify(v, null, 2));

async function waitForJob(job: Job, timeoutMs = 30 * 60_000): Promise<Job> {
  const started = Date.now();
  let ranInline = false;
  for (;;) {
    const j = getJob(job.id)!;
    if (["done", "error", "cancelled"].includes(j.status)) return j;
    if (!ranInline && j.status === "queued" && Date.now() - started > 3000) {
      const claimed = claimJob(job.id);
      if (claimed) {
        ranInline = true;
        await executeJob(claimed, resolveProviders());
        continue;
      }
    }
    if (Date.now() - started > timeoutMs) return j;
    await new Promise((r) => setTimeout(r, 500));
  }
}

/** The version somebody named. An unknown number is an error, never quietly the latest. */
function versionOf(projectId: string, version?: number) {
  if (version == null) return undefined;
  const all = listRenders(projectId);
  const r = all.find((x) => x.version === version);
  if (!r) throw new Error(`There is no version ${version}. Versions: ${all.map((x) => x.version).join(", ") || "none"}.`);
  return r;
}

function projectSummary(id: string) {
  const p = getProject(id);
  if (!p) throw new Error(`Project ${id} not found`);
  const runs = getNodeRuns(id, p.mode);
  return {
    id: p.id,
    name: p.name,
    mode: p.mode,
    brief: p.brief,
    steps: p.graphs[p.mode].nodes.map((n) => ({
      id: n.id,
      label: n.label,
      params: n.params,
      status: runs[n.id]?.status ?? "idle",
      provider: runs[n.id]?.provider ?? null,
      error: runs[n.id]?.error ?? null,
    })),
    assets: listAssets(id).map((a) => ({ id: a.id, name: a.name, kind: a.kind, duration: a.duration, size: `${a.width}x${a.height}`, transcribed: !!a.transcript })),
    versions: listRenders(id).map((r) => ({ version: r.version, id: r.id, label: r.label, path: r.path, aspect: r.timeline.aspect, duration: r.duration })),
  };
}

function jobResult(j: Job, projectId: string) {
  const latest = listRenders(projectId)[0];
  return {
    job: { id: j.id, status: j.status, message: j.message, error: j.error },
    latestVersion: latest ? { version: latest.version, path: latest.path, label: latest.label, aspect: latest.timeline.aspect, duration: latest.duration } : null,
  };
}

server.registerTool(
  "list_projects",
  { title: "List projects", description: "List CutPilot video projects with their latest rendered version.", inputSchema: {} },
  async () => json(listProjects().map((p) => ({ id: p.id, name: p.name, mode: p.mode, latest: p.latestRender?.path ?? null }))),
);

server.registerTool(
  "providers",
  { title: "Provider status", description: "Show which AI/media providers are active (Claude or offline heuristics, TTS, transcription, visuals).", inputSchema: {} },
  async () => json(resolveProviders().status),
);

server.registerTool(
  "create_project",
  {
    title: "Create project",
    description:
      "Create a video project. mode 'edit' cuts supplied footage from a brief; mode 'generate' makes a narrated video from an idea (the brief becomes the idea).",
    inputSchema: { name: z.string(), mode: z.enum(["edit", "generate"]), brief: z.string().optional() },
  },
  async ({ name, mode, brief }) => json(projectSummary(createProject({ name, mode, brief }).id)),
);

server.registerTool(
  "import_media",
  {
    title: "Import media",
    description: "Copy a local video, audio or image file into a project (absolute path on this machine).",
    inputSchema: { projectId: z.string(), path: z.string() },
  },
  async ({ projectId, path }) => {
    const a = await importFile(projectId, path);
    return json({ id: a.id, name: a.name, kind: a.kind, duration: a.duration, width: a.width, height: a.height });
  },
);

server.registerTool(
  "configure",
  {
    title: "Configure project",
    description:
      "Change the brief, switch mode, or set parameters of one workflow step. Edit steps: select_moments {targetSeconds,maxClips}, assemble_edit {aspect:'16:9'|'9:16'|'1:1', captionStyle:'karaoke'|'block'|'off', titleCard}, reframe {mode:'track'|'center'|'off'}, music {source:'generated'|'none', volume}. Generate steps: idea {prompt, seconds, style, aspect}, assemble_generated {captionStyle, kenBurns}.",
    inputSchema: {
      projectId: z.string(),
      brief: z.string().optional(),
      mode: z.enum(["edit", "generate"]).optional(),
      step: z.string().optional(),
      params: z.record(z.string(), z.unknown()).optional(),
    },
  },
  async ({ projectId, brief, mode, step, params }) => {
    // Merged against the stored project inside one transaction, so a change made in the app meanwhile survives.
    updateProject(projectId, (p) => {
      const graphs = structuredClone(p.graphs);
      if (params) {
        const m = (mode ?? p.mode) as Mode;
        const node = graphs[m].nodes.find((n) => n.id === step);
        if (!node) throw new Error(`${step ? `Unknown step "${step}"` : "Name the step these parameters belong to"}. Steps: ${graphs[m].nodes.map((n) => n.id).join(", ")}`);
        node.params = { ...node.params, ...params };
      }
      return { brief: brief ?? p.brief, mode: mode ?? p.mode, graphs };
    });
    return json(projectSummary(projectId));
  },
);

server.registerTool(
  "run_workflow",
  {
    title: "Run workflow",
    description:
      "Run the project's workflow and wait for the MP4. Unchanged steps are cached. fromStep re-runs that step and everything after it; onlyStep re-runs one step.",
    inputSchema: { projectId: z.string(), fromStep: z.string().optional(), onlyStep: z.string().optional(), force: z.boolean().optional() },
  },
  async ({ projectId, fromStep, onlyStep, force }) => {
    const job = enqueueJob(projectId, "run_workflow", { fromNodeId: fromStep, onlyNodeId: onlyStep, force });
    const done = await waitForJob(job);
    return json({ ...jobResult(done, projectId), steps: projectSummary(projectId).steps });
  },
);

server.registerTool(
  "get_project",
  { title: "Get project", description: "Steps, statuses, assets and rendered versions (with MP4 paths).", inputSchema: { projectId: z.string() } },
  async ({ projectId }) => json(projectSummary(projectId)),
);

server.registerTool(
  "get_edit",
  {
    title: "Get current edit",
    description: "The latest version's edit decision list: clips with their transcript, titles, captions, aspect. Use this before planning precise revisions.",
    inputSchema: { projectId: z.string(), version: z.number().int().optional() },
  },
  async ({ projectId, version }) => {
    const r = listRenders(projectId).find((x) => version == null || x.version === version);
    if (!r) throw new Error("No rendered version yet. Run the workflow first.");
    return text(`v${r.version} (${r.path})\n${describeTimeline(r.timeline)}`);
  },
);

server.registerTool(
  "revise",
  {
    title: "Revise video",
    description:
      "Describe a change in plain words (e.g. 'remove the second clip', 'make a vertical 9:16 version', 'replace \"gonna\" with \"going to\" in the captions', 'make it 30 seconds'). Claude plans the edit operations, then a new version is rendered.",
    inputSchema: { projectId: z.string(), instruction: z.string(), baseVersion: z.number().int().optional() },
  },
  async ({ projectId, instruction, baseVersion }) => {
    const base = versionOf(projectId, baseVersion);
    const job = enqueueJob(projectId, "revise", { instruction, baseRenderId: base?.id });
    return json(jobResult(await waitForJob(job), projectId));
  },
);

server.registerTool(
  "apply_ops",
  {
    title: "Apply exact edit operations",
    description:
      "Apply explicit operations without AI planning. ops items: {op:'remove_clip',index} | {op:'move_clip',index,to} | {op:'trim_clip',index,head,tail} | {op:'remove_phrase',text} | {op:'set_aspect',aspect} | {op:'replace_caption_text',find,replace} | {op:'set_caption_style',style} | {op:'set_title',text} | {op:'remove_titles'} | {op:'set_music_volume',volume} | {op:'remove_music'} | {op:'target_duration',seconds} (fits the edit to a length, shorter or longer, by whole sentences). Indexes are 0-based.",
    inputSchema: { projectId: z.string(), ops: z.array(z.record(z.string(), z.unknown())), baseVersion: z.number().int().optional() },
  },
  async ({ projectId, ops, baseVersion }) => {
    const base = versionOf(projectId, baseVersion);
    const job = enqueueJob(projectId, "revise", { ops, baseRenderId: base?.id });
    return json(jobResult(await waitForJob(job), projectId));
  },
);

const draftOf = (projectId: string) => {
  const d = getDraft(projectId);
  if (!d) throw new Error("There is no edit yet. Run the workflow first.");
  return d;
};
const draftSummary = (projectId: string, d = draftOf(projectId)) => ({
  rev: d.rev,
  steps: d.steps.map((s) => `${s.n === d.pos ? "> " : ""}${s.label}`),
  notes: d.notes,
  clips: d.timeline.clips.map((c, i) => ({ id: c.id, position: i + 1, in: c.in, out: c.out, says: c.words.map((w) => w.text).join(" ") })),
});

server.registerTool(
  "suggest_changes",
  {
    title: "Suggest changes",
    description:
      "Plan a change to the working edit without making it. Returns separate items to accept or leave. Pass an instruction in plain words, or leave it out to look for filler words and long pauses.",
    inputSchema: { projectId: z.string(), instruction: z.string().max(2000).optional() },
  },
  async ({ projectId, instruction }) => {
    if (!instruction) {
      const found = proposeCleanup(projectId);
      return found ? json(found) : text("No filler words or long pauses.");
    }
    const j = await waitForJob(enqueueJob(projectId, "propose", { instruction }));
    return j.status === "done" ? json(listProposals(projectId)[0]) : json({ status: j.status, error: j.error });
  },
);

server.registerTool(
  "accept_changes",
  {
    title: "Accept suggested changes",
    description: "Apply a suggestion to the working edit as one undoable step. Only do this once the user has agreed to the items. Leave items out to accept all of them.",
    inputSchema: { projectId: z.string(), suggestionId: z.string(), items: z.array(z.string()).optional() },
  },
  async ({ projectId, suggestionId, items }) => json(draftSummary(projectId, applyProposal(projectId, suggestionId, draftOf(projectId).rev, items, "ai"))),
);

server.registerTool(
  "undo",
  { title: "Undo", description: "Step the working edit back by one change, or forward with redo.", inputSchema: { projectId: z.string(), redo: z.boolean().optional() } },
  async ({ projectId, redo }) => json(draftSummary(projectId, moveInHistory(projectId, draftOf(projectId).rev, redo ? "redo" : "undo"))),
);

server.registerTool(
  "check_edit",
  {
    title: "Check the edit",
    description: "Problems in the working edit (cuts through words, jump cuts, caption and title timing) and in the latest rendered file (loudness, true peak, black or frozen picture, silence).",
    inputSchema: { projectId: z.string() },
  },
  async ({ projectId }) => {
    const latest = listRenders(projectId)[0];
    return json({ edit: checkTimeline(draftOf(projectId).timeline), file: latest?.measurement ? { version: latest.version, ...latest.measurement, findings: checkFile(latest.measurement, latest.timeline) } : null });
  },
);

server.registerTool(
  "export",
  {
    title: "Export",
    description: "Render the working edit in one or more formats. A format that was already rendered from the same edit is reused.",
    inputSchema: { projectId: z.string(), formats: z.array(z.enum(["16:9", "9:16", "1:1"])).min(1) },
  },
  async ({ projectId, formats }) => {
    const { timeline } = draftOf(projectId);
    const wanted = [...new Set(formats)];
    const jobs = wanted.map((aspect) => enqueueJob(projectId, "render", { timeline, aspect }));
    const done: Job[] = [];
    for (const j of jobs) done.push(await waitForJob(j));
    // The files of this edit, which need not be the newest ones.
    const ids = wanted.map((aspect) => alreadyRendered(projectId, { ...timeline, aspect })?.id);
    return json({ jobs: done.map((j) => ({ status: j.status, message: j.message, error: j.error })), versions: projectSummary(projectId).versions.filter((v) => ids.includes(v.id)) });
  },
);

server.registerTool(
  "production_log",
  {
    title: "Production log",
    description: "Markdown delivery notes: tools used, AI decisions, manual interventions, versions and time spent.",
    inputSchema: { projectId: z.string() },
  },
  async ({ projectId }) => text(productionReport(projectId)),
);

await server.connect(new StdioServerTransport());
console.error("[cutpilot-mcp] ready on stdio");
