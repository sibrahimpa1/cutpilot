import { z } from "zod";
import { enqueueJob, getProject, getRender, listRenders, RevisionOp } from "@cutpilot/core";
import { body, fail, handle, ok } from "@/lib/server";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const Body = z.object({
  instruction: z.string().trim().max(2000).optional(),
  ops: z.array(RevisionOp).max(200).optional(),
  baseRenderId: z.string().max(80).nullish(),
});

export async function POST(req: Request, { params }: Ctx) {
  return handle(async () => {
    const { id } = await params;
    if (!getProject(id)) return fail("Project not found", 404);
    if (!listRenders(id).length) return fail("Render the workflow once before revising.");
    const b = await body(req, Body);
    if (!b.instruction && !b.ops?.length) return fail("Send an instruction or ops");
    if (b.baseRenderId && getRender(b.baseRenderId)?.projectId !== id) return fail("Version not found in this project", 404);
    return ok(enqueueJob(id, "revise", { instruction: b.instruction, ops: b.ops, baseRenderId: b.baseRenderId ?? undefined }), { status: 202 });
  });
}
