import { clipDuration, clipStarts, timelineDuration, type RevisionOp, type Timeline } from "../types";
import { placeCutaways, sourceKey } from "./anchors";
import { captionLayout, chunkWords, speechBreaks, timelineWords, titleLayout } from "./captions";

/*
 * Delivery checks. `checkTimeline` reads the edit and runs while you work; `checkFile` judges what
 * FFmpeg measured on a finished MP4. A finding carries the operations that would fix it, when there are any.
 */

export type Finding = {
  id: string;
  rule: string;
  level: "problem" | "warning" | "note";
  message: string;
  /** Position in the edit, seconds. */
  at?: number;
  fix?: { label: string; ops: RevisionOp[] };
};

type Span = { start: number; end: number };
export type Measurement = {
  duration: number;
  videoDuration: number | null;
  audioDuration: number | null;
  lufs: number | null;
  truePeak: number | null;
  range: number | null;
  black: Span[];
  silence: Span[];
  frozen: Span[];
};

export const DEFAULT_LUFS = -14; // what the large video platforms normalise to
const MAX_CPS = 24;
const FLASH = 0.5;
const CLASH = 0.3; // titles of dissolving shots overlap by a little
const PUNCH_IN = 1.12;

const n1 = (x: number) => x.toFixed(1);

export function checkTimeline(t: Timeline): Finding[] {
  const out: Finding[] = [];
  const add = (rule: string, level: Finding["level"], key: string | number, message: string, at?: number, fix?: Finding["fix"]) =>
    out.push({ id: `${rule}:${key}`, rule, level, message, at, fix });
  const starts = clipStarts(t);
  const total = timelineDuration(t);
  const cutaways = placeCutaways(t);

  t.clips.forEach((c, i) => {
    const d = clipDuration(c);
    if (d < FLASH) add("flash", "warning", c.id, `Clip ${i + 1} lasts ${d.toFixed(2)} s and will read as a flicker.`, starts[i], t.clips.length > 1 ? { label: "Remove it", ops: [{ op: "delete_clips", ids: [c.id] }] } : undefined);

    // A cut through the middle of a word is audible.
    const inside = (x: number) => c.words.find((w) => x > w.start + 0.06 && x < w.end - 0.06);
    const first = inside(c.in);
    const last = inside(c.out);
    if (first || last) {
      const ops: RevisionOp[] = [{ op: "trim_to", id: c.id, in: first ? first.end : c.in, out: last ? last.start : c.out }];
      const w = (first ?? last)!;
      add("clipped-word", "warning", c.id, `The cut goes through the word "${w.text.trim()}".`, first ? starts[i] : starts[i] + d, { label: "Move the cut", ops });
    }

    // Same take, same framing, a piece missing in between: the picture jumps.
    const p = t.clips[i - 1];
    if (p && p.kind === "video" && c.kind === "video" && sourceKey(p) === sourceKey(c)) {
      const gap = Math.abs(c.in - p.out);
      const covered = cutaways.some((k) => k.start <= starts[i] - 0.04 && k.end >= starts[i] + 0.04);
      const soft = t.transition?.type === "crossfade";
      if (gap >= 0.02 && !covered && !soft && Math.abs((p.zoom ?? 1) - (c.zoom ?? 1)) < 0.05)
        add("jump-cut", "note", c.id, `Jump cut into clip ${i + 1}.`, starts[i], { label: "Punch in", ops: [{ op: "set_clip", id: c.id, zoom: (p.zoom ?? 1) > 1.05 ? 1 : PUNCH_IN }] });
    }
  });

  const chunks = chunkWords(timelineWords(t), t.captions.style, speechBreaks(t));
  for (const c of chunks) {
    const text = c.words.map((w) => w.text).join(" ");
    const cps = text.length / Math.max(0.05, c.end - c.start);
    if (cps > MAX_CPS) add("caption-speed", "note", n1(c.start), `"${text}" is on screen for ${n1(c.end - c.start)} s.`, c.start);
    const box = captionLayout(c, t.aspect, t.captions.style);
    if (box.tooWide) add("caption-width", "problem", n1(c.start), `"${text}" is wider than the ${t.aspect} frame.`, c.start);
  }
  if (t.captions.style === "off" && t.clips.some((c) => c.words.length)) {
    add("captions-off", "note", "all", "There is speech and captions are off.", undefined, { label: "Turn on", ops: [{ op: "set_caption_style", style: "block" }] });
  }

  t.titles.forEach((x, i) => {
    const id = x.id ?? String(i);
    const words = x.text.split(/\s+/).filter(Boolean).length;
    const next = t.titles.slice(i + 1).find((y) => y.start < x.end + 10 && y.start - x.start >= 0.5);
    const need = Math.min(total - x.start, 0.8 + words * 0.3);
    const room = (next?.start ?? total) - x.start;
    if (x.end - x.start < need - 0.05)
      add("title-time", "warning", id, `"${x.text}" needs about ${n1(need)} s to read and gets ${n1(x.end - x.start)} s.`, x.start, x.id && room >= need - 0.05 ? { label: "Hold longer", ops: [{ op: "update_title", id: x.id, end: x.start + need }] } : undefined);
    // Only one title is drawn at a time, so a second one waits unseen until the first is over.
    const under = t.titles.slice(0, i).find((y) => y.end - x.start > CLASH && x.end > y.start);
    if (under) {
      const fix = x.start - under.start >= 1 && under.id ? { label: "End the first sooner", ops: [{ op: "update_title", id: under.id, end: x.start } as RevisionOp] }
        : x.id && under.end < total - 1 ? { label: "Move it after", ops: [{ op: "update_title", id: x.id, start: under.end, end: Math.min(total, under.end + x.end - x.start) } as RevisionOp] } : undefined;
      add("title-clash", "problem", id, `"${x.text}" is hidden behind "${under.text}".`, x.start, fix);
    }
    const box = titleLayout(x, t.aspect);
    if (box.tooWide) add("title-width", "problem", id, `"${x.text}" is wider than the ${t.aspect} frame.`, x.start);
    const hit = chunks.find((c) => {
      if (c.end <= x.start || c.start >= x.end) return false;
      const b = captionLayout(c, t.aspect, t.captions.style);
      return box.y < b.y + b.h && b.y < box.y + box.h;
    });
    if (hit) add("title-overlap", "problem", id, `"${x.text}" covers the captions.`, Math.max(hit.start, x.start), x.id && x.position === "center" ? { label: "Move to top", ops: [{ op: "update_title", id: x.id, position: "top" }] } : undefined);
  });

  const speech = t.clips.some((c) => c.words.length);
  if (t.music && speech && t.music.duck === false && t.music.volume > 0.3) {
    add("music-level", "warning", "all", `Music plays at ${Math.round(t.music.volume * 100)}% under speech.`, undefined, { label: "Lower to 12%", ops: [{ op: "set_music_volume", volume: 0.12 }] });
  }
  return out.sort((a, b) => RANK[a.level] - RANK[b.level] || (a.at ?? 0) - (b.at ?? 0));
}

const RANK = { problem: 0, warning: 1, note: 2 };

export function checkFile(m: Measurement, t: Pick<Timeline, "loudness">): Finding[] {
  const out: Finding[] = [];
  const add = (f: Finding) => out.push(f);
  const target = t.loudness ?? DEFAULT_LUFS;
  const level = { label: `Set to ${target} LUFS`, ops: [{ op: "set_loudness", lufs: target } as RevisionOp] };
  if (m.lufs == null) add({ id: "silent", rule: "silent", level: "problem", message: "The file has no audible sound." });
  else if (Math.abs(m.lufs - target) > 1.5)
    add({ id: "loudness", rule: "loudness", level: "warning", message: `Loudness is ${n1(m.lufs)} LUFS; the target is ${target}.`, fix: t.loudness == null ? level : undefined });
  if (m.truePeak != null && m.truePeak > -1)
    add({ id: "true-peak", rule: "true-peak", level: "warning", message: `True peak is ${n1(m.truePeak)} dBTP; keep it under -1 to avoid distortion after upload.`, fix: t.loudness == null ? level : undefined });
  // The fade in and fade out are black on purpose.
  for (const b of m.black) if (b.start > 0.5 && b.end < m.duration - 0.5) add({ id: `black:${n1(b.start)}`, rule: "black", level: "problem", message: `Black picture for ${n1(b.end - b.start)} s.`, at: b.start });
  for (const s of m.silence) if (m.lufs != null && s.start > 0.5 && s.end < m.duration - 0.6) add({ id: `silence:${n1(s.start)}`, rule: "silence", level: "warning", message: `No sound for ${n1(s.end - s.start)} s.`, at: s.start });
  for (const f of m.frozen) add({ id: `frozen:${n1(f.start)}`, rule: "frozen", level: "note", message: `The picture stands still for ${n1(f.end - f.start)} s.`, at: f.start });
  if (m.videoDuration && m.audioDuration && Math.abs(m.videoDuration - m.audioDuration) > 0.25)
    add({ id: "av-length", rule: "av-length", level: "problem", message: `Picture and sound differ by ${Math.abs(m.videoDuration - m.audioDuration).toFixed(2)} s.` });
  return out.sort((a, b) => RANK[a.level] - RANK[b.level] || (a.at ?? 0) - (b.at ?? 0));
}
