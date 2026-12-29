import fs from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { requireInboxAuth } from "@/lib/inbox-auth";
import { logSafe, safeErrorCode } from "@/lib/safeLog";

export const dynamic = "force-dynamic";

const DEFAULT_META_APP_ID = "29685091611122970";
const DEFAULT_ABOUT = "مساعد واتساب الذكي للأنشطة التجارية: ردود وطلبات وحجوزات 24/7 — raddak.app";

export async function POST(request: NextRequest): Promise<NextResponse> {
  const authError = requireInboxAuth(request);
  if (authError) return authError;

  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  const appId = process.env.WHATSAPP_APP_ID?.trim() || DEFAULT_META_APP_ID;

  if (!accessToken || !phoneId) {
    return NextResponse.json(
      { ok: false, step: "env", errorCode: "whatsapp_credentials_missing" },
      { status: 503 }
    );
  }

  let fileBuffer: Buffer;
  try {
    fileBuffer = fs.readFileSync(path.join(process.cwd(), "public", "raddak-logo.jpg"));
  } catch (error) {
    logSafe("error", "whatsapp_profile_photo", {
      status: "read_failed",
      errorCode: safeErrorCode(error),
    });
    return NextResponse.json(
      { ok: false, step: "read_logo", errorCode: "logo_file_missing" },
      { status: 500 }
    );
  }

  try {
    // 1. Start Resumable Upload session
    const initUrl = `https://graph.facebook.com/v21.0/${encodeURIComponent(appId)}/uploads?file_name=raddak-logo.jpg&file_length=${fileBuffer.length}&file_type=image/jpeg`;
    const initRes = await fetch(initUrl, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    const initData = (await initRes.json().catch(() => ({}))) as {
      id?: string;
      error?: { code?: unknown };
    };
    if (!initRes.ok || !initData.id) {
      const errorCode =
        initData.error?.code !== undefined ? `graph_${String(initData.error.code)}` : "init_failed";
      logSafe("error", "whatsapp_profile_photo", {
        phoneNumberId: phoneId,
        status: initRes.status,
        reason: "upload_init_failed",
        errorCode,
      });
      return NextResponse.json(
        { ok: false, step: "upload_init", status: initRes.status, errorCode },
        { status: 502 }
      );
    }

    // 2. Upload JPEG bytes to receive profile_picture_handle
    const uploadUrl = `https://graph.facebook.com/v21.0/${initData.id}`;
    const uploadRes = await fetch(uploadUrl, {
      method: "POST",
      headers: {
        Authorization: `OAuth ${accessToken}`,
        file_offset: "0",
        "Content-Type": "image/jpeg",
      },
      body: new Uint8Array(fileBuffer),
      signal: AbortSignal.timeout(15_000),
    });
    const uploadData = (await uploadRes.json().catch(() => ({}))) as {
      h?: string;
      error?: { code?: unknown };
    };
    if (!uploadRes.ok || !uploadData.h) {
      const errorCode =
        uploadData.error?.code !== undefined
          ? `graph_${String(uploadData.error.code)}`
          : "upload_bytes_failed";
      logSafe("error", "whatsapp_profile_photo", {
        phoneNumberId: phoneId,
        status: uploadRes.status,
        reason: "upload_bytes_failed",
        errorCode,
      });
      return NextResponse.json(
        { ok: false, step: "upload_bytes", status: uploadRes.status, errorCode },
        { status: 502 }
      );
    }

    // 3. Apply profile_picture_handle + about to WhatsApp Business Profile
    const profileUrl = `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneId)}/whatsapp_business_profile`;
    const profileRes = await fetch(profileUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        profile_picture_handle: uploadData.h,
        about: DEFAULT_ABOUT,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const profileData = (await profileRes.json().catch(() => ({}))) as {
      success?: boolean;
      error?: { code?: unknown };
    };
    if (!profileRes.ok || profileData.success === false) {
      const errorCode =
        profileData.error?.code !== undefined
          ? `graph_${String(profileData.error.code)}`
          : "profile_update_failed";
      logSafe("error", "whatsapp_profile_photo", {
        phoneNumberId: phoneId,
        status: profileRes.status,
        reason: "profile_update_failed",
        errorCode,
      });
      return NextResponse.json(
        { ok: false, step: "profile_update", status: profileRes.status, errorCode },
        { status: 502 }
      );
    }

    logSafe("info", "whatsapp_profile_photo", {
      phoneNumberId: phoneId,
      status: "updated",
    });
    return NextResponse.json({ ok: true, status: profileRes.status }, { status: 200 });
  } catch (error) {
    const errorCode = safeErrorCode(error);
    logSafe("error", "whatsapp_profile_photo", {
      phoneNumberId: phoneId,
      status: "failed",
      errorCode,
    });
    return NextResponse.json({ ok: false, step: "exception", errorCode }, { status: 502 });
  }
}
