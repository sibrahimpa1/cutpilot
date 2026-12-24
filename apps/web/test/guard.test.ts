import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createProject, dataDir, enqueueJob, listJobs, projectDir } from "@cutpilot/core";
import { checkAccess, SESSION_COOKIE, sessionValue } from "@/lib/guard";
import { handle, mediaFile } from "@/lib/server";
import { GET as getFile } from "@/app/api/files/route";
import { POST as cancel } from "@/app/api/jobs/[id]/cancel/route";
import { PATCH } from "@/app/api/projects/[id]/route";
import { POST as revise } from "@/app/api/projects/[id]/revise/route";
import { POST as signIn } from "@/app/api/session/route";

const req = (method: string, headers: Record<string, string>) => ({ method, headers: new Headers(headers) });
const post = (url: string, json: unknown) => new Request(`http://localhost${url}`, { method: "POST", body: JSON.stringify(json) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

describe("checkAccess", () => {
  it("without a token, answers only on loopback names (DNS rebinding)", () => {
    for (const host of ["localhost:3210", "127.0.0.1:3210", "[::1]:3210"]) expect(checkAccess(req("GET", { host }), null)).toBeNull();
    for (const host of ["evil.example:3210", "192.168.1.20:3210", "localhost.evil.example", ""]) expect(checkAccess(req("GET", { host }), null)?.status).toBe(403);
  });

  it("refuses writes started by another site", () => {
    const host = "localhost:3210";
    expect(checkAccess(req("POST", { host, origin: "https://evil.example" }), null)?.status).toBe(403);
    expect(checkAccess(req("POST", { host, origin: "null" }), null)?.status).toBe(403);
    expect(checkAccess(req("POST", { host, "sec-fetch-site": "cross-site" }), null)?.status).toBe(403);
    expect(checkAccess(req("POST", { host, origin: "http://localhost:9999" }), null)?.status).toBe(403);
    expect(checkAccess(req("POST", { host, origin: "http://localhost:3210", "sec-fetch-site": "same-origin" }), null)).toBeNull();
    expect(checkAccess(req("DELETE", { host }), null)).toBeNull();
  });

  it("with a token, needs the bearer token or the session cookie on every request", () => {
    const host = "video.example";
    expect(checkAccess(req("GET", { host }), "s3cret")?.status).toBe(401);
    expect(checkAccess(req("GET", { host, authorization: "Bearer wrong" }), "s3cret")?.status).toBe(401);
    expect(checkAccess(req("GET", { host, authorization: "Bearer s3cret" }), "s3cret")).toBeNull();
    expect(checkAccess(req("GET", { host, cookie: `a=b; ${SESSION_COOKIE}=${sessionValue("s3cret")}` }), "s3cret")).toBeNull();
    expect(checkAccess(req("GET", { host, cookie: `${SESSION_COOKIE}=${sessionValue("old")}` }), "s3cret")?.status).toBe(401);
  });

  it("limits sign-in attempts and never puts the token in the cookie", async () => {
    vi.stubEnv("CUTPILOT_TOKEN", "s3cret");
    const good = await signIn(post("/api/session", { token: "s3cret" }));
    expect(good.headers.get("set-cookie")).toMatch(/HttpOnly; SameSite=Strict/);
    expect(good.headers.get("set-cookie")).not.toContain("s3cret");
    const codes: number[] = [];
    for (let i = 0; i < 9; i++) codes.push((await signIn(post("/api/session", { token: "x" }))).status);
    expect(codes).toEqual([...Array(8).fill(401), 429]);
    vi.unstubAllEnvs();
  });
});

describe("media files", () => {
  it("serves project media and nothing else", async () => {
    const id = createProject({ name: "f", mode: "edit" }).id;
    const good = path.join(projectDir(id, "assets"), "a.mp4");
    writeFileSync(good, "0123456789");
    writeFileSync(path.join(dataDir(), "cutpilot.db"), "db");
    writeFileSync(path.join(dataDir(), "outside.mp4"), "no");
    mkdirSync(path.join(dataDir(), "projects-old"), { recursive: true });
    writeFileSync(path.join(dataDir(), "projects-old", "x.mp4"), "no");
    const link = path.join(projectDir(id, "assets"), "link.mp4");
    symlinkSync(path.join(dataDir(), "cutpilot.db"), link);
    expect(mediaFile(good)).not.toBeNull();
    for (const p of [path.join(dataDir(), "cutpilot.db"), path.join(dataDir(), "outside.mp4"), path.join(dataDir(), "projects-old", "x.mp4"), link, `${projectDir(id)}/../../outside.mp4`, "/etc/passwd", null])
      expect(mediaFile(p), String(p)).toBeNull();

    const r = await getFile(new Request(`http://localhost/api/files?path=${encodeURIComponent(good)}`, { headers: { range: "bytes=-3" } }));
    expect([r.status, r.headers.get("content-range"), await r.text()]).toEqual([206, "bytes 7-9/10", "789"]);
    const past = await getFile(new Request(`http://localhost/api/files?path=${encodeURIComponent(good)}`, { headers: { range: "bytes=50-" } }));
    expect(past.status).toBe(416);
  });
});

describe("API input", () => {
  it("validates operations before they reach the queue", async () => {
    const id = createProject({ name: "r", mode: "edit" }).id;
    const { addRender } = await import("@cutpilot/core");
    const row = (pid: string) => ({ id: `${pid}-v1`, projectId: pid, version: 1, label: "", mode: "edit" as const, timeline: { clips: [] } as any, path: "/x", thumb: null, duration: 1, width: 1, height: 1, sizeBytes: 1, renderMs: 1, jobId: null, timelineHash: null });
    addRender(row(id));
    const other = createProject({ name: "o", mode: "edit" }).id;
    addRender(row(other));
    expect((await revise(post("", { ops: [{ op: "rm -rf" }] }), ctx(id))).status).toBe(400);
    expect((await revise(post("", { instruction: "x", baseRenderId: `${other}-v1` }), ctx(id))).status).toBe(404);
    expect((await revise(post("", { instruction: "x".repeat(3000) }), ctx(id))).status).toBe(400);
    expect(listJobs(id)).toEqual([]);
  });

  it("rejects oversized and malformed bodies and unknown steps", async () => {
    const id = createProject({ name: "r", mode: "edit" }).id;
    const patch = (body: string) => PATCH(new Request("http://localhost/", { method: "PATCH", body }), ctx(id));
    expect((await patch(JSON.stringify({ brief: "x".repeat(300_000) }))).status).toBe(413);
    expect((await patch("{nope")).status).toBe(400);
    expect((await patch(JSON.stringify({ node: { id: "nope", params: {} } }))).status).toBe(400);
    expect((await patch(JSON.stringify({ node: { id: "music", params: { ["__proto__x"]: 1 } } }))).status).toBe(400);
    expect((await patch(JSON.stringify({ node: { id: "music", params: { volume: 0.2 } } }))).status).toBe(200);
  });

  it("does not leak internals in unexpected errors", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await handle(() => {
      throw new Error("ENOENT /Users/someone/secret/path");
    });
    expect(r.status).toBe(500);
    expect((await r.json()).error).toMatch(/^Something went wrong on the server \(ref [0-9a-f]{8}\)\.$/);
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it("answers 404 for an unknown job and cancels a queued one", async () => {
    const id = createProject({ name: "c", mode: "edit" }).id;
    const j = enqueueJob(id, "revise", {});
    expect((await cancel(post("", {}), ctx("nope"))).status).toBe(404);
    expect((await cancel(post("", {}), ctx(j.id))).status).toBe(200);
    expect(listJobs(id)[0].status).toBe("cancelled");
  });
});
