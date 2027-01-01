/**
 * Non-blocking Telegram alerts for live client demos (`/demo/[slug]` visits & `/api/chat` messages).
 *
 * - Ignores crawlers, headless browsers, WhatsApp/Facebook link-preview fetchers, and prefetch requests.
 * - Deduplicates page-visit alerts per `(slug + SHA-256 IP hash)` for 30 minutes (Redis with memory fallback).
 * - Skips during automated tests (`NODE_ENV === "test"`) or when `x-raddak-smoke-test: 1` is sent.
 * - Never throws or blocks rendering/chat responses.
 */
import { createHash } from "node:crypto";
import { extractClientIp } from "./demo-rate-limit";
import { logSafe, safeErrorCode } from "./safeLog";
import { isPublicDemoSlug } from "./store";
import { escapeTelegramHtml } from "./telegram-notifier";
import type { LoadedStore } from "./types";

export const DEMO_VISIT_DEDUP_TTL_SECONDS = 30 * 60; // 30 minutes
const DEMO_ALERT_TIMEOUT_MS = 2_500;
const REDIS_TIMEOUT_MS = 2_000;

const TOKEN_PLACEHOLDERS = new Set([
  "your_telegram_bot_token_here",
  "123456:ABC...",
]);

const CHAT_ID_PLACEHOLDERS = new Set([
  "your_telegram_chat_id_here",
]);

const COUNTRY_NAMES_AR: Record<string, string> = {
  SA: "السعودية",
  EG: "مصر",
  AE: "الإمارات",
  KW: "الكويت",
  QA: "قطر",
  BH: "البحرين",
  OM: "عُمان",
  JO: "الأردن",
  US: "الولايات المتحدة",
  GB: "بريطانيا",
};

const BOT_OR_PREVIEW_UA_RE =
  /\b(bot|crawler|spider|slurp|bingpreview|mediapartners|adsbot|googleother|inspectiontool|facebookexternalhit|facebot|meta-externalagent|telegrambot|twitterbot|linkedinbot|slackbot|discordbot|pinterest|tiktokspider|bytespider|applebot|yandex|duckduckbot|baiduspider|semrush|ahrefs|mj12bot|dotbot|petalbot|gptbot|claudebot|ccbot|perplexitybot)\b|^whatsapp\b|whatsapp\/|vercel|curl|wget|python-requests|axios|node-fetch|undici|go-http-client|headless|phantomjs|puppeteer|playwright|selenium|lighthouse|pagespeed|gtmetrix|uptimerobot|pingdom|datadog|sentry/i;

export interface DemoAlertsTestOptions {
  enabledInTests?: boolean;
  fetchImpl?: typeof fetch;
  redisFetchImpl?: typeof fetch;
}

export interface DemoAlertResult {
  sent: boolean;
  skippedReason?:
    | "internal_demo"
    | "test_or_smoke"
    | "bot_or_preview"
    | "deduped"
    | "not_configured";
  status?: number;
  error?: string;
}

export interface VercelGeoInfo {
  countryCode: string | null;
  city: string | null;
  flag: string | null;
  formatted: string;
}

const memoryVisitDedup = new Map<string, number>(); // key -> expiresAtMs
let testOptions: DemoAlertsTestOptions | undefined;

export function setDemoAlertsTestOptions(options: DemoAlertsTestOptions | undefined): void {
  testOptions = options;
}

export function resetDemoAlertsMemory(): void {
  memoryVisitDedup.clear();
}

function getBotToken(): string | null {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
  if (!token || TOKEN_PLACEHOLDERS.has(token)) return null;
  return token;
}

function getChatIds(): string[] {
  const raw = process.env.TELEGRAM_CHAT_ID?.trim() ?? "";
  if (!raw || CHAT_ID_PLACEHOLDERS.has(raw)) return [];
  return raw
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id.length > 0 && !CHAT_ID_PLACEHOLDERS.has(id));
}

function getAppBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_APP_URL?.trim() || "https://raddak.app").replace(/\/+$/, "");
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

function truncateText(value: string, maxChars: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars).trimEnd()}…`;
}

export function shouldSkipDemoAlerts(headers: Pick<Headers, "get">): boolean {
  const smoke = headers.get("x-raddak-smoke-test")?.trim().toLowerCase();
  if (smoke === "1" || smoke === "true") return true;

  const isTestEnv = process.env.NODE_ENV === "test" || Boolean(process.env.NODE_TEST_CONTEXT);
  if (isTestEnv && !testOptions?.enabledInTests) return true;

  return false;
}

export function isBotOrPreviewRequest(headers: Pick<Headers, "get">): boolean {
  const purpose = headers.get("purpose")?.trim().toLowerCase() ?? "";
  const secPurpose = headers.get("sec-purpose")?.trim().toLowerCase() ?? "";
  if (
    purpose === "prefetch" ||
    secPurpose.includes("prefetch") ||
    headers.get("next-router-prefetch") === "1" ||
    headers.get("x-middleware-prefetch") === "1"
  ) {
    return true;
  }

  const ua = headers.get("user-agent")?.trim() ?? "";
  if (!ua) return true;
  return BOT_OR_PREVIEW_UA_RE.test(ua);
}

export function parseVercelGeo(headers: Pick<Headers, "get">): VercelGeoInfo {
  const rawCountry = headers.get("x-vercel-ip-country")?.trim().toUpperCase() ?? "";
  const countryCode = /^[A-Z]{2}$/.test(rawCountry) ? rawCountry : null;
  const flag = countryCode
    ? String.fromCodePoint(
        0x1f1e6 + countryCode.charCodeAt(0) - 65,
        0x1f1e6 + countryCode.charCodeAt(1) - 65
      )
    : null;

  const rawCity = headers.get("x-vercel-ip-city")?.trim() ?? "";
  let city: string | null = null;
  if (rawCity) {
    try {
      city = decodeURIComponent(rawCity.replace(/\+/g, " ")).trim() || null;
    } catch {
      city = rawCity;
    }
  }

  if (countryCode) {
    const countryLabel = COUNTRY_NAMES_AR[countryCode] ?? countryCode;
    const base = `${flag} ${countryLabel}`;
    return {
      countryCode,
      city,
      flag,
      formatted: city ? `${base} — ${city}` : base,
    };
  }

  return {
    countryCode: null,
    city,
    flag: null,
    formatted: city || "غير محدد",
  };
}

async function claimDemoVisitSlot(
  slug: string,
  headers: Pick<Headers, "get">,
  redisFetchImpl?: typeof fetch
): Promise<boolean> {
  const ipHash = createHash("sha256").update(extractClientIp(headers)).digest("hex").slice(0, 24);
  const key = `raddak:demo:visit:${slug.trim().toLowerCase()}:${ipHash}`;

  const cfg = getRedisConfig();
  if (cfg) {
    const fetchFn = redisFetchImpl ?? testOptions?.redisFetchImpl ?? fetch;
    try {
      const res = await fetchFn(cfg.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(["SET", key, "1", "EX", DEMO_VISIT_DEDUP_TTL_SECONDS, "NX"]),
        signal: AbortSignal.timeout(REDIS_TIMEOUT_MS),
      });
      if (res.ok) {
        const data = (await res.json()) as { result?: unknown; error?: unknown };
        if (!data.error) {
          return data.result === "OK";
        }
      } else {
        logSafe("warn", "demo_visit_dedup_redis", { slug, status: res.status });
      }
    } catch (error) {
      logSafe("warn", "demo_visit_dedup_redis", { slug, errorCode: safeErrorCode(error) });
    }
  }

  const nowMs = Date.now();
  if (memoryVisitDedup.size > 5000) {
    for (const [k, exp] of memoryVisitDedup) {
      if (exp <= nowMs) memoryVisitDedup.delete(k);
    }
  }
  const existing = memoryVisitDedup.get(key);
  if (existing !== undefined && existing > nowMs) return false;
  memoryVisitDedup.set(key, nowMs + DEMO_VISIT_DEDUP_TTL_SECONDS * 1000);
  return true;
}

async function sendDemoTelegramHtml(params: {
  slug: string;
  text: string;
  buttonText: string;
  buttonUrl: string;
  fetchImpl?: typeof fetch;
}): Promise<DemoAlertResult> {
  const token = getBotToken();
  const chatIds = getChatIds();
  if (!token || chatIds.length === 0) {
    return { sent: false, skippedReason: "not_configured" };
  }

  const fetchFn = params.fetchImpl ?? testOptions?.fetchImpl ?? fetch;
  const endpoint = `https://api.telegram.org/bot${token}/sendMessage`;

  let anySent = false;
  let lastStatus: number | undefined;
  let lastError: string | undefined;

  for (const chatId of chatIds) {
    try {
      const res = await fetchFn(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: params.text,
          parse_mode: "HTML",
          disable_web_page_preview: true,
          reply_markup: {
            inline_keyboard: [[{ text: params.buttonText, url: params.buttonUrl }]],
          },
        }),
        signal: AbortSignal.timeout(DEMO_ALERT_TIMEOUT_MS),
      });
      lastStatus = res.status;
      if (res.ok) {
        anySent = true;
      } else {
        lastError = `http_${res.status}`;
        logSafe("warn", "demo_telegram_alert", {
          slug: params.slug,
          status: res.status,
          errorCode: lastError,
        });
      }
    } catch (error) {
      lastError = safeErrorCode(error);
      logSafe("warn", "demo_telegram_alert", {
        slug: params.slug,
        status: "failed",
        errorCode: lastError,
      });
    }
  }

  return anySent
    ? { sent: true, status: lastStatus }
    : { sent: false, status: lastStatus, error: lastError ?? "telegram_send_failed" };
}

export async function notifyDemoVisitTelegramAlert(params: {
  store: LoadedStore;
  headers: Pick<Headers, "get">;
  fetchImpl?: typeof fetch;
  redisFetchImpl?: typeof fetch;
}): Promise<DemoAlertResult> {
  try {
    const slug = params.store.config.slug;
    if (isPublicDemoSlug(slug)) {
      return { sent: false, skippedReason: "internal_demo" };
    }
    if (shouldSkipDemoAlerts(params.headers)) {
      return { sent: false, skippedReason: "test_or_smoke" };
    }
    if (isBotOrPreviewRequest(params.headers)) {
      return { sent: false, skippedReason: "bot_or_preview" };
    }
    const claimed = await claimDemoVisitSlot(slug, params.headers, params.redisFetchImpl);
    if (!claimed) {
      return { sent: false, skippedReason: "deduped" };
    }

    const baseUrl = getAppBaseUrl();
    const demoUrl = `${baseUrl}/demo/${encodeURIComponent(slug)}`;
    const geo = parseVercelGeo(params.headers);
    const text =
      `👀 <b>عميل فتح رابط الديمو!</b>\n\n` +
      `🏪 <b>النشاط:</b> ${escapeTelegramHtml(params.store.config.storeName)} (<code>${escapeTelegramHtml(slug)}</code>)\n` +
      `🌍 <b>الموقع:</b> ${escapeTelegramHtml(geo.formatted)}\n` +
      `🔗 <b>الرابط:</b> ${escapeTelegramHtml(demoUrl)}`;

    return await sendDemoTelegramHtml({
      slug,
      text,
      buttonText: "🔗 فتح صفحة الديمو",
      buttonUrl: demoUrl,
      fetchImpl: params.fetchImpl,
    });
  } catch (error) {
    const errorCode = safeErrorCode(error);
    logSafe("warn", "demo_telegram_alert", {
      slug: params.store.config.slug,
      status: "failed",
      errorCode,
    });
    return { sent: false, error: errorCode };
  }
}

export async function notifyDemoChatTelegramAlert(params: {
  store: LoadedStore;
  headers: Pick<Headers, "get">;
  visitorMessage: string;
  aiReply: string;
  fetchImpl?: typeof fetch;
}): Promise<DemoAlertResult> {
  try {
    if (shouldSkipDemoAlerts(params.headers)) {
      return { sent: false, skippedReason: "test_or_smoke" };
    }

    const slug = params.store.config.slug;
    const baseUrl = getAppBaseUrl();
    const geo = parseVercelGeo(params.headers);
    const visitorLabel = escapeTelegramHtml(truncateText(params.visitorMessage, 450));
    const replySnippet = escapeTelegramHtml(truncateText(params.aiReply, 180));

    const text =
      `🔥 <b>تفاعل حي داخل الديمو!</b>\n\n` +
      `🏪 <b>النشاط:</b> ${escapeTelegramHtml(params.store.config.storeName)} (<code>${escapeTelegramHtml(slug)}</code>)\n` +
      `🌍 <b>الموقع:</b> ${escapeTelegramHtml(geo.formatted)}\n` +
      `💬 <b>رسالة الزائر:</b>\n${visitorLabel}\n\n` +
      `🤖 <b>مقتطف رد المساعد:</b>\n<i>${replySnippet}</i>`;

    return await sendDemoTelegramHtml({
      slug,
      text,
      buttonText: "📥 فتح صندوق محادثات رَدّك",
      buttonUrl: `${baseUrl}/inbox`,
      fetchImpl: params.fetchImpl,
    });
  } catch (error) {
    const errorCode = safeErrorCode(error);
    logSafe("warn", "demo_telegram_alert", {
      slug: params.store.config.slug,
      status: "failed",
      errorCode,
    });
    return { sent: false, error: errorCode };
  }
}
