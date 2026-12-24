"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { ProviderStatus } from "@cutpilot/core";
import { Mark } from "@/components/Mark";
import { api, DEMO, fmtDur, post, resetDemo, timeAgo, upload } from "@/lib/client";

type Row = { id: string; name: string; mode: "edit" | "generate"; brief: string; updatedAt: number; latest: { version: number; thumb: string | null; aspect: string; duration: number | null } | null };
const KINDS = { LLM: "Planning", TTS: "Voice", STT: "Transcription", VISUALS: "Pictures" };

export default function Home() {
  const router = useRouter();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [providers, setProviders] = useState<{ status: ProviderStatus[]; ffmpeg: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"edit" | "generate">("edit");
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

  return (
    <>
      <header className="bar">
        <span className="mark"><Mark /> CutPilot</span>
        <span style={{ flex: 1 }} />
        <a className="chip link" href="https://github.com/sibrahimpa1/cutpilot" target="_blank" rel="noreferrer">{DEMO ? "Demo data" : "GitHub"}</a>
      </header>
      <main className="home" style={DEMO ? { gridTemplateColumns: "minmax(0, 1fr)" } : undefined}>
        <section>
          <div className="row"><h1 style={{ flex: 1 }}>Projects</h1>{DEMO ? <button className="btn" onClick={resetDemo}>Reset</button> : <button className="btn" disabled={!!busy} onClick={demo}>Open demo</button>}</div>
          {!rows ? <p className="dim" role="status" style={{ marginTop: 12 }}>{error ? "" : "Loading"}</p> : !rows.length ? <p className="dim" style={{ marginTop: 12 }}>No projects yet.</p> : (
            <ul className="list" style={{ marginTop: 8 }}>
              {rows.map((p) => (
                <li key={p.id}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {p.latest?.thumb ? <img className="still" style={{ width: 144, height: 81, objectFit: "contain" }} src={p.latest.thumb} alt="" /> : <span className="still" style={{ width: 144, height: 81 }} />}
                  <div className="grow">
                    <Link className="link cut" style={{ display: "block", fontWeight: 500 }} href={`/projects/${p.id}`}>{p.name}</Link>
                    <div className="small dim cut">{p.brief || (p.mode === "edit" ? "From footage" : "From an idea")}</div>
                  </div>
                  <div className="small dim when" style={{ whiteSpace: "nowrap" }}><span>{p.latest ? `v${p.latest.version}, ${p.latest.aspect}, ${fmtDur(p.latest.duration)}` : "Not cut yet"}</span><br /><span>{timeAgo(p.updatedAt)}</span></div>
                </li>
              ))}
            </ul>
          )}
        </section>
        {!DEMO && <aside style={{ display: "grid", gap: 32, alignContent: "start" }}>
          <form className="form" onSubmit={create}>
            <h1 style={{ minHeight: 32, lineHeight: "32px" }}>New project</h1>
            <fieldset className="row" style={{ gap: 20 }}>
              <legend className="sr">Start from</legend>
              <label className="row"><input type="radio" name="mode" checked={mode === "edit"} onChange={() => setMode("edit")} />Footage</label>
              <label className="row"><input type="radio" name="mode" checked={mode === "generate"} onChange={() => setMode("generate")} />An idea</label>
            </fieldset>
            {mode === "edit" && (
              <label className="btn" style={{ display: "inline-flex", color: "var(--ink)" }}>
                <span className="cut">{files.length ? files.map((f) => f.name).join(", ") : "Choose video"}</span>
                <input type="file" multiple accept="video/*,audio/*,image/png,image/jpeg,image/webp" className="sr" onChange={(e) => setFiles([...(e.target.files ?? [])])} />
              </label>
            )}
            <label>Name<input className="field" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></label>
            <label>{mode === "edit" ? "Brief" : "Idea"}<textarea className="field" rows={4} maxLength={4000} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder={mode === "edit" ? "30 seconds, open on the strongest line" : "Three habits that make remote teams faster"} /></label>
            <button className="btn go" disabled={!!busy || (mode === "edit" ? !files.length && !name.trim() : !brief.trim())}>{busy ?? "Create"}</button>
            {error && <p role="alert" className="bad small">{error}</p>}
          </form>
          {providers && (
            <section>
              <h2>Services</h2>
              <table>
                <tbody>
                  {providers.status.map((s) => (
                    <tr key={s.kind}><th scope="row">{KINDS[s.kind]}</th><td>{s.active === "heuristic" ? "Built-in rules" : s.active}<span className="dim" style={{ display: "block" }}>{s.options.filter((o) => !o.available && o.needs).map((o) => o.needs).filter((x, i, all) => /_KEY/.test(x!) && all.indexOf(x) === i).join(", ")}</span></td></tr>
                  ))}
                  {!providers.ffmpeg && <tr><th scope="row">FFmpeg</th><td className="bad">Not installed</td></tr>}
                </tbody>
              </table>
            </section>
          )}
        </aside>}
      </main>
    </>
  );
}
