"use client";

import { Scan } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { applyOps, checkTimeline, clipAt, clipStarts, placeCutaways, timelineDuration, titleSpot, type RevisionOp, type Timeline as Edit } from "@cutpilot/core/edit";
import { post } from "@/lib/client";
import { Playhead } from "@/lib/playhead";
import type { ProjectState } from "@/lib/types";
import type { DraftApi } from "@/lib/useDraft";
import { FitPane } from "./FitPane";
import { Changes, Checks, Media, Transcript } from "./Dock";
import { Inspector } from "./Inspector";
import { Timeline, type Selection } from "./Timeline";
import { Transport, Viewer } from "./Viewer";

type Pane = "transcript" | "media" | "changes" | "checks" | "details";

export function CutView({ state, d, say, refresh }: { state: ProjectState; d: DraftApi; say: (m: string) => void; refresh: () => void }) {
  const [playhead] = useState(() => new Playhead());
  const [pane, setPane] = useState<Pane>("transcript");
  const [selection, setSelection] = useState<Selection>(null);
  const [dragged, setDragged] = useState<Edit | null>(null);
  const [preview, setPreview] = useState<{ id: string; timeline: Edit; rev: number } | null>(null);
  const [safe, setSafe] = useState(false);
  const [fitting, setFitting] = useState(false);
  const dock = useRef<HTMLElement>(null);
  const base = d.timeline;
  // A preview belongs to the revision it was made on.
  const previewing = preview && preview.rev === d.draft.rev ? preview : null;
  const shown = dragged ?? previewing?.timeline ?? base;
  const findings = useMemo(() => checkTimeline(base), [base]);
  const proposals = state.proposals.length;

  useEffect(() => {
    if (!selection || selection.kind === "music") return;
    const there = selection.kind === "clip" ? base.clips : selection.kind === "title" ? base.titles : (base.cutaways ?? []);
    if (!there.some((x) => x.id === selection.id)) setSelection(null);
  }, [base, selection]);

  // An edit that got shorter must not leave the playhead behind its end.
  const total = timelineDuration(shown);
  useEffect(() => {
    if (playhead.time > total) playhead.seek(total);
  }, [playhead, total]);

  const split = () => {
    const at = clipAt(base, playhead.time);
    if (at) d.edit([{ op: "split_clip", id: at.clip.id, at: at.at }], `Split clip ${at.index + 1}`);
  };
  const remove = () => {
    if (!selection) return;
    const op: RevisionOp | null =
      selection.kind === "clip" ? { op: "delete_clips", ids: [selection.id] } : selection.kind === "title" ? { op: "remove_title", id: selection.id } : selection.kind === "cutaway" ? { op: "remove_cutaway", id: selection.id } : null;
    if (op) d.edit([op], selection.kind === "clip" ? `Removed clip ${base.clips.findIndex((c) => c.id === selection.id) + 1}` : undefined);
  };
  const addTitle = () => {
    const op: RevisionOp = { op: "add_title", text: "New title", ...titleSpot(base, playhead.time), position: "top" };
    const made = applyOps(base, [op], d.ctx).timeline.titles.find((x) => !base.titles.some((y) => y.id === x.id));
    d.edit([op]);
    if (made?.id) setSelection({ kind: "title", id: made.id });
  };
  /** Move the selection one place (clips) or a tenth of a second (titles, cutaways). */
  const nudge = (dir: 1 | -1) => {
    if (selection?.kind === "clip") {
      const i = base.clips.findIndex((c) => c.id === selection.id);
      if (i + dir < 0 || i + dir >= base.clips.length) return;
      d.edit([{ op: "place_clip", id: selection.id, before: base.clips[dir < 0 ? i - 1 : i + 2]?.id ?? null }], `Moved clip ${i + 1}`);
    } else if (selection?.kind === "title") {
      const x = base.titles.find((t) => t.id === selection.id)!;
      const start = Math.max(0, x.start + dir / 10);
      d.edit([{ op: "update_title", id: selection.id, start, end: start + x.end - x.start }]);
    } else if (selection?.kind === "cutaway") {
      const x = placeCutaways(base).find((k) => k.id === selection.id);
      const on = x && clipAt(base, Math.max(0, x.start + dir / 10));
      if (on) d.edit([{ op: "update_cutaway", id: selection.id, clip: on.clip.id, at: on.at }]);
    }
  };
  /** Trim the clip under the playhead up to the playhead. */
  const trimHere = (edge: "in" | "out") => {
    const x = clipAt(base, playhead.time);
    if (!x) return;
    d.edit([{ op: "trim_to", id: x.clip.id, in: edge === "in" ? x.at : x.clip.in, out: edge === "out" ? x.at : x.clip.out }], `Trimmed clip ${x.index + 1}`);
    if (edge === "in") playhead.seek(clipStarts(base)[x.index]);
  };

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    const el = e.target as HTMLElement;
    if (el.closest("input:not([type=range]):not([type=checkbox]), textarea, select")) return;
    const mod = e.metaKey || e.ctrlKey;
    const ownSpace = el.closest("button:not(.item), a, summary, input");
    const total = timelineDuration(shown);
    const cuts = clipStarts(shown);
    const k = e.key.toLowerCase();
    if (e.type === "keyup") {
      if (k === " " && !ownSpace) e.preventDefault(); // a focused clip must not also be clicked
      return;
    }
    if (mod && k === "z") e.shiftKey ? d.canRedo && d.history("redo") : d.canUndo && d.history("undo");
    else if (mod || e.altKey) return;
    else if (k === "escape" && fitting) setFitting(false);
    else if (k === " ") {
      if (ownSpace) return;
      if (!playhead.playing && playhead.time > total - 0.1) playhead.seek(0);
      playhead.play();
    } else if (el.closest("input")) return;
    else if (k === "arrowleft" || k === "arrowright") {
      playhead.play(false);
      playhead.seek(Math.min(total, playhead.time + (k === "arrowleft" ? -1 : 1) * (e.shiftKey ? 1 : 1 / 30)));
    } else if (k === "arrowup") playhead.seek(cuts.filter((c) => c < playhead.time - 0.05).pop() ?? 0);
    else if (k === "arrowdown") playhead.seek(cuts.find((c) => c > playhead.time + 0.02) ?? total);
    else if (k === "home") playhead.seek(0);
    else if (k === "end") playhead.seek(total);
    else if (previewing) return;
    else if (k === "s") split();
    else if (k === "q") trimHere("in");
    else if (k === "w") trimHere("out");
    else if (k === "[") nudge(-1);
    else if (k === "]") nudge(1);
    else if ((k === "delete" || k === "backspace") && selection) remove();
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const fn = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", fn);
    window.addEventListener("keyup", fn);
    return () => (window.removeEventListener("keydown", fn), window.removeEventListener("keyup", fn));
  }, []);

  async function cleanup() {
    try {
      const { proposal } = await post(`/api/projects/${state.project.id}/proposals`, { find: "cleanup" });
      if (!proposal) return say("No filler words or long pauses.");
      refresh();
      setPane("changes");
    } catch (e: any) {
      say(e.message);
    }
  }

  const fit = () => {
    setPreview(null);
    setFitting(!fitting);
    if (!fitting && dock.current && matchMedia("(max-width: 760px)").matches) requestAnimationFrame(() => dock.current?.scrollIntoView({ block: "start" }));
  };
  const serious = findings.filter((f) => f.level !== "note").length;
  const tab = (id: Pane, label: string, n?: number, narrow?: boolean) => (
    <button key={id} role="tab" id={`tab-${id}`} aria-selected={pane === id} aria-controls="pane" tabIndex={pane === id ? 0 : -1} className={narrow ? "only-narrow" : ""} onClick={() => setPane(id)}>
      {label}{n ? <span className="n">{n}</span> : null}
    </button>
  );
  const inspector = <Inspector state={state} d={d} selection={selection} onSelect={setSelection} onSplit={split} onRemove={remove} onTitle={addTitle} />;
  return (
    <div className="cutroom">
      <section className="card dock" aria-label="Edit panels" ref={dock}>
        {fitting ? <FitPane d={d} onClose={() => setFitting(false)} onPreview={(timeline) => setPreview(timeline && { id: "fit", timeline, rev: d.draft.rev })} /> : <>
        <div className="tabs"><div className="seg" role="tablist" aria-label="Edit panels" onKeyDown={(e) => {
          if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
          const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button")].filter((b) => b.offsetParent);
          const next = all[(all.indexOf(e.target as HTMLButtonElement) + (e.key === "ArrowRight" ? 1 : all.length - 1)) % all.length];
          next.click();
          next.focus();
          e.stopPropagation();
        }}>
          {tab("transcript", "Text")}
          {tab("media", "Media")}
          {tab("changes", "Changes", proposals)}
          {tab("checks", "Checks", serious)}
          {tab("details", "Look", 0, true)}
        </div></div>
        <div role="tabpanel" id="pane" className="pane" aria-labelledby={`tab-${pane}`}>
          {pane === "transcript" && <Transcript d={d} playhead={playhead} onCleanup={cleanup} busy={!!dragged} />}
          {pane === "media" && <Media state={state} d={d} playhead={playhead} onChanged={refresh} />}
          {pane === "changes" && <Changes state={state} d={d} playhead={playhead} preview={previewing?.id ?? null} onPreview={(p) => setPreview(p && { ...p, rev: d.draft.rev })} say={say} refresh={refresh} />}
          {pane === "checks" && <Checks findings={findings} d={d} playhead={playhead} aspect={base.aspect} />}
          {pane === "details" && <div className="body">{inspector}</div>}
        </div>
        </>}
      </section>
      <section className="card view" aria-label="Viewer">
        <Viewer timeline={shown} playhead={playhead} safe={safe} note={previewing ? (previewing.id === "fit" ? "Preview" : "Preview of suggested changes") : null} />
        <Transport timeline={shown} playhead={playhead}>
          <button className="btn sm bare" aria-pressed={safe} aria-label="Safe area" title="Safe area" onClick={() => setSafe(!safe)}><Scan size={16} aria-hidden /><span className="word">Safe area</span></button>
        </Transport>
      </section>
      <aside className="card info" aria-label="Details">{inspector}</aside>
      <Timeline
        timeline={previewing?.timeline ?? base}
        ctx={d.ctx}
        playhead={playhead}
        selection={selection}
        onSelect={setSelection}
        onEdit={d.edit}
        onDraft={setDragged}
        findings={previewing ? [] : findings}
        onUndo={d.canUndo ? () => d.history("undo") : undefined}
        onRedo={d.canRedo ? () => d.history("redo") : undefined}
        readOnly={!!previewing}
        onSplit={split}
        onRemove={remove}
        onFit={fit}
        fitting={fitting}
      />
    </div>
  );
}
