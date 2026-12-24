import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync } from "node:fs";
import path from "node:path";
import { dataDir, UserError } from "@cutpilot/core";

// A timeline asks for dozens of small files at once: share duplicate requests and run a few FFmpegs at a time.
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

/** A file under data/<folder> that is made once and then reused. `make` writes to the path it is given. */
export async function cached(folder: string, key: string, ext: string, make: (tmp: string) => Promise<unknown>): Promise<string> {
  const out = path.join(dataDir(), folder, createHash("sha1").update(key).digest("hex") + ext);
  if (existsSync(out)) return out;
  if (!inFlight.has(out)) {
    if (waiting.length >= MAX_WAITING) throw new UserError("Busy, try again", 503);
    mkdirSync(path.dirname(out), { recursive: true });
    const tmp = out.slice(0, -ext.length) + `.${randomUUID().slice(0, 8)}.part${ext}`;
    inFlight.set(out, slot(() => make(tmp)).then(() => renameSync(tmp, out)).finally(() => inFlight.delete(out)));
  }
  await inFlight.get(out);
  return out;
}
