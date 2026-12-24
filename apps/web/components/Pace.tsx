"use client";

import { useMemo, useState } from "react";
import { clipDuration, clipStarts, timelineDuration, type Timeline } from "@cutpilot/core/edit";
import { tc } from "@/lib/client";

const N = 48;
const REACH = 4;

/** Words a minute around each point of the edit. */
export function pace(t: Timeline): number[] {
  const starts = clipStarts(t);
  const at = t.clips.flatMap((c, i) => c.words.filter((w) => w.end > c.in && w.start < c.out).map((w) => starts[i] + Math.min(clipDuration(c), Math.max(0, (w.start + w.end) / 2 - c.in))));
  const total = timelineDuration(t);
  return Array.from({ length: N + 1 }, (_, k) => {
    const x = (k / N) * total;
    // Nearer words count for more, so the line does not jump as words come and go. The weights inside the edit add up to `area`.
    const near = (d: number) => Math.max(0, 1 - Math.abs(d) / REACH);
    const side = (d: number) => { const r = Math.min(REACH, d); return r - (r * r) / (2 * REACH); };
    const area = side(x) + side(total - x);
    return (at.reduce((n, a) => n + near(a - x), 0) * 60) / Math.max(0.5, area);
  });
}

/** Speaking pace of a version, with another one behind it for comparison. */
export function Pace({ t, behind, names, time, onSeek }: { t: Timeline; behind?: Timeline; names: [string, string?]; time: number; onSeek: (t: number) => void }) {
  const [over, setOver] = useState<number | null>(null);
  const a = useMemo(() => pace(t), [t]);
  const b = useMemo(() => (behind ? pace(behind) : null), [behind]);
  const top = Math.max(120, ...a, ...(b ?? [])) * 1.08;
  const total = timelineDuration(t);
  const [x, y] = [(k: number) => (k / N) * 300, (v: number) => 100 - (v / top) * 100];
  const line = (p: number[]) => p.map((v, k) => `${k ? "L" : "M"}${x(k).toFixed(1)} ${y(v).toFixed(1)}`).join("");
  const k = over ?? Math.round((time / Math.max(0.1, total)) * N);
  const shown = Math.min(N, Math.max(0, k));
  const mean = Math.round((t.clips.reduce((n, c) => n + c.words.length, 0) / Math.max(1, total)) * 60);
  return (
    <section>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-end" }}>
        <div><div className="small dim">Speaking pace</div><div className="num" style={{ fontSize: 28, lineHeight: 1.25, fontWeight: 600, letterSpacing: "-0.03em" }}>{mean}<span className="small dim" style={{ fontWeight: 400, letterSpacing: 0 }}> words a minute</span></div></div>
      </div>
      <div className="chart" style={{ margin: "30px 0 8px" }}
        onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setOver(Math.round(((e.clientX - r.left) / r.width) * N)); }}
        onPointerLeave={() => setOver(null)} onClick={() => onSeek((shown / N) * total)}>
        <svg viewBox="0 0 300 100" preserveAspectRatio="none" role="img" aria-label={`Speaking pace of ${names[0]}, ${mean} words a minute on average`}>
          <defs><linearGradient id="pace" x1="0" x2="0" y1="0" y2="1"><stop stopColor="#22d3ee" stopOpacity="0.38" /><stop offset="1" stopColor="#22d3ee" stopOpacity="0" /></linearGradient></defs>
          <path d="M0 1H300M0 50H300M0 99H300" stroke="rgb(255 255 255 / 0.08)" vectorEffect="non-scaling-stroke" />
          {b && <path d={line(b)} fill="none" stroke="#8b95a8" strokeWidth="1.5" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />}
          <path d={`${line(a)}V100H0Z`} fill="url(#pace)" />
          <path d={line(a)} fill="none" stroke="#22d3ee" strokeWidth="2.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          <path d={`M${x(shown)} 0V100`} stroke="#fff" strokeOpacity="0.55" vectorEffect="non-scaling-stroke" />
        </svg>
        <span className="tip num" style={{ left: `${Math.min(84, Math.max(16, (shown / N) * 100))}%` }}>{tc((shown / N) * total).slice(0, -3)}, {Math.round(a[shown])}</span>
      </div>
      <div className="row"><span className="key">{names[0]}</span>{b && <span className="key" style={{ "--c": "#8b95a8" } as React.CSSProperties}>{names[1]}</span>}</div>
    </section>
  );
}
