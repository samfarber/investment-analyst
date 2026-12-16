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

/** Write from inside an existing step (no extra step boundary). */
export async function writeTrace(events: TraceEvent | TraceEvent[]) {
  const writer = getWritable<TraceEvent>({ namespace: TRACE_NAMESPACE }).getWriter();
  try {
    for (const e of Array.isArray(events) ? events : [events]) await writer.write(e);
  } finally {
    writer.releaseLock();
  }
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
