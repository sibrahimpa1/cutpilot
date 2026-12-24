"use client";

import { Scissors, Trash2, Type, X } from "lucide-react";
import { useEffect, useState } from "react";
import { ASPECT_SIZE, clipDuration, frameCentre, placeCutaways, type CaptionStyle, type RevisionOp } from "@cutpilot/core/edit";
import { tc } from "@/lib/client";
import type { ProjectState } from "@/lib/types";
import type { DraftApi } from "@/lib/useDraft";
import type { Selection } from "./Timeline";

/** Text that is saved when you leave the field or press Enter. */
export function Commit({ value, onCommit, label, multiline, max = 200 }: { value: string; onCommit: (v: string) => void; label: string; multiline?: boolean; max?: number }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const done = () => (v.trim() && v !== value ? onCommit(v.trim()) : setV(value));
  const same = { className: "field", value: v, maxLength: max, "aria-label": label, onBlur: done };
  return multiline ? <textarea rows={3} {...same} onChange={(e) => setV(e.target.value)} /> : <input {...same} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />;
}

/** A slider that shows the value while it moves and saves once, on release. */
export function Slide(p: { label: string; value: number; min: number; max: number; step: number; show: (v: number) => string; onCommit: (v: number) => void }) {
  const [v, setV] = useState(p.value);
  useEffect(() => setV(p.value), [p.value]);
  const done = () => v !== p.value && p.onCommit(v);
  return (
    <label>
      <span className="row"><span style={{ flex: 1 }}>{p.label}</span><span className="num" style={{ color: "var(--ink)", fontWeight: 600 }}>{p.show(v)}</span></span>
      <input type="range" style={{ "--p": `${((v - p.min) / (p.max - p.min)) * 100}%` } as React.CSSProperties} min={p.min} max={p.max} step={p.step} value={v} onChange={(e) => setV(Number(e.target.value))} onPointerUp={done} onKeyUp={done} onBlur={done} />
    </label>
  );
}

const Pick = <T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) => (
  <label>
    {label}
    <select className="field" value={value} onChange={(e) => onChange(e.target.value as T)}>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
  </label>
);

export function Inspector({ state, d, selection, onSelect, onSplit, onRemove, onTitle }: { state: ProjectState; d: DraftApi; selection: Selection; onSelect: (s: Selection) => void; onSplit: () => void; onRemove: () => void; onTitle: () => void }) {
  const t = d.timeline;
  const edit = (op: RevisionOp, label?: string) => d.edit([op], label);
  const back = <button className="btn sm push" onClick={() => onSelect(null)}>Whole edit</button>;

  const i = selection?.kind === "clip" ? t.clips.findIndex((c) => c.id === selection.id) : -1;
  if (i >= 0) {
    const c = t.clips[i];
    const asset = state.assets.find((a) => a.id === c.assetId);
    const { width, height } = ASPECT_SIZE[t.aspect];
    const croppable = !!asset?.width && !!asset.height && asset.width / asset.height > (width / height) * 1.01;
    const sound = !!c.audioSrc || (c.kind === "video" && !c.muted);
    return (
      <div className="form">
        <div className="row"><h2>Clip {i + 1}</h2>{back}</div>
        <p className="meta num">{asset?.name ?? c.label}<br />{tc(c.in)} to {tc(c.out)}, {clipDuration(c).toFixed(1)} s</p>
        {sound && <Slide key={`g${c.id}`} label="Volume" value={c.gain ?? 1} min={0} max={2} step={0.05} show={(v) => `${Math.round(v * 100)}%`} onCommit={(gain) => edit({ op: "set_clip", id: c.id, gain }, `Clip ${i + 1} volume ${Math.round(gain * 100)}%`)} />}
        <Slide key={`z${c.id}`} label="Punch-in" value={c.zoom ?? 1} min={1} max={2} step={0.01} show={(v) => `${v.toFixed(2)}×`} onCommit={(zoom) => edit({ op: "set_clip", id: c.id, zoom }, `Clip ${i + 1} punch-in ${zoom.toFixed(2)}×`)} />
        {croppable && (
          <>
            <Slide key={`x${c.id}`} label={c.cx != null ? "Framing" : c.crop?.length ? "Framing, follows the subject" : "Framing"} value={Number((c.cx ?? frameCentre(c, 0)).toFixed(2))} min={0} max={1} step={0.01} show={(v) => `${Math.round(v * 100)}%`} onCommit={(cx) => edit({ op: "set_clip", id: c.id, cx }, `Framed clip ${i + 1}`)} />
            {c.cx != null && <button className="btn" onClick={() => edit({ op: "set_clip", id: c.id, cx: null }, `Clip ${i + 1} follows the subject`)}>Follow the subject</button>}
          </>
        )}
        <div className="row"><button className="btn grow" onClick={onSplit}><Scissors size={16} aria-hidden />Split</button><button className="btn grow" onClick={onRemove}><Trash2 size={16} aria-hidden />Remove</button></div>
        {c.reason && <p className="meta num">{c.reason}</p>}
      </div>
    );
  }

  const k = selection?.kind === "cutaway" ? placeCutaways(t).find((x) => x.id === selection.id) : null;
  if (k) {
    const asset = state.assets.find((a) => a.id === k.assetId);
    return (
      <div className="form">
        <div className="row"><h2>Cutaway</h2>{back}</div>
        <p className="meta num">{asset?.name}<br />At {tc(k.start)}, {(k.end - k.start).toFixed(1)} s</p>
        <Slide key={k.id} label="Length" value={Number((k.out - k.in).toFixed(1))} min={0.5} max={Math.min(20, asset?.duration ?? 20)} step={0.1} show={(v) => `${v.toFixed(1)} s`} onCommit={(v) => edit({ op: "update_cutaway", id: k.id, out: k.in + v })} />
        <button className="btn" onClick={onRemove}><Trash2 size={16} aria-hidden />Remove</button>
      </div>
    );
  }

  const x = selection?.kind === "title" ? t.titles.find((y) => y.id === selection.id) : null;
  if (x) {
    return (
      <div className="form">
        <div className="row"><h2>Title</h2>{back}</div>
        <div className="set">Text<Commit label="Title text" multiline value={x.text} onCommit={(text) => edit({ op: "update_title", id: x.id!, text })} /></div>
        <Pick label="Position" value={x.position} options={[["top", "Top"], ["center", "Centre"]]} onChange={(position) => edit({ op: "update_title", id: x.id!, position }, `Title at the ${position}`)} />
        <Slide key={x.id} label="On screen" value={Number((x.end - x.start).toFixed(1))} min={0.5} max={10} step={0.1} show={(v) => `${v.toFixed(1)} s`} onCommit={(v) => edit({ op: "update_title", id: x.id!, end: x.start + v })} />
        <button className="btn" onClick={onRemove}><Trash2 size={16} aria-hidden />Remove</button>
      </div>
    );
  }

  return (
    <div className="form">
      <h2>Whole edit</h2>
      <Pick<CaptionStyle> label="Captions" value={t.captions.style} options={[["karaoke", "Word by word"], ["block", "Subtitles"], ["off", "Off"]]} onChange={(style) => edit({ op: "set_caption_style", style })} />
      <Pick label="Between clips" value={t.transition?.type ?? "cut"} options={[["cut", "Cut"], ["crossfade", "Crossfade"]]} onChange={(type) => edit({ op: "set_transition", type, duration: t.transition?.duration ?? 0.5 })} />
      <Pick label="Loudness" value={String(t.loudness ?? "")} options={[["", "As mixed"], ["-14", "-14 LUFS, online video"], ["-16", "-16 LUFS, podcast"], ["-23", "-23 LUFS, broadcast"], ...(t.loudness != null && ![-14, -16, -23].includes(t.loudness) ? [[String(t.loudness), `${t.loudness} LUFS`] as [string, string]] : [])]} onChange={(v) => edit({ op: "set_loudness", lufs: v ? Number(v) : null })} />
      {t.music && (
        <>
          <Slide label="Music" value={t.music.volume} min={0} max={1} step={0.01} show={(v) => `${Math.round(v * 100)}%`} onCommit={(volume) => edit({ op: "set_music_volume", volume })} />
          <button className="btn" onClick={() => edit({ op: "remove_music" })}>Remove music</button>
        </>
      )}
      <button className="btn" onClick={onTitle}><Type size={16} aria-hidden />Add title</button>
      {t.captions.replacements.length > 0 && (
        <div className="set">Caption fixes
          <ul className="list" style={{ color: "var(--ink)" }}>{t.captions.replacements.map((r) => <li key={r.find} style={{ padding: "4px 0" }}><span className="cut grow">{r.find} → {r.replace || "(hidden)"}</span><button className="btn sm bare icon" aria-label={`Remove the caption fix for ${r.find}`} onClick={() => edit({ op: "remove_caption_fix", find: r.find })}><X size={16} aria-hidden /></button></li>)}</ul>
        </div>
      )}
    </div>
  );
}
