import { z } from "zod";
import {
  buildWhatsAppDelayFallbackReply,
  runSalesAgent,
  WEBHOOK_AI_BUDGET_MS,
  type GenAIClientLike,
} from "./agent";
import { notifyBookingFromAgentResult } from "./bookingNotifier";
import { claimMessageId, resetDedupMemory } from "./dedup";
import { logSafe, safeErrorCode } from "./safeLog";
import { isClinicStore, isDemoStore, loadStore } from "./store";
import type { LoadedStore } from "./types";
import { resolveWhatsAppTenant } from "./whatsappTenants";

const GRAPH_SEND_TIMEOUT_MS = 5000;

/** Clears the in-memory message-id dedup fallback (test helper; Upstash keys are TTL-managed). */
export function resetWebhookDeduplication(): void {
  resetDedupMemory();
}

export const WhatsAppMessageSchema = z
  .object({
    id: z.string().min(1),
    from: z.string().min(1),
    timestamp: z.string().optional(),
    type: z.string(),
    text: z
      .object({
        body: z.string(),
      })
      .optional(),
  })
  .passthrough();

export const WhatsAppWebhookPayloadSchema = z
  .object({
    object: z.string().optional(),
    entry: z
      .array(
        z
          .object({
            id: z.string().optional(),
            changes: z
              .array(
                z
                  .object({
                    field: z.string().optional(),
                    value: z
                      .object({
                        messaging_product: z.string().optional(),
                        metadata: z
                          .object({
                            phone_number_id: z.string().optional(),
                          })
                          .passthrough()
                          .optional(),
                        messages: z.array(WhatsAppMessageSchema).optional(),
                      })
                      .passthrough(),
                  })
                  .passthrough()
              )
              .optional(),
          })
          .passthrough()
      )
      .optional(),
  })
  .passthrough();

export interface ExtractedWhatsAppMessage {
  id: string;
  from: string;
  type: string;
  textBody?: string;
  phoneNumberId?: string;
}

/**
 * Safely validates and extracts incoming user messages from a Meta WhatsApp Cloud API payload.
 */
export function extractWhatsAppMessages(payload: unknown): ExtractedWhatsAppMessage[] {
  const parsed = WhatsAppWebhookPayloadSchema.safeParse(payload);
  if (!parsed.success || !parsed.data.entry) {
    return [];
  }

  const extracted: ExtractedWhatsAppMessage[] = [];
  for (const entry of parsed.data.entry) {
    for (const change of entry.changes ?? []) {
      const phoneNumberId = change.value?.metadata?.phone_number_id;
      for (const msg of change.value?.messages ?? []) {
        extracted.push({
          id: msg.id,
          from: msg.from,
          type: msg.type,
          textBody: msg.type === "text" ? msg.text?.body : undefined,
          phoneNumberId,
        });
      }
    }
  }
  return extracted;
}

/**
 * Sends a WhatsApp text reply via the Graph API from the tenant's own `phone_number_id`.
 * The access token comes strictly from env (resolved by `resolveWhatsAppTenant`). Never logs PII.
 */
export async function sendWhatsAppCloudReply(params: {
  to: string;
  body: string;
  phoneNumberId?: string;
  accessToken?: string;
  slug?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ sent: boolean; status?: number }> {
  const accessToken = params.accessToken?.trim() || process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  const phoneId = params.phoneNumberId?.trim() || process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();

  if (!accessToken || !phoneId) {
    logSafe("warn", "whatsapp_send", { slug: params.slug, reason: "token_or_phone_id_not_configured" });
    return { sent: false };
  }

  const endpoint = `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneId)}/messages`;
  const fetchFn = params.fetchImpl ?? fetch;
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
        to: params.to,
        type: "text",
        text: {
          preview_url: true,
          body: params.body,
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
      return { sent: false, status: response.status };
    }

    return { sent: true, status: response.status };
  } catch (error) {
    logSafe("error", "whatsapp_send", {
      slug: params.slug,
      phoneNumberId: phoneId,
      status: "failed",
      errorCode: safeErrorCode(error),
      latencyMs: Date.now() - started,
    });
    return { sent: false };
  }
}

export interface WebhookDependencies {
  aiClient?: GenAIClientLike;
  fetchImpl?: typeof fetch;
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
  replies: Array<{ to: string; reply: string; handedOff: boolean }>;
}> {
  const startedAt = Date.now();
  const deadlineAt = startedAt + (deps?.aiBudgetMs ?? WEBHOOK_AI_BUDGET_MS);
  const incomingMessages = extractWhatsAppMessages(payload);

  let processed = 0;
  let duplicatesIgnored = 0;
  let skipped = 0;
  const replies: Array<{ to: string; reply: string; handedOff: boolean }> = [];

  for (const msg of incomingMessages) {
    const tenant = resolveWhatsAppTenant(msg.phoneNumberId);
    if (!tenant || (deps?.allowedSlug && !deps.allowedSlug(tenant.slug))) {
      if (tenant) {
        logSafe("warn", "whatsapp_tenant_not_authorized", { slug: tenant.slug, phoneNumberId: tenant.phoneNumberId });
      }
      skipped += 1;
      continue;
    }

    if (!(await claimMessageId(msg.id, 3600, { fetchImpl: deps?.fetchImpl }))) {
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
    const send = (body: string) =>
      sendWhatsAppCloudReply({
        to: msg.from,
        body,
        phoneNumberId: tenant.phoneNumberId,
        accessToken: tenant.accessToken,
        slug: tenant.slug,
        fetchImpl: deps?.fetchImpl,
      });

    // Non-text messages (images, voice notes, stickers, locations, ...)
    if (msg.type !== "text" || !msg.textBody?.trim()) {
      const reply = buildNonTextReply(store);
      await send(reply);
      replies.push({ to: msg.from, reply, handedOff: false });
      continue;
    }

    // Session per tenant number + sender so different tenants never share history.
    const conversationId = `wa:${tenant.phoneNumberId}:${msg.from}`;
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
          message: msg.textBody,
          client: deps?.aiClient,
          deadlineAt,
          channel: "whatsapp",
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

    await send(reply);
    replies.push({ to: msg.from, reply, handedOff });

    if (agentResult?.booking) {
      await notifyBookingFromAgentResult({
        store,
        result: agentResult,
        channel: "whatsapp",
        conversationId,
        fetchImpl: deps?.fetchImpl,
      });
    }
  }

  return { processed, duplicatesIgnored, skipped, replies };
}
