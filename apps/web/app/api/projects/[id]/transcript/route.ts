import { getProject, listAssets } from "@cutpilot/core";
import { fail, handle, ok } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Every spoken word of the project's recordings, by asset. Kept out of the state, which is polled. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { id } = await params;
    if (!getProject(id)) return fail("Project not found", 404);
    return ok(Object.fromEntries(listAssets(id).flatMap((a) => (a.transcript ? [[a.id, a.transcript.words]] : []))));
  });
}
