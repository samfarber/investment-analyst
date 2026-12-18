/**
 * Server-Sent Events view of a run's "trace" stream (replaces IoT Core MQTT).
 *
 * Each event's SSE `id` is its index in the durable stream. If the browser's
 * EventSource reconnects, it sends Last-Event-ID automatically and we resume
 * right after it, so no duplicates and no gaps, with no client-side bookkeeping.
 */
import type { NextRequest } from "next/server";
import { findRun, runNotFound } from "@/lib/workflow-runs";
import { TRACE_NAMESPACE, type TraceEvent } from "@/workflows/research/trace-types";

export const maxDuration = 300;

export async function GET(request: NextRequest, { params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  const lastId = Number(request.headers.get("last-event-id") ?? "-1");
  const startIndex = Number.isSafeInteger(lastId) && lastId >= 0 ? lastId + 1 : 0;

  const found = await findRun(runId);
  if (!found) return runNotFound(runId);
  const { run } = found;
  const source = run.getReadable<TraceEvent>({ namespace: TRACE_NAMESPACE, startIndex });

  let index = startIndex;
  const encoder = new TextEncoder();
  const sse = source.pipeThrough(
    new TransformStream<TraceEvent, Uint8Array>({
      transform(event, controller) {
        controller.enqueue(encoder.encode(`id: ${index++}\ndata: ${JSON.stringify(event)}\n\n`));
      },
      flush(controller) {
        // Tell the client the run is over so it closes instead of reconnecting.
        controller.enqueue(encoder.encode(`event: done\ndata: {}\n\n`));
      },
    }),
    // Stop reading the durable stream when the browser goes away, instead of
    // holding the function open until maxDuration.
    { signal: request.signal },
  );

  return new Response(sse, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    },
  });
}
