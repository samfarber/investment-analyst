/**
 * Reconnect to a run's report stream (page refresh, network drop, function
 * timeout). WorkflowChatTransport calls this with the UI-chunk index it last saw.
 */
import { createModelCallToUIChunkTransform } from "@ai-sdk/workflow";
import { createUIMessageStreamResponse } from "ai";
import type { NextRequest } from "next/server";
import { findRun, runNotFound } from "@/lib/workflow-runs";

export const maxDuration = 300;

export async function GET(request: NextRequest, { params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  const startIndex = Number(new URL(request.url).searchParams.get("startIndex") ?? "0");
  if (!Number.isSafeInteger(startIndex) || startIndex < 0) {
    return Response.json({ error: "startIndex must be a non-negative integer" }, { status: 400 });
  }

  const found = await findRun(runId);
  if (!found) return runNotFound(runId);
  const { run } = found;
  // The durable stream stores raw model-call parts, while the client counts UI
  // chunks. So we replay raw parts from 0 and let the transform skip to the
  // client's UI cursor. (Per the WorkflowAgent docs; negative indexes are
  // not supported with this conversion.)
  const readable = run
    .getReadable({ startIndex: 0 })
    .pipeThrough(createModelCallToUIChunkTransform({ uiStartIndex: startIndex }));

  return createUIMessageStreamResponse({
    stream: readable,
    headers: { "x-workflow-run-id": runId },
  });
}
