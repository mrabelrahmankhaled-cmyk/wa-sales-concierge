import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireTenantInboxAuth } from "@/lib/inbox-auth";
import {
  getInboxConversation,
  normalizeWhatsAppPhone,
  setInboxMessageReaction,
} from "@/lib/inbox-store";
import { loadStore } from "@/lib/store";
import { sendWhatsAppReactionMessage } from "@/lib/whatsapp-webhook";
import { resolveAccessTokenForSlug } from "@/lib/whatsappTenants";

function safeStorePhoneNumberId(slug: string): string | undefined {
  try {
    return loadStore(slug).config.whatsappPhoneNumberId;
  } catch {
    return undefined;
  }
}

export const dynamic = "force-dynamic";

const ReactSchema = z.object({
  waMessageId: z.string().trim().min(1, "معرّف الرسالة مطلوب.").max(256),
  emoji: z.string().max(16),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ phone: string }> }
): Promise<NextResponse> {
  const requestedSlug = request.nextUrl.searchParams.get("slug")?.trim() || undefined;
  const auth = requireTenantInboxAuth(request, requestedSlug);
  if ("error" in auth) return auth.error;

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

  const scopedOpts = { storeSlug: auth.scopeSlug };
  const existing = await getInboxConversation(phone, scopedOpts);
  const storeSlug = auth.scopeSlug;
  const phoneNumberId = existing?.phoneNumberId || safeStorePhoneNumberId(storeSlug);
  const accessToken = resolveAccessTokenForSlug(storeSlug) ?? undefined;
  const cleanEmoji = parsed.data.emoji.trim();

  const sendResult = await sendWhatsAppReactionMessage({
    to: phone,
    waMessageId: parsed.data.waMessageId,
    emoji: cleanEmoji,
    phoneNumberId,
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

  const updated = await setInboxMessageReaction(
    {
      phone,
      waMessageId: parsed.data.waMessageId,
      emoji: cleanEmoji,
      by: "human",
    },
    scopedOpts
  );

  return NextResponse.json(
    { ok: true, message: updated, emoji: cleanEmoji },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
