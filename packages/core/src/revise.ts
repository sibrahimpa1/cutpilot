import { anchorTime, clipAt, isPieceOf, sourceKey } from "./edit/anchors";
import { shiftCrop } from "./edit/frame";
import { clipDuration, timelineDuration, type Clip, type RevisionOp, type Timeline, type Title, type Word } from "./types";

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}']+/gu, "");
export const MIN_CLIP = 0.3;

export type ApplyResult = { timeline: Timeline; notes: string[]; needsReframe: boolean };

/** What applyOps may know about the project's media. Without it, clips can only get shorter. */
export type EditContext = {
  assets?: Record<string, { kind: "video" | "audio" | "image"; path: string; duration: number | null; words?: Word[] }>;
};

function cloneTimeline(t: Timeline): Timeline {
  return JSON.parse(JSON.stringify(t));
}

/** Words whose middle lies inside the range, so one word never shows up on both sides of a cut. */
const wordsBetween = (words: Word[], from: number, to: number) => words.filter((w) => (w.start + w.end) / 2 >= from && (w.start + w.end) / 2 < to);

function wordsIn(c: Clip, start: number, end: number) {
  return (c.words ?? []).filter((w) => w.end > start && w.start < end);
}

/** Cut [a, b] (source time) out of a clip: returns 0, 1 or 2 clips. A sliver goes too, unless a whole word is in it. */
export function cutRange(c: Clip, a: number, b: number): Clip[] {
  const out: Clip[] = [];
  const worth = (from: number, to: number) => to - from >= MIN_CLIP || (to - from >= 0.1 && (c.words ?? []).some((w) => w.start >= from - 0.001 && w.end <= to + 0.001));
  if (worth(c.in, a)) out.push({ ...c, id: `${c.id}a`, out: a, words: wordsIn(c, c.in, a) });
  if (worth(b, c.out)) out.push({ ...c, id: `${c.id}b`, in: b, words: wordsIn(c, b, c.out), crop: shiftCrop(c.crop, b - c.in, c.out - b) });
  return out;
}

/** Find every occurrence of a spoken phrase. Returns [clipIndex, start, end] in source time. */
export function findPhrase(t: Timeline, phrase: string): { clip: number; start: number; end: number }[] {
  const target = phrase.split(/\s+/).map(norm).filter(Boolean);
  const hits: { clip: number; start: number; end: number }[] = [];
  if (!target.length) return hits;
  t.clips.forEach((c, ci) => {
    const ws = wordsIn(c, c.in, c.out);
    for (let i = 0; i + target.length <= ws.length; i++) {
      if (target.every((tok, k) => norm(ws[i + k].text) === tok)) {
        hits.push({ clip: ci, start: ws[i].start, end: ws[i + target.length - 1].end });
      }
    }
  });
  return hits;
}

/** The source range to take out for a phrase: a little air, but never into the neighbouring words. */
export function phraseRange(c: Clip, start: number, end: number) {
  const ws = c.words ?? [];
  const before = Math.max(c.in, ...ws.filter((w) => w.end <= start + 0.001).map((w) => w.end));
  const after = Math.min(c.out, ...ws.filter((w) => w.start >= end - 0.001).map((w) => w.start));
  return { from: Math.max(before, start - 0.04), to: Math.min(after, end + 0.06) };
}

type Anchor = { clip: string; at: number } | null;

/** Titles follow the picture they were placed on. One that opens the video stays at the opening. */
function titleAnchors(t: Timeline): Map<Title, Anchor> {
  return new Map(
    t.titles.map((x) => {
      const c = x.start < 0.05 ? null : clipAt(t, x.start);
      return [x, c ? { clip: c.clip.id, at: c.at } : null];
    }),
  );
}

function settleTitles(t: Timeline, anchors: Map<Title, Anchor>) {
  const total = timelineDuration(t);
  t.titles = t.titles
    .map((x) => {
      const a = anchors.get(x);
      if (!a) return x;
      const start = anchorTime(t, a);
      return start == null ? null : { ...x, start, end: start + (x.end - x.start) };
    })
    .filter((x): x is Title => !!x && x.start < total - 0.05)
    .map((x) => ({ ...x, end: Math.min(x.end, total) }));
}

/** Two neighbours that are one uninterrupted stretch of the same recording become one clip again. */
function joinAt(t: Timeline, i: number, anchors: Map<Title, Anchor>) {
  const [a, b] = [t.clips[i], t.clips[i + 1]];
  if (!a || !b || a.kind !== "video" || b.kind !== "video" || sourceKey(a) !== sourceKey(b) || Math.abs(a.out - b.in) > 0.02) return;
  if ((a.gain ?? 1) !== (b.gain ?? 1) || (a.zoom ?? 1) !== (b.zoom ?? 1) || a.cx !== b.cx || a.audioSrc !== b.audioSrc) return;
  const offset = b.in - a.in;
  const crop = [...(a.crop ?? []).filter((k) => k.t < offset), ...(b.crop ?? []).map((k) => ({ ...k, t: k.t + offset }))];
  // Keep the id of the clip that was already there, so anchored titles and cutaways still find it.
  const id = a.id.startsWith("n") && !b.id.startsWith("n") ? b.id : a.id;
  const joined: Clip = { ...a, id, out: b.out, words: [...a.words, ...b.words.filter((w) => !a.words.some((x) => x.start === w.start))] };
  if (crop.length) joined.crop = crop;
  // Whatever was tied to the half that gives up its id moves along.
  const gone = id === a.id ? b : a;
  for (const x of [...anchors.values(), ...(t.cutaways ?? [])])
    if (x && isPieceOf(gone.id, x.clip) && !isPieceOf(id, x.clip) && x.at >= gone.in - 0.001 && x.at < gone.out) x.clip = id;
  t.clips.splice(i, 2, joined);
}

const freeId = (taken: Iterable<string>, prefix: string) => {
  const used = new Set(taken);
  let n = 1;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
};

/** Apply revision operations to a timeline. Pure: the same ops always give the same edit. */
export function applyOps(input: Timeline, ops: RevisionOp[], ctx: EditContext = {}): ApplyResult {
  const t = cloneTimeline(input);
  const notes: string[] = [];
  let needsReframe = false;
  const valid = (i: number, what: string) => {
    if (i >= 0 && i < t.clips.length) return true;
    notes.push(`${what}: clip #${i} doesn't exist (the edit has ${t.clips.length} clips).`);
    return false;
  };
  const find = (id: string) => {
    const i = t.clips.findIndex((c) => c.id === id);
    if (i < 0) notes.push("That clip is no longer in the edit.");
    return i;
  };
  const trim = (c: Clip, nin: number, nout: number) => {
    const all = c.assetId ? ctx.assets?.[c.assetId]?.words : undefined;
    const crop = shiftCrop(c.crop, nin - c.in, nout - nin);
    if (crop) c.crop = crop;
    const grew = nin < c.in - 0.001 || nout > c.out + 0.001;
    c.words = grew && all ? wordsBetween(all, nin, nout) : wordsIn(c, nin, nout);
    c.in = nin;
    c.out = nout;
  };
  const mediaEnd = (c: Clip) => (c.kind === "image" || !c.assetId ? null : (ctx.assets?.[c.assetId]?.duration ?? null));

  for (const op of ops) {
    const anchors = titleAnchors(t);
    switch (op.op) {
      case "remove_clip":
        if (!valid(op.index, "remove_clip")) break;
        if (t.clips.length === 1) {
          notes.push("Kept the last remaining clip; an edit needs at least one.");
          break;
        }
        t.clips.splice(op.index, 1);
        break;
      case "delete_clips": {
        const left = t.clips.filter((c) => !op.ids.includes(c.id));
        if (left.length === t.clips.length) notes.push("Those clips are no longer in the edit.");
        else if (!left.length) notes.push("Kept the clips; an edit needs at least one.");
        else t.clips = left;
        break;
      }
      case "move_clip": {
        if (!valid(op.index, "move_clip")) break;
        const [c] = t.clips.splice(op.index, 1);
        t.clips.splice(Math.min(Math.max(0, op.to), t.clips.length), 0, c);
        break;
      }
      case "place_clip": {
        const i = find(op.id);
        if (i < 0 || op.before === op.id || (op.before != null && find(op.before) < 0)) break;
        const [c] = t.clips.splice(i, 1);
        t.clips.splice(op.before == null ? t.clips.length : t.clips.findIndex((x) => x.id === op.before), 0, c);
        break;
      }
      case "trim_clip": {
        if (!valid(op.index, "trim_clip")) break;
        const c = t.clips[op.index];
        const nin = c.in + op.head;
        const nout = c.out - op.tail;
        if (nout - nin < MIN_CLIP) {
          notes.push(`trim_clip: trimming #${op.index} would leave less than ${MIN_CLIP}s; skipped.`);
          break;
        }
        trim(c, nin, nout);
        break;
      }
      case "trim_to": {
        const i = find(op.id);
        if (i < 0) break;
        const c = t.clips[i];
        const still = c.kind === "image" && !c.audioSrc;
        const end = mediaEnd(c);
        // With no media length to check against, a clip may shrink but not grow. Silent stills can always grow.
        const nin = still || end != null ? op.in : Math.max(c.in, op.in);
        const nout = still ? op.out : Math.min(end ?? c.out, op.out);
        if (nout - nin < MIN_CLIP) {
          notes.push(`A clip can't be shorter than ${MIN_CLIP} s.`);
          break;
        }
        trim(c, nin, nout);
        break;
      }
      case "split_clip": {
        const i = find(op.id);
        if (i < 0) break;
        const c = t.clips[i];
        if (op.at - c.in < MIN_CLIP || c.out - op.at < MIN_CLIP) {
          notes.push(`Too close to the edge to split; both parts need ${MIN_CLIP} s.`);
          break;
        }
        const [a, b] = cutRange(c, op.at, op.at);
        t.clips.splice(i, 1, { ...a, words: wordsBetween(c.words, 0, op.at) }, { ...b, words: wordsBetween(c.words, op.at, Infinity) });
        break;
      }
      case "cut_range": {
        if (op.to <= op.from) break;
        let hit = false;
        const next = t.clips.flatMap((c) => {
          if (!isPieceOf(c.id, op.clip) || op.to <= c.in + 0.001 || op.from >= c.out - 0.001) return [c];
          hit = true;
          return cutRange(c, Math.max(c.in, op.from), Math.min(c.out, op.to));
        });
        if (!next.length) notes.push("That would remove everything, so nothing was cut.");
        else if (!hit) notes.push("That part is already gone.");
        else t.clips = next;
        break;
      }
      case "insert_range": {
        const a = ctx.assets?.[op.assetId];
        if (!a || a.kind === "audio") {
          notes.push("That footage is not in this project.");
          break;
        }
        const from = a.kind === "image" ? 0 : op.from;
        const to = a.kind === "image" ? op.to - op.from : Math.min(a.duration ?? op.to, op.to);
        if (to - from < MIN_CLIP) {
          notes.push(`A clip can't be shorter than ${MIN_CLIP} s.`);
          break;
        }
        const at = op.before == null ? t.clips.length : find(op.before);
        if (at < 0) break;
        t.clips.splice(at, 0, {
          id: freeId(t.clips.map((c) => c.id.replace(/[ab]+$/, "")), "n"),
          kind: a.kind,
          src: a.path,
          assetId: op.assetId,
          in: from,
          out: to,
          words: wordsBetween(a.words ?? [], from, to),
        });
        joinAt(t, at, anchors);
        joinAt(t, at - 1, anchors);
        if (t.aspect !== "16:9" && a.kind === "video") needsReframe = true;
        break;
      }
      case "set_clip": {
        const i = find(op.id);
        if (i < 0) break;
        const c = t.clips[i];
        if (op.gain !== undefined) c.gain = op.gain;
        if (op.zoom !== undefined) c.zoom = op.zoom;
        if (op.cx === null) delete c.cx;
        else if (op.cx !== undefined) c.cx = op.cx;
        break;
      }
      case "add_cutaway": {
        const a = ctx.assets?.[op.assetId];
        if (!a || a.kind === "audio") {
          notes.push("That picture or video is not in this project.");
          break;
        }
        if (anchorTime(t, op) == null) {
          notes.push("That moment is no longer in the edit.");
          break;
        }
        const out = a.kind === "image" ? op.out : Math.min(a.duration ?? op.out, op.out);
        if (out - op.in < MIN_CLIP) break;
        const list = (t.cutaways ??= []);
        list.push({ id: freeId(list.map((c) => c.id), "k"), assetId: op.assetId, kind: a.kind, src: a.path, in: op.in, out, clip: op.clip, at: op.at });
        break;
      }
      case "update_cutaway": {
        const c = t.cutaways?.find((x) => x.id === op.id);
        if (!c) {
          notes.push("That cutaway is no longer in the edit.");
          break;
        }
        const end = c.kind === "image" ? Infinity : (ctx.assets?.[c.assetId]?.duration ?? c.out);
        const [cin, cout] = [op.in ?? c.in, Math.min(end, op.out ?? c.out)];
        if (cout - cin >= MIN_CLIP) Object.assign(c, { in: cin, out: cout });
        if (op.clip && op.at !== undefined && anchorTime(t, { clip: op.clip, at: op.at }) != null) Object.assign(c, { clip: op.clip, at: op.at });
        break;
      }
      case "remove_cutaway":
        t.cutaways = (t.cutaways ?? []).filter((c) => c.id !== op.id);
        break;
      case "remove_phrase": {
        const hits = findPhrase(t, op.text);
        if (!hits.length) {
          notes.push(`remove_phrase: "${op.text}" isn't spoken in the current edit.`);
          break;
        }
        const left = t.clips.flatMap((c, i) => {
          // Ranges are read off the whole clip and cut back to front from whichever piece still holds them.
          const ranges = hits.filter((h) => h.clip === i).map((h) => phraseRange(c, h.start, h.end));
          return ranges.reverse().reduce((pieces, r) => pieces.flatMap((p) => (r.to <= p.in + 0.001 || r.from >= p.out - 0.001 ? [p] : cutRange(p, Math.max(p.in, r.from), Math.min(p.out, r.to)))), [c]);
        });
        if (left.length) t.clips = left;
        else notes.push("remove_phrase would remove everything, so nothing was cut.");
        break;
      }
      case "set_aspect":
        if (t.aspect !== op.aspect) {
          t.aspect = op.aspect;
          t.clips.forEach((c) => (delete c.crop, delete c.cx));
          needsReframe = true;
        }
        break;
      case "replace_caption_text":
        t.captions.replacements = [...t.captions.replacements.filter((r) => norm(r.find) !== norm(op.find)), { find: op.find, replace: op.replace }];
        break;
      case "remove_caption_fix":
        t.captions.replacements = t.captions.replacements.filter((r) => norm(r.find) !== norm(op.find));
        break;
      case "set_caption_style":
        t.captions.style = op.style;
        break;
      case "set_title":
        if (t.titles.length) t.titles[0].text = op.text;
        else t.titles.push({ id: "t1", text: op.text, start: 0, end: Math.min(3, timelineDuration(t)), position: "top" });
        t.title = op.text;
        break;
      case "add_title": {
        const x: Title = { id: freeId(t.titles.map((y) => y.id ?? ""), "t"), text: op.text, start: op.start, end: Math.max(op.end, op.start + 0.5), position: op.position };
        t.titles = [...t.titles, x].sort((a, b) => a.start - b.start);
        break;
      }
      case "update_title": {
        const x = t.titles.find((y) => y.id === op.id);
        if (!x) {
          notes.push("That title is no longer in the edit.");
          break;
        }
        const start = op.start ?? x.start;
        Object.assign(x, { text: op.text ?? x.text, position: op.position ?? x.position, start, end: Math.max(start + 0.5, op.end ?? x.end) });
        anchors.delete(x); // it was just placed by hand
        t.titles.sort((a, b) => a.start - b.start);
        break;
      }
      case "remove_title":
        t.titles = t.titles.filter((x) => x.id !== op.id);
        break;
      case "remove_titles":
        t.titles = [];
        break;
      case "set_music_volume":
        if (t.music) t.music.volume = op.volume;
        else notes.push("set_music_volume: this edit has no music.");
        break;
      case "remove_music":
        t.music = null;
        break;
      case "set_loudness":
        t.loudness = op.lufs;
        break;
      case "set_transition":
        t.transition = { type: op.type, duration: op.duration };
        break;
      case "target_duration": {
        const target = op.seconds;
        // 1) Drop whole clips from the end while that still leaves at least ~90% of the target.
        while (t.clips.length > 1 && timelineDuration(t) - clipDuration(t.clips[t.clips.length - 1]) >= target * 0.9 && timelineDuration(t) > target * 1.05) {
          t.clips.pop();
        }
        // 2) Then shave tails proportionally, snapping to the end of a spoken word.
        let over = timelineDuration(t) - target;
        if (over > 0.2) {
          const total = timelineDuration(t);
          for (const c of t.clips) {
            const cut = (clipDuration(c) / total) * over;
            let nout = c.out - cut;
            const lastWord = [...(c.words ?? [])].reverse().find((w) => w.end <= nout && w.end > c.in);
            if (lastWord && nout - lastWord.end < 1.5) nout = lastWord.end + 0.1;
            if (nout - c.in >= MIN_CLIP) {
              c.out = Math.min(c.out, nout);
              c.words = wordsIn(c, c.in, c.out);
            }
          }
        }
        over = timelineDuration(t) - target;
        if (over > target * 0.1) notes.push(`target_duration: got to ${timelineDuration(t).toFixed(1)}s (asked for ${target}s).`);
        break;
      }
    }
    // Titles and cutaways keep to their moment. One whose moment is gone goes with it.
    settleTitles(t, anchors);
    if (t.cutaways) t.cutaways = t.cutaways.filter((c) => anchorTime(t, c) != null);
  }
  return { timeline: t, notes, needsReframe };
}

export const clock = (s: number) => `${Math.floor(s / 60)}:${(Math.floor(s) % 60).toString().padStart(2, "0")}`;

export function describeOp(op: RevisionOp): string {
  switch (op.op) {
    case "remove_clip":
      return `Removed clip #${op.index + 1}`;
    case "delete_clips":
      return op.ids.length > 1 ? `Removed ${op.ids.length} clips` : "Removed a clip";
    case "move_clip":
      return `Moved clip #${op.index + 1} to position ${op.to + 1}`;
    case "place_clip":
      return "Moved a clip";
    case "trim_clip":
      return `Trimmed clip #${op.index + 1} (${op.head}s head, ${op.tail}s tail)`;
    case "trim_to":
      return "Trimmed a clip";
    case "split_clip":
      return "Split a clip";
    case "cut_range":
      return `Cut ${(op.to - op.from).toFixed(1)} s`;
    case "insert_range":
      return `Added ${(op.to - op.from).toFixed(1)} s of footage`;
    case "set_clip":
      return op.zoom !== undefined ? `Punch-in ${op.zoom.toFixed(2)}×` : op.gain !== undefined ? `Clip volume ${Math.round(op.gain * 100)}%` : "Framed a clip";
    case "add_cutaway":
      return "Added a cutaway";
    case "update_cutaway":
      return "Changed a cutaway";
    case "remove_cutaway":
      return "Removed a cutaway";
    case "remove_phrase":
      return `Cut the moment where "${op.text}" is said`;
    case "set_aspect":
      return `Reformatted to ${op.aspect}`;
    case "replace_caption_text":
      return `Caption fix: "${op.find}" → "${op.replace}"`;
    case "remove_caption_fix":
      return `Removed the caption fix for "${op.find}"`;
    case "set_caption_style":
      return `Captions: ${op.style}`;
    case "set_title":
      return `Title: "${op.text}"`;
    case "add_title":
      return `Added title "${op.text}"`;
    case "update_title":
      return op.text !== undefined ? `Title: "${op.text}"` : "Moved a title";
    case "remove_title":
      return "Removed a title";
    case "remove_titles":
      return "Removed on-screen titles";
    case "set_music_volume":
      return `Music volume ${Math.round(op.volume * 100)}%`;
    case "remove_music":
      return "Removed music";
    case "set_loudness":
      return op.lufs == null ? "Loudness: as mixed" : `Loudness ${op.lufs} LUFS`;
    case "set_transition":
      return op.type === "cut" ? "Hard cuts" : `Crossfades of ${op.duration} s`;
    case "target_duration":
      return `Shortened to ~${op.seconds}s`;
  }
}
