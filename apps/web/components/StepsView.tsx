"use client";

import { useEffect, useRef, useState } from "react";
import type { Budget, Estimate, GraphNode, NodeRun } from "@cutpilot/core";
import { clipDuration, type Mode, type Timeline } from "@cutpilot/core/edit";
import { api, DEMO, fileUrl, fmtDur, post, tc, thumbUrl, usd } from "@/lib/client";
import type { ProjectState } from "@/lib/types";
import { Dropzone } from "./Dock";
import { Commit, Slide } from "./Inspector";

type Spec = { key: string; label: string; type: "number" | "select" | "text" | "area" | "check" | "volume"; options?: [string, string][]; min?: number; max?: number; step?: number };
const FORMATS: [string, string][] = [["16:9", "16:9 landscape"], ["9:16", "9:16 vertical"], ["1:1", "1:1 square"]];
const CAPTIONS: Spec = { key: "captionStyle", label: "Captions", type: "select", options: [["karaoke", "Word by word"], ["block", "Subtitles"], ["off", "Off"]] };

const SPECS: Record<string, Spec[]> = {
  transcribe: [{ key: "force", label: "Transcribe again", type: "check" }],
  select_moments: [{ key: "targetSeconds", label: "Length in seconds", type: "number", min: 5, max: 600 }, { key: "maxClips", label: "Most clips", type: "number", min: 1, max: 30 }],
  assemble_edit: [{ key: "aspect", label: "Format", type: "select", options: FORMATS }, CAPTIONS, { key: "titleCard", label: "Opening title", type: "check" }, { key: "padding", label: "Air around each clip in seconds", type: "number", min: 0, max: 1, step: 0.05 }],
  reframe: [{ key: "mode", label: "Narrow formats", type: "select", options: [["track", "Follow the subject"], ["center", "Centre"], ["off", "Off"]] }],
  idea: [
    { key: "prompt", label: "Idea", type: "area" },
    { key: "seconds", label: "Length in seconds", type: "number", min: 8, max: 180 },
    { key: "style", label: "Tone and style", type: "text" },
    { key: "aspect", label: "Format", type: "select", options: FORMATS },
    { key: "narration", label: "Narration", type: "select", options: [["auto", "Decide from the idea"], ["on", "Voice-over"], ["off", "None"]] },
  ],
  visuals: [{ key: "resolution", label: "Video resolution", type: "select", options: [["720p", "720p"], ["1080p", "1080p"]] }, { key: "nativeAudio", label: "Natural sound in each shot", type: "check" }],
  assemble_generated: [CAPTIONS, { key: "kenBurns", label: "Slow zoom on stills", type: "check" }, { key: "transition", label: "Between shots", type: "select", options: [["crossfade", "Crossfade"], ["cut", "Cut"]] }],
  music: [{ key: "source", label: "Music", type: "select" }, { key: "prompt", label: "Music description", type: "area" }, { key: "volume", label: "Volume", type: "volume" }],
};

export function StepsView({ state, step, onStep, say, refresh }: { state: ProjectState; step: string | null; onStep: (id: string) => void; say: (m: string) => void; refresh: () => void }) {
  const { project } = state;
  const mode = project.mode;
  const nodes = project.graphs[mode].nodes;
  const runs = state.runs[mode];
  const busy = state.jobs.some((j) => j.type === "run_workflow" && (j.status === "queued" || j.status === "running"));
  const noFootage = mode === "edit" && !state.assets.some((a) => a.kind === "video");
  const node = nodes.find((n) => n.id === step) ?? nodes.find((n) => runs[n.id]?.status === "error") ?? nodes[0];
  const patch = (json: object) => api(`/api/projects/${project.id}`, { method: "PATCH", json }).then(refresh, (e) => say(e.message));
  const run = (o: object = {}) => post(`/api/projects/${project.id}/run`, { mode, ...o }).then(refresh, (e) => say(e.message));
  return (
    <main className="steps">
      <div>
        {!DEMO && <div className="form" style={{ padding: 12, borderBottom: "1px solid var(--line)" }}>
          <label>Start from
            <select className="field" value={mode} disabled={busy} onChange={(e) => patch({ mode: e.target.value as Mode })}><option value="edit">Footage</option><option value="generate">An idea</option></select>
          </label>
          <button className="btn go" disabled={busy || noFootage} onClick={() => run()}>{busy ? "Running" : "Run"}</button>
        </div>}
        <ol>
          {nodes.map((n) => {
            const r = runs[n.id];
            return (
              <li key={n.id}>
                <button className="step" aria-current={n === node ? "step" : undefined} onClick={() => onStep(n.id)}>
                  <span className={`dot ${r?.status ?? ""}`} />
                  <span>{n.label}</span>
                  <span className="small dim">{r?.status === "running" ? `${Math.round(r.progress * 100)}%` : r?.status === "error" ? "Failed" : r?.status === "queued" ? "Waiting" : r?.status === "done" ? "Done" : ""}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>
      <Step key={`${mode}${node.id}`} state={state} mode={mode} node={node} run={runs[node.id]} busy={busy} onRun={run} patch={patch} refresh={refresh} />
    </main>
  );
}

function Step({ state, mode, node, run, busy, onRun, patch, refresh }: { state: ProjectState; mode: Mode; node: GraphNode; run?: NodeRun; busy: boolean; onRun: (o: object) => void; patch: (o: object) => void; refresh: () => void }) {
  const p = node.params as Record<string, any>;
  const set = (params: object) => patch({ node: { mode, id: node.id, params } });
  const music: [string, string][] = [["auto", "Automatic"], ["ai", "Composed by a model"], ["generated", "Synthesised"], ["none", "None"], ...state.assets.filter((a) => a.kind === "audio").map((a): [string, string] => [a.id, a.name])];
  const fixed = DEMO || node.type === "source" || node.type === "idea";
  return (
    <div>
      <div className="row" style={{ padding: "12px 16px", borderBottom: "1px solid var(--line)", flexWrap: "wrap" }}>
        <h1 style={{ flex: 1 }}>{node.label}</h1>
        {!fixed && <button className="btn" disabled={busy} onClick={() => onRun({ onlyNodeId: node.id })}>Only this step</button>}
        {!fixed && <button className="btn" disabled={busy} onClick={() => onRun({ fromNodeId: node.id })}>Run from here</button>}
      </div>
      <div className="two">
        <fieldset className="form" disabled={DEMO}>
          {run?.status === "error" && <p className="bad" role="alert" style={{ overflowWrap: "anywhere" }}>{run.error}</p>}
          {run?.status === "running" && <div role="status"><p className="small dim" style={{ marginBottom: 4 }}>{run.message}</p><progress value={run.progress} aria-label={node.label} /></div>}
          {node.type === "source" && (
            <Dropzone projectId={state.project.id} onDone={refresh}>
              <ul className="list" style={{ marginBottom: 12 }}>
                {state.assets.map((a) => (
                  <li key={a.id}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {a.kind === "audio" ? <span className="still row small dim" style={{ justifyContent: "center" }}>Audio</span> : <img className="still" alt="" src={a.kind === "video" ? thumbUrl(a.path, 1) : fileUrl(a.path)} />}
                    <span className="grow small"><span className="cut" style={{ display: "block" }}>{a.name}</span><span className="dim">{a.duration ? fmtDur(a.duration) : ""} {a.width ? `${a.width}×${a.height}` : ""}</span></span>
                  </li>
                ))}
              </ul>
            </Dropzone>
          )}
          {node.type === "select_moments" && <div className="set">Brief<Commit label="Brief" multiline max={4000} value={state.project.brief} onCommit={(brief) => patch({ brief })} /></div>}
          {(SPECS[node.type] ?? []).map((s) => {
            const v = p[s.key];
            const commit = (x: unknown) => set({ [s.key]: x });
            if (s.type === "check") return <label key={s.key} className="check"><input type="checkbox" checked={v ?? s.key !== "force"} onChange={(e) => commit(e.target.checked)} />{s.label}</label>;
            if (s.type === "volume") return <Slide key={s.key} label={s.label} value={Number(v ?? 0.12)} min={0} max={1} step={0.01} show={(x) => `${Math.round(x * 100)}%`} onCommit={commit} />;
            if (s.type === "select") return <label key={s.key}>{s.label}<select className="field" value={v ?? ""} onChange={(e) => commit(e.target.value)}>{(s.key === "source" ? music : s.options!).map(([o, l]) => <option key={o} value={o}>{l}</option>)}</select></label>;
            if (s.type === "number") return <Num key={s.key} spec={s} value={Number(v ?? s.min ?? 0)} onCommit={commit} />;
            return <div key={s.key} className="set">{s.label}<Commit label={s.label} multiline={s.type === "area"} max={4000} value={String(v ?? "")} onCommit={commit} /></div>;
          })}
          {run?.provider && <p className="small dim">{run.provider === "heuristic" ? "Built-in rules" : run.provider}</p>}
          {node.type === "visuals" && <Cost state={state} patch={patch} />}
        </fieldset>
        <div style={{ minWidth: 0 }}>{run?.output ? <Output type={node.type} o={run.output} state={state} /> : node.type !== "source" && <p className="dim">Not run yet.</p>}</div>
      </div>
    </div>
  );
}

function Num({ spec, value, onCommit }: { spec: Spec; value: number; onCommit: (v: number) => void }) {
  const [v, setV] = useState(String(value));
  useEffect(() => setV(String(value)), [value]);
  const n = Number(v);
  const ok = v.trim() !== "" && Number.isFinite(n) && n >= spec.min! && n <= spec.max!;
  return (
    <label>{spec.label}
      <input className="field" inputMode="decimal" value={v} aria-invalid={!ok} onChange={(e) => setV(e.target.value)} onBlur={() => ok && n !== value && onCommit(n)} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
      {!ok && <span className="bad">Between {spec.min} and {spec.max}</span>}
    </label>
  );
}

/** What the shots cost, before they are ordered. */
function Cost({ state, patch }: { state: ProjectState; patch: (o: object) => void }) {
  const [b, setB] = useState<(Budget & { estimate: Estimate | null }) | null>(null);
  const [cap, setCap] = useState(String(state.budget.capUsd));
  const seen = useRef("");
  const key = JSON.stringify([state.budget.spentUsd, state.budget.capUsd, state.project.graphs.generate, state.runs.generate.script?.inputHash]);
  useEffect(() => {
    if (seen.current === key) return;
    seen.current = key;
    api(`/api/projects/${state.project.id}/budget`).then(setB, () => {});
    setCap(String(state.budget.capUsd));
  }, [key, state]);
  const n = Number(cap);
  const ok = cap.trim() !== "" && n >= 0 && n <= 10_000;
  const over = b?.estimate && b.spentUsd + b.estimate.totalUsd > b.capUsd;
  return (
    <>
      <label>Spending cap in USD
        <input className="field" inputMode="decimal" value={cap} aria-invalid={!ok} onChange={(e) => setCap(e.target.value)} onBlur={() => ok && n !== state.budget.capUsd && patch({ budgetUsd: n })} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
      </label>
      <p className="small">Spent {usd(state.budget.spentUsd)}{b?.estimate ? `. Next run about ${usd(b.estimate.totalUsd)}` : ""}</p>
      {over && <p className="small warn">This run would stop at the cap.</p>}
      {b?.estimate && (
        <table>
          <thead><tr><th>Shot</th><th className="num">Length</th><th className="num">Estimate</th></tr></thead>
          <tbody>{b.estimate.shots.map((s) => <tr key={s.shot}><td title={s.visual}>{s.shot}</td><td className="num">{s.seconds} s</td><td className="num">{s.cached ? "Kept" : s.usd ? usd(s.usd) : "Free"}</td></tr>)}</tbody>
        </table>
      )}
    </>
  );
}

function Clips({ t }: { t: Timeline }) {
  let at = 0;
  return (
    <>
      <p className="small dim">{t.clips.length} clips, {t.aspect}, {{ karaoke: "captions word by word", block: "subtitles", off: "no captions" }[t.captions.style]}</p>
      <ol className="list">
        {t.clips.map((c) => {
          const start = at;
          at += clipDuration(c);
          return (
            <li key={c.id}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className="still" alt="" src={c.kind === "video" ? thumbUrl(c.src, c.in + 0.2) : fileUrl(c.src)} />
              <span className="grow small"><span className="dim">{tc(start)}, {fmtDur(clipDuration(c))}</span><br />{c.words.map((w) => w.text).join(" ") || c.reason}</span>
            </li>
          );
        })}
      </ol>
    </>
  );
}

function Output({ type, o, state }: { type: string; o: any; state: ProjectState }) {
  const text = (x: { words: { text: string }[] }) => x.words.map((w) => w.text).join(" ");
  switch (type) {
    case "source":
      return null;
    case "idea":
      return <p>{o.prompt}</p>;
    case "transcribe":
      return o.transcripts.map((t: any) => (
        <section key={t.assetId}>
          <h2>{state.assets.find((a) => a.id === t.assetId)?.name}</h2>
          <p style={{ maxWidth: "70ch" }}>{text(t) || "No speech found."}</p>
        </section>
      ));
    case "select_moments":
      return (
        <>
          <p>Title: {o.hook}</p>
          <ol className="list">
            {o.moments.map((m: any, i: number) => {
              const a = state.assets.find((x) => x.id === m.assetId);
              const said = state.runs.edit.transcribe?.output?.transcripts?.find((t: any) => t.assetId === m.assetId)?.words.filter((w: any) => w.end > m.start && w.start < m.end);
              // eslint-disable-next-line @next/next/no-img-element
              return <li key={i}>{a && <img className="still" alt="" src={thumbUrl(a.path, m.start + 0.3)} />}<span className="grow small"><span className="dim">{tc(m.start)} to {tc(m.end)}. {m.reason}</span><br />{said && text({ words: said })}</span></li>;
            })}
          </ol>
        </>
      );
    case "script":
      return (
        <div className="scrollx" role="region" aria-label="Shot list" tabIndex={0}>
          <h2>{o.title}</h2>
          <table>
            <thead><tr><th>Shot</th><th>Picture</th><th>Narration</th><th className="num">Length</th></tr></thead>
            <tbody>{o.scenes.map((s: any, i: number) => <tr key={i}><td>{i + 1}</td><td style={{ minWidth: 160 }}>{s.visual}</td><td style={{ minWidth: 160 }}>{s.narration || <span className="dim">None</span>}</td><td className="num">{s.duration} s</td></tr>)}</tbody>
          </table>
        </div>
      );
    case "voiceover":
      return <ol className="list">{o.scenes.map((s: any, i: number) => <li key={i} className="small"><span style={{ width: 88 }}>Shot {i + 1}, {fmtDur(s.duration)}</span>{s.audioUrl ? <audio controls src={s.audioUrl} style={{ height: 32, flex: 1, minWidth: 0 }} /> : <span className="dim">No narration</span>}</li>)}</ol>;
    case "visuals":
      return (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))", gap: 8 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {o.scenes.map((s: any, i: number) => (s.kind === "video" ? <video key={i} controls muted src={s.pathUrl} title={s.credit} style={{ width: "100%" }} /> : <img key={i} src={s.pathUrl} alt={`Shot ${i + 1}`} style={{ width: "100%" }} />))}
        </div>
      );
    case "align_captions":
      return <ol className="list">{o.scenes.map((s: any, i: number) => <li key={i} className="small"><span style={{ width: 56 }}>Shot {i + 1}</span><span className="grow">{text(s) || <span className="dim">No narration</span>}</span></li>)}</ol>;
    case "render":
      return <video controls src={o.pathUrl} poster={o.thumbUrl} style={{ maxWidth: "100%", maxHeight: "60vh" }} />;
    default:
      return o.timeline ? <><>{type === "music" && o.timeline.music && <audio controls src={fileUrl(o.timeline.music.src)} style={{ height: 32, width: "100%", marginBottom: 12 }} />}</><Clips t={o.timeline} /></> : null;
  }
}
