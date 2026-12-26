import { NextRequest, NextResponse } from "next/server";
import { requireInboxAuth } from "@/lib/inbox-auth";
import { deleteOnboardingRecord, listOnboardingRecords } from "@/lib/onboarding-pipeline";
import { getWebhookDefaultDependencies } from "@/lib/whatsapp-webhook";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const authError = requireInboxAuth(request);
  if (authError) return authError;

  const redisFetchImpl = getWebhookDefaultDependencies()?.redisFetchImpl;
  const records = await listOnboardingRecords(50, redisFetchImpl ? { fetchImpl: redisFetchImpl } : undefined);

  return NextResponse.json(
    { ok: true, records },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

export async function DELETE(request: NextRequest): Promise<NextResponse> {
  const authError = requireInboxAuth(request);
  if (authError) return authError;

  const ref = request.nextUrl.searchParams.get("ref")?.trim();
  if (!ref) {
    return NextResponse.json(
      { ok: false, error: "رقم الطلب مطلوب." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const redisFetchImpl = getWebhookDefaultDependencies()?.redisFetchImpl;
  const deleted = await deleteOnboardingRecord(ref, redisFetchImpl ? { fetchImpl: redisFetchImpl } : undefined);
  if (!deleted) {
    return NextResponse.json(
      { ok: false, error: "الطلب غير موجود." },
      { status: 404, headers: { "Cache-Control": "no-store" } }
    );
  }

  return NextResponse.json(
    { ok: true },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
