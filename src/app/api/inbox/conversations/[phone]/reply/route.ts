import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireInboxAuth } from "@/lib/inbox-auth";
import {
  getInboxConversation,
  normalizeWhatsAppPhone,
  recordOutboundMessage,
} from "@/lib/inbox-store";
import { sendWhatsAppTextMessage } from "@/lib/whatsapp-webhook";
import { resolveAccessTokenForSlug } from "@/lib/whatsappTenants";

export const dynamic = "force-dynamic";

const ReplySchema = z.object({
  text: z.string().trim().min(1, "يرجى كتابة نص الرد.").max(4096, "الرد طويل جداً."),
  keepAiActive: z.boolean().optional().default(false),
  replyToWaMessageId: z.string().trim().min(1).max(256).optional(),
  replyToText: z.string().trim().max(300).optional(),
  replyToSender: z.enum(["customer", "ai", "human"]).optional(),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ phone: string }> }
): Promise<NextResponse> {
  const authError = requireInboxAuth(request);
  if (authError) return authError;

  const { phone: rawPhone } = await context.params;
  const phone = normalizeWhatsAppPhone(decodeURIComponent(rawPhone));
  if (!phone) {
    return NextResponse.json({ ok: false, error: "رقم الهاتف غير صالح." }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "طلب غير صالح." }, { status: 400 });
  }

  const parsed = ReplySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message || "نص الرد غير صالح." },
      { status: 400 }
    );
  }

  const existing = await getInboxConversation(phone);
  const storeSlug =
    existing?.storeSlug || process.env.DEFAULT_STORE_SLUG?.trim() || "raddak-sales";
  const accessToken = resolveAccessTokenForSlug(storeSlug) ?? undefined;

  const sendResult = await sendWhatsAppTextMessage({
    to: phone,
    text: parsed.data.text,
    replyToWaMessageId: parsed.data.replyToWaMessageId,
    phoneNumberId: existing?.phoneNumberId,
    accessToken,
    slug: storeSlug,
  });

  if (!sendResult.ok) {
    const isCredentialsMissing = sendResult.error === "whatsapp_credentials_missing";
    return NextResponse.json(
      {
        ok: false,
        error: isCredentialsMissing
          ? "بيانات واتساب ميتا (WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_ACCESS_TOKEN) غير مكتملة بعد."
          : "تعذر إرسال الرسالة عبر واتساب حالياً، يرجى المحاولة مرة أخرى.",
        reason: sendResult.error ?? "whatsapp_send_failed",
      },
      { status: isCredentialsMissing ? 503 : 502 }
    );
  }

  const pauseAi = !parsed.data.keepAiActive;
  const saved = await recordOutboundMessage({
    phone,
    storeSlug,
    sender: "human",
    text: parsed.data.text,
    waMessageId: sendResult.waMessageId,
    pauseAi,
    pausedReason: pauseAi ? "human_replied" : undefined,
    resetUnread: true,
    phoneNumberId: existing?.phoneNumberId,
    ...(parsed.data.replyToWaMessageId
      ? {
          replyTo: {
            waMessageId: parsed.data.replyToWaMessageId,
            text: parsed.data.replyToText || "",
            sender: parsed.data.replyToSender,
          },
        }
      : {}),
  });

  return NextResponse.json(
    {
      ok: true,
      message: saved.message,
      conversation: saved.conversation,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
