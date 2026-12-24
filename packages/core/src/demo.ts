import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { dataDir } from "./config";
import { importFile } from "./assets";
import { createProject, getProject, setTranscript, updateProject, type Project } from "./db";
import { concatQuote, ffmpeg, probe } from "./media/ffmpeg";
import { svgToPng } from "./media/overlays";
import { commandExists, espeak, macSay, silentTTS } from "./providers/speech";
import type { Transcript, Word } from "./types";

/*
 * A ~60 s fictional "founder interview" for trying Edit mode without your own footage:
 * a 1920×1080 talking-head style shot whose subject drifts across the frame (so 9:16
 * reframing has something to track) and a spoken answer with filler words and soundbites.
 */

const ANSWER = `So, um, the question I get most is how we run a fully remote team without drowning in meetings.
Honestly, the first year we got it completely wrong. We had a meeting for everything, and nobody had time to actually build anything.
The biggest mistake was treating chat like a meeting room. Every message felt urgent, so everyone answered everything, all day.
Here's what changed it for us. We write things down first. Every decision starts as a one page doc, and people comment when they have focus time, not when a notification fires.
We kept exactly two meetings a week. A Monday plan, and a Friday demo where you show real work, not slides.
And, you know, I think the surprising part was trust. When you can read how a decision was made, you stop needing to be in the room.
Our output went up, and people actually take their evenings back.
If you lead a remote team, try this for one month. Cut one recurring meeting, and replace it with a written update. You'll see the difference in a week.`;

const W = 1920;
const H = 1080;

function backgroundSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs>
    <radialGradient id="g" cx="0.5" cy="0.35" r="0.9"><stop offset="0" stop-color="#3a3f58"/><stop offset="1" stop-color="#14161f"/></radialGradient>
    <filter id="b"><feGaussianBlur stdDeviation="40"/></filter>
  </defs>
  <rect width="100%" height="100%" fill="url(#g)"/>
  <g filter="url(#b)" opacity="0.55">
    <rect x="120" y="180" width="360" height="520" rx="30" fill="#5b4b3a"/>
    <rect x="1460" y="140" width="300" height="640" rx="30" fill="#2f4a46"/>
    <circle cx="1560" cy="300" r="120" fill="#e0b46c" opacity="0.6"/>
  </g>
  <rect x="0" y="880" width="${W}" height="200" fill="#0e1016" opacity="0.6"/>
</svg>`;
}

function personSvg() {
  // A stylised presenter: head, shoulders, shirt collar, with crisp edges for the tracker to find.
  const w = 520;
  const h = 860;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
  <defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3b82f6"/><stop offset="1" stop-color="#1e3a8a"/></linearGradient></defs>
  <path d="M30 ${h} C30 600 110 520 260 520 C410 520 490 600 490 ${h} Z" fill="url(#s)"/>
  <path d="M200 525 L260 610 L320 525 Z" fill="#f1f5f9"/>
  <rect x="222" y="430" width="76" height="110" rx="30" fill="#e8b68f"/>
  <ellipse cx="260" cy="320" rx="135" ry="160" fill="#f2c39e"/>
  <path d="M116 336 C92 70 428 70 404 336 C398 250 344 214 300 240 C252 206 168 224 116 336 Z" fill="#2b1d16"/>
  <circle cx="212" cy="330" r="13" fill="#2b1d16"/><circle cx="308" cy="330" r="13" fill="#2b1d16"/>
  <path d="M215 405 Q260 430 305 405" stroke="#8a4b3a" stroke-width="10" fill="none" stroke-linecap="round"/>
</svg>`;
}

/** The spoken answer, sentence by sentence, with where each one starts. The text is known, so no speech recognition is needed. */
async function speak(dir: string): Promise<{ file: string; words: Word[]; duration: number }> {
  const tts = process.platform === "darwin" ? macSay : commandExists("espeak-ng") ? espeak : silentTTS;
  const lines = ANSWER.replace(/\n/g, " ").match(/[^.]+\.+/g)!.map((s) => s.trim());
  const words: Word[] = [];
  const takes: string[] = [];
  let at = 0;
  for (const [i, line] of lines.entries()) {
    const take = path.join(dir, `line_${i}.wav`);
    await tts.synth(line, take);
    // Speech engines pad each take. Cut that off, so the words line up and the gaps are ours.
    const voice = path.join(dir, `line_${i}.cut.wav`);
    await ffmpeg(["-i", take, "-af", "silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse", "-c:a", "pcm_s16le", voice]);
    let { duration } = await probe(voice);
    if (!(duration > 0.3)) {
      copyFileSync(take, voice); // the silent engine has nothing but silence
      duration = (await probe(voice)).duration;
    }
    // Longer words take longer to say; a comma is a short stop.
    const parts = line.split(/\s+/);
    const weight = (w: string) => w.replace(/\W/g, "").length + 2 + (/,$/.test(w) ? 3 : 0);
    const total = parts.reduce((s, w) => s + weight(w), 0);
    let t = at;
    for (const w of parts) {
      const d = (weight(w) / total) * duration;
      words.push({ text: w, start: Number(t.toFixed(3)), end: Number((t + d * (/,$/.test(w) ? 0.8 : 0.96)).toFixed(3)) });
      t += d;
    }
    takes.push(voice);
    // One long pause for the clean-up to find.
    const gap = i === 3 ? 1.4 : 0.35;
    const quiet = path.join(dir, `gap_${i}.wav`);
    await ffmpeg(["-f", "lavfi", "-t", String(gap), "-i", "anullsrc=r=48000:cl=stereo", "-c:a", "pcm_s16le", quiet]);
    takes.push(quiet);
    at += duration + gap;
  }
  const list = path.join(dir, "takes.txt");
  writeFileSync(list, takes.map((f) => `file ${concatQuote(f)}`).join("\n"));
  const file = path.join(dir, "answer.wav");
  await ffmpeg(["-f", "concat", "-safe", "0", "-i", list, "-c:a", "pcm_s16le", file]);
  return { file, words, duration: at };
}

const card = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="#d9dde1"/>${body}</svg>`;
const line = (x: number, y: number, w: number, fill = "#9aa4ad", h = 18) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`;

/** Two stills to lay over the talking head: a written decision, and a week with two meetings in it. */
const CUTAWAYS = {
  "decision-doc.png": card(
    `<rect x="460" y="90" width="820" height="990" fill="#ffffff"/>${line(540, 170, 420, "#2b3238", 36)}` +
      [250, 290, 330, 410, 450, 490, 530, 650, 690, 730, 850, 890].map((y, i) => line(540, y, [640, 600, 420, 650, 610, 640, 300, 620, 650, 380, 630, 520][i])).join("") +
      `<rect x="540" y="440" width="610" height="38" fill="#f4d58a" opacity="0.6"/>` +
      [410, 650].map((y, i) => `<rect x="1330" y="${y - 20}" width="330" height="130" fill="#ffffff"/><circle cx="1370" cy="${y + 20}" r="18" fill="${i ? "#5b8f7b" : "#a5674b"}"/>${line(1402, y + 10, 180)}${line(1356, y + 54, 260)}`).join(""),
  ),
  "two-meetings.png": card(
    ["Mon", "Tue", "Wed", "Thu", "Fri"]
      .map(
        (d, i) =>
          `<rect x="${190 + i * 312}" y="150" width="292" height="800" fill="#ffffff"/><text x="${214 + i * 312}" y="210" font-family="Arial" font-size="40" font-weight="700" fill="#2b3238">${d}</text>` +
          (i === 0 || i === 4 ? `<rect x="${206 + i * 312}" y="${i ? 640 : 300}" width="260" height="110" fill="#2f6f8f"/><text x="${226 + i * 312}" y="${i ? 706 : 366}" font-family="Arial" font-size="34" font-weight="700" fill="#ffffff">${i ? "Demo" : "Plan"}</text>` : ""),
      )
      .join(""),
  ),
};

export type DemoFootage = { video: string; stills: string[]; transcript: Transcript };

/** Generate (or reuse) the demo interview with its transcript and two stills. */
export async function makeDemoFootage(outDir = path.join(dataDir(), "demo")): Promise<DemoFootage> {
  const out = path.resolve(outDir);
  const file = path.join(out, "interview.mp4");
  const meta = path.join(out, "interview.json");
  const stills = Object.keys(CUTAWAYS).map((n) => path.join(out, n));
  const result = () => ({ video: file, stills, transcript: JSON.parse(readFileSync(meta, "utf8")) as Transcript });
  if (existsSync(file) && existsSync(meta)) return result();
  // Built in its own folder and moved into place at the end: a second click must not pick up half a file.
  const work = path.join(out, `build.${randomUUID().slice(0, 8)}`);
  mkdirSync(work, { recursive: true });
  try {
  for (const [name, svg] of Object.entries(CUTAWAYS)) writeFileSync(path.join(out, name), svgToPng(svg));
  writeFileSync(path.join(work, "bg.png"), svgToPng(backgroundSvg()));
  writeFileSync(path.join(work, "person.png"), svgToPng(personSvg()));
  const { file: voice, words, duration } = await speak(work);
  const tmp = path.join(work, "interview.mp4");

  // Subject drifts left↔right (period ~38 s) and bobs gently, like a presenter who moves around.
  await ffmpeg(
    [
      "-loop", "1", "-framerate", "30", "-i", path.join(work, "bg.png"),
      "-loop", "1", "-framerate", "30", "-i", path.join(work, "person.png"),
      "-i", voice,
      "-filter_complex",
      `[0:v]format=yuv420p[bg];[1:v]format=rgba[p];[bg][p]overlay=x='700+560*sin(2*PI*t/38)':y='${H - 860}+10*sin(2*PI*t/2.7)':shortest=0,` +
        `noise=alls=6:allf=t,format=yuv420p[v]`,
      "-map", "[v]", "-map", "2:a",
      "-t", String(duration + 0.5),
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "160k", "-shortest",
      tmp,
    ],
  );
  writeFileSync(meta, JSON.stringify({ provider: "sample transcript", words } satisfies Transcript));
  renameSync(tmp, file);
  return result();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** A project with the interview, ready to run. */
export async function createDemoProject(): Promise<Project> {
  const demo = await makeDemoFootage();
  const p = createProject({
    name: "Remote team interview",
    mode: "edit",
    brief: "A 30 second cut about running a remote team without drowning in meetings. Open on the strongest line, end on the call to action.",
  });
  const video = await importFile(p.id, demo.video);
  setTranscript(video.id, demo.transcript);
  for (const s of demo.stills) await importFile(p.id, s);
  // No paid media in the demo, whichever keys are set.
  updateProject(p.id, ({ graphs }) => {
    for (const n of graphs.edit.nodes) if (n.type === "music") n.params = { ...n.params, source: "generated" };
    return { graphs, budgetUsd: 0 };
  });
  return getProject(p.id)!;
}

