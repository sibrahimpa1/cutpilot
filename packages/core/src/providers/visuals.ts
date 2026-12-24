import { writeFileSync } from "node:fs";
import path from "node:path";
import { writeSceneCard } from "../media/generate";
import { probe } from "../media/ffmpeg";
import { callKey, paid, PRICES } from "../budget";
import { config } from "../config";
import { UserError } from "../errors";
import { awaitVideo, openrouterImage, pickDuration, submitVideo } from "./openrouter";
import { download, request } from "../net";
import { ASPECT_SIZE, type Aspect } from "../types";

export type Visual = { path: string; kind: "image" | "video"; credit?: string; duration?: number };

export type ShotRequest = { visual: string; seconds: number };
export type BatchOptions = {
  subject: string;
  look: string;
  resolution: string;
  audio: boolean;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number, msg: string) => void;
  log?: (action: string, detail: string) => void;
  pollMs?: number;
};

export interface VisualsProvider {
  id: string;
  get(prompt: string, index: number, aspect: Aspect, dir: string, signal?: AbortSignal): Promise<Visual>;
  /** Providers that need the whole shot list at once (for a consistent subject across shots). */
  /** What `getAll` would buy, with estimates and cache keys. Free providers leave it out. */
  plan?(shots: ShotRequest[], aspect: Aspect, opts: Pick<BatchOptions, "subject" | "look" | "resolution" | "audio">): ShotPlan[];
  getAll?(shots: ShotRequest[], aspect: Aspect, dir: string, opts: BatchOptions): Promise<Visual[]>;
}

export const placeholderVisuals: VisualsProvider = {
  id: "generated scene cards (offline)",
  async get(prompt, index, aspect, dir) {
    const { width, height } = ASPECT_SIZE[aspect];
    const out = path.join(dir, `scene_${index}.png`);
    writeSceneCard(out, prompt, index, width, height);
    return { path: out, kind: "image" };
  },
};

/** Pexels stock: prefers a video clip, falls back to a photo. Free API key at pexels.com/api. */
export function pexelsVisuals(apiKey: string): VisualsProvider {
  const orientation = (a: Aspect) => (a === "9:16" ? "portrait" : a === "1:1" ? "square" : "landscape");
  return {
    id: "Pexels stock",
    async get(prompt, index, aspect, dir, signal) {
      const q = encodeURIComponent(prompt.split(/[,.]/)[0].slice(0, 80));
      const headers = { Authorization: apiKey };
      const vr = await request(`https://api.pexels.com/videos/search?query=${q}&orientation=${orientation(aspect)}&per_page=3&size=medium`, { headers }, { signal, retries: 2, timeoutMs: 20_000 });
      if (vr.ok) {
        const vj: any = await vr.json();
        const video = vj.videos?.[0];
        const file = video?.video_files
          ?.filter((f: any) => f.file_type === "video/mp4" && f.width)
          .sort((a: any, b: any) => Math.abs(a.width - 1080) - Math.abs(b.width - 1080))[0];
        if (file) {
          const out = path.join(dir, `scene_${index}.mp4`);
          await download(file.link, out, { signal, maxBytes: 300e6 });
          return { path: out, kind: "video", credit: `Video by ${video.user?.name ?? "Pexels"} on Pexels`, duration: video.duration };
        }
      }
      const pr = await request(`https://api.pexels.com/v1/search?query=${q}&orientation=${orientation(aspect)}&per_page=1`, { headers }, { signal, retries: 2, timeoutMs: 20_000 });
      if (!pr.ok) throw new Error(`Pexels ${pr.status}: ${(await pr.text()).slice(0, 200)}`);
      const pj: any = await pr.json();
      const photo = pj.photos?.[0];
      if (!photo) return placeholderVisuals.get(prompt, index, aspect, dir, signal);
      const out = path.join(dir, `scene_${index}.jpg`);
      await download(photo.src.large2x ?? photo.src.original, out, { signal, maxBytes: 50e6 });
      return { path: out, kind: "image", credit: `Photo by ${photo.photographer} on Pexels` };
    },
  };
}

/** OpenAI image generation (gpt-image-1). */
export function openaiVisuals(apiKey: string): VisualsProvider {
  const size = (a: Aspect) => (a === "9:16" ? "1024x1536" : a === "1:1" ? "1024x1024" : "1536x1024");
  return {
    id: "OpenAI gpt-image-1",
    async get(prompt, index, aspect, dir, signal) {
      const { file } = await paid({
        kind: "image",
        model: "gpt-image-1",
        key: callKey("image", "gpt-image-1", prompt, aspect),
        estimate: PRICES.image,
        out: path.join(dir, `scene_${index}.png`),
        async run({ file }) {
          const res = await request("https://api.openai.com/v1/images/generations", {
            method: "POST",
            headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
            body: JSON.stringify({ model: "gpt-image-1", prompt: `${prompt}. Photorealistic, cinematic light, no text.`, size: size(aspect), n: 1 }),
          }, { signal, timeoutMs: 5 * 60_000 });
          if (!res.ok) throw Object.assign(new Error(`OpenAI images ${res.status}: ${(await res.text()).slice(0, 300)}`), { notBilled: res.status < 500 });
          const j: any = await res.json();
          writeFileSync(file, Buffer.from(j.data[0].b64_json, "base64"));
          return null;
        },
      });
      return { path: file, kind: "image", credit: "Generated with gpt-image-1" };
    },
  };
}

const LOOK = "photorealistic, cinematic, natural light, shot on a cinema camera, shallow depth of field";

type Step = { kind: "image" | "video"; key: string; prompt: string; estimate: number };
export type ShotPlan = { shot: number; seconds: number; frame: Step; video: Step | null };

/**
 * Everything a shot list will buy, before any of it is bought. Each step's key covers all that shapes it,
 * including the frame it is made from, so changing one shot only invalidates that shot.
 */
export function planShots(shots: ShotRequest[], aspect: Aspect, mode: "video" | "image", o: Pick<BatchOptions, "subject" | "look" | "resolution" | "audio">): ShotPlan[] {
  const look = o.look || LOOK;
  const frameAspect: Aspect = aspect === "1:1" ? "16:9" : aspect;
  const subject = o.subject ? `${o.subject}. ` : "";
  const image = config.openrouterImageModel;
  const video = config.openrouterVideoModel;
  const heroPrompt = `${subject}${shots[0]?.visual}. ${look}. Photorealistic photograph, no text, no watermark.`;
  const hero = callKey("image", image, heroPrompt, frameAspect);
  return shots.map((s, i) => {
    const prompt =
      i === 0
        ? heroPrompt
        : `${subject}Keep the exact same ${o.subject ? "subject" : "main subject"} as in the reference image (same model, colour and details). New shot: ${s.visual}. ${look}. Photorealistic photograph, no text, no watermark.`;
    const frame: Step = { kind: "image", prompt, estimate: PRICES.image, key: i === 0 ? hero : callKey("image", image, prompt, frameAspect, hero) };
    const seconds = Math.ceil(s.seconds);
    const motion = `${s.visual}. ${look}. Realistic motion and physics, smooth camera movement, natural ambient sound. No text, no captions, no music.`;
    return {
      shot: i,
      seconds,
      frame,
      video: mode === "image" ? null : { kind: "video", prompt: motion, estimate: videoEstimate(seconds), key: callKey("video", video, motion, seconds, frameAspect, o.resolution, o.audio, frame.key) },
    };
  });
}

/** Video models sell fixed lengths, so the estimate rounds up to the next one. */
const videoEstimate = (seconds: number) => pickDuration(seconds, [4, 6, 8]) * PRICES.videoSecond;

/**
 * Photoreal AI footage through OpenRouter.
 *  1. The first shot's frame is generated once and serves as the reference for the subject.
 *  2. Each other shot's first frame is generated from that reference, so the same person, object or
 *     place appears in every shot.
 *  3. Every first frame is animated by a video model (with native sound).
 * Video jobs run in parallel. In "image" mode it stops after step 2 (stills with a slow move).
 */
export function openrouterVisuals(key: string, mode: "video" | "image"): VisualsProvider {
  return {
    id: mode === "video" ? "OpenRouter AI video" : "OpenRouter AI images",
    async get(prompt, index, aspect, dir, signal) {
      const out = path.join(dir, `frame_${index}.jpg`);
      return { path: await openrouterImage(key, prompt, aspect, out, { signal, cacheKey: callKey("image", config.openrouterImageModel, prompt, aspect) }), kind: "image" };
    },
    plan: (shots, aspect, o) => planShots(shots, aspect, mode, o),
    async getAll(shots, aspect, dir, o) {
      const plan = planShots(shots, aspect, mode, o);
      const total = shots.length * (mode === "video" ? 2 : 1);
      const frameAspect: Aspect = aspect === "1:1" ? "16:9" : aspect;
      let done = 0;
      const tick = (msg: string) => o.onProgress?.(++done, total, msg);

      const frames: string[] = [];
      for (const p of plan) {
        const out = path.join(dir, `frame_${p.shot}.jpg`);
        frames.push(
          await openrouterImage(key, p.frame.prompt, frameAspect, out, { references: p.shot ? [frames[0]] : [], cacheKey: p.frame.key, what: `frame for shot ${p.shot + 1}`, signal: o.signal }),
        );
        tick(`First frame ${p.shot + 1}/${shots.length}`);
      }
      const still = (i: number) => ({ path: frames[i], kind: "image" as const, credit: "AI image via OpenRouter" });
      if (mode === "image") return frames.map((_, i) => still(i));

      return Promise.all(
        plan.map(async ({ shot, seconds, video }) => {
          const model = config.openrouterVideoModel;
          try {
            const { file, cached } = await paid({
              kind: "video",
              model,
              key: video!.key,
              estimate: video!.estimate,
              what: `video for shot ${shot + 1}`,
              out: path.join(dir, `shot_${shot}.mp4`),
              async run({ file, externalId, submitted }) {
                const job = externalId
                  ? { id: externalId, model, seconds }
                  : await submitVideo(key, { prompt: video!.prompt, seconds, aspect: frameAspect, resolution: o.resolution, firstFrame: frames[shot], audio: o.audio, signal: o.signal });
                submitted(job.id);
                o.log?.(externalId ? "Picked up a running video job" : "Submitted video job", `Shot ${shot + 1}: ${job.seconds} s on ${model}`);
                return awaitVideo(key, job, file, o.signal, o.pollMs);
              },
            });
            tick(`Shot ${shot + 1}/${shots.length} ${cached ? "reused" : "rendered"}`);
            return { path: file, kind: "video" as const, duration: (await probe(file)).duration, credit: `AI video (${model})` };
          } catch (e: any) {
            // The spending cap and a cancel stop the run. A shot the model could not make falls back to its frame.
            if (o.signal?.aborted || e instanceof UserError) throw e;
            o.log?.("Video shot failed, using its still frame", `Shot ${shot + 1}: ${e.message}`);
            tick(`Shot ${shot + 1} fell back to a still`);
            return still(shot);
          }
        }),
      );
    },
  };
}
