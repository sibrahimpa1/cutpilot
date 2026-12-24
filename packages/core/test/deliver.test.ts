import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { importFile } from "../src/assets";
import { claimJob, createProject, enqueueJob, getJob, getRender, listRenders, resetDbForTests, setTranscript } from "../src/db";
import { getDraft, editDraft } from "../src/draft";
import { checkFile } from "../src/edit/checks";
import { audioPeaks, ffmpeg, probe } from "../src/media/ffmpeg";
import { measureFile, setLoudness } from "../src/media/measure";
import { renderTimeline } from "../src/media/render";
import { resolveProviders } from "../src/providers";
import { commandExists } from "../src/providers/speech";
import { executeJob } from "../src/runner";
import type { Aspect } from "../src/types";
import { clip, timeline } from "./helpers";

describe.skipIf(!commandExists("ffmpeg"))("delivery", () => {
  let dir: string;
  let src: string;
  let id: string;
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "cutpilot-deliver-"));
    process.env.DATA_DIR = dir;
    for (const [k, v] of [["LLM", "heuristic"], ["TTS", "silent"], ["STT", "none"], ["VISUALS", "placeholder"]]) process.env[`${k}_PROVIDER`] = v;
    resetDbForTests(path.join(dir, "t.db"));
    src = path.join(dir, "src.mp4");
    // Quiet tone; black from 2 to 3 s.
    await ffmpeg(["-f", "lavfi", "-t", "6", "-i", "testsrc=s=640x360:r=30", "-f", "lavfi", "-t", "6", "-i", "sine=f=300:r=48000", "-vf", "drawbox=color=black:t=fill:enable='between(t,2,3)'", "-af", "volume=-12dB", "-pix_fmt", "yuv420p", "-shortest", src]);
    id = createProject({ name: "d", mode: "edit" }).id;
    const a = await importFile(id, src);
    setTranscript(a.id, { provider: "sample", words: [] });
  });
  const run = async (type: "run_workflow" | "render", payload: object) => {
    const j = enqueueJob(id, type, payload);
    await executeJob(claimJob(j.id)!, resolveProviders());
    return getJob(j.id)!;
  };
  const order = (aspect: Aspect) => run("render", { timeline: getDraft(id)!.timeline, aspect });

  it("measures black picture, loudness and length", async () => {
    const m = await measureFile(src);
    expect(m.black[0].start).toBeCloseTo(2, 0);
    expect(m.lufs).toBeLessThan(-20);
    expect(checkFile(m, {}).map((f) => f.rule)).toEqual(expect.arrayContaining(["black", "loudness"]));
  }, 30_000);

  it("sets the loudness without touching the picture", async () => {
    const r = await renderTimeline(timeline([clip("a", 0, 5, [], { src })], { loudness: -16 }), dir, { fileName: "loud.mp4" });
    const m = await measureFile(r.path);
    expect(m.lufs).toBeGreaterThan(-17);
    expect(m.lufs).toBeLessThan(-15);
    expect(m.truePeak).toBeLessThan(-0.9);
    expect(readdirSync(dir).filter((f) => /ov_|\.part|\.lufs/.test(f))).toEqual([]);
    await setLoudness(r.path, -16);
    expect((await probe(r.path)).duration).toBeCloseTo(5, 0);
  }, 30_000);

  it("renders cutaways and mixed cuts and crossfades to the planned length", async () => {
    const still = path.join(dir, "still.png");
    await ffmpeg(["-f", "lavfi", "-i", "color=c=red:s=640x360", "-frames:v", "1", still]);
    const t = timeline([clip("a", 0, 1.5, [], { src }), clip("b", 1.5, 3, [], { src }), clip("c", 4, 6, [], { src })], {
      transition: { type: "crossfade", duration: 0.5 },
      cutaways: [{ id: "k1", assetId: "x", kind: "image", src: still, in: 0, out: 1, clip: "b", at: 2 }],
    });
    const r = await renderTimeline(t, dir, { fileName: "mix.mp4" });
    expect(r.duration).toBeCloseTo(4.5, 1);
    const px = async (at: number) => {
      const out = path.join(dir, "px.bmp");
      await ffmpeg(["-ss", String(at), "-i", r.path, "-frames:v", "1", "-vf", "scale=1:1", out]);
      const { readFileSync } = await import("node:fs");
      const b = readFileSync(out).subarray(54, 57);
      return { r: b[2], g: b[1] };
    };
    const over = await px(2.4);
    expect(over.r).toBeGreaterThan(200);
    expect(over.g).toBeLessThan(40);
    expect((await px(3.4)).g).toBeGreaterThan(60);
  }, 60_000);

  it("runs, exports a second format, and reuses what is already rendered", async () => {
    expect((await run("run_workflow", { mode: "edit" })).status).toBe("done");
    const [v1] = listRenders(id);
    expect(v1.measurement!.duration).toBeGreaterThan(1);
    expect((await order(v1.timeline.aspect)).message).toBe("Same as v1, reused");
    expect((await order("9:16")).message).toBe("Rendered v2");
    expect(getRender(`${id}-v2`)).toMatchObject({ width: 1080, height: 1920 });
    expect((await order("9:16")).message).toBe("Same as v2, reused");
    expect(getDraft(id)!.timeline.aspect).toBe(v1.timeline.aspect); // an export does not change the edit
    editDraft(id, getDraft(id)!.rev, [{ op: "set_loudness", lufs: -14 }]);
    expect((await order("9:16")).message).toBe("Rendered v3");
    expect(existsSync(v1.path)).toBe(true);
  }, 120_000);

  it("reads a waveform", async () => {
    const p = await audioPeaks(src);
    expect(p.length).toBeGreaterThan(115);
    expect(Math.max(...p)).toBeGreaterThan(5);
  });
});
