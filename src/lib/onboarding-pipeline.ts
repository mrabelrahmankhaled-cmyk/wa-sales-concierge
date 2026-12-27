import { randomBytes } from "node:crypto";
import {
  buildClinicFilesFromOnboarding,
  buildIntakeFile,
  buildOnboardingSummaryText,
  businessTypeLabel,
  formatOnboardingAgentPrompt,
  needsManualTenantSetup,
  type BusinessType,
  type ClinicOnboardingSubmission,
} from "./clinicOnboarding";
import { logSafe, safeErrorCode } from "./safeLog";
import { escapeTelegramHtml, sendTelegramDocumentAlert } from "./telegram-notifier";
import type { Product, StoreConfig } from "./types";

const REDIS_TIMEOUT_MS = 3_000;
const ONBOARD_INDEX_KEY = "raddak:onboard:index";
const MAX_ONBOARD_RECORDS = 200;

export type OnboardingSource = "web_form" | "whatsapp_ai";

export interface StoredOnboardingRecord {
  referenceId: string;
  source: OnboardingSource;
  createdAt: string; // ISO-8601
  slug: string;
  /** Absent on records stored before the business-type field existed. */
  businessType?: BusinessType;
  clinicName: string;
  city: string;
  branches: string[];
  workingHours: string;
  approverName: string;
  approverRole: string;
  receptionPhone: string;
  receptionEmail: string;
  whatsappPhone?: string;
  pricingMode: "manual" | "whatsapp_attachment";
  servicesCount: number;
  intakeFile: ReturnType<typeof buildIntakeFile>;
  config: StoreConfig;
  catalog: Product[];
  summaryText: string;
  agentPrompt: string;
}

export interface OnboardingStoreOptions {
  fetchImpl?: typeof fetch;
}

const memoryRecords = new Map<string, StoredOnboardingRecord>();

export function resetOnboardingMemoryStore(): void {
  memoryRecords.clear();
}

function getRedisConfig(): { url: string; token: string } | null {
  const url = (
    process.env.UPSTASH_REDIS_REST_URL?.trim() ||
    process.env.KV_REST_API_URL?.trim() ||
    ""
  ).replace(/\/+$/, "");
  const token =
    process.env.UPSTASH_REDIS_REST_TOKEN?.trim() ||
    process.env.KV_REST_API_TOKEN?.trim() ||
    "";
  return url && token ? { url, token } : null;
}

function itemKey(referenceId: string): string {
  return `raddak:onboard:item:${referenceId.trim().toUpperCase()}`;
}

async function redisCommand(
  command: Array<string | number>,
  options?: OnboardingStoreOptions
): Promise<{ ok: true; result: unknown } | { ok: false }> {
  const cfg = getRedisConfig();
  if (!cfg) return { ok: false };

  const fetchFn = options?.fetchImpl ?? fetch;
  try {
    const res = await fetchFn(cfg.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(REDIS_TIMEOUT_MS),
    });
    if (!res.ok) {
      logSafe("warn", "onboard_redis", { status: res.status, reason: "http_error" });
      return { ok: false };
    }
    const data = (await res.json()) as { result?: unknown; error?: unknown };
    if (data.error) {
      logSafe("warn", "onboard_redis", { errorCode: "redis_command_error" });
      return { ok: false };
    }
    return { ok: true, result: data.result ?? null };
  } catch (error) {
    logSafe("warn", "onboard_redis", {
      status: "unreachable",
      errorCode: safeErrorCode(error),
    });
    return { ok: false };
  }
}

function safeParseRecord(raw: unknown): StoredOnboardingRecord | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    return JSON.parse(raw) as StoredOnboardingRecord;
  } catch {
    return null;
  }
}

export function generateOnboardingReferenceId(): string {
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const bytes = randomBytes(4);
  let suffix = "";
  for (let i = 0; i < 4; i += 1) {
    suffix += alphabet[bytes[i] % alphabet.length];
  }
  return `RDK-${suffix}`;
}

function getAppBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_APP_URL?.trim() || "https://raddak.app").replace(/\/+$/, "");
}

/** Telegram captions are cut at ~1,000 chars; keep free-text fields short so HTML tags never break. */
function clip(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;
}

function buildTelegramOnboardingCaption(record: StoredOnboardingRecord): string {
  const sourceLabel =
    record.source === "whatsapp_ai" ? "🤖 محادثة واتساب الذكية" : "🌐 استمارة الموقع (/onboard)";
  const servicesLine =
    record.pricingMode === "whatsapp_attachment" && record.servicesCount === 0
      ? "📎 قائمة الأسعار ستُرسل كملف على واتساب"
      : `${record.servicesCount} منتج/خدمة معتمدة`;
  const branchesLine =
    record.branches.length > 0 ? record.branches.join("، ") : record.city;

  const lines = [
    `🚀 <b>طلب تفعيل نشاط جديد — #${escapeTelegramHtml(record.referenceId)}</b>`,
    `📌 <b>المصدر:</b> ${sourceLabel}`,
    "",
    `🏷️ <b>نوع النشاط:</b> ${escapeTelegramHtml(businessTypeLabel(record.businessType))}`,
    `<b>اسم النشاط:</b> ${escapeTelegramHtml(record.clinicName)}`,
    `<b>المعرّف:</b> <code>${escapeTelegramHtml(record.slug)}</code>`,
    `<b>المدينة/الفروع/التوصيل:</b> ${escapeTelegramHtml(record.city)} — ${escapeTelegramHtml(clip(branchesLine, 150))}`,
    `<b>أوقات الدوام:</b> ${escapeTelegramHtml(clip(record.workingHours, 100))}`,
    `<b>المنتجات/الخدمات:</b> ${escapeTelegramHtml(servicesLine)}`,
    `<b>المعتمد:</b> ${escapeTelegramHtml(record.approverName)} (${escapeTelegramHtml(record.approverRole)})`,
    `<b>الجوال/واتساب:</b> <code>${escapeTelegramHtml(record.receptionPhone || record.whatsappPhone || "—")}</code>`,
  ];

  if (record.receptionEmail) {
    lines.push(`<b>الإيميل:</b> ${escapeTelegramHtml(record.receptionEmail)}`);
  }

  lines.push(
    "",
    `<b>أمر التجهيز الجاهز:</b>`,
    `<code>npm run new-clinic -- --from ${escapeTelegramHtml(record.slug)}-intake.json</code>`
  );

  if (needsManualTenantSetup(record.businessType)) {
    lines.push("⚠️ <i>ليست عيادة: عدّل نصوص الملفات المولّدة لتناسب النشاط قبل مشاركة التجربة.</i>");
  }

  return lines.join("\n");
}

export async function processClinicOnboardingIntake(params: {
  submission: ClinicOnboardingSubmission;
  source: OnboardingSource;
  referenceId?: string;
  whatsappPhone?: string;
  now?: Date;
  fetchImpl?: typeof fetch;
  redisFetchImpl?: typeof fetch;
}): Promise<{ record: StoredOnboardingRecord; telegramSent: boolean }> {
  const now = params.now ?? new Date();
  const files = buildClinicFilesFromOnboarding(params.submission, now);
  const finalSubmission: ClinicOnboardingSubmission = {
    ...params.submission,
    slug: files.slug,
  };
  const referenceId = (params.referenceId?.trim() || generateOnboardingReferenceId()).toUpperCase();
  const intakeFile = buildIntakeFile(finalSubmission, now);

  const record: StoredOnboardingRecord = {
    referenceId,
    source: params.source,
    createdAt: now.toISOString(),
    slug: files.slug,
    ...(finalSubmission.businessType ? { businessType: finalSubmission.businessType } : {}),
    clinicName: finalSubmission.clinicName.trim(),
    city: finalSubmission.city.trim(),
    branches: files.config.branches ?? [finalSubmission.city.trim()],
    workingHours: finalSubmission.workingHours.trim(),
    approverName: finalSubmission.approverName.trim(),
    approverRole: finalSubmission.approverRole.trim(),
    receptionPhone: finalSubmission.receptionPhone?.trim() || "",
    receptionEmail: finalSubmission.receptionEmail?.trim() || "",
    ...(params.whatsappPhone ? { whatsappPhone: params.whatsappPhone.trim() } : {}),
    pricingMode: finalSubmission.pricingMode,
    servicesCount: files.catalog.length,
    intakeFile,
    config: files.config,
    catalog: files.catalog,
    summaryText: buildOnboardingSummaryText(finalSubmission),
    agentPrompt: formatOnboardingAgentPrompt(finalSubmission),
  };

  memoryRecords.set(referenceId, record);
  const redisOpts = params.redisFetchImpl ? { fetchImpl: params.redisFetchImpl } : undefined;
  if (getRedisConfig()) {
    await redisCommand(["SET", itemKey(referenceId), JSON.stringify(record)], redisOpts);
    await redisCommand(["ZADD", ONBOARD_INDEX_KEY, now.getTime(), referenceId], redisOpts);
    await redisCommand(
      ["ZREMRANGEBYRANK", ONBOARD_INDEX_KEY, 0, -(MAX_ONBOARD_RECORDS + 1)],
      redisOpts
    );
  }

  const filename = `${record.slug}-intake.json`;
  const tgRes = await sendTelegramDocumentAlert({
    filename,
    mimeType: "application/json",
    content: JSON.stringify(intakeFile, null, 2) + "\n",
    captionHtml: buildTelegramOnboardingCaption(record),
    buttonText: "📋 فتح طلبات التفعيل في الصندوق",
    buttonUrl: `${getAppBaseUrl()}/inbox?tab=onboard`,
    slug: record.slug,
    fetchImpl: params.fetchImpl,
  });

  logSafe("info", "clinic_onboard_intake", {
    slug: record.slug,
    referenceId: record.referenceId,
    channel: params.source,
    status: tgRes.sent ? "telegram_sent" : "stored",
  });

  return { record, telegramSent: tgRes.sent };
}

export async function listOnboardingRecords(
  limit = 50,
  options?: OnboardingStoreOptions
): Promise<StoredOnboardingRecord[]> {
  const cap = Math.max(1, Math.min(200, Math.floor(limit)));

  if (getRedisConfig()) {
    const idxRes = await redisCommand(["ZREVRANGE", ONBOARD_INDEX_KEY, 0, cap - 1], options);
    if (idxRes.ok && Array.isArray(idxRes.result)) {
      const refs = idxRes.result.filter((r): r is string => typeof r === "string" && r.length > 0);
      if (refs.length === 0) return [];
      const mgetRes = await redisCommand(["MGET", ...refs.map(itemKey)], options);
      if (mgetRes.ok && Array.isArray(mgetRes.result)) {
        const out: StoredOnboardingRecord[] = [];
        for (const raw of mgetRes.result) {
          const parsed = safeParseRecord(raw);
          if (parsed) out.push(parsed);
        }
        return out.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      }
    }
  }

  return [...memoryRecords.values()]
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, cap);
}

export async function getOnboardingRecord(
  referenceId: string,
  options?: OnboardingStoreOptions
): Promise<StoredOnboardingRecord | null> {
  const cleanRef = referenceId.trim().toUpperCase();
  if (!cleanRef) return null;

  if (getRedisConfig()) {
    const remote = await redisCommand(["GET", itemKey(cleanRef)], options);
    if (remote.ok) {
      return safeParseRecord(remote.result);
    }
  }

  return memoryRecords.get(cleanRef) ?? null;
}

export async function deleteOnboardingRecord(
  referenceId: string,
  options?: OnboardingStoreOptions
): Promise<boolean> {
  const cleanRef = referenceId.trim().toUpperCase();
  if (!cleanRef) return false;

  const existing = await getOnboardingRecord(cleanRef, options);
  memoryRecords.delete(cleanRef);

  if (getRedisConfig()) {
    await redisCommand(["DEL", itemKey(cleanRef)], options);
    await redisCommand(["ZREM", ONBOARD_INDEX_KEY, cleanRef], options);
  }

  return Boolean(existing);
}
