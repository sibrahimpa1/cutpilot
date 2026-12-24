import data from "../snapshot/data.json";
import { ApiError } from "../../web/lib/error";
import { createStandIn, type Snapshot } from "./standin";

/* Takes the place of apps/web/lib/client.ts: the same calls, answered in this browser. */

export { ApiError } from "../../web/lib/error";
export { fmtDur, fmtSize, tc, timeAgo, usd } from "../../web/lib/format";

const BASE = import.meta.env.BASE_URL;
/** An address of the app under the folder the demo is served from. The first page is the project, the list is one up. */
export const at = (href: string) => (href === "/" ? `${BASE}projects/` : `${BASE}${href.replace(/^\//, "")}/`);

export const standIn = createStandIn(data as unknown as Snapshot, window.localStorage, BASE);

export async function api<T = any>(url: string, init?: { method?: string; json?: unknown; headers?: HeadersInit; body?: BodyInit }): Promise<T> {
  const { status, body } = standIn.request(init?.method ?? "GET", url, init?.json);
  if (status >= 400) throw new ApiError(body.error, status, body);
  return body as T;
}
export const post = <T = any>(url: string, json: unknown = {}) => api<T>(url, { method: "POST", json });

export const fileUrl = (p?: string | null) => (p ? BASE + p : "");
export const thumbUrl = (p: string, t: number) => `${BASE}${p.replace(/\.\w+$/, "")}/${Math.min(data.stills.count - 1, Math.max(0, Math.round(t / data.stills.every)))}.jpg`;
export const peaksUrl = (p: string) => `${BASE}${p.replace(/\.\w+$/, "")}.peaks`;
export const logUrl = (_projectId: string) => "";

export const DEMO: boolean = true;
export const resetDemo = () => {
  standIn.reset();
  window.location.assign(BASE);
};
export const upload = (_projectId: string, _file: File, _onProgress: (p: number) => void): Promise<never> => Promise.reject(new Error("The demo takes no files."));
