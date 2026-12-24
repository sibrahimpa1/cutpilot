import { applyOps, clock, cutRange, describeOp, findPhrase, phraseRange, type EditContext } from "../revise";
import { clipDuration, clipStarts, timelineDuration, type Clip, type RevisionOp, type Timeline } from "../types";
import { isPieceOf } from "./anchors";
import { fitToLength } from "./fit";

/** One change somebody can accept or leave. Its operations name clips by id, not by position. */
export type PlanItem = {
  id: string;
  label: string;
  /** Position in the edit it was planned on, seconds. */
  at: number | null;
  ops: RevisionOp[];
  /** Where the touched clips stood when this was planned: [in, out] by clip id. */
  expects?: Record<string, [number, number]>;
};

export type ItemState = { state: "ready" } | { state: "changed" | "gone"; message: string };

const spoken = (c: Clip, from: number, to: number) =>
  c.words
    .filter((w) => w.start >= from - 0.05 && w.end <= to + 0.05)
    .map((w) => w.text.trim())
    .join(" ");

const short = (s: string) => (s.split(" ").length > 7 ? `${s.split(" ").slice(0, 6).join(" ").replace(/[.,;:]+$/, "")}…` : s);

/**
 * Turn a plan written against positions ("remove clip 3") into separate items written against ids.
 * Each one can then be accepted alone, and still means the same thing if the edit changed meanwhile.
 */
export function bindPlan(base: Timeline, ops: RevisionOp[], ctx: EditContext = {}): { items: PlanItem[]; notes: string[] } {
  const items: PlanItem[] = [];
  const notes: string[] = [];
  let t = base;
  const root = (id: string) => base.clips.find((c) => isPieceOf(id, c.id))?.id ?? id;
  const push = (label: string, bound: RevisionOp[], clip?: Clip, at?: number) => {
    const original = clip && base.clips.find((c) => c.id === root(clip.id));
    items.push({
      id: `i${items.length + 1}`,
      label,
      at: at ?? (clip ? (clipStarts(base)[base.clips.findIndex((c) => c.id === root(clip.id))] ?? null) : null),
      ops: bound,
      ...(original ? { expects: { [original.id]: [original.in, original.out] as [number, number] } } : {}),
    });
  };
  /** Pieces only exist once earlier items are accepted, so changes to them are written against the clip they came from. */
  const cut = (c: Clip, from: number, to: number): RevisionOp => ({ op: "cut_range", clip: root(c.id), from, to });
  const whole = (c: Clip) => base.clips.some((x) => x.id === c.id);
  const remove = (c: Clip): RevisionOp[] => [whole(c) ? { op: "delete_clips", ids: [c.id] } : cut(c, c.in, c.out)];
  const trim = (c: Clip, from: number, to: number): RevisionOp[] =>
    whole(c) ? [{ op: "trim_to", id: c.id, in: from, out: to }] : [...(from > c.in ? [cut(c, c.in, from)] : []), ...(to < c.out ? [cut(c, to, c.out)] : [])];
  const name = (c: Clip) => {
    const i = base.clips.findIndex((x) => x.id === root(c.id));
    return i < 0 ? "a clip" : `clip ${i + 1} (${clock(clipStarts(base)[i])})`;
  };
  const position = (c: Clip, at: number) => {
    const i = base.clips.findIndex((x) => x.id === root(c.id));
    return i < 0 ? 0 : clipStarts(base)[i] + Math.max(0, at - base.clips[i].in);
  };

  for (const op of ops) {
    const count = items.length;
    switch (op.op) {
      case "remove_clip": {
        const c = t.clips[op.index];
        if (c) push(`Remove ${name(c)}`, remove(c), c);
        break;
      }
      case "move_clip": {
        const c = t.clips[op.index];
        if (!c) break;
        const rest = t.clips.filter((x) => x !== c);
        const before = rest[op.to]?.id ?? null;
        push(`Move ${name(c)} ${before ? `before ${name(rest[op.to])}` : "to the end"}`, [{ op: "place_clip", id: c.id, before }], c);
        break;
      }
      case "trim_clip": {
        const c = t.clips[op.index];
        if (c) push(`Trim ${name(c)} by ${(op.head + op.tail).toFixed(1)} s`, trim(c, c.in + op.head, c.out - op.tail), c);
        break;
      }
      case "remove_phrase":
        for (const h of findPhrase(t, op.text)) {
          const c = t.clips[h.clip];
          const r = phraseRange(c, h.start, h.end);
          push(`Cut "${spoken(c, h.start, h.end)}"`, [cut(c, r.from, r.to)], c, position(c, h.start));
        }
        break;
      case "target_duration": {
        const fit = fitToLength(t, op.seconds, ctx);
        for (const o of fit.ops) {
          if (o.op === "insert_range") {
            const next = t.clips.find((c) => c.id === o.before);
            for (const p of fit.parts.filter((p) => p.kept && !p.used && p.assetId === o.assetId && p.from >= o.from - 0.01 && p.from < o.to))
              push(`Bring back "${short(p.text)}", ${p.seconds.toFixed(1)} s`, [{ ...o, from: p.from, to: p.to }], undefined, next ? position(next, next.in) : timelineDuration(base));
          } else if (o.op === "trim_to") {
            const c = t.clips.find((x) => x.id === o.id)!;
            push(`Shorten ${name(c)} by ${(c.out - o.out).toFixed(1)} s`, trim(c, c.in, o.out), c);
          } else if (o.op === "delete_clips") {
            for (const c of t.clips.filter((x) => o.ids.includes(x.id))) push(`Remove ${name(c)}, ${clipDuration(c).toFixed(1)} s`, remove(c), c);
          } else if (o.op === "cut_range") {
            const c = t.clips.find((x) => x.id === o.clip)!;
            push(`Cut "${short(spoken(c, o.from, o.to))}", ${(o.to - o.from).toFixed(1)} s`, [cut(c, o.from, o.to)], c, position(c, o.from));
          }
        }
        break;
      }
      default:
        push(describeOp(op), [op]);
    }
    const r = applyOps(t, [op], ctx);
    notes.push(...r.notes);
    if (JSON.stringify(r.timeline) === JSON.stringify(t)) items.length = count; // nothing would change
    t = r.timeline;
  }
  return { items, notes };
}

/** Does an item still make sense on the edit as it is now? */
export function itemState(t: Timeline, item: PlanItem, ctx: EditContext = {}): ItemState {
  const r = applyOps(t, item.ops, ctx);
  if (JSON.stringify(r.timeline) === JSON.stringify(t)) return { state: "gone", message: r.notes[0] ?? "Already the case." };
  for (const [id, [from, to]] of Object.entries(item.expects ?? {})) {
    const now = t.clips.find((c) => c.id === id);
    const overwrites = item.ops.some((o) => o.op === "trim_to" && o.id === id);
    if (overwrites && now && (Math.abs(now.in - from) > 0.02 || Math.abs(now.out - to) > 0.02)) {
      return { state: "changed", message: "You trimmed this clip after the suggestion was made." };
    }
  }
  return { state: "ready" };
}

/** States for a whole list. An item may build on the ones before it, so it is judged after them as well. */
export function itemStates(t: Timeline, items: PlanItem[], ctx: EditContext = {}): ItemState[] {
  let after = t;
  return items.map((i) => {
    const alone = itemState(t, i, ctx);
    const inOrder = alone.state === "gone" ? itemState(after, i, ctx) : alone;
    after = applyOps(after, i.ops, ctx).timeline;
    return inOrder;
  });
}

/** What the clean-up is called in the list of suggestions. */
export const CLEANUP = "Fillers and long pauses";
/** Do two suggestions ask for the same operations? */
export const samePlan = (a: PlanItem[], b: PlanItem[]) => JSON.stringify(a.map((i) => i.ops)) === JSON.stringify(b.map((i) => i.ops));

const FILLER = /^(um+|uh+|erm|er|ah|hm+|mhm)$/i;
const bare = (s: string) => s.toLowerCase().replace(/[^\p{L}']+/gu, "");
/** Pauses longer than this are shortened to KEEP_PAUSE. */
export const LONG_PAUSE = 0.8;
const KEEP_PAUSE = 0.35;

/** Filler words and long pauses, each as its own change. */
export function findCleanup(t: Timeline): PlanItem[] {
  const items: PlanItem[] = [];
  const starts = clipStarts(t);
  t.clips.forEach((c, i) => {
    const words = c.words.filter((w) => w.end > c.in && w.start < c.out);
    const at = (x: number) => starts[i] + Math.max(0, x - c.in);
    const add = (label: string, from: number, to: number) =>
      cutRange(c, from, to).length && items.push({ id: `i${items.length + 1}`, label, at: at(from), ops: [{ op: "cut_range", clip: c.id, from, to }] });
    words.forEach((w, k) => {
      const text = bare(w.text);
      const next = words[k + 1];
      if (FILLER.test(text)) {
        const r = phraseRange(c, w.start, w.end);
        add(`Cut "${w.text.trim().replace(/[.,]+$/, "")}"`, r.from, r.to);
      } else if (text === "you" && next && bare(next.text) === "know" && /,$/.test(next.text.trim())) {
        const r = phraseRange(c, w.start, next.end);
        add('Cut "you know"', r.from, r.to);
      }
      if (next && next.start - w.end > LONG_PAUSE) add(`Shorten a ${(next.start - w.end).toFixed(1)} s pause`, w.end + KEEP_PAUSE / 2, next.start - KEEP_PAUSE / 2);
    });
  });
  return items;
}
