import { renameSync, rmSync } from "node:fs";
import type { Measurement } from "../edit/checks";
import { ffmpeg, probe, run } from "./ffmpeg";
import { config } from "../config";

const number = (s: string | undefined) => (s == null || !Number.isFinite(Number(s)) ? null : Number(s));

/** Pull the numbers out of FFmpeg's analysis filters. */
export function parseMeasurement(log: string): Omit<Measurement, "duration" | "videoDuration" | "audioDuration"> {
  // ebur128 prints a running log and one summary at the end; only the summary counts.
  const summary = log.slice(log.lastIndexOf("Summary:"));
  const spans = (re: RegExp) => [...log.matchAll(re)].map((m) => ({ start: Number(m[1]), end: Number(m[2]) }));
  const pairs = (name: string) => {
    const out: { start: number; end: number }[] = [];
    for (const m of log.matchAll(new RegExp(`${name}_(start|end): ?(-?[\\d.]+)`, "g"))) {
      if (m[1] === "start") out.push({ start: Math.max(0, Number(m[2])), end: Infinity });
      else if (out.length) out[out.length - 1].end = Number(m[2]);
    }
    return out;
  };
  const lufs = number(/I:\s+(-?[\d.]+) LUFS/.exec(summary)?.[1]);
  return {
    lufs: lufs != null && lufs <= -69 ? null : lufs, // -70 is the meter's floor: nothing audible
    truePeak: number(/Peak:\s+(-?[\d.]+) dBFS/.exec(summary)?.[1]),
    range: number(/LRA:\s+(-?[\d.]+) LU/.exec(summary)?.[1]),
    black: spans(/black_start:([\d.]+) black_end:([\d.]+)/g),
    silence: pairs("silence"),
    frozen: pairs("freeze"),
  };
}

/** Watch and listen to a finished file once, start to end. */
export async function measureFile(file: string, signal?: AbortSignal): Promise<Measurement> {
  const p = await probe(file);
  const { stderr } = await run(
    config.ffmpeg,
    [
      "-hide_banner", "-nostats", "-i", file,
      "-filter_complex",
      "[0:v]scale=480:-2,blackdetect=d=0.3:pix_th=0.08,freezedetect=n=-60dB:d=2[v];[0:a]silencedetect=n=-50dB:d=1.2,ebur128=peak=true:framelog=quiet[a]",
      "-map", "[v]", "-map", "[a]", "-f", "null", "-",
    ],
    { signal, timeoutMs: 15 * 60_000 },
  );
  const m = parseMeasurement(stderr);
  const close = (xs: { start: number; end: number }[]) => xs.map((x) => ({ start: x.start, end: Math.min(x.end, p.duration) }));
  return { ...m, black: close(m.black), silence: close(m.silence), frozen: close(m.frozen), duration: p.duration, videoDuration: p.videoDuration, audioDuration: p.audioDuration };
}

/** Bring a finished file to a loudness target. The picture is copied, not encoded again. */
export async function setLoudness(file: string, lufs: number, signal?: AbortSignal) {
  const { stderr } = await run(config.ffmpeg, ["-hide_banner", "-nostats", "-i", file, "-vn", "-af", "ebur128=peak=true:framelog=quiet", "-f", "null", "-"], { signal });
  const now = parseMeasurement(stderr).lufs;
  if (now == null || Math.abs(now - lufs) < 0.3) return;
  const tmp = file.replace(/\.mp4$/, ".lufs.mp4");
  try {
    await ffmpeg(
      ["-i", file, "-c:v", "copy", "-af", `volume=${(lufs - now).toFixed(2)}dB,aresample=192000,alimiter=limit=0.80:level=false:attack=3:release=60,aresample=48000`, "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", tmp],
      { signal },
    );
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}
