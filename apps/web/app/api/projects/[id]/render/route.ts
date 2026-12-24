import { z } from "zod";
import { Aspect, enqueueJob, getDraft, StaleDraftError } from "@cutpilot/core";
import { body, fail, handle, ok } from "@/lib/server";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const Body = z.object({ rev: z.number().int().min(0), formats: z.array(Aspect).min(1).max(3) });

/** Queue one render per format, all from the edit as it is now. */
export async function POST(req: Request, { params }: Ctx) {
  return handle(async () => {
    const { id } = await params;
    const b = await body(req, Body);
    const d = getDraft(id);
    if (!d) return fail("There is no edit yet. Run the workflow first.", 409);
    if (d.rev !== b.rev) throw new StaleDraftError(d);
    const jobs = [...new Set(b.formats)].map((aspect) => enqueueJob(id, "render", { timeline: d.timeline, aspect, label: d.pos ? d.steps.find((s) => s.n === d.pos)?.label : undefined }));
    return ok({ jobs: jobs.map((j) => j.id) }, { status: 202 });
  });
}
