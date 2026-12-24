import { clock } from "../revise";
import { clipDuration, clipStarts, timelineDuration, type Clip, type Timeline } from "../types";
import { sourceKey } from "./anchors";

/** A stretch of one version, and where the same material plays in the other one. */
export type Segment = { start: number; end: number; other: number | null; clip: string };

/** Split `a` into stretches that also play in `b` and stretches that do not. */
export function matchSegments(a: Timeline, b: Timeline): Segment[] {
  const out: Segment[] = [];
  const bStarts = clipStarts(b);
  clipStarts(a).forEach((start, i) => {
    const c = a.clips[i];
    // Every cut edge in b that falls inside this clip divides it.
    const same = b.clips.map((x, k) => ({ x, at: bStarts[k] })).filter(({ x }) => sourceKey(x) === sourceKey(c) && x.out > c.in + 0.01 && x.in < c.out - 0.01);
    const edges = [...new Set([c.in, c.out, ...same.flatMap(({ x }) => [x.in, x.out])])].filter((e) => e >= c.in && e <= c.out).sort((p, q) => p - q);
    for (let k = 0; k < edges.length - 1; k++) {
      const [from, to] = [edges[k], edges[k + 1]];
      if (to - from < 0.02) continue;
      const hit = same.find(({ x }) => from >= x.in - 0.001 && to <= x.out + 0.001);
      const seg: Segment = { start: start + from - c.in, end: start + to - c.in, other: hit ? hit.at + from - hit.x.in : null, clip: c.id };
      const last = out[out.length - 1];
      if (last && last.clip === seg.clip && last.other != null && seg.other != null && Math.abs(last.other + (last.end - last.start) - seg.other) < 0.02) last.end = seg.end;
      else out.push(seg);
    }
  });
  return out;
}

/** The moment in `b` that shows what `a` shows at `t`. Where b lacks it, the nearest earlier shared moment. */
export function matchTime(segments: Segment[], t: number): { time: number; exact: boolean } {
  let fallback = 0;
  for (const s of segments) {
    if (s.start > t) break;
    if (s.other == null) continue;
    if (t < s.end) return { time: s.other + t - s.start, exact: true };
    fallback = s.other + s.end - s.start;
  }
  return { time: fallback, exact: false };
}

const text = (c: Clip) => {
  const words = c.words.filter((w) => w.end > c.in && w.start < c.out).map((w) => w.text.trim());
  return words.length ? `"${words.slice(0, 6).join(" ")}${words.length > 6 ? "…" : ""}"` : (c.label ?? "a clip");
};

/** What changed from `a` to `b`, in words. */
export function describeChanges(a: Timeline, b: Timeline): string[] {
  const out: string[] = [];
  const lost = matchSegments(a, b).filter((s) => s.other == null && s.end - s.start > 0.1);
  const gained = matchSegments(b, a).filter((s) => s.other == null && s.end - s.start > 0.1);
  const list = (segs: Segment[], t: Timeline, verb: string) => {
    for (const s of segs) {
      const c = t.clips.find((x) => x.id === s.clip)!;
      const whole = s.end - s.start > clipDuration(c) - 0.05;
      out.push(`${verb} ${(s.end - s.start).toFixed(1)} s at ${clock(s.start)}${whole ? `, ${text(c)}` : ""}`);
    }
  };
  list(lost, a, "Removed");
  list(gained, b, "Added");
  const order = matchSegments(b, a).flatMap((s) => (s.other == null ? [] : [s.other]));
  if (order.some((x, i) => i > 0 && x < order[i - 1])) out.push("Order of clips changed");
  if (a.aspect !== b.aspect) out.push(`Format ${a.aspect} to ${b.aspect}`);
  if (a.captions.style !== b.captions.style) out.push(`Captions ${a.captions.style} to ${b.captions.style}`);
  for (const r of b.captions.replacements) if (!a.captions.replacements.some((x) => x.find === r.find && x.replace === r.replace)) out.push(`Caption "${r.find}" reads "${r.replace}"`);
  const titles = (t: Timeline) => t.titles.map((x) => x.text);
  for (const x of titles(a)) if (!titles(b).includes(x)) out.push(`Title "${x}" removed`);
  for (const x of titles(b)) if (!titles(a).includes(x)) out.push(`Title "${x}" added`);
  const cut = (b.cutaways?.length ?? 0) - (a.cutaways?.length ?? 0);
  if (cut) out.push(`${Math.abs(cut)} cutaway${Math.abs(cut) > 1 ? "s" : ""} ${cut > 0 ? "added" : "removed"}`);
  if (!!a.music !== !!b.music) out.push(b.music ? "Music added" : "Music removed");
  else if (a.music && b.music && a.music.volume !== b.music.volume) out.push(`Music ${Math.round(a.music.volume * 100)}% to ${Math.round(b.music.volume * 100)}%`);
  if ((a.loudness ?? null) !== (b.loudness ?? null)) out.push(b.loudness == null ? "Loudness as mixed" : `Loudness set to ${b.loudness} LUFS`);
  if ((a.transition?.type ?? "cut") !== (b.transition?.type ?? "cut")) out.push(b.transition?.type === "crossfade" ? "Crossfades instead of cuts" : "Cuts instead of crossfades");
  const framed = b.clips.filter((c) => {
    const was = a.clips.find((x) => x.id === c.id);
    return was && ((was.zoom ?? 1) !== (c.zoom ?? 1) || was.cx !== c.cx || (was.gain ?? 1) !== (c.gain ?? 1));
  }).length;
  if (framed) out.push(`Framing or level changed on ${framed} clip${framed > 1 ? "s" : ""}`);
  const d = timelineDuration(b) - timelineDuration(a);
  if (Math.abs(d) >= 0.1) out.push(`${Math.abs(d).toFixed(1)} s ${d < 0 ? "shorter" : "longer"} overall`);
  return out;
}
