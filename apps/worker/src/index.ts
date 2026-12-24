import { loadEnv, resolveProviders, workerLoop } from "@cutpilot/core";

loadEnv();
const p = resolveProviders();
console.log("[worker] CutPilot worker started");
for (const s of p.status) console.log(`[worker]   ${s.kind.padEnd(7)} → ${s.active}`);
if (!p.ffmpeg) console.warn("[worker] ffmpeg/ffprobe not found on PATH: renders will fail. Install FFmpeg.");

// First signal: stop FFmpeg, hand the job back to the queue, exit. Second signal: exit now.
const stop = new AbortController();
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    if (stop.signal.aborted) process.exit(1);
    console.log("[worker] stopping");
    stop.abort();
  });
}

workerLoop({ stop: stop.signal, onJob: (j) => console.log(`[worker] ${j.type} ${j.id} (project ${j.projectId})`) }).then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
