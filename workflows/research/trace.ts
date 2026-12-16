/**
 * Agent trace channel.
 *
 * REPLACES: AWS IoT Core MQTT (`traces/{sessionId}` topics, QoS 1), plus the
 * Cognito Identity Pool + IoT policy the browser needed to subscribe.
 *
 * Trace events are written to a NAMESPACED durable stream on the same workflow
 * run that produces the report. Consequences:
 *  - no second messaging system to provision, secure or pay for;
 *  - events are persisted with the run, so a client that refreshes or
 *    connects late replays the full trace (MQTT QoS 1 only covered in-flight
 *    delivery to a connected subscriber);
 *  - the trace and the report can't disagree about which run they belong to.
 */
import { getWritable } from "workflow";

import { TRACE_NAMESPACE, type TraceEvent } from "./trace-types";

export { TRACE_NAMESPACE, type TraceEvent, type Usage } from "./trace-types";

// Serializes trace writes within this process.
//
// BUG THIS FIXES: a WritableStream allows ONE writer at a time. When a
// specialist's model issues parallel tool calls, their wrappers run
// concurrently and each called getWriter() on the same trace stream. Every
// call after the first threw "WritableStream is locked", and the tool call
// failed before the AWS request was even made. Chaining writes means a writer
// is only acquired after the previous one is released.
//
// One chain per process, not per stream: concurrent steps on a shared Fluid
// Compute instance get serialized too. Trace writes are tiny, so the ordering
// cost is negligible, and it avoids depending on whether getWritable()
// returns the same object for every call.
let chain: Promise<void> = Promise.resolve();

/**
 * Write from inside an existing step (no extra step boundary).
 *
 * BEST-EFFORT by design: the trace is observability. A failure to record a
 * trace event is logged and swallowed, so it can never fail the tool call,
 * specialist or report it is describing.
 */
export function writeTrace(events: TraceEvent | TraceEvent[]): Promise<void> {
  const list = Array.isArray(events) ? events : [events];
  const next = chain.then(async () => {
    const writer = getWritable<TraceEvent>({ namespace: TRACE_NAMESPACE }).getWriter();
    try {
      for (const e of list) await writer.write(e);
    } finally {
      writer.releaseLock();
    }
  });
  // Keep the chain alive after a failure, and never reject to the caller.
  chain = next.catch(() => {});
  return next.catch((err) => {
    console.warn(`[trace] dropped ${list.map((e) => e.type).join(",")}: ${String(err).slice(0, 200)}`);
  });
}

/** Step wrapper so workflow-level code can emit events (streams are step-only). */
export async function emitTrace(event: TraceEvent) {
  "use step";
  await writeTrace(event);
}

export async function closeTrace() {
  "use step";
  await getWritable({ namespace: TRACE_NAMESPACE }).close();
}
