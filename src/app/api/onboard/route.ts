import { NextRequest, NextResponse } from "next/server";
import {
  ClinicOnboardingError,
  formatRiyadhTimestamp,
  parseClinicOnboardingInput,
} from "@/lib/clinicOnboarding";
import { processClinicOnboardingIntake } from "@/lib/onboarding-pipeline";
import { logSafe, safeErrorCode } from "@/lib/safeLog";
import { getWebhookDefaultDependencies } from "@/lib/whatsapp-webhook";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 150_000;

export async function POST(request: NextRequest): Promise<NextResponse> {
  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return NextResponse.json(
      { ok: false, error: "تعذر قراءة بيانات الاستمارة." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
    return NextResponse.json(
      { ok: false, error: "حجم البيانات المرسلة أكبر من الحد المسموح." },
      { status: 413, headers: { "Cache-Control": "no-store" } }
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    return NextResponse.json(
      { ok: false, error: "صيغة الطلب غير صحيحة." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const submission = parseClinicOnboardingInput(parsedJson);
    const normalizedSubmission = {
      ...submission,
      approvedAt: submission.approvedAt?.trim() || formatRiyadhTimestamp(new Date()),
    };

    const deps = getWebhookDefaultDependencies();
    const { record, telegramSent } = await processClinicOnboardingIntake({
      submission: normalizedSubmission,
      source: "web_form",
      fetchImpl: deps?.fetchImpl,
      redisFetchImpl: deps?.redisFetchImpl,
    });

    return NextResponse.json(
      {
        ok: true,
        referenceId: record.referenceId,
        slug: record.slug,
        clinicName: record.clinicName,
        approvedAt: normalizedSubmission.approvedAt,
        telegramSent,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    if (error instanceof ClinicOnboardingError) {
      return NextResponse.json(
        { ok: false, error: "يرجى مراجعة الحقول المطلوبة.", issues: error.issues },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    logSafe("error", "api_onboard", {
      status: "failed",
      errorCode: safeErrorCode(error),
    });
    return NextResponse.json(
      { ok: false, error: "حدث خطأ غير متوقع أثناء إرسال الاستمارة. يرجى المحاولة مرة أخرى." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
