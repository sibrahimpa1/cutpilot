import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { dataDir } from "./config";
import type { Measurement } from "./edit/checks";
import { UserError } from "./errors";
import type { Graph, Mode, Timeline, Transcript } from "./types";
import { templateFor } from "./workflow/templates";

let _db: DatabaseSync | null = null;

export function db(): DatabaseSync {
  if (_db) return _db;
  const file = process.env.DB_PATH ?? path.join(dataDir(), "cutpilot.db");
  const d = new DatabaseSync(file);
  d.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  migrate(d);
  _db = d;
  return d;
}

/** For tests: use a fresh database file. */
export function resetDbForTests(file: string) {
  _db?.close();
  _db = null;
  process.env.DB_PATH = file;
}

/** Run `fn` in a write transaction: it sees the latest state and nobody writes in between. */
export function transaction<T>(fn: () => T, d = db()): T {
  if (inTransaction) return fn();
  d.exec("BEGIN IMMEDIATE");
  inTransaction = true;
  try {
    const r = fn();
    d.exec("COMMIT");
    return r;
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  } finally {
    inTransaction = false;
  }
}
let inTransaction = false;

/** Each entry upgrades the schema by one version. Append only: old databases replay what they miss. */
export const MIGRATIONS = [
  `
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      mode TEXT NOT NULL,
      brief TEXT NOT NULL DEFAULT '',
      graphs TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS assets (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      path TEXT NOT NULL,
      duration REAL,
      width INTEGER,
      height INTEGER,
      has_audio INTEGER NOT NULL DEFAULT 0,
      transcript TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS node_runs (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      mode TEXT NOT NULL,
      node_id TEXT NOT NULL,
      status TEXT NOT NULL,
      input_hash TEXT,
      output TEXT,
      error TEXT,
      progress REAL NOT NULL DEFAULT 0,
      message TEXT,
      provider TEXT,
      started_at INTEGER,
      finished_at INTEGER,
      PRIMARY KEY (project_id, mode, node_id)
    );
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      payload TEXT NOT NULL,
      status TEXT NOT NULL,
      progress REAL NOT NULL DEFAULT 0,
      message TEXT,
      error TEXT,
      cancel_requested INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      started_at INTEGER,
      finished_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status, created_at);
    CREATE TABLE IF NOT EXISTS renders (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      label TEXT NOT NULL,
      mode TEXT NOT NULL,
      timeline TEXT NOT NULL,
      path TEXT NOT NULL,
      thumb TEXT,
      duration REAL,
      width INTEGER,
      height INTEGER,
      size_bytes INTEGER,
      render_ms INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      ts INTEGER NOT NULL,
      actor TEXT NOT NULL,
      tool TEXT NOT NULL,
      action TEXT NOT NULL,
      detail TEXT,
      duration_ms INTEGER
    );
  `,
  // Jobs are leased, so a crashed worker's job can be told apart from one that is still running.
  `
    ALTER TABLE jobs ADD COLUMN owner TEXT;
    ALTER TABLE jobs ADD COLUMN lease_until INTEGER;
    ALTER TABLE jobs ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE renders ADD COLUMN job_id TEXT;
    ALTER TABLE renders ADD COLUMN timeline_hash TEXT;
    CREATE INDEX IF NOT EXISTS renders_project ON renders(project_id, version);
    CREATE INDEX IF NOT EXISTS events_project ON events(project_id, id);
    CREATE INDEX IF NOT EXISTS assets_project ON assets(project_id);
    CREATE TABLE IF NOT EXISTS workers (owner TEXT PRIMARY KEY, seen_at INTEGER NOT NULL);
  `,
  // The working edit with its history, suggestions waiting for a decision, file measurements, paid calls.
  `
    CREATE TABLE drafts (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      rev INTEGER NOT NULL,
      pos INTEGER NOT NULL
    );
    CREATE TABLE draft_steps (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      n INTEGER NOT NULL,
      label TEXT NOT NULL,
      actor TEXT NOT NULL,
      timeline TEXT NOT NULL,
      ts INTEGER NOT NULL,
      PRIMARY KEY (project_id, n)
    );
    CREATE TABLE proposals (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      request TEXT NOT NULL,
      planner TEXT NOT NULL,
      note TEXT,
      items TEXT NOT NULL,
      applied TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'open',
      job_id TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX proposals_project ON proposals(project_id, status);
    CREATE TABLE provider_calls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      model TEXT NOT NULL,
      key TEXT NOT NULL,
      status TEXT NOT NULL,
      estimate REAL NOT NULL,
      usd REAL,
      external_id TEXT,
      file TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX provider_calls_key ON provider_calls(project_id, key);
    ALTER TABLE projects ADD COLUMN budget_usd REAL;
    ALTER TABLE renders ADD COLUMN request_hash TEXT;
    ALTER TABLE renders ADD COLUMN measurement TEXT;
  `,
];

function migrate(d: DatabaseSync) {
  transaction(() => {
    const { user_version: from } = d.prepare("PRAGMA user_version").get() as { user_version: number };
    for (let v = from; v < MIGRATIONS.length; v++) d.exec(MIGRATIONS[v]);
    if (from < MIGRATIONS.length) d.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
  }, d);
}

const now = () => Date.now();
const json = <T>(s: string | null | undefined): T | null => (s ? (JSON.parse(s) as T) : null);

/* ----------------------------- projects ----------------------------- */

export type Project = {
  id: string;
  name: string;
  mode: Mode;
  brief: string;
  graphs: Record<Mode, Graph>;
  /** Most this project may spend on paid media calls. null uses the default from the environment. */
  budgetUsd: number | null;
  createdAt: number;
  updatedAt: number;
};

function rowToProject(r: any): Project {
  return {
    id: r.id,
    name: r.name,
    mode: r.mode,
    brief: r.brief,
    graphs: JSON.parse(r.graphs),
    budgetUsd: r.budget_usd,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function createProject(input: { name: string; mode: Mode; brief?: string }): Project {
  const id = randomUUID().slice(0, 8);
  const graphs = { edit: templateFor("edit"), generate: templateFor("generate") };
  if (input.brief) {
    // Seed the idea node with the brief so "generate" works straight away.
    const idea = graphs.generate.nodes.find((n) => n.type === "idea");
    if (idea) idea.params = { ...idea.params, prompt: input.brief };
  }
  db()
    .prepare(
      `INSERT INTO projects (id,name,mode,brief,graphs,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`,
    )
    .run(id, input.name, input.mode, input.brief ?? "", JSON.stringify(graphs), now(), now());
  return getProject(id)!;
}

export function getProject(id: string): Project | null {
  const r = db().prepare(`SELECT * FROM projects WHERE id=?`).get(id);
  return r ? rowToProject(r) : null;
}

export function listProjects(): (Project & { latestRender: RenderRow | null })[] {
  const rows = db().prepare(`SELECT * FROM projects ORDER BY updated_at DESC`).all();
  return rows.map((r) => {
    const p = rowToProject(r);
    return { ...p, latestRender: listRenders(p.id)[0] ?? null };
  });
}

type ProjectPatch = Partial<Pick<Project, "name" | "mode" | "brief" | "graphs" | "budgetUsd">>;

/** Pass a function to change a project based on its current state without losing a concurrent update. */
export function updateProject(id: string, patch: ProjectPatch | ((p: Project) => ProjectPatch)) {
  return transaction(() => {
    const p = getProject(id);
    if (!p) throw new UserError("Project not found", 404);
    const next = { ...p, ...(typeof patch === "function" ? patch(p) : patch) };
    db()
      .prepare(`UPDATE projects SET name=?, mode=?, brief=?, graphs=?, budget_usd=?, updated_at=? WHERE id=?`)
      .run(next.name, next.mode, next.brief, JSON.stringify(next.graphs), next.budgetUsd, now(), id);
    return getProject(id)!;
  });
}

export function touchProject(id: string) {
  db().prepare(`UPDATE projects SET updated_at=? WHERE id=?`).run(now(), id);
}

/** Delete the project with its media. A job still running on it loses its lease and stops. */
export function deleteProject(id: string) {
  const { changes } = db().prepare(`DELETE FROM projects WHERE id=?`).run(id);
  if (changes) rmSync(path.join(dataDir(), "projects", id), { recursive: true, force: true });
  return !!changes;
}

/* ------------------------------ assets ------------------------------ */

export type Asset = {
  id: string;
  projectId: string;
  kind: "video" | "audio" | "image";
  name: string;
  path: string;
  duration: number | null;
  width: number | null;
  height: number | null;
  hasAudio: boolean;
  transcript: Transcript | null;
  createdAt: number;
};

function rowToAsset(r: any): Asset {
  return {
    id: r.id,
    projectId: r.project_id,
    kind: r.kind,
    name: r.name,
    path: r.path,
    duration: r.duration,
    width: r.width,
    height: r.height,
    hasAudio: !!r.has_audio,
    transcript: json<Transcript>(r.transcript),
    createdAt: r.created_at,
  };
}

export function addAsset(a: Omit<Asset, "id" | "createdAt" | "transcript">): Asset {
  const id = randomUUID().slice(0, 8);
  db()
    .prepare(
      `INSERT INTO assets (id,project_id,kind,name,path,duration,width,height,has_audio,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(id, a.projectId, a.kind, a.name, a.path, a.duration, a.width, a.height, a.hasAudio ? 1 : 0, now());
  touchProject(a.projectId);
  return getAsset(id)!;
}

export function getAsset(id: string): Asset | null {
  const r = db().prepare(`SELECT * FROM assets WHERE id=?`).get(id);
  return r ? rowToAsset(r) : null;
}

export function listAssets(projectId: string): Asset[] {
  return db()
    .prepare(`SELECT * FROM assets WHERE project_id=? ORDER BY created_at`)
    .all(projectId)
    .map(rowToAsset);
}

export function setTranscript(assetId: string, t: Transcript) {
  db().prepare(`UPDATE assets SET transcript=? WHERE id=?`).run(JSON.stringify(t), assetId);
}

export function deleteAsset(id: string) {
  db().prepare(`DELETE FROM assets WHERE id=?`).run(id);
}

/* ----------------------------- node runs ---------------------------- */

export type NodeRunStatus = "idle" | "queued" | "running" | "done" | "error" | "skipped";

export type NodeRun = {
  nodeId: string;
  status: NodeRunStatus;
  inputHash: string | null;
  output: any;
  error: string | null;
  progress: number;
  message: string | null;
  provider: string | null;
  startedAt: number | null;
  finishedAt: number | null;
};

export function getNodeRuns(projectId: string, mode: Mode): Record<string, NodeRun> {
  const rows = db().prepare(`SELECT * FROM node_runs WHERE project_id=? AND mode=?`).all(projectId, mode) as any[];
  const out: Record<string, NodeRun> = {};
  for (const r of rows) {
    out[r.node_id] = {
      nodeId: r.node_id,
      status: r.status,
      inputHash: r.input_hash,
      output: json(r.output),
      error: r.error,
      progress: r.progress,
      message: r.message,
      provider: r.provider,
      startedAt: r.started_at,
      finishedAt: r.finished_at,
    };
  }
  return out;
}

export function upsertNodeRun(projectId: string, mode: Mode, nodeId: string, patch: Partial<NodeRun>) {
  if (!("output" in patch)) {
    // Progress ticks are frequent and outputs are large: leave the stored output alone.
    const cols = { status: "status", inputHash: "input_hash", error: "error", progress: "progress", message: "message", provider: "provider", startedAt: "started_at", finishedAt: "finished_at" } as const;
    const keys = (Object.keys(patch) as (keyof typeof cols)[]).filter((k) => k in cols && patch[k] !== undefined);
    const r = db()
      .prepare(`UPDATE node_runs SET ${keys.map((k) => `${cols[k]}=?`).join(",")} WHERE project_id=? AND mode=? AND node_id=?`)
      .run(...keys.map((k) => patch[k] as string | number | null), projectId, mode, nodeId);
    if (r.changes) return;
  }
  const existing: NodeRun | undefined = getNodeRuns(projectId, mode)[nodeId];
  const blank: NodeRun = {
    nodeId,
    status: "idle",
    inputHash: null,
    output: null,
    error: null,
    progress: 0,
    message: null,
    provider: null,
    startedAt: null,
    finishedAt: null,
  };
  const n: NodeRun = { ...blank, ...(existing ?? {}), ...patch };
  db()
    .prepare(
      `INSERT INTO node_runs (project_id,mode,node_id,status,input_hash,output,error,progress,message,provider,started_at,finished_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(project_id,mode,node_id) DO UPDATE SET status=excluded.status,input_hash=excluded.input_hash,output=excluded.output,
       error=excluded.error,progress=excluded.progress,message=excluded.message,provider=excluded.provider,started_at=excluded.started_at,finished_at=excluded.finished_at`,
    )
    .run(
      projectId,
      mode,
      nodeId,
      n.status,
      n.inputHash,
      n.output == null ? null : JSON.stringify(n.output),
      n.error,
      n.progress,
      n.message,
      n.provider,
      n.startedAt,
      n.finishedAt,
    );
}

/* ------------------------------- jobs ------------------------------- */

export type JobType = "run_workflow" | "revise" | "propose" | "render" | "frame" | "measure";
export type JobStatus = "queued" | "running" | "done" | "error" | "cancelled";

export type Job = {
  id: string;
  projectId: string;
  type: JobType;
  payload: any;
  status: JobStatus;
  progress: number;
  message: string | null;
  error: string | null;
  cancelRequested: boolean;
  owner: string | null;
  attempts: number;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
};

function rowToJob(r: any): Job {
  return {
    id: r.id,
    projectId: r.project_id,
    type: r.type,
    payload: JSON.parse(r.payload),
    status: r.status,
    progress: r.progress,
    message: r.message,
    error: r.error,
    cancelRequested: !!r.cancel_requested,
    owner: r.owner,
    attempts: r.attempts,
    createdAt: r.created_at,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
  };
}

export function enqueueJob(projectId: string, type: JobType, payload: unknown): Job {
  const id = randomUUID().slice(0, 8);
  db()
    .prepare(`INSERT INTO jobs (id,project_id,type,payload,status,created_at) VALUES (?,?,?,?, 'queued', ?)`)
    .run(id, projectId, type, JSON.stringify(payload ?? {}), now());
  touchProject(projectId);
  return getJob(id)!;
}

/** How long a worker may go silent before its job is given to someone else. */
export const LEASE_MS = 30_000;
const MAX_ATTEMPTS = 3;
const SELF = `${os.hostname()}:${process.pid}:${randomUUID().slice(0, 6)}`;

/** Two jobs on one project would race for version numbers and step outputs, so they queue up. */
const PROJECT_IDLE = `NOT EXISTS (SELECT 1 FROM jobs r WHERE r.project_id=j.project_id AND r.status='running')`;

/** Jobs whose worker stopped renewing the lease go back to the queue, or fail after too many tries. */
export function releaseExpiredJobs(t = now()): number {
  const d = db();
  const dead = `status='running' AND COALESCE(lease_until,0) < ?`;
  d.prepare(`UPDATE jobs SET status='cancelled', message='Cancelled', finished_at=? WHERE ${dead} AND cancel_requested=1`).run(t, t);
  d.prepare(`UPDATE jobs SET status='error', message='Failed', error=?, finished_at=? WHERE ${dead} AND attempts>=?`).run(
    `The worker stopped ${MAX_ATTEMPTS} times while running this job.`, t, t, MAX_ATTEMPTS,
  );
  return Number(d.prepare(`UPDATE jobs SET status='queued', owner=NULL, lease_until=NULL, message='Resuming after an interruption' WHERE ${dead}`).run(t).changes);
}

function claim(where: string, args: (string | number)[], owner: string): Job | null {
  return transaction(() => {
    releaseExpiredJobs();
    const r = db()
      .prepare(
        `UPDATE jobs SET status='running', started_at=?, owner=?, lease_until=?, attempts=attempts+1
         WHERE id = (SELECT id FROM jobs j WHERE j.status='queued' AND ${where} AND ${PROJECT_IDLE} ORDER BY j.created_at, j.rowid LIMIT 1) RETURNING *`,
      )
      .get(now(), owner, now() + LEASE_MS, ...args);
    return r ? rowToJob(r) : null;
  });
}

/** Atomically claim the oldest queued job. Safe with several worker processes. */
export const claimNextJob = (owner = SELF) => claim("1=1", [], owner);

/** Claim one specific queued job (used by the MCP server when no worker picks it up). */
export const claimJob = (id: string, owner = SELF) => claim("j.id=?", [id], owner);

/** Renew the lease. `lost` means another worker owns the job now, or the project is gone. */
export function heartbeat(job: Job): { lost: boolean; cancelRequested: boolean } {
  const r = db().prepare(`UPDATE jobs SET lease_until=? WHERE id=? AND owner=? AND status='running' RETURNING cancel_requested`).get(now() + LEASE_MS, job.id, job.owner) as any;
  return { lost: !r, cancelRequested: !!r?.cancel_requested };
}

/** Hand a job back without using up an attempt (the worker is shutting down). */
export function releaseJob(job: Job) {
  db()
    .prepare(`UPDATE jobs SET status='queued', owner=NULL, lease_until=NULL, attempts=MAX(0,attempts-1), message='Waiting for a worker' WHERE id=? AND owner=? AND status='running'`)
    .run(job.id, job.owner);
}

export function workerSeen(owner = SELF) {
  db().prepare(`INSERT INTO workers (owner,seen_at) VALUES (?,?) ON CONFLICT(owner) DO UPDATE SET seen_at=excluded.seen_at`).run(owner, now());
  db().prepare(`DELETE FROM workers WHERE seen_at < ?`).run(now() - 3600_000);
}

export function workerAlive(): boolean {
  return !!db().prepare(`SELECT 1 FROM workers WHERE seen_at > ? LIMIT 1`).get(now() - LEASE_MS);
}

export function getJob(id: string): Job | null {
  const r = db().prepare(`SELECT * FROM jobs WHERE id=?`).get(id);
  return r ? rowToJob(r) : null;
}

export function listJobs(projectId?: string, limit = 50): Job[] {
  const rows = projectId
    ? db().prepare(`SELECT * FROM jobs WHERE project_id=? ORDER BY created_at DESC LIMIT ?`).all(projectId, limit)
    : db().prepare(`SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?`).all(limit);
  return rows.map(rowToJob);
}

/** Update a job. With `owner`, the write is dropped unless that worker still holds the job. */
export function updateJob(id: string, patch: Partial<Pick<Job, "status" | "progress" | "message" | "error">>, owner?: string | null): boolean {
  return transaction(() => {
    const j = getJob(id);
    if (!j || (owner !== undefined && (j.owner !== owner || j.status !== "running"))) return false;
    const n = { ...j, ...patch };
    const finished = ["done", "error", "cancelled"].includes(n.status) ? now() : null;
    db()
      .prepare(`UPDATE jobs SET status=?, progress=?, message=?, error=?, finished_at=COALESCE(?, finished_at) WHERE id=?`)
      .run(n.status, n.progress, n.message, n.error, finished, id);
    return true;
  });
}

/** Put a failed or cancelled job back in the queue as a new job. */
export function retryJob(id: string): Job {
  return transaction(() => {
    const j = getJob(id);
    if (!j) throw new UserError("Job not found", 404);
    if (j.status !== "error" && j.status !== "cancelled") throw new UserError("Only a failed or cancelled job can be retried.", 409);
    // A second click finds the retry that is already waiting.
    const same = db().prepare(`SELECT id FROM jobs WHERE project_id=? AND type=? AND payload=? AND status IN ('queued','running')`).get(j.projectId, j.type, JSON.stringify(j.payload ?? {})) as { id: string } | undefined;
    return same ? getJob(same.id)! : enqueueJob(j.projectId, j.type, j.payload);
  });
}

export function requestCancel(id: string): boolean {
  return transaction(() => {
    const { changes } = db().prepare(`UPDATE jobs SET cancel_requested=1 WHERE id=? AND status IN ('queued','running')`).run(id);
    db().prepare(`UPDATE jobs SET status='cancelled', message='Cancelled', finished_at=? WHERE id=? AND status='queued'`).run(now(), id);
    return !!changes;
  });
}

/* ------------------------------ renders ----------------------------- */

export type RenderRow = {
  id: string;
  projectId: string;
  version: number;
  label: string;
  mode: Mode;
  timeline: Timeline;
  path: string;
  thumb: string | null;
  duration: number | null;
  width: number | null;
  height: number | null;
  sizeBytes: number | null;
  renderMs: number | null;
  jobId: string | null;
  timelineHash: string | null;
  /** What was asked for, before subject tracking. The same request again reuses this file. */
  requestHash: string | null;
  measurement: Measurement | null;
  createdAt: number;
};

function rowToRender(r: any): RenderRow {
  return {
    id: r.id,
    projectId: r.project_id,
    version: r.version,
    label: r.label,
    mode: r.mode,
    timeline: JSON.parse(r.timeline),
    path: r.path,
    thumb: r.thumb,
    duration: r.duration,
    width: r.width,
    height: r.height,
    sizeBytes: r.size_bytes,
    renderMs: r.render_ms,
    jobId: r.job_id,
    timelineHash: r.timeline_hash,
    requestHash: r.request_hash,
    measurement: json<Measurement>(r.measurement),
    createdAt: r.created_at,
  };
}

export function nextRenderVersion(projectId: string): number {
  const r = db().prepare(`SELECT MAX(version) v FROM renders WHERE project_id=?`).get(projectId) as { v: number | null };
  return (r.v ?? 0) + 1;
}

export function addRender(r: Omit<RenderRow, "createdAt" | "requestHash" | "measurement"> & Partial<Pick<RenderRow, "requestHash" | "measurement">>): RenderRow {
  db()
    .prepare(
      `INSERT INTO renders (id,project_id,version,label,mode,timeline,path,thumb,duration,width,height,size_bytes,render_ms,job_id,timeline_hash,request_hash,measurement,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      r.id,
      r.projectId,
      r.version,
      r.label,
      r.mode,
      JSON.stringify(r.timeline),
      r.path,
      r.thumb,
      r.duration,
      r.width,
      r.height,
      r.sizeBytes,
      r.renderMs,
      r.jobId,
      r.timelineHash,
      r.requestHash ?? null,
      r.measurement ? JSON.stringify(r.measurement) : null,
      now(),
    );
  touchProject(r.projectId);
  return getRender(r.id)!;
}

export function getRender(id: string): RenderRow | null {
  const r = db().prepare(`SELECT * FROM renders WHERE id=?`).get(id);
  return r ? rowToRender(r) : null;
}

export function getRenderByJob(jobId: string): RenderRow | null {
  const r = db().prepare(`SELECT * FROM renders WHERE job_id=? ORDER BY version DESC LIMIT 1`).get(jobId);
  return r ? rowToRender(r) : null;
}

export function findRender(projectId: string, requestHash: string): RenderRow | null {
  const r = db().prepare(`SELECT * FROM renders WHERE project_id=? AND request_hash=? ORDER BY version DESC LIMIT 1`).get(projectId, requestHash);
  return r ? rowToRender(r) : null;
}

export function setMeasurement(renderId: string, m: Measurement) {
  db().prepare(`UPDATE renders SET measurement=? WHERE id=?`).run(JSON.stringify(m), renderId);
}

export function listRenders(projectId: string): RenderRow[] {
  return db()
    .prepare(`SELECT * FROM renders WHERE project_id=? ORDER BY version DESC`)
    .all(projectId)
    .map(rowToRender);
}

/* ------------------------------ events ------------------------------ */

export type EventActor = "ai" | "user" | "system";
export type LogEvent = {
  id: number;
  projectId: string;
  ts: number;
  actor: EventActor;
  tool: string;
  action: string;
  detail: string | null;
  durationMs: number | null;
};

export function logEvent(e: Omit<LogEvent, "id" | "ts"> & { ts?: number }) {
  db()
    .prepare(`INSERT INTO events (project_id,ts,actor,tool,action,detail,duration_ms) VALUES (?,?,?,?,?,?,?)`)
    .run(e.projectId, e.ts ?? now(), e.actor, e.tool, e.action, e.detail, e.durationMs);
}

export function listEvents(projectId: string): LogEvent[] {
  return (db().prepare(`SELECT * FROM events WHERE project_id=? ORDER BY id`).all(projectId) as any[]).map((r) => ({
    id: r.id,
    projectId: r.project_id,
    ts: r.ts,
    actor: r.actor,
    tool: r.tool,
    action: r.action,
    detail: r.detail,
    durationMs: r.duration_ms,
  }));
}
