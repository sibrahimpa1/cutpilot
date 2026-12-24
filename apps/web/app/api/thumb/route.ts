import { readFileSync } from "node:fs";
import { extractFrame, UserError } from "@cutpilot/core";
import { cached } from "@/lib/cached";
import { fail, mediaFile } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Cached frame grab: /api/thumb?path=<video>&t=<seconds> */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const file = mediaFile(url.searchParams.get("path"));
  const t = Number(url.searchParams.get("t") ?? 0);
  if (!file || !Number.isFinite(t) || t < 0 || t > 86400) return fail("Not found", 404);
  const at = Math.round(t * 5) / 5; // 0.2 s steps keep the cache small
  try {
    const out = await cached("thumbs", `${file}@${at.toFixed(1)}`, ".jpg", (tmp) => extractFrame(file, at, tmp, 320));
    return new Response(readFileSync(out), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=86400" } });
  } catch (e) {
    return e instanceof UserError ? fail(e.message, e.status) : fail("No frame at that time", 404);
  }
}
