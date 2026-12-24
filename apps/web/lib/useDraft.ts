"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Draft } from "@cutpilot/core";
import { applyOps, prepareTimeline, type EditContext, type RevisionOp, type Timeline, type Word } from "@cutpilot/core/edit";
import { api, ApiError, post } from "@/lib/client";
import type { ProjectState } from "./types";

export type DraftApi = {
  draft: Draft;
  timeline: Timeline;
  ctx: EditContext;
  edit: (ops: RevisionOp[], label?: string) => void;
  history: (to: "undo" | "redo" | number) => void;
  openVersion: (renderId: string) => void;
  /** Take over an edit another request returned. */
  adopt: (d: Draft) => void;
  canUndo: boolean;
  canRedo: boolean;
};

/**
 * The working edit in the browser. A change shows at once (the same code runs here and on the server) and is
 * then confirmed by the server. Changes are sent one after another, each on the revision the last one made.
 */
export function useDraft(state: ProjectState | null, say: (message: string) => void): DraftApi | null {
  const id = state?.project.id;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [ahead, setAhead] = useState<Timeline | null>(null);
  const latest = useRef<Draft | null>(null);
  const shown = useRef<Timeline | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const waiting = useRef(0);

  const adopt = useCallback((d: Draft) => {
    if (latest.current && d.rev < latest.current.rev) return;
    latest.current = d;
    setDraft(d);
    if (!waiting.current) {
      shown.current = d.timeline;
      setAhead(null);
    }
  }, []);

  useEffect(() => {
    // The same revision can arrive with framing the worker has filled in since.
    if (state?.draft && !waiting.current && JSON.stringify(state.draft) !== JSON.stringify(latest.current)) adopt(state.draft);
  }, [state, adopt]);

  // What was said in the recordings. It only changes when one is transcribed, so it is not part of the poll.
  const [words, setWords] = useState<Record<string, Word[]>>({});
  const heard = (state?.assets ?? []).filter((a) => a.transcript).map((a) => `${a.id}:${a.transcript!.words}`).join();
  useEffect(() => {
    let on = true;
    if (heard) api<Record<string, Word[]>>(`/api/projects/${id}/transcript`).then((w) => on && setWords(w), (e) => say(e.message));
    return () => void (on = false);
  }, [id, heard, say]);

  const files = JSON.stringify((state?.assets ?? []).map((a) => [a.id, { kind: a.kind, path: a.path, duration: a.duration }]));
  const brief = state?.project.brief;
  const ctx = useMemo<EditContext>(() => ({ brief, assets: Object.fromEntries((JSON.parse(files) as [string, { kind: "video" | "audio" | "image"; path: string; duration: number | null }][]).map(([k, a]) => [k, { ...a, words: words[k] }])) }), [files, words, brief]);

  const send = useCallback(
    (body: () => object) => {
      waiting.current++;
      queue.current = queue.current.then(async () => {
        let next: Draft | null = null;
        try {
          next = await post<Draft>(`/api/projects/${id}/draft`, { rev: latest.current!.rev, ...body() });
          if (next.notes?.length) say(next.notes[0]);
        } catch (e: any) {
          say(e.message);
          next = (e instanceof ApiError && e.data?.draft) || null;
        }
        waiting.current--;
        if (next) adopt(next);
        else if (!waiting.current) {
          shown.current = latest.current!.timeline;
          setAhead(null);
        }
      });
    },
    [id, say, adopt],
  );

  const edit = useCallback(
    (ops: RevisionOp[], label?: string) => {
      const r = applyOps(shown.current!, ops, ctx);
      shown.current = prepareTimeline(r.timeline);
      setAhead(shown.current);
      send(() => ({ ops, label }));
    },
    [ctx, send],
  );
  const history = useCallback((to: "undo" | "redo" | number) => send(() => ({ history: to })), [send]);
  const openVersion = useCallback((version: string) => send(() => ({ version })), [send]);

  if (!draft) return null;
  const last = draft.steps[draft.steps.length - 1]?.n ?? 0;
  return { draft, timeline: ahead ?? draft.timeline, ctx, edit, history, openVersion, adopt, canUndo: draft.steps[0]?.n < draft.pos, canRedo: draft.pos < last };
}
