import { readFileSync, writeFileSync } from "node:fs";
import { audioPeaks, UserError } from "@cutpilot/core";
import { cached } from "@/lib/cached";
import { fail, mediaFile } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Loudest sample per 1/20 s as one byte each, for drawing a waveform: /api/peaks?path=<media> */
export async function GET(req: Request) {
  const file = mediaFile(new URL(req.url).searchParams.get("path"));
  if (!file) return fail("Not found", 404);
  try {
    const out = await cached("peaks", file, ".bin", async (tmp) => writeFileSync(tmp, await audioPeaks(file)));
    return new Response(readFileSync(out), { headers: { "Content-Type": "application/octet-stream", "Cache-Control": "private, max-age=86400" } });
  } catch (e) {
    return e instanceof UserError ? fail(e.message, e.status) : fail("No sound in this file", 404);
  }
}
