"use client";

import { timelineDuration, type Aspect } from "@cutpilot/core/edit";
import { Check, Clapperboard, Download, LayoutGrid, ScrollText, SquareSplitHorizontal, TriangleAlert, Workflow } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, DEMO, fmtDur, post } from "@/lib/client";
import type { ProjectState } from "@/lib/types";
import { useDraft } from "@/lib/useDraft";
import { CompareView } from "./CompareView";
import { CutView } from "./CutView";
import { ExportView } from "./ExportView";
import { LogView } from "./LogView";
import { Empty, Seg, Shell } from "./Shell";
import { StepsView } from "./StepsView";

const TABS = [["cut", "Editor", Clapperboard], ["workflow", "Steps", Workflow], ["compare", "Compare", SquareSplitHorizontal], ["export", "Export", Download], ["log", "Log", ScrollText]] as const;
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

  if (!state)
    return (
      <Shell label="Project" nav={[{ href: "/", label: "Projects", icon: LayoutGrid }]}>
        <div className="card" role="status">{error ? <Empty icon={TriangleAlert}><p className="bad">{error}</p><Link className="btn" href="/">All projects</Link></Empty> : <Empty icon={Clapperboard}><p>Opening project</p></Empty>}</div>
      </Shell>
    );
  const view: Tab = tab ?? (state.draft ? "cut" : "workflow");
  const empty = <div className="card"><Empty icon={Clapperboard}><p>There is no cut yet.</p><button className="btn go" onClick={() => go("workflow")}>Run the steps</button></Empty></div>;
  const t = d?.timeline;
  const ready = t && state.renders.find((r) => r.id === state.current[t.aspect]);
  return (
    <Shell
      label="Project"
      demo={DEMO || state.assets.some((a) => a.name === "interview.mp4")}
      nav={[{ href: "/", label: "Projects", icon: LayoutGrid }, ...TABS.map(([t, label, icon]) => ({ href: `?tab=${t}`, label, icon, current: view === t, onClick: () => go(t), count: t === "cut" ? state.proposals.length : 0 }))]}
    >
      <header className="head">
        <div className="title">
          <h1><Name id={id} name={state.project.name} onSaved={refresh} say={say} /></h1>
          <p className="row small dim">
            {t ? <span className="num">{t.clips.length} clips, {fmtDur(timelineDuration(t))}</span> : <span>Not cut yet</span>}
            {t && (ready ? <span className="badge good"><Check size={13} aria-hidden />Same as v{ready.version}</span> : <span className="badge warn">Not exported</span>)}
          </p>
        </div>
        {active ? (
          <div className="row small" role="status">
            <span className="cut" style={{ maxWidth: 180 }}>{active.status === "queued" ? (state.worker ? "Waiting" : "No worker is running") : active.message}</span>
            <progress value={active.progress} aria-label="Progress" style={{ width: 90 }} />
            <button className="btn sm" onClick={() => post(`/api/jobs/${active.id}/cancel`).then(refresh, (e) => say(e.message))}>Cancel</button>
          </div>
        ) : error ? <span className="badge bad" role="alert">{error}</span> : null}
        {view === "cut" && d && t && (
          <>
            <Seg<Aspect> label="Format" value={t.aspect} options={ASPECTS} onChange={(aspect) => d.edit([{ op: "set_aspect", aspect }])} />
            <button className="btn go" onClick={() => go("export")}><Download size={17} aria-hidden />Export</button>
          </>
        )}
        {view === "export" && state.renders.length > 1 && <button className="btn" onClick={() => go("compare")}><SquareSplitHorizontal size={17} aria-hidden />Compare</button>}
      </header>
      {view === "cut" && (d ? <CutView state={state} d={d} say={say} refresh={refresh} /> : empty)}
      {view === "workflow" && <StepsView state={state} step={step} onStep={(n) => go("workflow", n)} say={say} refresh={refresh} />}
      {view === "compare" && (state.renders.length > 1 ? <CompareView state={state} d={d} onOpen={(r) => (d?.openVersion(r), go("cut"))} /> : state.renders.length || d ? <div className="card"><Empty icon={SquareSplitHorizontal}><p>Two versions are needed to compare.</p><button className="btn go" onClick={() => go("export")}>Export</button></Empty></div> : empty)}
      {view === "export" && (d ? <ExportView state={state} d={d} say={say} refresh={refresh} onOpen={(r) => (d.openVersion(r), go("cut"))} /> : empty)}
      {view === "log" && <LogView state={state} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </Shell>
  );
}

const shape = (w: number, h: number) => <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden><rect x={7 - w / 2} y={7 - h / 2} width={w} height={h} rx="1.8" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>;
const ASPECTS: [Aspect, React.ReactNode][] = [["16:9", <>{shape(12, 7.5)}16:9</>], ["9:16", <>{shape(7.5, 12)}9:16</>], ["1:1", <>{shape(10, 10)}1:1</>]];

function Name({ id, name, onSaved, say }: { id: string; name: string; onSaved: () => void; say: (m: string) => void }) {
  const [v, setV] = useState(name);
  useEffect(() => setV(name), [name]);
  return (
    <input aria-label="Project name" value={v} maxLength={120} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      onBlur={() => (v.trim() && v !== name ? api(`/api/projects/${id}`, { method: "PATCH", json: { name: v.trim() } }).then(onSaved, (e) => say(e.message)) : setV(name))} />
  );
}
