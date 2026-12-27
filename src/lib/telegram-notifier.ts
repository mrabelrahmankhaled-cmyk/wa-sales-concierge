import { isWhatsAppBsuid, normalizeWhatsAppPhone } from "./inbox-store";
import { formatOrderLines } from "./orders";
import { isRegisteredOrderText } from "./orderText";
import { logSafe, safeErrorCode } from "./safeLog";
import type { OrderDetails } from "./types";
import { normalizeEnvSlug } from "./whatsappTenants";

const TELEGRAM_TIMEOUT_MS = 5_000;
const IMPORTANT_COOLDOWN_MS = 30 * 60 * 1_000;

const TOKEN_PLACEHOLDERS = new Set([
  "your_telegram_bot_token_here",
  "123456:ABC...",
]);

const CHAT_ID_PLACEHOLDERS = new Set([
  "your_telegram_chat_id_here",
]);

export type TelegramNotifyMode = "all" | "important";

export interface TelegramInboundAlertInput {
  storeSlug: string;
  phone: string;
  customerName?: string;
  inboundText: string;
  aiReply?: string;
  aiPaused: boolean;
  handedOff: boolean;
  hasBooking?: boolean;
  isNewLead: boolean;
  isMedia?: boolean;
  lastPriorTimestamp?: string;
  fetchImpl?: typeof fetch;
}

export interface TelegramNotifyResult {
  ok: boolean;
  sent: boolean;
  status?: number;
  skippedReason?: "not_configured" | "filtered_by_mode";
  error?: string;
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

/** Optional chat of the business's own team, e.g. TELEGRAM_CHAT_ID_LAMSA_JEDDAH, alerted besides the admin chat. */
function getTeamChatIds(slug: string): string[] {
  const team = (process.env[`TELEGRAM_CHAT_ID_${normalizeEnvSlug(slug)}`] ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  return Array.from(new Set([...team, ...getChatIds()]));
}

function getNotifyMode(): TelegramNotifyMode {
  const raw = process.env.TELEGRAM_NOTIFY_MODE?.trim().toLowerCase();
  return raw === "important" ? "important" : "all";
}

function getAppBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_APP_URL?.trim() || "https://raddak.app").replace(/\/+$/, "");
}

export function isTelegramConfigured(): boolean {
  return Boolean(getBotToken() && getChatIds().length > 0);
}

export function escapeTelegramHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function truncateText(value: string, maxChars: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars).trimEnd()}…`;
}

function formatPhoneForTelegram(phone: string): string {
  const normalized = normalizeWhatsAppPhone(phone) || phone.trim();
  if (isWhatsAppBsuid(normalized)) {
    return normalized;
  }
  const digits = normalized.replace(/\D/g, "");
  if (digits.startsWith("966") && digits.length === 12) {
    return `+966 ${digits.slice(3, 5)} ${digits.slice(5, 8)} ${digits.slice(8)}`;
  }
  return digits ? `+${digits}` : phone.trim();
}

export function buildInboxDeepLink(phone: string): string {
  const baseUrl = getAppBaseUrl();
  const targetPhone = normalizeWhatsAppPhone(phone) || phone.trim();
  return `${baseUrl}/inbox?phone=${encodeURIComponent(targetPhone)}`;
}

function shouldSendForMode(input: TelegramInboundAlertInput): boolean {
  if (getNotifyMode() !== "important") return true;
  if (input.isNewLead || input.handedOff || input.aiPaused || input.hasBooking || input.isMedia) {
    return true;
  }
  if (!input.lastPriorTimestamp) return true;
  const lastMs = Date.parse(input.lastPriorTimestamp);
  if (Number.isNaN(lastMs)) return true;
  return Date.now() - lastMs >= IMPORTANT_COOLDOWN_MS;
}

function buildInboundAlertHtml(input: TelegramInboundAlertInput): string {
  let header: string;
  if (input.handedOff) {
    header = "🚨 <b>طلب تدخل بشري فوري — رَدّك</b>";
  } else if (input.aiPaused) {
    header = "👤 <b>رسالة من عميل (البوت متوقف — بانتظار ردك)</b>";
  } else if (input.hasBooking && isRegisteredOrderText(input.aiReply)) {
    header = "🛒 <b>العميل أكد طلبه — رَدّك</b>";
  } else if (input.hasBooking) {
    header = "📅 <b>طلب حجز / ديمو جديد — رَدّك</b>";
  } else if (input.isNewLead) {
    header = "🆕 <b>عميل جديد على واتساب رَدّك!</b>";
  } else if (input.isMedia) {
    header = "📎 <b>وسائط / رسالة صوتية على واتساب رَدّك</b>";
  } else {
    header = "💬 <b>رسالة واردة على واتساب رَدّك</b>";
  }

  const customerLabel = escapeTelegramHtml(input.customerName?.trim() || "بدون اسم محفوظ");
  const phoneLabel = escapeTelegramHtml(formatPhoneForTelegram(input.phone));
  const inboundLabel = escapeTelegramHtml(truncateText(input.inboundText, 700));

  let body =
    `${header}\n\n` +
    `👤 <b>العميل:</b> ${customerLabel}\n` +
    `📱 <b>الرقم/المعرّف:</b> <code>${phoneLabel}</code>\n` +
    `📩 <b>رسالة العميل:</b>\n${inboundLabel}`;

  if (input.aiReply?.trim()) {
    body += `\n\n🤖 <b>رد المساعد الذكي:</b>\n<i>${escapeTelegramHtml(truncateText(input.aiReply, 500))}</i>`;
  }

  if (input.handedOff) {
    body += "\n\n⏸️ <i>تم إيقاف البوت تلقائياً لتتولى المحادثة.</i>";
  } else if (input.aiPaused) {
    body += "\n\n⏸️ <i>البوت متوقف حالياً — العميل بانتظار ردك البشري.</i>";
  } else {
    body += "\n\n✅ <i>البوت نشط وردّ تلقائياً.</i>";
  }

  return body;
}

async function postTelegramMessage(params: {
  token: string;
  chatIds: string[];
  text: string;
  buttonText: string;
  buttonUrl: string;
  slug: string;
  fetchImpl?: typeof fetch;
}): Promise<TelegramNotifyResult> {
  const fetchFn = params.fetchImpl ?? fetch;
  const endpoint = `https://api.telegram.org/bot${params.token}/sendMessage`;

  let anySent = false;
  let lastStatus: number | undefined;
  let lastError: string | undefined;

  for (const chatId of params.chatIds) {
    const started = Date.now();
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
        signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
      });

      lastStatus = res.status;
      if (res.ok) {
        anySent = true;
        logSafe("info", "telegram_notify", {
          slug: params.slug,
          status: res.status,
          latencyMs: Date.now() - started,
        });
      } else {
        let errorCode = `http_${res.status}`;
        try {
          const data = (await res.json()) as { error_code?: unknown };
          if (data?.error_code !== undefined) errorCode = `tg_${String(data.error_code)}`;
        } catch {
          // ignore unparsable response body
        }
        lastError = errorCode;
        logSafe("warn", "telegram_notify", {
          slug: params.slug,
          status: res.status,
          errorCode,
          latencyMs: Date.now() - started,
        });
      }
    } catch (error) {
      lastError = safeErrorCode(error);
      logSafe("warn", "telegram_notify", {
        slug: params.slug,
        status: "failed",
        errorCode: lastError,
        latencyMs: Date.now() - started,
      });
    }
  }

  return anySent
    ? { ok: true, sent: true, status: lastStatus }
    : { ok: false, sent: false, status: lastStatus, error: lastError ?? "telegram_send_failed" };
}

export async function notifyTelegramInboundAlert(
  input: TelegramInboundAlertInput
): Promise<TelegramNotifyResult> {
  const token = getBotToken();
  const chatIds = getChatIds();
  if (!token || chatIds.length === 0) {
    return { ok: false, sent: false, skippedReason: "not_configured" };
  }
  if (!shouldSendForMode(input)) {
    return { ok: true, sent: false, skippedReason: "filtered_by_mode" };
  }

  try {
    return await postTelegramMessage({
      token,
      chatIds,
      text: buildInboundAlertHtml(input),
      buttonText: "💬 فتح المحادثة والرد من الصندوق",
      buttonUrl: buildInboxDeepLink(input.phone),
      slug: input.storeSlug,
      fetchImpl: input.fetchImpl,
    });
  } catch (error) {
    const errorCode = safeErrorCode(error);
    logSafe("warn", "telegram_notify", {
      slug: input.storeSlug,
      status: "failed",
      errorCode,
    });
    return { ok: false, sent: false, error: errorCode };
  }
}

/** Structured order / lead alert for the business team. */
export async function sendTelegramOrderAlert(params: {
  storeSlug: string;
  storeName: string;
  referenceId: string;
  order: OrderDetails;
  conversationPhone?: string;
  fetchImpl?: typeof fetch;
}): Promise<TelegramNotifyResult> {
  const token = getBotToken();
  const chatIds = getTeamChatIds(params.storeSlug);
  if (!token || chatIds.length === 0) return { ok: false, sent: false, skippedReason: "not_configured" };

  const { order } = params;
  const lines =
    order.kind === "order"
      ? formatOrderLines(order).map((l) => l.replace(/\*/g, ""))
      : [
          `• المطلوب: ${order.notes ?? ""}`,
          `• الاسم: ${order.customerName}`,
          `• الجوال: ${order.phone}`,
          ...(order.deliveryLocation ? [`• الموقع: ${order.deliveryLocation}`] : []),
        ];
  const title = order.kind === "order" ? "🛒 <b>طلب جديد" : "🙋 <b>عميل مهتم جديد";
  const inboxUrl = `${getAppBaseUrl()}/inbox/${encodeURIComponent(params.storeSlug)}`;

  return postTelegramMessage({
    token,
    chatIds,
    text:
      `${title} — ${escapeTelegramHtml(params.storeName)}</b>\n` +
      `رقم الطلب: <code>${escapeTelegramHtml(params.referenceId)}</code>\n\n` +
      `${lines.map(escapeTelegramHtml).join("\n")}\n\n` +
      "⏳ <i>بانتظار تأكيد الفريق مع العميل.</i>",
    buttonText: "💬 فتح المحادثة",
    buttonUrl: params.conversationPhone
      ? `${inboxUrl}?phone=${encodeURIComponent(normalizeWhatsAppPhone(params.conversationPhone) || params.conversationPhone)}`
      : inboxUrl,
    slug: params.storeSlug,
    fetchImpl: params.fetchImpl,
  });
}

export async function sendTelegramTestNotification(opts?: {
  fetchImpl?: typeof fetch;
}): Promise<TelegramNotifyResult> {
  const token = getBotToken();
  const chatIds = getChatIds();
  if (!token || chatIds.length === 0) {
    return { ok: false, sent: false, error: "telegram_not_configured" };
  }

  const baseUrl = getAppBaseUrl();
  const text =
    "✅ <b>تم تفعيل إشعارات رَدّك الفورية بنجاح!</b>\n\n" +
    "ستصلك هنا تنبيهات فورية عند دخول عميل جديد أو طلب تدخل بشري أو إرسال رسالة أثناء إيقاف البوت، مع زر مباشر لفتح المحادثة في الصندوق.";

  return postTelegramMessage({
    token,
    chatIds,
    text,
    buttonText: "📥 فتح صندوق محادثات رَدّك",
    buttonUrl: `${baseUrl}/inbox`,
    slug: "raddak-sales",
    fetchImpl: opts?.fetchImpl,
  });
}

function extFromMimeType(mimeType: string | undefined, fallbackMediaType: string): string {
  const mime = (mimeType ?? "").toLowerCase().split(";")[0].trim();
  const map: Record<string, string> = {
    "application/pdf": "pdf",
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "audio/ogg": "ogg",
    "audio/mpeg": "mp3",
    "audio/mp4": "m4a",
    "audio/aac": "aac",
    "video/mp4": "mp4",
    "text/csv": "csv",
    "text/plain": "txt",
    "application/json": "json",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
    "application/vnd.ms-excel": "xls",
  };
  if (map[mime]) return map[mime];
  if (fallbackMediaType === "image") return "jpg";
  if (fallbackMediaType === "audio" || fallbackMediaType === "voice") return "ogg";
  if (fallbackMediaType === "video") return "mp4";
  return "bin";
}

function sanitizeAttachmentFilename(raw: string): string {
  const cleaned = raw.replace(/[\\/:*?"<>|\r\n]+/g, "_").trim();
  return cleaned.length > 0 ? cleaned.slice(0, 120) : "attachment.bin";
}

/**
 * Sends a file attachment (e.g., `<slug>-intake.json` or a WhatsApp price-list PDF/image)
 * to all configured Telegram admin chat IDs via `sendDocument`. Never throws or logs PII.
 */
export async function sendTelegramDocumentAlert(params: {
  filename: string;
  mimeType: string;
  content: Uint8Array | string;
  captionHtml: string;
  buttonText: string;
  buttonUrl: string;
  slug: string;
  fetchImpl?: typeof fetch;
}): Promise<TelegramNotifyResult> {
  const token = getBotToken();
  const chatIds = getChatIds();
  if (!token || chatIds.length === 0) {
    return { ok: false, sent: false, skippedReason: "not_configured" };
  }

  const fetchFn = params.fetchImpl ?? fetch;
  const endpoint = `https://api.telegram.org/bot${token}/sendDocument`;
  const safeName = sanitizeAttachmentFilename(params.filename);
  const safeCaption =
    params.captionHtml.length <= 1000
      ? params.captionHtml
      : `${params.captionHtml.slice(0, 997)}…`;
  const blobPart =
    typeof params.content === "string"
      ? params.content
      : new Uint8Array(params.content);

  let anySent = false;
  let lastStatus: number | undefined;
  let lastError: string | undefined;

  for (const chatId of chatIds) {
    const started = Date.now();
    try {
      const form = new FormData();
      form.append("chat_id", chatId);
      form.append("document", new Blob([blobPart], { type: params.mimeType }), safeName);
      form.append("caption", safeCaption);
      form.append("parse_mode", "HTML");
      form.append(
        "reply_markup",
        JSON.stringify({
          inline_keyboard: [[{ text: params.buttonText, url: params.buttonUrl }]],
        })
      );

      const res = await fetchFn(endpoint, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(10_000),
      });

      lastStatus = res.status;
      if (res.ok) {
        anySent = true;
        logSafe("info", "telegram_doc_notify", {
          slug: params.slug,
          status: res.status,
          latencyMs: Date.now() - started,
        });
      } else {
        let errorCode = `http_${res.status}`;
        try {
          const data = (await res.json()) as { error_code?: unknown };
          if (data?.error_code !== undefined) errorCode = `tg_${String(data.error_code)}`;
        } catch {
          // ignore unparsable response body
        }
        lastError = errorCode;
        logSafe("warn", "telegram_doc_notify", {
          slug: params.slug,
          status: res.status,
          errorCode,
          latencyMs: Date.now() - started,
        });
      }
    } catch (error) {
      lastError = safeErrorCode(error);
      logSafe("warn", "telegram_doc_notify", {
        slug: params.slug,
        status: "failed",
        errorCode: lastError,
        latencyMs: Date.now() - started,
      });
    }
  }

  return anySent
    ? { ok: true, sent: true, status: lastStatus }
    : { ok: false, sent: false, status: lastStatus, error: lastError ?? "telegram_doc_send_failed" };
}

/**
 * Downloads an inbound WhatsApp media file (e.g. a clinic's price-list PDF or photo) from Meta Graph API
 * and forwards the binary directly to Telegram admins via `sendDocument`. Never throws or logs PII.
 */
export async function forwardWhatsAppMediaToTelegram(params: {
  storeSlug: string;
  phone: string;
  customerName?: string;
  mediaId: string;
  mediaType: string;
  mimeType?: string;
  filename?: string;
  caption?: string;
  accessToken?: string;
  aiPaused: boolean;
  fetchImpl?: typeof fetch;
}): Promise<TelegramNotifyResult> {
  if (!isTelegramConfigured()) {
    return { ok: false, sent: false, skippedReason: "not_configured" };
  }
  const accessToken = params.accessToken?.trim() || process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  const mediaId = params.mediaId.trim();
  if (!accessToken || !mediaId) {
    return { ok: false, sent: false, error: "media_credentials_missing" };
  }

  const fetchFn = params.fetchImpl ?? fetch;
  try {
    const metaRes = await fetchFn(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(mediaId)}`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(5_000),
      }
    );
    if (!metaRes.ok) {
      logSafe("warn", "whatsapp_media_fetch", {
        slug: params.storeSlug,
        status: metaRes.status,
        reason: "meta_lookup_failed",
      });
      return { ok: false, sent: false, status: metaRes.status, error: "media_lookup_failed" };
    }

    const meta = (await metaRes.json()) as {
      url?: string;
      mime_type?: string;
      file_size?: number;
    };
    if (!meta?.url || (typeof meta.file_size === "number" && meta.file_size > 15 * 1024 * 1024)) {
      return { ok: false, sent: false, error: "media_unavailable_or_too_large" };
    }

    const binRes = await fetchFn(meta.url, {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!binRes.ok) {
      logSafe("warn", "whatsapp_media_fetch", {
        slug: params.storeSlug,
        status: binRes.status,
        reason: "media_download_failed",
      });
      return { ok: false, sent: false, status: binRes.status, error: "media_download_failed" };
    }

    const bytes = new Uint8Array(await binRes.arrayBuffer());
    const mimeType = (params.mimeType || meta.mime_type || "application/octet-stream").trim();
    const ext = extFromMimeType(mimeType, params.mediaType);
    const filename = params.filename?.trim() || `whatsapp-${params.mediaType}-${Date.now()}.${ext}`;

    const customerLabel = escapeTelegramHtml(params.customerName?.trim() || "بدون اسم محفوظ");
    const phoneLabel = escapeTelegramHtml(formatPhoneForTelegram(params.phone));
    const typeLabel = escapeTelegramHtml(params.mediaType);
    let captionHtml =
      `📎 <b>ملف / وسائط واردة على واتساب رَدّك</b>\n\n` +
      `👤 <b>العميل:</b> ${customerLabel}\n` +
      `📱 <b>الرقم/المعرّف:</b> <code>${phoneLabel}</code>\n` +
      `🗂️ <b>النوع:</b> ${typeLabel}`;

    if (params.caption?.trim()) {
      captionHtml += `\n💬 <b>الوصف:</b> ${escapeTelegramHtml(truncateText(params.caption, 400))}`;
    }
    captionHtml += params.aiPaused
      ? "\n\n⏸️ <i>البوت متوقف حالياً — بانتظار ردك البشري.</i>"
      : "\n\n✅ <i>تم استلام المرفق وتوجيهه لفريق التجهيز.</i>";

    return await sendTelegramDocumentAlert({
      filename,
      mimeType,
      content: bytes,
      captionHtml,
      buttonText: "💬 فتح المحادثة والرد من الصندوق",
      buttonUrl: buildInboxDeepLink(params.phone),
      slug: params.storeSlug,
      fetchImpl: fetchFn,
    });
  } catch (error) {
    const errorCode = safeErrorCode(error);
    logSafe("warn", "whatsapp_media_fetch", {
      slug: params.storeSlug,
      status: "failed",
      errorCode,
    });
    return { ok: false, sent: false, error: errorCode };
  }
}
