"use client";

import { Check, Minus, Pin, Plus, X } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { applyOps, fitToLength, timelineDuration, type FitChoice, type Timeline } from "@cutpilot/core/edit";
import { fmtDur } from "@/lib/client";
import type { DraftApi } from "@/lib/useDraft";

const PRESETS = [15, 30, 45, 60, 90, 120, 180, 300, 600];
const NONE: FitChoice = {};

/** Any length, a whole sentence at a time. The viewer and the timeline follow while the slider moves. */
export function FitPane({ d, onPreview, onClose }: { d: DraftApi; onPreview: (t: Timeline | null) => void; onClose: () => void }) {
  const t = d.timeline;
  const now = timelineDuration(t);
  const [target, setTarget] = useState(now);
  const [choice, setChoice] = useState<FitChoice>(NONE);
  const wanted = useDeferredValue(target);
  // An edit made elsewhere starts this over.
  useEffect(() => (setTarget(timelineDuration(t)), setChoice(NONE)), [d.draft.rev]); // eslint-disable-line react-hooks/exhaustive-deps
  const fit = useMemo(() => fitToLength(t, wanted, d.ctx, choice), [t, wanted, d.ctx, choice]);
  const show = useRef(onPreview);
  show.current = onPreview;
  useEffect(() => show.current(fit.ops.length ? applyOps(t, fit.ops, d.ctx).timeline : null), [fit, t, d.ctx]);
  useEffect(() => () => show.current(null), []);

  const min = Math.floor(fit.shortest);
  const max = Math.max(min + 1, Math.ceil(Math.max(fit.longest, now)));
  const at = (x: number) => Math.min(100, Math.max(0, ((x - min) / (max - min)) * 100));
  const presets = PRESETS.filter((s) => s > fit.shortest && s < fit.longest).slice(0, 4);
  const out = fit.parts.filter((p) => p.used && !p.kept).length;
  const back = fit.parts.filter((p) => !p.used && p.kept).length;
  const flip = (id: string, kept: boolean) => {
    const rest = (all: string[] = []) => all.filter((x) => x !== id);
    setChoice((c) => (kept ? { keep: rest(c.keep), drop: [...rest(c.drop), id] } : { keep: [...rest(c.keep), id], drop: rest(c.drop) }));
  };
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus({ preventScroll: true }), []);

  return (
    <div className="pane fit" role="group" aria-label="Length">
      <div className="dial">
        <div className="row">
          <h2 className="sr">Length</h2>
          <p className="num grow" aria-live="polite"><b>{fmtDur(fit.seconds)}</b>{Math.abs(fit.seconds - now) > 0.05 && <span className="small dim">from {fmtDur(now)}</span>}</p>
          <button className="btn sm bare icon" aria-label="Close" onClick={onClose}><X size={17} aria-hidden /></button>
        </div>
        <div className="reach">
          <input ref={first} type="range" aria-label="Length" aria-valuetext={`${Math.round(target)} seconds`} min={min} max={max} step={0.5} value={target} style={{ "--p": `${at(target)}%` } as React.CSSProperties}
            onChange={(e) => { const v = Number(e.target.value); setTarget(Math.abs(v - now) < Math.min(0.3, (max - min) / 100) ? now : v); }} />
          <i style={{ left: `calc(9px + (100% - 18px) * ${at(now) / 100})` }} aria-hidden />
        </div>
        {presets.length > 1 && (
          <div className="seg" role="group" aria-label="Common lengths">
            {presets.map((s) => <button key={s} aria-pressed={target === s} onClick={() => setTarget(s)}>{s < 120 ? `${s} s` : `${s / 60} min`}</button>)}
          </div>
        )}
      </div>
      <ul className="body lines" aria-label="Sentences">
        {fit.parts.map((p) => {
          const Icon = p.kept ? (p.fixed ? Pin : p.used ? Check : Plus) : p.used ? Minus : Plus;
          return (
            <li key={p.id}>
              <button aria-pressed={p.kept} className={p.kept ? (p.used ? "" : "back") : p.used ? "out" : "spare"} title={p.fixed && p.kept ? (p === fit.parts.find((x) => x.used) ? "Opening" : "Ending") : undefined} onClick={() => flip(p.id, p.kept)}>
                <span className="sign" aria-hidden><Icon size={14} /></span>
                <span className="grow">{p.text || "Silent shot"}</span>
                <span className="meta num">{fmtDur(p.seconds)}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="foot row">
        <span className="grow small dim num" role="status">{[out && `${out} out`, back && `${back} back in`].filter(Boolean).join(", ")}</span>
        <button className="btn sm" onClick={onClose}>Cancel</button>
        <button className="btn sm go" disabled={!fit.ops.length} onClick={() => (d.edit(fit.ops, `Fitted to ${fmtDur(fit.seconds)}`), onClose())}>Apply</button>
      </div>
    </div>
  );
}
