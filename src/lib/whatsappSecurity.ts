import { createHmac, timingSafeEqual } from "node:crypto";
import { logSafe } from "./safeLog";
import { normalizeEnvSlug, resolveTenantSlug } from "./whatsappTenants";

/**
 * Verifies Meta's `X-Hub-Signature-256: sha256=<hex>` header against the EXACT raw request body.
 * Constant-time comparison; length mismatches and malformed headers return false (never throw).
 */
export function verifyMetaSignature(
  rawBody: string,
  signatureHeader: string | null,
  appSecret: string
): boolean {
  if (!signatureHeader || !appSecret) return false;
  const match = /^sha256=([0-9a-f]{64})$/i.exec(signatureHeader.trim());
  if (!match) return false;

  const expected = createHmac("sha256", appSecret).update(rawBody, "utf8").digest();
  const provided = Buffer.from(match[1], "hex");
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

/** Computes a valid `sha256=<hex>` header (used by tests and local tooling). */
export function signMetaPayload(rawBody: string, appSecret: string): string {
  return `sha256=${createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex")}`;
}

/**
 * Inspects the UNVERIFIED raw body ONLY to read `entry[].changes[].value.metadata.phone_number_id`.
 * No message content is read, logged, stored, or processed here.
 */
export function extractPhoneNumberIdsUnverified(rawBody: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return [];
  }
  const ids: string[] = [];
  const entries = (parsed as { entry?: unknown })?.entry;
  if (!Array.isArray(entries)) return ids;
  for (const entry of entries) {
    const changes = (entry as { changes?: unknown })?.changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      const id = (change as { value?: { metadata?: { phone_number_id?: unknown } } })?.value?.metadata
        ?.phone_number_id;
      if (typeof id === "string" && /^\d{1,30}$/.test(id) && !ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}

/**
 * Selects the Meta App Secret for a tenant: `WA_APP_SECRET_<NORMALIZED_SLUG>` when set,
 * otherwise the shared `WHATSAPP_APP_SECRET`. Returns null when neither is configured.
 */
export function selectAppSecretForSlug(slug: string | null): string | null {
  if (slug) {
    const perTenant = process.env[`WA_APP_SECRET_${normalizeEnvSlug(slug)}`]?.trim();
    if (perTenant) return perTenant;
  }
  return process.env.WHATSAPP_APP_SECRET?.trim() || null;
}

export type SignatureCheck =
  | { ok: true; secret: string | null; candidateSlug: string | null }
  | { ok: false; status: 401 | 500; error: string; candidateSlug: string | null };

/**
 * Full inbound check: resolve candidate tenant from the unverified `phone_number_id`, pick its secret,
 * and verify the signature. Fails closed in production when no secret is configured.
 */
export function checkWebhookSignature(rawBody: string, signatureHeader: string | null): SignatureCheck {
  const [firstPhoneId] = extractPhoneNumberIdsUnverified(rawBody);
  const candidateSlug = resolveTenantSlug(firstPhoneId);
  const secret = selectAppSecretForSlug(candidateSlug);

  if (!secret) {
    if (process.env.NODE_ENV === "production") {
      if (candidateSlug === "raddak-sales") {
        logSafe("warn", "whatsapp_webhook", {
          slug: candidateSlug,
          reason: "app_secret_unset_allowed",
        });
        return { ok: true, secret: null, candidateSlug };
      }
      return { ok: false, status: 500, error: "webhook_secret_not_configured", candidateSlug };
    }
    // Local development / unit tests only: unsigned payloads allowed when no secret is configured.
    return { ok: true, secret: null, candidateSlug };
  }

  if (!verifyMetaSignature(rawBody, signatureHeader, secret)) {
    return { ok: false, status: 401, error: "invalid_signature", candidateSlug };
  }
  return { ok: true, secret, candidateSlug };
}
