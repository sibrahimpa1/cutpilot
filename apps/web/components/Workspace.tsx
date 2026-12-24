"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, DEMO, post, resetDemo } from "@/lib/client";
import type { ProjectState } from "@/lib/types";
import { useDraft } from "@/lib/useDraft";
import { CompareView } from "./CompareView";
import { CutView } from "./CutView";
import { ExportView } from "./ExportView";
import { LogView } from "./LogView";
import { Mark } from "./Mark";
import { StepsView } from "./StepsView";

const TABS = [["cut", "Cut"], ["workflow", "Steps"], ["compare", "Compare"], ["export", "Export"], ["log", "Log"]] as const;
type Tab = (typeof TABS)[number][0];

export function Workspace({ id }: { id: string }) {
  const [state, setState] = useState<ProjectState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const say = useCallback((m: string) => {
    clearTimeout(timer.current);
    setToast(m);
    timer.current = setTimeout(() => setToast(null), 5000);
  }, []);

  // Links look like /projects/:id?tab=workflow&node=select_moments. "editor" is the old name of the cut room.
  const read = useCallback(() => {
    const q = new URLSearchParams(window.location.search);
    const t = q.get("tab") === "editor" ? "cut" : q.get("tab");
    setTab(TABS.find(([x]) => x === t)?.[0] ?? (q.get("node") ? "workflow" : null));
    setStep(q.get("node"));
  }, []);
  useEffect(() => {
    read();
    window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, [read]);
  const go = useCallback((t: Tab, node?: string | null) => {
    window.history.pushState(null, "", `?tab=${t}${node ? `&node=${node}` : ""}`);
    setTab(t);
    setStep(node ?? null);
  }, []);

  const refresh = useCallback(async () => {
    try {
      setState(await api<ProjectState>(`/api/projects/${id}/state`));
      setError(null);
    } catch (e: any) {
      setError(e.message);
    }
  }, [id]);
  const active = state?.jobs.find((j) => j.status === "running") ?? state?.jobs.find((j) => j.status === "queued");
  useEffect(() => {
    refresh();
    const t = setInterval(() => document.visibilityState === "visible" && refresh(), active ? 900 : 3000);
    return () => clearInterval(t);
  }, [refresh, !!active]); // eslint-disable-line react-hooks/exhaustive-deps

  const d = useDraft(state, say);

  // The first cut opens itself. After that nobody is moved away from what they are doing.
  const had = useRef<boolean | null>(null);
  useEffect(() => {
    if (!state) return;
    if (had.current === false && state.draft) go("cut");
    had.current = !!state.draft;
  }, [state, go]);

  // Say how a job ended, once.
  const running = useRef(new Set<string>());
  useEffect(() => {
    for (const j of state?.jobs ?? []) {
      if (j.status === "queued" || j.status === "running") running.current.add(j.id);
      else if (running.current.delete(j.id) && j.type !== "propose" && j.type !== "frame") say(j.status === "error" ? (j.error ?? "Failed") : (j.message ?? "Done"));
    }
  }, [state, say]);

  if (!state) return <main className="page" role="status">{error ? <><p className="bad">{error}</p><Link className="link" href="/">All projects</Link></> : <span className="dim">Opening project</span>}</main>;
  const view: Tab = tab ?? (state.draft ? "cut" : "workflow");
  const empty = <div className="page"><p>There is no cut yet. <button className="link" onClick={() => go("workflow")}>Run the steps</button></p></div>;
  return (
    <div className="room">
      <header className="bar">
        <div className="row side">
          <Link href="/" className="mark" aria-label="All projects" title="All projects"><Mark /></Link>
          <Name id={id} name={state.project.name} onSaved={refresh} say={say} />
        </div>
        <nav aria-label="Project">
          {TABS.map(([t, label]) => (
            <a key={t} href={`?tab=${t}`} aria-current={view === t ? "page" : undefined} onClick={(e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); go(t); }}>{label}</a>
          ))}
        </nav>
        <div className="row side end">
        {active ? (
          <div className="job" role="status">
            <span className="cut">{active.status === "queued" ? (state.worker ? "Waiting" : "No worker is running") : active.message}</span>
            <progress value={active.progress} aria-label="Progress" />
            <button className="link" onClick={() => post(`/api/jobs/${active.id}/cancel`).then(refresh, (e) => say(e.message))}>Cancel</button>
          </div>
        ) : error ? <span className="small bad" role="alert">{error}</span> : null}
        <Demo state={state} />
        </div>
      </header>
      {view === "cut" && (d ? <CutView state={state} d={d} say={say} refresh={refresh} /> : empty)}
      {view === "workflow" && <StepsView state={state} step={step} onStep={(n) => go("workflow", n)} say={say} refresh={refresh} />}
      {view === "compare" && (state.renders.length ? <CompareView state={state} d={d} onOpen={(r) => (d?.openVersion(r), go("cut"))} /> : empty)}
      {view === "export" && (d ? <ExportView state={state} d={d} say={say} refresh={refresh} onCompare={() => go("compare")} onOpen={(r) => (d.openVersion(r), go("cut"))} /> : empty)}
      {view === "log" && <LogView state={state} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

function Demo({ state }: { state: ProjectState }) {
  if (!DEMO && !state.assets.some((a) => a.name === "interview.mp4")) return null;
  return <>{DEMO && <button className="chip link" onClick={resetDemo}>Reset</button>}<a className="chip link" href="https://github.com/sibrahimpa1/cutpilot" target="_blank" rel="noreferrer" title="Source on GitHub">Demo data</a></>;
}

function Name({ id, name, onSaved, say }: { id: string; name: string; onSaved: () => void; say: (m: string) => void }) {
  const [v, setV] = useState(name);
  useEffect(() => setV(name), [name]);
  return (
    <input className="name cut" aria-label="Project name" value={v} maxLength={120} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      onBlur={() => (v.trim() && v !== name ? api(`/api/projects/${id}`, { method: "PATCH", json: { name: v.trim() } }).then(onSaved, (e) => say(e.message)) : setV(name))} />
  );
}
