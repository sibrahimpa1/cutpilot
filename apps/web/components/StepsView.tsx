"use client";

import { Captions, Check, Clapperboard, Crop, FileText, Film, Image as ImageIcon, Layers, Lightbulb, Mic, Music, Play, SlidersHorizontal, Sparkles, Workflow, X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Budget, Estimate, GraphNode, NodeRun } from "@cutpilot/core";
import { clipDuration, type Mode, type Timeline } from "@cutpilot/core/edit";
import { api, DEMO, fileUrl, fmtDur, post, tc, thumbUrl, usd } from "@/lib/client";
import type { ProjectState } from "@/lib/types";
import { Dropzone } from "./Dock";
import { Commit, Slide } from "./Inspector";
import { Chip, Empty, Seg } from "./Shell";

const ICONS: Record<string, LucideIcon> = { source: Film, transcribe: Captions, select_moments: Sparkles, assemble_edit: Layers, reframe: Crop, music: Music, render: Clapperboard, idea: Lightbulb, script: FileText, voiceover: Mic, visuals: ImageIcon, align_captions: Captions, assemble_generated: Layers };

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
  const mine = runs[node.id];
  const done = nodes.filter((n) => runs[n.id]?.status === "done").length;
  return (
    <div className="grid">
      <section className="card flush" aria-label="Steps">
        <div className="card-head">
          <Chip icon={Workflow}>{mode === "edit" ? "From footage" : "From an idea"}</Chip>
          <span className={`badge ${done === nodes.length ? "good" : ""}`}>{done} of {nodes.length} done</span>
          {!DEMO && (
            <div className="row push">
              <Seg<Mode> label="Start from" value={mode} options={[["edit", "Footage"], ["generate", "An idea"]]} onChange={(m) => !busy && patch({ mode: m })} />
              <button className="btn go" disabled={busy || noFootage} onClick={() => run()}><Play size={16} aria-hidden />{busy ? "Running" : "Run"}</button>
            </div>
          )}
        </div>
        <ol className="flow">
          {nodes.map((n) => {
            const r = runs[n.id];
            const Icon = ICONS[n.type] ?? Layers;
            const s = r?.status === "done" ? "Done" : r?.status === "running" ? `${Math.round(r.progress * 100)}%` : r?.status === "error" ? "Failed" : r?.status === "queued" ? "Waiting" : "";
            return (
              <li key={n.id} className={r?.status}>
                <button className="step" aria-current={n === node ? "step" : undefined} onClick={() => onStep(n.id)}>
                  <span className="coin"><Icon size={20} aria-hidden />{s && <span className={`state ${r!.status}`}>{r!.status === "done" ? <Check size={11} strokeWidth={3.5} aria-hidden /> : r!.status === "error" ? <X size={11} strokeWidth={3.5} aria-hidden /> : null}</span>}</span>
                  <span>{n.label}</span>
                  {s && s !== "Done" ? <span className="meta">{s}</span> : <span className="sr">{s}</span>}
                </button>
              </li>
            );
          })}
        </ol>
      </section>
      <Step key={`${mode}${node.id}`} state={state} mode={mode} node={node} run={mine} busy={busy} onRun={run} patch={patch} refresh={refresh} />
    </div>
  );
}

function Step({ state, mode, node, run, busy, onRun, patch, refresh }: { state: ProjectState; mode: Mode; node: GraphNode; run?: NodeRun; busy: boolean; onRun: (o: object) => void; patch: (o: object) => void; refresh: () => void }) {
  const p = node.params as Record<string, any>;
  const set = (params: object) => patch({ node: { mode, id: node.id, params } });
  const music: [string, string][] = [["auto", "Automatic"], ["ai", "Composed by a model"], ["generated", "Synthesised"], ["none", "None"], ...state.assets.filter((a) => a.kind === "audio").map((a): [string, string] => [a.id, a.name])];
  const fixed = DEMO || node.type === "source" || node.type === "idea";
  const specs = SPECS[node.type] ?? [];
  const settings = specs.length > 0 || node.type === "select_moments" || node.type === "source" || run?.status === "error" || run?.status === "running" || !fixed;
  return (
    <div className={settings ? "grid two" : "grid"}>
      {settings && <section className="card" aria-label="Settings">
        <div className="card-head"><Chip icon={SlidersHorizontal}>{node.type === "source" ? "Files" : "Settings"}</Chip></div>
        <fieldset className="form" disabled={DEMO}>
          {run?.status === "error" && <p className="bad" role="alert" style={{ overflowWrap: "anywhere" }}>{run.error}</p>}
          {run?.status === "running" && <div role="status"><p className="small dim" style={{ marginBottom: 4 }}>{run.message}</p><progress value={run.progress} aria-label={node.label} /></div>}
          {node.type === "source" && (
            <Dropzone projectId={state.project.id} onDone={refresh}>
              <ul className="wells" style={{ marginBottom: 12 }}>
                {state.assets.map((a) => (
                  <li key={a.id}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {a.kind === "audio" ? <span className="still"><Music size={18} aria-hidden /></span> : <img className="still" alt="" src={a.kind === "video" ? thumbUrl(a.path, 1) : fileUrl(a.path)} />}
                    <span className="grow small"><span className="cut" style={{ display: "block", fontWeight: 600 }}>{a.name}</span><span className="meta num">{a.duration ? fmtDur(a.duration) : ""} {a.width ? `${a.width}×${a.height}` : ""}</span></span>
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
          {node.type === "visuals" && <Cost state={state} patch={patch} />}
          {!fixed && <div className="row"><button type="button" className="btn grow" disabled={busy} onClick={() => onRun({ onlyNodeId: node.id })}>Only this step</button><button type="button" className="btn grow" disabled={busy} onClick={() => onRun({ fromNodeId: node.id })}>Run from here</button></div>}
        </fieldset>
      </section>}
      <section className="card" aria-label="Result">
        <div className="card-head"><Chip icon={ICONS[node.type] ?? Layers}>{node.label}</Chip>{run?.provider && <span className="badge push">{run.provider === "heuristic" ? "Built-in rules" : run.provider}</span>}</div>
        {node.type === "source" ? <Footage state={state} /> : run?.output ? <Output type={node.type} o={run.output} state={state} /> : <Empty icon={ICONS[node.type] ?? Layers}><p>Not run yet.</p></Empty>}
      </section>
    </div>
  );
}

/** The files a cut is made from. */
function Footage({ state }: { state: ProjectState }) {
  const video = state.assets.find((a) => a.kind === "video");
  if (!video) return <Empty icon={Film}><p>No video yet.</p></Empty>;
  return (
    <div className="stack">
      <video className="media" controls src={`${fileUrl(video.path)}#t=1`} style={{ width: "100%", maxHeight: "52vh" }} preload="metadata" />
      <p className="meta num">{video.name}, {fmtDur(video.duration ?? 0)}, {video.width}×{video.height}</p>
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
      <div>
        <div className="row small" style={{ marginBottom: 6 }}><span className="grow">Spent <b className="num" style={{ fontWeight: 600 }}>{usd(state.budget.spentUsd)}</b></span>{b?.estimate && <span className="dim num">Next run about {usd(b.estimate.totalUsd)}</span>}</div>
        <div className="gauge"><i style={{ width: `${state.budget.capUsd ? Math.min(100, (state.budget.spentUsd / state.budget.capUsd) * 100) : 0}%` }} /></div>
      </div>
      {over && <p><span className="badge warn">This run would stop at the cap</span></p>}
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
      <p className="dim" style={{ marginBottom: 8 }}>{t.clips.length} clips, {t.aspect}, {{ karaoke: "captions word by word", block: "subtitles", off: "no captions" }[t.captions.style]}</p>
      <ol className="list">
        {t.clips.map((c) => {
          const start = at;
          at += clipDuration(c);
          return (
            <li key={c.id}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className="still" alt="" src={c.kind === "video" ? thumbUrl(c.src, c.in + 0.2) : fileUrl(c.src)} />
              <span className="grow small"><span className="meta num" style={{ display: "block" }}>{tc(start)}, {fmtDur(clipDuration(c))}</span>{c.words.map((w) => w.text).join(" ") || c.reason}</span>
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
      return <p style={{ fontSize: 18, lineHeight: 1.6, maxWidth: "60ch" }}>{o.prompt}</p>;
    case "transcribe":
      return o.transcripts.map((t: any) => (
        <section key={t.assetId}>
          <h3 style={{ marginBottom: 6 }}>{state.assets.find((a) => a.id === t.assetId)?.name}</h3>
          <p style={{ maxWidth: "72ch", fontSize: 15, lineHeight: 1.75 }}>{text(t) || "No speech found."}</p>
        </section>
      ));
    case "select_moments":
      return (
        <>
          <div className="well" style={{ marginBottom: 8 }}><div className="meta">Title</div><div style={{ fontSize: 18, fontWeight: 600, letterSpacing: "-0.02em" }}>{o.hook}</div></div>
          <ol className="list">
            {o.moments.map((m: any, i: number) => {
              const a = state.assets.find((x) => x.id === m.assetId);
              const said = state.runs.edit.transcribe?.output?.transcripts?.find((t: any) => t.assetId === m.assetId)?.words.filter((w: any) => w.end > m.start && w.start < m.end);
              // eslint-disable-next-line @next/next/no-img-element
              return <li key={i}>{a && <img className="still" alt="" src={thumbUrl(a.path, m.start + 0.3)} />}<span className="grow small"><span className="meta num" style={{ display: "block" }}>{tc(m.start)} to {tc(m.end)}. {m.reason}</span>{said && text({ words: said })}</span></li>;
            })}
          </ol>
        </>
      );
    case "script":
      return (
        <div className="scrollx" role="region" aria-label="Shot list" tabIndex={0}>
          <h3 style={{ fontSize: 18 }}>{o.title}</h3>
          <table>
            <thead><tr><th>Shot</th><th>Picture</th><th>Narration</th><th className="num">Length</th></tr></thead>
            <tbody>{o.scenes.map((s: any, i: number) => <tr key={i}><td>{i + 1}</td><td style={{ minWidth: 160 }}>{s.visual}</td><td style={{ minWidth: 160 }}>{s.narration || <span className="dim">None</span>}</td><td className="num">{s.duration} s</td></tr>)}</tbody>
          </table>
        </div>
      );
    case "voiceover":
      return <ol className="list">{o.scenes.map((s: any, i: number) => <li key={i}><span className="coin accent num">{i + 1}</span><span className="meta num" style={{ width: 34 }}>{fmtDur(s.duration)}</span>{s.audioUrl ? <audio controls preload="none" aria-label={`Narration of shot ${i + 1}`} src={s.audioUrl} className="grow" /> : <span className="dim">No narration</span>}</li>)}</ol>;
    case "visuals":
      return (
        <ol className="shots">
          {o.scenes.map((s: any, i: number) => (
            <li key={i} className="stack" style={{ gap: 6 }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {s.kind === "video" ? <video className="media" controls muted src={s.pathUrl} title={s.credit} style={{ width: "100%" }} /> : <img className="media" src={s.pathUrl} alt={`Shot ${i + 1}`} style={{ width: "100%" }} />}
              <span className="meta">Shot {i + 1}</span>
            </li>
          ))}
        </ol>
      );
    case "align_captions":
      return <ol className="list">{o.scenes.map((s: any, i: number) => <li key={i}><span className="coin accent num">{i + 1}</span><span className="grow">{text(s) || <span className="dim">No narration</span>}</span></li>)}</ol>;
    case "render":
      return <video className="media" controls preload="none" src={o.pathUrl} poster={o.thumbUrl} style={{ maxWidth: "100%", maxHeight: "60vh", margin: "0 auto" }} />;
    default:
      return o.timeline ? <><>{type === "music" && o.timeline.music && <audio controls src={fileUrl(o.timeline.music.src)} aria-label="Music" preload="none" style={{ width: "100%", marginBottom: 12 }} />}</><Clips t={o.timeline} /></> : null;
  }
}
