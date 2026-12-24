"use client";

import { ArrowUp, Captions, Check, CircleAlert, Eraser, Info, Music, Plus, Scissors, Sparkles, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Draft } from "@cutpilot/core";
import { applyOps, checkTimeline, clipStarts, itemStates, timelineDuration, type Finding, type RevisionOp, type Timeline } from "@cutpilot/core/edit";
import { DEMO, fileUrl, fmtDur, post, tc, thumbUrl, timeAgo, upload } from "@/lib/client";
import { usePlayhead, type Playhead } from "@/lib/playhead";
import type { ProjectState } from "@/lib/types";
import type { DraftApi } from "@/lib/useDraft";
import { Empty } from "./Shell";
import { cutawayAt } from "./Timeline";

/* ------------------------------ transcript ------------------------------ */

const FILLER = /^(um+|uh+|erm|er|ah|hm+)[.,]?$/i;

export function Transcript({ d, playhead, onCleanup, busy }: { d: DraftApi; playhead: Playhead; onCleanup: () => void; busy: boolean }) {
  const t = d.timeline;
  const words = useMemo(() => {
    const starts = clipStarts(t);
    return t.clips.flatMap((c, ci) => c.words.filter((w) => w.end > c.in && w.start < c.out).map((w) => ({ ci, clip: c.id, from: w.start, to: w.end, text: w.text.trim(), at: starts[ci] + Math.max(0, w.start - c.in) })));
  }, [t]);
  const [sel, setSel] = useState<{ a: number; b: number } | null>(null);
  const [fixing, setFixing] = useState<string | null>(null);
  const dragging = useRef(false);
  const now = usePlayhead(playhead, (p) => {
    let i = -1;
    for (let k = 0; k < words.length && words[k].at <= p.time + 0.02; k++) i = k;
    return i;
  });
  const [lo, hi] = sel ? [Math.min(sel.a, sel.b), Math.min(words.length - 1, Math.max(sel.a, sel.b))] : [-1, -1];
  const chosen = sel ? words.slice(lo, hi + 1) : [];

  useEffect(() => {
    const up = () => void (dragging.current = false);
    window.addEventListener("pointerup", up);
    return () => window.removeEventListener("pointerup", up);
  }, []);
  useEffect(() => setSel(null), [d.draft.rev]);

  function cut() {
    if (!chosen.length) return;
    // One cut per clip, reaching to the next kept word so no half breath stays behind.
    const ops: RevisionOp[] = [];
    for (const id of new Set(chosen.map((w) => w.clip))) {
      const mine = chosen.filter((w) => w.clip === id);
      const clip = t.clips.find((c) => c.id === id)!;
      const all = words.filter((w) => w.clip === id);
      const next = all[all.indexOf(mine[mine.length - 1]) + 1];
      const first = mine[0] === all[0];
      ops.push({ op: "cut_range", clip: id, from: first ? clip.in : mine[0].from, to: next ? next.from : clip.out });
    }
    d.edit(ops, `Cut "${chosen.map((w) => w.text).join(" ").slice(0, 60)}"`);
    setSel(null);
  }

  function key(e: React.KeyboardEvent) {
    const cur = sel?.b ?? Math.max(0, now);
    const go = (i: number) => {
      const b = Math.max(0, Math.min(words.length - 1, i));
      setSel({ a: e.shiftKey && sel ? sel.a : b, b });
      playhead.play(false);
      playhead.seek(words[b].at + 0.01);
      document.getElementById(`w${b}`)?.scrollIntoView({ block: "nearest" });
    };
    if (e.key === "ArrowRight") go(cur + 1);
    else if (e.key === "ArrowLeft") go(cur - 1);
    else if (e.key === "Delete" || e.key === "Backspace") cut();
    else if (e.key === "Escape") setSel(null);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  if (!words.length) return <div className="body"><Empty icon={Captions}><p>No speech in this edit.</p></Empty></div>;
  const fillers = words.filter((w) => FILLER.test(w.text)).length;
  return (
    <>
      <div
        className="body says"
        role="listbox"
        aria-label="Transcript"
        aria-multiselectable
        aria-activedescendant={sel ? `w${sel.b}` : undefined}
        tabIndex={0}
        onKeyDown={key}
      >
        {t.clips.map((c, ci) => (
          <section key={c.id} role="group" aria-label={`Clip ${ci + 1}`} className={words[now]?.ci === ci ? "live" : ""}>
            <span className="no" aria-hidden>{ci + 1}</span>
            <div>
            {words.map((w, i) =>
              w.ci !== ci ? null : (
                <span
                  key={i}
                  id={`w${i}`}
                  role="option"
                  aria-selected={i >= lo && i <= hi}
                  className={`w${i >= lo && i <= hi ? " sel" : ""}${i === now ? " now" : ""}${FILLER.test(w.text) ? " fill" : ""}`}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    dragging.current = e.pointerType === "mouse";
                    if (e.shiftKey && sel) setSel({ a: sel.a, b: i });
                    else if (e.pointerType !== "mouse" && sel && sel.a === sel.b && sel.a !== i) setSel({ a: sel.a, b: i }); // touch: first word, last word
                    else setSel({ a: i, b: i });
                    playhead.play(false);
                    playhead.seek(w.at + 0.01);
                  }}
                  onPointerEnter={() => dragging.current && setSel((s) => (s ? { a: s.a, b: i } : s))}
                >
                  {w.text}{" "}
                </span>
              ),
            )}
            </div>
          </section>
        ))}
      </div>
      <div className="foot">
        {fixing != null ? (
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              d.edit([{ op: "replace_caption_text", find: chosen.map((w) => w.text).join(" "), replace: fixing.trim() }]);
              setFixing(null);
            }}
          >
            <input className="field" aria-label="Caption text" autoFocus value={fixing} onChange={(e) => setFixing(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setFixing(null)} />
            <button className="btn go">Save</button>
          </form>
        ) : (
          <div className="row" style={{ gap: 6 }}>
            <button className="btn sm" disabled={!chosen.length} onClick={cut} title="Delete"><Scissors size={15} aria-hidden />Cut {chosen.length > 1 ? `${chosen.length} words` : "word"}</button>
            <button className="btn sm" disabled={!chosen.length || chosen.length > 8} onClick={() => setFixing(chosen.map((w) => w.text).join(" "))}>Fix caption</button>
            <button className="btn sm push" disabled={busy} onClick={onCleanup} title={fillers ? `${fillers} filler${fillers > 1 ? "s" : ""} found` : undefined}><Eraser size={15} aria-hidden />Clean up</button>
          </div>
        )}
      </div>
    </>
  );
}

/* -------------------------------- media --------------------------------- */

export function Dropzone({ projectId, onDone, children }: { projectId: string; onDone: () => void; children?: React.ReactNode }) {
  const [files, setFiles] = useState<{ name: string; p: number; error?: string }[]>([]);
  const [over, setOver] = useState(false);
  const add = (list: FileList | null) =>
    [...(list ?? [])].forEach((f) => {
      const set = (x: object) => setFiles((all) => all.map((y) => (y.name === f.name ? { ...y, ...x } : y)));
      setFiles((all) => [...all.filter((y) => y.name !== f.name), { name: f.name, p: 0 }]);
      upload(projectId, f, (p) => set({ p })).then(
        () => (setFiles((all) => all.filter((y) => y.name !== f.name)), onDone()),
        (e) => set({ error: e.message }),
      );
    });
  return (
    <div onDragOver={(e) => (e.preventDefault(), setOver(!DEMO))} onDragLeave={() => setOver(false)} onDrop={(e) => (e.preventDefault(), setOver(false), DEMO || add(e.dataTransfer.files))} style={over ? { outline: "2px dashed var(--a2)", outlineOffset: 4, borderRadius: 14 } : undefined}>
      {children}
      {!DEMO && <label className="btn" style={{ width: "100%" }}>
        <Plus size={16} aria-hidden />Add files
        <input type="file" multiple accept="video/*,audio/*,image/png,image/jpeg,image/webp" className="sr" onChange={(e) => (add(e.target.files), (e.target.value = ""))} />
      </label>}
      {files.map((f) => (
        <div key={f.name} className="small" style={{ marginTop: 8 }} role={f.error ? "alert" : undefined}>
          <div className="row"><span className="cut" style={{ flex: 1 }}>{f.name}</span><span className={f.error ? "" : "dim"}>{f.error ? "" : f.p < 1 ? `${Math.round(f.p * 100)}%` : "Checking"}</span></div>
          {f.error ? <p className="bad">{f.error}</p> : <progress value={f.p} aria-label={`Uploading ${f.name}`} />}
        </div>
      ))}
    </div>
  );
}

export function Media({ state, d, playhead, onChanged }: { state: ProjectState; d: DraftApi | null; playhead: Playhead; onChanged: () => void }) {
  return (
    <div className="body">
      <Dropzone projectId={state.project.id} onDone={onChanged}>
        <ul className="wells" style={{ marginBottom: 12 }}>
          {state.assets.map((a) => (
            <li key={a.id}>
              {a.kind === "audio" ? <span className="still"><Music size={18} aria-hidden /></span> : (
                // eslint-disable-next-line @next/next/no-img-element
                <img className="still" style={{ width: 96, height: 56 }} alt="" src={a.kind === "video" ? thumbUrl(a.path, 1) : fileUrl(a.path)} />
              )}
              <div className="grow">
                <div className="cut small" style={{ fontWeight: 600 }}>{a.name}</div>
                <div className="meta num">{a.duration ? fmtDur(a.duration) : `${a.width}×${a.height}`}</div>
                {d && a.kind !== "audio" && (
                  <div className="row small" style={{ gap: 14, marginTop: 3 }}>
                    <button className="link" onClick={() => {
                      const at = cutawayAt(d.timeline, playhead.time);
                      if (at) d.edit([{ op: "add_cutaway", assetId: a.id, in: 0, out: Math.min(3, a.duration ?? 3), ...at }], `Cutaway ${a.name}`);
                    }}>Cutaway here</button>
                    <button className="link" onClick={() => d.edit([{ op: "insert_range", assetId: a.id, from: 0, to: Math.min(a.duration ?? 4, a.kind === "image" ? 4 : 10), before: null }], `Added ${a.name}`)}>Add at end</button>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      </Dropzone>
    </div>
  );
}

/* ------------------------------- changes -------------------------------- */

export function Changes(props: {
  state: ProjectState;
  d: DraftApi;
  playhead: Playhead;
  preview: string | null;
  onPreview: (p: { id: string; timeline: Timeline } | null) => void;
  say: (m: string) => void;
  refresh: () => void;
}) {
  const { state, d } = props;
  const id = state.project.id;
  const [text, setText] = useState("");
  const [off, setOff] = useState<Record<string, boolean>>({});
  const asking = state.jobs.find((j) => j.type === "propose" && (j.status === "queued" || j.status === "running"));
  const lastAsk = state.jobs.find((j) => j.type === "propose");

  async function ask(e: React.FormEvent) {
    e.preventDefault();
    const instruction = text.trim();
    if (!instruction || asking) return;
    try {
      await post(`/api/projects/${id}/proposals`, { instruction });
      setText("");
      props.refresh();
    } catch (err: any) {
      props.say(err.message);
    }
  }
  return (
    <>
      <div className="body">
        {asking && <p className="well row small" role="status" style={{ marginBottom: 12 }}><span className="coin accent"><Sparkles size={16} aria-hidden /></span>Planning "{asking.payload.instruction}"</p>}
        {!asking && lastAsk?.status === "error" && Date.now() - (lastAsk.finishedAt ?? 0) < 120_000 && <p className="well row small bad" role="alert" style={{ marginBottom: 12 }}>{lastAsk.error}</p>}
        {state.proposals.map((p) => {
          const open = p.items.filter((i) => !p.applied.includes(i.id));
          const states = itemStates(d.timeline, open, d.ctx);
          const on = open.filter((i, k) => states[k].state !== "gone" && (off[p.id + i.id] ?? states[k].state === "changed") === false);
          const previewing = props.preview === p.id;
          const show = (items: typeof on) => props.onPreview(items.length ? { id: p.id, timeline: applyOps(d.timeline, items.flatMap((i) => i.ops), d.ctx).timeline } : null);
          return (
            <section key={p.id} className="well" style={{ marginBottom: 14 }} aria-label={p.request}>
              <div className="row" style={{ alignItems: "flex-start" }}><span className="coin accent"><Sparkles size={16} aria-hidden /></span><h3 style={{ paddingTop: 6 }}>{p.request}</h3></div>
              {p.note && <p className="meta" style={{ marginTop: 6 }}>{p.note}</p>}
              <ul className="list">
                {open.map((i, k) => {
                  const s = states[k];
                  return (
                    <li key={i.id} style={{ alignItems: "flex-start" }}>
                      <input type="checkbox" style={{ marginTop: 2 }} aria-label={i.label} disabled={s.state === "gone"} checked={on.includes(i)}
                        onChange={(e) => {
                          setOff({ ...off, [p.id + i.id]: !e.target.checked });
                          if (previewing) show(open.filter((x) => (x === i ? e.target.checked : on.includes(x))));
                        }} />
                      <span className="grow small">
                        <span className={s.state === "gone" ? "dim" : ""}>{i.label}</span>
                        {s.state !== "ready" && <span className={`${s.state === "changed" ? "warn" : "dim"}`} style={{ display: "block" }}>{s.message}</span>}
                      </span>
                      {i.at != null && <button className="badge num" aria-label={`Go to ${tc(i.at)}`} onClick={() => (props.onPreview(null), props.playhead.seek(Math.max(0, i.at! - 0.5)))}>{tc(i.at).slice(0, -3)}</button>}
                    </li>
                  );
                })}
              </ul>
              <div className="row" style={{ marginTop: 8 }}>
                <button className="btn sm go" disabled={!on.length} onClick={async () => {
                  props.onPreview(null);
                  try {
                    d.adopt(await post<Draft>(`/api/projects/${id}/proposals/${p.id}`, { action: "apply", rev: d.draft.rev, items: on.map((i) => i.id) }));
                    props.refresh();
                  } catch (e: any) {
                    if (e.data?.draft) d.adopt(e.data.draft);
                    props.say(e.message);
                  }
                }}>Apply {on.length}</button>
                <button className="btn sm" aria-pressed={previewing} disabled={!on.length} onClick={() => (previewing ? props.onPreview(null) : show(on))}>Preview</button>
                <button className="btn sm bare" onClick={async () => {
                  props.onPreview(null);
                  await post(`/api/projects/${id}/proposals/${p.id}`, { action: "dismiss" }).catch((e) => props.say(e.message));
                  props.refresh();
                }}>Dismiss</button>
              </div>
            </section>
          );
        })}
        <h3 style={{ margin: "4px 0 6px" }}>History</h3>
        <ol className="list trail" reversed>
          {[...d.draft.steps].reverse().map((s) => (
            <li key={s.n} aria-current={s.n === d.draft.pos ? "step" : undefined} style={{ opacity: s.n > d.draft.pos ? 0.7 : 1 }}>
              <span className="grow small">{s.label}</span>
              {s.n === d.draft.pos ? <span className="badge accent">Current</span> : <button className="link small" aria-label={`Go to: ${s.label}`} title={timeAgo(s.ts)} onClick={() => d.history(s.n)}>Go here</button>}
            </li>
          ))}
        </ol>
      </div>
      <form className="foot row" style={{ gap: 8 }} onSubmit={ask}>
        <input className="field" aria-label="Ask for a change" placeholder="Remove the second clip" value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} />
        <button className="btn go icon" aria-label="Send" disabled={!text.trim() || !!asking}><ArrowUp size={18} /></button>
      </form>
    </>
  );
}

/* -------------------------------- checks -------------------------------- */

const LEVELS = { problem: [CircleAlert, "bad"], warning: [TriangleAlert, "warn"], note: [Info, ""] } as const;

export function FindingRow({ f, onGo, onFix }: { f: Finding; onGo?: (t: number) => void; onFix?: (f: Finding) => void }) {
  const [Icon, tone] = LEVELS[f.level];
  return (
    <li style={{ alignItems: "flex-start" }}>
      <span className={`coin ${tone}`} role="img" aria-label={f.level}><Icon size={16} aria-hidden /></span>
      <span className="grow small">{f.message}{f.fix && onFix && <button className="link" style={{ display: "block", marginTop: 4 }} onClick={() => onFix(f)}>{f.fix.label}</button>}</span>
      {f.at != null && onGo && <button className="badge num" aria-label={`Go to ${tc(f.at)}`} onClick={() => onGo(f.at!)}>{tc(f.at).slice(0, -3)}</button>}
    </li>
  );
}

export function Checks({ findings, d, playhead, aspect }: { findings: Finding[]; d: DraftApi; playhead: Playhead; aspect: string }) {
  const fixable = findings.filter((f) => f.fix && f.rule !== "captions-off");
  return (
    <div className="body">
      {!findings.length ? <Empty icon={Check}><p>Nothing to fix in the {aspect} edit, {fmtDur(timelineDuration(d.timeline))}.</p></Empty> : (
        <ul className="wells">{findings.map((f) => <FindingRow key={f.id} f={f} onGo={(t) => playhead.seek(t)} onFix={(x) => d.edit(x.fix!.ops, x.fix!.label)} />)}</ul>
      )}
      {fixable.length > 1 && (
        <button className="btn go" style={{ marginTop: 14, width: "100%" }} onClick={() => {
          // One at a time against the edit as it becomes: a fix can make the next one unnecessary.
          let t = d.timeline;
          const ops: RevisionOp[] = [];
          for (let i = 0; i < 100; i++) {
            const f = checkTimeline(t).find((x) => x.fix && x.rule !== "captions-off")?.fix;
            if (!f) break;
            ops.push(...f.ops);
            const next = applyOps(t, f.ops, d.ctx).timeline;
            if (JSON.stringify(next) === JSON.stringify(t)) break;
            t = next;
          }
          if (ops.length) d.edit(ops, "Fixed the checks");
        }}>Fix all {fixable.length}</button>
      )}
    </div>
  );
}
