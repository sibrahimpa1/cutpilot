import {
  clipDuration,
  clipStarts,
  timelineDuration,
  type Aspect,
  type MomentSelection,
  type RevisionOp,
  type RevisionPlan,
  type Script,
  type Timeline,
  type Word,
} from "../types";

/* Offline fallbacks for every AI decision. They are deliberately simple and transparent;
   the same interfaces are served by Claude when ANTHROPIC_API_KEY is set. */

export type Sentence = { assetId: string; start: number; end: number; text: string; words: Word[] };

/** Split word streams into sentences on punctuation or pauses longer than 0.7 s. */
export function sentences(assetId: string, words: Word[]): Sentence[] {
  const out: Sentence[] = [];
  let cur: Word[] = [];
  const flush = () => {
    if (!cur.length) return;
    out.push({ assetId, start: cur[0].start, end: cur[cur.length - 1].end, text: cur.map((w) => w.text.trim()).join(" "), words: cur });
    cur = [];
  };
  for (const w of words) {
    const prev = cur[cur.length - 1];
    if (prev && w.start - prev.end > 0.7) flush();
    cur.push(w);
    if (/[.!?]["')\]]?$/.test(w.text.trim()) || cur.length >= 45) flush();
  }
  flush();
  return out;
}

const STOP = new Set(
  "the a an and or but so to of in on at for with from by is are was were be been it this that these those i you we they he she my your our their me us them as if then than just very really".split(" "),
);
const HOOKS = ["secret", "mistake", "never", "always", "why", "how", "biggest", "best", "worst", "first", "truth", "nobody", "most", "changed", "learned", "problem", "realized", "actually", "surprising", "simple"];
const FILLERS = new Set(["um", "uh", "erm", "like", "you know", "sort of", "kind of"]);

const tokens = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, " ").split(/\s+/).filter(Boolean);

export function scoreSentence(s: Sentence, brief: string): number {
  const toks = tokens(s.text);
  if (toks.length < 4) return -5;
  const dur = s.end - s.start;
  const briefToks = new Set(tokens(brief).filter((t) => !STOP.has(t) && t.length > 2));
  let score = 0;
  for (const t of toks) {
    if (briefToks.has(t)) score += 2;
    if (HOOKS.includes(t)) score += 1.5;
    if (FILLERS.has(t)) score -= 1;
    if (/^\d/.test(t)) score += 1;
  }
  if (/\?$/.test(s.text.trim())) score += 1.5;
  if (/\b(you|your)\b/i.test(s.text)) score += 0.8;
  // Prefer clean, quotable lengths (4–14 s).
  if (dur >= 4 && dur <= 14) score += 2;
  else if (dur > 20) score -= 2;
  return score + Math.min(toks.length, 30) / 15;
}

export function heuristicSelect(
  transcripts: { assetId: string; words: Word[]; duration: number }[],
  brief: string,
  targetSeconds: number,
  maxClips: number,
): MomentSelection {
  const all = transcripts.flatMap((t) => sentences(t.assetId, t.words));
  if (!all.length) {
    // No speech found: spread evenly across the footage.
    const moments = transcripts.flatMap((t) => {
      const n = Math.max(1, Math.min(maxClips, Math.round(targetSeconds / 6)));
      const len = Math.min(6, t.duration / n);
      return Array.from({ length: n }, (_, i) => {
        const start = (t.duration / n) * i;
        return { assetId: t.assetId, start, end: Math.min(t.duration, start + len), reason: "Evenly spaced (no speech detected)" };
      });
    });
    return { title: "Highlights", hook: "Highlights", moments: moments.slice(0, maxClips) };
  }
  const ranked = all.map((s, i) => ({ s, i, score: scoreSentence(s, brief) })).sort((a, b) => b.score - a.score);
  const chosen: typeof ranked = [];
  let total = 0;
  for (const r of ranked) {
    if (chosen.length >= maxClips) break;
    const d = r.s.end - r.s.start;
    if (total + d > targetSeconds * 1.15 && chosen.length) continue;
    chosen.push(r);
    total += d;
    if (total >= targetSeconds * 0.9) break;
  }
  const best = chosen[0].s;
  const order = (x: (typeof ranked)[number]) => transcripts.findIndex((t) => t.assetId === x.s.assetId) * 1e6 + x.s.start;
  chosen.sort((a, b) => order(a) - order(b));
  const hookWords = cleanHook(best.text);
  return {
    title: hookWords,
    hook: hookWords,
    moments: chosen.map((c) => ({
      assetId: c.s.assetId,
      start: c.s.start,
      end: c.s.end,
      reason: `Score ${c.score.toFixed(1)}`,
    })),
  };
}

/** A short on-screen hook from a sentence: no fillers, at most 8 words. */
export function cleanHook(text: string): string {
  const words = text
    .replace(/\b(um+|uh+|erm|you know|i mean|honestly|so|well|like),?\s*/gi, "")
    .replace(/^[\s,]+/, "")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length > 8) {
    words.length = 8;
    // Do not stop on a word that leads into the next one.
    while (words.length > 3 && DANGLING.has(words[words.length - 1].toLowerCase().replace(/[^a-z']/g, ""))) words.pop();
  }
  const s = words.join(" ").replace(/[,.;:]+$/, "");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const DANGLING = new Set("the a an and or but so to of in on at for with from by is are was were be how why what that this which when where if we you i they he she it my your our their not".split(" "));

export const FILLER_WORDS = ["um", "uh", "umm", "uhh", "erm", "er", "ah", "hmm"];

export function heuristicScript(prompt: string, seconds: number, narration: "auto" | "on" | "off" = "auto", style = ""): Script {
  const clean = prompt.trim() || "How to make a great short video";
  const parts = clean.split(/(?<=[.!?])\s+|\n+|;\s*/).map((s) => s.trim().replace(/[.!?]+$/, "")).filter((s) => s.length > 3);
  // The first sentence is the topic; any further sentences are the points to make.
  const topic = parts[0] ?? clean;
  const points = parts.slice(1);
  const short = (s: string, n = 5) => s.split(/\s+/).slice(0, n).join(" ");
  const musicPrompt = `Instrumental score for a short video: ${topic}. Mood: ${style || "uplifting, modern"}.`;

  // "Generate me a …" with no talking points reads as a mood piece: shots and music, no voice.
  const moodPiece = narration === "off" || (narration === "auto" && !points.length && /\b(cinematic|footage|shot|drone|b-roll|aesthetic|driving|scenery|montage)\b/i.test(clean));
  if (moodPiece) {
    const subject = topic.replace(/^(generate|make|create|show)( me)?( a| an)?\s+/i, "");
    const angles = [
      "Wide establishing aerial shot",
      "Low tracking shot alongside, close to the ground",
      "Slow close-up detail shot",
      "Sweeping drone shot pulling away into the horizon",
      "Side-on tracking shot at speed",
      "Final wide shot at golden hour",
    ];
    const n = Math.max(3, Math.min(6, Math.round(seconds / 5)));
    return {
      title: short(subject, 8),
      subject,
      look: style || "cinematic, photorealistic, golden hour light, anamorphic lens, rich colour grade",
      musicPrompt,
      scenes: angles.slice(0, n).map((a) => ({ narration: "", visual: `${a}: ${subject}`, onScreen: "", duration: Math.max(3, Math.round(seconds / n)) })),
    };
  }

  const nScenes = Math.max(3, Math.min(7, Math.max(points.length + 2, Math.round(seconds / 6))));
  const scenes: Script["scenes"] = [{ narration: `${topic}. Here's how.`, visual: topic, onScreen: short(topic, 6), duration: 4 }];
  const generic = [
    `Start with the one thing that matters most.`,
    `Keep it simple. Small steps, done every day, beat big plans.`,
    `Avoid the common mistake: trying to do everything at once.`,
    `Measure what works, and drop what doesn't.`,
    `Share what you learn. Teaching it makes it stick.`,
  ];
  for (let i = 0; scenes.length < nScenes - 1; i++) {
    const point = points[i];
    const narr = point ? `${points.length > 1 ? `${["One", "Two", "Three", "Four", "Five", "Six"][i] ?? "Next"}: ` : ""}${point}.` : generic[i % generic.length];
    scenes.push({ narration: narr, visual: point ?? narr, onScreen: point ? short(point) : "", duration: 4 });
  }
  scenes.push({ narration: `Try it this week, and follow for more.`, visual: `${topic}, success, celebration`, onScreen: "Try it this week", duration: 3 });
  return { title: short(topic, 8), subject: "", look: style, musicPrompt, scenes };
}

/* ----------------------------- revisions ---------------------------- */

const ORDINALS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10 };
const COUNTS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
const NTH = `(?:${Object.keys(ORDINALS).join("|")}|last|#?\\d+(?:st|nd|rd|th)?)`;
const SOME = `${NTH}(?:(?:\\s*,\\s*|\\s+)?(?:(?:and|&|to|through|-)\\s*)?(?:the\\s+)?${NTH})*`;
const SHOT = "(?:clip|section|part|scene|segment)s?";
const AMOUNT = "(\\d+(?:\\.\\d+)?|a|one|two|three|half a)[\\s-]*(s|secs?|seconds?|m|mins?|minutes?)\\b";

/** "30 seconds", "1.5 min", "a minute", "0:45" in seconds. */
const amount = (n: string, unit: string) => (n === "half a" ? 0.5 : n === "a" ? 1 : (COUNTS[n] ?? Number(n))) * (/^m/i.test(unit) ? 60 : 1);

/** The clips a request names, as positions from 0. "2 and 3", "the first and the last", "2 to 4". null for one that is not there. */
function clipIndexes(text: string, count: number): (number | null)[] {
  const one = (w: string) => (w === "last" ? count : (ORDINALS[w] ?? parseInt(w.replace(/\D/g, ""), 10)));
  const found: (number | null)[] = [];
  const all = [...text.toLowerCase().matchAll(new RegExp(NTH, "g"))];
  all.forEach((m, i) => {
    const n = one(m[0]);
    const between = i ? text.toLowerCase().slice(all[i - 1].index + all[i - 1][0].length, m.index) : "";
    if (/to|through|-/.test(between)) for (let k = one(all[i - 1][0]) + 1; k < n && k <= count; k++) found.push(k - 1);
    found.push(n >= 1 && n <= count ? n - 1 : null);
  });
  return found;
}

/** Rule-based parser for common revision requests. Handles several requests in one message. */
export function heuristicRevision(instruction: string, t: Timeline): RevisionPlan {
  // Positions mean the edit as the person sees it, while operations run one after another. So changes to
  // the order come first, each counted from where the clips are by then, and the length is settled last.
  const order = t.clips.map((_, i) => i);
  const arrange: RevisionOp[] = [];
  const ops: RevisionOp[] = [];
  let length: RevisionOp | null = null;
  const notes: string[] = [];
  const left: string[] = [];
  const total = timelineDuration(t);
  const quotes: string[] = [];
  const hide = (s: string) => s.replace(/["“][^"”]*["”]/g, (q) => `\u0001${quotes.push(q) - 1}\u0001`);
  const show = (s: string) => s.replace(/\u0001(\d+)\u0001/g, (_, i) => quotes[Number(i)]);
  const verb = "(?:make|remove|delete|cut|drop|replace|change|turn|set|add|use|move|trim|shorten|mute|no|keep|leave|don['’]?t|do not|never)\\b";
  const parts = hide(instruction).split(new RegExp(`;|\\n|\\band then\\b|(?<=[.!])\\s+|,?\\s+but\\s+|,\\s*(?:and\\s+)?(?=${verb})|\\s+and\\s+(?=${verb})`, "i"));
  const drop = (i: number) => {
    const at = order.indexOf(i);
    if (at < 0) return;
    arrange.push({ op: "remove_clip", index: at });
    order.splice(at, 1);
  };
  for (const raw of parts) {
    const p = show(raw).trim();
    if (!p) continue;
    let m: RegExpMatchArray | null;
    const aspect: Aspect | null = /\b(9[:x/]16|vertical|portrait|reels?|tiktok|shorts)\b/i.test(p)
      ? "9:16"
      : /\b(1[:x/]1|square)\b/i.test(p)
        ? "1:1"
        : /\b(16[:x/]9|horizontal|landscape|youtube)\b/i.test(p)
          ? "16:9"
          : null;
    const setLength = (seconds: number) => void (length = { op: "target_duration", seconds: Math.max(1, Number(seconds.toFixed(1))) });
    const lengthIn = "\\b(?:to|under|below|within|over|than|max(?:imum)?|shorten|make (?:it|this|the \\w+)\\D{0,20}?|keep it|get it|cut (?:it )?down|trim (?:it )?down)\\s+(?:(?:about|around|roughly|at most|a max(?:imum)? of|max(?:imum)?|of|in|to|into|under|below|exactly|just)\\s+)*";
    if ((m = p.match(/(?:replace|change|fix)\s+["“']([^"”']+)["”']\s+(?:with|to|into)\s+["“']([^"”']*)["”']/i))) {
      ops.push({ op: "replace_caption_text", find: m[1], replace: m[2] });
    } else if ((m = p.match(new RegExp(`(?:cut|trim|shorten)\\s+(?:the\\s+)?(?:(${NTH})\\s+${SHOT}|${SHOT}\\s+(${NTH}))\\s+(to|by)\\s+${AMOUNT}`, "i")))) {
      const [i] = clipIndexes(m[1] ?? m[2], t.clips.length);
      const by = i == null ? 0 : m[3].toLowerCase() === "by" ? amount(m[4], m[5]) : clipDuration(t.clips[i]) - amount(m[4], m[5]);
      if (i == null || !order.includes(i)) notes.push(`Couldn't find clip "${m[1] ?? m[2]}".`);
      else if (by > 0) arrange.push({ op: "trim_clip", index: order.indexOf(i), head: 0, tail: by });
      else notes.push(`Clip ${i + 1} is already that short.`);
    } else if ((m = p.match(new RegExp(`${AMOUNT}\\s+shorter\\b`, "i")))) {
      setLength(total - amount(m[1].toLowerCase(), m[2]));
    } else if ((m = p.match(new RegExp(lengthIn + AMOUNT, "i")))) {
      setLength(amount(m[1].toLowerCase(), m[2]));
    } else if ((m = p.match(new RegExp(`${lengthIn}(?!9:16|16:9|1:1\\b)(\\d+):([0-5]\\d)\\b`, "i")))) {
      setLength(Number(m[1]) * 60 + Number(m[2]));
    } else if (/\b(don['’]?t|do not|never|keep|leave)\b/i.test(p)) {
      if (/\bonly\b/i.test(p)) notes.push(`Not understood without an AI key: "${p}".`);
      else left.push(p);
    } else if ((m = p.match(/(?:remove|delete|cut|drop)\s+(?:the\s+)?(?:part|bit|section|moment|line)?\s*(?:where|when)?\s*(?:he|she|they|i|we|it)?\s*(?:says?|said|mentions?)\s+["“']([^"”']+)["”']/i))) {
      ops.push({ op: "remove_phrase", text: m[1] });
    } else if (/\b(filler|fillers|ums?|uhs?|ums and uhs)\b/i.test(p) && /\b(remove|delete|cut|drop|clean|no)\b/i.test(p)) {
      const spoken = new Set(t.clips.flatMap((c) => (c.words ?? []).map((w) => w.text.toLowerCase().replace(/[^a-z]/g, ""))));
      const found = FILLER_WORDS.filter((f) => spoken.has(f));
      for (const f of found) ops.push({ op: "remove_phrase", text: f });
      if (!found.length) notes.push("No filler words found in the edit.");
    } else if ((m = p.match(new RegExp(`(?:remove|delete|cut|drop)\\s+(?:the\\s+)?(first|last)\\s+(${Object.keys(COUNTS).join("|")}|\\d+)\\s+${SHOT}`, "i")))) {
      const n = Math.min(t.clips.length, COUNTS[m[2].toLowerCase()] ?? Number(m[2]));
      for (let k = 0; k < n; k++) drop(/first/i.test(m[1]) ? k : t.clips.length - 1 - k);
    } else if ((m = p.match(new RegExp(`(?:remove|delete|cut|drop)\\s+(?:the\\s+)?(?:(${SOME})\\s+${SHOT}\\b|${SHOT}\\s+(${SOME}))`, "i")))) {
      const named = clipIndexes(m[1] ?? m[2], t.clips.length);
      for (const i of named) if (i != null) drop(i);
      if (named.includes(null)) notes.push(`There are ${t.clips.length} clips; "${m[1] ?? m[2]}" names one that isn't there.`);
    } else if ((m = p.match(new RegExp(`(?:remove|delete|cut|drop)\\s+(?:the\\s+)?(\\w+)\\s+${SHOT}\\b`, "i")))) {
      notes.push(`Couldn't find clip "${m[1]}".`);
    } else if ((m = p.match(new RegExp(`move\\s+(?:the\\s+)?(?:(${NTH})\\s+${SHOT}|${SHOT}\\s+(${NTH}))\\s+to\\s+(?:the\\s+)?(?:position\\s+)?(\\w+)`, "i")))) {
      const [a] = clipIndexes(m[1] ?? m[2], t.clips.length);
      const b = /start|beginning|front|first/i.test(m[3]) ? 0 : /end|last/i.test(m[3]) ? order.length - 1 : (clipIndexes(m[3], t.clips.length)[0] ?? null);
      const at = a == null ? -1 : order.indexOf(a);
      if (at < 0 || b == null) notes.push(`Couldn't find that clip or position: "${p}".`);
      else {
        const to = Math.min(b, order.length - 1);
        arrange.push({ op: "move_clip", index: at, to });
        order.splice(to, 0, ...order.splice(at, 1));
      }
    } else if (/\b(no|remove|turn off|disable|hide)\b.*\bcaptions?\b|\bcaptions? off\b/i.test(p)) {
      ops.push({ op: "set_caption_style", style: "off" });
    } else if (/\bkaraoke|word[- ]by[- ]word|animated captions?|highlight/i.test(p)) {
      ops.push({ op: "set_caption_style", style: "karaoke" });
    } else if (/\b(simple|plain|block|subtitle)\b.*\bcaptions?\b/i.test(p)) {
      ops.push({ op: "set_caption_style", style: "block" });
    } else if ((m = p.match(/title\s+(?:to|as|:)?\s*["“']([^"”']+)["”']/i))) {
      ops.push({ op: "set_title", text: m[1] });
    } else if (/\b(no|remove|without)\b.*\btitles?\b/i.test(p)) {
      ops.push({ op: "remove_titles" });
    } else if (/\b(no|remove|without|mute)\b.*\bmusic\b/i.test(p)) {
      ops.push({ op: "remove_music" });
    } else if (/\bmusic\b/i.test(p) && /\b(quieter|lower|softer|down)\b/i.test(p)) {
      const v = t.music?.volume ?? 0.1;
      ops.push({ op: "set_music_volume", volume: v > 0.02 ? Math.max(0.02, v * 0.5) : 0 });
    } else if (/\bmusic\b/i.test(p) && /\b(louder|higher|up)\b/i.test(p)) {
      const v = t.music?.volume ?? 0.1;
      ops.push({ op: "set_music_volume", volume: v < 0.6 ? Math.min(0.6, Math.max(0.05, v * 1.8)) : Math.min(1, v * 1.25) });
    } else if (aspect) {
      ops.push({ op: "set_aspect", aspect });
    } else {
      notes.push(`Not understood without an AI key: "${p}".`);
    }
  }
  const all = [...arrange, ...ops, ...(length ? [length] : [])];
  const explanation =
    (all.length ? `Planned ${all.length} change(s) with the offline rule parser.` : left.length && !notes.length ? `Left as it is: ${left.join("; ")}.` : "No changes planned.") +
    (notes.length ? ` ${notes.join(" ")} Add ANTHROPIC_API_KEY for free-form revisions.` : "");
  return { ops: all, explanation, ...(notes.length ? { missed: notes } : {}) };
}

export function describeTimeline(t: Timeline): string {
  const starts = clipStarts(t);
  const lines = t.clips.map((c, i) => {
    const offset = starts[i];
    const d = c.out - c.in;
    const text = (c.words ?? [])
      .filter((w) => w.end > c.in && w.start < c.out)
      .map((w) => w.text.trim())
      .join(" ");
    const line = `#${i} [${offset.toFixed(1)}–${(offset + d).toFixed(1)}s, ${d.toFixed(1)}s, ${c.kind}${c.label ? `, "${c.label}"` : ""}] ${text || "(no speech)"}`;
    return line;
  });
  return [
    `Title: ${t.title}`,
    `Aspect: ${t.aspect}; captions: ${t.captions.style}; music: ${t.music ? `on (volume ${t.music.volume})` : "off"}; duration ${timelineDuration(t).toFixed(1)}s`,
    `On-screen titles: ${t.titles.map((x) => `"${x.text}" ${x.start.toFixed(1)}–${x.end.toFixed(1)}s`).join("; ") || "none"}`,
    `Caption replacements: ${t.captions.replacements.map((r) => `"${r.find}"→"${r.replace}"`).join(", ") || "none"}`,
    "Clips:",
    ...lines,
  ].join("\n");
}
