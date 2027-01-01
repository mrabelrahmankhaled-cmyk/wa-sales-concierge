import { z } from "zod";
import {
  addSpamStrike,
  buildDailyCapReply,
  buildOffTopicPausedNote,
  DAILY_CAP_NOTE,
  hasBusinessIntent,
  isRepeatedShortFillerAbuse,
  isSocialLinkSpam,
  REPEATED_FILLER_REASON,
  resetDailyAiReplies,
  SPAM_FIRST_REPLY,
  SPAM_PAUSED_NOTE,
  takeDailyAiReply,
} from "./abuseGuard";
import {
  buildWhatsAppDelayFallbackReply,
  clearSessionHistory,
  detachWhatsappUrlPunctuation,
  getSessionTurns,
  isRaddakSalesStore,
  runSalesAgent,
  WEBHOOK_AI_BUDGET_MS,
  type GenAIClientLike,
} from "./agent";
import { notifyBookingFromAgentResult } from "./bookingNotifier";
import type { ClinicOnboardingSubmission } from "./clinicOnboarding";
import { resetDedupMemory } from "./dedup";
import { processClinicOnboardingIntake } from "./onboarding-pipeline";
import {
  claimWaMessageId,
  getInboxConversation,
  getInboxMessages,
  isWhatsAppBsuid,
  normalizeWhatsAppPhone,
  recordInboundMessage,
  recordOutboundMessage,
  recordSystemNote,
  resetInboxMemoryStore,
  setInboxMessageReaction,
  updateInboxConversationState,
  updateOutboundMessageStatus,
  WA_DEDUP_TTL_SECONDS,
  type MessageDeliveryStatus,
} from "./inbox-store";
import { logSafe, safeErrorCode } from "./safeLog";
import { getGeneralBusinessType, isClinicStore, isDemoStore, isOrderStore, loadStore } from "./store";
import {
  forwardWhatsAppMediaToTelegram,
  isTelegramConfigured,
  notifyTelegramInboundAlert,
} from "./telegram-notifier";
import type { LoadedStore } from "./types";
import { resolveWhatsAppTenant } from "./whatsappTenants";

const GRAPH_SEND_TIMEOUT_MS = 5000;
const NON_TEXT_INBOX_LABEL = "[رسالة صوتية / وسائط]";
const SYSTEM_EVENT_INBOX_LABEL = "[رسالة نظام / محتوى غير مدعوم من ميتا]";
const REACTION_INBOX_LABEL = "[تفاعل على رسالة]";

const SILENT_SYSTEM_MESSAGE_TYPES = new Set([
  "unsupported",
  "system",
  "reaction",
  "ephemeral",
  "unknown",
]);

function isSilentSystemMessageType(type: string): boolean {
  return SILENT_SYSTEM_MESSAGE_TYPES.has(type.trim().toLowerCase());
}

/** Clears in-memory dedup and inbox fallbacks (test helper; Redis keys are TTL-managed). */
export function resetWebhookDeduplication(): void {
  resetDedupMemory();
  resetInboxMemoryStore();
}

export const WhatsAppMessageSchema = z
  .object({
    id: z.string().min(1),
    from: z.string().nullable().optional(),
    from_user_id: z.string().nullable().optional(),
    timestamp: z.union([z.string(), z.number()]).nullable().optional(),
    type: z.string().nullable().optional(),
    text: z
      .object({
        body: z.string().nullable().optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

export const WhatsAppContactSchema = z
  .object({
    wa_id: z.string().nullable().optional(),
    user_id: z.string().nullable().optional(),
    profile: z
      .object({
        name: z.string().nullable().optional(),
        username: z.string().nullable().optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

/**
 * Resilient top-level schema compatible with Meta WhatsApp Cloud API v21.0–v27.0 payloads
 * (including nullable fields, BSUIDs, numeric timestamps, and non-message events such as
 * statuses / security / account_update).
 */
export const WhatsAppWebhookPayloadSchema = z
  .object({
    object: z.unknown().optional(),
    entry: z.array(z.unknown()).nullable().optional(),
  })
  .passthrough();

export interface ExtractedWhatsAppMessage {
  id: string;
  from: string;
  type: string;
  textBody?: string;
  phoneNumberId?: string;
  customerName?: string;
  contextMessageId?: string;
  reactionTargetId?: string;
  reactionEmoji?: string;
  mediaId?: string;
  mediaMimeType?: string;
  mediaFilename?: string;
  mediaCaption?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const t = value.trim();
    return t.length > 0 ? t : undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

export interface ExtractedWhatsAppEcho {
  id: string;
  to: string;
  type: string;
  textBody?: string;
  phoneNumberId?: string;
  reactionTargetId?: string;
  reactionEmoji?: string;
}

/**
 * Extracts Meta WhatsApp Coexistence outbound echoes (`smb_message_echoes` / `message_echoes`)
 * emitted when clinic reception staff reply directly from the WhatsApp Business mobile app.
 */
export function extractWhatsAppMessageEchoes(payload: unknown): ExtractedWhatsAppEcho[] {
  const root = asRecord(payload);
  if (!root || !Array.isArray(root.entry)) {
    return [];
  }

  const echoes: ExtractedWhatsAppEcho[] = [];
  for (const rawEntry of root.entry) {
    const entry = asRecord(rawEntry);
    if (!entry || !Array.isArray(entry.changes)) continue;

    for (const rawChange of entry.changes) {
      const change = asRecord(rawChange);
      const value = change ? asRecord(change.value) : null;
      if (!value) continue;

      const list = Array.isArray(value.message_echoes)
        ? value.message_echoes
        : Array.isArray(value.smb_message_echoes)
          ? value.smb_message_echoes
          : null;
      if (!list) continue;

      const metadata = asRecord(value.metadata);
      const phoneNumberId = metadata ? nonEmptyString(metadata.phone_number_id) : undefined;

      for (const rawEcho of list) {
        const echo = asRecord(rawEcho);
        if (!echo) continue;

        const id = nonEmptyString(echo.id);
        const toPhone = nonEmptyString(echo.to);
        const toUserId = nonEmptyString(echo.to_user_id);
        const to = toPhone ?? toUserId;
        if (!id || !to) continue;

        const type = nonEmptyString(echo.type) ?? "unknown";
        const textObj = asRecord(echo.text);
        const textBody = type === "text" && typeof textObj?.body === "string" ? textObj.body : undefined;
        const reactionObj = type === "reaction" ? asRecord(echo.reaction) : null;
        const reactionTargetId = reactionObj ? nonEmptyString(reactionObj.message_id) : undefined;
        const reactionEmoji =
          reactionObj && typeof reactionObj.emoji === "string" ? reactionObj.emoji : undefined;

        echoes.push({
          id,
          to,
          type,
          textBody,
          phoneNumberId,
          ...(reactionTargetId ? { reactionTargetId } : {}),
          ...(reactionEmoji !== undefined ? { reactionEmoji } : {}),
        });
      }
    }
  }
  return echoes;
}

function getCoexistenceAutoResumeMs(): number {
  const raw = Number(process.env.COEXISTENCE_AUTO_RESUME_HOURS?.trim() || "12");
  const hours = Number.isFinite(raw) && raw > 0 ? raw : 12;
  return hours * 60 * 60 * 1000;
}

export interface ExtractedWhatsAppStatus {
  id: string;
  status: MessageDeliveryStatus;
  timestampIso?: string;
  phoneNumberId?: string;
  errorCode?: string;
  errorMessage?: string;
}

const VALID_DELIVERY_STATUSES = new Set<MessageDeliveryStatus>([
  "sent",
  "delivered",
  "read",
  "failed",
]);

function parseMetaTimestampIso(raw: unknown): string | undefined {
  const str = nonEmptyString(raw);
  if (!str) return undefined;
  const num = Number(str);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  const ms = num >= 1e12 ? num : num * 1000;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

function sanitizeStatusErrorText(raw: string): string {
  return raw.replace(/\d{7,}/g, "[redacted]").replace(/\s+/g, " ").trim().slice(0, 180);
}

/**
 * Extracts Meta WhatsApp Cloud API delivery/read status updates (`value.statuses[]`)
 * for outbound messages (`sent`, `delivered`, `read`, `failed`).
 */
export function extractWhatsAppStatuses(payload: unknown): ExtractedWhatsAppStatus[] {
  const root = asRecord(payload);
  if (!root || !Array.isArray(root.entry)) {
    return [];
  }

  const statuses: ExtractedWhatsAppStatus[] = [];
  for (const rawEntry of root.entry) {
    const entry = asRecord(rawEntry);
    if (!entry || !Array.isArray(entry.changes)) continue;

    for (const rawChange of entry.changes) {
      const change = asRecord(rawChange);
      const value = change ? asRecord(change.value) : null;
      if (!value || !Array.isArray(value.statuses)) continue;

      const metadata = asRecord(value.metadata);
      const phoneNumberId = metadata ? nonEmptyString(metadata.phone_number_id) : undefined;

      for (const rawStatus of value.statuses) {
        const st = asRecord(rawStatus);
        if (!st) continue;

        const id = nonEmptyString(st.id);
        const statusStr = nonEmptyString(st.status)?.toLowerCase() as
          | MessageDeliveryStatus
          | undefined;
        if (!id || !statusStr || !VALID_DELIVERY_STATUSES.has(statusStr)) continue;

        const timestampIso = parseMetaTimestampIso(st.timestamp);
        const errorsArr = Array.isArray(st.errors) ? st.errors : [];
        const err0 = errorsArr.length > 0 ? asRecord(errorsArr[0]) : null;
        const errorCode = err0 ? nonEmptyString(err0.code) : undefined;
        const errData = err0 ? asRecord(err0.error_data) : null;
        const rawErrMsg =
          nonEmptyString(errData?.details) ??
          nonEmptyString(err0?.title) ??
          nonEmptyString(err0?.message);
        const errorMessage = rawErrMsg ? sanitizeStatusErrorText(rawErrMsg) : undefined;

        statuses.push({
          id,
          status: statusStr,
          ...(timestampIso ? { timestampIso } : {}),
          ...(phoneNumberId ? { phoneNumberId } : {}),
          ...(errorCode ? { errorCode } : {}),
          ...(errorMessage ? { errorMessage } : {}),
        });
      }
    }
  }
  return statuses;
}

/**
 * Safely validates and extracts incoming user messages from Meta WhatsApp Cloud API payloads
 * (v21.0–v27.0), gracefully skipping non-message changes or malformed items without failing the batch.
 */
export function extractWhatsAppMessages(payload: unknown): ExtractedWhatsAppMessage[] {
  const root = asRecord(payload);
  if (!root || !Array.isArray(root.entry)) {
    return [];
  }

  const extracted: ExtractedWhatsAppMessage[] = [];
  for (const rawEntry of root.entry) {
    const entry = asRecord(rawEntry);
    if (!entry || !Array.isArray(entry.changes)) continue;

    for (const rawChange of entry.changes) {
      const change = asRecord(rawChange);
      const value = change ? asRecord(change.value) : null;
      if (!value || !Array.isArray(value.messages)) continue;

      const metadata = asRecord(value.metadata);
      const phoneNumberId = metadata ? nonEmptyString(metadata.phone_number_id) : undefined;
      const contacts = Array.isArray(value.contacts)
        ? value.contacts.map(asRecord).filter((c): c is Record<string, unknown> => c !== null)
        : [];

      for (const rawMsg of value.messages) {
        const msg = asRecord(rawMsg);
        if (!msg) continue;

        const id = nonEmptyString(msg.id);
        const fromPhone = nonEmptyString(msg.from);
        const fromUserId = nonEmptyString(msg.from_user_id);
        const from = fromPhone ?? fromUserId;
        if (!id || !from) continue;

        const type = nonEmptyString(msg.type) ?? "unknown";
        const textObj = asRecord(msg.text);
        let textBody: string | undefined;
        if (type === "text" && typeof textObj?.body === "string") {
          textBody = textObj.body;
        } else if (type === "button") {
          const btnObj = asRecord(msg.button);
          textBody = nonEmptyString(btnObj?.text) ?? nonEmptyString(btnObj?.payload);
        } else if (type === "interactive") {
          const interactiveObj = asRecord(msg.interactive);
          const buttonReply = interactiveObj ? asRecord(interactiveObj.button_reply) : null;
          const listReply = interactiveObj ? asRecord(interactiveObj.list_reply) : null;
          textBody =
            nonEmptyString(buttonReply?.title) ?? nonEmptyString(listReply?.title);
        }

        const matchedContact =
          contacts.find(
            (c) =>
              (fromPhone && nonEmptyString(c.wa_id) === fromPhone) ||
              (fromUserId && nonEmptyString(c.user_id) === fromUserId)
          ) ?? (contacts.length === 1 ? contacts[0] : undefined);
        const profile = matchedContact ? asRecord(matchedContact.profile) : null;
        const customerName =
          nonEmptyString(profile?.name) ?? nonEmptyString(profile?.username);

        const contextObj = asRecord(msg.context);
        const contextMessageId = contextObj ? nonEmptyString(contextObj.id) : undefined;
        const reactionObj = type === "reaction" ? asRecord(msg.reaction) : null;
        const reactionTargetId = reactionObj ? nonEmptyString(reactionObj.message_id) : undefined;
        const reactionEmoji =
          reactionObj && typeof reactionObj.emoji === "string" ? reactionObj.emoji : undefined;

        const mediaTypes = new Set(["image", "document", "audio", "voice", "video"]);
        const mediaObj = mediaTypes.has(type) ? asRecord(msg[type]) : null;
        const mediaId = mediaObj ? nonEmptyString(mediaObj.id) : undefined;
        const mediaMimeType = mediaObj ? nonEmptyString(mediaObj.mime_type) : undefined;
        const mediaFilename = mediaObj ? nonEmptyString(mediaObj.filename) : undefined;
        const mediaCaption = mediaObj ? nonEmptyString(mediaObj.caption) : undefined;

        extracted.push({
          id,
          from,
          type,
          textBody,
          phoneNumberId,
          ...(customerName ? { customerName } : {}),
          ...(contextMessageId ? { contextMessageId } : {}),
          ...(reactionTargetId ? { reactionTargetId } : {}),
          ...(reactionEmoji !== undefined ? { reactionEmoji } : {}),
          ...(mediaId ? { mediaId } : {}),
          ...(mediaMimeType ? { mediaMimeType } : {}),
          ...(mediaFilename ? { mediaFilename } : {}),
          ...(mediaCaption ? { mediaCaption } : {}),
        });
      }
    }
  }
  return extracted;
}

/**
 * Shared outbound WhatsApp Cloud API text sender (Graph API v21.0).
 * Used by both AI webhook replies and human takeover replies in `/inbox`. Never logs PII.
 */
export async function sendWhatsAppTextMessage(params: {
  to: string;
  text: string;
  replyToWaMessageId?: string;
  phoneNumberId?: string;
  accessToken?: string;
  slug?: string;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  sent: boolean;
  status?: number;
  waMessageId?: string;
  error?: string;
}> {
  const accessToken = params.accessToken?.trim() || process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  const phoneId = params.phoneNumberId?.trim() || process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();

  if (!accessToken || !phoneId) {
    logSafe("warn", "whatsapp_send", {
      slug: params.slug,
      reason: "token_or_phone_id_not_configured",
    });
    return { ok: false, sent: false, error: "whatsapp_credentials_missing" };
  }

  const recipient = normalizeWhatsAppPhone(params.to) || params.to.trim();
  const useBsuid = isWhatsAppBsuid(recipient);
  const graphVersion = useBsuid ? "v27.0" : "v21.0";
  const endpoint = `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(phoneId)}/messages`;
  const fetchFn = params.fetchImpl ?? getWebhookDefaultDependencies()?.fetchImpl ?? fetch;
  const started = Date.now();

  const safeText = detachWhatsappUrlPunctuation(params.text);
  const replyContextId = params.replyToWaMessageId?.trim();

  try {
    const response = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        ...(useBsuid ? { recipient } : { to: recipient }),
        ...(replyContextId ? { context: { message_id: replyContextId } } : {}),
        type: "text",
        text: {
          preview_url: true,
          body: safeText,
        },
      }),
      signal: AbortSignal.timeout(GRAPH_SEND_TIMEOUT_MS),
    });

    if (!response.ok) {
      // Only the numeric Graph error code is logged (the error body can echo recipient details).
      let errorCode = "graph_error";
      try {
        const data = (await response.json()) as { error?: { code?: unknown } };
        if (data?.error?.code !== undefined) errorCode = `graph_${String(data.error.code)}`;
      } catch {
        // ignore unparsable body
      }
      logSafe("error", "whatsapp_send", {
        slug: params.slug,
        phoneNumberId: phoneId,
        status: response.status,
        errorCode,
        latencyMs: Date.now() - started,
      });
      return { ok: false, sent: false, status: response.status, error: errorCode };
    }

    let waMessageId: string | undefined;
    try {
      const data = (await response.json()) as { messages?: Array<{ id?: unknown }> };
      if (typeof data?.messages?.[0]?.id === "string") {
        waMessageId = data.messages[0].id;
      }
    } catch {
      // Empty or non-JSON 200 responses still count as sent.
    }

    return { ok: true, sent: true, status: response.status, waMessageId };
  } catch (error) {
    const errorCode = safeErrorCode(error);
    logSafe("error", "whatsapp_send", {
      slug: params.slug,
      phoneNumberId: phoneId,
      status: "failed",
      errorCode,
      latencyMs: Date.now() - started,
    });
    return { ok: false, sent: false, error: errorCode };
  }
}

/**
 * Sends (or removes, when `emoji === ""`) a native WhatsApp emoji reaction on a specific message.
 * Routes BSUIDs to Graph API v27.0 (`recipient`) and phone numbers to v21.0 (`to`).
 */
export async function sendWhatsAppReactionMessage(params: {
  to: string;
  waMessageId: string;
  emoji: string;
  phoneNumberId?: string;
  accessToken?: string;
  slug?: string;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  sent: boolean;
  status?: number;
  waMessageId?: string;
  error?: string;
}> {
  const accessToken = params.accessToken?.trim() || process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  const phoneId = params.phoneNumberId?.trim() || process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();

  if (!accessToken || !phoneId) {
    logSafe("warn", "whatsapp_react", {
      slug: params.slug,
      reason: "token_or_phone_id_not_configured",
    });
    return { ok: false, sent: false, error: "whatsapp_credentials_missing" };
  }

  const recipient = normalizeWhatsAppPhone(params.to) || params.to.trim();
  const useBsuid = isWhatsAppBsuid(recipient);
  const graphVersion = useBsuid ? "v27.0" : "v21.0";
  const endpoint = `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(phoneId)}/messages`;
  const fetchFn = params.fetchImpl ?? getWebhookDefaultDependencies()?.fetchImpl ?? fetch;
  const started = Date.now();

  try {
    const response = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        ...(useBsuid ? { recipient } : { to: recipient }),
        type: "reaction",
        reaction: {
          message_id: params.waMessageId.trim(),
          emoji: params.emoji,
        },
      }),
      signal: AbortSignal.timeout(GRAPH_SEND_TIMEOUT_MS),
    });

    if (!response.ok) {
      let errorCode = "graph_error";
      try {
        const data = (await response.json()) as { error?: { code?: unknown } };
        if (data?.error?.code !== undefined) errorCode = `graph_${String(data.error.code)}`;
      } catch {
        // ignore unparsable body
      }
      logSafe("error", "whatsapp_react", {
        slug: params.slug,
        phoneNumberId: phoneId,
        status: response.status,
        errorCode,
        latencyMs: Date.now() - started,
      });
      return { ok: false, sent: false, status: response.status, error: errorCode };
    }

    let waMessageId: string | undefined;
    try {
      const data = (await response.json()) as { messages?: Array<{ id?: unknown }> };
      if (typeof data?.messages?.[0]?.id === "string") {
        waMessageId = data.messages[0].id;
      }
    } catch {
      // ignore empty body
    }
    return { ok: true, sent: true, status: response.status, waMessageId };
  } catch (error) {
    const errorCode = safeErrorCode(error);
    logSafe("error", "whatsapp_react", {
      slug: params.slug,
      phoneNumberId: phoneId,
      status: "failed",
      errorCode,
      latencyMs: Date.now() - started,
    });
    return { ok: false, sent: false, error: errorCode };
  }
}

/**
 * Backwards-compatible wrapper around `sendWhatsAppTextMessage`.
 */
export async function sendWhatsAppCloudReply(params: {
  to: string;
  body: string;
  phoneNumberId?: string;
  accessToken?: string;
  slug?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ sent: boolean; status?: number }> {
  const res = await sendWhatsAppTextMessage({
    to: params.to,
    text: params.body,
    phoneNumberId: params.phoneNumberId,
    accessToken: params.accessToken,
    slug: params.slug,
    fetchImpl: params.fetchImpl,
  });
  return { sent: res.sent, status: res.status };
}

export interface WebhookDependencies {
  aiClient?: GenAIClientLike;
  fetchImpl?: typeof fetch;
  /** Optional fetch implementation for inbox Redis REST calls (used by offline unit tests). */
  redisFetchImpl?: typeof fetch;
  /** Overall AI budget for this run in ms (default WEBHOOK_AI_BUDGET_MS ≈ 45s). */
  aiBudgetMs?: number;
  /**
   * Optional allow-list of tenant slugs (set by the route after signature verification so a payload
   * signed with tenant A's secret can never drive tenant B).
   */
  allowedSlug?: (slug: string) => boolean;
}

let testDependencies: WebhookDependencies | undefined;

/** Test hook: dependencies used when the HTTP route schedules background processing. */
export function setWebhookTestDependencies(deps: WebhookDependencies | undefined): void {
  testDependencies = deps;
}

export function getWebhookDefaultDependencies(): WebhookDependencies | undefined {
  return testDependencies;
}

function buildNonTextReply(store: LoadedStore): string {
  const { config } = store;
  if (isRaddakSalesStore(config)) {
    return `تم استلام المرفق بنجاح وحوّلناه لفريق التجهيز في *رَدّك* ✅🌿\nإذا كانت هذه تفاصيل منتجاتكم أو خدماتكم وأسعارها ففريقنا بيراجعها فوراً، وللمحادثة السريعة أخدمك هنا عبر الرسائل النصية — ياليت ترسل لي *اسم النشاط والمدينة* عشان نربطها بطلب النسخة التجريبية المجانية!`;
  }
  const businessType = getGeneralBusinessType(config);
  if (businessType) {
    const ask = isOrderStore(config) ? "اسم المنتج أو الصنف اللي تبونه" : "استفساركم أو طلبكم";
    return `يا هلا ومرحباً بكم في ${config.storeName} 🌿\nحالياً أقدر أخدمكم عبر الرسائل النصية فقط 🙏 ياليت ترسلون ${ask} كتابةً، وأبشروا بالرد السريع.`;
  }
  if (isClinicStore(config)) {
    const contact = isDemoStore(config) ? "" : `، أو تواصلوا مباشرة مع الاستقبال على ${config.humanHandoffPhone}`;
    return `يا هلا ومرحباً بكم في ${config.storeName} 🌿\nحالياً أقدر أخدمكم عبر الرسائل النصية فقط 🙏 ياليت ترسلون استفساركم أو طلب الحجز كتابةً${contact}.`;
  }
  return `يا هلا وحياك الله في ${config.storeName} ✨\nحالياً أقدر أخدمك عبر الرسائل النصية فقط 🙏 ياليت ترسل لي استفسارك كتابةً أو كود القطعة (مثل B039) وأبشر بالرد الفوري، أو تواصل مباشرة مع فريق المبيعات على ${config.humanHandoffPhone}.`;
}

/**
 * Core WhatsApp Cloud API processor (runs in the background after the 200 OK ack).
 *
 * Per message: tenant routing by `phone_number_id` → serverless-safe dedup → AI turn under a hard
 * deadline (polite fallback reply on timeout/failure) → Graph reply → idempotent clinic booking delivery.
 */
export async function handleWhatsAppWebhookPost(
  payload: unknown,
  deps?: WebhookDependencies
): Promise<{
  processed: number;
  duplicatesIgnored: number;
  skipped: number;
  statusUpdates: number;
  replies: Array<{ to: string; reply: string; handedOff: boolean }>;
}> {
  const startedAt = Date.now();
  const deadlineAt = startedAt + (deps?.aiBudgetMs ?? WEBHOOK_AI_BUDGET_MS);
  const incomingMessages = extractWhatsAppMessages(payload);
  const incomingEchoes = extractWhatsAppMessageEchoes(payload);
  const incomingStatuses = extractWhatsAppStatuses(payload);

  let processed = 0;
  let duplicatesIgnored = 0;
  let skipped = 0;
  let statusUpdates = 0;
  const replies: Array<{ to: string; reply: string; handedOff: boolean }> = [];

  // Process outbound delivery & read receipts (`statuses[]`) using O(1) wamid reverse lookup
  for (const st of incomingStatuses) {
    if (st.phoneNumberId) {
      const tenant = resolveWhatsAppTenant(st.phoneNumberId);
      if (tenant && deps?.allowedSlug && !deps.allowedSlug(tenant.slug)) {
        skipped += 1;
        continue;
      }
    }
    const redisOpts = deps?.redisFetchImpl ? { fetchImpl: deps.redisFetchImpl } : undefined;
    const res = await updateOutboundMessageStatus(
      {
        waMessageId: st.id,
        status: st.status,
        timestamp: st.timestampIso,
        errorCode: st.errorCode,
        errorMessage: st.errorMessage,
        allowedSlug: deps?.allowedSlug,
      },
      redisOpts
    );
    if (res.updated) {
      statusUpdates += 1;
    } else if (res.reason === "tenant_not_authorized") {
      skipped += 1;
    }
  }

  // Process Coexistence echoes (replies sent by clinic reception staff from the mobile app)
  for (const echo of incomingEchoes) {
    const tenant = resolveWhatsAppTenant(echo.phoneNumberId);
    if (!tenant || (deps?.allowedSlug && !deps.allowedSlug(tenant.slug))) {
      skipped += 1;
      continue;
    }

    const redisOpts = deps?.redisFetchImpl ? { fetchImpl: deps.redisFetchImpl } : undefined;
    const scopedOpts = { ...redisOpts, storeSlug: tenant.slug };

    if (!(await claimWaMessageId(`echo:${echo.id}`, WA_DEDUP_TTL_SECONDS, redisOpts))) {
      duplicatesIgnored += 1;
      continue;
    }

    if (echo.type.trim().toLowerCase() === "reaction" && echo.reactionTargetId) {
      await setInboxMessageReaction(
        {
          phone: echo.to,
          waMessageId: echo.reactionTargetId,
          emoji: echo.reactionEmoji ?? "",
          by: "human",
        },
        scopedOpts
      );
      processed += 1;
      continue;
    }

    const echoText = echo.textBody?.trim() || "[رد من تطبيق واتساب للأعمال]";
    await recordOutboundMessage(
      {
        phone: echo.to,
        storeSlug: tenant.slug,
        sender: "human",
        text: echoText,
        waMessageId: echo.id,
        pauseAi: true,
        pausedReason: "coexistence_app",
        resetUnread: true,
        phoneNumberId: tenant.phoneNumberId,
      },
      scopedOpts
    );

    const normTo = normalizeWhatsAppPhone(echo.to) || echo.to;
    clearSessionHistory(tenant.slug, `wa:${tenant.phoneNumberId}:${normTo}`);
    processed += 1;
    logSafe("info", "whatsapp_coexistence_echo", {
      slug: tenant.slug,
      status: "ai_paused_by_mobile_app",
    });
  }

  for (const msg of incomingMessages) {
    const tenant = resolveWhatsAppTenant(msg.phoneNumberId);
    if (!tenant || (deps?.allowedSlug && !deps.allowedSlug(tenant.slug))) {
      if (tenant) {
        logSafe("warn", "whatsapp_tenant_not_authorized", { slug: tenant.slug, phoneNumberId: tenant.phoneNumberId });
      }
      skipped += 1;
      continue;
    }

    const redisOpts = deps?.redisFetchImpl ? { fetchImpl: deps.redisFetchImpl } : undefined;
    const scopedOpts = { ...redisOpts, storeSlug: tenant.slug };

    if (!(await claimWaMessageId(msg.id, WA_DEDUP_TTL_SECONDS, redisOpts))) {
      duplicatesIgnored += 1;
      continue;
    }

    let store: LoadedStore;
    try {
      store = loadStore(tenant.slug);
    } catch (error) {
      logSafe("error", "whatsapp_store_load", { slug: tenant.slug, errorCode: safeErrorCode(error) });
      skipped += 1;
      continue;
    }

    processed += 1;

    const isText = Boolean(msg.textBody?.trim()) && (msg.type === "text" || msg.type === "button" || msg.type === "interactive");
    const isSilentSystem = !isText && isSilentSystemMessageType(msg.type);
    const inboundText = isText
      ? msg.textBody!.trim()
      : isSilentSystem
        ? msg.type.trim().toLowerCase() === "reaction"
          ? REACTION_INBOX_LABEL
          : SYSTEM_EVENT_INBOX_LABEL
        : msg.mediaFilename
          ? `[📎 ملف مرفق: ${msg.mediaFilename}]${msg.mediaCaption ? ` ${msg.mediaCaption}` : ""}`
          : msg.mediaCaption
            ? `${NON_TEXT_INBOX_LABEL} ${msg.mediaCaption}`
            : NON_TEXT_INBOX_LABEL;

    // Fetch prior history before appending the current message so we can hydrate cold sessions & quote previews.
    const priorConv = await getInboxConversation(msg.from, scopedOpts);
    if (priorConv?.aiPaused && priorConv.pausedReason === "coexistence_app" && !isSilentSystem) {
      const lastMs = Date.parse(priorConv.lastMessageAt);
      if (!Number.isNaN(lastMs) && Date.now() - lastMs >= getCoexistenceAutoResumeMs()) {
        await updateInboxConversationState(msg.from, { aiPaused: false }, scopedOpts);
        logSafe("info", "whatsapp_coexistence_echo", {
          slug: tenant.slug,
          status: "ai_auto_resumed_after_idle",
        });
      }
    }

    const priorInboxMsgs = await getInboxMessages(msg.from, scopedOpts);
    const isNewLead = priorInboxMsgs.length === 0;
    const lastPriorTimestamp =
      priorInboxMsgs.length > 0 ? priorInboxMsgs[priorInboxMsgs.length - 1]?.timestamp : undefined;

    // Inbound customer emoji reaction: attach directly to the target message bubble without auto-replying.
    if (msg.type.trim().toLowerCase() === "reaction" && msg.reactionTargetId) {
      const updated = await setInboxMessageReaction(
        {
          phone: msg.from,
          waMessageId: msg.reactionTargetId,
          emoji: msg.reactionEmoji ?? "",
          by: "customer",
        },
        scopedOpts
      );
      if (updated) {
        logSafe("info", "whatsapp_turn", {
          slug: tenant.slug,
          status: "system_event_ignored",
        });
        continue;
      }
    }

    const quotedTarget = msg.contextMessageId
      ? priorInboxMsgs.find((m) => m.waMessageId === msg.contextMessageId)
      : undefined;

    const { conversation } = await recordInboundMessage(
      {
        phone: msg.from,
        customerName: msg.customerName,
        storeSlug: tenant.slug,
        text: inboundText,
        waMessageId: msg.id,
        mediaType: isText ? undefined : msg.type,
        phoneNumberId: tenant.phoneNumberId,
        ...(msg.contextMessageId
          ? {
              replyTo: {
                waMessageId: msg.contextMessageId,
                text: quotedTarget ? quotedTarget.text.slice(0, 240) : "رسالة سابقة",
                sender: quotedTarget?.sender,
              },
            }
          : {}),
      },
      scopedOpts
    );

    // Meta system / unsupported events (e.g. OTP error 131051, reactions): log only, never auto-reply.
    if (isSilentSystem) {
      logSafe("info", "whatsapp_turn", {
        slug: tenant.slug,
        status: "system_event_ignored",
      });
      continue;
    }

    // Human takeover active: log inbound message, skip Gemini and skip all outbound replies.
    if (conversation.aiPaused) {
      logSafe("info", "whatsapp_turn", {
        slug: tenant.slug,
        status: "ai_paused",
      });
      // Already blocked for random links or persistent off-topic chat: keep in /inbox silently.
      if (conversation.pausedReason === "spam_guard" && isText && isSocialLinkSpam(inboundText)) continue;
      if (conversation.pausedReason === "off_topic" && isText && !hasBusinessIntent(inboundText)) continue;
      let mediaForwarded = false;
      if (!isText && msg.mediaId && isTelegramConfigured()) {
        const fwd = await forwardWhatsAppMediaToTelegram({
          storeSlug: tenant.slug,
          phone: conversation.phone,
          customerName: conversation.customerName,
          mediaId: msg.mediaId,
          mediaType: msg.type,
          mimeType: msg.mediaMimeType,
          filename: msg.mediaFilename,
          caption: msg.mediaCaption,
          accessToken: tenant.accessToken,
          aiPaused: true,
          fetchImpl: deps?.fetchImpl,
        });
        mediaForwarded = fwd.sent;
      }
      if (!mediaForwarded) {
        await notifyTelegramInboundAlert({
          storeSlug: tenant.slug,
          phone: conversation.phone,
          customerName: conversation.customerName,
          inboundText,
          aiPaused: true,
          handedOff: false,
          isNewLead,
          isMedia: !isText,
          lastPriorTimestamp,
          fetchImpl: deps?.fetchImpl,
        });
      }
      continue;
    }

    const send = (text: string) =>
      sendWhatsAppTextMessage({
        to: msg.from,
        text,
        phoneNumberId: tenant.phoneNumberId,
        accessToken: tenant.accessToken,
        slug: tenant.slug,
        fetchImpl: deps?.fetchImpl,
      });

    // Non-text messages (images, voice notes, documents, stickers, locations, ...)
    if (!isText) {
      const reply = buildNonTextReply(store);
      const sendRes = await send(reply);
      await recordOutboundMessage(
        {
          phone: msg.from,
          storeSlug: tenant.slug,
          sender: "ai",
          text: reply,
          waMessageId: sendRes.waMessageId,
          phoneNumberId: tenant.phoneNumberId,
        },
        scopedOpts
      );
      replies.push({ to: msg.from, reply, handedOff: false });
      let mediaForwarded = false;
      if (msg.mediaId && isTelegramConfigured()) {
        const fwd = await forwardWhatsAppMediaToTelegram({
          storeSlug: tenant.slug,
          phone: conversation.phone,
          customerName: conversation.customerName,
          mediaId: msg.mediaId,
          mediaType: msg.type,
          mimeType: msg.mediaMimeType,
          filename: msg.mediaFilename,
          caption: msg.mediaCaption,
          accessToken: tenant.accessToken,
          aiPaused: false,
          fetchImpl: deps?.fetchImpl,
        });
        mediaForwarded = fwd.sent;
      }
      if (!mediaForwarded) {
        await notifyTelegramInboundAlert({
          storeSlug: tenant.slug,
          phone: conversation.phone,
          customerName: conversation.customerName,
          inboundText,
          aiReply: reply,
          aiPaused: false,
          handedOff: false,
          isNewLead,
          isMedia: true,
          lastPriorTimestamp,
          fetchImpl: deps?.fetchImpl,
        });
      }
      continue;
    }

    // Zero-token guard. Links are filtered on Raddak's own sales number only: a store's customer may
    // legitimately send a reel to ask about a product. Known leads (earlier business intent) are exempt.
    const isRaddakSales = isRaddakSalesStore(store.config);
    const isLinkSpam =
      isRaddakSales &&
      isSocialLinkSpam(inboundText) &&
      !priorInboxMsgs.some((m) => m.sender === "customer" && hasBusinessIntent(m.text));
    const strikes = isLinkSpam ? await addSpamStrike(msg.from, scopedOpts) : 0;

    // Zero-token safety net: on unqualified raddak-sales threads, repeating the exact same short
    // non-business filler ("Good", "ok") 3 times pauses silently without another Gemini call.
    const isRepeatedFiller =
      isRaddakSales &&
      !isLinkSpam &&
      isRepeatedShortFillerAbuse(inboundText, priorInboxMsgs);

    if (isRepeatedFiller) {
      await updateInboxConversationState(msg.from, { aiPaused: true, pausedReason: "off_topic" }, scopedOpts);
      await recordSystemNote(msg.from, buildOffTopicPausedNote(REPEATED_FILLER_REASON), scopedOpts);
      logSafe("info", "whatsapp_turn", { slug: tenant.slug, status: "off_topic_repeated_paused" });
      continue;
    }

    const withinDailyCap = isLinkSpam || (await takeDailyAiReply(msg.from, scopedOpts));

    if (strikes >= 2) {
      await updateInboxConversationState(msg.from, { aiPaused: true, pausedReason: "spam_guard" }, scopedOpts);
      await recordSystemNote(msg.from, SPAM_PAUSED_NOTE, scopedOpts);
      logSafe("info", "whatsapp_turn", { slug: tenant.slug, status: "spam_paused", count: strikes });
      await notifyTelegramInboundAlert({
        storeSlug: tenant.slug,
        phone: conversation.phone,
        customerName: conversation.customerName,
        inboundText: `${inboundText}\n\n${SPAM_PAUSED_NOTE}`,
        aiPaused: true,
        handedOff: false,
        isNewLead,
        isMedia: false,
        lastPriorTimestamp,
        fetchImpl: deps?.fetchImpl,
      });
      continue;
    }

    if (isLinkSpam || !withinDailyCap) {
      const reply = isLinkSpam ? SPAM_FIRST_REPLY : buildDailyCapReply(isRaddakSales);
      const capped = !isLinkSpam;
      const sendRes = await send(reply);
      await recordOutboundMessage(
        {
          phone: msg.from,
          storeSlug: tenant.slug,
          sender: "ai",
          text: reply,
          waMessageId: sendRes.waMessageId,
          handedOff: capped,
          pauseAi: capped,
          pausedReason: capped ? "daily_cap" : undefined,
          phoneNumberId: tenant.phoneNumberId,
        },
        scopedOpts
      );
      if (capped) {
        await recordSystemNote(msg.from, DAILY_CAP_NOTE, scopedOpts);
        // When the team resumes the assistant, this number gets a fresh allowance.
        await resetDailyAiReplies(msg.from, scopedOpts);
      }
      replies.push({ to: msg.from, reply, handedOff: capped });
      logSafe("info", "whatsapp_turn", {
        slug: tenant.slug,
        status: capped ? "daily_cap_paused" : "spam_static_reply",
      });
      await notifyTelegramInboundAlert({
        storeSlug: tenant.slug,
        phone: conversation.phone,
        customerName: conversation.customerName,
        inboundText,
        aiReply: reply,
        aiPaused: capped,
        handedOff: capped,
        isNewLead,
        isMedia: false,
        lastPriorTimestamp,
        fetchImpl: deps?.fetchImpl,
      });
      continue;
    }

    // Session per tenant number + sender so different tenants never share history.
    const conversationId = `wa:${tenant.phoneNumberId}:${msg.from}`;
    const hasWarmSession = getSessionTurns(tenant.slug, conversationId).length > 0;
    const historyMessages =
      !hasWarmSession && priorInboxMsgs.length > 0
        ? priorInboxMsgs.filter((m) => m.sender !== "system").map((m) => ({
            role: m.sender === "customer" ? ("user" as const) : ("model" as const),
            text: m.text,
          }))
        : undefined;

    const turnStarted = Date.now();
    let reply: string;
    let handedOff = false;
    let agentResult: Awaited<ReturnType<typeof runSalesAgent>> | null = null;

    let guardTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Hard outer guard in addition to per-call deadline clamping inside the agent.
      const remaining = Math.max(0, deadlineAt - Date.now());
      agentResult = await Promise.race([
        runSalesAgent({
          storeSlug: tenant.slug,
          sessionId: conversationId,
          message: inboundText,
          client: deps?.aiClient,
          deadlineAt,
          channel: "whatsapp",
          historyMessages,
        }),
        new Promise<never>((_, reject) => {
          guardTimer = setTimeout(() => reject(new Error("AGENT_DEADLINE_EXCEEDED")), remaining + 250);
        }),
      ]);
      clearTimeout(guardTimer);
      reply = agentResult.reply;
      handedOff = agentResult.handedOff;
      logSafe("info", "whatsapp_turn", {
        slug: tenant.slug,
        model: agentResult.modelUsed,
        status: "replied",
        latencyMs: Date.now() - turnStarted,
        referenceId: agentResult.booking?.referenceId,
      });
    } catch (error) {
      clearTimeout(guardTimer);
      // Never leave the patient in silence.
      reply = buildWhatsAppDelayFallbackReply(store);
      logSafe("error", "whatsapp_turn", {
        slug: tenant.slug,
        status: "fallback_reply",
        errorCode: safeErrorCode(error),
        latencyMs: Date.now() - turnStarted,
      });
    }

    const closedOffTopic =
      Boolean(agentResult?.closedOffTopic) &&
      !handedOff &&
      !agentResult?.booking &&
      !agentResult?.onboardingLead;
    const shouldPauseAi = handedOff || closedOffTopic;
    const pausedReason = handedOff
      ? "escalated"
      : closedOffTopic
        ? "off_topic"
        : undefined;

    const sendRes = await send(reply);
    await recordOutboundMessage(
      {
        phone: msg.from,
        storeSlug: tenant.slug,
        sender: "ai",
        text: reply,
        waMessageId: sendRes.waMessageId,
        handedOff,
        modelUsed: agentResult?.modelUsed,
        pauseAi: shouldPauseAi,
        pausedReason,
        phoneNumberId: tenant.phoneNumberId,
      },
      scopedOpts
    );
    if (closedOffTopic) {
      await recordSystemNote(msg.from, buildOffTopicPausedNote(agentResult?.offTopicReason), scopedOpts);
      logSafe("info", "whatsapp_turn", { slug: tenant.slug, status: "off_topic_paused" });
    }
    replies.push({ to: msg.from, reply, handedOff });

    if (agentResult?.booking || agentResult?.onboardingLead) {
      await resetDailyAiReplies(msg.from, scopedOpts);
    }

    if (agentResult?.booking) {
      await notifyBookingFromAgentResult({
        store,
        result: agentResult,
        channel: "whatsapp",
        conversationId,
        fetchImpl: deps?.fetchImpl,
      });
    }

    if (agentResult?.onboardingLead) {
      const onboardCall = agentResult.toolCalls.find(
        (tc) =>
          tc.name === "capture_clinic_onboarding_lead" &&
          tc.result.ok === true &&
          tc.result.submission
      );
      if (onboardCall) {
        try {
          await processClinicOnboardingIntake({
            submission: onboardCall.result.submission as ClinicOnboardingSubmission,
            source: "whatsapp_ai",
            referenceId: agentResult.onboardingLead.referenceId,
            whatsappPhone: conversation.phone,
            fetchImpl: deps?.fetchImpl,
            redisFetchImpl: deps?.redisFetchImpl,
          });
        } catch (error) {
          logSafe("error", "whatsapp_onboard_intake", {
            slug: tenant.slug,
            referenceId: agentResult.onboardingLead.referenceId,
            errorCode: safeErrorCode(error),
          });
        }
      }
    }

    if (!closedOffTopic) {
      await notifyTelegramInboundAlert({
        storeSlug: tenant.slug,
        phone: conversation.phone,
        customerName: conversation.customerName,
        inboundText,
        aiReply: reply,
        aiPaused: handedOff,
        handedOff,
        hasBooking: Boolean(agentResult?.booking),
        isNewLead,
        isMedia: false,
        lastPriorTimestamp,
        fetchImpl: deps?.fetchImpl,
      });
    }
  }

  return { processed, duplicatesIgnored, skipped, statusUpdates, replies };
}
