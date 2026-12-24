import { z } from "zod";
import { UserError } from "@cutpilot/core";
import { accessToken, SESSION_COOKIE, sessionValue, tokenMatches } from "@/lib/guard";
import { body, handle, ok } from "@/lib/server";

export const dynamic = "force-dynamic";

const WINDOW_MS = 60_000;
const MAX_FAILURES = 8;
let failures: number[] = [];

export async function POST(req: Request) {
  return handle(async () => {
    const token = accessToken();
    if (!token) return ok({ ok: true });
    failures = failures.filter((t) => Date.now() - t < WINDOW_MS);
    if (failures.length >= MAX_FAILURES) throw new UserError("Too many attempts. Wait a minute.", 429);
    const b = await body(req, z.object({ token: z.string().max(500) }));
    if (!tokenMatches(b.token, token)) {
      failures.push(Date.now());
      throw new UserError("That token is not right.", 401);
    }
    const secure = new URL(req.url).protocol === "https:" || req.headers.get("x-forwarded-proto") === "https";
    return ok(
      { ok: true },
      { headers: { "Set-Cookie": `${SESSION_COOKIE}=${sessionValue(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${secure ? "; Secure" : ""}` } },
    );
  });
}
