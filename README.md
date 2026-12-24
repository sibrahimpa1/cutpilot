# CutPilot

[![CI](https://github.com/sibrahimpa1/cutpilot/actions/workflows/ci.yml/badge.svg)](https://github.com/sibrahimpa1/cutpilot/actions/workflows/ci.yml)

**[Live demo](https://sibrahimpa1.github.io/cutpilot/)**

A video editor for spoken footage. It makes a first cut from a brief, you change it on a timeline, in the transcript or by asking, and it exports checked MP4s in 16:9, 9:16 and 1:1. It can also start from an idea and make the shots itself. Everything runs offline without API keys; keys add better planning, voices and generated video.

![Playing the edit, cutting a word in the transcript, laying a still over the speaker and switching to vertical](docs/demo.gif)

## What it does

- **Cut.** Tracks for titles, cutaways, clips and music. Trim, split, move and remove with snapping to words; everything after a cut moves up, and titles and cutaways stay on the words they belong to. The viewer plays the edit from the source files, so there is no render to wait for.
- **Edit the transcript.** Select words and cut them, or correct a caption without touching the sound.
- **Fit to a length.** Drag from 25 seconds down to 15 or up to 45 and the edit follows live, in the viewer and on the timeline. Whole sentences go, weakest first, or come back from the recording in the order they were said. The opening and the ending stay, a sentence that leans on the one before it never stands alone, and you can hold or drop any line yourself.
- **Ask for a change.** A request becomes a list of separate changes. Preview them, accept some, dismiss the rest. If the edit has moved on since, each item says whether it still applies.
- **Undo and history.** Every change is a step you can go back to, on the server, so it survives a reload. Two people editing at once get a clear refusal instead of a lost change.
- **Compare.** Two versions wiped against each other on the same spoken moment, even when one is shorter.
- **Check.** Before export: jump cuts, captions too fast to read or outside the safe area, clashing titles. After export, measured on the file: loudness, true peak, black or silent stretches, picture and sound length. Most findings come with a fix.
- **Export.** Several formats at once in a queue you can cancel and retry. The same edit in the same format is not rendered twice.
- **Spending cap.** Each project has a cap for paid media calls. The estimate per shot is shown first, the cap is checked before every call, and a shot already paid for is reused.

![Dragging the length to 45 seconds: five unused sentences come back between the opening and the ending](docs/screenshots/length.png)

| Compare | Export |
| --- | --- |
| ![Two versions on the same word, one with a cutaway](docs/screenshots/compare.png) | ![Formats, versions and a loudness check](docs/screenshots/export.png) |
| **Ask for a change** | **Steps from an idea** |
| ![A request as two changes to accept or dismiss](docs/screenshots/editor.png) | ![Storyboard frames with a cost estimate per shot](docs/screenshots/steps.png) |

## Run it

Needs Node 22.13+, pnpm and FFmpeg. whisper.cpp is optional, for local transcription.

```bash
git clone https://github.com/sibrahimpa1/cutpilot.git && cd cutpilot
pnpm install
brew install ffmpeg whisper-cpp   # Linux: apt install ffmpeg espeak-ng, whisper.cpp as in the Dockerfile
pnpm models:whisper               # about 148 MB
cp .env.example .env
pnpm dev                          # http://localhost:3210
```

**Open demo** on the first page makes a fictional interview and cuts it. The presenter is drawn, the voice comes from your system and the transcript is sample text.

With Docker: `docker compose up --build`.

The live demo is `apps/demo`: the same interface as static files. Cutting, suggestions and checks run in the browser with the shared core, and the finished videos are samples. `pnpm demo:build` builds it, `pnpm demo:snapshot` makes its data again with the real server (needs Docker).

The server answers only on `localhost` until you set `CUTPILOT_TOKEN`; with a token, every request needs it. Writes from other sites are refused, uploads are checked by content before FFmpeg opens them, downloads refuse private addresses, and the containers run without root.

### Services

| Key | Adds | Without it |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | Claude picks moments, writes scripts and plans requested changes | Rules: sentence scoring, a script template, common requests |
| `OPENROUTER_API_KEY` | The same planning, plus generated video, stills, voice and music | Drawn storyboard frames, system voice, synthesised music |
| `OPENAI_API_KEY` | Voice, transcription, stills | System voice, whisper.cpp |
| `ELEVENLABS_API_KEY` | Voice | System voice |
| `PEXELS_API_KEY` | Stock footage | Drawn storyboard frames |

A clip from a recorded run with paid services on: script, pictures, voice and word-timed captions from one sentence.

<img src="docs/showcase/narrated-9x16.gif" alt="A vertical video of a coast road with captions that follow the voice" width="220">

### From Claude Desktop

```json
{ "mcpServers": { "cutpilot": { "command": "pnpm", "args": ["--silent", "-C", "/absolute/path/to/cutpilot", "mcp"] } } }
```

The MCP server works on the same projects and the same edit as the browser: import, run, suggest and accept changes, check, export, undo.

## How it is built

```mermaid
flowchart LR
  UI[Web app] --> API[Route handlers] --> DB[(SQLite)]
  MCP[MCP server] --> DB
  W[Worker] -- claims jobs --> DB
  W --> S[Workflow steps] --> T[Timeline JSON]
  P[Planner: model or rules] --> O[Operations] --> T
  T --> V[Browser viewer]
  T --> R[FFmpeg render] --> M[Measured MP4]
```

- **The model drafts, code decides.** A planner only returns operations from a fixed set. One pure function applies them, for the browser, the server and the MCP server alike, so a change looks the same before and after it is saved.
- **One timeline, two outputs.** The viewer and the renderer share the timing, cropping and caption code. Captions are SVG: an image in the browser, a transparent track in FFmpeg.
- **Steps are cached** by their settings and inputs. A run repeats only what changed.
- **Jobs have leases.** If a worker dies, another picks up the job. A finished render or a paid shot is not made again.
- **Framing for narrow formats** follows motion and contrast in small grey frames, then smooths the pan. It needs no GPU and no model.

```
packages/core   timeline, operations, checks, workflow, providers, rendering, SQLite
apps/web        Next.js app and API
apps/worker     job runner
apps/mcp        MCP server
```

`pnpm test` runs unit and API tests and real FFmpeg renders with offline services. `pnpm typecheck` and `pnpm build` do the rest.

## Limits

- The rules used without a planning key understand common requests only.
- Paid services are tested against stand-in responses, not live ones. Prices behind the estimates are approximate, and planning calls are not counted in the cap.
- Fitting to a length scores sentences by simple rules: words from the brief, strong openings, length. It does not understand the argument, so read the result. Without a transcript it can only shorten or drop shots.
- Framing follows movement, not faces. With several people in shot, set the framing by hand.
- One worker runs one job at a time, so a request typed during a render waits for it.
- The viewer needs a format your browser can decode. Others still export.
- Rendering is H.264 on the CPU.

## Licence

[MIT](LICENSE). Made by Senka Ibrahimpašić, [@sibrahimpa1](https://github.com/sibrahimpa1).
