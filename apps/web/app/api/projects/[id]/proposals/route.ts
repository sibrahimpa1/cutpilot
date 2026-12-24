import { z } from "zod";
import { addProposal, enqueueJob, findCleanup, getDraft } from "@cutpilot/core";
import { body, fail, handle, ok } from "@/lib/server";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const Body = z.union([z.object({ instruction: z.string().trim().min(1).max(2000) }), z.object({ find: z.literal("cleanup") })]);

/** Ask for changes. They come back as a suggestion to review; the edit stays as it is. */
export async function POST(req: Request, { params }: Ctx) {
  return handle(async () => {
    const { id } = await params;
    const b = await body(req, Body);
    const d = getDraft(id);
    if (!d) return fail("There is no edit yet. Run the workflow first.", 409);
    if ("instruction" in b) return ok({ job: enqueueJob(id, "propose", b) }, { status: 202 });
    const items = findCleanup(d.timeline);
    if (!items.length) return ok({ proposal: null });
    return ok({ proposal: addProposal({ projectId: id, request: "Fillers and long pauses", planner: "rules", note: null, items }) }, { status: 201 });
  });
}
