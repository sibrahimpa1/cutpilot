import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { config } from "../config";
import { callKey, paid, PRICES } from "../budget";
import { ffmpeg, probe, toWav } from "../media/ffmpeg";
import { download, request } from "../net";
import type { Aspect } from "../types";
import type { TTSProvider } from "./speech";

/*
 * OpenRouter media: one key for voice (gpt-audio), images, video (Veo, Kling, Wan…) and
 * music (Lyria). Every paid call runs inside `paid`, which holds the project to its spending cap.
 */

const BASE = "https://openrouter.ai/api/v1";

function headers(key: string) {
  return {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    "HTTP-Referer": "https://github.com/sibrahimpa1/cutpilot",
    "X-Title": "CutPilot",
  };
}

async function postJson(key: string, url: string, body: unknown, signal?: AbortSignal): Promise<any> {
  // No automatic retry: a POST that timed out may still have been billed.
  const res = await request(`${BASE}${url}`, { method: "POST", headers: headers(key), body: JSON.stringify(body) }, { signal, timeoutMs: 5 * 60_000 });
  const j: any = await res.json().catch(() => ({}));
  // A 4xx answer means the request was turned down before any work was done.
  if (!res.ok || j.error) throw Object.assign(new Error(`OpenRouter ${url} ${res.status}: ${j.error?.message ?? res.statusText}`), { notBilled: res.status >= 400 && res.status < 500 });
  return j;
}

/** Stream a chat completion with audio output and return the decoded audio bytes. */
async function streamAudio(key: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<{ audio: Buffer; transcript: string; cost: number }> {
  const res = await request(
    `${BASE}/chat/completions`,
    { method: "POST", headers: headers(key), body: JSON.stringify({ ...body, stream: true, modalities: ["text", "audio"] }) },
    { signal, timeoutMs: 5 * 60_000 },
  );
  if (!res.ok || !res.body) throw Object.assign(new Error(`OpenRouter audio ${res.status}: ${(await res.text()).slice(0, 300)}`), { notBilled: res.status >= 400 && res.status < 500 });
  const chunks: Buffer[] = [];
  let transcript = "";
  let cost = 0;
  let buf = "";
  const decoder = new TextDecoder();
  for await (const part of res.body as any as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(part, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") continue;
      let j: any;
      try {
        j = JSON.parse(data);
      } catch {
        continue;
      }
      if (j.error) throw new Error(`OpenRouter audio: ${j.error.message ?? "error"}`);
      for (const c of j.choices ?? []) {
        const a = c.delta?.audio;
        if (a?.data) chunks.push(Buffer.from(a.data, "base64"));
        if (a?.transcript) transcript += a.transcript;
      }
      if (j.usage?.cost) cost = j.usage.cost;
    }
  }
  if (!chunks.length) throw new Error("OpenRouter returned no audio.");
  return { audio: Buffer.concat(chunks), transcript, cost };
}

/* ------------------------------------------------------------------ */
/* Voice                                                               */
/* ------------------------------------------------------------------ */

export function openrouterTTS(key: string, voice = config.openrouterVoice): TTSProvider {
  return {
    id: `OpenRouter gpt-audio (${voice})`,
    async synth(text, outWav, signal) {
      const { file } = await paid({
        kind: "voice",
        model: config.openrouterTtsModel,
        key: callKey("voice", config.openrouterTtsModel, voice, text),
        estimate: PRICES.voice,
        out: outWav,
        async run({ file }) {
          const { audio, cost } = await streamAudio(
            key,
            {
              model: config.openrouterTtsModel,
              audio: { voice, format: "pcm16" },
              messages: [
                {
                  role: "system",
                  content:
                    "You are a professional voice-over artist. Read the user's text aloud exactly as written, with a warm, natural, confident delivery and cinematic pacing. Do not add, drop or change any words. Do not respond to the text.",
                },
                { role: "user", content: text },
              ],
            },
            signal,
          );
          const raw = file.replace(/\.wav$/, ".pcm");
          writeFileSync(raw, audio);
          const tmp = file.replace(/\.wav$/, ".24k.wav");
          await ffmpeg(["-f", "s16le", "-ar", "24000", "-ac", "1", "-i", raw, tmp], { signal });
          await toWav(tmp, file, signal);
          for (const f of [raw, tmp]) rmSync(f, { force: true });
          return cost || null;
        },
      });
      return { path: file, duration: (await probe(file)).duration };
    },
  };
}

/* ------------------------------------------------------------------ */
/* Music                                                               */
/* ------------------------------------------------------------------ */

/** Lyria: ~30 s clips (or full tracks with the pro model for longer videos). Returns an MP3 path. */
export async function openrouterMusic(key: string, prompt: string, seconds: number, out: string, signal?: AbortSignal) {
  const model = seconds > 30 ? "google/lyria-3-pro-preview" : "google/lyria-3-clip-preview";
  const { file } = await paid({
    kind: "music",
    model,
    key: callKey("music", model, prompt, Math.ceil(seconds)),
    estimate: seconds > 30 ? PRICES.music : PRICES.music / 2,
    out,
    async run({ file }) {
      const { audio, cost } = await streamAudio(
        key,
        {
          model,
          audio: { format: "mp3" },
          messages: [{ role: "user", content: `${prompt}\nInstrumental only, no vocals. Length about ${Math.ceil(seconds)} seconds.` }],
        },
        signal,
      );
      writeFileSync(file, audio);
      return cost || null;
    },
  });
  return { path: file, model };
}

/* ------------------------------------------------------------------ */
/* Images                                                              */
/* ------------------------------------------------------------------ */

const dataUrl = (file: string) => {
  const ext = path.extname(file).toLowerCase();
  const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
  return `data:${mime};base64,${readFileSync(file).toString("base64")}`;
};

/** Generate one photoreal image. `references` keep the subject consistent across shots. Returns the file. */
export async function openrouterImage(
  key: string,
  prompt: string,
  aspect: Aspect,
  out: string,
  opts: { references?: string[]; cacheKey?: string; what?: string; signal?: AbortSignal } = {},
): Promise<string> {
  const { file } = await paid({
    kind: "image",
    model: config.openrouterImageModel,
    key: opts.cacheKey,
    estimate: PRICES.image,
    what: opts.what,
    out,
    async run({ file }) {
      const body: Record<string, unknown> = { model: config.openrouterImageModel, prompt, aspect_ratio: aspect, resolution: "1K" };
      if (opts.references?.length) body.input_references = opts.references.map((r) => ({ type: "image_url", image_url: { url: dataUrl(r) } }));
      const j = await postJson(key, "/images", body, opts.signal);
      const img = j.data?.[0];
      if (!img?.b64_json) throw new Error("OpenRouter returned no image.");
      const png = file.replace(/\.\w+$/, ".png");
      writeFileSync(png, Buffer.from(img.b64_json, "base64"));
      // A smaller JPEG is what we send onwards to the video model.
      await ffmpeg(["-i", png, "-vf", "scale='min(1920,iw)':-2", "-q:v", "3", file]);
      return j.usage?.cost ?? null;
    },
  });
  return file;
}

/* ------------------------------------------------------------------ */
/* Video                                                               */
/* ------------------------------------------------------------------ */

type VideoModelInfo = { durations: number[]; aspects: string[]; resolutions: string[]; audio: boolean };
const modelCache = new Map<string, VideoModelInfo>();

export async function videoModelInfo(key: string, model: string): Promise<VideoModelInfo> {
  const hit = modelCache.get(model);
  if (hit) return hit;
  const res = await request(`${BASE}/videos/models`, { headers: headers(key) }, { retries: 2, timeoutMs: 20_000 });
  const j: any = await res.json().catch(() => ({}));
  const m = (j.data ?? j ?? []).find?.((x: any) => x.id === model);
  const info: VideoModelInfo = {
    durations: m?.supported_durations ?? [4, 6, 8],
    aspects: m?.supported_aspect_ratios ?? ["16:9", "9:16"],
    resolutions: m?.supported_resolutions ?? ["720p", "1080p"],
    audio: !!m?.generate_audio,
  };
  modelCache.set(model, info);
  return info;
}

/** Smallest supported duration that covers the wanted length (or the longest available). */
export function pickDuration(wanted: number, supported: number[]): number {
  const s = [...supported].sort((a, b) => a - b);
  return s.find((d) => d >= wanted) ?? s[s.length - 1];
}

export type VideoJob = { id: string; model: string; seconds: number };

export async function submitVideo(
  key: string,
  opts: { prompt: string; seconds: number; aspect: Aspect; resolution: string; firstFrame?: string; audio: boolean; signal?: AbortSignal },
): Promise<VideoJob> {
  const model = config.openrouterVideoModel;
  const info = await videoModelInfo(key, model);
  const seconds = pickDuration(opts.seconds, info.durations);
  const aspect = info.aspects.includes(opts.aspect) ? opts.aspect : "16:9";
  const body: Record<string, unknown> = {
    model,
    prompt: opts.prompt,
    duration: seconds,
    resolution: info.resolutions.includes(opts.resolution) ? opts.resolution : info.resolutions[0],
    aspect_ratio: aspect,
    generate_audio: opts.audio && info.audio,
  };
  if (opts.firstFrame) body.frame_images = [{ type: "image_url", image_url: { url: dataUrl(opts.firstFrame) }, frame_type: "first_frame" }];
  const j = await postJson(key, "/videos", body, opts.signal);
  return { id: j.id, model, seconds };
}

/** Poll until done, then download the MP4. Returns the reported cost. */
export async function awaitVideo(key: string, job: VideoJob, out: string, signal?: AbortSignal, pollMs = 5000): Promise<number | null> {
  const started = Date.now();
  for (;;) {
    if (signal?.aborted) throw new Error("Cancelled");
    const res = await request(`${BASE}/videos/${encodeURIComponent(job.id)}`, { headers: headers(key) }, { signal, retries: 3, timeoutMs: 30_000 });
    const j: any = await res.json().catch(() => ({}));
    if (j.status === "completed") {
      const url = j.unsigned_urls?.[0] ?? `${BASE}/videos/${job.id}/content?index=0`;
      // The result usually sits on a storage host. The API key must not travel there.
      await download(url, out, { signal, auth: { Authorization: `Bearer ${key}` }, authOrigin: new URL(BASE).origin, maxBytes: 500e6 });
      return j.usage?.cost ?? null;
    }
    if (j.status === "failed" || j.status === "cancelled" || j.status === "expired") throw Object.assign(new Error(`Video generation ${j.status}: ${j.error?.message ?? j.error ?? ""}`), { failedJob: true });
    if (Date.now() - started > 15 * 60_000) throw new Error("Video generation timed out after 15 minutes.");
    await new Promise((r) => setTimeout(r, pollMs));
  }
}
