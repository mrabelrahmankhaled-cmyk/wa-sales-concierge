import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  CLINIC_INBOX_COOKIE_NAME,
  createClinicInboxSessionToken,
  createInboxSessionToken,
  getInboxCookieOptions,
  INBOX_COOKIE_NAME,
  isInboxPasswordConfigured,
  isTenantInboxPasswordConfigured,
  verifyClinicInboxPassword,
  verifyInboxPassword,
} from "@/lib/inbox-auth";
import { loadStore, StoreNotFoundError } from "@/lib/store";

const LoginSchema = z.object({
  password: z.string().min(1),
  slug: z.string().trim().min(1).max(80).optional(),
});

export async function POST(request: NextRequest): Promise<NextResponse> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "طلب غير صالح." }, { status: 400 });
  }

  const parsed = LoginSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: "يرجى إدخال كلمة المرور." },
      { status: 400 }
    );
  }

  const requestedSlug = parsed.data.slug?.trim().toLowerCase() || "";
  const isClinicPortal = Boolean(requestedSlug && requestedSlug !== "raddak-sales");

  if (isClinicPortal) {
    try {
      loadStore(requestedSlug);
    } catch (error) {
      if (error instanceof StoreNotFoundError) {
        return NextResponse.json(
          { ok: false, error: "صندوق العيادة غير موجود." },
          { status: 404 }
        );
      }
      throw error;
    }

    if (!isTenantInboxPasswordConfigured(requestedSlug)) {
      return NextResponse.json(
        {
          ok: false,
          error: "كلمة مرور صندوق الاستقبال غير مضبوطة لهذه العيادة بعد.",
          reason: "inbox_password_not_configured",
        },
        { status: 503 }
      );
    }

    if (verifyClinicInboxPassword(requestedSlug, parsed.data.password)) {
      const token = createClinicInboxSessionToken(requestedSlug);
      const response = NextResponse.json(
        { ok: true, authenticated: true, scopeSlug: requestedSlug },
        { status: 200 }
      );
      response.cookies.set(CLINIC_INBOX_COOKIE_NAME, token, getInboxCookieOptions());
      return response;
    }

    if (verifyInboxPassword(parsed.data.password)) {
      const token = createInboxSessionToken();
      const response = NextResponse.json(
        { ok: true, authenticated: true, scopeSlug: requestedSlug, isMaster: true },
        { status: 200 }
      );
      response.cookies.set(INBOX_COOKIE_NAME, token, getInboxCookieOptions());
      return response;
    }

    return NextResponse.json(
      { ok: false, error: "كلمة المرور غير صحيحة." },
      { status: 401 }
    );
  }

  // Master founder /inbox login
  if (!isInboxPasswordConfigured()) {
    return NextResponse.json(
      {
        ok: false,
        error: "كلمة مرور صندوق المحادثات (INBOX_PASSWORD) غير مضبوطة على الخادم.",
        reason: "inbox_password_not_configured",
      },
      { status: 503 }
    );
  }

  if (!verifyInboxPassword(parsed.data.password)) {
    return NextResponse.json(
      { ok: false, error: "كلمة المرور غير صحيحة." },
      { status: 401 }
    );
  }

  const token = createInboxSessionToken();
  const response = NextResponse.json({ ok: true, authenticated: true }, { status: 200 });
  response.cookies.set(INBOX_COOKIE_NAME, token, getInboxCookieOptions());
  return response;
}

export async function DELETE(request: NextRequest): Promise<NextResponse> {
  const slug = request.nextUrl.searchParams.get("slug")?.trim().toLowerCase() || "";
  const response = NextResponse.json({ ok: true, authenticated: false }, { status: 200 });
  if (slug && slug !== "raddak-sales") {
    response.cookies.set(CLINIC_INBOX_COOKIE_NAME, "", getInboxCookieOptions(0));
  } else {
    response.cookies.set(INBOX_COOKIE_NAME, "", getInboxCookieOptions(0));
  }
  return response;
}
