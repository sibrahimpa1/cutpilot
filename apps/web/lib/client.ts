"use client";

import { ApiError } from "./error";

export { ApiError } from "./error";
export async function api<T = any>(url: string, init?: Omit<RequestInit, "body"> & { json?: unknown; body?: BodyInit }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: init?.json !== undefined ? { "Content-Type": "application/json", ...(init?.headers ?? {}) } : init?.headers,
      body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
    });
  } catch {
    throw new ApiError("The server does not answer.", 0, null);
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) window.location.href = "/sign-in";
  if (!res.ok) throw new ApiError(data.error ?? `${res.status} ${res.statusText}`, res.status, data);
  return data as T;
}
export const post = <T = any>(url: string, json: unknown = {}) => api<T>(url, { method: "POST", json });

export { fmtDur, fmtSize, tc, timeAgo, usd } from "./format";

export const fileUrl = (p?: string | null) => (p ? `/api/files?path=${encodeURIComponent(p)}` : "");
export const thumbUrl = (p: string, t: number) => `/api/thumb?path=${encodeURIComponent(p)}&t=${Math.max(0, t).toFixed(1)}`;

export const peaksUrl = (p: string) => `/api/peaks?path=${encodeURIComponent(p)}`;
export const logUrl = (projectId: string) => `/api/projects/${projectId}/log`;

/** The static demo (apps/demo) replaces this file with one that keeps projects in the browser. */
export const DEMO: boolean = false;
export const resetDemo = () => {};

/** Upload with progress. Resolves when the server has checked and stored the file. */
export function upload(projectId: string, file: File, onProgress: (p: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/projects/${projectId}/assets?name=${encodeURIComponent(file.name)}`);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onerror = () => reject(new Error("The upload was interrupted."));
    xhr.onload = () => {
      if (xhr.status < 300) return resolve();
      let msg = xhr.statusText;
      try {
        msg = JSON.parse(xhr.responseText).error;
      } catch {}
      reject(new Error(msg));
    };
    xhr.send(file);
  });
}
