import { estimateVisuals, getBudget, getProject, resolveProviders } from "@cutpilot/core";
import { fail, handle, ok } from "@/lib/server";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  return handle(async () => {
    const { id } = await params;
    if (!getProject(id)) return fail("Project not found", 404);
    return ok({ ...getBudget(id), estimate: estimateVisuals(id, resolveProviders().visuals) });
  });
}
