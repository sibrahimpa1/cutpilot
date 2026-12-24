import { z } from "zod";
import { editDraft, enqueueJob, getDraft, listJobs, moveInHistory, openVersion, RevisionOp, type Draft } from "@cutpilot/core";
import { body, fail, handle, ok } from "@/lib/server";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const Rev = z.number().int().min(0);
const Body = z.union([
  z.object({ rev: Rev, ops: z.array(RevisionOp).min(1).max(1000), label: z.string().trim().min(1).max(200).optional() }),
  z.object({ rev: Rev, history: z.union([z.literal("undo"), z.literal("redo"), z.number().int().min(0)]) }),
  z.object({ rev: Rev, version: z.string().max(80) }),
]);

export async function GET(_req: Request, { params }: Ctx) {
  return handle(async () => {
    const d = getDraft((await params).id);
    return d ? ok(d) : fail("There is no edit yet. Run the workflow first.", 404);
  });
}

/** Change the working edit. `rev` is the revision the change was made on; an outdated one gets a 409 with the current edit. */
export async function POST(req: Request, { params }: Ctx) {
  return handle(async () => {
    const { id } = await params;
    const b = await body(req, Body);
    let d: Draft;
    if ("ops" in b) d = editDraft(id, b.rev, b.ops, b.label);
    else if ("history" in b) d = moveInHistory(id, b.rev, b.history);
    else d = openVersion(id, b.rev, b.version);
    // A narrower frame, or footage new to it, needs the subject tracked. That takes a while, so a worker does it.
    const untracked = d.timeline.aspect !== "16:9" && d.timeline.clips.some((c) => c.kind === "video" && !c.crop && c.cx == null);
    if (untracked && !listJobs(id, 20).some((j) => j.type === "frame" && j.status === "queued")) enqueueJob(id, "frame", {});
    return ok(d);
  });
}
