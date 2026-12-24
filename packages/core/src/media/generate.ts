import { writeFileSync } from "node:fs";
import { ffmpeg } from "./ffmpeg";
import { svgToPng } from "./overlays";

/* ------------------------------------------------------------------ */
/* Music bed: a soft four-chord pad synthesised by FFmpeg. Royalty     */
/* free by construction, so there are no licensing questions.          */
/* ------------------------------------------------------------------ */

const PROGRESSIONS: number[][][] = [
  // I – V – vi – IV in C, voiced low
  [[130.81, 164.81, 196.0], [98.0, 123.47, 146.83], [110.0, 130.81, 164.81], [87.31, 110.0, 130.81]],
  // i – VI – III – VII in A minor
  [[110.0, 130.81, 164.81], [87.31, 110.0, 130.81], [130.81, 164.81, 196.0], [98.0, 123.47, 146.83]],
];

export function musicExpression(seed = 0, chordSeconds = 4): string {
  const prog = PROGRESSIONS[Math.abs(seed) % PROGRESSIONS.length];
  const loop = chordSeconds * prog.length;
  const pick = (voice: number) => {
    let e = String(prog[prog.length - 1][voice]);
    for (let i = prog.length - 2; i >= 0; i--) e = `if(lt(mod(t,${loop}),${(i + 1) * chordSeconds}),${prog[i][voice]},${e})`;
    return e;
  };
  // Envelope reaches zero at every chord change, which hides the phase jump.
  const env = `(0.5-0.5*cos(2*PI*mod(t,${chordSeconds})/${chordSeconds}))`;
  const voices = [0, 1, 2].map((v) => `sin(2*PI*${pick(v)}*t)+0.35*sin(4*PI*${pick(v)}*t)`).join("+");
  const sub = `0.6*sin(PI*${pick(0)}*t)`;
  return `0.11*${env}*(${voices}+${sub})`;
}

export async function generateMusicBed(out: string, seconds = 32, seed = 0, signal?: AbortSignal) {
  const expr = musicExpression(seed);
  await ffmpeg(
    [
      "-f",
      "lavfi",
      "-i",
      `aevalsrc='${expr}':s=48000:d=${seconds}`,
      "-af",
      "lowpass=f=1800,aecho=0.8:0.7:120|240:0.35|0.2,volume=1.4,aformat=channel_layouts=stereo",
      "-c:a",
      "pcm_s16le",
      out,
    ],
    { signal },
  );
  return out;
}

/* ------------------------------------------------------------------ */
/* Placeholder scene art (used when no image or stock provider key).  */
/* ------------------------------------------------------------------ */

/** Sky, sun, far ground, near ground. */
const PALETTES = [
  ["#d9c7a3", "#c8553d", "#7d8a6a", "#3b4a3f"],
  ["#a9c2c6", "#f1e3b8", "#4f7480", "#22414b"],
  ["#e3b98f", "#f4e6c8", "#a3593c", "#4a2f28"],
  ["#c3cdb4", "#e9b44c", "#6f8f5f", "#2f4a34"],
  ["#2b3a45", "#e8dfc8", "#4d6470", "#17232b"],
  ["#e6d6c8", "#3f7d78", "#b98b6e", "#5a4438"],
];

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const STOP = new Set("a an the of and or to in on with for at by from into over under is are be this that your you their our its as".split(" "));

export function keyword(prompt: string): string {
  const words = prompt.replace(/[^\p{L}\p{N}\s-]/gu, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w.toLowerCase()));
  return (words.sort((a, b) => b.length - a.length)[0] ?? "scene").toUpperCase();
}

/** A flat storyboard frame: a horizon, a sun and the shot's main word. Stands in for a picture nobody has made yet. */
export function sceneCardSvg(prompt: string, index: number, width: number, height: number): string {
  const h = hash(prompt + index);
  const [sky, sun, far, near] = PALETTES[h % PALETTES.length];
  const rnd = (k: number) => ((h >>> (k * 3)) % 1000) / 1000;
  const n = (v: number) => v.toFixed(0);
  const ground = (y: number, rise: number, fill: string) =>
    `<path d="M0 ${n(height * (y + rise))} Q${n(width * (0.3 + 0.4 * rnd(2)))} ${n(height * (y - rise))} ${n(width)} ${n(height * (y + rise * 0.4))} V${height} H0 Z" fill="${fill}"/>`;
  const word = keyword(prompt);
  const fs = Math.min((width * 0.8) / Math.max(5, word.length * 0.72), height * 0.09);
  const r = Math.min(width, height) * (0.13 + 0.08 * rnd(1));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="${sky}"/>
  <circle cx="${n(width * (0.22 + 0.56 * rnd(3)))}" cy="${n(height * (0.3 + 0.12 * rnd(4)))}" r="${n(r)}" fill="${sun}"/>
  ${ground(0.56, 0.05, far)}
  ${ground(0.68, -0.04, near)}
  <text x="50%" y="${n(height * 0.63 + fs * 0.35)}" text-anchor="middle" font-family="Arial" font-weight="700" font-size="${n(fs)}" fill="#ffffff" fill-opacity="0.9">${word.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</text>
</svg>`;
}

export function writeSceneCard(out: string, prompt: string, index: number, width: number, height: number) {
  writeFileSync(out, svgToPng(sceneCardSvg(prompt, index, width, height)));
  return out;
}
