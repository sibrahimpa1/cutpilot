import { retryJob } from "@cutpilot/core";
import { handle, ok } from "@/lib/server";

export const dynamic = "force-dynamic";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => ok(retryJob((await params).id), { status: 202 }));
}
