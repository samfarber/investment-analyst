import { getRun } from "workflow/api";

/**
 * Look up a run and confirm it exists before reading its streams.
 *
 * Without this, reading the stream of an unknown run ID (mistyped, expired, or
 * from another environment) waits indefinitely for chunks that will never come,
 * holding a function open until maxDuration. Checking `status` first turns that
 * into an immediate 404.
 */
export async function findRun(runId: string) {
  const run = getRun(runId);
  try {
    const status = await run.status;
    return { run, status };
  } catch {
    return null;
  }
}

export const runNotFound = (runId: string) => Response.json({ error: `Run ${runId} not found` }, { status: 404 });
