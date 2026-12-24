import { NextRequest, NextResponse } from "next/server";
import { isGeminiConfigured } from "@/lib/agent";
import { requireInboxAuth } from "@/lib/inbox-auth";
import { getInboxStorageMode, listInboxConversations } from "@/lib/inbox-store";
import { isTelegramConfigured } from "@/lib/telegram-notifier";

export const dynamic = "force-dynamic";

function isNonPlaceholderConfigured(value: string | undefined, placeholders: string[]): boolean {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return false;
  return !placeholders.includes(trimmed);
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const authError = requireInboxAuth(request);
  if (authError) return authError;

  const storageMode = getInboxStorageMode();
  const defaultStoreSlug = process.env.DEFAULT_STORE_SLUG?.trim() || "raddak-sales";
  const conversations = await listInboxConversations(100);

  const readiness = {
    gemini: isGeminiConfigured(),
    redis: storageMode === "redis",
    verifyToken: isNonPlaceholderConfigured(process.env.WHATSAPP_VERIFY_TOKEN, []),
    phoneNumberId: isNonPlaceholderConfigured(process.env.WHATSAPP_PHONE_NUMBER_ID, [
      "123456789012345",
    ]),
    accessToken: isNonPlaceholderConfigured(process.env.WHATSAPP_ACCESS_TOKEN, ["EAAB..."]),
    telegram: isTelegramConfigured(),
  };

  return NextResponse.json(
    {
      ok: true,
      storageMode,
      defaultStoreSlug,
      readiness,
      conversations,
    },
    {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    }
  );
}
