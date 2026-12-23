import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  createInboxSessionToken,
  getInboxCookieOptions,
  INBOX_COOKIE_NAME,
  isInboxPasswordConfigured,
  verifyInboxPassword,
} from "@/lib/inbox-auth";

const LoginSchema = z.object({
  password: z.string().min(1),
});

export async function POST(request: NextRequest): Promise<NextResponse> {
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

export async function DELETE(): Promise<NextResponse> {
  const response = NextResponse.json({ ok: true, authenticated: false }, { status: 200 });
  response.cookies.set(INBOX_COOKIE_NAME, "", getInboxCookieOptions(0));
  return response;
}
