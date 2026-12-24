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
