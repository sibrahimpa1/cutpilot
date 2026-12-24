import { listJobs, transaction, workerAlive } from "@cutpilot/core";

export const dynamic = "force-dynamic";

/** Readiness: the database takes writes and a worker has reported in lately. */
export function GET() {
  let database = false;
  let worker = false;
  try {
    transaction(() => listJobs(undefined, 1));
    database = true;
    worker = workerAlive();
  } catch (e) {
    console.error("[web] readiness", e);
  }
  return Response.json({ ok: database && worker, database, worker }, { status: database && worker ? 200 : 503 });
}
