import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addRender, createProject, getDraft, getProject, listJobs, listProposals, resetDbForTests } from "@cutpilot/core";
import { requestHash } from "../../../packages/core/src/workflow/engine";
import { clip, timeline, words } from "../../../packages/core/test/helpers";

/* The real server over stdio, on the same database as this test. No keys are passed on, so nothing can be billed. */

const dir = mkdtempSync(path.join(os.tmpdir(), "cutpilot-mcp-"));
const client = new Client({ name: "test", version: "1" });
let id: string;
const say = async (name: string, args: object) => {
  const r = (await client.callTool({ name, arguments: { projectId: id, ...args } })) as { isError?: boolean; content: { text: string }[] };
  return { error: !!r.isError, text: r.content[0].text };
};

beforeAll(async () => {
  resetDbForTests(path.join(dir, "app.db"));
  id = createProject({ name: "p", mode: "edit" }).id;
  const base = timeline([clip("c1", 0, 4, words("one two um three")), clip("c2", 0, 4)]);
  const add = (version: number, aspect: "16:9" | "9:16", hash?: string) =>
    addRender({ id: `v${version}`, projectId: id, version, label: `v${version}`, mode: "edit", timeline: { ...base, aspect }, path: import.meta.filename, thumb: null, duration: 8, width: 1, height: 1, sizeBytes: 1, renderMs: 1, jobId: null, timelineHash: null, requestHash: hash });
  add(1, "16:9", requestHash(base));
  getDraft(id); // the working edit is version 1
  add(2, "9:16");
  const env = { PATH: process.env.PATH!, HOME: process.env.HOME!, DATA_DIR: dir, DB_PATH: path.join(dir, "app.db"), LLM_PROVIDER: "heuristic", ANTHROPIC_API_KEY: "", OPENROUTER_API_KEY: "", OPENAI_API_KEY: "", ELEVENLABS_API_KEY: "", PEXELS_API_KEY: "" };
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", path.resolve(import.meta.dirname, "../src/index.ts")], cwd: path.resolve(import.meta.dirname, "../../.."), env }));
});
afterAll(() => client.close());

describe("the assistant's tools", () => {
  it("refuses a version that does not exist instead of changing the latest one", async () => {
    for (const [tool, args] of [["revise", { instruction: "remove the second clip" }], ["apply_ops", { ops: [{ op: "remove_clip", index: 1 }] }]] as const) {
      const r = await say(tool, { ...args, baseVersion: 7 });
      expect(r).toMatchObject({ error: true });
      expect(r.text).toMatch(/no version 7/);
    }
    expect(listJobs(id)).toEqual([]);
  });

  it("names the file it reused, not the newest one", async () => {
    const r = JSON.parse((await say("export", { formats: ["16:9"] })).text);
    expect(r.jobs[0].message).toMatch(/reused/);
    expect(r.versions.map((v: { version: number }) => v.version)).toEqual([1]);
  });

  it("asks which step parameters are for", async () => {
    expect(await say("configure", { params: { targetSeconds: 20 } })).toMatchObject({ error: true });
    expect((await say("configure", { step: "select_moments", params: { targetSeconds: 20 } })).error).toBe(false);
    expect(getProject(id)!.graphs.edit.nodes.find((n) => n.id === "select_moments")!.params.targetSeconds).toBe(20);
  });

  it("finds the same clean-up once and signs its own changes", async () => {
    const first = JSON.parse((await say("suggest_changes", {})).text);
    expect(JSON.parse((await say("suggest_changes", {})).text).id).toBe(first.id);
    expect(listProposals(id)).toHaveLength(1);
    await say("accept_changes", { suggestionId: first.id });
    expect(getDraft(id)!.steps.at(-1)).toMatchObject({ label: 'Cut "um"', actor: "ai" });
  });
});
