import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { ffmpeg, probe } from "../src/media/ffmpeg";
import { generateMusicBed, sceneCardSvg } from "../src/media/generate";
import { svgToPng } from "../src/media/overlays";
import { buildRenderPlan, renderTimeline } from "../src/media/render";
import { commandExists } from "../src/providers/speech";
import { clip, timeline, words } from "./helpers";

const hasFfmpeg = commandExists("ffmpeg") && commandExists("ffprobe");

describe("buildRenderPlan", () => {
  const t = timeline(
    [
      clip("a", 2, 4, [], { src: "/v/a.mp4" }),
      { id: "img", kind: "image", src: "/i/x.png", in: 0, out: 3, kenBurns: true, audioSrc: "/a/voice.wav", words: [] },
    ],
    { aspect: "9:16", music: { src: "/m/bed.wav", volume: 0.2 } },
  );
  const plan = buildRenderPlan(t, { "/v/a.mp4": { width: 1920, height: 1080, hasAudio: true } }, "/out.mp4", { overlayList: "overlays.ffconcat" });
  const graph = plan.args[plan.args.indexOf("-filter_complex") + 1];

  it("seeks video inputs and loops stills", () => {
    expect(plan.args.join(" ")).toContain("-ss 2 -t 2 -i /v/a.mp4");
    expect(plan.duration).toBe(5);
  });

  it("crops 16:9 footage to 9:16 and zooms stills", () => {
    expect(graph).toContain("crop=w=608:h=1080");
    expect(graph).toContain("zoompan=");
  });

  it("concats, overlays captions, ducks music and fades", () => {
    expect(graph).toContain("concat=n=2:v=1:a=1[cv][ca]");
    expect(graph).toContain("overlay=0:0");
    expect(graph).toContain("sidechaincompress");
    expect(graph).toMatch(/fade=t=out:st=4\.65/);
  });

  it("gives every clip whole frames that add up to the running time", () => {
    const many = timeline(Array.from({ length: 40 }, (_, i) => clip(`c${i}`, 0, 0.484)));
    const g = buildRenderPlan(many, {}, "/x.mp4").args.join(" ");
    const frames = [...g.matchAll(/trim=end_frame=(\d+)/g)].map((m) => Number(m[1]));
    expect(frames).toHaveLength(40);
    expect(frames.reduce((a, b) => a + b, 0)).toBe(Math.round(40 * 0.484 * 30));
  });

  it("refuses an empty timeline", () => {
    expect(() => buildRenderPlan(timeline([]), {}, "/x.mp4")).toThrow(/no clips/);
  });
});

describe.skipIf(!hasFfmpeg)("renderTimeline (FFmpeg integration)", () => {
  let dir: string;
  let video: string;
  let card: string;
  let bed: string;

  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "cutpilot-render-"));
    video = path.join(dir, "src.mp4");
    await ffmpeg([
      "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=6",
      "-f", "lavfi", "-i", "sine=f=440:d=6",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", video,
    ]);
    card = path.join(dir, "card.png");
    writeFileSync(card, svgToPng(sceneCardSvg("a calm lake at sunrise", 0, 1080, 1920)));
    bed = await generateMusicBed(path.join(dir, "bed.wav"), 8);
  });

  it("renders a real MP4 with the expected size and length", async () => {
    const t = timeline(
      [
        clip("a", 1, 3, words("hello there from the test", 1, 0.35), { src: video }),
        { id: "s", kind: "image", src: card, in: 0, out: 1.5, kenBurns: true, words: [] },
      ],
      { aspect: "9:16", titles: [{ text: "Integration test", start: 0, end: 1, position: "top" }], music: { src: bed, volume: 0.2 } },
    );
    const progress: number[] = [];
    const r = await renderTimeline(t, dir, { onProgress: (p) => progress.push(p) });
    const p = await probe(r.path);
    expect([p.width, p.height]).toEqual([1080, 1920]);
    expect(p.duration).toBeGreaterThan(3.3);
    expect(p.duration).toBeLessThan(3.8);
    expect(p.hasAudio).toBe(true);
    expect(r.overlayFrames).toBeGreaterThan(2);
    expect(progress.at(-1)!).toBeGreaterThan(0.5);
  });

  it("still shows the right clip after many cuts that fall between frames", async () => {
    const flat = async (name: string, colour: string) => {
      const file = path.join(dir, `${name}.png`);
      await ffmpeg(["-f", "lavfi", "-i", `color=${colour}:s=320x180`, "-frames:v", "1", file]);
      return file;
    };
    const [blue, red] = [await flat("blue", "blue"), await flat("red", "red")];
    const still = (id: string, src: string, out: number) => ({ id, kind: "image" as const, src, in: 0, out, words: [] });
    // 40 shots of 0.484 s and a last one of 2 s: it starts at 19.36 s.
    const t = timeline([...Array.from({ length: 40 }, (_, i) => still(`b${i}`, blue, 0.484)), still("last", red, 2)]);
    const r = await renderTimeline(t, dir, {});
    const colourAt = async (at: number) => [...(await ffmpeg(["-ss", String(at), "-i", r.path, "-frames:v", "1", "-vf", "scale=1:1,format=rgb24", "-f", "rawvideo", "pipe:1"])).stdout];
    const [before, after] = [await colourAt(19.25), await colourAt(19.5)];
    expect(before[2]).toBeGreaterThan(before[0]);
    expect(after[0]).toBeGreaterThan(after[2]);
  });
});

describe("crossfades", () => {
  it("overlaps clips and chains xfade/acrossfade at the right offsets", async () => {
    const { clipStarts, timelineDuration } = await import("../src/types");
    const t = timeline([clip("a", 0, 4), clip("b", 0, 4), clip("c", 0, 3)], { transition: { type: "crossfade", duration: 0.5 } });
    expect(clipStarts(t)).toEqual([0, 3.5, 7]);
    expect(timelineDuration(t)).toBe(10);
    const plan = buildRenderPlan(t, { "/media/a.mp4": { width: 1920, height: 1080, hasAudio: true } }, "/o.mp4");
    const graph = plan.args[plan.args.indexOf("-filter_complex") + 1];
    expect(graph).toContain("xfade=transition=fade:duration=0.5:offset=3.5[xv1]");
    expect(graph).toContain("[xv1][v2]xfade=transition=fade:duration=0.5:offset=7[cv]");
    expect(graph).toContain("acrossfade=d=0.5");
    expect(graph).not.toContain("concat=");
  });

  it("mixes a voice over the clip's own sound and skips ducking for music-led pieces", () => {
    const t = timeline([clip("a", 0, 4, [], { audioSrc: "/v.wav", ambience: 0.25 })], { music: { src: "/m.mp3", volume: 0.5, duck: false } });
    const plan = buildRenderPlan(t, { "/media/a.mp4": { width: 1920, height: 1080, hasAudio: true } }, "/o.mp4");
    const graph = plan.args[plan.args.indexOf("-filter_complex") + 1];
    expect(graph).toContain("volume=0.25[amb0]");
    expect(graph).toContain("[amb0][vo0]amix");
    expect(graph).not.toContain("sidechaincompress");
  });
});
