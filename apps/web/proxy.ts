import { NextResponse, type NextRequest } from "next/server";
import { checkAccess } from "@/lib/guard";

const OPEN = new Set(["/api/health", "/api/ready", "/api/session", "/sign-in"]);

function csp(nonce: string) {
  const dev = process.env.NODE_ENV === "development";
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    `connect-src 'self'${dev ? " ws:" : ""}`,
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const denied = checkAccess(req);
  // The sign-in and health routes skip the session check, never the host and origin checks.
  if (denied && !(denied.status === 401 && OPEN.has(pathname))) {
    if (denied.status === 401 && !pathname.startsWith("/api/")) return NextResponse.redirect(new URL("/sign-in", req.url));
    return NextResponse.json({ error: denied.error }, { status: denied.status });
  }
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const policy = csp(nonce);
  const headers = new Headers(req.headers);
  headers.set("Content-Security-Policy", policy);
  headers.set("x-nonce", nonce);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set("Content-Security-Policy", policy);
  return res;
}

export const config = {
  // Uploads are guarded in their own route: a request that passes through here is buffered in memory.
  matcher: ["/((?!_next/static|_next/image|icon.svg|api/projects/[^/]+/assets).*)"],
};
