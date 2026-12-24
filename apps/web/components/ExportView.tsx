"use client";

import { useState } from "react";
import { checkFile, type Aspect } from "@cutpilot/core/edit";
import { DEMO, fmtDur, fmtSize, post, timeAgo } from "@/lib/client";
import type { ProjectState, RenderView } from "@/lib/types";
import type { DraftApi } from "@/lib/useDraft";
import { FindingRow } from "./Dock";

/** Asks the server for an attachment. A static page has no server to ask. */
const dl = DEMO ? "" : "&download=1";
const sample = DEMO ? "sample " : "";
const FORMATS: [Aspect, string, string][] = [["16:9", "Landscape", "1920×1080"], ["9:16", "Vertical", "1080×1920"], ["1:1", "Square", "1080×1080"]];

export function ExportView({ state, d, say, refresh, onCompare, onOpen }: { state: ProjectState; d: DraftApi; say: (m: string) => void; refresh: () => void; onCompare: () => void; onOpen: (id: string) => void }) {
  const [want, setWant] = useState<Aspect[]>([d.timeline.aspect]);
  const id = state.project.id;
  const jobs = state.jobs.filter((j) => j.type === "render" && (j.status === "queued" || j.status === "running" || (j.status === "error" && j.id === state.jobs.find((x) => x.type === "render")?.id)));
  const act = (url: string, body = {}) => post(url, body).then(refresh, (e) => say(e.message));
  const making = (a: Aspect) => jobs.find((j) => j.payload.aspect === a && j.status !== "error");
  const todo = want.filter((a) => !state.current[a] && !making(a));
  return (
    <main className="page">
      <div className="in">
        <section>
          <h1>Export</h1>
          <div className="list" style={{ marginTop: 8 }}>
            {FORMATS.map(([a, label, size]) => {
              const ready = state.renders.find((r) => r.id === state.current[a]);
              const job = making(a);
              return (
                <div key={a}>
                  <label className="row grow">
                    {!DEMO && <input type="checkbox" checked={want.includes(a)} onChange={(e) => setWant(e.target.checked ? [...want, a] : want.filter((x) => x !== a))} />}
                    <span style={{ width: 40 }}>{a}</span><span>{label}</span><span className="dim small">{size}</span>
                  </label>
                  {job ? <span className="small dim">{job.status === "queued" ? "Waiting" : `${Math.round(job.progress * 100)}%`}</span> : ready ? <a className="link small" href={`${ready.url}${dl}`} download>Download {sample}v{ready.version}</a> : <span className="small dim">{DEMO ? "No sample" : "Not rendered"}</span>}
                </div>
              );
            })}
          </div>
          {!DEMO && <div className="row" style={{ marginTop: 12 }}>
            <button className="btn go" disabled={!todo.length} onClick={() => act(`/api/projects/${id}/render`, { rev: d.draft.rev, formats: todo })}>
              {todo.length ? `Render ${todo.join(", ")}` : want.some(making) ? "Rendering" : want.length ? "Up to date" : "Render"}
            </button>
          </div>}
          {jobs.map((j) => (
            <div key={j.id} className="row small" style={{ marginTop: 12 }} role={j.status === "error" ? "alert" : "status"}>
              <span style={{ width: 40 }}>{j.payload.aspect}</span>
              {j.status === "error" ? <><span className="bad cut" style={{ flex: 1 }}>{j.error}</span><button className="link" onClick={() => act(`/api/jobs/${j.id}/retry`)}>Try again</button></> : (
                <><span className="cut dim" style={{ width: 220 }}>{j.message ?? "Waiting"}</span><progress value={j.progress} style={{ flex: 1 }} aria-label={`Rendering ${j.payload.aspect}`} /><button className="link" onClick={() => act(`/api/jobs/${j.id}/cancel`)}>Cancel</button></>
              )}
            </div>
          ))}
        </section>
        <section>
          <div className="row"><h2 style={{ flex: 1 }}>Versions</h2>{state.renders.length > 1 && <button className="btn" onClick={onCompare}>Compare</button>}</div>
          <div className="list">{state.renders.map((r) => <Version key={r.id} r={r} d={d} onOpen={() => onOpen(r.id)} onMeasure={() => act(`/api/projects/${id}/measure`, { renderId: r.id })} />)}</div>
        </section>
      </div>
    </main>
  );
}

function Version({ r, d, onOpen, onMeasure }: { r: RenderView; d: DraftApi; onOpen: () => void; onMeasure: () => void }) {
  const [open, setOpen] = useState(false);
  const m = r.measurement;
  const found = m ? checkFile(m, r.timeline) : [];
  const bad = found.filter((f) => f.level !== "note").length;
  return (
    <div style={{ flexWrap: "wrap" }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="still" src={r.thumbUrl} alt="" style={{ objectFit: "contain" }} />
      <div className="grow" style={{ flexBasis: 200 }}>
        <div className="cut">v{r.version} <span className="dim">{r.label}</span></div>
        <div className="small dim">{r.timeline.aspect}, {fmtDur(r.duration)}, {fmtSize(r.sizeBytes)}, {timeAgo(r.createdAt)}</div>
      </div>
      <div className="row small" style={{ gap: 16, flexWrap: "wrap" }}>
        {m ? <button className={`link ${bad ? "warn" : "good"}`} aria-expanded={open} onClick={() => setOpen(!open)}>{bad ? `${bad} to check` : "Checks passed"}</button> : <button className="link" onClick={onMeasure}>Check file</button>}
        <button className="link" onClick={onOpen}>Edit from here</button>
        <a className="link" href={`${r.url}${dl}`} download>Download{DEMO && " sample"}</a>
      </div>
      {open && m && (
        <div style={{ flexBasis: "100%", paddingLeft: 76 }}>
          <p className="small">{m.lufs != null ? `${m.lufs.toFixed(1)} LUFS, true peak ${m.truePeak?.toFixed(1)} dBTP, range ${m.range?.toFixed(1)} LU` : "No sound"}</p>
          {found.length > 0 && <ul className="list">{found.map((f) => <FindingRow key={f.id} f={f} onFix={(x) => d.edit(x.fix!.ops, x.fix!.label)} />)}</ul>}
        </div>
      )}
    </div>
  );
}
