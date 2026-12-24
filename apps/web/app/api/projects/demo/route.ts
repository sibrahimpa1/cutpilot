import { createDemoProject, enqueueJob } from "@cutpilot/core";
import { handle, ok } from "@/lib/server";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Make the fictional interview, open it as a project and start the first cut. */
export async function POST() {
  return handle(async () => {
    const p = await createDemoProject();
    enqueueJob(p.id, "run_workflow", { mode: "edit" });
    return ok({ id: p.id }, { status: 201 });
  });
}
