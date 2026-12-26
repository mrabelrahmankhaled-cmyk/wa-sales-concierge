import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { clearSessionHistory } from "@/lib/agent";
import { requireTenantInboxAuth } from "@/lib/inbox-auth";
import {
  deleteInboxConversation,
  getInboxConversation,
  getInboxConversationDetail,
  getInboxStorageMode,
  normalizeWhatsAppPhone,
  updateInboxConversationState,
} from "@/lib/inbox-store";

export const dynamic = "force-dynamic";

const PatchConversationSchema = z.object({
  aiPaused: z.boolean().optional(),
  pausedReason: z.enum(["manual", "escalated", "human_replied"]).nullable().optional(),
  customerName: z.string().max(120).optional(),
  markRead: z.boolean().optional(),
});

export async function GET(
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

  const scopedOpts = { storeSlug: auth.scopeSlug };
  const detail = await getInboxConversationDetail(phone, scopedOpts);
  if (!detail.conversation) {
    return NextResponse.json({ ok: false, error: "المحادثة غير موجودة." }, { status: 404 });
  }

  let conversation = detail.conversation;
  if (conversation.unreadCount > 0) {
    const updated = await updateInboxConversationState(phone, { markRead: true }, scopedOpts);
    if (updated) conversation = updated;
  }

  return NextResponse.json(
    {
      ok: true,
      storageMode: getInboxStorageMode(),
      conversation,
      messages: detail.messages,
    },
    {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    }
  );
}

export async function PATCH(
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

  const parsed = PatchConversationSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: "بيانات التحديث غير صالحة." }, { status: 400 });
  }

  const conversation = await updateInboxConversationState(phone, parsed.data, {
    storeSlug: auth.scopeSlug,
  });
  if (!conversation) {
    return NextResponse.json({ ok: false, error: "المحادثة غير موجودة." }, { status: 404 });
  }

  return NextResponse.json(
    { ok: true, conversation },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

export async function DELETE(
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

  const scopedOpts = { storeSlug: auth.scopeSlug };
  const existing = await getInboxConversation(phone, scopedOpts);
  if (!existing) {
    return NextResponse.json({ ok: false, error: "المحادثة غير موجودة." }, { status: 404 });
  }

  if (existing.phoneNumberId) {
    clearSessionHistory(existing.storeSlug, `wa:${existing.phoneNumberId}:${phone}`);
  }

  const deleted = await deleteInboxConversation(phone, scopedOpts);
  if (!deleted) {
    return NextResponse.json({ ok: false, error: "المحادثة غير موجودة." }, { status: 404 });
  }

  return NextResponse.json(
    { ok: true, deleted: true, phone },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
