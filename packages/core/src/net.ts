import { lookup } from "node:dns/promises";
import { createWriteStream, renameSync, rmSync } from "node:fs";
import { isIP } from "node:net";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

/*
 * Outbound HTTP. Provider responses contain URLs we did not write (stock files, generated
 * video), so every hop is checked before it is requested: HTTPS only, public addresses only,
 * credentials only to the origin they belong to, and a ceiling on time and size.
 */

const V4_BLOCKED = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const;

const v4 = (ip: string) => ip.split(".").reduce((n, o) => n * 256 + Number(o), 0);

export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const n = v4(ip);
    return V4_BLOCKED.some(([net, bits]) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(v4(net) / 2 ** (32 - bits)));
  }
  const s = ip.toLowerCase();
  const mapped = /^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (mapped) return isPrivateAddress(mapped[1]);
  // Only global unicast (2000::/3) is public, minus the ranges that embed an IPv4 address.
  return !/^[23][0-9a-f]{3}:/.test(s) || s.startsWith("2002:");
}

type Resolve = (host: string) => Promise<string[]>;
const systemResolve: Resolve = async (host) => (await lookup(host, { all: true })).map((a) => a.address);

export async function assertPublicUrl(raw: string, resolve: Resolve = systemResolve): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("The provider returned an invalid URL.");
  }
  if (url.protocol !== "https:") throw new Error(`Refused a ${url.protocol} URL; only https is allowed.`);
  if (url.username || url.password) throw new Error("Refused a URL with embedded credentials.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [host] : await resolve(host);
  if (!addresses.length || addresses.some(isPrivateAddress)) throw new Error(`Refused to fetch from ${host}: not a public address.`);
  return url;
}

export type FetchOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Extra tries for network errors, 429 and 5xx. Leave at 0 for calls that cost money. */
  retries?: number;
  fetchImpl?: typeof fetch;
};

const deadline = (ms: number, signal?: AbortSignal) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms));

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const stop = () => (clearTimeout(t), reject(signal!.reason));
    const t = setTimeout(() => (signal?.removeEventListener("abort", stop), resolve()), ms);
    signal?.addEventListener("abort", stop, { once: true });
  });

/** fetch with a deadline and, where the caller allows it, bounded retries with backoff. */
export async function request(url: string, init: RequestInit = {}, o: FetchOptions = {}): Promise<Response> {
  const f = o.fetchImpl ?? fetch;
  for (let attempt = 0; ; attempt++) {
    const last = attempt >= (o.retries ?? 0);
    try {
      const res = await f(url, { ...init, signal: deadline(o.timeoutMs ?? 120_000, o.signal) });
      if (last || (res.status !== 429 && res.status < 500)) return res;
      await res.body?.cancel();
    } catch (e: any) {
      if (o.signal?.aborted || last) throw e?.name === "TimeoutError" ? new Error(`Timed out: ${new URL(url).host}`) : e;
    }
    await sleep(Math.min(8000, 500 * 2 ** attempt), o.signal);
  }
}

/** Download to disk. `auth` headers are sent only while the request stays on `authOrigin`. */
export async function download(
  raw: string,
  out: string,
  o: FetchOptions & { maxBytes?: number; auth?: Record<string, string>; authOrigin?: string; resolve?: Resolve } = {},
): Promise<string> {
  const max = o.maxBytes ?? 1024 ** 3;
  let url = await assertPublicUrl(raw, o.resolve);
  let res: Response;
  for (let hop = 0; ; hop++) {
    const headers = o.auth && url.origin === o.authOrigin ? o.auth : undefined;
    res = await request(url.href, { headers, redirect: "manual" }, { retries: 2, timeoutMs: 10 * 60_000, ...o });
    if (res.status < 300 || res.status >= 400) break;
    const next = res.headers.get("location");
    await res.body?.cancel();
    if (!next || hop >= 4) throw new Error("Download failed: too many redirects.");
    url = await assertPublicUrl(new URL(next, url).href, o.resolve);
  }
  if (!res.ok || !res.body) throw new Error(`Download failed: ${res.status} from ${url.host}`);
  if (Number(res.headers.get("content-length") ?? 0) > max) throw new Error("Download refused: file is too large.");
  await writeLimited(Readable.fromWeb(res.body as any), out, max);
  return out;
}

/** Stream to a temp file, enforce a size ceiling, and only then move it into place. */
export async function writeLimited(src: NodeJS.ReadableStream, out: string, max: number, tooLarge: () => Error = () => new Error("File is too large.")) {
  const tmp = `${out}.part`;
  let seen = 0;
  const gate = new Transform({
    transform(chunk, _enc, cb) {
      seen += chunk.length;
      cb(seen > max ? tooLarge() : null, chunk);
    },
  });
  try {
    await pipeline(src, gate, createWriteStream(tmp));
    renameSync(tmp, out);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}
