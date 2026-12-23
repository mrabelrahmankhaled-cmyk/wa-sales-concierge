import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireInboxAuth } from "@/lib/inbox-auth";
import {
  getInboxConversation,
  normalizeWhatsAppPhone,
  setInboxMessageReaction,
} from "@/lib/inbox-store";
import { sendWhatsAppReactionMessage } from "@/lib/whatsapp-webhook";
import { resolveAccessTokenForSlug } from "@/lib/whatsappTenants";

export const dynamic = "force-dynamic";

const ReactSchema = z.object({
  waMessageId: z.string().trim().min(1, "معرّف الرسالة مطلوب.").max(256),
  emoji: z.string().max(16),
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

  const parsed = ReactSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message || "بيانات التفاعل غير صالحة." },
      { status: 400 }
    );
  }

  const existing = await getInboxConversation(phone);
  const storeSlug =
    existing?.storeSlug || process.env.DEFAULT_STORE_SLUG?.trim() || "raddak-sales";
  const accessToken = resolveAccessTokenForSlug(storeSlug) ?? undefined;
  const cleanEmoji = parsed.data.emoji.trim();

  const sendResult = await sendWhatsAppReactionMessage({
    to: phone,
    waMessageId: parsed.data.waMessageId,
    emoji: cleanEmoji,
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
          : "تعذر إرسال التفاعل عبر واتساب حالياً، يرجى المحاولة مرة أخرى.",
        reason: sendResult.error ?? "whatsapp_react_failed",
      },
      { status: isCredentialsMissing ? 503 : 502 }
    );
  }

  const updated = await setInboxMessageReaction({
    phone,
    waMessageId: parsed.data.waMessageId,
    emoji: cleanEmoji,
    by: "human",
  });

  return NextResponse.json(
    { ok: true, message: updated, emoji: cleanEmoji },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
