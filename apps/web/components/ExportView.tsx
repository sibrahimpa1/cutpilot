"use client";

import { Check, Download, Film, Gauge, RotateCcw } from "lucide-react";
import { useState } from "react";
import { ASPECT_SIZE, checkFile, timelineDuration, type Aspect } from "@cutpilot/core/edit";
import { DEMO, fmtDur, fmtSize, post, timeAgo } from "@/lib/client";
import type { ProjectState, RenderView } from "@/lib/types";
import type { DraftApi } from "@/lib/useDraft";
import { FindingRow } from "./Dock";
import { Chip, Empty } from "./Shell";

/** Asks the server for an attachment. A static page has no server to ask. */
const dl = DEMO ? "" : "&download=1";
const sample = DEMO ? "sample " : "";
const FORMATS: [Aspect, string][] = [["16:9", "Landscape"], ["9:16", "Vertical"], ["1:1", "Square"]];

export function ExportView({ state, d, say, refresh, onOpen }: { state: ProjectState; d: DraftApi; say: (m: string) => void; refresh: () => void; onOpen: (id: string) => void }) {
  const [want, setWant] = useState<Aspect[]>([d.timeline.aspect]);
  const id = state.project.id;
  const jobs = state.jobs.filter((j) => j.type === "render" && (j.status === "queued" || j.status === "running" || (j.status === "error" && !state.current[j.payload.aspect as Aspect] && j.id === state.jobs.find((x) => x.type === "render" && x.payload.aspect === j.payload.aspect)?.id)));
  const act = (url: string, body = {}) => post(url, body).then(refresh, (e) => say(e.message));
  const making = (a: Aspect) => jobs.find((j) => j.payload.aspect === a && j.status !== "error");
  const todo = want.filter((a) => !state.current[a] && !making(a));
  const main = state.renders.find((r) => r.id === state.current[d.timeline.aspect]) ?? state.renders.find((r) => Object.values(state.current).includes(r.id));
  const count = FORMATS.filter(([a]) => state.current[a]).length;
  return (
    <div className="grid">
      <div className="grid g-side even">
        <section className="grid g3" aria-label="Formats">
          {FORMATS.map(([a, label]) => {
            const ready = state.renders.find((r) => r.id === state.current[a]);
            const job = making(a);
            const { width, height } = ASPECT_SIZE[a];
            const k = 150 / Math.max(width, height);
            return (
              <div key={a} className="card format" style={{ padding: 14 }}>
                <div className="frame">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {ready ? <img src={ready.thumbUrl} alt="" /> : <span className="ghost" style={{ width: width * k, height: height * k }}>{a}</span>}
                </div>
                <label className="row" style={{ padding: "0 4px" }}>
                  {!DEMO && <input type="checkbox" checked={want.includes(a)} onChange={(e) => setWant(e.target.checked ? [...want, a] : want.filter((x) => x !== a))} />}
                  <span className="grow"><b style={{ fontWeight: 600 }}>{label} <span className="dim" style={{ fontWeight: 500 }}>{a}</span></b><span className="meta num" style={{ display: "block" }}>{width}×{height}</span></span>
                  {job ? <span className="badge accent num">{job.status === "queued" ? "Waiting" : `${Math.round(job.progress * 100)}%`}</span> : ready ? <span className="badge good"><Check size={13} aria-hidden />{DEMO ? "Sample" : "Ready"}</span> : <span className="badge">{DEMO ? "No sample" : "Not rendered"}</span>}
                </label>
                {ready && <a className="btn sm" href={`${ready.url}${dl}`} download><Download size={15} aria-hidden />Download {sample}v{ready.version}</a>}
              </div>
            );
          })}
        </section>
        <section className="card hero stack" aria-label="Current edit" style={{ alignContent: "space-between", gap: 20 }}>
          <div>
            <span className="badge">{count ? `${count} of 3 formats ready` : "Nothing rendered yet"}</span>
            <p className="num" style={{ fontSize: 34, lineHeight: 1.2, fontWeight: 600, letterSpacing: "-0.03em", marginTop: 18 }}>{fmtDur(timelineDuration(d.timeline))}</p>
            <p className="dim">{d.timeline.clips.length} clips, {d.timeline.loudness != null ? `${d.timeline.loudness} LUFS` : "sound as mixed"}, captions {d.timeline.captions.style === "off" ? "off" : "on"}</p>
          </div>
          {DEMO ? (
            main ? <a className="btn" href={main.url} download><Download size={16} aria-hidden />Download sample {main.timeline.aspect}</a> : <p className="dim small">This edit has no sample file.</p>
          ) : (
            <button className="btn" disabled={!todo.length} onClick={() => act(`/api/projects/${id}/render`, { rev: d.draft.rev, formats: todo })}>
              {todo.length ? `Render ${todo.join(", ")}` : want.some(making) ? "Rendering" : want.length ? "Up to date" : "Render"}
            </button>
          )}
        </section>
      </div>
      {jobs.length > 0 && (
        <section className="card flush" aria-label="Queue">
          <div className="list">
            {jobs.map((j) => (
              <div key={j.id} role={j.status === "error" ? "alert" : "status"}>
                <span className="badge accent">{j.payload.aspect}</span>
                {j.status === "error" ? <><span className="bad cut grow">{j.error}</span><button className="btn sm" onClick={() => act(`/api/jobs/${j.id}/retry`)}><RotateCcw size={15} aria-hidden />Try again</button></> : (
                  <><span className="cut dim small" style={{ width: 200 }}>{j.message ?? "Waiting"}</span><progress value={j.progress} className="grow" aria-label={`Rendering ${j.payload.aspect}`} /><button className="btn sm" onClick={() => act(`/api/jobs/${j.id}/cancel`)}>Cancel</button></>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
      <section className="card flush">
        <div className="card-head"><Chip icon={Film}>Versions</Chip><span className="meta">{state.renders.length}</span></div>
        {state.renders.length ? <div className="list">{state.renders.map((r) => <Version key={r.id} r={r} d={d} onOpen={() => onOpen(r.id)} onMeasure={() => act(`/api/projects/${id}/measure`, { renderId: r.id })} />)}</div> : <Empty icon={Film}><p>Finished files are listed here.</p></Empty>}
      </section>
    </div>
  );
}

/** Loudness on a scale from -36 to -6 LUFS, with the target as a white line. */
function Loudness({ lufs, target }: { lufs: number; target: number | null | undefined }) {
  const at = (v: number) => `${Math.min(100, Math.max(0, ((v + 36) / 30) * 100))}%`;
  return (
    <div style={{ width: 170 }} title={target != null ? `Target ${target} LUFS` : undefined}>
      <div className="meta num" style={{ marginBottom: 6 }}><b style={{ color: "var(--ink)", fontWeight: 600 }}>{lufs.toFixed(1)}</b> LUFS{target != null && `, target ${target}`}</div>
      <div className="gauge"><i style={{ width: at(lufs) }} />{target != null && <b style={{ left: at(target) }} />}</div>
    </div>
  );
}

function Version({ r, d, onOpen, onMeasure }: { r: RenderView; d: DraftApi; onOpen: () => void; onMeasure: () => void }) {
  const [open, setOpen] = useState(false);
  const m = r.measurement;
  const found = m ? checkFile(m, r.timeline) : [];
  const bad = found.filter((f) => f.level !== "note").length;
  return (
    <div style={{ flexWrap: "wrap", gap: "12px 20px" }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="still" src={r.thumbUrl} alt="" style={{ objectFit: "contain" }} />
      <div className="grow" style={{ flexBasis: 200 }}>
        <div className="cut" style={{ fontWeight: 600 }}>v{r.version} <span className="dim" style={{ fontWeight: 400 }}>{r.label}</span></div>
        <div className="meta num">{r.timeline.aspect}, {fmtDur(r.duration)}, {fmtSize(r.sizeBytes)}, {timeAgo(r.createdAt)}</div>
      </div>
      {m?.lufs != null && <Loudness lufs={m.lufs} target={r.timeline.loudness} />}
      <div className="row wrap">
        {m ? <button className={`badge ${bad ? "warn" : "good"}`} style={{ minHeight: 28, minWidth: 112, justifyContent: "center" }} aria-expanded={open} onClick={() => setOpen(!open)}>{bad ? `${bad} to check` : "Checks passed"}</button> : <button className="btn sm" onClick={onMeasure}><Gauge size={15} aria-hidden />Check file</button>}
        <button className="btn sm" onClick={onOpen}>Edit from here</button>
        <a className="btn sm" href={`${r.url}${dl}`} download><Download size={15} aria-hidden />Download{DEMO && " sample"}</a>
      </div>
      {open && m && (
        <div className="well" style={{ flexBasis: "100%" }}>
          <p className="small num">{m.lufs != null ? `${m.lufs.toFixed(1)} LUFS, true peak ${m.truePeak?.toFixed(1)} dBTP, range ${m.range?.toFixed(1)} LU` : "No sound"}</p>
          {found.length > 0 && <ul className="list">{found.map((f) => <FindingRow key={f.id} f={f} onFix={(x) => d.edit(x.fix!.ops, x.fix!.label)} />)}</ul>}
        </div>
      )}
    </div>
  );
}
