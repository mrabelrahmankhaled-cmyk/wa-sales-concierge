import { logSafe } from "./safeLog";
import { listStoreSlugs, loadStore } from "./store";

/** `raddak-riyadh` -> `RADDAK_RIYADH` (uppercase, non-alphanumeric -> `_`), used for per-tenant env var names. */
export function normalizeEnvSlug(slug: string): string {
  return slug.toUpperCase().replace(/[^A-Z0-9]/g, "_");
}

function readTenantsJson(): Record<string, string> {
  const raw = process.env.WA_TENANTS_JSON?.trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [phoneId, slug] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof slug === "string" && slug.trim()) out[phoneId.trim()] = slug.trim();
    }
    return out;
  } catch {
    logSafe("warn", "whatsapp_tenants", { reason: "invalid_WA_TENANTS_JSON" });
    return {};
  }
}

function storeExists(slug: string): boolean {
  try {
    loadStore(slug);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves the tenant slug for a Meta `phone_number_id` (no secrets involved):
 *   1. `WA_TENANTS_JSON` env map `{ "<phoneNumberId>": "<slug>" }`
 *   2. a store whose `config.whatsappPhoneNumberId` matches
 *   3. `DEFAULT_STORE_SLUG` ONLY when the id equals `WHATSAPP_PHONE_NUMBER_ID`
 *      (a payload without `phone_number_id` is treated as the default number for legacy single-number setups)
 */
export function resolveTenantSlug(phoneNumberId: string | undefined | null): string | null {
  const defaultPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  const id = phoneNumberId?.trim() || defaultPhoneId;
  if (!id) return null;

  const mapped = readTenantsJson()[id];
  if (mapped) return storeExists(mapped) ? mapped : null;

  for (const slug of listStoreSlugs()) {
    try {
      if (loadStore(slug).config.whatsappPhoneNumberId === id) return slug;
    } catch {
      // Invalid tenant folders are ignored for routing.
    }
  }

  if (defaultPhoneId && id === defaultPhoneId) {
    const fallback = process.env.DEFAULT_STORE_SLUG?.trim() || "demo-jewelry";
    return storeExists(fallback) ? fallback : null;
  }
  return null;
}

/** Graph API access token strictly from env: `WA_TOKEN_<SLUG>`, falling back to `WHATSAPP_ACCESS_TOKEN`. */
export function resolveAccessTokenForSlug(slug: string): string | null {
  return (
    process.env[`WA_TOKEN_${normalizeEnvSlug(slug)}`]?.trim() ||
    process.env.WHATSAPP_ACCESS_TOKEN?.trim() ||
    null
  );
}

export interface ResolvedWhatsAppTenant {
  slug: string;
  phoneNumberId: string;
  accessToken: string;
}

/**
 * Resolves tenant + env-only access token for an inbound `phone_number_id`.
 * Returns null (with non-PII telemetry only) when no tenant or token is available.
 */
export function resolveWhatsAppTenant(phoneNumberId: string | undefined | null): ResolvedWhatsAppTenant | null {
  const slug = resolveTenantSlug(phoneNumberId);
  const effectivePhoneId = phoneNumberId?.trim() || process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() || "";
  if (!slug) {
    logSafe("warn", "whatsapp_tenant_unresolved", { phoneNumberId: effectivePhoneId || null, slug: null });
    return null;
  }
  const accessToken = resolveAccessTokenForSlug(slug);
  if (!accessToken) {
    logSafe("warn", "whatsapp_token_missing", { phoneNumberId: effectivePhoneId || null, slug });
    return null;
  }
  return { slug, phoneNumberId: effectivePhoneId, accessToken };
}
