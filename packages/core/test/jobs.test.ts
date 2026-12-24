import { mkdtempSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  addRender, claimJob, claimNextJob, createProject, db, deleteProject, enqueueJob, getJob, getProject, heartbeat, releaseExpiredJobs, releaseJob,
  requestCancel, resetDbForTests, updateJob, updateProject,
} from "../src/db";
import { resolveProviders } from "../src/providers";
import { executeJob } from "../src/runner";
import { clip, timeline } from "./helpers";

beforeEach(() => resetDbForTests(path.join(mkdtempSync(path.join(os.tmpdir(), "cutpilot-jobs-")), "t.db")));
const project = () => createProject({ name: "p", mode: "edit" }).id;
const expire = (id: string) => db().prepare("UPDATE jobs SET lease_until=1 WHERE id=?").run(id);

describe("job leases", () => {
  it("does not touch a job another live worker is running", () => {
    const j = enqueueJob(project(), "revise", {});
    expect(claimNextJob("w1")!.id).toBe(j.id);
    expect(claimNextJob("w2")).toBeNull();
    expect(getJob(j.id)).toMatchObject({ status: "running", owner: "w1" });
  });

  it("hands a dead worker's job to the next one, and ignores the dead worker if it comes back", () => {
    const j = enqueueJob(project(), "revise", {});
    const first = claimNextJob("w1")!;
    expire(j.id);
    const second = claimNextJob("w2")!;
    expect(second).toMatchObject({ id: j.id, owner: "w2", attempts: 2 });
    expect(heartbeat(first).lost).toBe(true);
    expect(updateJob(j.id, { status: "done" }, first.owner)).toBe(false);
    expect(getJob(j.id)!.status).toBe("running");
    expect(updateJob(j.id, { status: "done" }, second.owner)).toBe(true);
  });

  it("gives up after three crashes and respects a pending cancel", () => {
    const j = enqueueJob(project(), "revise", {});
    for (let i = 0; i < 3; i++) {
      expect(claimNextJob("w")!.id).toBe(j.id);
      expire(j.id);
    }
    expect(claimNextJob("w")).toBeNull();
    expect(getJob(j.id)).toMatchObject({ status: "error", error: expect.stringMatching(/3 times/) });

    const k = enqueueJob(project(), "revise", {});
    claimNextJob("w");
    requestCancel(k.id);
    expire(k.id);
    releaseExpiredJobs();
    expect(getJob(k.id)!.status).toBe("cancelled");
  });

  it("runs one job per project at a time, but different projects side by side", () => {
    const [a, b] = [project(), project()];
    const a1 = enqueueJob(a, "revise", {});
    const a2 = enqueueJob(a, "revise", {});
    const b1 = enqueueJob(b, "revise", {});
    expect(claimNextJob("w1")!.id).toBe(a1.id);
    expect(claimNextJob("w2")!.id).toBe(b1.id);
    expect(claimNextJob("w3")).toBeNull();
    expect(claimJob(a2.id, "mcp")).toBeNull();
    updateJob(a1.id, { status: "done" });
    expect(claimNextJob("w3")!.id).toBe(a2.id);
  });

  it("returns a job on shutdown without using up an attempt", async () => {
    const j = enqueueJob(project(), "run_workflow", {});
    const stop = new AbortController();
    const claimed = claimNextJob("w1")!;
    stop.abort();
    releaseJob(claimed);
    expect(getJob(j.id)).toMatchObject({ status: "queued", attempts: 0, owner: null });
  });

  it("does not render twice when the worker died after saving the version", async () => {
    const id = project();
    const t = timeline([clip("a", 0, 2)]);
    const base = { projectId: id, label: "", mode: "edit" as const, timeline: t, path: "/x.mp4", thumb: null, duration: 2, width: 1, height: 1, sizeBytes: 1, renderMs: 1, timelineHash: null };
    addRender({ ...base, id: `${id}-v1`, version: 1, jobId: null });
    const j = enqueueJob(id, "revise", { ops: [{ op: "set_title", text: "x" }] });
    addRender({ ...base, id: `${id}-v2`, version: 2, jobId: j.id });
    await executeJob(claimNextJob()!, resolveProviders());
    expect(getJob(j.id)).toMatchObject({ status: "done", message: "Rendered v2" });
  });
});

describe("project updates", () => {
  it("keeps both changes when two saves overlap", () => {
    const id = project();
    const setParam = (node: string, params: object) => updateProject(id, (p) => {
      const n = p.graphs.edit.nodes.find((x) => x.id === node)!;
      n.params = { ...n.params, ...params };
      return { graphs: p.graphs };
    });
    setParam("music", { volume: 0.3 });
    setParam("select_moments", { targetSeconds: 20 });
    updateProject(id, { brief: "b" });
    const p = getProject(id)!;
    expect(p.brief).toBe("b");
    expect(p.graphs.edit.nodes.find((n) => n.id === "music")!.params.volume).toBe(0.3);
    expect(p.graphs.edit.nodes.find((n) => n.id === "select_moments")!.params.targetSeconds).toBe(20);
  });

  it("drops the jobs of a deleted project", () => {
    const id = project();
    const j = enqueueJob(id, "revise", {});
    const claimed = claimNextJob()!;
    deleteProject(id);
    expect(getJob(j.id)).toBeNull();
    expect(heartbeat(claimed).lost).toBe(true);
  });
});

describe("schema", () => {
  it("upgrades a database made by the first release", () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "cutpilot-mig-")), "old.db");
    resetDbForTests(file);
    createProject({ name: "old", mode: "edit" });
    resetDbForTests(file);
    const d = new DatabaseSync(file);
    d.exec("DROP TABLE workers; DROP INDEX renders_project; DROP INDEX events_project; DROP INDEX assets_project");
    for (const c of ["owner", "lease_until", "attempts"]) d.exec(`ALTER TABLE jobs DROP COLUMN ${c}`);
    for (const c of ["job_id", "timeline_hash"]) d.exec(`ALTER TABLE renders DROP COLUMN ${c}`);
    d.exec("PRAGMA user_version = 0");
    d.close();
    expect(claimNextJob()).toBeNull();
    expect((db().prepare("SELECT name FROM projects").all() as any[]).map((r) => r.name)).toEqual(["old"]);
  });
});
