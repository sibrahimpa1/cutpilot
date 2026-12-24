"use client";

import { GitCompareArrows, Pause, Play, Volume2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ASPECT_SIZE, describeChanges, matchSegments, matchTime, timelineDuration } from "@cutpilot/core/edit";
import { fmtDur, tc } from "@/lib/client";
import type { ProjectState, RenderView } from "@/lib/types";
import type { DraftApi } from "@/lib/useDraft";
import { Pace } from "./Pace";
import { Chip, Seg } from "./Shell";

/** Two versions on the same moment of the story, not on the same second of the file. */
export function CompareView({ state, d, onOpen }: { state: ProjectState; d: DraftApi | null; onOpen: (id: string) => void }) {
  const list = state.renders;
  // Start on the newest two versions of one format, if there are any.
  const [bId, setB] = useState((list.find((r, i) => list.some((x, k) => k > i && x.timeline.aspect === r.timeline.aspect)) ?? list[0]).id);
  const [aId, setA] = useState((list.find((r, i) => i > list.findIndex((x) => x.id === bId) && r.timeline.aspect === list.find((x) => x.id === bId)!.timeline.aspect) ?? list[1] ?? list[0]).id);
  const a = list.find((r) => r.id === aId)!;
  const b = list.find((r) => r.id === bId)!;
  const same = a.timeline.aspect === b.timeline.aspect;
  const [split, setSplit] = useState(50);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0); // on b's clock
  const [sound, setSound] = useState<"a" | "b">("b");
  const [exact, setExact] = useState(true);
  const va = useRef<HTMLVideoElement>(null);
  const vb = useRef<HTMLVideoElement>(null);
  const toA = useMemo(() => matchSegments(b.timeline, a.timeline), [a, b]);
  const toB = useMemo(() => matchSegments(a.timeline, b.timeline), [a, b]);
  const changes = useMemo(() => describeChanges(a.timeline, b.timeline), [a, b]);
  const [da, db] = [timelineDuration(a.timeline), timelineDuration(b.timeline)];

  const seek = (t: number) => {
    const x = Math.max(0, Math.min(db - 0.05, t));
    setTime(x);
    const m = matchTime(toA, x);
    setExact(m.exact);
    if (vb.current) vb.current.currentTime = x;
    if (va.current) va.current.currentTime = m.time;
  };
  useEffect(() => seek(0.5), [aId, bId]); // past the fade from black

  useEffect(() => {
    const [x, y] = [va.current!, vb.current!];
    if (!playing) return void (x.pause(), y.pause());
    y.play().catch(() => setPlaying(false));
    let f = 0;
    const loop = () => {
      f = requestAnimationFrame(loop);
      setTime(y.currentTime);
      if (y.ended) return setPlaying(false);
      const m = matchTime(toA, y.currentTime);
      setExact(m.exact);
      if (m.exact) {
        if (Math.abs(x.currentTime - m.time) > 0.12) x.currentTime = m.time;
        if (x.paused) x.play().catch(() => {});
      } else if (!x.paused) x.pause();
    };
    f = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(f);
  }, [playing, toA]);

  const pick = (label: string, v: string, set: (v: string) => void) => (
    <select className="field" style={{ flex: "1 1 140px", width: "auto", maxWidth: 260 }} aria-label={label} value={v} onChange={(e) => (setPlaying(false), set(e.target.value))}>{list.map((r) => <option key={r.id} value={r.id}>v{r.version}, {r.timeline.aspect}, {r.label}</option>)}</select>
  );
  const picture = (r: RenderView, ref: React.RefObject<HTMLVideoElement | null>, side: "a" | "b") => <video ref={ref} className="full" src={r.url} muted={sound !== side} playsInline preload="auto" />;
  const ar = (r: RenderView) => ({ "--ar": ASPECT_SIZE[r.timeline.aspect].width / ASPECT_SIZE[r.timeline.aspect].height }) as React.CSSProperties;
  const strip = (segs: typeof toA, total: number, at: number, go: (t: number) => void, name: string) => (
    <div className="row">
      <span className="badge accent" style={{ width: 44, justifyContent: "center" }}>{name}</span>
      <div className="lineup grow" onPointerDown={(e) => { const r = e.currentTarget.getBoundingClientRect(); go(((e.clientX - r.left) / r.width) * total); }}>
        {segs.map((s, i) => <i key={i} className={s.other == null ? "only" : ""} title={s.other == null ? `Only in ${name}` : undefined} style={{ left: `${(s.start / total) * 100}%`, width: `${((s.end - s.start) / total) * 100}%` }} />)}
        <div className="blade" style={{ left: `${(at / total) * 100}%` }} />
      </div>
      <span className="meta num">{fmtDur(total)}</span>
    </div>
  );
  const [na, nb] = [`v${a.version}`, `v${b.version}`];
  const missing = exact ? "" : ", not in this version";
  return (
    <div className="grid g-side">
      <section className="card stack" style={{ padding: 14 }} aria-label="Versions side by side">
        <div className="stagebox">
          {same ? (
            <div className="stage">
              <div className="picture" style={ar(b)}>
                {picture(b, vb, "b")}
                <div className="full" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}>{picture(a, va, "a")}</div>
                <input className="wipe" type="range" min={0} max={100} value={split} aria-label={`Wipe between ${na} and ${nb}`} onChange={(e) => setSplit(Number(e.target.value))} />
                <div className="blade" style={{ left: `${split}%` }} />
                <span className="tag" style={{ left: 10 }}>{na}{missing}</span>
                <span className="tag" style={{ right: 10 }}>{nb}</span>
              </div>
            </div>
          ) : (
            <div className="pair">
              <div className="stage"><div className="picture" style={ar(a)}>{picture(a, va, "a")}<span className="tag" style={{ left: 10 }}>{na}{missing}</span></div></div>
              <div className="stage"><div className="picture" style={ar(b)}>{picture(b, vb, "b")}<span className="tag" style={{ left: 10 }}>{nb}</span></div></div>
            </div>
          )}
        </div>
        <div className="row wrap">
          <button className="play" style={{ margin: 0 }} aria-label={playing ? "Pause" : "Play"} onClick={() => (!playing && time > db - 0.2 && seek(0), setPlaying(!playing))}>{playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}</button>
          <span className="num" style={{ fontWeight: 600, minWidth: 128 }}>{tc(time)} <span className="dim">/ {tc(db)}</span></span>
          {pick("Left", aId, setA)}
          {pick("Right", bId, setB)}
          <div className="push"><Seg label="Sound" value={sound} options={[["a", <><Volume2 size={14} aria-hidden />{na}</>], ["b", <><Volume2 size={14} aria-hidden />{nb}</>]]} onChange={setSound} /></div>
        </div>
        {strip(toB, da, matchTime(toA, time).time, (t) => seek(matchTime(toB, t).time), na)}
        {strip(toA, db, time, seek, nb)}
        <input type="range" className="sr" aria-label="Position" min={0} max={db} step={0.1} value={time} onChange={(e) => seek(Number(e.target.value))} />
      </section>
      <div className="grid side-by-side">
        <section className="card">
          <div className="card-head"><Chip icon={GitCompareArrows}>{na} to {nb}</Chip><span className="meta">{changes.length} changes</span></div>
          {changes.length ? <ul className="list trail small">{changes.map((c) => <li key={c}>{c}</li>)}</ul> : <p className="dim small">The same edit.</p>}
          {d && <div className="row" style={{ marginTop: 16 }}><button className="btn sm grow" onClick={() => onOpen(a.id)}>Edit from {na}</button><button className="btn sm grow" onClick={() => onOpen(b.id)}>Edit from {nb}</button></div>}
        </section>
        <div className="card"><Pace t={b.timeline} behind={a.timeline} names={[nb, na]} time={time} onSeek={seek} /></div>
      </div>
    </div>
  );
}
