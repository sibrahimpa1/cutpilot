import { describe, expect, it } from "vitest";
import {
  anchorTime, applyOps, bindPlan, checkFile, checkTimeline, clipStarts, describeChanges, findCleanup, itemState, itemStates, matchSegments, matchTime, placeCutaways,
  prepareTimeline, RevisionOp, timelineDuration, timelineWords, type EditContext, type Measurement, type Timeline,
} from "../src/edit";
import { buildRenderPlan } from "../src/media/render";
import { parseMeasurement } from "../src/media/measure";
import { clip, timeline, words } from "./helpers";

const say = words("we write every decision down first and then we talk about it", 10); // one word per 0.5 s from 10 s
const ctx: EditContext = {
  assets: {
    a: { kind: "video", path: "/media/a.mp4", duration: 60, words: say },
    pic: { kind: "image", path: "/media/pic.png", duration: null },
    song: { kind: "audio", path: "/media/song.mp3", duration: 30 },
  },
};
const src = { src: "/media/a.mp4", assetId: "a" };
const base = () =>
  timeline([clip("c1", 0, 4, [], src), clip("c2", 10, 16, say, src), clip("c3", 30, 35, [], src)], {
    titles: [
      { id: "t1", text: "Opening", start: 0, end: 2, position: "top" },
      { id: "t2", text: "Later", start: 11, end: 13, position: "top" }, // 1 s into c3
    ],
  });
const apply = (t: Timeline, ...ops: RevisionOp[]) => applyOps(t, ops, ctx);

describe("editing by id", () => {
  it("splits without losing or doubling a word, and joins nothing by accident", () => {
    const { timeline: t } = apply(base(), { op: "split_clip", id: "c2", at: 13.2 });
    expect(t.clips.map((c) => c.id)).toEqual(["c1", "c2a", "c2b", "c3"]);
    expect(timelineDuration(t)).toBeCloseTo(timelineDuration(base()));
    expect(timelineWords(t).map((w) => w.text)).toEqual(timelineWords(base()).map((w) => w.text));
    expect([...t.clips[1].words, ...t.clips[2].words]).toHaveLength(say.length);
    expect(apply(base(), { op: "split_clip", id: "c2", at: 10.1 }).notes[0]).toMatch(/Too close/);
  });

  it("lengthens a trimmed clip up to the end of the footage and brings its words back", () => {
    const short = apply(base(), { op: "trim_to", id: "c2", in: 10, out: 12 }).timeline;
    expect(short.clips[1].words).toHaveLength(4);
    const long = apply(short, { op: "trim_to", id: "c2", in: 10, out: 99 }).timeline;
    expect(long.clips[1].out).toBe(60);
    expect(long.clips[1].words).toHaveLength(say.length);
    // Media length unknown: it may shrink, never grow.
    expect(applyOps(short, [{ op: "trim_to", id: "c2", in: 9, out: 99 }]).timeline.clips[1]).toMatchObject({ in: 10, out: 12 });
  });

  it("cuts the same words out of a clip that was split in the meantime", () => {
    const split = apply(base(), { op: "split_clip", id: "c2", at: 13 }).timeline;
    const t = apply(split, { op: "cut_range", clip: "c2", from: 12.5, to: 14 }).timeline;
    expect(t.clips.map((c) => [c.in, c.out])).toEqual([[0, 4], [10, 12.5], [14, 16], [30, 35]]);
    expect(apply(t, { op: "cut_range", clip: "c2", from: 12.5, to: 14 }).notes[0]).toMatch(/already gone/);
    // "c10" is not a piece of "c1".
    const many = timeline([clip("c1", 0, 4), clip("c10", 0, 4)]);
    expect(applyOps(many, [{ op: "cut_range", clip: "c1", from: 1, to: 2 }]).timeline.clips.map((c) => c.id)).toEqual(["c1a", "c1b", "c10"]);
  });

  it("puts footage back in and closes the seam when it touches its neighbours", () => {
    const cut = apply(base(), { op: "cut_range", clip: "c2", from: 12, to: 14 }).timeline;
    const back = apply(cut, { op: "insert_range", assetId: "a", from: 12, to: 14, before: "c2b" }).timeline;
    expect(back.clips).toHaveLength(3);
    expect(back.clips[1]).toMatchObject({ in: 10, out: 16 });
    expect(back.clips[1].words.map((w) => w.text)).toEqual(say.map((w) => w.text));
    expect(apply(base(), { op: "insert_range", assetId: "song", from: 0, to: 2, before: null }).notes[0]).toMatch(/not in this project/);
    expect(apply(base(), { op: "insert_range", assetId: "elsewhere", from: 0, to: 2, before: null }).timeline).toEqual(base());
  });

  it("keeps titles on their picture when something before them changes", () => {
    const t = apply(base(), { op: "delete_clips", ids: ["c2"] }).timeline;
    expect(t.titles.map((x) => [x.text, x.start])).toEqual([["Opening", 0], ["Later", 5]]);
    // Its clip goes, it goes. The opening title stays at the opening.
    expect(apply(base(), { op: "delete_clips", ids: ["c3"] }).timeline.titles.map((x) => x.text)).toEqual(["Opening"]);
    expect(apply(base(), { op: "delete_clips", ids: ["c1"] }).timeline.titles[0]).toMatchObject({ text: "Opening", start: 0 });
  });

  it("keeps a cutaway over the same words", () => {
    let t = apply(base(), { op: "add_cutaway", assetId: "pic", in: 0, out: 2, clip: "c2", at: 13 }).timeline;
    expect(placeCutaways(t)).toMatchObject([{ id: "k1", start: 7, end: 9 }]);
    t = apply(t, { op: "delete_clips", ids: ["c1"] }, { op: "split_clip", id: "c2", at: 12 }).timeline;
    expect(placeCutaways(t)).toMatchObject([{ start: 3, end: 5 }]);
    expect(anchorTime(t, { clip: "c2", at: 13 })).toBeCloseTo(3);
    expect(apply(t, { op: "delete_clips", ids: ["c2b"] }).timeline.cutaways).toEqual([]);
    expect(apply(base(), { op: "add_cutaway", assetId: "song", in: 0, out: 2, clip: "c2", at: 13 }).timeline.cutaways).toBeUndefined();
  });

  it("does not dissolve a split clip into itself, and keeps every cut in sync", () => {
    const t = timeline([clip("a", 0, 5, [], src), clip("b", 20, 25, [], src)], { transition: { type: "crossfade", duration: 1 } });
    const s = apply(t, { op: "split_clip", id: "a", at: 2 }).timeline;
    expect(timelineDuration(s)).toBeCloseTo(timelineDuration(t));
    expect(clipStarts(s)).toEqual([0, 2, 4]);
  });

  it("never keeps an edit empty and rejects operations with bad numbers", () => {
    expect(apply(base(), { op: "delete_clips", ids: ["c1", "c2", "c3"] }).timeline.clips).toHaveLength(3);
    expect(RevisionOp.safeParse({ op: "trim_to", id: "c1", in: -1, out: 2 }).success).toBe(false);
    expect(RevisionOp.safeParse({ op: "trim_to", id: "c1", in: 0, out: Infinity }).success).toBe(false);
    expect(RevisionOp.safeParse({ op: "set_clip", id: "c1", zoom: 9 }).success).toBe(false);
  });
});

describe("plans to review", () => {
  it("binds positions to clips, so items can be accepted one by one", () => {
    const { items } = bindPlan(base(), [{ op: "remove_clip", index: 0 }, { op: "remove_clip", index: 0 }, { op: "set_caption_style", style: "block" }], ctx);
    expect(items.map((i) => i.ops[0])).toEqual([{ op: "delete_clips", ids: ["c1"] }, { op: "delete_clips", ids: ["c2"] }, { op: "set_caption_style", style: "block" }]);
    // Only the second: the plan's own "position 0" would have hit the wrong clip.
    expect(apply(base(), ...items[1].ops).timeline.clips.map((c) => c.id)).toEqual(["c1", "c3"]);
  });

  it("gives the same edit as the plan when everything is accepted", () => {
    const ops: RevisionOp[] = [{ op: "move_clip", index: 2, to: 0 }, { op: "trim_clip", index: 1, head: 1, tail: 0.5 }, { op: "remove_phrase", text: "we" }, { op: "target_duration", seconds: 9 }];
    const direct = apply(base(), ...ops).timeline;
    const bound = apply(base(), ...bindPlan(base(), ops, ctx).items.flatMap((i) => i.ops)).timeline;
    const shape = (t: Timeline) => t.clips.map((c) => [c.in, c.out].map((x) => x.toFixed(2)));
    expect(shape(bound)).toEqual(shape(direct));
    // Leaving the phrase cuts out does not strand the changes planned after them.
    const kept = bindPlan(base(), ops, ctx).items.filter((i) => !i.label.startsWith('Cut "'));
    expect(kept.length).toBeGreaterThan(2);
    expect(itemStates(base(), kept, ctx).map((s) => s.state)).not.toContain("gone");
  });

  it("notices items that were overtaken by other edits", () => {
    const [trim, drop] = bindPlan(base(), [{ op: "trim_clip", index: 1, head: 1, tail: 0 }, { op: "remove_clip", index: 2 }], ctx).items;
    expect(itemState(base(), trim, ctx)).toEqual({ state: "ready" });
    const moved = apply(base(), { op: "trim_to", id: "c2", in: 12, out: 16 }).timeline;
    expect(itemState(moved, trim, ctx).state).toBe("changed");
    expect(itemState(apply(base(), { op: "delete_clips", ids: ["c3"] }).timeline, drop, ctx).state).toBe("gone");
  });

  it("finds fillers and long pauses and leaves the words around them whole", () => {
    const ws = [...words("So, um, we uh start here", 0), ...words("you know, it works", 6)];
    const t = timeline([clip("c1", 0, 9, ws, src)]);
    const items = findCleanup(t);
    expect(items.map((i) => i.label)).toEqual(['Cut "um"', 'Cut "uh"', "Shorten a 3.0 s pause", 'Cut "you know"']);
    const done = apply(t, ...items.flatMap((i) => i.ops)).timeline;
    expect(timelineWords(done).map((w) => w.text)).toEqual(["So,", "we", "start", "here", "it", "works"]);
    expect(checkTimeline(done).filter((f) => f.rule === "clipped-word")).toEqual([]);
  });
});

describe("checks", () => {
  const rules = (t: Timeline) => checkTimeline(t).map((f) => f.rule);
  const fixed = (t: Timeline, rule: string) => rules(apply(t, ...checkTimeline(t).find((f) => f.rule === rule)!.fix!.ops).timeline);

  it("finds a cut through a word and moves it", () => {
    const t = timeline([clip("c1", 10.2, 14, say, src)]);
    expect(rules(t)).toContain("clipped-word");
    expect(fixed(t, "clipped-word")).not.toContain("clipped-word");
  });

  it("finds a jump cut; a punch-in, a cutaway or a crossfade answers it", () => {
    const t = timeline([clip("c1", 10, 12, [], src), clip("c2", 14, 18, [], src)]);
    expect(rules(t)).toContain("jump-cut");
    expect(fixed(t, "jump-cut")).not.toContain("jump-cut");
    expect(rules(apply(t, { op: "add_cutaway", assetId: "pic", in: 0, out: 2, clip: "c1", at: 11 }).timeline)).not.toContain("jump-cut");
    expect(rules({ ...t, transition: { type: "crossfade", duration: 0.4 } })).not.toContain("jump-cut");
  });

  it("finds titles that are too short, too wide or over the captions", () => {
    const t = timeline([clip("c1", 10, 16, say, src)], {
      aspect: "9:16",
      titles: [{ id: "t1", text: "Seven words that nobody can read quickly", start: 0, end: 0.6, position: "top" }, { id: "t2", text: "Donaudampfschifffahrtsgesellschaftskapitänsmütze", start: 3, end: 6, position: "top" }],
    });
    expect(rules(t)).toEqual(expect.arrayContaining(["title-time", "title-width"]));
    expect(fixed(t, "title-time")).not.toContain("title-time");
    const long = "a title that goes on over many lines ".repeat(8).trim();
    const over = { ...t, aspect: "1:1" as const, titles: [{ id: "t1", text: long, start: 0, end: 6, position: "center" as const }] };
    expect(rules(over)).toContain("title-overlap");
  });

  const m = (x: Partial<Measurement> = {}): Measurement => ({ duration: 20, videoDuration: 20, audioDuration: 20, lufs: -14, truePeak: -2, range: 5, black: [], silence: [], frozen: [], ...x });
  it("judges a measured file, and does not flag the fades", () => {
    expect(checkFile(m({ black: [{ start: 0, end: 0.4 }, { start: 19.7, end: 20 }] }), {})).toEqual([]);
    const bad = checkFile(m({ lufs: -23.4, truePeak: 0.2, black: [{ start: 5, end: 6 }], silence: [{ start: 8, end: 11 }], audioDuration: 19 }), {});
    expect(bad.map((f) => f.rule)).toEqual(["black", "av-length", "silence", "loudness", "true-peak"].sort((a, b) => bad.findIndex((f) => f.rule === a) - bad.findIndex((f) => f.rule === b)));
    expect(bad.find((f) => f.rule === "loudness")!.fix!.ops).toEqual([{ op: "set_loudness", lufs: -14 }]);
    expect(checkFile(m({ lufs: null }), {})[0].rule).toBe("silent");
  });

  it("reads FFmpeg's meters", () => {
    const log = `[blackdetect @ 0x1] black_start:4.5 black_end:5.9 black_duration:1.4
[silencedetect @ 0x2] silence_start: 2.25
[silencedetect @ 0x2] silence_end: 4 | silence_duration: 1.75
lavfi.freezedetect.freeze_start: 6
lavfi.freezedetect.freeze_duration: 3
lavfi.freezedetect.freeze_end: 9
[Parsed_ebur128 @ 0x3] Summary:
  Integrated loudness:
    I:         -19.3 LUFS
    Threshold: -29.8 LUFS
  Loudness range:
    LRA:         6.1 LU
  True peak:
    Peak:       -1.4 dBFS`;
    expect(parseMeasurement(log)).toEqual({ lufs: -19.3, truePeak: -1.4, range: 6.1, black: [{ start: 4.5, end: 5.9 }], silence: [{ start: 2.25, end: 4 }], frozen: [{ start: 6, end: 9 }] });
  });
});

describe("comparing versions", () => {
  const b = apply(base(), { op: "cut_range", clip: "c2", from: 12, to: 14 }, { op: "place_clip", id: "c3", before: "c1" }).timeline;
  it("finds the same moment in the other version", () => {
    const seg = matchSegments(base(), b);
    expect(matchTime(seg, 1)).toEqual({ time: 6, exact: true }); // c1 now follows c3 (5 s)
    expect(matchTime(seg, 11).time).toBeCloseTo(1); // 1 s into c3
    expect(matchTime(seg, 7).exact).toBe(false); // that part was cut
  });
  it("says what changed", () => {
    expect(describeChanges(base(), b)).toEqual(["Removed 2.0 s at 0:06", "Order of clips changed", "2.0 s shorter overall"]);
    expect(describeChanges(base(), base())).toEqual([]);
  });
});

describe("render plan", () => {
  const plan = (t: Timeline) => buildRenderPlan(t, { "/media/a.mp4": { width: 1920, height: 1080, hasAudio: true } }, "out.mp4").args.join(" ");
  it("covers cutaways, punch-ins, clip volume and manual framing", () => {
    let t = apply(base(), { op: "add_cutaway", assetId: "pic", in: 0, out: 2, clip: "c2", at: 13 }, { op: "set_clip", id: "c1", zoom: 1.2, gain: 0.5 }).timeline;
    expect(plan(t)).toContain("enable='between(t,7,9)'");
    expect(plan(t)).toContain("crop=w=iw/1.2");
    expect(plan(t)).toContain("volume=0.5");
    t = applyOps(t, [{ op: "set_aspect", aspect: "9:16" }, { op: "set_clip", id: "c1", cx: 0.3 }]).timeline;
    expect(plan(t)).toContain("(0.3)*iw");
  });
  it("starts a split voice-over partway into its take", () => {
    const t = timeline([clip("s1", 0, 6, [], { kind: "image", audioSrc: "/media/v.wav" })]);
    const s = applyOps(t, [{ op: "split_clip", id: "s1", at: 2.5 }]).timeline;
    expect(plan(s)).toContain("-ss 2.5 -i /media/v.wav");
  });
  it("gives every title an id once", () => {
    const t = prepareTimeline(timeline([clip("a", 0, 5)], { titles: [{ text: "x", start: 0, end: 1, position: "top" }, { id: "t1", text: "y", start: 1, end: 2, position: "top" }] }));
    expect(t.titles.map((x) => x.id)).toEqual(["t2", "t1"]);
    expect(prepareTimeline(t)).toEqual(t);
  });
});
