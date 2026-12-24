/**
 * What a caller may ask of publish-queue: nothing but a label.
 *
 * The function only sends jobs whose planned time has arrived, so there is no
 * lead window to ask for. Anything else in the body (an older caller still
 * sends `leadWindowMinutes`) is ignored, which also means no caller can have
 * scheduled posts published early. `source` is only a label for logs and the
 * heartbeat, so it is kept short.
 */
const MAX_SOURCE_LENGTH = 64;

export interface PublishQueueRequest {
  source: string;
}

export function readPublishQueueRequest(payload: unknown): PublishQueueRequest {
  const body = payload !== null && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const source =
    typeof body.source === "string" && body.source.trim() ? body.source.trim().slice(0, MAX_SOURCE_LENGTH) : "unknown";
  return { source };
}
