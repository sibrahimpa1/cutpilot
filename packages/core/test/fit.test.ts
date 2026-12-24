import { describe, expect, it } from "vitest";
import { fitToLength } from "../src/edit/fit";
import { bindPlan, findCleanup } from "../src/edit/plan";
import { applyOps, type EditContext } from "../src/revise";
import { timelineDuration, type Timeline, type Word } from "../src/types";
import { clip, timeline } from "./helpers";

/** A talk of sentences, one after the other: words of 0.4 s, 0.3 s between sentences. */
function talk(lines: string[]): { words: Word[]; at: [number, number][]; duration: number } {
  const all: Word[] = [];
  const at: [number, number][] = [];
  let now = 0.2;
  for (const l of lines) {
    const from = now;
    for (const text of l.split(" ")) all.push({ text, start: now, end: (now += 0.4) - 0.02 });
    at.push([from, now]);
    now += 0.3;
  }
  return { words: all, at, duration: now + 0.5 };
}
const LINES = [
  "Welcome to the garden show.",
  "We begin with the soil.",
  "The biggest mistake is watering your plants every single day.",
  "It drowns the roots before you notice.",
  "My uncle has a red bicycle.",
  "Always check the soil with a finger first.",
  "Thanks for watching and see you soon.",
];
const T = talk(LINES);
const ctx: EditContext = { brief: "watering plants and soil", assets: { v: { kind: "video", path: "/v.mp4", duration: T.duration, words: T.words } } };
const part = (id: string, from: number, to: number) => clip(id, T.at[from][0] - 0.1, T.at[to][1] + 0.1, T.words.filter((w) => w.start >= T.at[from][0] - 0.01 && w.end <= T.at[to][1] + 0.01), { assetId: "v", src: "/v.mp4" });
const whole = () => timeline([part("c1", 0, 6)]);
const lines = (t: Timeline) => t.clips.flatMap((c) => c.words.map((w) => w.text)).join(" ").match(/[^.]+\./g)!.map((s) => s.trim());
const fitted = (t: Timeline, s: number, choice = {}) => {
  const f = fitToLength(t, s, ctx, choice);
  return { f, t: applyOps(t, f.ops, ctx) };
};

describe("fit to length", () => {
  it("keeps the opening and the ending, drops the weakest, and never cuts into a sentence", () => {
    const { f, t } = fitted(whole(), 14);
    const said = lines(t.timeline);
    expect(said[0]).toBe(LINES[0]);
    expect(said.at(-1)).toBe(LINES[6]);
    expect(said).not.toContain(LINES[4]);
    expect(said.every((s) => LINES.includes(s))).toBe(true);
    expect(f.seconds).toBeLessThanOrEqual(14.05);
    expect(t.notes).toEqual([]);
  });

  it("takes along a sentence that leans on one that goes", () => {
    for (let s = 4; s < 20; s += 0.5) {
      const said = lines(fitted(whole(), s).t.timeline);
      if (said.includes(LINES[3])) expect(said).toContain(LINES[2]);
    }
  });

  it("changes nothing at the length the edit already has", () => {
    expect(fitToLength(whole(), timelineDuration(whole()), ctx).ops).toEqual([]);
  });

  it("brings back unused sentences in the order they were said, between the opening and the ending", () => {
    const short = timeline([part("c1", 0, 0), part("c2", 6, 6)]);
    const { f, t } = fitted(short, 60);
    expect(lines(t.timeline)).toEqual(LINES);
    expect(f.seconds).toBeCloseTo(f.longest, 2);
    const some = fitted(short, 12).t.timeline;
    expect(timelineDuration(some)).toBeLessThanOrEqual(12.05);
    expect(lines(some)).toContain(LINES[2]);
    // Nothing is played twice.
    const spans = some.clips.map((c) => [c.in, c.out]);
    spans.slice(1).forEach(([from], i) => expect(from).toBeGreaterThanOrEqual(spans[i][1] - 0.001));
  });

  it("obeys what is held and what is dropped by hand", () => {
    const { parts } = fitToLength(whole(), 14, ctx);
    const bike = parts.find((p) => p.text === LINES[4])!;
    const last = parts.at(-1)!;
    const said = lines(fitted(whole(), 12, { keep: [bike.id], drop: [last.id] }).t.timeline);
    expect(said).toContain(LINES[4]);
    expect(said).not.toContain(LINES[6]);
  });

  it("never empties the edit", () => {
    const all = fitToLength(whole(), 5, ctx).parts.map((p) => p.id);
    expect(fitted(whole(), 1, { drop: all }).t.timeline.clips.length).toBeGreaterThan(0);
  });

  it("treats a sentence as one after an um was cut out of it", () => {
    const um = talk(["Welcome to the show.", "We um begin with the soil.", "Goodbye for now."]);
    const c = { assets: { v: { kind: "video" as const, path: "/v.mp4", duration: um.duration, words: um.words } } };
    let t = timeline([clip("c1", 0, um.duration, um.words, { assetId: "v", src: "/v.mp4" })]);
    t = applyOps(t, findCleanup(t).flatMap((i) => i.ops), c).timeline;
    expect(t.clips).toHaveLength(2);
    const f = fitToLength(t, 5, c);
    expect(f.parts.map((p) => p.text)).toEqual(["Welcome to the show.", "We begin with the soil.", "Goodbye for now."]);
    expect(lines(applyOps(t, f.ops, c).timeline)).toEqual(["Welcome to the show.", "Goodbye for now."]);
  });

  it("shortens silent shots before it drops one", () => {
    const shots = timeline(["a", "b", "c", "d"].map((id) => clip(id, 0, 5, [], { kind: "image" })));
    const t = applyOps(shots, [{ op: "target_duration", seconds: 15 }]).timeline;
    expect(t.clips).toHaveLength(4);
    expect(timelineDuration(t)).toBeCloseTo(15, 1);
  });

  it("promises the length it delivers, whatever the edit", () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let n = 0; n < 150; n++) {
      const pieces: Timeline["clips"] = [];
      for (let k = 0; k < LINES.length; k++) if (rnd() < 0.6) pieces.push(part(`c${k + 1}`, k, k));
      if (!pieces.length) continue;
      if (rnd() < 0.3) pieces.reverse();
      const t = timeline(pieces, rnd() < 0.4 ? { transition: { type: "crossfade", duration: 0.4 } } : {});
      const target = 2 + rnd() * 24;
      const { f, t: r } = fitted(t, target);
      const got = timelineDuration(r.timeline);
      expect(got).toBeCloseTo(f.seconds, 2);
      expect(got).toBeLessThanOrEqual(Math.max(target, f.shortest) + 0.06);
      expect(got).toBeGreaterThanOrEqual(f.shortest - 0.06);
      expect(r.notes).toEqual([]);
      const said = lines(r.timeline);
      expect(new Set(said).size).toBe(said.length);
      expect(said.every((s) => LINES.includes(s))).toBe(true);
    }
  });

  it("answers a request in words with one change per sentence", () => {
    const { items } = bindPlan(whole(), [{ op: "target_duration", seconds: 14 }], ctx);
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => /^Cut "/.test(i.label))).toBe(true);
    const longer = bindPlan(timeline([part("c1", 0, 0), part("c2", 6, 6)]), [{ op: "target_duration", seconds: 12 }], ctx).items;
    expect(longer.every((i) => /^Bring back "/.test(i.label))).toBe(true);
    // Each stands on its own: the last one alone still lands in the right place.
    const alone = applyOps(timeline([part("c1", 0, 0), part("c2", 6, 6)]), longer.at(-1)!.ops, ctx);
    expect(alone.notes).toEqual([]);
    expect(lines(alone.timeline)).toHaveLength(3);
  });
});
