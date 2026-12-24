import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { addAsset, addRender, claimNextJob, createProject, enqueueJob, getJob, resetDbForTests, retryJob, updateJob } from "../src/db";
import { addProposal, adoptRender, applyProposal, dismissProposal, editDraft, fillFraming, getDraft, getProposal, listProposals, moveInHistory, openVersion, proposeCleanup, StaleDraftError } from "../src/draft";
import { bindPlan } from "../src/edit/plan";
import { propose } from "../src/runner";
import { resolveProviders } from "../src/providers";
import type { Timeline } from "../src/types";
import { clip, timeline, words } from "./helpers";

let id: string;
const version = (n: number, t: Timeline, project = id) =>
  addRender({ id: `${project}-v${n}`, projectId: project, version: n, label: `v${n}`, mode: "edit", timeline: t, path: "/x.mp4", thumb: null, duration: 1, width: 1, height: 1, sizeBytes: 1, renderMs: 1, jobId: null, timelineHash: null });
const base = () => timeline([clip("c1", 0, 4, words("one two um three")), clip("c2", 0, 4), clip("c3", 0, 4)]);
const ids = () => getDraft(id)!.timeline.clips.map((c) => c.id);

beforeEach(() => {
  resetDbForTests(path.join(mkdtempSync(path.join(os.tmpdir(), "cutpilot-draft-")), "t.db"));
  id = createProject({ name: "p", mode: "edit" }).id;
});

describe("working edit", () => {
  it("starts from the latest version", () => {
    expect(getDraft(id)).toBeNull();
    version(1, base());
    expect(getDraft(id)).toMatchObject({ rev: 1, pos: 0 });
  });

  it("undoes, redoes and drops the redo branch on a new edit", () => {
    version(1, base());
    let d = editDraft(id, 1, [{ op: "delete_clips", ids: ["c1"] }]);
    d = editDraft(id, d.rev, [{ op: "delete_clips", ids: ["c2"] }]);
    expect(ids()).toEqual(["c3"]);
    d = moveInHistory(id, d.rev, "undo");
    expect(ids()).toEqual(["c2", "c3"]);
    d = moveInHistory(id, d.rev, "redo");
    d = moveInHistory(id, d.rev, 1);
    d = editDraft(id, d.rev, [{ op: "set_title", text: "New" }]);
    expect(d.steps.map((s) => s.label)).toEqual(["Version 1", "Removed a clip", 'Title: "New"']);
    expect(() => moveInHistory(id, d.rev, "redo")).toThrow(/Nothing to redo/);
    expect(() => moveInHistory(id, moveInHistory(id, d.rev, 0).rev, "undo")).toThrow(/Nothing to undo/);
  });

  it("refuses a change made on an outdated edit and hands back the current one", () => {
    version(1, base());
    editDraft(id, 1, [{ op: "delete_clips", ids: ["c1"] }]);
    const late = () => editDraft(id, 1, [{ op: "delete_clips", ids: ["c2"] }]);
    expect(late).toThrow(StaleDraftError);
    try {
      late();
    } catch (e: any) {
      expect(e.status).toBe(409);
      expect(e.draft.timeline.clips).toHaveLength(2);
    }
    expect(ids()).toEqual(["c2", "c3"]);
  });

  it("adds no step when nothing changes, and says why", () => {
    version(1, base());
    const d = editDraft(id, 1, [{ op: "delete_clips", ids: ["nope"] }]);
    expect(d).toMatchObject({ rev: 1, pos: 0, notes: [expect.stringMatching(/no longer/)] });
  });

  it("only uses media of the same project", () => {
    version(1, base());
    const other = createProject({ name: "other", mode: "edit" }).id;
    const a = addAsset({ projectId: other, kind: "video", name: "x", path: "/secret.mp4", duration: 9, width: 1, height: 1, hasAudio: true });
    expect(editDraft(id, 1, [{ op: "insert_range", assetId: a.id, from: 0, to: 3, before: null }]).notes![0]).toMatch(/not in this project/);
    version(1, base(), other);
    expect(() => openVersion(id, 1, `${other}-v1`)).toThrow(/not found in this project/);
  });

  it("takes over a workflow run without losing the edits before it", () => {
    version(1, base());
    const d = editDraft(id, 1, [{ op: "delete_clips", ids: ["c1"] }]);
    version(2, timeline([clip("n", 0, 9)]));
    adoptRender(id, `${id}-v2`, "Workflow run, version 2");
    expect(ids()).toEqual(["n"]);
    moveInHistory(id, d.rev + 1, "undo");
    expect(ids()).toEqual(["c2", "c3"]);
  });

  it("stores tracked framing without an undo step, and only on clips that did not move", () => {
    version(1, { ...base(), aspect: "9:16" });
    const tracked = structuredClone(getDraft(id)!.timeline);
    for (const c of tracked.clips) c.crop = [{ t: 0, cx: 0.4 }];
    const d = editDraft(id, 1, [{ op: "trim_to", id: "c2", in: 1, out: 4 }]);
    expect(fillFraming(id, tracked)).toBe(true);
    const now = getDraft(id)!;
    expect(now.timeline.clips.map((c) => !!c.crop)).toEqual([true, false, true]);
    // It must not make the next change of somebody who is editing right now look stale.
    expect([now.pos, now.rev]).toEqual([d.pos, d.rev]);
    expect(editDraft(id, d.rev, [{ op: "set_caption_style", style: "off" }]).rev).toBe(d.rev + 1);
  });
});

describe("suggestions", () => {
  const add = () => addProposal({ projectId: id, request: "shorter", planner: "rules", note: null, items: bindPlan(base(), [{ op: "remove_clip", index: 0 }, { op: "remove_clip", index: 0 }]).items });

  it("changes nothing until accepted; part of it can be accepted as one undo step", () => {
    version(1, base());
    const p = add();
    expect(ids()).toHaveLength(3);
    const d = applyProposal(id, p.id, 1, ["i2"]);
    expect(ids()).toEqual(["c1", "c3"]);
    expect(d.pos).toBe(1);
    expect(getProposal(id, p.id)).toMatchObject({ status: "open", applied: ["i2"] });
    applyProposal(id, p.id, d.rev);
    expect(ids()).toEqual(["c3"]);
    expect(getProposal(id, p.id)!.status).toBe("applied");
    expect(() => applyProposal(id, p.id, d.rev + 1)).toThrow(/already handled/);
  });

  it("refuses all of it if one chosen item no longer applies", () => {
    version(1, base());
    const p = add();
    const d = editDraft(id, 1, [{ op: "delete_clips", ids: ["c1"] }]);
    expect(() => applyProposal(id, p.id, 1)).toThrow(StaleDraftError);
    expect(() => applyProposal(id, p.id, d.rev)).toThrow(/no longer applies/);
    expect(ids()).toEqual(["c2", "c3"]);
    expect(getProposal(id, p.id)!.applied).toEqual([]);
  });

  it("belongs to one project and can be dismissed once", () => {
    version(1, base());
    const p = add();
    const other = createProject({ name: "o", mode: "edit" }).id;
    expect(() => dismissProposal(other, p.id)).toThrow();
    dismissProposal(id, p.id);
    expect(() => dismissProposal(id, p.id)).toThrow(/already handled/);
  });

  it("plans from a sentence, once per job", async () => {
    version(1, base());
    process.env.LLM_PROVIDER = "heuristic";
    const go = () => propose(id, "remove the second clip and cut the ums", resolveProviders(), () => {}, "job1");
    const p = await go();
    expect(p.items.map((i) => i.label)).toEqual(["Remove clip 2 (0:04)", 'Cut "um"']);
    expect((await go()).id).toBe(p.id);
    expect(listProposals(id)).toHaveLength(1);
    expect(ids()).toHaveLength(3);
  });
});

it("retries only what failed or was cancelled", () => {
  const j = enqueueJob(id, "render", { aspect: "1:1" });
  expect(() => retryJob(j.id)).toThrow(/Only a failed/);
  updateJob(claimNextJob()!.id, { status: "error", error: "disk full" });
  const again = retryJob(j.id);
  expect(again).toMatchObject({ status: "queued", type: "render", payload: { aspect: "1:1" } });
  expect(getJob(j.id)!.status).toBe("error");
});

it("retries once when the button is pressed twice", () => {
  const j = enqueueJob(id, "render", { aspect: "1:1" });
  updateJob(claimNextJob()!.id, { status: "error", error: "disk full" });
  expect(retryJob(j.id).id).toBe(retryJob(j.id).id);
});

it("offers one clean-up at a time", () => {
  version(1, base());
  const first = proposeCleanup(id)!;
  expect(proposeCleanup(id)!.id).toBe(first.id);
  editDraft(id, 1, [{ op: "trim_to", id: "c1", in: 0.4, out: 4 }]);
  editDraft(id, 2, [{ op: "place_clip", id: "c1", before: null }]);
  expect(proposeCleanup(id)!.id).toBe(first.id); // the same words, wherever the clip is
  editDraft(id, 3, [{ op: "delete_clips", ids: ["c1"] }]);
  expect(proposeCleanup(id)).toBeNull();
  expect(listProposals(id).filter((p) => p.status === "open")).toEqual([]);
});
