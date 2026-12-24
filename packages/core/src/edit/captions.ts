/*
 * Captions and titles as data and SVG. No Node imports: the renderer rasterises this SVG and the
 * browser preview shows the same SVG, so what you see while editing is what gets encoded.
 */

import { ASPECT_SIZE, clipDuration, clipStarts, timelineDuration, type CaptionStyle, type Timeline, type Title, type Word } from "../types";

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}']+/gu, "");

/** Map every clip's source-time words onto the final timeline clock, then apply caption replacements. */
export function timelineWords(t: Timeline): Word[] {
  const out: Word[] = [];
  const starts = clipStarts(t);
  t.clips.forEach((c, ci) => {
    const offset = starts[ci];
    for (const w of c.words ?? []) {
      if (w.end <= c.in || w.start >= c.out) continue;
      const start = offset + Math.max(0, w.start - c.in);
      const end = offset + Math.min(clipDuration(c), w.end - c.in);
      if (end - start < 0.02) continue;
      out.push({ text: w.text.trim(), start, end });
    }
  });
  return applyReplacements(out.filter((w) => w.text), t.captions.replacements);
}

export function applyReplacements(words: Word[], reps: { find: string; replace: string }[]): Word[] {
  let tokens = words.slice();
  for (const r of reps) {
    const find = r.find.trim().split(/\s+/).map(norm).filter(Boolean);
    if (!find.length) continue;
    const next: Word[] = [];
    for (let i = 0; i < tokens.length; ) {
      const slice = tokens.slice(i, i + find.length);
      if (slice.length === find.length && slice.every((w, k) => norm(w.text) === find[k])) {
        const trailing = /[.,!?;:]+$/.exec(slice[slice.length - 1].text)?.[0] ?? "";
        const replacement = r.replace.trim();
        if (replacement) {
          next.push({ text: replacement + trailing, start: slice[0].start, end: slice[slice.length - 1].end });
        }
        i += find.length;
      } else {
        next.push(tokens[i]);
        i++;
      }
    }
    tokens = next;
  }
  return tokens;
}

/* ------------------------------------------------------------------ */
/* 2. Caption chunks ("pages" of 1–2 lines)                           */
/* ------------------------------------------------------------------ */

export type Chunk = { words: Word[]; start: number; end: number };

/** Cuts to something else that was said. A caption must not run across one; across a removed "um" it may. */
export function speechBreaks(t: Timeline): number[] {
  const starts = clipStarts(t);
  return starts.filter((_, i) => {
    const [a, b] = [t.clips[i - 1], t.clips[i]];
    if (!a) return false;
    const gap = b.in - a.out;
    return a.src !== b.src || a.audioSrc !== b.audioSrc || gap < -0.05 || gap > 1.5;
  });
}

export function chunkWords(words: Word[], style: CaptionStyle, breaks: number[] = []): Chunk[] {
  if (style === "off" || !words.length) return [];
  const maxWords = style === "karaoke" ? 4 : 7;
  const chunks: Chunk[] = [];
  let cur: Word[] = [];
  const flush = () => {
    if (cur.length) chunks.push({ words: cur, start: cur[0].start, end: cur[cur.length - 1].end });
    cur = [];
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const prev = cur[cur.length - 1];
    if (prev && (w.start - prev.end > 0.6 || cur.length >= maxWords || breaks.some((b) => prev.start < b && w.start >= b - 0.01))) flush();
    cur.push(w);
    if (/[.!?]$/.test(w.text)) flush();
  }
  flush();
  // Hold each chunk until the next one starts when the gap is short, so captions don't flicker.
  for (let i = 0; i < chunks.length - 1; i++) {
    const gap = chunks[i + 1].start - chunks[i].end;
    if (gap > 0 && gap < 0.4) chunks[i].end = chunks[i + 1].start;
  }
  return chunks;
}

/* ------------------------------------------------------------------ */
/* 3. Overlay segments: piecewise-constant states on the timeline     */
/* ------------------------------------------------------------------ */

export type OverlayState = { title: Title | null; chunk: Chunk | null; active: number };
export type OverlaySegment = { start: number; end: number; state: OverlayState; key: string };

export function overlaySegments(t: Timeline, total: number): OverlaySegment[] {
  const chunks = chunkWords(timelineWords(t), t.captions.style, speechBreaks(t));
  const cuts = new Set<number>([0, total]);
  for (const ti of t.titles) [ti.start, ti.end].forEach((x) => cuts.add(x));
  for (const c of chunks) {
    cuts.add(c.start);
    cuts.add(c.end);
    if (t.captions.style === "karaoke") c.words.forEach((w) => (cuts.add(w.start), cuts.add(w.end)));
  }
  const times = [...cuts].filter((x) => x >= 0 && x <= total).sort((a, b) => a - b);
  const segs: OverlaySegment[] = [];
  let open = 0;
  for (let i = 0; i < times.length - 1; i++) {
    const a = times[i];
    const b = times[i + 1];
    // Too short to draw. The state before it holds on, so no time goes missing and later captions stay in sync.
    if (b - a < 1 / 60) {
      if (segs.length) segs[segs.length - 1].end = open = b;
      continue;
    }
    const mid = (a + b) / 2;
    const title = t.titles.find((x) => mid >= x.start && mid < x.end) ?? null;
    const chunk = chunks.find((c) => mid >= c.start && mid < c.end) ?? null;
    let active = -1;
    if (chunk && t.captions.style === "karaoke") {
      active = chunk.words.findIndex((w) => mid >= w.start && mid < w.end);
      if (active < 0) {
        // Between words: keep the last spoken word lit.
        for (let k = chunk.words.length - 1; k >= 0; k--) if (chunk.words[k].end <= mid) { active = k; break; }
      }
    }
    const key = JSON.stringify([title?.text ?? null, title?.position ?? null, chunk ? chunk.words.map((w) => w.text) : null, active]);
    const last = segs[segs.length - 1];
    if (last && last.key === key) last.end = b;
    else segs.push({ start: open, end: b, state: { title, chunk, active }, key });
    open = b;
  }
  return segs;
}

/* ------------------------------------------------------------------ */
/* 4. SVG                                                              */
/* ------------------------------------------------------------------ */

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Characters as wide as they are tall: Chinese, Japanese, Korean, full-width forms and emoji. */
const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}\u3000-\u303f\uff00-\uff60]/gu;
/** Length in average Latin letters (bold sans ≈ 0.58em). Marks that sit on another letter take no room. */
const letters = (s: string) => s.replace(/\p{M}/gu, "").length + (s.match(WIDE)?.length ?? 0) * (1 / 0.58 - 1);

/** Greedy word wrap using that estimate. */
export function wrap(words: string[], fontSize: number, maxWidth: number): number[][] {
  const lines: number[][] = [];
  let line: number[] = [];
  let width = 0;
  const space = fontSize * 0.3;
  words.forEach((w, i) => {
    const ww = letters(w) * fontSize * 0.58;
    if (line.length && width + space + ww > maxWidth) {
      lines.push(line);
      line = [];
      width = 0;
    }
    width += (line.length ? space : 0) + ww;
    line.push(i);
  });
  if (line.length) lines.push(line);
  return lines;
}

/** The stretch nearest to `at` where no title is up yet, so a new one is seen. */
export function titleSpot(t: Timeline, at: number, length = 3): { start: number; end: number } {
  const total = timelineDuration(t);
  const all = [...t.titles].sort((a, b) => a.start - b.start);
  const gaps: [number, number][] = [];
  let from = 0;
  for (const x of all) {
    if (x.start - from >= 0.5) gaps.push([from, x.start]);
    from = Math.max(from, x.end);
  }
  if (total - from >= 0.5) gaps.push([from, total]);
  const off = ([a, b]: [number, number]) => Math.max(0, a - at, at - (b - 0.5));
  const [a, b] = gaps.sort((x, y) => off(x) - off(y))[0] ?? [Math.min(at, Math.max(0, total - 0.5)), total];
  const start = Math.max(a, Math.min(at, b - Math.min(length, b - a)));
  return { start, end: Math.min(b, start + length) };
}

/** Where the title sits, in output pixels. */
export function titleLayout(title: Pick<Title, "text" | "position">, aspect: Timeline["aspect"]) {
  const { width: W, height: H } = ASPECT_SIZE[aspect];
  const portrait = H > W;
  const fs = portrait ? 66 : 62;
  const words = title.text.split(/\s+/).filter(Boolean);
  const lines = wrap(words, fs, W * 0.8).map((l) => l.map((i) => words[i]).join(" "));
  const lh = fs * 1.2;
  const h = lines.length * lh + fs * 0.8;
  const natural = Math.max(0, ...lines.map(letters)) * fs * 0.58 + fs * 1.4;
  const w = Math.min(W * 0.88, natural);
  const y = title.position === "center" ? (H - h) / 2 : portrait ? H * 0.12 : H * 0.08;
  return { x: (W - w) / 2, y, w, h, fs, lh, lines, tooWide: natural > W * 0.96 };
}

/** Where a caption chunk sits, in output pixels. `lines` hold word indexes. */
export function captionLayout(chunk: Pick<Chunk, "words">, aspect: Timeline["aspect"], style: CaptionStyle) {
  const { width: W, height: H } = ASPECT_SIZE[aspect];
  const portrait = H > W;
  const karaoke = style === "karaoke";
  const fs = portrait ? 78 : aspect === "1:1" ? 64 : 60;
  const words = chunk.words.map((w) => (karaoke ? w.text.toUpperCase() : w.text));
  const lines = wrap(words, fs, W * 0.84);
  const lh = fs * 1.22;
  const h = lines.length * lh;
  const y = (portrait ? H * 0.8 : H * 0.9) - h;
  const maxChars = Math.max(0, ...lines.map((l) => letters(l.map((i) => words[i]).join(" "))));
  const natural = maxChars * fs * 0.56 + fs * 1.2;
  const w = Math.min(W * 0.92, natural);
  return { x: (W - w) / 2, y, w, h, fs, lh, lines, words, tooWide: natural > W };
}

export function overlaySvg(state: OverlayState, t: Pick<Timeline, "aspect" | "captions">, font = "Arial"): string {
  const { width: W, height: H } = ASPECT_SIZE[t.aspect];
  const parts: string[] = [];

  if (state.title) {
    const { x, y: top, w, h, fs, lh, lines } = titleLayout(state.title, t.aspect);
    parts.push(`<rect x="${x}" y="${top}" width="${w}" height="${h}" rx="${fs * 0.45}" fill="#0B0F1A" fill-opacity="0.78"/>`);
    lines.forEach((l, li) => {
      const y = top + fs * 0.4 + lh * li + fs * 0.95;
      parts.push(
        `<text x="${W / 2}" y="${y}" text-anchor="middle" font-family="${esc(font)}" font-weight="800" font-size="${fs}" fill="#FFFFFF">${esc(l)}</text>`,
      );
    });
  }

  if (state.chunk && t.captions.style !== "off") {
    const karaoke = t.captions.style === "karaoke";
    const { x, y: top, w, h, fs, lh, lines, words } = captionLayout(state.chunk, t.aspect, t.captions.style);
    if (!karaoke) {
      parts.push(`<rect x="${x}" y="${top - fs * 0.35}" width="${w}" height="${h + fs * 0.6}" rx="${fs * 0.3}" fill="#000000" fill-opacity="0.6"/>`);
    }
    lines.forEach((l, li) => {
      const y = top + lh * li + fs * 0.9;
      const spans = l
        .map((i) => {
          const on = karaoke && i === state.active;
          const fill = on ? "#FFD84D" : "#FFFFFF";
          const size = on ? fs * 1.1 : fs;
          return `<tspan fill="${fill}" font-size="${size.toFixed(1)}">${esc(words[i])}</tspan>`;
        })
        .join(" ");
      const stroke = karaoke ? `stroke="#000000" stroke-width="${(fs * 0.14).toFixed(1)}" stroke-linejoin="round" paint-order="stroke"` : "";
      parts.push(
        `<text x="${W / 2}" y="${y}" text-anchor="middle" xml:space="preserve" font-family="${esc(font)}" font-weight="900" font-size="${fs}" ${stroke}>${spans}</text>`,
      );
    });
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${parts.join("")}</svg>`;
}
