import { scoreSentence, sentences } from "../providers/heuristics";
import { applyOps, type EditContext } from "../revise";
import { clipDuration, timelineDuration, type Clip, type RevisionOp, type Timeline, type Word } from "../types";
import { sourceKey } from "./anchors";

/*
 * Fit an edit to a length, a whole sentence at a time. Shorter: the weakest sentences go first. Longer: the
 * strongest unused ones come back from the recording. The first and the last line stay unless somebody drops them.
 */

type Span = { clip: string; from: number; to: number };
export type FitPart = {
  id: string;
  /** Where it plays: one stretch, or several when an "um" was cut out of the middle. */
  spans: Span[];
  text: string;
  /** Where it is in the recording. */
  from: number;
  to: number;
  seconds: number;
  /** Source of a sentence that is not in the edit yet. */
  assetId?: string;
  /** In the edit as it is now. */
  used: boolean;
  kept: boolean;
  /** Opening and ending. */
  fixed: boolean;
};
export type Fit = { parts: FitPart[]; ops: RevisionOp[]; seconds: number; shortest: number; longest: number };
export type FitChoice = { keep?: string[]; drop?: string[] };

type Part = FitPart & { src: string; words: Word[]; score: number; leans: boolean; shot: boolean; auto: boolean };

const LEAD = 0.12; // air left in front of a sentence
const TAIL = 0.35;
const SAME = 0.021;
const ENDS = /[.!?…。！？]["')\]”’]?$/;
/** A sentence that opens like this needs the one before it. */
const LEANS = /^(?:(?:um+|uh+|well|you know|i mean),?\s+)*(?:and|but|so|because|which|it|its|it's|they|this|that|that's|these|those|he|she|then|also)\b/i;
/** "Two: ..." makes no sense without "One: ...". */
const COUNTS = /^(?:two|three|four|five|six|second(?:ly)?|third(?:ly)?|next)\s*[:,]/i;

const r3 = (x: number) => Number(x.toFixed(3));
const say = (words: Word[]) => words.map((w) => w.text.trim()).join(" ");
const middle = (w: Word) => (w.start + w.end) / 2;
const value = (words: Word[], brief: string) => scoreSentence({ assetId: "", start: words[0].start, end: words[words.length - 1].end, text: say(words), words }, brief);

/** Sentences of a word stream. A pause in the middle of one does not split it when the transcript has punctuation. */
function whole(words: Word[]): Word[][] {
  const punctuated = words.some((w) => ENDS.test(w.text.trim()));
  const out: Word[][] = [];
  for (const s of sentences("", words)) {
    const last = out[out.length - 1];
    if (punctuated && last && !ENDS.test(last[last.length - 1].text.trim()) && s.words[0].start - last[last.length - 1].end < 1.5) last.push(...s.words);
    else out.push([...s.words]);
  }
  return out;
}

/** The edit as sentences and silent shots. Together they cover every clip from end to end. */
function inEdit(t: Timeline, brief: string): Part[] {
  const parts: Part[] = [];
  const speaks = t.clips.some((c) => c.words.some((w) => ENDS.test(w.text.trim())));
  t.clips.forEach((c, i) => {
    const before = t.clips[i - 1];
    const groups = whole(c.words.filter((w) => middle(w) >= c.in && middle(w) < c.out));
    let from = c.in;
    (groups.length ? groups : [[]]).forEach((words, k) => {
      const next = groups[k + 1]?.[0];
      const to = next ? r3(Math.min(next.start, Math.max(words[words.length - 1].end, next.start - LEAD))) : c.out;
      const span = { clip: c.id, from, to };
      const last = parts[parts.length - 1];
      // One sentence in two clips, because something was cut out of its middle, is still one sentence.
      const goesOn = k === 0 && speaks && words.length && last?.words.length && before && sourceKey(before) === sourceKey(c) && before.audioSrc === c.audioSrc
        && !ENDS.test(last.words[last.words.length - 1].text.trim()) && c.in - before.out > -0.05 && c.in - before.out < 1.5;
      if (goesOn) {
        last.spans.push(span);
        last.words.push(...words);
        last.to = to;
      } else
        parts.push({ id: `${c.id}@${from.toFixed(2)}`, spans: [span], text: "", seconds: 0, used: true, kept: true, fixed: false, src: sourceKey(c), assetId: c.assetId, from, to, words: [...words], score: 0, leans: false, shot: !words.length && !c.audioSrc, auto: true });
      from = to;
    });
  });
  parts.forEach((p, i) => {
    const b = parts[i - 1];
    p.text = say(p.words) || t.clips.find((c) => c.id === p.spans[0].clip)?.label || "";
    p.seconds = p.spans.reduce((n, s) => n + s.to - s.from, 0);
    p.score = p.words.length ? value(p.words, brief) : 0;
    p.leans = !!b && (COUNTS.test(p.text) || (LEANS.test(p.text) && b.src === p.src && p.from - b.to > -0.05 && p.from - b.to < 1.5));
  });
  return parts;
}

/** Where a stretch of a recording belongs in the edit: after what was said before it, or in front of what was said next. */
function place(clips: Pick<Clip, "in" | "out" | "assetId">[], assetId: string, from: number): number {
  for (let i = clips.length - 1; i >= 0; i--) if (clips[i].assetId === assetId && clips[i].out <= from + SAME) return i + 1;
  const next = clips.findIndex((c) => c.assetId === assetId && c.in > from);
  return next >= 0 ? next : Math.max(0, clips.length - 1);
}

/** Sentences of the recordings that the edit does not use, each with the place it would take. */
function unused(t: Timeline, ctx: EditContext, brief: string): { at: number; part: Part }[] {
  return Object.entries(ctx.assets ?? {}).flatMap(([assetId, a]) => {
    if (a.kind !== "video" || !a.words?.length) return [];
    const taken = t.clips.filter((c) => c.assetId === assetId);
    if (!taken.length) return [];
    const all = whole(a.words);
    return all.flatMap((words, i) => {
      if (words.some((w) => taken.some((c) => middle(w) >= c.in && middle(w) < c.out))) return [];
      const [start, end] = [words[0].start, words[words.length - 1].end];
      const [before, after] = [all[i - 1], all[i + 1]];
      let from = Math.max(0, before?.[before.length - 1].end ?? 0, start - LEAD);
      let to = Math.min(a.duration ?? Infinity, after ? Math.min(after[0].start, Math.max(end, after[0].start - LEAD)) : Infinity, end + TAIL);
      for (const c of taken) {
        if (c.out > from && c.out <= start + SAME) from = c.out;
        if (c.in < to && c.in >= end - SAME) to = c.in;
      }
      [from, to] = [r3(from), r3(to)];
      if (to - from < 0.3) return [];
      const at = place(t.clips, assetId, from);
      const text = say(words);
      return [{ at, part: { id: `${assetId}@${from.toFixed(2)}`, spans: [], text, seconds: to - from, assetId, used: false, kept: false, fixed: false, src: assetId, from, to, words, score: value(words, brief), leans: !!before && (COUNTS.test(text) || LEANS.test(text)), shot: false, auto: at > 0 && at < t.clips.length } }];
    });
  });
}

/** Everything that could play, in playing order. */
function lineUp(t: Timeline, ctx: EditContext): Part[] {
  const parts = inEdit(t, ctx.brief ?? "");
  const extra = unused(t, ctx, ctx.brief ?? "").sort((a, b) => a.at - b.at || (a.part.src === b.part.src ? a.part.from - b.part.from : 0));
  const out: Part[] = [];
  let next = 0;
  const upTo = (i: number) => {
    while (next < extra.length && extra[next].at <= i) out.push(extra[next++].part);
  };
  for (const p of parts) {
    upTo(t.clips.findIndex((c) => c.id === p.spans[0].clip));
    out.push(p);
  }
  upTo(Infinity);
  return out;
}

const CLIP = { kind: "video" as const, words: [] };

export function fitToLength(t: Timeline, target: number, ctx: EditContext = {}, choice: FitChoice = {}): Fit {
  const parts = lineUp(t, ctx);
  const [keep, drop] = [new Set(choice.keep), new Set(choice.drop)];
  const mine = parts.filter((p) => p.used);
  for (const p of [mine[0], mine[mine.length - 1]]) if (p) p.fixed = true;
  const stays = (p: Part) => !drop.has(p.id) && (p.fixed || keep.has(p.id));

  const audio = new Map(t.clips.map((c) => [c.id, c.audioSrc]));
  const length = (on: (p: Part) => boolean) => {
    const clips: Clip[] = [];
    for (const p of parts) {
      if (!on(p)) continue;
      for (const s of p.spans.length ? p.spans : [{ clip: "", from: p.from, to: p.to }]) {
        const last = clips[clips.length - 1];
        const audioSrc = audio.get(s.clip);
        if (last && last.src === p.src && last.audioSrc === audioSrc && Math.abs(last.out - s.from) < SAME) last.out = s.to;
        else clips.push({ ...CLIP, id: "", src: p.src, audioSrc, in: s.from, out: s.to });
      }
    }
    return timelineDuration({ clips, transition: t.transition });
  };
  /** How far a silent shot may shrink before it has to go. */
  const give = (p: Part) => (p.shot && p.kept ? Math.max(0, p.seconds - Math.max(Math.min(p.seconds, 1.5), p.seconds * 0.6)) : 0);
  const now = () => length((p) => p.kept);
  const spare = () => parts.reduce((n, p) => n + give(p), 0);
  const near = 0.05;

  for (const p of parts) p.kept = !drop.has(p.id) && (p.used || keep.has(p.id));
  const was = now();
  const taken: Part[] = [];
  if (was > target + near) {
    // Weakest first. What leans on a sentence goes with it.
    while (now() - spare() > target + near) {
      const weakest = parts.filter((p) => p.kept && !stays(p)).reduce<Part | null>((a, p) => (!a || p.score <= a.score ? p : a), null);
      if (!weakest) break;
      for (let i = parts.indexOf(weakest); i < parts.length && (parts[i] === weakest || parts[i].leans) && !(parts[i] !== weakest && stays(parts[i])); i++) {
        if (parts[i].kept) taken.push(parts[i]);
        parts[i].kept = false;
      }
    }
  }
  // Fill what is left: with what was just taken out, or with sentences the edit did not use.
  const pool = (was > target + near ? taken : parts.filter((p) => !p.kept && !p.used && p.auto && !drop.has(p.id))).sort((a, b) => b.score - a.score);
  for (let again = true; again; ) {
    again = false;
    for (const p of pool) {
      if (p.kept || (p.leans && !parts[parts.indexOf(p) - 1]?.kept)) continue;
      p.kept = true;
      if (now() <= target + near) again = true;
      else p.kept = false;
    }
  }
  if (!parts.some((p) => p.kept) && mine[0]) mine[0].kept = true;

  /* Operations: cuts, then shorter shots, then what comes back. */
  const ops: RevisionOp[] = [];
  const emptied: string[] = [];
  for (const c of t.clips) {
    const own = parts.flatMap((p) => p.spans.filter((s) => s.clip === c.id).map((s) => ({ ...s, kept: p.kept })));
    if (own.every((s) => !s.kept)) emptied.push(c.id);
    else
      for (let i = 0; i < own.length; i++) {
        if (own[i].kept) continue;
        const from = own[i].from;
        while (own[i + 1] && !own[i + 1].kept) i++;
        ops.push({ op: "cut_range", clip: c.id, from, to: own[i].to });
      }
  }
  for (let i = 0; i < emptied.length; i += 200) ops.unshift({ op: "delete_clips", ids: emptied.slice(i, i + 200) });
  const over = now() - target;
  const room = spare();
  if (over > near && room > 0)
    for (const p of parts) if (give(p)) ops.push({ op: "trim_to", id: p.spans[0].clip, in: p.from, out: r3(p.to - (give(p) / room) * Math.min(over, room)) });
  let after = applyOps(t, ops, ctx).timeline;
  const back: { assetId: string; from: number; to: number }[] = [];
  parts.forEach((p, i) => {
    if (!p.kept || p.used) return;
    const last = back[back.length - 1];
    // Neighbours come back in one piece.
    if (last && parts[i - 1].kept && !parts[i - 1].used && last.assetId === p.assetId && Math.abs(last.to - p.from) < SAME) last.to = p.to;
    else back.push({ assetId: p.assetId!, from: p.from, to: p.to });
  });
  for (const p of back) {
    const op: RevisionOp = { op: "insert_range", ...p, before: after.clips[place(after.clips, p.assetId, p.from)]?.id ?? null };
    ops.push(op);
    after = applyOps(after, [op], ctx).timeline;
  }

  const shortest = length(stays) - parts.reduce((n, p) => n + (stays(p) ? Math.max(0, p.shot ? p.seconds - Math.max(Math.min(p.seconds, 1.5), p.seconds * 0.6) : 0) : 0), 0);
  return {
    parts: parts.map(({ id, spans, text, from, to, seconds, assetId, used, kept, fixed }) => ({ id, spans, text, from, to, seconds, assetId, used, kept, fixed })),
    ops,
    seconds: timelineDuration(after),
    shortest,
    longest: length((p) => !drop.has(p.id) && (p.used || p.auto || keep.has(p.id))),
  };
}
