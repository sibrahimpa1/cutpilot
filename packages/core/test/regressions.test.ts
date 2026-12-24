import { describe, expect, it } from "vitest";
import { safeName } from "../src/assets";
import { checkTimeline } from "../src/edit/checks";
import { overlaySegments, titleLayout, titleSpot } from "../src/edit/captions";
import { bindPlan } from "../src/edit/plan";
import { fitPath, simplify } from "../src/media/tracking";
import { heuristicRevision, describeTimeline } from "../src/providers/heuristics";
import { applyOps, findPhrase } from "../src/revise";
import { RevisionOp, timelineDuration, type Word } from "../src/types";
import { clip, timeline, words } from "./helpers";

const w = (text: string, start: number, end: number): Word => ({ text, start, end });
const says = (t: ReturnType<typeof timeline>) => t.clips.flatMap((c) => c.words.map((x) => x.text)).join(" ");

describe("captions stay on the words to the end of the file", () => {
  it("leaves no time out when the gaps between words are shorter than a frame", () => {
    const ws = Array.from({ length: 200 }, (_, i) => w(`word${i}`, i * 0.3, i * 0.3 + 0.29));
    const segs = overlaySegments(timeline([clip("a", 0, 60, ws)]), 60);
    expect(segs.reduce((n, s) => n + s.end - s.start, 0)).toBeCloseTo(60, 3);
    segs.slice(1).forEach((s, i) => expect(s.start).toBe(segs[i].end));
    expect(segs[0].start).toBe(0);
  });
});

describe("cutting a phrase that is said more than once", () => {
  it("does not bring back footage that the later hit just removed", () => {
    const t = timeline([clip("a", 0, 3, [w("um", 0, 0.2), w("um", 0.25, 0.42), w("hello", 0.5, 2.9)])]);
    const r = applyOps(t, [{ op: "remove_phrase", text: "um" }]).timeline;
    expect(says(r)).toBe("hello");
    expect(r.clips[0].in).toBeGreaterThan(0.42);
  });
  it("does not reach into the next clip when this one is used up", () => {
    const t = timeline([clip("a", 0, 0.5, [w("um", 0, 0.2), w("um", 0.25, 0.45)]), clip("b", 10, 12, words("keep all of this", 10))]);
    const r = applyOps(t, [{ op: "remove_phrase", text: "um" }]).timeline;
    expect(r.clips.map((c) => [c.in, c.out])).toEqual([[10, 12]]);
  });
  it("cuts both when they stand together in the middle", () => {
    const t = timeline([clip("a", 0, 6, [w("so", 0, 0.5), w("um", 1, 1.2), w("um", 1.25, 1.45), w("we", 2, 2.4), w("begin", 2.5, 5)])]);
    const r = applyOps(t, [{ op: "remove_phrase", text: "um" }]).timeline;
    expect(says(r)).toBe("so we begin");
    expect(findPhrase(r, "um")).toEqual([]);
  });
});

describe("requests in plain words, planned by the rules", () => {
  const t = timeline(["a", "b", "c", "d"].map((id, i) => clip(id, i * 5, i * 5 + 4, words(`this is ${id}`, i * 5))), { music: { src: "/m.wav", volume: 0.8 } });
  const left = (text: string) => applyOps(t, heuristicRevision(text, t).ops).timeline.clips.map((c) => c.id).join("");
  it("counts clips as they are now, not as they are halfway through the request", () => {
    expect(left("remove the first clip and remove the second clip")).toBe("cd");
    expect(left("remove clip 1; move the third clip to the start")).toBe("cbd");
  });
  it("takes every clip that is named", () => {
    expect(left("remove clips 2 and 3")).toBe("ad");
    expect(left("delete the second and the last clip")).toBe("ac");
  });
  it("reads a length however it is put", () => {
    const ask = (s: string) => heuristicRevision(s, t).ops;
    expect(ask("cut it to 30 seconds")).toEqual([{ op: "target_duration", seconds: 30 }]);
    expect(ask("make it 1 minute")).toEqual([{ op: "target_duration", seconds: 60 }]);
    expect(ask("shorten to 1.5 min")).toEqual([{ op: "target_duration", seconds: 90 }]);
    expect(ask("get it under 0:45")).toEqual([{ op: "target_duration", seconds: 45 }]);
  });
  it("leaves alone what it is told to leave alone", () => {
    for (const s of ["don't remove the music", "do not remove the second clip", "never cut the last clip"]) expect(heuristicRevision(s, t).ops).toEqual([]);
    expect(heuristicRevision("remove the second clip but keep the music", t).ops).toEqual([{ op: "remove_clip", index: 1 }]);
  });
  it("never turns louder into quieter or the other way round", () => {
    const at = (volume: number, s: string) => (heuristicRevision(s, { ...t, music: { src: "/m.wav", volume } }).ops[0] as { volume: number }).volume;
    expect(at(0.8, "music louder")).toBeGreaterThanOrEqual(0.8);
    expect(at(0.01, "music quieter")).toBeLessThanOrEqual(0.01);
  });
});

describe("titles", () => {
  const t = timeline([clip("a", 0, 10)], { titles: [{ id: "t1", text: "Opening", start: 0, end: 3, position: "top" }] });
  it("reports two titles at once, and the fix clears it", () => {
    const both = applyOps(t, [{ op: "add_title", text: "Second", start: 0, end: 3, position: "top" }]).timeline;
    const f = checkTimeline(both).find((x) => x.rule === "title-clash");
    expect(f?.level).toBe("problem");
    expect(checkTimeline(applyOps(both, f!.fix!.ops).timeline).some((x) => x.rule === "title-clash")).toBe(false);
  });
  it("finds a new title a place where it is seen", () => {
    expect(titleSpot(t, 1)).toEqual({ start: 3, end: 6 });
    expect(titleSpot(t, 6)).toEqual({ start: 6, end: 9 });
    expect(titleSpot(t, 9.9)).toEqual({ start: 7, end: 10 });
    expect(titleSpot({ ...t, titles: [...t.titles, { id: "t2", text: "x", start: 4, end: 10, position: "top" }] }, 5)).toEqual({ start: 3, end: 4 });
  });
  it("refuses a blank opening title and lays one out safely if it is stored", () => {
    expect(RevisionOp.safeParse({ op: "set_title", text: "   " }).success).toBe(false);
    expect(Number.isFinite(titleLayout({ text: " ", position: "top" }, "16:9").w)).toBe(true);
  });
});

describe("text that is not English", () => {
  it("does not take one Hindi word for another", () => {
    const t = timeline([clip("a", 0, 3, [w("कि", 0, 0.9), w("की", 1, 1.9), w("कु", 2, 2.9)])]);
    expect(findPhrase(t, "की")).toHaveLength(1);
  });
  it("keeps the name of an uploaded file", () => {
    expect(safeName("Šećer.mp4")).toBe("Šećer.mp4");
    expect(safeName("../../etc/インタビュー.mov")).toBe("インタビュー.mov");
    expect(safeName('a"b\n<c>.mp4')).toBe("a_b_c_.mp4");
  });
  it("sees that a long Japanese title is wider than the frame", () => {
    expect(titleLayout({ text: "会議に溺れずにリモートチームを運営する方法について話します", position: "top" }, "9:16").tooWide).toBe(true);
  });
});

describe("smaller things", () => {
  it("takes a caption fix back", () => {
    const t = applyOps(timeline([clip("a", 0, 3)]), [{ op: "replace_caption_text", find: "Gonna", replace: "going to" }]).timeline;
    expect(applyOps(t, [{ op: "remove_caption_fix", find: "gonna" }]).timeline.captions.replacements).toEqual([]);
  });
  it("says which part of a request was left out", () => {
    const plan = heuristicRevision("remove clips 1 and 9 and make it pop", timeline([clip("a", 0, 3), clip("b", 0, 3)]));
    expect(plan.ops).toEqual([{ op: "remove_clip", index: 0 }]);
    expect(plan.missed).toHaveLength(2);
  });
  it("follows the subject to the end of a long clip", () => {
    const path = Array.from({ length: 1200 }, (_, i) => ({ t: i / 4, cx: 0.5 + 0.3 * Math.sin(i / 7) }));
    expect(simplify(path).length).toBeGreaterThan(60);
    const kept = fitPath(path);
    expect(kept.length).toBeLessThanOrEqual(60);
    expect(kept.at(-1)!.t).toBe(path.at(-1)!.t);
  });
  it("tells the planner the times that are on screen when clips dissolve", () => {
    const t = timeline([clip("a", 0, 4), clip("b", 0, 4)], { transition: { type: "crossfade", duration: 1 } });
    expect(describeTimeline(t)).toContain(`${timelineDuration(t).toFixed(1)}s, 4.0s, video`);
  });
  it("keeps a title when the half it sits on is joined back", () => {
    const ws = words("one two three four five six seven eight", 0, 1);
    const ctx = { assets: { s: { kind: "video" as const, path: "/s.mp4", duration: 8, words: ws } } };
    let t = timeline([clip("c1", 0, 8, ws, { assetId: "s", src: "/s.mp4" })]);
    t = applyOps(t, [{ op: "cut_range", clip: "c1", from: 3, to: 5 }, { op: "add_title", text: "Here", start: 4, end: 6, position: "top" }], ctx).timeline;
    t = applyOps(t, [{ op: "insert_range", assetId: "s", from: 3, to: 5, before: "c1b" }], ctx).timeline;
    expect(t.clips).toHaveLength(1);
    expect(t.titles.map((x) => [x.text, x.start])).toEqual([["Here", 6]]);
  });
  it("keeps a short word that stands in front of a cut", () => {
    const t = timeline([clip("a", 0, 5, [w("No,", 0, 0.24), w("um", 0.3, 0.6), w("we", 0.9, 1.2), w("stopped", 1.3, 4)])]);
    expect(says(applyOps(t, bindPlan(t, [{ op: "remove_phrase", text: "um" }]).items.flatMap((i) => i.ops)).timeline)).toBe("No, we stopped");
  });
});
