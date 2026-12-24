import { z } from "zod";
import { deleteProject, getProject, Mode, updateProject, UserError } from "@cutpilot/core";
import { body, fail, handle, ok } from "@/lib/server";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const Param = z.union([z.string().max(4000), z.number(), z.boolean(), z.null(), z.array(z.string().max(80)).max(200)]);
const Body = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  brief: z.string().max(4000).optional(),
  mode: Mode.optional(),
  budgetUsd: z.number().min(0).max(10_000).nullable().optional(),
  node: z
    .object({
      mode: Mode.optional(),
      id: z.string().max(40),
      params: z.record(z.string().regex(/^[a-zA-Z]{1,40}$/), Param).optional(),
      position: z.object({ x: z.number(), y: z.number() }).optional(),
    })
    .optional(),
});

export async function PATCH(req: Request, { params }: Ctx) {
  return handle(async () => {
    const { id } = await params;
    if (!getProject(id)) return fail("Project not found", 404);
    const b = await body(req, Body);
    // Merged against the stored project inside one transaction, so two saves at once both survive.
    updateProject(id, (p) => {
      const patch: ReturnType<Extract<Parameters<typeof updateProject>[1], Function>> = {};
      if (b.name) patch.name = b.name;
      if (b.brief !== undefined) patch.brief = b.brief;
      if (b.budgetUsd !== undefined) patch.budgetUsd = b.budgetUsd;
      if (b.mode) patch.mode = b.mode;
      if (b.node) {
        const graphs = structuredClone(p.graphs);
        const node = graphs[b.node.mode ?? p.mode].nodes.find((n) => n.id === b.node!.id);
        if (!node) throw new UserError("Unknown step");
        node.params = { ...node.params, ...b.node.params };
        if (b.node.position) node.position = b.node.position;
        patch.graphs = graphs;
      }
      return patch;
    });
    return ok({ ok: true });
  });
}

export async function DELETE(_req: Request, { params }: Ctx) {
  return handle(async () => (deleteProject((await params).id) ? ok({ ok: true }) : fail("Project not found", 404)));
}
