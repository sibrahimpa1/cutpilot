import { copyFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { randomUUID } from "node:crypto";
import { config, projectDir } from "./config";
import { addAsset, logEvent, type Asset } from "./db";
import { UserError } from "./errors";
import { probe } from "./media/ffmpeg";
import { writeLimited } from "./net";

const VIDEO = /\.(mp4|mov|m4v|mkv|webm|avi)$/i;
const AUDIO = /\.(mp3|wav|m4a|aac|ogg|flac)$/i;
const IMAGE = /\.(png|jpe?g|webp)$/i;
const MAX_SIDE = 8192;

export function safeName(name: string) {
  let base = path.basename(name.normalize("NFC")).replace(/[^\p{L}\p{M}\p{N}_.\- ]+/gu, "_").slice(-120).replace(/^[.\- ]+/, "");
  // File systems count bytes, and most scripts take more than one a letter.
  while (Buffer.byteLength(base) > 200) base = [...base].slice(1).join("");
  return base || "upload";
}

function kindOf(name: string) {
  const kind = VIDEO.test(name) ? "video" : AUDIO.test(name) ? "audio" : IMAGE.test(name) ? "image" : null;
  if (!kind) throw new UserError("Unsupported file type. Use MP4, MOV, MKV, WebM, AVI, MP3, WAV, M4A, OGG, FLAC, PNG, JPG or WebP.", 415);
  return kind;
}

/** Copy the bytes in, check what they really are, then register the asset. Nothing is left behind on failure. */
async function ingest(projectId: string, name: string, src: NodeJS.ReadableStream | string): Promise<Asset> {
  const clean = safeName(name);
  const kind = kindOf(clean);
  const max = config.maxUploadBytes;
  const tooLarge = () => new UserError(`The file is larger than ${Math.round(max / 1e6)} MB.`, 413);
  const file = path.join(projectDir(projectId, "assets"), `${randomUUID().slice(0, 8)}_${clean}`);
  try {
    if (typeof src === "string") {
      if (statSync(src).size > max) throw tooLarge();
      copyFileSync(src, file);
    } else await writeLimited(src, file, max, tooLarge);
    const p = await probe(file).catch(() => {
      throw new UserError(`${clean} is not a media file FFmpeg can read.`, 415);
    });
    if (kind === "audio" ? !p.hasAudio : !p.hasVideo) throw new UserError(`${clean} has no ${kind === "audio" ? "audio" : "video"} stream.`, 415);
    if (Math.max(p.width ?? 0, p.height ?? 0) > MAX_SIDE) throw new UserError(`${clean} is larger than ${MAX_SIDE} pixels on one side.`, 415);
    const a = addAsset({
      projectId,
      kind,
      name: clean,
      path: file,
      duration: kind === "image" ? null : p.duration || null,
      width: p.width,
      height: p.height,
      hasAudio: p.hasAudio,
    });
    logEvent({
      projectId,
      actor: "user",
      tool: "Upload",
      action: `Added ${kind}`,
      detail: `${clean} (${(statSync(file).size / 1e6).toFixed(1)} MB${a.duration ? `, ${a.duration.toFixed(1)}s` : ""}${p.width ? `, ${p.width}×${p.height}` : ""})`,
      durationMs: null,
    });
    return a;
  } catch (e) {
    rmSync(file, { force: true });
    throw e;
  }
}

/** Stream an upload straight to disk (no buffering of large videos in memory). */
export function importStream(projectId: string, name: string, body: ReadableStream<Uint8Array> | NodeJS.ReadableStream): Promise<Asset> {
  return ingest(projectId, name, "getReader" in (body as any) ? Readable.fromWeb(body as any) : (body as NodeJS.ReadableStream));
}

export function importFile(projectId: string, srcPath: string): Promise<Asset> {
  return ingest(projectId, srcPath, srcPath);
}
