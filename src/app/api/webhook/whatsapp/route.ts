import { NextRequest, NextResponse } from "next/server";
import { scheduleBackgroundTask } from "@/lib/backgroundTasks";
import { logSafe } from "@/lib/safeLog";
import {
  extractWhatsAppMessageEchoes,
  extractWhatsAppMessages,
  extractWhatsAppStatuses,
  getWebhookDefaultDependencies,
  handleWhatsAppWebhookPost,
  WhatsAppWebhookPayloadSchema,
} from "@/lib/whatsapp-webhook";
import { checkWebhookSignature, selectAppSecretForSlug } from "@/lib/whatsappSecurity";

/** Vercel / Next.js function ceiling; background AI work is budgeted to ~45s inside it. */
export const maxDuration = 60;

/**
 * GET /api/webhook/whatsapp
 * Meta App Dashboard Webhook Verification Handshake
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const searchParams = request.nextUrl.searchParams;
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");
  const expectedToken = process.env.WHATSAPP_VERIFY_TOKEN;

  if (
    mode === "subscribe" &&
    Boolean(expectedToken) &&
    token === expectedToken &&
    challenge !== null
  ) {
    return new NextResponse(challenge, {
      status: 200,
      headers: { "Content-Type": "text/plain" },
    });
  }

  return NextResponse.json(
    { error: "Webhook verification failed: invalid mode or verify_token." },
    { status: 403 }
  );
}

/**
 * POST /api/webhook/whatsapp
 * Receives incoming WhatsApp messages from Meta Cloud API.
 *
 * 1. Reads the EXACT raw body and verifies `X-Hub-Signature-256` with the tenant's app secret
 *    (`WA_APP_SECRET_<SLUG>` → `WHATSAPP_APP_SECRET`). Invalid → 401; no secret in production → 500.
 * 2. Schedules all AI / Graph reply / booking work via Next.js `after()` and acks 200 immediately,
 *    so Meta never times out or retries.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const rawBody = await request.text();

  const check = checkWebhookSignature(rawBody, request.headers.get("x-hub-signature-256"));
  if (!check.ok) {
    logSafe(check.status === 500 ? "error" : "warn", "whatsapp_webhook", {
      slug: check.candidateSlug,
      status: check.status,
      reason: check.error,
    });
    return NextResponse.json({ error: check.error }, { status: check.status });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    logSafe("warn", "whatsapp_webhook", {
      slug: check.candidateSlug,
      status: 400,
      reason: "invalid_json",
    });
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = WhatsAppWebhookPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    const issueSummary = parsed.error.issues
      .map((i) => `${i.path.join(".") || "root"}:${i.code}`)
      .join(",");
    logSafe("warn", "whatsapp_webhook", {
      slug: check.candidateSlug,
      status: 400,
      reason: `malformed_payload:${issueSummary}`,
    });
    return NextResponse.json({ error: "Malformed webhook payload" }, { status: 400 });
  }

  const eventCount =
    extractWhatsAppMessages(parsed.data).length +
    extractWhatsAppMessageEchoes(parsed.data).length +
    extractWhatsAppStatuses(parsed.data).length;
  if (eventCount > 0) {
    const verifiedSecret = check.secret;
    const baseDeps = getWebhookDefaultDependencies();
    scheduleBackgroundTask(
      () =>
        handleWhatsAppWebhookPost(parsed.data, {
          ...baseDeps,
          // Only tenants whose selected secret is the one that verified this payload may be processed.
          allowedSlug: (slug) => verifiedSecret === null || selectAppSecretForSlug(slug) === verifiedSecret,
        }),
      "whatsapp_webhook_background"
    );
  }

  return NextResponse.json({ status: "ok" }, { status: 200 });
}
