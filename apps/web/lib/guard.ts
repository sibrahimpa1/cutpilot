import { createHmac, timingSafeEqual } from "node:crypto";

/*
 * Who may talk to this server.
 *  - Without CUTPILOT_TOKEN it answers only on loopback names. That also stops DNS rebinding, where a
 *    public page points its own hostname at 127.0.0.1.
 *  - With CUTPILOT_TOKEN any hostname works, and every request needs the session cookie or the bearer token.
 *  - Writes must come from this origin, so another site open in the browser cannot start a paid run.
 */

export const SESSION_COOKIE = "cutpilot_session";

const same = (a: string, b: string) => {
  // Compare digests: equal length, constant time.
  const h = (s: string) => createHmac("sha256", "cutpilot-compare").update(s).digest();
  return timingSafeEqual(h(a), h(b));
};

export const sessionValue = (token: string) => createHmac("sha256", token).update("cutpilot-session-v1").digest("hex");
export const accessToken = () => process.env.CUTPILOT_TOKEN?.trim() || null;
export const tokenMatches = (given: string, token: string) => same(given, token);

const hostname = (host: string) => host.replace(/:\d+$/, "").toLowerCase();
const isLoopback = (host: string) => {
  const h = hostname(host);
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h.endsWith(".localhost");
};

export type Denied = { status: 401 | 403; error: string };
type Input = { method: string; headers: Headers };

export function checkAccess(req: Input, token = accessToken()): Denied | null {
  const host = req.headers.get("host") ?? "";
  if (!token && !isLoopback(host)) return { status: 403, error: "Set CUTPILOT_TOKEN to open CutPilot from another address than localhost." };

  if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    const site = req.headers.get("sec-fetch-site");
    const origin = req.headers.get("origin");
    let originHost: string | null = null;
    try {
      originHost = origin ? new URL(origin).host : null;
    } catch {
      originHost = "invalid";
    }
    if ((site && site !== "same-origin" && site !== "none") || (originHost !== null && originHost !== host.toLowerCase())) {
      return { status: 403, error: "Cross-site request refused." };
    }
  }

  if (token) {
    const bearer = /^Bearer (.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
    const cookie = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([0-9a-f]+)`).exec(req.headers.get("cookie") ?? "")?.[1];
    if (!(bearer && same(bearer, token)) && !(cookie && same(cookie, sessionValue(token)))) return { status: 401, error: "Sign in first." };
  }
  return null;
}
