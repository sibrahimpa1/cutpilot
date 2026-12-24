import { Resvg } from "@resvg/resvg-js";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { config } from "../config";
import { overlaySegments, overlaySvg } from "../edit/captions";
import type { Timeline } from "../types";

export * from "../edit/captions";

export function svgToPng(svg: string): Buffer {
  const r = new Resvg(svg, {
    fitTo: { mode: "original" },
    font: { loadSystemFonts: true, defaultFontFamily: config.captionFont },
    background: "rgba(0,0,0,0)",
  });
  return r.render().asPng();
}

/**
 * Render the overlay track as PNG stills plus an ffconcat list. FFmpeg plays the list
 * as one transparent video stream that is overlaid on the edit in a single pass.
 */
export function writeOverlayTrack(t: Timeline, total: number, dir: string): { listPath: string; count: number; remove: () => void } | null {
  const segs = overlaySegments(t, total);
  if (!segs.some((s) => s.state.title || s.state.chunk)) return null;
  const cache = new Map<string, string>();
  const lines = ["ffconcat version 1.0"];
  let n = 0;
  for (const s of segs) {
    let file = cache.get(s.key);
    if (!file) {
      file = `ov_${String(n++).padStart(4, "0")}.png`;
      writeFileSync(path.join(dir, file), svgToPng(overlaySvg(s.state, t, config.captionFont)));
      cache.set(s.key, file);
    }
    lines.push(`file '${file}'`, `duration ${(s.end - s.start).toFixed(4)}`);
  }
  // ffconcat ignores the last duration unless the final file is repeated.
  lines.push(`file '${cache.get(segs[segs.length - 1].key)}'`);
  const listPath = path.join(dir, "overlays.ffconcat");
  writeFileSync(listPath, lines.join("\n") + "\n");
  return {
    listPath,
    count: n,
    remove: () => [listPath, ...[...cache.values()].map((f) => path.join(dir, f))].forEach((f) => rmSync(f, { force: true })),
  };
}
