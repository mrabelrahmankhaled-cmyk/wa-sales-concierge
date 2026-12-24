import { NextRequest, NextResponse } from "next/server";
import { requireInboxAuth } from "@/lib/inbox-auth";
import { sendTelegramTestNotification } from "@/lib/telegram-notifier";
import { getWebhookDefaultDependencies } from "@/lib/whatsapp-webhook";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest): Promise<NextResponse> {
  const authError = requireInboxAuth(request);
  if (authError) return authError;

  const result = await sendTelegramTestNotification({
    fetchImpl: getWebhookDefaultDependencies()?.fetchImpl,
  });

  if (result.ok && result.sent) {
    return NextResponse.json(
      { ok: true, sent: true },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (result.error === "telegram_not_configured") {
    return NextResponse.json(
      { ok: false, error: "إشعارات تيليجرام غير مفعّلة بعد (تأكد من TELEGRAM_BOT_TOKEN و TELEGRAM_CHAT_ID)." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  return NextResponse.json(
    { ok: false, error: "تعذر إرسال الإشعار التجريبي إلى تيليجرام. تأكد من الضغط على Start في البوت." },
    { status: 502, headers: { "Cache-Control": "no-store" } }
  );
}
