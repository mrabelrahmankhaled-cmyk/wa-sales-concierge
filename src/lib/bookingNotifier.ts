/**
 * Idempotent live clinic booking delivery to reception (Google Sheet + Email via Apps Script webhook,
 * optional Resend email). Zero new dependencies; native fetch with 5s timeouts; never throws.
 *
 * Fires ONLY for: clinic vertical + non-demo tenant + live WhatsApp turn
 * (web `/demo/<slug>` turns only when ALLOW_WEB_BOOKING_NOTIFY=true).
 */
import { createHash } from "node:crypto";
import { claimUniqueKey, releaseUniqueKey } from "./dedup";
import { notifyOrderFromAgentResult } from "./orderNotifier";
import { logSafe, safeErrorCode } from "./safeLog";
import { isClinicStore, isDemoStore, normalizeSearchText } from "./store";
import type { LoadedStore, SalesAgentResult } from "./types";
import { normalizeEnvSlug } from "./whatsappTenants";

export const BOOKING_IDEMPOTENCY_TTL_SECONDS = 30 * 60;
const DELIVERY_TIMEOUT_MS = 5000;

export type BookingChannel = "whatsapp" | "web";

export interface BookingDetails {
  referenceId: string;
  patientName: string;
  phone: string;
  serviceName: string;
  branch: string;
  preferredDay: string;
  resolvedDate: string;
  preferredTimeSlot: string;
}

export interface BookingNotifyResult {
  notified: boolean;
  skippedDuplicate?: true;
  skippedReason?:
    | "not_clinic"
    | "demo_tenant"
    | "web_channel_disabled"
    | "no_channels_configured"
    | "all_channels_failed";
  channels?: { sheet?: "sent" | "failed" | "not_configured"; email?: "sent" | "failed" | "not_configured" };
}

/** Extracts structured booking details from a successful `capture_booking_request` tool call. */
export function bookingDetailsFromAgentResult(result: SalesAgentResult): BookingDetails | null {
  if (!result.booking) return null;
  const call = result.toolCalls.find(
    (tc) =>
      tc.name === "capture_booking_request" &&
      tc.result.ok === true &&
      tc.result.referenceId === result.booking!.referenceId
  );
  if (!call) return null;
  const r = call.result as Record<string, unknown>;
  const service = (r.service as { name?: unknown } | undefined) ?? {};
  return {
    referenceId: String(r.referenceId ?? ""),
    patientName: String(r.patientName ?? ""),
    phone: String(r.phone ?? ""),
    serviceName: String(service.name ?? ""),
    branch: String(r.branch ?? ""),
    preferredDay: String(r.originalDayPhrase ?? ""),
    resolvedDate: String(r.resolvedDate ?? ""),
    preferredTimeSlot: String(r.timeSlot ?? ""),
  };
}

/** SHA-256 idempotency key: no raw phone / patient data ever reaches Redis. */
export function computeBookingIdempotencyKey(
  clinicSlug: string,
  conversationId: string,
  serviceName: string,
  resolvedDate: string
): string {
  const hash = createHash("sha256")
    .update([clinicSlug, conversationId, normalizeSearchText(serviceName), resolvedDate].join("|"))
    .digest("hex");
  return `wa:booking:${hash}`;
}

function envFor(base: string, slug: string): string | undefined {
  return process.env[`${base}_${normalizeEnvSlug(slug)}`]?.trim() || process.env[base]?.trim() || undefined;
}

function riyadhTimestamp(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export interface NotifyBookingInput {
  store: LoadedStore;
  channel: BookingChannel;
  conversationId: string;
  booking: BookingDetails;
  fetchImpl?: typeof fetch;
  now?: Date;
}

/**
 * Delivers a booking to reception once per (clinic, conversation, service, date) within 30 minutes.
 */
export async function notifyClinicBooking(input: NotifyBookingInput): Promise<BookingNotifyResult> {
  const { store, channel, conversationId, booking } = input;
  const { config } = store;
  const slug = config.slug;
  const fetchFn = input.fetchImpl ?? fetch;

  if (!isClinicStore(config)) return { notified: false, skippedReason: "not_clinic" };
  if (isDemoStore(config)) return { notified: false, skippedReason: "demo_tenant" };
  if (channel !== "whatsapp" && process.env.ALLOW_WEB_BOOKING_NOTIFY?.trim().toLowerCase() !== "true") {
    return { notified: false, skippedReason: "web_channel_disabled" };
  }

  const sheetUrl = envFor("BOOKING_WEBHOOK_URL", slug);
  const sheetSecret = envFor("BOOKING_WEBHOOK_SECRET", slug);
  const resendKey = process.env.RESEND_API_KEY?.trim();
  const notifyEmail = envFor("BOOKING_NOTIFY_EMAIL", slug);
  const emailEnabled = Boolean(resendKey && notifyEmail);

  if (!sheetUrl && !emailEnabled) {
    logSafe("warn", "booking_notify", { slug, referenceId: booking.referenceId, reason: "no_channels_configured" });
    return { notified: false, skippedReason: "no_channels_configured" };
  }

  const idemKey = computeBookingIdempotencyKey(slug, conversationId, booking.serviceName, booking.resolvedDate);
  const firstClaim = await claimUniqueKey(idemKey, BOOKING_IDEMPOTENCY_TTL_SECONDS, { fetchImpl: input.fetchImpl });
  if (!firstClaim) {
    logSafe("info", "booking_notify", { slug, referenceId: booking.referenceId, status: "skipped_duplicate" });
    return { notified: false, skippedDuplicate: true };
  }

  const createdAtRiyadh = riyadhTimestamp(input.now);
  const channels: NonNullable<BookingNotifyResult["channels"]> = {
    sheet: "not_configured",
    email: "not_configured",
  };

  if (sheetUrl) {
    const started = Date.now();
    try {
      const res = await fetchFn(sheetUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          secret: sheetSecret ?? "",
          referenceId: booking.referenceId,
          clinicSlug: slug,
          clinicName: config.storeName,
          patientName: booking.patientName,
          phone: booking.phone,
          serviceName: booking.serviceName,
          branch: booking.branch,
          preferredDay: booking.preferredDay,
          resolvedDate: booking.resolvedDate,
          preferredTimeSlot: booking.preferredTimeSlot,
          channel,
          createdAtRiyadh,
        }),
        signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      });
      // Apps Script web apps always answer HTTP 200, so also honor an explicit `{ ok: false }` body.
      let bodyOk = true;
      try {
        const data = (await res.clone().json()) as { ok?: unknown };
        if (data && data.ok === false) bodyOk = false;
      } catch {
        // Non-JSON body: rely on the HTTP status.
      }
      channels.sheet = res.ok && bodyOk ? "sent" : "failed";
      logSafe(channels.sheet === "sent" ? "info" : "warn", "booking_notify_sheet", {
        slug,
        referenceId: booking.referenceId,
        status: res.status,
        latencyMs: Date.now() - started,
      });
    } catch (error) {
      channels.sheet = "failed";
      logSafe("warn", "booking_notify_sheet", {
        slug,
        referenceId: booking.referenceId,
        status: "failed",
        errorCode: safeErrorCode(error),
      });
    }
  }

  if (emailEnabled) {
    const started = Date.now();
    const rows: Array<[string, string]> = [
      ["رقم المرجع", booking.referenceId],
      ["الاسم", booking.patientName],
      ["رقم الجوال", booking.phone],
      ["الخدمة", booking.serviceName],
      ["الفرع", booking.branch],
      ["اليوم", booking.preferredDay],
      ["التاريخ", booking.resolvedDate],
      ["الفترة", booking.preferredTimeSlot],
      ["وقت الطلب (الرياض)", createdAtRiyadh],
    ];
    const html =
      `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif">` +
      `<h2>طلب حجز جديد — ${escapeHtml(config.storeName)}</h2>` +
      `<table cellpadding="6" style="border-collapse:collapse">` +
      rows.map(([k, v]) => `<tr><td><b>${escapeHtml(k)}</b></td><td>${escapeHtml(v)}</td></tr>`).join("") +
      `</table><p>الحالة: بانتظار تأكيد الاستقبال</p></div>`;
    try {
      const res = await fetchFn("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: process.env.BOOKING_EMAIL_FROM?.trim() || "Raddak Bookings <onboarding@resend.dev>",
          to: [notifyEmail],
          subject: `طلب حجز جديد ${booking.referenceId} — ${config.storeName}`,
          html,
        }),
        signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      });
      channels.email = res.ok ? "sent" : "failed";
      logSafe(res.ok ? "info" : "warn", "booking_notify_email", {
        slug,
        referenceId: booking.referenceId,
        status: res.status,
        latencyMs: Date.now() - started,
      });
    } catch (error) {
      channels.email = "failed";
      logSafe("warn", "booking_notify_email", {
        slug,
        referenceId: booking.referenceId,
        status: "failed",
        errorCode: safeErrorCode(error),
      });
    }
  }

  const anySent = channels.sheet === "sent" || channels.email === "sent";
  if (!anySent) {
    // Allow a later retry of the same booking when nothing was delivered.
    await releaseUniqueKey(idemKey, { fetchImpl: input.fetchImpl });
    return { notified: false, skippedReason: "all_channels_failed", channels };
  }
  return { notified: true, channels };
}

/** Notify from a full agent result: bookings go to reception, orders and leads to the team. Never throws. */
export async function notifyBookingFromAgentResult(params: {
  store: LoadedStore;
  result: SalesAgentResult;
  channel: BookingChannel;
  conversationId: string;
  fetchImpl?: typeof fetch;
}): Promise<BookingNotifyResult | null> {
  if (params.result.booking?.kind) return notifyOrderFromAgentResult(params);
  const details = bookingDetailsFromAgentResult(params.result);
  if (!details) return null;
  try {
    return await notifyClinicBooking({
      store: params.store,
      channel: params.channel,
      conversationId: params.conversationId,
      booking: details,
      fetchImpl: params.fetchImpl,
    });
  } catch (error) {
    logSafe("error", "booking_notify", {
      slug: params.store.config.slug,
      referenceId: details.referenceId,
      errorCode: safeErrorCode(error),
    });
    return { notified: false, skippedReason: "all_channels_failed" };
  }
}
