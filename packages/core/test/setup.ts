import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// Every test file gets its own data folder and no provider keys, whatever the shell or .env contains.
const dir = mkdtempSync(path.join(os.tmpdir(), "cutpilot-test-"));
process.env.DATA_DIR = dir;
process.env.DB_PATH = path.join(dir, "test.db");
for (const k of ["ANTHROPIC_API_KEY", "OPENROUTER_API_KEY", "OPENAI_API_KEY", "ELEVENLABS_API_KEY", "PEXELS_API_KEY", "CUTPILOT_TOKEN"]) process.env[k] = "";
