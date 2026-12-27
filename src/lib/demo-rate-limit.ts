/**
 * Redis-backed IP rate limiter for the public web demo endpoint (`POST /api/chat`).
 * Enforces a burst cap (6 / 60s) and a daily cap (20 / 24h) per hashed client IP,
 * with automatic in-memory fallback when Redis env vars are absent or unreachable.
 */
import { createHash } from "node:crypto";
import { logSafe, safeErrorCode } from "./safeLog";

export const DEFAULT_DEMO_BURST_LIMIT_PER_MIN = 6;
export const DEFAULT_DEMO_DAILY_LIMIT_PER_IP = 20;
export const DEMO_BURST_TTL_SECONDS = 60;
export const DEMO_DAILY_TTL_SECONDS = 86_400;
const REDIS_TIMEOUT_MS = 2_500;

export const DEMO_RATE_LIMITED_MESSAGE =
  "وصلت للحد الأقصى لتجربة المساعد الذكي اليوم. لتجربة كاملة ببيانات نشاطك، تواصل معنا مباشرة عبر واتساب أو سجّل في صفحة التفعيل.";

export interface DemoRateLimitResult {
  allowed: boolean;
  reason?: "burst" | "daily";
  retryAfterSeconds: number;
}

export interface DemoRateLimitOptions {
  fetchImpl?: typeof fetch;
  nowMs?: number;
}

interface MemoryBucket {
  count: number;
  expiresAt: number;
}

const memoryBuckets = new Map<string, MemoryBucket>();
let testOptions: DemoRateLimitOptions | undefined;

/** Test hook: clears in-memory buckets. */
export function resetDemoRateLimitMemory(): void {
  memoryBuckets.clear();
}

/** Test hook: inject mock Redis fetch or clock for route-level tests. */
export function setDemoRateLimitTestOptions(options: DemoRateLimitOptions | undefined): void {
  testOptions = options;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const clean = raw?.trim() ?? "";
  return /^[1-9]\d{0,5}$/.test(clean) ? Number(clean) : fallback;
}

export function getDemoBurstLimitPerMin(): number {
  return parsePositiveInt(process.env.DEMO_BURST_LIMIT_PER_MIN, DEFAULT_DEMO_BURST_LIMIT_PER_MIN);
}

export function getDemoDailyLimitPerIp(): number {
  return parsePositiveInt(process.env.DEMO_DAILY_LIMIT_PER_IP, DEFAULT_DEMO_DAILY_LIMIT_PER_IP);
}

function getRedisConfig(): { url: string; token: string } | null {
  const url = (
    process.env.UPSTASH_REDIS_REST_URL?.trim() ||
    process.env.KV_REST_API_URL?.trim() ||
    ""
  ).replace(/\/+$/, "");
  const token =
    process.env.UPSTASH_REDIS_REST_TOKEN?.trim() ||
    process.env.KV_REST_API_TOKEN?.trim() ||
    "";
  return url && token ? { url, token } : null;
}

/**
 * Safely extracts the client IP from `x-forwarded-for` (first entry) or `x-real-ip`.
 * Falls back to `"local-dev"` when absent or malformed.
 */
export function extractClientIp(headers: Pick<Headers, "get">): string {
  const xff = headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "";
  const realIp = headers.get("x-real-ip")?.trim() ?? "";
  const candidate = (xff || realIp).replace(/^\[|\]$/g, "");
  return /^[0-9a-fA-F:.]{2,64}$/.test(candidate) ? candidate.toLowerCase() : "local-dev";
}

function hashIpForKey(ip: string): string {
  return createHash("sha256").update(ip).digest("hex").slice(0, 24);
}

async function redisCommand(
  command: Array<string | number>,
  fetchImpl?: typeof fetch
): Promise<{ ok: true; result: unknown } | { ok: false }> {
  const cfg = getRedisConfig();
  if (!cfg) return { ok: false };

  const fetchFn = fetchImpl ?? fetch;
  try {
    const res = await fetchFn(cfg.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(REDIS_TIMEOUT_MS),
    });
    if (!res.ok) {
      logSafe("warn", "demo_rl_redis", { status: res.status, reason: "http_error" });
      return { ok: false };
    }
    const data = (await res.json()) as { result?: unknown; error?: unknown };
    if (data.error) {
      logSafe("warn", "demo_rl_redis", { errorCode: "redis_command_error" });
      return { ok: false };
    }
    return { ok: true, result: data.result ?? null };
  } catch (error) {
    logSafe("warn", "demo_rl_redis", {
      status: "unreachable",
      errorCode: safeErrorCode(error),
    });
    return { ok: false };
  }
}

async function incrementBucket(
  key: string,
  ttlSeconds: number,
  options?: DemoRateLimitOptions
): Promise<{ count: number; retryAfterSeconds: number }> {
  const nowMs = options?.nowMs ?? Date.now();

  if (getRedisConfig()) {
    await redisCommand(["SET", key, 0, "EX", ttlSeconds, "NX"], options?.fetchImpl);
    const incr = await redisCommand(["INCR", key], options?.fetchImpl);
    if (incr.ok && typeof incr.result === "number") {
      let retryAfter = ttlSeconds;
      const ttlRes = await redisCommand(["TTL", key], options?.fetchImpl);
      if (ttlRes.ok && typeof ttlRes.result === "number" && ttlRes.result > 0) {
        retryAfter = ttlRes.result;
      }
      return { count: incr.result, retryAfterSeconds: retryAfter };
    }
  }

  if (memoryBuckets.size > 5000) {
    for (const [k, v] of memoryBuckets) {
      if (v.expiresAt <= nowMs) memoryBuckets.delete(k);
    }
  }

  const current = memoryBuckets.get(key);
  const next: MemoryBucket =
    current && current.expiresAt > nowMs
      ? { count: current.count + 1, expiresAt: current.expiresAt }
      : { count: 1, expiresAt: nowMs + ttlSeconds * 1000 };
  memoryBuckets.set(key, next);
  const retryAfterSeconds = Math.max(1, Math.ceil((next.expiresAt - nowMs) / 1000));
  return { count: next.count, retryAfterSeconds };
}

/**
 * Checks and increments burst (60s) and daily (24h) limits for the caller's hashed IP.
 * Burst breach does NOT burn the caller's daily quota.
 */
export async function checkDemoRateLimit(
  headers: Pick<Headers, "get">,
  options?: DemoRateLimitOptions
): Promise<DemoRateLimitResult> {
  const effectiveOpts = options ?? testOptions;
  const ipHash = hashIpForKey(extractClientIp(headers));
  const burstLimit = getDemoBurstLimitPerMin();
  const dailyLimit = getDemoDailyLimitPerIp();

  const burst = await incrementBucket(
    `raddak:demo:rl:burst:${ipHash}`,
    DEMO_BURST_TTL_SECONDS,
    effectiveOpts
  );
  if (burst.count > burstLimit) {
    return {
      allowed: false,
      reason: "burst",
      retryAfterSeconds: burst.retryAfterSeconds,
    };
  }

  const daily = await incrementBucket(
    `raddak:demo:rl:daily:${ipHash}`,
    DEMO_DAILY_TTL_SECONDS,
    effectiveOpts
  );
  if (daily.count > dailyLimit) {
    return {
      allowed: false,
      reason: "daily",
      retryAfterSeconds: daily.retryAfterSeconds,
    };
  }

  return { allowed: true, retryAfterSeconds: 0 };
}
