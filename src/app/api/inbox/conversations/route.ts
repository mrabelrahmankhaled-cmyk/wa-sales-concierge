import { NextRequest, NextResponse } from "next/server";
import { isGeminiConfigured } from "@/lib/agent";
import { requireTenantInboxAuth } from "@/lib/inbox-auth";
import { getInboxStorageMode, listInboxConversations } from "@/lib/inbox-store";
import { isTelegramConfigured } from "@/lib/telegram-notifier";

export const dynamic = "force-dynamic";

function isNonPlaceholderConfigured(value: string | undefined, placeholders: string[]): boolean {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return false;
  return !placeholders.includes(trimmed);
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const requestedSlug = request.nextUrl.searchParams.get("slug")?.trim() || undefined;
  const auth = requireTenantInboxAuth(request, requestedSlug);
  if ("error" in auth) return auth.error;

  const storageMode = getInboxStorageMode();
  const defaultStoreSlug =
    auth.scopeSlug !== "raddak-sales"
      ? auth.scopeSlug
      : process.env.DEFAULT_STORE_SLUG?.trim() || "raddak-sales";
  const conversations = await listInboxConversations(100, { storeSlug: auth.scopeSlug });

  const readiness = auth.isMaster
    ? {
        gemini: isGeminiConfigured(),
        redis: storageMode === "redis",
        verifyToken: isNonPlaceholderConfigured(process.env.WHATSAPP_VERIFY_TOKEN, []),
        phoneNumberId: isNonPlaceholderConfigured(process.env.WHATSAPP_PHONE_NUMBER_ID, [
          "123456789012345",
        ]),
        accessToken: isNonPlaceholderConfigured(process.env.WHATSAPP_ACCESS_TOKEN, ["EAAB..."]),
        telegram: isTelegramConfigured(),
      }
    : undefined;

  return NextResponse.json(
    {
      ok: true,
      storageMode,
      defaultStoreSlug,
      scopeSlug: auth.scopeSlug,
      ...(readiness ? { readiness } : {}),
      conversations,
    },
    {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    }
  );
}
