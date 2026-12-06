/**
 * PII-safe operational telemetry.
 *
 * Only an allow-listed set of non-PII fields can ever be emitted. Raw message text, patient /
 * customer names, phone numbers, booking summaries and raw webhook payloads must NEVER be logged.
 */
const ALLOWED_FIELDS = new Set([
  "slug",
  "phoneNumberId",
  "referenceId",
  "model",
  "status",
  "latencyMs",
  "errorCode",
  "channel",
  "reason",
  "count",
]);

type SafeValue = string | number | boolean | null | undefined;

function sanitize(fields: Record<string, SafeValue>): Record<string, SafeValue> {
  const out: Record<string, SafeValue> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!ALLOWED_FIELDS.has(key)) continue;
    if (typeof value === "string") {
      // Defensive: never let a long free-text blob through even in an allowed field.
      out[key] = value.slice(0, 80);
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function logSafe(level: "info" | "warn" | "error", event: string, fields: Record<string, SafeValue> = {}): void {
  const payload = sanitize(fields);
  if (level === "error") console.error(`[${event}]`, payload);
  else if (level === "warn") console.warn(`[${event}]`, payload);
  else console.info(`[${event}]`, payload);
}

/**
 * Derives a short, non-PII error code from any thrown value (error name, HTTP status or gRPC-style status).
 */
export function safeErrorCode(error: unknown): string {
  if (!error) return "unknown";
  if (typeof error === "object") {
    const e = error as Record<string, unknown>;
    const nested = (e.error as Record<string, unknown> | undefined) ?? {};
    for (const candidate of [e.status, e.statusCode, e.code, nested.status, nested.code]) {
      if (typeof candidate === "number" || (typeof candidate === "string" && /^[A-Z0-9_]{2,40}$/.test(candidate))) {
        return String(candidate);
      }
    }
    if (error instanceof Error) {
      const known = error.message.match(
        /\b(503|504|429|404|400|401|403|500|UNAVAILABLE|RESOURCE_EXHAUSTED|DEADLINE_EXCEEDED|NOT_FOUND|INVALID_ARGUMENT|GEMINI_CALL_TIMEOUT|AGENT_DEADLINE_EXCEEDED)\b/
      );
      return known ? `${error.name}:${known[1]}` : error.name || "Error";
    }
  }
  return typeof error === "string" ? "string_error" : "unknown";
}
