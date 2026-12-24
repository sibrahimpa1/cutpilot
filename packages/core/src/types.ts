import { z } from "zod";

/* ------------------------------------------------------------------ */
/* Timeline (Edit Decision List) — the single source of truth for a   */
/* video. Both modes produce one; revisions edit it; FFmpeg renders it */
/* ------------------------------------------------------------------ */

export const Aspect = z.enum(["16:9", "9:16", "1:1"]);
export type Aspect = z.infer<typeof Aspect>;

export const ASPECT_SIZE: Record<Aspect, { width: number; height: number }> = {
  "16:9": { width: 1920, height: 1080 },
  "9:16": { width: 1080, height: 1920 },
  "1:1": { width: 1080, height: 1080 },
};

export const Word = z.object({
  text: z.string(),
  start: z.number(),
  end: z.number(),
});
export type Word = z.infer<typeof Word>;

/** Horizontal subject position over time (clip-local seconds, cx normalised 0..1). */
export const CropKeyframe = z.object({ t: z.number(), cx: z.number().min(0).max(1) });
export type CropKeyframe = z.infer<typeof CropKeyframe>;

export const Clip = z.object({
  id: z.string(),
  kind: z.enum(["video", "image"]),
  /** Absolute path to the media file. */
  src: z.string(),
  assetId: z.string().optional(),
  /** Source in/out in seconds. For images `in` is 0 and `out` is the display duration. */
  in: z.number().min(0),
  out: z.number().positive(),
  /** Optional voice/audio file played under this clip (generate mode voiceover). */
  audioSrc: z.string().optional(),
  /** Mute the clip's own audio. */
  muted: z.boolean().optional(),
  /** Volume of the clip's own sound when an audioSrc (voice) plays over it, e.g. engine and waves under narration. */
  ambience: z.number().min(0).max(1).optional(),
  /** Slow zoom on stills. */
  kenBurns: z.boolean().optional(),
  /** Loop a video source that is shorter than the clip (stock footage under a long voiceover). */
  loop: z.boolean().optional(),
  /** Gain on the clip's sound, 1 = as recorded. */
  gain: z.number().min(0).max(2).optional(),
  /** Punch-in: 1 = full frame. A small change of size hides a jump cut. */
  zoom: z.number().min(1).max(2).optional(),
  /** Hand-set horizontal framing (0..1). Wins over the tracked crop. */
  cx: z.number().min(0).max(1).optional(),
  /** Subject-tracking crop path; omitted = centre crop. */
  crop: z.array(CropKeyframe).optional(),
  /** Words spoken in this clip, in *source* time (same clock as in/out). */
  words: z.array(Word).default([]),
  label: z.string().optional(),
  /** Why the AI chose this clip (shown in the editor and the production log). */
  reason: z.string().optional(),
});
export type Clip = z.infer<typeof Clip>;

export const Title = z.object({
  id: z.string().optional(),
  text: z.string(),
  start: z.number().min(0),
  end: z.number().positive(),
  position: z.enum(["top", "center"]).default("top"),
});
export type Title = z.infer<typeof Title>;

/**
 * Picture laid over the main track while its sound carries on. It is tied to a moment in a clip's
 * source, not to a time in the edit, so it stays over the same words when anything before it changes.
 */
export const Cutaway = z.object({
  id: z.string(),
  assetId: z.string(),
  kind: z.enum(["video", "image"]),
  src: z.string(),
  in: z.number().min(0),
  out: z.number().positive(),
  clip: z.string(),
  at: z.number().min(0),
});
export type Cutaway = z.infer<typeof Cutaway>;

export const CaptionStyle = z.enum(["karaoke", "block", "off"]);
export type CaptionStyle = z.infer<typeof CaptionStyle>;

export const Timeline = z.object({
  version: z.literal(1).default(1),
  title: z.string().default("Untitled"),
  aspect: Aspect,
  fps: z.number().int().default(30),
  clips: z.array(Clip),
  cutaways: z.array(Cutaway).optional(),
  titles: z.array(Title).default([]),
  captions: z
    .object({
      style: CaptionStyle.default("karaoke"),
      /** Case-insensitive whole-word replacements applied when captions are drawn. */
      replacements: z.array(z.object({ find: z.string(), replace: z.string() })).default([]),
    })
    .default({ style: "karaoke", replacements: [] }),
  music: z
    .object({
      src: z.string(),
      volume: z.number().min(0).max(1),
      /** Lower the music while someone speaks (off for music-led pieces). */
      duck: z.boolean().optional(),
    })
    .nullable()
    .default(null),
  /** Integrated loudness the finished file is set to, in LUFS. */
  loudness: z.number().min(-31).max(-9).nullable().optional(),
  /** How clips join: hard cuts, or crossfades of `duration` seconds. */
  transition: z.object({ type: z.enum(["cut", "crossfade"]), duration: z.number().min(0.1).max(2) }).optional(),
});
export type Timeline = z.infer<typeof Timeline>;

export function clipDuration(c: Pick<Clip, "in" | "out">): number {
  return Math.max(0, c.out - c.in);
}

type Joined = Pick<Timeline, "clips"> & { transition?: Timeline["transition"] };

/**
 * Overlap at each join: entry i is between clip i-1 and clip i. Never more than half of either
 * neighbour, and none where one take simply continues (a split clip must not dissolve into itself).
 */
export function joinOverlaps(t: Joined): number[] {
  return t.clips.map((c, i) => {
    const p = t.clips[i - 1];
    if (!p || t.transition?.type !== "crossfade") return 0;
    if (p.src === c.src && p.audioSrc === c.audioSrc && Math.abs(p.out - c.in) < 0.02) return 0;
    return Math.min(t.transition.duration, clipDuration(p) / 2, clipDuration(c) / 2);
  });
}

/** Where each clip starts on the output clock (crossfades overlap neighbouring clips). */
export function clipStarts(t: Joined): number[] {
  const overlaps = joinOverlaps(t);
  const starts: number[] = [];
  let end = 0;
  t.clips.forEach((c, i) => {
    starts.push(Math.max(0, end - overlaps[i]));
    end = starts[i] + clipDuration(c);
  });
  return starts;
}

export function timelineDuration(t: Joined): number {
  return t.clips.reduce((s, c) => s + clipDuration(c), 0) - joinOverlaps(t).reduce((s, o) => s + o, 0);
}

/* ------------------------------------------------------------------ */
/* Workflow graph                                                      */
/* ------------------------------------------------------------------ */

export const Mode = z.enum(["edit", "generate"]);
export type Mode = z.infer<typeof Mode>;

export const NodeType = z.enum([
  // edit footage
  "source",
  "transcribe",
  "select_moments",
  "assemble_edit",
  "reframe",
  // generate from idea
  "idea",
  "script",
  "voiceover",
  "visuals",
  "align_captions",
  "assemble_generated",
  // shared
  "music",
  "render",
]);
export type NodeType = z.infer<typeof NodeType>;

export const GraphNode = z.object({
  id: z.string(),
  type: NodeType,
  label: z.string(),
  params: z.record(z.string(), z.unknown()).default({}),
  position: z.object({ x: z.number(), y: z.number() }),
});
export type GraphNode = z.infer<typeof GraphNode>;

export const GraphEdge = z.object({ source: z.string(), target: z.string() });
export type GraphEdge = z.infer<typeof GraphEdge>;

export const Graph = z.object({ nodes: z.array(GraphNode), edges: z.array(GraphEdge) });
export type Graph = z.infer<typeof Graph>;

/* ------------------------------------------------------------------ */
/* Revisions — what the AI (or the user) wants changed                */
/* ------------------------------------------------------------------ */

const Id = z.string().min(1).max(120);
const Seconds = z.number().finite().min(0).max(86400);
const TitleText = z.string().trim().min(1).max(200);

export const RevisionOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("remove_clip"), index: z.number().int().min(0) }),
  z.object({ op: z.literal("move_clip"), index: z.number().int().min(0), to: z.number().int().min(0) }),
  z.object({
    op: z.literal("trim_clip"),
    index: z.number().int().min(0),
    /** Seconds to cut from the head / tail of the clip. */
    head: z.number().min(0).default(0),
    tail: z.number().min(0).default(0),
  }),
  /** Remove the moment where this exact phrase is spoken (splits clips if needed). */
  z.object({ op: z.literal("remove_phrase"), text: z.string().min(1) }),
  z.object({ op: z.literal("set_aspect"), aspect: Aspect }),
  z.object({ op: z.literal("replace_caption_text"), find: z.string().min(1), replace: z.string() }),
  z.object({ op: z.literal("remove_caption_fix"), find: z.string().min(1) }),
  z.object({ op: z.literal("set_caption_style"), style: CaptionStyle }),
  z.object({ op: z.literal("set_title"), text: TitleText }),
  z.object({ op: z.literal("remove_titles") }),
  z.object({ op: z.literal("set_music_volume"), volume: z.number().min(0).max(1) }),
  z.object({ op: z.literal("remove_music") }),
  z.object({ op: z.literal("target_duration"), seconds: z.number().positive() }),

  /* Operations below name clips by id and source time, so they still mean the same thing after other edits. */
  z.object({ op: z.literal("delete_clips"), ids: z.array(Id).min(1).max(200) }),
  z.object({ op: z.literal("split_clip"), id: Id, at: Seconds }),
  z.object({ op: z.literal("trim_to"), id: Id, in: Seconds, out: Seconds }),
  /** Put a clip in front of another one, or at the end. */
  z.object({ op: z.literal("place_clip"), id: Id, before: Id.nullable() }),
  /** Take a stretch of source time out of a clip, or out of the pieces it has been split into. */
  z.object({ op: z.literal("cut_range"), clip: Id, from: Seconds, to: Seconds }),
  /** Bring in a stretch of uploaded footage. Joins up with its neighbour when they touch. */
  z.object({ op: z.literal("insert_range"), assetId: Id, from: Seconds, to: Seconds, before: Id.nullable() }),
  z.object({
    op: z.literal("set_clip"),
    id: Id,
    gain: z.number().min(0).max(2).optional(),
    zoom: z.number().min(1).max(2).optional(),
    /** null goes back to subject tracking. */
    cx: z.number().min(0).max(1).nullable().optional(),
  }),
  z.object({ op: z.literal("add_cutaway"), assetId: Id, in: Seconds, out: Seconds, clip: Id, at: Seconds }),
  z.object({ op: z.literal("update_cutaway"), id: Id, in: Seconds.optional(), out: Seconds.optional(), clip: Id.optional(), at: Seconds.optional() }),
  z.object({ op: z.literal("remove_cutaway"), id: Id }),
  z.object({ op: z.literal("add_title"), text: TitleText, start: Seconds, end: Seconds, position: z.enum(["top", "center"]).default("top") }),
  z.object({
    op: z.literal("update_title"),
    id: Id,
    text: TitleText.optional(),
    start: Seconds.optional(),
    end: Seconds.optional(),
    position: z.enum(["top", "center"]).optional(),
  }),
  z.object({ op: z.literal("remove_title"), id: Id }),
  z.object({ op: z.literal("set_loudness"), lufs: z.number().min(-31).max(-9).nullable() }),
  z.object({ op: z.literal("set_transition"), type: z.enum(["cut", "crossfade"]), duration: z.number().min(0.1).max(2).default(0.5) }),
]);
export type RevisionOp = z.infer<typeof RevisionOp>;

export const RevisionPlan = z.object({
  ops: z.array(RevisionOp),
  explanation: z.string(),
  /** Parts of the request that were not planned, one sentence each. */
  missed: z.array(z.string()).optional(),
});
export type RevisionPlan = z.infer<typeof RevisionPlan>;

/* ------------------------------------------------------------------ */
/* AI outputs                                                          */
/* ------------------------------------------------------------------ */

export const Moment = z.object({
  assetId: z.string(),
  start: z.number(),
  end: z.number(),
  reason: z.string(),
});
export type Moment = z.infer<typeof Moment>;

export const MomentSelection = z.object({
  title: z.string(),
  hook: z.string(),
  moments: z.array(Moment),
});
export type MomentSelection = z.infer<typeof MomentSelection>;

export const Scene = z.object({
  /** Spoken words for this scene; empty for a music-and-picture shot. */
  narration: z.string().default(""),
  /** Literal shot description for an image/video model: subject, action, camera, light. */
  visual: z.string(),
  onScreen: z.string().default(""),
  /** Shot length when there is no narration to time it (seconds). */
  duration: z.number().min(1).max(30).default(5),
});
export type Scene = z.infer<typeof Scene>;

export const Script = z.object({
  title: z.string(),
  /** The recurring subject, described identically for every shot (keeps it consistent). */
  subject: z.string().default(""),
  /** Shared visual style: lens, light, grade. */
  look: z.string().default(""),
  /** Prompt for the music model. */
  musicPrompt: z.string().default(""),
  scenes: z.array(Scene).min(1),
});
export type Script = z.infer<typeof Script>;

/** A transcript for one asset. */
export type Transcript = { words: Word[]; provider: string; language?: string };
