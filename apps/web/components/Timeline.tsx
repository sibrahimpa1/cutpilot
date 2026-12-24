"use client";

import { Film, Image as ImageIcon, Magnet, Minus, Music, Plus, Redo2, Scissors, Timer, Trash2, Type, Undo2 } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { anchorTime, applyOps, clipAt, clipDuration, clipStarts, placeCutaways, timelineDuration, type Clip, type EditContext, type Finding, type RevisionOp, type Timeline as Edit } from "@cutpilot/core/edit";
import { fileUrl, peaksUrl, tc, thumbUrl } from "@/lib/client";
import type { Playhead } from "@/lib/playhead";

export type Selection = { kind: "clip" | "cutaway" | "title" | "music"; id: string } | null;

const LANES = { title: 32, over: 32, clip: 108, music: 32 };
/** Width of one still in the film strip. */
const FRAME = 88;
const PEAKS_PER_SECOND = 20;
const peaks = new Map<string, Promise<Uint8Array>>();
const loadPeaks = (path: string) => {
  if (!peaks.has(path)) peaks.set(path, fetch(peaksUrl(path)).then(async (r) => (r.ok ? new Uint8Array(await r.arrayBuffer()) : new Uint8Array())).catch(() => new Uint8Array()));
  return peaks.get(path)!;
};

const Wave = memo(function Wave({ path, from, to, width }: { path: string; from: number; to: number; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const w = Math.min(4000, Math.max(1, Math.round(width)));
  useEffect(() => {
    let off = false;
    loadPeaks(path).then((p) => {
      const g = ref.current?.getContext("2d");
      if (off || !g) return;
      g.clearRect(0, 0, w, 22);
      g.fillStyle = "rgb(103 232 249 / 0.75)";
      for (let x = 0; x < w; x += 3) {
        const a = Math.floor((from + ((to - from) * x) / w) * PEAKS_PER_SECOND);
        const b = Math.max(a + 1, Math.floor((from + ((to - from) * (x + 3)) / w) * PEAKS_PER_SECOND));
        let v = 0;
        for (let i = a; i < b; i++) v = Math.max(v, p[i] ?? 0);
        const h = Math.max(1, (v / 255) * 21);
        g.fillRect(x, 11 - h / 2, 2, h);
      }
    });
    return () => void (off = true);
  }, [path, from, to, w]);
  return <canvas ref={ref} width={w} height={22} style={{ width }} aria-hidden />;
});

type Drag =
  | { type: "trim"; edge: "in" | "out"; clip: Clip; x: number }
  | { type: "move"; id: string; x: number; active: boolean; before: string | null }
  | { type: "slide" | "stretch"; kind: "cutaway" | "title"; id: string; x: number; start: number; end: number; active: boolean };

export function Timeline(props: {
  timeline: Edit;
  ctx: EditContext;
  playhead: Playhead;
  selection: Selection;
  onSelect: (s: Selection) => void;
  onEdit: (ops: RevisionOp[], label?: string) => void;
  /** The edit as it looks mid-drag, for the viewer. */
  onDraft: (t: Edit | null) => void;
  findings: Finding[];
  onUndo?: () => void;
  onRedo?: () => void;
  readOnly?: boolean;
  onSplit: () => void;
  onRemove: () => void;
  onFit: () => void;
  fitting: boolean;
}) {
  const { playhead, selection, ctx } = props;
  const [zoom, setZoom] = useState<number | null>(null);
  const [snapOn, setSnapOn] = useState(true);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "n" || e.repeat || e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest("input, textarea, select")) return;
      setSnapOn((on) => !on);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const [ops, setOps] = useState<RevisionOp[] | null>(null);
  const [mark, setMark] = useState<{ snap?: number; drop?: number } | null>(null);
  const [width, setWidth] = useState(900);
  const scroll = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const moved = useRef(false);

  const t = useMemo(() => (ops ? applyOps(props.timeline, ops, ctx).timeline : props.timeline), [ops, props.timeline, ctx]);
  const total = timelineDuration(t);
  const starts = clipStarts(t);
  const cutaways = placeCutaways(t);
  const fit = Math.max(4, (width - 24) / Math.max(1, timelineDuration(props.timeline)));
  const px = Math.max(fit, zoom ?? fit);

  useEffect(() => {
    const el = scroll.current!;
    const o = new ResizeObserver(() => setWidth(el.clientWidth));
    o.observe(el);
    return () => o.disconnect();
  }, []);

  useEffect(() => {
    const move = () => {
      const x = playhead.time * px;
      if (head.current) head.current.style.transform = `translateX(${x}px)`;
      const el = scroll.current;
      if (el && playhead.playing && (x > el.scrollLeft + el.clientWidth - 40 || x < el.scrollLeft)) el.scrollLeft = x - 40;
    };
    move();
    return playhead.subscribe(move);
  }, [playhead, px]);

  const timeAt = (clientX: number) => {
    const el = scroll.current!;
    return Math.max(0, Math.min(total, (clientX - el.getBoundingClientRect().left + el.scrollLeft) / px));
  };
  /** Pull a time onto the nearest edge within reach. */
  const snapTo = (x: number, targets: number[]) => {
    if (!snapOn) return x;
    let best = x;
    for (const p of targets) if (Math.abs(p - x) * px < 8 && (best === x || Math.abs(p - x) < Math.abs(best - x))) best = p;
    return best;
  };

  const begin = (e: React.PointerEvent, d: Drag) => {
    if (e.button !== 0 || props.readOnly) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = d;
    moved.current = false;
    if (d.type === "trim") playhead.play(false);
  };
  const preview = (next: RevisionOp[] | null, at?: number) => {
    setOps(next);
    props.onDraft(next ? applyOps(props.timeline, next, ctx).timeline : null);
    if (at != null) playhead.seek(at);
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = (e.clientX - d.x) / px;
    if (Math.abs(e.clientX - d.x) > 3) moved.current = true;
    if (!moved.current) return;
    const base = props.timeline;
    const baseStarts = clipStarts(base);
    if (d.type === "trim") {
      const c = d.clip;
      const i = base.clips.findIndex((x) => x.id === c.id);
      const words = c.words.flatMap((w) => [w.start, w.end]);
      const raw = (d.edge === "in" ? c.in : c.out) + dx;
      // Trims snap to word edges and to the playhead, both in the footage's own time.
      const v = snapTo(raw, [...words, c.in + playhead.time - baseStarts[i]]);
      setMark(v !== raw ? { snap: baseStarts[i] + v - c.in } : null);
      const next: RevisionOp = { op: "trim_to", id: c.id, in: Math.max(0, d.edge === "in" ? Math.min(v, c.out - 0.3) : c.in), out: d.edge === "out" ? Math.max(v, c.in + 0.3) : c.out };
      const after = applyOps(base, [next], ctx).timeline;
      preview([next], d.edge === "in" ? baseStarts[i] : clipStarts(after)[i] + clipDuration(after.clips[i]) - 0.04);
    } else if (d.type === "move") {
      const at = timeAt(e.clientX);
      let k = base.clips.findIndex((c, i) => at < baseStarts[i] + clipDuration(c) / 2);
      if (k < 0) k = base.clips.length;
      d.active = true;
      d.before = base.clips[k]?.id ?? null;
      setMark({ drop: k < base.clips.length ? baseStarts[k] : timelineDuration(base) });
    } else {
      d.active = true;
      const targets = [playhead.time, 0, ...baseStarts, timelineDuration(base)];
      const len = d.end - d.start;
      if (d.type === "slide") {
        const s = snapTo(Math.max(0, d.start + dx), targets);
        setMark(s !== Math.max(0, d.start + dx) ? { snap: s } : null);
        preview(slide(d, s, s + len));
      } else {
        const x = snapTo(d.end + dx, targets);
        setMark(x !== d.end + dx ? { snap: x } : null);
        preview(slide(d, d.start, Math.max(d.start + 0.5, x)));
      }
    }
  };
  const slide = (d: { kind: "cutaway" | "title"; id: string; type: string }, start: number, end: number): RevisionOp[] => {
    if (d.kind === "title") return [{ op: "update_title", id: d.id, start, end }];
    const k = props.timeline.cutaways!.find((x) => x.id === d.id)!;
    const on = clipAt(props.timeline, start)!;
    return [{ op: "update_cutaway", id: d.id, ...(d.type === "slide" ? { clip: on.clip.id, at: on.at } : { out: k.in + end - start }) }];
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    setMark(null);
    if (!d) return;
    if (d.type === "move" && d.active && d.before !== d.id) {
      const i = props.timeline.clips.findIndex((c) => c.id === d.id);
      if (props.timeline.clips[i + 1]?.id !== d.before || d.before == null) if (!(d.before == null && i === props.timeline.clips.length - 1)) props.onEdit([{ op: "place_clip", id: d.id, before: d.before }], `Moved clip ${i + 1}`);
    }
    if (ops) {
      const label = d.type === "trim" ? `Trimmed clip ${props.timeline.clips.findIndex((c) => c.id === d.clip.id) + 1}` : undefined;
      props.onEdit(ops, label);
    }
    preview(null);
  };
  const cancel = () => {
    drag.current = null;
    setMark(null);
    preview(null);
  };

  const handlers = { onPointerMove: onMove, onPointerUp: onUp, onPointerCancel: cancel };
  const pick = (s: Selection, at: number) => () => {
    if (moved.current) return void (moved.current = false);
    props.onSelect(s);
    if (playhead.time < at || s?.kind !== "clip") playhead.seek(at + 0.01);
  };
  const on = (kind: string, id: string) => (selection?.kind === kind && selection.id === id ? " on" : "");
  const step = [0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600].find((s) => s * px >= 64) ?? 1200;
  const picked = selection?.kind === "clip" || selection?.kind === "cutaway" || selection?.kind === "title";

  return (
    <section className="card time" aria-label="Timeline" onKeyDown={(e) => e.key === "Escape" && drag.current && cancel()}>
      <div className="tools">
        <button className="btn sm bare icon" aria-label="Undo" title="Undo (Cmd or Ctrl Z)" disabled={!props.onUndo} onClick={props.onUndo}><Undo2 size={17} /></button>
        <button className="btn sm bare icon" aria-label="Redo" title="Redo (Shift Cmd or Ctrl Z)" disabled={!props.onRedo} onClick={props.onRedo}><Redo2 size={17} /></button>
        <button className="btn sm bare" aria-label="Split" title="Split at the playhead (S)" disabled={props.readOnly} onClick={props.onSplit}><Scissors size={17} /><span className="word">Split</span></button>
        <button className="btn sm bare" aria-label="Remove" title="Remove and close the gap (Delete)" disabled={props.readOnly || !picked} onClick={props.onRemove}><Trash2 size={17} /><span className="word">Remove</span></button>
        <button className="btn sm bare" aria-label="Length" title="Fit to a length" aria-pressed={props.fitting} onClick={props.onFit}><Timer size={17} /><span className="word">Length</span></button>
        <span style={{ flex: 1 }} />
        <button className="btn sm bare" aria-label="Snap" aria-pressed={snapOn} title="Snap to words, cuts and the playhead (N)" onClick={() => setSnapOn(!snapOn)}><Magnet size={17} /><span className="word">Snap</span></button>
        <button className="btn sm bare icon" aria-label="Zoom out" disabled={px <= fit} onClick={() => setZoom(px / 1.6)}><Minus size={17} /></button>
        <button className="btn sm bare icon" aria-label="Zoom in" disabled={px >= 400} onClick={() => setZoom(Math.min(400, px * 1.6))}><Plus size={17} /></button>
      </div>
      <div className="lanes">
        <div className="heads" aria-hidden>
          <div style={{ height: LANES.title }}><Type size={15} style={{ color: "var(--t-title-edge)" }} /><span>Titles</span></div>
          <div style={{ height: LANES.over }}><ImageIcon size={15} style={{ color: "var(--t-over-edge)" }} /><span>Cutaways</span></div>
          <div style={{ height: LANES.clip }}><Film size={15} style={{ color: "var(--t-clip-edge)" }} /><span>Clips</span></div>
          <div style={{ height: LANES.music }}><Music size={15} style={{ color: "var(--t-music-edge)" }} /><span>Music</span></div>
        </div>
        <div className="scroll" ref={scroll}>
          <div className="strip" style={{ width: total * px + 24 }} {...handlers}>
            <div
              className="ruler"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                playhead.play(false);
                playhead.seek(timeAt(e.clientX));
              }}
              onPointerMove={(e) => e.buttons === 1 && playhead.seek(timeAt(e.clientX))}
            >
              {Array.from({ length: Math.floor(total / step) + 1 }, (_, i) => (
                <span key={i} style={{ left: i * step * px }}>{step < 1 ? tc(i * step) : tc(i * step).slice(0, -3)}</span>
              ))}
              {props.findings.filter((f) => f.at != null && f.level !== "note").map((f) => (
                <svg key={f.id} className="flag" viewBox="0 0 8 8" style={{ left: f.at! * px }} role="img" aria-label={f.message}><title>{f.message}</title><path d="M4 0 8 8H0Z" fill={f.level === "problem" ? "var(--bad)" : "var(--warn)"} /></svg>
              ))}
            </div>
            <div className="lane" style={{ height: LANES.title }}>
              {t.titles.map((x) => (
                <button key={x.id} className={`item title${on("title", x.id!)}`} style={{ left: x.start * px, width: Math.max(12, (x.end - x.start) * px) }} aria-label={`Title ${x.text}`} aria-pressed={!!on("title", x.id!)}
                  onPointerDown={(e) => begin(e, { type: "slide", kind: "title", id: x.id!, x: e.clientX, start: x.start, end: x.end, active: false })} onClick={pick({ kind: "title", id: x.id! }, x.start)}>
                  <span className="cap cut">{x.text}</span>
                  {!props.readOnly && <span className="grip r" onPointerDown={(e) => begin(e, { type: "stretch", kind: "title", id: x.id!, x: e.clientX, start: x.start, end: x.end, active: false })} />}
                </button>
              ))}
            </div>
            <div className="lane" style={{ height: LANES.over }}>
              {cutaways.map((k) => (
                <button key={k.id} className={`item over${on("cutaway", k.id)}`} style={{ left: k.start * px, width: Math.max(12, (k.end - k.start) * px) }} aria-label={`Cutaway at ${tc(k.start)}`} aria-pressed={!!on("cutaway", k.id)}
                  onPointerDown={(e) => begin(e, { type: "slide", kind: "cutaway", id: k.id, x: e.clientX, start: k.start, end: k.end, active: false })} onClick={pick({ kind: "cutaway", id: k.id }, k.start)}>
                  <span className="cap cut">{k.src.split("/").pop()!.replace(/^[0-9a-f]{8}_/, "")}</span>
                  {!props.readOnly && <span className="grip r" onPointerDown={(e) => begin(e, { type: "stretch", kind: "cutaway", id: k.id, x: e.clientX, start: k.start, end: k.end, active: false })} />}
                </button>
              ))}
            </div>
            <div className="lane" style={{ height: LANES.clip }}>
              {t.clips.map((c, i) => {
                const w = clipDuration(c) * px;
                const says = c.words.map((x) => x.text).join(" ");
                const frames = Math.min(24, Math.max(1, Math.ceil(w / FRAME)));
                return (
                  <button key={c.id} className={`item clip${on("clip", c.id)}`} style={{ left: starts[i] * px, width: Math.max(6, w - 2) }} aria-label={`Clip ${i + 1}, ${clipDuration(c).toFixed(1)} seconds. ${says}`} aria-pressed={!!on("clip", c.id)}
                    onPointerDown={(e) => begin(e, { type: "move", id: c.id, x: e.clientX, active: false, before: null })} onClick={pick({ kind: "clip", id: c.id }, starts[i])}>
                    <span className="cap cut"><b>{i + 1}</b> <span className="says-it">{says || c.label}</span></span>
                    <span className="film" aria-hidden>
                      {Array.from({ length: frames }, (_, k) => (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img key={k} loading="lazy" draggable={false} alt="" src={c.kind === "video" ? thumbUrl(c.src, c.in + ((k + 0.3) * FRAME) / px) : fileUrl(c.src)} />
                      ))}
                    </span>
                    {(c.audioSrc || (c.kind === "video" && !c.muted)) && <Wave path={c.audioSrc ?? c.src} from={c.in} to={c.out} width={w - 1} />}
                    {!props.readOnly && (
                      <>
                        <span className="grip l" onPointerDown={(e) => begin(e, { type: "trim", edge: "in", clip: c, x: e.clientX })} />
                        <span className="grip r" onPointerDown={(e) => begin(e, { type: "trim", edge: "out", clip: c, x: e.clientX })} />
                      </>
                    )}
                  </button>
                );
              })}
            </div>
            <div className="lane" style={{ height: LANES.music }}>
              {t.music && (
                <button className={`item music${on("music", "music")}`} style={{ left: 0, width: total * px }} aria-pressed={!!on("music", "music")} onClick={() => props.onSelect({ kind: "music", id: "music" })}>
                  <span className="cap cut">Music, {Math.round(t.music.volume * 100)}%{t.music.duck !== false ? ", lower under speech" : ""}</span>
                </button>
              )}
            </div>
            {mark?.snap != null && <div className="snap" style={{ left: mark.snap * px }} />}
            {mark?.drop != null && <div className="drop" style={{ left: mark.drop * px - 1 }} />}
            <div className="head-line" ref={head} />
          </div>
        </div>
      </div>
    </section>
  );
}

/** Where a new cutaway goes: over whatever plays at `time`. */
export const cutawayAt = (t: Edit, time: number) => {
  const on = clipAt(t, time);
  return on && anchorTime(t, { clip: on.clip.id, at: on.at }) != null ? { clip: on.clip.id, at: Math.min(on.at, on.clip.out - 0.05) } : null;
};
