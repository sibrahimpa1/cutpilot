import { getJob, requestCancel } from "@cutpilot/core";
import { fail, handle, ok } from "@/lib/server";

export const dynamic = "force-dynamic";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { id } = await params;
    if (!getJob(id)) return fail("Job not found", 404);
    return ok({ ok: requestCancel(id) });
  });
}
