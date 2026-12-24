import { realpathSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { dataDir, loadEnv, StaleDraftError, UserError } from "@cutpilot/core";
import { ZodError, type ZodType } from "zod";

loadEnv();

export const ok = (data: unknown, init?: ResponseInit) => Response.json(data, init);
export const fail = (message: string, status = 400) => Response.json({ error: message }, { status });

const SERVED = /\.(mp4|mov|m4v|mkv|webm|avi|wav|mp3|m4a|aac|ogg|flac|png|jpe?g|webp)$/i;

/** Resolve a media path. Only media files under data/projects are served: never the database, models or other files. */
export function mediaFile(p: string | null): string | null {
  if (!p || !SERVED.test(p)) return null;
  try {
    const root = realpathSync(path.join(dataDir(), "projects"));
    const abs = realpathSync(path.resolve(p)); // follows symlinks, so a link cannot point out of the folder
    return abs.startsWith(root + path.sep) && SERVED.test(abs) ? abs : null;
  } catch {
    return null;
  }
}

/** URL the browser can load a data file from. */
export const fileUrl = (p: string | null | undefined) => (p ? `/api/files?path=${encodeURIComponent(p)}` : null);

const MAX_JSON = 256 * 1024;

/** Read a JSON body with a size ceiling and check it against a schema. */
export async function body<T>(req: Request, schema: ZodType<T>): Promise<T> {
  const tooLarge = () => new UserError("The request is too large.", 413);
  if (Number(req.headers.get("content-length") ?? 0) > MAX_JSON) throw tooLarge();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (req.body) {
    for await (const c of req.body as any as AsyncIterable<Uint8Array>) {
      size += c.length;
      if (size > MAX_JSON) throw tooLarge();
      chunks.push(c);
    }
  }
  const text = Buffer.concat(chunks).toString("utf8");
  let json: unknown = {};
  if (text.trim()) {
    try {
      json = JSON.parse(text);
    } catch {
      throw new UserError("The request body is not valid JSON.");
    }
  }
  return schema.parse(json);
}

/** Known problems keep their message. Anything else is logged and answered with a reference, not the details. */
export async function handle(fn: () => Promise<Response> | Response): Promise<Response> {
  try {
    return await fn();
  } catch (e: any) {
    if (e instanceof StaleDraftError) return Response.json({ error: e.message, draft: e.draft }, { status: 409 });
    if (e instanceof UserError) return fail(e.message, e.status);
    if (e instanceof ZodError) {
      const i = e.issues[0];
      return fail(`${i.path.join(".") || "request"}: ${i.message}`);
    }
    const ref = randomUUID().slice(0, 8);
    console.error(`[web] ${ref}`, e);
    return fail(`Something went wrong on the server (ref ${ref}).`, 500);
  }
}
