"use client";

import { Pause, Play } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ASPECT_SIZE, describeChanges, matchSegments, matchTime, timelineDuration } from "@cutpilot/core/edit";
import { tc } from "@/lib/client";
import type { ProjectState, RenderView } from "@/lib/types";
import type { DraftApi } from "@/lib/useDraft";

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
    <label className="row small">{label}
      <select className="field" style={{ width: 200 }} value={v} onChange={(e) => (setPlaying(false), set(e.target.value))}>{list.map((r) => <option key={r.id} value={r.id}>v{r.version}, {r.timeline.aspect}, {r.label}</option>)}</select>
    </label>
  );
  const picture = (r: RenderView, ref: React.RefObject<HTMLVideoElement | null>, side: "a" | "b") => <video ref={ref} src={r.url} muted={sound !== side} playsInline preload="auto" style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }} />;
  const ar = (r: RenderView) => ({ "--ar": ASPECT_SIZE[r.timeline.aspect].width / ASPECT_SIZE[r.timeline.aspect].height }) as React.CSSProperties;
  const strip = (segs: typeof toA, total: number, at: number, go: (t: number) => void, name: string) => (
    <div className="row small">
      <span style={{ width: 28 }}>{name}</span>
      <div className="lineup" style={{ flex: 1, minWidth: 0 }} onPointerDown={(e) => { const r = e.currentTarget.getBoundingClientRect(); go(((e.clientX - r.left) / r.width) * total); }}>
        {segs.map((s, i) => <i key={i} className={s.other == null ? "only" : ""} title={s.other == null ? `Only in ${name}` : undefined} style={{ left: `${(s.start / total) * 100}%`, width: `${((s.end - s.start) / total) * 100}%` }} />)}
        <div className="blade" style={{ left: `${(at / total) * 100}%` }} />
      </div>
    </div>
  );
  const [na, nb] = [`v${a.version}`, `v${b.version}`];
  if (list.length < 2) return <div className="page"><p>One version so far. Export another one to compare.</p></div>;
  return (
    <main className="compare">
      <div className="stagebox" style={{ position: "relative" }}>
        {same ? (
          <div className="stage" style={{ height: "100%" }}>
            <div className="picture" style={ar(b)}>
              {picture(b, vb, "b")}
              <div style={{ position: "absolute", inset: 0, clipPath: `inset(0 ${100 - split}% 0 0)` }}>{picture(a, va, "a")}</div>
              <input className="wipe" type="range" min={0} max={100} value={split} aria-label={`Wipe between ${na} and ${nb}`} onChange={(e) => setSplit(Number(e.target.value))} />
              <div className="blade" style={{ left: `${split}%` }} />
              <span className="tag" style={{ left: 8 }}>{na}{exact ? "" : ", not in this version"}</span>
              <span className="tag" style={{ right: 8 }}>{nb}</span>
            </div>
          </div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, height: "100%" }}>
            <div className="stage"><div className="picture" style={ar(a)}>{picture(a, va, "a")}<span className="tag" style={{ left: 8 }}>{na}{exact ? "" : ", not in this version"}</span></div></div>
            <div className="stage"><div className="picture" style={ar(b)}>{picture(b, vb, "b")}<span className="tag" style={{ left: 8 }}>{nb}</span></div></div>
          </div>
        )}
      </div>
      <aside style={{ padding: 16, overflow: "auto" }}>
        <h2>{na} to {nb}</h2>
        {changes.length ? <ul className="list small">{changes.map((c) => <li key={c}>{c}</li>)}</ul> : <p className="dim small">The same edit.</p>}
        {d && <div className="row" style={{ marginTop: 12 }}><button className="btn" onClick={() => onOpen(a.id)}>Edit from {na}</button><button className="btn" onClick={() => onOpen(b.id)}>Edit from {nb}</button></div>}
      </aside>
      <div style={{ gridColumn: "1 / -1", padding: 12, display: "grid", gap: 8 }}>
        <div className="row" style={{ flexWrap: "wrap" }}>
          <button className="btn icon" aria-label={playing ? "Pause" : "Play"} onClick={() => (!playing && time > db - 0.2 && seek(0), setPlaying(!playing))}>{playing ? <Pause size={16} /> : <Play size={16} />}</button>
          <span style={{ minWidth: 128 }}>{tc(time)} <span className="dim">/ {tc(db)}</span></span>
          {pick("Left", aId, setA)}
          {pick("Right", bId, setB)}
          <button className="btn" onClick={() => setSound(sound === "a" ? "b" : "a")}>Sound: {sound === "a" ? na : nb}</button>
        </div>
        {strip(toB, da, matchTime(toA, time).time, (t) => seek(matchTime(toB, t).time), na)}
        {strip(toA, db, time, seek, nb)}
        <input type="range" className="sr" aria-label="Position" min={0} max={db} step={0.1} value={time} onChange={(e) => seek(Number(e.target.value))} />
      </div>
    </main>
  );
}
