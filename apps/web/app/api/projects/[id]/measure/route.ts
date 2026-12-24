import { z } from "zod";
import { enqueueJob, getRender } from "@cutpilot/core";
import { body, fail, handle, ok } from "@/lib/server";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/** Measure a version that was rendered before files were checked. */
export async function POST(req: Request, { params }: Ctx) {
  return handle(async () => {
    const { id } = await params;
    const { renderId } = await body(req, z.object({ renderId: z.string().max(80) }));
    if (getRender(renderId)?.projectId !== id) return fail("Version not found in this project", 404);
    return ok(enqueueJob(id, "measure", { renderId }), { status: 202 });
  });
}
