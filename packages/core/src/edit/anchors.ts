import { clipDuration, clipStarts, timelineDuration, type Clip, type Cutaway, type Timeline } from "../types";

/** Pieces of a split clip keep its id plus a suffix ("c2" becomes "c2a" and "c2b"). */
export const isPieceOf = (id: string, root: string) => id === root || (id.startsWith(root) && /^[ab]+$/.test(id.slice(root.length)));

/** What two clips must share to be the same recording. */
export const sourceKey = (c: Pick<Clip, "assetId" | "src">) => c.assetId ?? c.src;

/** Where a moment of a clip's source sits in the edit. If the moment was cut out, the next piece that is still there. */
export function anchorTime(t: Timeline, a: { clip: string; at: number }): number | null {
  const starts = clipStarts(t);
  let next: number | null = null;
  let nextIn = Infinity;
  for (let i = 0; i < t.clips.length; i++) {
    const c = t.clips[i];
    if (!isPieceOf(c.id, a.clip)) continue;
    if (a.at >= c.in - 0.001 && a.at < c.out - 0.001) return starts[i] + Math.max(0, a.at - c.in);
    if (c.in >= a.at && c.in < nextIn) [next, nextIn] = [starts[i], c.in];
  }
  return next;
}

/** The clip and source time playing at a moment of the edit. */
export function clipAt(t: Timeline, time: number): { index: number; clip: Clip; at: number } | null {
  if (!t.clips.length) return null;
  const starts = clipStarts(t);
  let i = starts.length - 1;
  while (i > 0 && starts[i] > time + 1e-6) i--;
  const clip = t.clips[i];
  return { index: i, clip, at: clip.in + Math.min(clipDuration(clip), Math.max(0, time - starts[i])) };
}

export type PlacedCutaway = Cutaway & { start: number; end: number };

/** Cutaways on the edit's clock, clipped to the running time and to each other. */
export function placeCutaways(t: Timeline): PlacedCutaway[] {
  const total = timelineDuration(t);
  const placed = (t.cutaways ?? [])
    .map((c) => ({ c, start: anchorTime(t, c) }))
    .filter((x): x is { c: Cutaway; start: number } => x.start != null)
    .sort((a, b) => a.start - b.start)
    .map(({ c, start }) => ({ ...c, start, end: Math.min(total, start + (c.out - c.in)) }));
  for (let i = 0; i < placed.length - 1; i++) placed[i].end = Math.min(placed[i].end, placed[i + 1].start);
  return placed.filter((c) => c.end - c.start > 0.05);
}

/** Give titles ids and check shape, so every item can be addressed. */
export function prepareTimeline(t: Timeline): Timeline {
  const used = new Set(t.titles.map((x) => x.id));
  let n = 1;
  const nextId = () => {
    while (used.has(`t${n}`)) n++;
    used.add(`t${n}`);
    return `t${n}`;
  };
  return { ...t, titles: t.titles.map((x) => (x.id ? x : { ...x, id: nextId() })) };
}
