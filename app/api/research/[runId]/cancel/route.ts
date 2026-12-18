/**
 * Stop button: cancel the durable run on the server, not just the browser stream.
 *
 * DECISION: `useChat().stop()` only aborts the client's fetch. The workflow run is
 * independent of the connection (that's what makes it durable), so without this
 * it would keep calling models and AWS tools, and keep paying, after the user
 * pressed Stop.
 *
 * A cancelled run never reaches its own closeTrace(), so this route also writes a
 * final `run-cancelled` event and closes the trace stream. Otherwise every
 * client reading it would hang until maxDuration, then reconnect in a loop.
 */
import type { NextRequest } from "next/server";
import { findRun, runNotFound } from "@/lib/workflow-runs";
import { TRACE_NAMESPACE, type TraceEvent } from "@/workflows/research/trace-types";

export async function POST(_request: NextRequest, { params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  const found = await findRun(runId);
  if (!found) return runNotFound(runId);
  const { run, status } = found;
  if (status === "completed" || status === "failed" || status === "cancelled") {
    return Response.json({ runId, status, cancelled: false });
  }

  await run.cancel({ cancelReason: "Stopped by user" });

  try {
    const writer = run.getWritable<TraceEvent>({ namespace: TRACE_NAMESPACE }).getWriter();
    await writer.write({ type: "run-cancelled", at: Date.now() });
    writer.releaseLock();
    await run.getWritable({ namespace: TRACE_NAMESPACE }).close();
  } catch (err) {
    // Best-effort: the run is cancelled either way; the client also closes its own EventSource.
    console.warn(`[cancel] could not close trace for ${runId}: ${String(err).slice(0, 200)}`);
  }

  return Response.json({ runId, status: "cancelled", cancelled: true });
}
