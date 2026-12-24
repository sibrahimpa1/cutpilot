import { z } from "zod";
import { enqueueJob, getProject, Mode } from "@cutpilot/core";
import { body, fail, handle, ok } from "@/lib/server";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const Body = z.object({
  mode: Mode.optional(),
  fromNodeId: z.string().max(40).nullish(),
  onlyNodeId: z.string().max(40).nullish(),
  force: z.boolean().optional(),
});

export async function POST(req: Request, { params }: Ctx) {
  return handle(async () => {
    const { id } = await params;
    const p = getProject(id);
    if (!p) return fail("Project not found", 404);
    const b = await body(req, Body);
    const mode = b.mode ?? p.mode;
    for (const n of [b.fromNodeId, b.onlyNodeId]) if (n && !p.graphs[mode].nodes.some((x) => x.id === n)) return fail("Unknown step");
    return ok(enqueueJob(id, "run_workflow", { mode, fromNodeId: b.fromNodeId ?? undefined, onlyNodeId: b.onlyNodeId ?? undefined, force: b.force }), { status: 202 });
  });
}
