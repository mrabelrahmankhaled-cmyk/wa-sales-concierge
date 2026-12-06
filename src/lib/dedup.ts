/**
 * Serverless-safe deduplication / idempotency store.
 *
 * - Upstash Redis REST (`SET key 1 EX ttl NX`) via native fetch when
 *   UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN are set (shared across instances).
 * - Falls back to an in-memory TTL Map (per instance) when Upstash is unset or unreachable.
 *
 * Keys must never contain raw PII (hash anything derived from patient data first).
 */
import { logSafe, safeErrorCode } from "./safeLog";

const UPSTASH_TIMEOUT_MS = 2000;
const PRUNE_INTERVAL_MS = 60_000;

const memoryStore = new Map<string, number>(); // key -> expiresAt (ms)
let lastPrune = 0;

function pruneMemory(now: number): void {
  if (now - lastPrune < PRUNE_INTERVAL_MS && memoryStore.size < 5000) return;
  lastPrune = now;
  for (const [key, expiresAt] of memoryStore) {
    if (expiresAt <= now) memoryStore.delete(key);
  }
}

function claimInMemory(key: string, ttlSeconds: number, now = Date.now()): boolean {
  pruneMemory(now);
  const expiresAt = memoryStore.get(key);
  if (expiresAt !== undefined && expiresAt > now) return false;
  memoryStore.set(key, now + ttlSeconds * 1000);
  return true;
}

export interface DedupOptions {
  fetchImpl?: typeof fetch;
}

function upstashConfig(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  return url && token ? { url: url.replace(/\/+$/, ""), token } : null;
}

async function upstashCommand(
  command: Array<string | number>,
  options?: DedupOptions
): Promise<{ result: unknown } | null> {
  const cfg = upstashConfig();
  if (!cfg) return null;
  const fetchFn = options?.fetchImpl ?? fetch;
  try {
    const res = await fetchFn(cfg.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(UPSTASH_TIMEOUT_MS),
    });
    if (!res.ok) {
      logSafe("warn", "dedup_upstash_error", { status: res.status });
      return null;
    }
    const data = (await res.json()) as { result?: unknown; error?: unknown };
    if (data.error) {
      logSafe("warn", "dedup_upstash_error", { errorCode: "redis_error" });
      return null;
    }
    return { result: data.result ?? null };
  } catch (error) {
    logSafe("warn", "dedup_upstash_unreachable", { errorCode: safeErrorCode(error) });
    return null;
  }
}

/**
 * Atomically claims `key` for `ttlSeconds`. Returns true on first claim, false if already claimed.
 */
export async function claimUniqueKey(key: string, ttlSeconds: number, options?: DedupOptions): Promise<boolean> {
  const ttl = Math.max(1, Math.floor(ttlSeconds));
  const remote = await upstashCommand(["SET", key, "1", "EX", ttl, "NX"], options);
  if (remote) return remote.result === "OK";
  return claimInMemory(key, ttl);
}

/** Releases a claim (e.g. when every delivery channel failed and a retry should be allowed). */
export async function releaseUniqueKey(key: string, options?: DedupOptions): Promise<void> {
  memoryStore.delete(key);
  await upstashCommand(["DEL", key], options);
}

/** Claims a Meta WhatsApp `message.id` (default TTL 1 hour). */
export function claimMessageId(messageId: string, ttlSeconds = 3600, options?: DedupOptions): Promise<boolean> {
  return claimUniqueKey(`wa:msg:${messageId}`, ttlSeconds, options);
}

/** Test helper: clears the in-memory fallback store. */
export function resetDedupMemory(): void {
  memoryStore.clear();
  lastPrune = 0;
}
