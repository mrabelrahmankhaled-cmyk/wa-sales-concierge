import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { normalizeEnvSlug } from "./whatsappTenants";

export const INBOX_COOKIE_NAME = "raddak_inbox_session";
export const CLINIC_INBOX_COOKIE_NAME = "raddak_clinic_inbox_session";
export const INBOX_SESSION_TTL_SECONDS = 14 * 24 * 60 * 60; // 14 days

function getConfiguredPassword(): string | null {
  const raw = process.env.INBOX_PASSWORD?.trim();
  return raw && raw.length > 0 ? raw : null;
}

export function getClinicInboxPassword(slug: string): string | null {
  const clean = slug.trim().toLowerCase();
  if (!clean || clean === "raddak-sales") return null;
  const raw = process.env[`INBOX_PASSWORD_${normalizeEnvSlug(clean)}`]?.trim();
  return raw && raw.length > 0 ? raw : null;
}

export function isInboxPasswordConfigured(): boolean {
  return getConfiguredPassword() !== null;
}

export function isTenantInboxPasswordConfigured(slug?: string | null): boolean {
  const clean = slug?.trim().toLowerCase() ?? "";
  if (!clean || clean === "raddak-sales") {
    return isInboxPasswordConfigured();
  }
  return getClinicInboxPassword(clean) !== null || isInboxPasswordConfigured();
}

function sha256Buffer(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function deriveSigningKey(password: string): Buffer {
  return createHmac("sha256", password).update("raddak-inbox-session-v1", "utf8").digest();
}

/**
 * Constant-time password verification against `INBOX_PASSWORD`.
 * Always fails closed when `INBOX_PASSWORD` is unset.
 */
export function verifyInboxPassword(candidate: string): boolean {
  const expected = getConfiguredPassword();
  if (!expected || typeof candidate !== "string" || candidate.length === 0) {
    return false;
  }
  const expectedHash = sha256Buffer(expected);
  const candidateHash = sha256Buffer(candidate);
  return timingSafeEqual(expectedHash, candidateHash);
}

/**
 * Creates an HMAC-SHA256 signed session token bound to the current `INBOX_PASSWORD`.
 * Changing `INBOX_PASSWORD` immediately invalidates all issued sessions.
 */
export function createInboxSessionToken(nowMs = Date.now()): string {
  const password = getConfiguredPassword();
  if (!password) {
    throw new Error("INBOX_PASSWORD is not configured");
  }
  const iatSec = Math.floor(nowMs / 1000);
  const expSec = iatSec + INBOX_SESSION_TTL_SECONDS;
  const payload = `v1.${iatSec}.${expSec}`;
  const sig = createHmac("sha256", deriveSigningKey(password))
    .update(payload, "utf8")
    .digest("hex");
  return `${payload}.${sig}`;
}

/**
 * Verifies an HMAC-signed session token in constant time.
 * Always fails closed if `INBOX_PASSWORD` is unset, signature mismatches, or token is expired.
 */
export function verifyInboxSessionToken(
  token: string | undefined | null,
  nowMs = Date.now()
): boolean {
  const password = getConfiguredPassword();
  if (!password || !token || typeof token !== "string") {
    return false;
  }

  const match = /^(v1\.(\d+)\.(\d+))\.([0-9a-f]{64})$/i.exec(token.trim());
  if (!match) return false;

  const [, payload, iatStr, expStr, providedHex] = match;
  const iatSec = Number.parseInt(iatStr, 10);
  const expSec = Number.parseInt(expStr, 10);
  if (!Number.isFinite(iatSec) || !Number.isFinite(expSec)) return false;

  const expectedSig = createHmac("sha256", deriveSigningKey(password))
    .update(payload, "utf8")
    .digest();
  const providedSig = Buffer.from(providedHex, "hex");
  if (providedSig.length !== expectedSig.length) return false;
  if (!timingSafeEqual(providedSig, expectedSig)) return false;

  return expSec * 1000 > nowMs && iatSec * 1000 <= nowMs + 60_000;
}

export function getInboxCookieOptions(maxAge = INBOX_SESSION_TTL_SECONDS) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge,
  };
}

/**
 * Route guard for `/api/inbox/*`.
 * Returns `null` when authorized, or a `503`/`401` JSON `NextResponse` to return immediately.
 */
export function requireInboxAuth(request: NextRequest): NextResponse | null {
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

  const token = request.cookies.get(INBOX_COOKIE_NAME)?.value;
  if (!verifyInboxSessionToken(token)) {
    return NextResponse.json(
      {
        ok: false,
        error: "يرجى تسجيل الدخول للوصول إلى صندوق المحادثات.",
        reason: "unauthorized",
      },
      { status: 401 }
    );
  }

  return null;
}

function deriveClinicSigningKey(password: string, slug: string): Buffer {
  return createHmac("sha256", password)
    .update(`raddak-clinic-inbox-session-v1:${slug.toLowerCase()}`, "utf8")
    .digest();
}

export function verifyClinicInboxPassword(slug: string, candidate: string): boolean {
  const expected = getClinicInboxPassword(slug);
  if (!expected || typeof candidate !== "string" || candidate.length === 0) {
    return false;
  }
  return timingSafeEqual(sha256Buffer(expected), sha256Buffer(candidate));
}

export function createClinicInboxSessionToken(slug: string, nowMs = Date.now()): string {
  const cleanSlug = slug.trim().toLowerCase();
  const password = getClinicInboxPassword(cleanSlug);
  if (!password) {
    throw new Error(`INBOX_PASSWORD_${normalizeEnvSlug(cleanSlug)} is not configured`);
  }
  const iatSec = Math.floor(nowMs / 1000);
  const expSec = iatSec + INBOX_SESSION_TTL_SECONDS;
  const payload = `v1.${cleanSlug}.${iatSec}.${expSec}`;
  const sig = createHmac("sha256", deriveClinicSigningKey(password, cleanSlug))
    .update(payload, "utf8")
    .digest("hex");
  return `${payload}.${sig}`;
}

export function verifyClinicInboxSessionToken(
  token: string | undefined | null,
  expectedSlug: string,
  nowMs = Date.now()
): boolean {
  const cleanSlug = expectedSlug.trim().toLowerCase();
  const password = getClinicInboxPassword(cleanSlug);
  if (!password || !token || typeof token !== "string" || !cleanSlug) {
    return false;
  }

  const match = /^(v1\.([a-z0-9-]+)\.(\d+)\.(\d+))\.([0-9a-f]{64})$/i.exec(token.trim());
  if (!match) return false;

  const [, payload, tokenSlug, iatStr, expStr, providedHex] = match;
  if (tokenSlug.toLowerCase() !== cleanSlug) return false;
  const iatSec = Number.parseInt(iatStr, 10);
  const expSec = Number.parseInt(expStr, 10);
  if (!Number.isFinite(iatSec) || !Number.isFinite(expSec)) return false;

  const expectedSig = createHmac("sha256", deriveClinicSigningKey(password, cleanSlug))
    .update(payload, "utf8")
    .digest();
  const providedSig = Buffer.from(providedHex, "hex");
  if (providedSig.length !== expectedSig.length) return false;
  if (!timingSafeEqual(providedSig, expectedSig)) return false;

  return expSec * 1000 > nowMs && iatSec * 1000 <= nowMs + 60_000;
}

/**
 * Tenant-scoped auth guard for `/api/inbox/conversations*`:
 * - Omitted or `raddak-sales` slug strictly requires the master founder cookie (`raddak_inbox_session`).
 * - Clinic slug allows either the master cookie (support access) OR that clinic's own scoped cookie.
 */
export function requireTenantInboxAuth(
  request: NextRequest,
  requestedSlug?: string | null
): { error: NextResponse } | { scopeSlug: string; isMaster: boolean } {
  const targetSlug = requestedSlug?.trim().toLowerCase() || "";
  if (!targetSlug || targetSlug === "raddak-sales") {
    const masterError = requireInboxAuth(request);
    if (masterError) return { error: masterError };
    return { scopeSlug: "raddak-sales", isMaster: true };
  }

  if (!/^[a-z0-9-]+$/.test(targetSlug)) {
    return {
      error: NextResponse.json(
        { ok: false, error: "معرّف العيادة غير صالح." },
        { status: 400 }
      ),
    };
  }

  const masterToken = request.cookies.get(INBOX_COOKIE_NAME)?.value;
  if (isInboxPasswordConfigured() && verifyInboxSessionToken(masterToken)) {
    return { scopeSlug: targetSlug, isMaster: true };
  }

  if (!isTenantInboxPasswordConfigured(targetSlug)) {
    return {
      error: NextResponse.json(
        {
          ok: false,
          error: "كلمة مرور صندوق الاستقبال غير مضبوطة لهذه العيادة بعد.",
          reason: "inbox_password_not_configured",
        },
        { status: 503 }
      ),
    };
  }

  const clinicToken = request.cookies.get(CLINIC_INBOX_COOKIE_NAME)?.value;
  if (verifyClinicInboxSessionToken(clinicToken, targetSlug)) {
    return { scopeSlug: targetSlug, isMaster: false };
  }

  return {
    error: NextResponse.json(
      {
        ok: false,
        error: "يرجى تسجيل الدخول للوصول إلى صندوق استقبال العيادة.",
        reason: "unauthorized",
      },
      { status: 401 }
    ),
  };
}
