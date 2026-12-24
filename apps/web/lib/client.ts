"use client";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public data: any,
  ) {
    super(message);
  }
}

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

const pad = (n: number) => String(n).padStart(2, "0");

/** Timecode at 30 fps: 0:07:12 is 7 seconds and 12 frames. */
export const tc = (s: number) => {
  const f = Math.max(0, Math.round(s * 30));
  return `${Math.floor(f / 1800)}:${pad(Math.floor(f / 30) % 60)}:${pad(f % 30)}`;
};

export const fmtDur = (s?: number | null) => {
  if (s == null || !Number.isFinite(s)) return "";
  if (s < 60) return `${s.toFixed(1)} s`;
  const r = Math.round(s);
  return `${Math.floor(r / 60)}:${pad(r % 60)}`;
};

export const fmtSize = (b?: number | null) => (b ? (b < 1e6 ? `${Math.round(b / 1e3)} KB` : `${(b / 1e6).toFixed(1)} MB`) : "");
export const usd = (n: number) => `$${n.toFixed(2)}`;

export const timeAgo = (ts: number) => {
  const d = (Date.now() - ts) / 1000;
  if (d < 60) return "just now";
  if (d < 3600) return `${Math.floor(d / 60)} min ago`;
  if (d < 86400) return `${Math.floor(d / 3600)} h ago`;
  return new Date(ts).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
};

export const fileUrl = (p?: string | null) => (p ? `/api/files?path=${encodeURIComponent(p)}` : "");
export const thumbUrl = (p: string, t: number) => `/api/thumb?path=${encodeURIComponent(p)}&t=${Math.max(0, t).toFixed(1)}`;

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
