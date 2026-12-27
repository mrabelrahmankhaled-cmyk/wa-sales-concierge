/**
 * Sends a registered order / lead to the business team on Telegram. The customer-facing confirmation is
 * already stored in the /inbox conversation by the webhook. Never throws and never logs customer PII.
 */
import type { BookingChannel, BookingNotifyResult } from "./bookingNotifier";
import { logSafe, safeErrorCode } from "./safeLog";
import { isDemoStore } from "./store";
import { sendTelegramOrderAlert } from "./telegram-notifier";
import type { LoadedStore, OrderDetails, SalesAgentResult } from "./types";

/** Extracts the registered order from this turn's tool calls. */
export function orderFromAgentResult(result: SalesAgentResult): OrderDetails | null {
  if (!result.booking?.kind) return null;
  const call = result.toolCalls.find(
    (tc) => tc.result.ok === true && tc.result.referenceId === result.booking!.referenceId && tc.result.order
  );
  return (call?.result.order as OrderDetails | undefined) ?? null;
}

export async function notifyOrderFromAgentResult(params: {
  store: LoadedStore;
  result: SalesAgentResult;
  channel: BookingChannel;
  conversationId: string;
  fetchImpl?: typeof fetch;
}): Promise<BookingNotifyResult | null> {
  const order = orderFromAgentResult(params.result);
  if (!order) return null;
  const { config } = params.store;
  const referenceId = params.result.booking!.referenceId;

  if (isDemoStore(config)) return { notified: false, skippedReason: "demo_tenant" };
  if (params.channel !== "whatsapp" && process.env.ALLOW_WEB_BOOKING_NOTIFY?.trim().toLowerCase() !== "true") {
    return { notified: false, skippedReason: "web_channel_disabled" };
  }

  try {
    const sent = await sendTelegramOrderAlert({
      storeSlug: config.slug,
      storeName: config.storeName,
      referenceId,
      order,
      // conversationId is "wa:<phone_number_id>:<customer>" on WhatsApp turns.
      conversationPhone: params.channel === "whatsapp" ? params.conversationId.split(":").pop() : undefined,
      fetchImpl: params.fetchImpl,
    });
    logSafe(sent.sent ? "info" : "warn", "order_notify", {
      slug: config.slug,
      referenceId,
      status: sent.sent ? "telegram_sent" : (sent.skippedReason ?? "failed"),
    });
    if (sent.sent) return { notified: true };
    return {
      notified: false,
      skippedReason: sent.skippedReason === "not_configured" ? "no_channels_configured" : "all_channels_failed",
    };
  } catch (error) {
    logSafe("error", "order_notify", { slug: config.slug, referenceId, errorCode: safeErrorCode(error) });
    return { notified: false, skippedReason: "all_channels_failed" };
  }
}
