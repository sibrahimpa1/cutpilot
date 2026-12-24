"use client";

import { ArrowRight, Check, Clapperboard, Film, LayoutGrid, Lightbulb, ListChecks, Plug, Plus, Sparkles, Upload } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { ProviderStatus } from "@cutpilot/core";
import { Chip, Empty, Seg, Shell } from "@/components/Shell";
import { api, DEMO, fmtDur, post, timeAgo, upload } from "@/lib/client";

type Mode = "edit" | "generate";
type Row = { id: string; name: string; mode: Mode; brief: string; updatedAt: number; versions: number; suggestions: number; latest: { version: number; thumb: string | null; aspect: string; duration: number | null } | null };
const KINDS = { LLM: "Planning", TTS: "Voice", STT: "Transcription", VISUALS: "Pictures" };

export default function Home() {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [providers, setProviders] = useState<{ status: ProviderStatus[]; ffmpeg: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("edit");
  const [name, setName] = useState("");
  const [brief, setBrief] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    api("/api/projects").then(setRows, (e) => setError(e.message));
    api("/api/providers").then(setProviders, () => {});
  }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy("Creating");
    let id: string | null = null;
    try {
      ({ id } = await post<{ id: string }>("/api/projects", { mode, name: name || files[0]?.name.replace(/\.\w+$/, "") || brief.slice(0, 40), brief }));
      for (const f of mode === "edit" ? files : []) await upload(id, f, (p) => setBusy(p < 1 ? `Uploading ${Math.round(p * 100)}%` : "Checking the file"));
      if (mode === "edit" && files.length) await post(`/api/projects/${id}/run`, { mode });
      router.push(`/projects/${id}`);
    } catch (err: any) {
      setBusy(null);
      setError(err.message);
      // The upload was refused: do not leave an empty project behind.
      if (id) await api(`/api/projects/${id}`, { method: "DELETE" }).catch(() => {});
    }
  }
  async function demo() {
    setError(null);
    setBusy("Preparing the demo");
    try {
      router.push(`/projects/${(await post<{ id: string }>("/api/projects/demo")).id}`);
    } catch (e: any) {
      setBusy(null);
      setError(e.message);
    }
  }

  const add = <button className="btn go" onClick={() => (setError(null), dialog.current?.showModal())}><Plus size={17} aria-hidden />New project</button>;
  const last = rows?.[0];
  const waiting = (rows ?? []).flatMap((p) => [
    ...(p.suggestions ? [{ p, icon: Sparkles, tone: "accent", text: `${p.suggestions} suggestion${p.suggestions > 1 ? "s" : ""} to review`, go: "Review", tab: "cut" }] : []),
    ...(!p.versions ? [{ p, icon: Clapperboard, tone: "warn", text: "Not cut yet", go: "Open", tab: "workflow" }] : []),
  ]);
  const videos = (rows ?? []).reduce((n, p) => n + p.versions, 0);
  return (
    <Shell label="Projects" nav={[{ href: "/", label: "Projects", icon: LayoutGrid, current: true, count: 0 }, ...(rows ?? []).slice(0, 3).map((p) => ({ href: `/projects/${p.id}`, label: p.name, icon: p.mode === "edit" ? Film : Lightbulb, image: p.latest?.thumb }))]}>
      <header className="head">
        <div className="title"><h1>Projects</h1>{rows && <p className="dim">{rows.length} project{rows.length === 1 ? "" : "s"}, {videos} finished video{videos === 1 ? "" : "s"}</p>}</div>
        {!DEMO && <><button className="btn" disabled={!!busy} onClick={demo}>{busy === "Preparing the demo" ? busy : "Open demo"}</button>{add}</>}
      </header>
      {error && !dialog.current?.open && <p role="alert" className="card bad">{error}</p>}
      {!rows ? (error ? null : <div className="card"><Empty icon={Film}><p role="status">Loading</p></Empty></div>) : !last ? (
        <div className="card"><Empty icon={Film}><p>No projects yet.</p>{!DEMO && add}</Empty></div>
      ) : (
        <>
          <div className="grid g-side even">
            <section className="card hero resume" aria-label="Last project">
              <div className="stack" style={{ gap: 6, justifyItems: "start" }}>
                <span className="badge">Changed {timeAgo(last.updatedAt)}</span>
                <h2 style={{ fontSize: 26, lineHeight: 1.2, marginTop: 10 }}>{last.name}</h2>
                <p className="dim">{last.latest ? `Version ${last.latest.version}, ${last.latest.aspect}, ${fmtDur(last.latest.duration)}` : "Not cut yet"}</p>
                <Link className="btn" style={{ marginTop: 16 }} href={`/projects/${last.id}`}>Open the editor<ArrowRight size={16} aria-hidden /></Link>
              </div>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {last.latest?.thumb && <img src={last.latest.thumb} alt="" />}
            </section>
            <section className="card flush">
              <div className="card-head"><Chip icon={ListChecks}>Needs you</Chip><span className="meta">{waiting.length || ""}</span></div>
              {waiting.length ? (
                <ul className="list">
                  {waiting.slice(0, 4).map((w) => (
                    <li key={w.p.id + w.tab}><span className={`coin ${w.tone}`}><w.icon size={16} aria-hidden /></span><div className="grow"><div className="cut" style={{ fontWeight: 600 }}>{w.p.name}</div><div className="meta">{w.text}</div></div><Link className="btn sm" aria-label={`${w.go} ${w.p.name}`} href={`/projects/${w.p.id}`}>{w.go}</Link></li>
                  ))}
                </ul>
              ) : <Empty icon={Check}><p>Nothing is waiting.</p></Empty>}
            </section>
          </div>
          <section className="grid tiles" aria-label="All projects">
            {rows.map((p) => (
              <Link key={p.id} className="card project" href={`/projects/${p.id}`}>
                <span className="frame">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {p.latest?.thumb ? <img src={p.latest.thumb} alt="" /> : <Clapperboard size={28} aria-hidden />}
                  {p.latest && <span className="badge num">{fmtDur(p.latest.duration)}</span>}
                </span>
                <span className="about stack" style={{ gap: 8 }}>
                  <span><span className="cut" style={{ display: "block", fontSize: 16, fontWeight: 600, letterSpacing: "-0.02em" }}>{p.name}</span><span className="cut small dim" style={{ display: "block" }}>{p.brief || (p.mode === "edit" ? "From footage" : "From an idea")}</span></span>
                  <span className="row wrap" style={{ gap: 6 }}>
                    <span className="badge accent">{p.mode === "edit" ? <Film size={13} aria-hidden /> : <Lightbulb size={13} aria-hidden />}{p.mode === "edit" ? "Footage" : "Idea"}</span>
                    {p.latest ? <span className="badge">{p.versions} version{p.versions > 1 ? "s" : ""}</span> : <span className="badge warn">Not cut yet</span>}
                    <span className="meta push">{timeAgo(p.updatedAt)}</span>
                  </span>
                </span>
              </Link>
            ))}
          </section>
        </>
      )}
      {!DEMO && providers && (
        <section className="card">
          <div className="card-head"><Chip icon={Plug}>Services</Chip>{!providers.ffmpeg && <span className="badge bad">FFmpeg is not installed</span>}</div>
          <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 14 }}>
            {providers.status.map((s) => {
              const keys = [...new Set(s.options.filter((o) => !o.available && /_KEY/.test(o.needs ?? "")).map((o) => o.needs!))];
              return (
                <div key={s.kind} className="well">
                  <div className="meta">{KINDS[s.kind]}</div>
                  <div style={{ fontWeight: 600 }}>{s.active === "heuristic" ? "Built-in rules" : s.active}</div>
                  {keys.length > 0 && <div className="meta" style={{ marginTop: 6, overflowWrap: "anywhere" }}>{keys.join(", ")}</div>}
                </div>
              );
            })}
          </div>
        </section>
      )}
      {!DEMO && (
        <dialog ref={dialog} aria-label="New project" onClick={(e) => e.target === e.currentTarget && !busy && e.currentTarget.close()}>
          <form className="form" onSubmit={create}>
            <h2 style={{ fontSize: 22 }}>New project</h2>
            <Seg<Mode> label="Start from" value={mode} options={[["edit", <><Film size={14} aria-hidden />Footage</>], ["generate", <><Lightbulb size={14} aria-hidden />An idea</>]]} onChange={setMode} />
            {mode === "edit" && (
              <label className="well" style={{ display: "grid", justifyItems: "center", gap: 8, padding: 22, borderStyle: "dashed", borderColor: "var(--line2)", color: "var(--ink)" }}>
                <span className="coin accent"><Upload size={17} aria-hidden /></span>
                <span className="cut" style={{ maxWidth: "100%", fontWeight: 550 }}>{files.length ? files.map((f) => f.name).join(", ") : "Choose video"}</span>
                <input type="file" multiple accept="video/*,audio/*,image/png,image/jpeg,image/webp" className="sr" onChange={(e) => setFiles([...(e.target.files ?? [])])} />
              </label>
            )}
            <label>Name<input className="field" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></label>
            <label>{mode === "edit" ? "Brief" : "Idea"}<textarea className="field" rows={4} maxLength={4000} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder={mode === "edit" ? "30 seconds, open on the strongest line" : "Three habits that make remote teams faster"} /></label>
            {error && <p role="alert" className="bad small">{error}</p>}
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button type="button" className="btn" disabled={!!busy} onClick={() => dialog.current?.close()}>Cancel</button>
              <button className="btn go" disabled={!!busy || (mode === "edit" ? !files.length && !name.trim() : !brief.trim())}>{busy ?? "Create"}</button>
            </div>
          </form>
        </dialog>
      )}
    </Shell>
  );
}
