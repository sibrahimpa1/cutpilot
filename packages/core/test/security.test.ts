import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { importFile, importStream } from "../src/assets";
import { dataDir, projectDir } from "../src/config";
import { addRender, createProject, deleteProject, getAsset, listAssets } from "../src/db";
import { ffmpeg } from "../src/media/ffmpeg";
import { assertPublicUrl, download, isPrivateAddress, request } from "../src/net";
import { commandExists, macSay } from "../src/providers/speech";
import { resolveProviders } from "../src/providers";
import { revise } from "../src/runner";
import { runWorkflow } from "../src/workflow/engine";
import { clip, timeline } from "./helpers";

const hasFfmpeg = commandExists("ffmpeg") && commandExists("ffprobe");
const publicDns = async () => ["93.184.216.34"];

describe("outbound requests", () => {
  it("knows private addresses, also when IPv6 hides an IPv4 one", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.31.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fd00::1", "::ffff:10.0.0.1", "2::1"])
      expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["93.184.216.34", "172.32.0.1", "2606:4700::1111"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it("refuses http, credentials in the URL and names that resolve inside the network", async () => {
    await expect(assertPublicUrl("http://example.com/a.mp4", publicDns)).rejects.toThrow(/https/);
    await expect(assertPublicUrl("https://u:p@example.com/a.mp4", publicDns)).rejects.toThrow(/credentials/);
    await expect(assertPublicUrl("https://169.254.169.254/latest")).rejects.toThrow(/not a public/);
    await expect(assertPublicUrl("https://rebind.example/a", async () => ["93.184.216.34", "127.0.0.1"])).rejects.toThrow(/not a public/);
  });

  it("checks every redirect and never sends the API key to another host", async () => {
    const seen: { url: string; auth: string | null }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen.push({ url, auth: new Headers(init.headers).get("authorization") });
      if (url.startsWith("https://api.example/")) return new Response(null, { status: 302, headers: { location: "https://storage.example/v.mp4" } });
      return new Response("video");
    }) as typeof fetch;
    const out = path.join(dataDir(), "v.mp4");
    await download("https://api.example/content", out, { fetchImpl, resolve: publicDns, auth: { Authorization: "Bearer secret" }, authOrigin: "https://api.example" });
    expect(seen).toEqual([
      { url: "https://api.example/content", auth: "Bearer secret" },
      { url: "https://storage.example/v.mp4", auth: null },
    ]);

    const inside = (async () => new Response(null, { status: 302, headers: { location: "https://127.0.0.1/admin" } })) as unknown as typeof fetch;
    await expect(download("https://api.example/x", out, { fetchImpl: inside, resolve: publicDns })).rejects.toThrow(/not a public/);
  });

  it("stops a download that is larger than allowed and leaves no partial file", async () => {
    const out = path.join(dataDir(), "big.mp4");
    const fetchImpl = (async () => new Response("x".repeat(5000))) as unknown as typeof fetch;
    await expect(download("https://a.example/big", out, { fetchImpl, resolve: publicDns, maxBytes: 1000 })).rejects.toThrow(/too large/);
    expect(existsSync(out) || existsSync(`${out}.part`)).toBe(false);
  });

  it("retries only when asked to, and gives up on time", async () => {
    let n = 0;
    const flaky = (async () => new Response("", { status: ++n < 3 ? 503 : 200 })) as unknown as typeof fetch;
    expect((await request("https://a.example", {}, { fetchImpl: flaky, retries: 2 })).status).toBe(200);
    n = 0;
    expect((await request("https://a.example", {}, { fetchImpl: flaky })).status).toBe(503);
    expect(n).toBe(1);
    const hang = ((_: string, i: RequestInit) => new Promise((_r, rej) => i.signal!.addEventListener("abort", () => rej(i.signal!.reason)))) as unknown as typeof fetch;
    await expect(request("https://a.example", {}, { fetchImpl: hang, timeoutMs: 30 })).rejects.toThrow(/Timed out/);
  });
});

describe.skipIf(!hasFfmpeg)("uploads", () => {
  let secret: string;
  beforeAll(async () => {
    secret = path.join(dataDir(), "secret.ts");
    await ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=160x90:d=1", "-pix_fmt", "yuv420p", "-f", "mpegts", secret]);
  });

  it("rejects a script dressed up as a video that would read another local file", async () => {
    const evil = path.join(dataDir(), "clip.mp4");
    writeFileSync(evil, `ffconcat version 1.0\nfile ${path.basename(secret)}\n`);
    // Plain FFmpeg opens it as a concat script; that is the hole being closed.
    expect(spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=format_name", evil]).stdout.toString()).toContain("concat");
    const p = createProject({ name: "u", mode: "edit" });
    await expect(importFile(p.id, evil)).rejects.toThrow(/not a media file/);
    expect(listAssets(p.id)).toEqual([]);
    expect(readdirSync(projectDir(p.id, "assets"))).toEqual([]);
  });

  it("stops an upload at the size limit and cleans up", async () => {
    vi.stubEnv("MAX_UPLOAD_MB", "0.001");
    const p = createProject({ name: "u", mode: "edit" });
    await expect(importStream(p.id, "a.mp4", Readable.from([Buffer.alloc(800), Buffer.alloc(800)]))).rejects.toMatchObject({ status: 413 });
    expect(readdirSync(projectDir(p.id, "assets"))).toEqual([]);
    vi.unstubAllEnvs();
  });

  it("deletes the media with the project", async () => {
    const p = createProject({ name: "u", mode: "edit" });
    const a = await importStream(p.id, "../../etc/x.ts.mp4", Readable.from([await import("node:fs").then((f) => f.readFileSync(secret))]));
    expect(path.dirname(a.path)).toBe(projectDir(p.id, "assets"));
    deleteProject(p.id);
    expect(existsSync(a.path)).toBe(false);
    expect(getAsset(a.id)).toBeNull();
  });
});

describe("objects of another project", () => {
  const render = (projectId: string) =>
    addRender({
      id: `${projectId}-v1`, projectId, version: 1, label: "", mode: "edit", timeline: timeline([clip("a", 0, 2)]), path: "/x.mp4", thumb: null,
      duration: 2, width: 1, height: 1, sizeBytes: 1, renderMs: 1, jobId: null, timelineHash: null,
    });

  it("cannot be used as the base of a revision", async () => {
    const mine = createProject({ name: "mine", mode: "edit" });
    const other = createProject({ name: "other", mode: "edit" });
    render(mine.id);
    const theirs = render(other.id);
    const run = revise(mine.id, { ops: [{ op: "set_title", text: "x" }], baseRenderId: theirs.id }, resolveProviders(), new AbortController().signal, () => {});
    await expect(run).rejects.toThrow(/another project/);
  });

  it("cannot be used as music", async () => {
    const mine = createProject({ name: "mine", mode: "generate", brief: "A tip. Another tip." });
    const other = createProject({ name: "other", mode: "edit" });
    const { addAsset, updateProject, upsertNodeRun } = await import("../src/db");
    const song = addAsset({ projectId: other.id, kind: "audio", name: "s.mp3", path: "/other/s.mp3", duration: 3, width: null, height: null, hasAudio: true });
    updateProject(mine.id, (p) => {
      p.graphs.generate.nodes.find((n) => n.id === "music")!.params.source = song.id;
      return { graphs: p.graphs };
    });
    for (const n of ["idea", "script", "voiceover", "visuals", "align_captions", "assemble_generated"])
      upsertNodeRun(mine.id, "generate", n, { status: "done", output: { timeline: timeline([clip("a", 0, 2)]) } });
    await expect(
      runWorkflow(mine.id, "generate", { onlyNodeId: "music" }, resolveProviders(), { signal: new AbortController().signal, progress: () => {} }),
    ).rejects.toThrow(/not in this project/);
  });
});

describe.skipIf(process.platform !== "darwin" || !hasFfmpeg)("text to speech", () => {
  it("speaks a line that looks like a command option instead of obeying it", async () => {
    const secret = path.join(dataDir(), "long.txt");
    writeFileSync(secret, "one two three four five six seven eight nine ten ".repeat(6));
    const r = await macSay.synth(`-f${secret}`, path.join(dataDir(), "t.wav"));
    const file = await macSay.synth(await import("node:fs").then((f) => f.readFileSync(secret, "utf8")), path.join(dataDir(), "u.wav"));
    // The file takes about 20 s to read out; the option string itself is far shorter or simply different.
    expect(Math.abs(r.duration - file.duration)).toBeGreaterThan(1);
  });
});
