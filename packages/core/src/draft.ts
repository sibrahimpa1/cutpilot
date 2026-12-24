import { randomUUID } from "node:crypto";
import { db, getProject, getRender, listAssets, listRenders, logEvent, touchProject, transaction, type EventActor } from "./db";
import { prepareTimeline } from "./edit/anchors";
import { CLEANUP, findCleanup, itemStates, samePlan, type PlanItem } from "./edit/plan";
import { UserError } from "./errors";
import { applyOps, describeOp, type EditContext } from "./revise";
import { Timeline, type RevisionOp } from "./types";

/*
 * The working edit. Every change is a stored step, so undo and redo survive a reload, and every write
 * names the revision it was made on: two tabs, or a person and an assistant, cannot overwrite each other.
 */

export type DraftStep = { n: number; label: string; actor: EventActor; ts: number };
export type Draft = { rev: number; pos: number; timeline: Timeline; steps: DraftStep[]; notes?: string[] };

const MAX_STEPS = 300;

export class StaleDraftError extends UserError {
  constructor(public draft: Draft) {
    super("The edit changed in the meantime. Check it and try again.", 409);
  }
}

export function editContext(projectId: string): EditContext {
  return { brief: getProject(projectId)?.brief, assets: Object.fromEntries(listAssets(projectId).map((a) => [a.id, { kind: a.kind, path: a.path, duration: a.duration, words: a.transcript?.words }])) };
}

/** The working edit, started from the latest version the first time. null until something was rendered. */
export function getDraft(projectId: string): Draft | null {
  return transaction(() => {
    const d = db();
    let row = d.prepare(`SELECT rev,pos FROM drafts WHERE project_id=?`).get(projectId) as { rev: number; pos: number } | undefined;
    if (!row) {
      const latest = listRenders(projectId)[0];
      if (!latest) return null;
      write(projectId, 0, `Version ${latest.version}`, "system", latest.timeline);
      d.prepare(`INSERT INTO drafts (project_id,rev,pos) VALUES (?,1,0)`).run(projectId);
      row = { rev: 1, pos: 0 };
    }
    const steps = d.prepare(`SELECT n,label,actor,ts FROM draft_steps WHERE project_id=? ORDER BY n`).all(projectId) as DraftStep[];
    const t = d.prepare(`SELECT timeline FROM draft_steps WHERE project_id=? AND n=?`).get(projectId, row.pos) as { timeline: string };
    return { ...row, timeline: JSON.parse(t.timeline), steps };
  });
}

function write(projectId: string, n: number, label: string, actor: EventActor, timeline: Timeline) {
  db()
    .prepare(`INSERT INTO draft_steps (project_id,n,label,actor,timeline,ts) VALUES (?,?,?,?,?,?)`)
    .run(projectId, n, label.slice(0, 200), actor, JSON.stringify(prepareTimeline(timeline)), Date.now());
}

/** Lock, check the revision, change. `rev` null skips the check (the change does not depend on what is there). */
function change(projectId: string, rev: number | null, fn: (d: Draft) => string[] | void): Draft {
  return transaction(() => {
    if (!getProject(projectId)) throw new UserError("Project not found", 404);
    const d = getDraft(projectId);
    if (!d) throw new UserError("There is no edit yet. Run the workflow first.", 409);
    if (rev != null && rev !== d.rev) throw new StaleDraftError(d);
    const notes = fn(d);
    db().prepare(`UPDATE drafts SET rev=rev+1 WHERE project_id=?`).run(projectId);
    touchProject(projectId);
    return { ...getDraft(projectId)!, ...(notes?.length ? { notes } : {}) };
  });
}

function pushStep(projectId: string, d: Draft, label: string, actor: EventActor, timeline: Timeline) {
  const store = db();
  store.prepare(`DELETE FROM draft_steps WHERE project_id=? AND (n>? OR n<?)`).run(projectId, d.pos, d.pos - MAX_STEPS);
  write(projectId, d.pos + 1, label, actor, timeline);
  store.prepare(`UPDATE drafts SET pos=? WHERE project_id=?`).run(d.pos + 1, projectId);
}

/** Apply operations as one undoable step. If nothing would change, no step is added and the reason comes back in `notes`. */
export function editDraft(projectId: string, rev: number, ops: RevisionOp[], label?: string, actor: EventActor = "user"): Draft {
  let same: { draft: Draft; notes: string[] } | null = null;
  const done = transaction(() => {
    const now = getDraft(projectId);
    if (now && now.rev === rev) {
      const r = applyOps(now.timeline, ops, editContext(projectId));
      if (JSON.stringify(r.timeline) === JSON.stringify(now.timeline)) {
        same = { draft: now, notes: r.notes };
        return null;
      }
    }
    return change(projectId, rev, (d) => {
      const r = applyOps(d.timeline, ops, editContext(projectId));
      const checked = Timeline.safeParse(r.timeline);
      if (!checked.success) throw new UserError("That change would leave the edit in a broken state.");
      const text = label ?? ops.map(describeOp).join(", ");
      pushStep(projectId, d, text, actor, r.timeline);
      logEvent({ projectId, actor, tool: "Editor", action: "Edit", detail: text, durationMs: null });
      return r.notes;
    });
  });
  return done ?? { ...same!.draft, notes: same!.notes };
}

/** Undo, redo, or jump to any step. */
export function moveInHistory(projectId: string, rev: number, to: "undo" | "redo" | number): Draft {
  return change(projectId, rev, (d) => {
    const n = to === "undo" ? d.pos - 1 : to === "redo" ? d.pos + 1 : to;
    if (!d.steps.some((s) => s.n === n)) throw new UserError(to === "undo" ? "Nothing to undo." : to === "redo" ? "Nothing to redo." : "That step no longer exists.", 409);
    db().prepare(`UPDATE drafts SET pos=? WHERE project_id=?`).run(n, projectId);
  });
}

/** Continue from an earlier version. The current edit stays one undo away. */
export function openVersion(projectId: string, rev: number | null, renderId: string, label?: string, actor: EventActor = "user"): Draft {
  const r = getRender(renderId);
  if (!r || r.projectId !== projectId) throw new UserError("Version not found in this project", 404);
  return change(projectId, rev, (d) => pushStep(projectId, d, label ?? `Opened version ${r.version}`, actor, r.timeline));
}

/** A finished workflow run becomes the current edit. What was there before is one undo away. */
export function adoptRender(projectId: string, renderId: string, label: string) {
  const r = getRender(renderId);
  const d = getDraft(projectId); // starts from the latest version when there was no draft
  if (!r || !d || JSON.stringify(prepareTimeline(r.timeline)) === JSON.stringify(d.timeline)) return;
  openVersion(projectId, null, renderId, label, "system");
}

/** Store subject tracking on the current step. It fills in a detail and is not an edit to undo. */
export function fillFraming(projectId: string, tracked: Timeline): boolean {
  return transaction(() => {
    const d = getDraft(projectId);
    if (!d || d.timeline.aspect !== tracked.aspect) return false;
    let hit = false;
    for (const c of d.timeline.clips) {
      const t = tracked.clips.find((x) => x.id === c.id && x.src === c.src && x.in === c.in && x.out === c.out);
      if (t?.crop && !c.crop) [c.crop, hit] = [t.crop, true];
    }
    if (!hit) return false;
    db().prepare(`UPDATE draft_steps SET timeline=? WHERE project_id=? AND n=?`).run(JSON.stringify(d.timeline), projectId, d.pos);
    // The revision stays: nobody's change may be refused because a background job added framing.
    return true;
  });
}

/* ---------------------------- proposals ---------------------------- */

export type Proposal = {
  id: string;
  projectId: string;
  request: string;
  /** Who planned it: a model id, or "rules". */
  planner: string;
  note: string | null;
  items: PlanItem[];
  applied: string[];
  status: "open" | "applied" | "dismissed";
  createdAt: number;
};

const toProposal = (r: any): Proposal => ({
  id: r.id,
  projectId: r.project_id,
  request: r.request,
  planner: r.planner,
  note: r.note,
  items: JSON.parse(r.items),
  applied: JSON.parse(r.applied),
  status: r.status,
  createdAt: r.created_at,
});

export function addProposal(p: { projectId: string; request: string; planner: string; note: string | null; items: PlanItem[]; jobId?: string | null }): Proposal {
  return transaction(() => {
    // A job that was interrupted after saving its proposal must not save a second one.
    const known = p.jobId ? db().prepare(`SELECT * FROM proposals WHERE job_id=?`).get(p.jobId) : null;
    if (known) return toProposal(known);
    const id = randomUUID().slice(0, 8);
    db()
      .prepare(`INSERT INTO proposals (id,project_id,request,planner,note,items,job_id,created_at) VALUES (?,?,?,?,?,?,?,?)`)
      .run(id, p.projectId, p.request, p.planner, p.note, JSON.stringify(p.items), p.jobId ?? null, Date.now());
    return getProposal(p.projectId, id)!;
  });
}

/** Suggest what a clean-up would cut. Asking again gives the same open suggestion, or a new one in its place if the edit changed. */
export function proposeCleanup(projectId: string): Proposal | null {
  return transaction(() => {
    const d = getDraft(projectId);
    if (!d) throw new UserError("There is no edit yet. Run the workflow first.", 409);
    const items = findCleanup(d.timeline);
    const open = listProposals(projectId).filter((p) => p.status === "open" && p.request === CLEANUP);
    const known = items.length ? open.find((p) => !p.applied.length && samePlan(p.items, items)) : undefined;
    for (const p of open) if (p !== known) dismissProposal(projectId, p.id);
    return known ?? (items.length ? addProposal({ projectId, request: CLEANUP, planner: "rules", note: null, items }) : null);
  });
}

export function getProposal(projectId: string, id: string): Proposal | null {
  const r = db().prepare(`SELECT * FROM proposals WHERE id=? AND project_id=?`).get(id, projectId);
  return r ? toProposal(r) : null;
}

export function listProposals(projectId: string, limit = 20): Proposal[] {
  return db().prepare(`SELECT * FROM proposals WHERE project_id=? ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(projectId, limit).map(toProposal);
}

/** Accept some or all items of a proposal as one step. Items that no longer apply are refused, not skipped silently. */
export function applyProposal(projectId: string, id: string, rev: number, itemIds?: string[], actor: EventActor = "user"): Draft {
  return transaction(() => {
    const p = getProposal(projectId, id);
    if (!p) throw new UserError("Suggestion not found", 404);
    if (p.status !== "open") throw new UserError("This suggestion was already handled.", 409);
    const chosen = p.items.filter((i) => !p.applied.includes(i.id) && (!itemIds || itemIds.includes(i.id)));
    if (!chosen.length) throw new UserError("Pick at least one change.");
    const d = getDraft(projectId);
    if (!d) throw new UserError("There is no edit yet. Run the workflow first.", 409);
    if (d.rev !== rev) throw new StaleDraftError(d);
    const ctx = editContext(projectId);
    itemStates(d.timeline, chosen, ctx).forEach((s, k) => {
      if (s.state === "gone") throw new UserError(`"${chosen[k].label}" no longer applies: ${s.message}`, 409);
    });
    const label = chosen.length === 1 ? chosen[0].label : `${p.request.slice(0, 80)} (${chosen.length} changes)`;
    const next = editDraft(projectId, rev, chosen.flatMap((i) => i.ops), label, actor);
    const applied = [...p.applied, ...chosen.map((i) => i.id)];
    db().prepare(`UPDATE proposals SET applied=?, status=? WHERE id=?`).run(JSON.stringify(applied), applied.length === p.items.length ? "applied" : "open", id);
    return next;
  });
}

export function dismissProposal(projectId: string, id: string) {
  const { changes } = db().prepare(`UPDATE proposals SET status='dismissed' WHERE id=? AND project_id=? AND status='open'`).run(id, projectId);
  if (!changes) throw new UserError("This suggestion was already handled.", 409);
}
