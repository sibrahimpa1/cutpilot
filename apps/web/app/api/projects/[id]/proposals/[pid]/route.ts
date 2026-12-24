import { z } from "zod";
import { applyProposal, dismissProposal } from "@cutpilot/core";
import { body, handle, ok } from "@/lib/server";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string; pid: string }> };

const Body = z.union([
  z.object({ action: z.literal("apply"), rev: z.number().int().min(0), items: z.array(z.string().max(20)).max(500).optional() }),
  z.object({ action: z.literal("dismiss") }),
]);

export async function POST(req: Request, { params }: Ctx) {
  return handle(async () => {
    const { id, pid } = await params;
    const b = await body(req, Body);
    if (b.action === "apply") return ok(applyProposal(id, pid, b.rev, b.items));
    dismissProposal(id, pid);
    return ok({ ok: true });
  });
}
