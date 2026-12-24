import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";
import { dataDir, extractFrame } from "@cutpilot/core";
import { fail, mediaFile } from "@/lib/server";

export const dynamic = "force-dynamic";

// A timeline asks for dozens of frames at once: share duplicate requests and run a few FFmpegs at a time.
const inFlight = new Map<string, Promise<void>>();
const MAX_PARALLEL = 3;
const MAX_WAITING = 200;
let running = 0;
const waiting: (() => void)[] = [];

async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= MAX_PARALLEL) await new Promise<void>((r) => waiting.push(r));
  else running++;
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

/** Cached frame grab: /api/thumb?path=<video>&t=<seconds> */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const file = mediaFile(url.searchParams.get("path"));
  const t = Number(url.searchParams.get("t") ?? 0);
  if (!file || !Number.isFinite(t) || t < 0 || t > 86400) return fail("Not found", 404);
  const at = Math.round(t * 5) / 5; // 0.2 s steps keep the cache small
  const out = path.join(dataDir(), "thumbs", createHash("sha1").update(`${file}@${at.toFixed(1)}`).digest("hex") + ".jpg");
  try {
    if (!existsSync(out)) {
      if (!inFlight.has(out)) {
        if (waiting.length >= MAX_WAITING) return fail("Busy, try again", 503);
        mkdirSync(path.dirname(out), { recursive: true });
        const tmp = out.replace(/\.jpg$/, `.${randomUUID().slice(0, 8)}.part.jpg`);
        const job = slot(() => extractFrame(file, at, tmp, 320)).then(() => renameSync(tmp, out));
        inFlight.set(out, job.finally(() => inFlight.delete(out)));
      }
      await inFlight.get(out);
    }
    return new Response(readFileSync(out), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=86400" } });
  } catch {
    return fail("No frame at that time", 404);
  }
}
