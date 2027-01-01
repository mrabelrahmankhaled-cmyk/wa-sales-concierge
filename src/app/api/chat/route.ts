import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  buildMessageTooLongReply,
  buildPoliteFallbackReply,
  clearSessionHistory,
  exceedsMessageLimit,
  MAX_MESSAGE_CHARS,
  MissingApiKeyError,
  runSalesAgent,
} from "@/lib/agent";
import { scheduleBackgroundTask } from "@/lib/backgroundTasks";
import { notifyBookingFromAgentResult } from "@/lib/bookingNotifier";
import type { ClinicOnboardingSubmission } from "@/lib/clinicOnboarding";
import { notifyDemoChatTelegramAlert } from "@/lib/demo-alerts";
import { checkDemoRateLimit, DEMO_RATE_LIMITED_MESSAGE } from "@/lib/demo-rate-limit";
import { processClinicOnboardingIntake } from "@/lib/onboarding-pipeline";
import { logSafe, safeErrorCode } from "@/lib/safeLog";
import { loadStore, StoreNotFoundError } from "@/lib/store";

const ChatRequestSchema = z.object({
  storeSlug: z.string().min(1),
  sessionId: z.string().min(1),
  message: z.string().optional().default(""),
  action: z.enum(["chat", "reset"]).optional().default("chat"),
});

export async function POST(request: NextRequest): Promise<NextResponse> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "طلب غير صالح" }, { status: 400 });
  }

  const parsed = ChatRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "بيانات الطلب غير مكتملة" }, { status: 400 });
  }

  const { storeSlug, sessionId, message, action } = parsed.data;

  if (action === "reset") {
    clearSessionHistory(storeSlug, sessionId);
    return NextResponse.json({ ok: true });
  }

  // Reject empty or oversized messages before consuming IP rate-limit quota or touching the model.
  if (!message.trim()) {
    return NextResponse.json({ error: "يرجى كتابة رسالة" }, { status: 400 });
  }

  if (exceedsMessageLimit(message)) {
    return NextResponse.json(
      {
        error: buildMessageTooLongReply(),
        reason: "message_too_long",
        maxChars: MAX_MESSAGE_CHARS,
      },
      { status: 400 }
    );
  }

  try {
    // Validate store exists before charging the caller's rate-limit bucket.
    const store = loadStore(storeSlug);

    const rateLimit = await checkDemoRateLimit(request.headers);
    if (!rateLimit.allowed) {
      logSafe("warn", "demo_rate_limit", {
        slug: storeSlug,
        reason: rateLimit.reason ?? "limit",
        retryAfterSeconds: rateLimit.retryAfterSeconds,
      });
      return NextResponse.json(
        {
          error: "rate_limited",
          message: DEMO_RATE_LIMITED_MESSAGE,
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(rateLimit.retryAfterSeconds),
            "Cache-Control": "no-store",
          },
        }
      );
    }

    const result = await runSalesAgent({
      storeSlug,
      sessionId,
      message,
      channel: "web",
    });
    scheduleBackgroundTask(
      () =>
        notifyDemoChatTelegramAlert({
          store,
          headers: request.headers,
          visitorMessage: message,
          aiReply: result.reply,
        }),
      "demo_chat_alert"
    );
    if (result.booking) {
      // Gated inside the notifier: live (non-demo) clinics only, and web turns only when
      // ALLOW_WEB_BOOKING_NOTIFY=true. Runs after the response is sent.
      scheduleBackgroundTask(
        () =>
          notifyBookingFromAgentResult({
            store,
            result,
            channel: "web",
            conversationId: `web:${sessionId}`,
          }),
        "web_booking_notify"
      );
    }
    if (result.onboardingLead) {
      const onboardCall = result.toolCalls.find(
        (tc) =>
          tc.name === "capture_clinic_onboarding_lead" &&
          tc.result.ok === true &&
          tc.result.submission
      );
      if (onboardCall) {
        scheduleBackgroundTask(
          () =>
            processClinicOnboardingIntake({
              submission: onboardCall.result.submission as ClinicOnboardingSubmission,
              source: "whatsapp_ai",
              referenceId: result.onboardingLead!.referenceId,
            }),
          "web_onboard_intake"
        );
      }
    }
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    if (error instanceof StoreNotFoundError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }

    const store = loadStore(storeSlug);

    if (error instanceof MissingApiKeyError) {
      return NextResponse.json(
        {
          reply: buildPoliteFallbackReply(store),
          toolCalls: [],
          handedOff: false,
          modelUsed: "unconfigured",
          apiKeyMissing: true,
          debugError: error.message,
        },
        { status: 200 }
      );
    }

    const debugError = error instanceof Error ? error.message : String(error);
    logSafe("error", "api_chat", { slug: storeSlug, status: "unexpected_error", errorCode: safeErrorCode(error) });

    return NextResponse.json(
      {
        reply: buildPoliteFallbackReply(store),
        toolCalls: [],
        handedOff: false,
        modelUsed: "fallback-error",
        debugError,
      },
      { status: 200 }
    );
  }
}
