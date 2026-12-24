import { clipDuration, type Clip, type CropKeyframe } from "../types";

/** Piecewise-linear value of a crop path; flat before the first and after the last keyframe. */
export function cropAt(kf: CropKeyframe[] | undefined, t: number): number {
  if (!kf?.length) return 0.5;
  if (t <= kf[0].t) return kf[0].cx;
  for (let i = 0; i < kf.length - 1; i++) {
    const [a, b] = [kf[i], kf[i + 1]];
    if (t < b.t) return a.cx + ((b.cx - a.cx) * (t - a.t)) / Math.max(1e-6, b.t - a.t);
  }
  return kf[kf.length - 1].cx;
}

/** Move a crop path to a clip that starts `delta` seconds later in the source (negative: earlier). */
export function shiftCrop(kf: CropKeyframe[] | undefined, delta: number, duration: number): CropKeyframe[] | undefined {
  if (!kf?.length) return undefined;
  const at = (t: number) => ({ t, cx: Number(cropAt(kf, t + delta).toFixed(4)) });
  const inside = kf.map((k) => ({ ...k, t: Number((k.t - delta).toFixed(3)) })).filter((k) => k.t > 0.001 && k.t < duration);
  // With a point at the end too, or a pan still under way there would stop at the last point inside.
  return [at(0), ...inside, at(Number(duration.toFixed(3)))];
}

/** Horizontal centre of the frame at a clip-local time. */
export const frameCentre = (c: Clip, t: number) => c.cx ?? cropAt(c.crop, Math.min(t, clipDuration(c)));
