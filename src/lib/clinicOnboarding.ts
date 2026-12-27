/**
 * رَدّك (Raddak) — clinic onboarding intake → tenant files.
 *
 * Pure & client-safe (no `fs`, no secrets): used by the `/onboard` form in the browser AND by
 * `scripts/new-clinic.mjs --from <slug>-intake.json`, so both produce byte-identical files.
 *
 * PRIVACY: reception email/phone and approver details are kept ONLY in the downloaded intake JSON
 * and the WhatsApp summary. They are NEVER written into `config.json` (committed to GitHub).
 */
import { z } from "zod";
import {
  BUSINESS_TYPES,
  type BusinessType,
  ClinicCatalogSchema,
  StoreConfigSchema,
  type Product,
  type StoreConfig,
} from "./types";

export const PLACEHOLDER_HANDOFF_PHONE = "+966500000000";
export const ONBOARD_WHATSAPP_URL_LIMIT = 6000;
export const INTAKE_KIND = "raddak-clinic-intake";

export type WhatsAppMode = "new_sim" | "coexistence";
export type PricingMode = "manual" | "whatsapp_attachment";
export type PriceType = "fixed" | "from";

/** Optional everywhere so older intake files keep working (they keep producing clinic files). */
export { BUSINESS_TYPES, type BusinessType };

/** Stored when a chat lead did not give working hours or a policy. Never shown to customers of general businesses. */
export const UNCONFIRMED_FIELD = "لم تُحدد في المحادثة — تُؤكَّد مع صاحب النشاط";

export const BUSINESS_TYPE_LABELS: Record<BusinessType, string> = {
  store: "متجر إلكتروني",
  restaurant: "مطعم أو كافيه",
  salon: "صالون أو مركز تجميل",
  clinic: "عيادة",
  other: "خدمات أو نشاط آخر",
};

export function parseBusinessType(value: unknown): BusinessType | undefined {
  return BUSINESS_TYPES.find((t) => t === value);
}

export interface ClinicOnboardingService {
  name: string;
  price: number;
  priceType: PriceType;
  duration?: string;
  offerNote?: string;
  /** YYYY-MM-DD, last valid day of the offer (Asia/Riyadh). */
  offerEndsAt?: string;
  branches?: string[];
}

export interface ClinicOnboardingInstallments {
  tabby: boolean;
  tamara: boolean;
  note?: string;
}

export interface ClinicOnboardingSubmission {
  /** Picked on /onboard or in chat; decides the generated wording and tool. */
  businessType?: BusinessType;
  /** Arabic business name (field name kept for intake-file compatibility). */
  clinicName: string;
  /** Optional Latin slug; auto-suggested when blank. Must NOT start with `demo-`. */
  slug?: string;
  city: string;
  branches: string[];
  workingHours: string;
  /** 0 = Sunday ... 6 = Saturday (Asia/Riyadh). Defaults to [5] (Friday). */
  closedWeekdays: number[];
  installments: ClinicOnboardingInstallments;
  cancellationPolicy: string;
  /** Ops only (Apps Script RECEPTION_EMAIL / Resend). Never written to config.json. */
  receptionEmail: string;
  /** Ops only. Never written to config.json. */
  receptionPhone: string;
  whatsappMode: WhatsAppMode;
  pricingMode: PricingMode;
  services: ClinicOnboardingService[];
  // ---- Approval audit (all required) ----
  approvedByClinic: boolean;
  approverName: string;
  approverRole: string;
  /** Auto-filled at submission time, Asia/Riyadh ("YYYY-MM-DD HH:mm (Asia/Riyadh)"). */
  approvedAt: string;
}

export interface ClinicSetupReminders {
  receptionEmail: string;
  receptionPhone: string;
  whatsappMode: WhatsAppMode;
}

export interface ClinicOnboardingFiles {
  slug: string;
  config: StoreConfig;
  catalog: Product[];
  setupReminders: ClinicSetupReminders;
  /** Non-blocking notes (e.g. offer already expired, placeholder handoff phone). */
  warnings: string[];
}

export class ClinicOnboardingError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`Invalid clinic onboarding submission: ${issues.join(" | ")}`);
    this.name = "ClinicOnboardingError";
    this.issues = issues;
  }
}

export const WEEKDAY_LABELS_AR = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];

const FORBIDDEN_KEYS = new Set(["accesstoken", "appsecret", "webhooksecret"]);
const SECRET_LIKE_KEY = /(secret|token|apikey|api_key|password)$/i;

/** Lists every secret-looking key anywhere in the value (recursive). */
export function findSecretKeys(value: unknown, prefix = ""): string[] {
  const found: string[] = [];
  if (!value || typeof value !== "object") return found;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const keyPath = prefix ? `${prefix}.${key}` : key;
    if (FORBIDDEN_KEYS.has(key.toLowerCase()) || SECRET_LIKE_KEY.test(key)) found.push(keyPath);
    found.push(...findSecretKeys(child, keyPath));
  }
  return found;
}

/** "YYYY-MM-DD HH:mm (Asia/Riyadh)" */
export function formatRiyadhTimestamp(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")} (Asia/Riyadh)`;
}

function riyadhIsoDate(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

const AR_TO_LATIN: Record<string, string> = {
  ا: "a", أ: "a", إ: "e", آ: "a", ء: "", ؤ: "o", ئ: "e", ب: "b", ت: "t", ث: "th", ج: "j", ح: "h",
  خ: "kh", د: "d", ذ: "th", ر: "r", ز: "z", س: "s", ش: "sh", ص: "s", ض: "d", ط: "t", ظ: "z",
  ع: "a", غ: "gh", ف: "f", ق: "q", ك: "k", ل: "l", م: "m", ن: "n", ه: "h", ة: "a", و: "w",
  ي: "y", ى: "a",
};

function simpleHash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36).slice(0, 5);
}

/** Suggests a Latin slug from the (usually Arabic) clinic name + city. Never starts with `demo-`. */
export function suggestClinicSlug(clinicName: string, city = ""): string {
  const translit = (s: string) =>
    s
      .replace(/[ً-ْـ]/g, "")
      .replace(/^ال/, "")
      .split("")
      .map((ch) => AR_TO_LATIN[ch] ?? ch)
      .join("")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  const words = clinicName
    .trim()
    .split(/\s+/)
    .filter((w) => !["عيادة", "عيادات", "مجمع", "مركز", "clinic", "clinics"].includes(w.toLowerCase()))
    .map((w) => translit(w.replace(/^ال/, "")))
    .filter(Boolean);
  let slug = words.slice(0, 3).join("-");
  const citySlug = translit(city);
  if (slug && citySlug && !slug.includes(citySlug)) slug = `${slug}-${citySlug}`;
  slug = slug.replace(/-+/g, "-").slice(0, 40).replace(/-+$/g, "");
  if (!slug) slug = `clinic-${simpleHash(`${clinicName}|${city}`)}`;
  if (slug.startsWith("demo-")) slug = `clinic-${slug.slice(5)}`;
  return slug;
}

const ServiceSchema = z.object({
  name: z.string(),
  price: z.number(),
  priceType: z.enum(["fixed", "from"]).optional().default("fixed"),
  duration: z.string().optional(),
  offerNote: z.string().optional(),
  offerEndsAt: z.string().optional(),
  branches: z.array(z.string()).optional(),
});

const SubmissionShapeSchema = z.object({
  businessType: z.enum(BUSINESS_TYPES).optional(),
  clinicName: z.string(),
  slug: z.string().optional(),
  city: z.string(),
  branches: z.array(z.string()).optional().default([]),
  workingHours: z.string(),
  closedWeekdays: z.array(z.number().int().min(0).max(6)).optional().default([5]),
  installments: z
    .object({ tabby: z.boolean(), tamara: z.boolean(), note: z.string().optional() })
    .optional()
    .default({ tabby: false, tamara: false }),
  cancellationPolicy: z.string(),
  receptionEmail: z.string().optional().default(""),
  receptionPhone: z.string().optional().default(""),
  whatsappMode: z.enum(["new_sim", "coexistence"]),
  pricingMode: z.enum(["manual", "whatsapp_attachment"]),
  services: z.array(ServiceSchema).optional().default([]),
  approvedByClinic: z.boolean().optional().default(false),
  approverName: z.string().optional().default(""),
  approverRole: z.string().optional().default(""),
  approvedAt: z.string().optional().default(""),
});

/**
 * Accepts either a raw submission or the downloaded intake file (`{ kind, version, submission }`)
 * and returns a normalized, typed submission. Throws `ClinicOnboardingError` on shape errors.
 */
export function parseClinicOnboardingInput(raw: unknown): ClinicOnboardingSubmission {
  const secrets = findSecretKeys(raw);
  if (secrets.length > 0) {
    throw new ClinicOnboardingError([
      `secret_keys_not_allowed: ${secrets.join(", ")} — tokens/app secrets belong in Vercel env vars only`,
    ]);
  }
  const unwrapped =
    raw && typeof raw === "object" && "submission" in (raw as Record<string, unknown>)
      ? (raw as Record<string, unknown>).submission
      : raw;
  const parsed = SubmissionShapeSchema.safeParse(unwrapped);
  if (!parsed.success) {
    throw new ClinicOnboardingError(
      parsed.error.issues.map((i) => `invalid_field: ${i.path.join(".") || "(root)"} — ${i.message}`)
    );
  }
  const d = parsed.data;
  return {
    ...d,
    slug: d.slug?.trim() || undefined,
    services: d.services.map((s) => ({ ...s, priceType: s.priceType ?? "fixed" })),
  };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isRealIsoDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Returns a list of blocking issues (empty = valid). */
export function validateClinicOnboarding(input: ClinicOnboardingSubmission): string[] {
  const issues: string[] = [];
  const secrets = findSecretKeys(input);
  if (secrets.length > 0) issues.push(`secret_keys_not_allowed: ${secrets.join(", ")}`);

  if (!input.clinicName?.trim()) issues.push("clinicName_required");
  if (!input.city?.trim()) issues.push("city_required");
  if (!input.workingHours?.trim()) issues.push("workingHours_required");
  if (!input.cancellationPolicy?.trim()) issues.push("cancellationPolicy_required");
  if (input.receptionEmail?.trim() && !EMAIL_RE.test(input.receptionEmail.trim())) {
    issues.push("receptionEmail_invalid");
  }

  const slug = (input.slug?.trim() || suggestClinicSlug(input.clinicName ?? "", input.city ?? "")).toLowerCase();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) issues.push("slug_invalid (use a-z, 0-9 and hyphens)");
  if (slug.startsWith("demo-")) issues.push('slug_reserved: real clinic slugs must not start with "demo-"');

  if (input.approvedByClinic !== true) issues.push("approval_required: approvedByClinic must be true");
  if (!input.approverName?.trim()) issues.push("approverName_required");
  if (!input.approverRole?.trim()) issues.push("approverRole_required");

  if (input.pricingMode === "manual" && input.services.length === 0) {
    issues.push("services_required: add at least one service or choose whatsapp_attachment");
  }

  const branches = effectiveBranches(input);
  input.services.forEach((s, idx) => {
    const n = idx + 1;
    if (!s.name?.trim()) issues.push(`service_${n}_name_required`);
    if (typeof s.price !== "number" || !Number.isFinite(s.price) || s.price < 0) {
      issues.push(`service_${n}_price_invalid`);
    }
    if (s.priceType !== "fixed" && s.priceType !== "from") issues.push(`service_${n}_priceType_invalid`);
    if (s.offerEndsAt?.trim() && !isRealIsoDate(s.offerEndsAt.trim())) {
      issues.push(`service_${n}_offerEndsAt_invalid (YYYY-MM-DD)`);
    }
    for (const b of s.branches ?? []) {
      if (b.trim() && !branches.includes(b.trim())) issues.push(`service_${n}_unknown_branch: ${b}`);
    }
  });
  return issues;
}

function effectiveBranches(input: Pick<ClinicOnboardingSubmission, "branches" | "city">): string[] {
  const list = (input.branches ?? []).map((b) => b.trim()).filter(Boolean);
  const unique = Array.from(new Set(list));
  return unique.length > 0 ? unique : [input.city.trim()].filter(Boolean);
}

export function buildInstallmentsText(inst: ClinicOnboardingInstallments, contact = "الاستقبال"): string {
  const providers = [inst.tabby ? "تابي (Tabby)" : "", inst.tamara ? "تمارا (Tamara)" : ""].filter(Boolean);
  const note = inst.note?.trim();
  const base =
    providers.length > 0
      ? `متاح التقسيط عبر ${providers.join(" و")} حسب شروط مزود الخدمة.`
      : `يرجى التواصل مع ${contact} لمعرفة خيارات الدفع والتقسيط المتاحة.`;
  return note ? `${base} ${note}` : base;
}

export function buildOnboardedClinicGreeting(clinicName: string): string {
  return (
    `يا هلا ومرحباً بكم في ${clinicName} 🌿\n` +
    "تتحدثون الآن مع المساعد الآلي للحجوزات (رَدّك). البيانات التي تشاركونها (الاسم ورقم الجوال وتفاصيل الموعد) تُستخدم فقط لتأكيد موعدكم مع العيادة، ولا نطلب رقم الهوية أو أي بيانات طبية.\n" +
    "كيف أقدر أخدمكم اليوم؟ تقدرون تسألون عن الأسعار والعروض أو تحجزون موعدكم مباشرة."
  );
}

function buildQuickPrompts(services: ClinicOnboardingService[]): string[] {
  const first = services.find((s) => s.name.trim());
  const withOffer = services.find((s) => s.offerNote?.trim());
  const prompts = [
    first ? `كم سعر ${first.name.trim()}؟` : "وش الخدمات اللي تقدمونها؟",
    withOffer ? `وش تفاصيل عرض ${withOffer.name.trim()}؟` : "عندكم عروض حالياً؟",
    "أبغى أحجز موعد",
    "وين فروعكم وأوقات الدوام؟",
  ];
  return Array.from(new Set(prompts));
}

type GeneralBusinessType = Exclude<BusinessType, "clinic">;

/** Generated wording per business type. Clinics (and intakes without a type) keep the original clinic texts. */
const BUSINESS_TEXT: Record<
  GeneralBusinessType,
  {
    niche: string;
    footer: string;
    category: string;
    codePrefix: string;
    does: string;
    dataUse: string;
    ask: string;
    listQuestion: string;
    action: string;
    where: string;
    prices: string;
  }
> = {
  store: {
    niche: "متجر إلكتروني",
    footer: "ردود وطلبات متجرك 24 ساعة",
    category: "المنتجات",
    codePrefix: "PRD",
    does: "للطلبات",
    dataUse: "الاسم ورقم الجوال وعنوان التوصيل) تُستخدم فقط لتجهيز طلبكم وتوصيله",
    ask: "تقدرون تسألون عن المنتجات والأسعار أو تطلبون مباشرة من هنا.",
    listQuestion: "وش المنتجات المتوفرة عندكم؟",
    action: "أبغى أطلب",
    where: "كيف التوصيل وكم مدته؟",
    prices: "الأسعار والمنتجات من قائمة المتجر المعتمدة فقط",
  },
  restaurant: {
    niche: "مطعم أو كافيه",
    footer: "ردود وطلبات مطعمك 24 ساعة",
    category: "المنيو",
    codePrefix: "ITM",
    does: "للطلبات",
    dataUse: "الاسم ورقم الجوال وعنوان التوصيل) تُستخدم فقط لتجهيز طلبكم وتوصيله",
    ask: "تقدرون تسألون عن المنيو والأسعار أو تطلبون مباشرة من هنا.",
    listQuestion: "وش عندكم في المنيو؟",
    action: "أبغى أطلب",
    where: "توصلون لوين ومتى الدوام؟",
    prices: "الأصناف والأسعار من المنيو المعتمد فقط",
  },
  salon: {
    niche: "صالون أو مركز تجميل",
    footer: "استقبال وحجوزات صالونك 24 ساعة",
    category: "الخدمات",
    codePrefix: "SRV",
    does: "للحجوزات",
    dataUse: "الاسم ورقم الجوال وتفاصيل الموعد) تُستخدم فقط لتأكيد موعدكم",
    ask: "تقدرون تسألون عن الخدمات والأسعار أو تحجزون موعدكم مباشرة.",
    listQuestion: "وش الخدمات اللي تقدمونها؟",
    action: "أبغى أحجز موعد",
    where: "وين فروعكم وأوقات الدوام؟",
    prices: "الأسعار والخدمات من القائمة المعتمدة فقط",
  },
  other: {
    niche: "خدمات",
    footer: "ردود واستفسارات عملائك 24 ساعة",
    category: "الخدمات",
    codePrefix: "SRV",
    does: "لخدمة العملاء",
    dataUse: "الاسم ورقم الجوال وتفاصيل الطلب) تُستخدم فقط ليتواصل معكم فريقنا بخصوص طلبكم",
    ask: "تقدرون تسألون عن خدماتنا وأسعارها أو تتركون طلبكم ويتواصل معكم الفريق.",
    listQuestion: "وش الخدمات اللي تقدمونها؟",
    action: "أبغى أحد يتواصل معي",
    where: "وين موقعكم وأوقات الدوام؟",
    prices: "الأسعار والخدمات من القائمة المعتمدة فقط",
  },
};

function buildGeneralBusinessConfig(
  type: GeneralBusinessType,
  input: ClinicOnboardingSubmission,
  base: { slug: string; name: string; city: string; branches: string[]; closedWeekdays: number[] }
) {
  const t = BUSINESS_TEXT[type];
  const confirmed = (value: string, fallback: string) =>
    value.trim() === UNCONFIRMED_FIELD ? fallback : value.trim();
  const policy = confirmed(input.cancellationPolicy, "يوضحها لكم فريقنا عند التواصل.");
  const takesOrders = type === "store" || type === "restaurant";
  const first = input.services.find((s) => s.name.trim());
  const offer = input.services.find((s) => s.offerNote?.trim());

  return {
    slug: base.slug,
    businessType: type,
    vertical: type === "salon" ? ("clinic" as const) : ("ecommerce" as const),
    isDemo: false,
    storeName: base.name,
    niche: `${t.niche} في ${base.city}`,
    brandFooter: `مدعوم من رَدّك — ${t.footer}`,
    tagline: `رَدّك — ${t.footer} على واتساب`,
    dialect: "Saudi Arabic",
    currency: "ريال",
    branches: base.branches,
    closedWeekdays: base.closedWeekdays,
    workingHours: confirmed(input.workingHours, "يوضحها لكم فريقنا عند التواصل."),
    installments: buildInstallmentsText(input.installments ?? { tabby: false, tamara: false }, "الفريق"),
    ...(type === "salon" ? { cancellationPolicy: policy } : { returnPolicy: policy }),
    ...(takesOrders
      ? {
          shippingPolicy: `الفروع أو مناطق التوصيل: ${base.branches.join("، ")}. رسوم التوصيل ووقته يؤكدها الفريق مع كل طلب.`,
        }
      : {}),
    humanHandoffPhone: PLACEHOLDER_HANDOFF_PHONE,
    reassuranceText: `🔒 ${t.prices}، وبياناتكم تُستخدم لخدمة طلبكم فقط.`,
    greetingMessage:
      `يا هلا ومرحباً بكم في ${base.name} 🌿\n` +
      `تتحدثون الآن مع المساعد الآلي ${t.does} (رَدّك). البيانات التي تشاركونها (${t.dataUse}.\n` +
      `كيف أقدر أخدمكم اليوم؟ ${t.ask}`,
    quickPrompts: Array.from(
      new Set([
        first ? `كم سعر ${first.name.trim()}؟` : t.listQuestion,
        offer ? `وش تفاصيل عرض ${offer.name.trim()}؟` : "عندكم عروض حالياً؟",
        t.action,
        t.where,
      ])
    ),
  };
}

/**
 * Validates the intake and produces `config.json` + `catalog.json` matching the exact tenant schemas.
 * Throws `ClinicOnboardingError` on any blocking issue (demo- slug, secrets, missing approval, ...).
 */
export function buildClinicFilesFromOnboarding(
  input: ClinicOnboardingSubmission,
  now: Date = new Date()
): ClinicOnboardingFiles {
  const issues = validateClinicOnboarding(input);
  if (issues.length > 0) throw new ClinicOnboardingError(issues);

  const clinicName = input.clinicName.trim();
  const city = input.city.trim();
  const slug = (input.slug?.trim() || suggestClinicSlug(clinicName, city)).toLowerCase();
  const branches = effectiveBranches(input);
  const warnings: string[] = [];
  const today = riyadhIsoDate(now);
  const generalType = input.businessType && input.businessType !== "clinic" ? input.businessType : null;
  const text = generalType ? BUSINESS_TEXT[generalType] : null;

  const catalog: Product[] = input.services.map((s, idx) => {
    const name = s.name.trim();
    const duration = s.duration?.trim() || undefined;
    const offerNote = s.offerNote?.trim() || undefined;
    const offerEndsAt = offerNote ? s.offerEndsAt?.trim() || undefined : undefined;
    const svcBranches = (s.branches ?? []).map((b) => b.trim()).filter(Boolean);
    if (offerEndsAt && today > offerEndsAt) {
      warnings.push(`offer_already_expired: "${name}" (${offerEndsAt}) — it will never be shown to ${text ? "customers" : "patients"}`);
    }
    const priceText = s.priceType === "from" ? `يبدأ من ${s.price} ريال` : `${s.price} ريال`;
    const item: Product = {
      code: `${text?.codePrefix ?? "SRV"}-${String(idx + 1).padStart(2, "0")}`,
      name,
      category: text?.category ?? "خدمات العيادة",
      price: s.price,
      priceType: s.priceType,
      inStock: true,
      description: `${name} — ${priceText}${duration ? ` — المدة: ${duration}` : ""}. السعر معتمد من ${text ? "إدارة النشاط" : "إدارة العيادة"}.`,
    };
    if (duration) item.duration = duration;
    if (offerNote) item.offerNote = offerNote;
    if (offerEndsAt) item.offerEndsAt = offerEndsAt;
    if (svcBranches.length > 0) item.branches = Array.from(new Set(svcBranches));
    return item;
  });

  const closedWeekdays = Array.from(new Set(input.closedWeekdays ?? [5])).sort((a, b) => a - b);

  const clinicConfig = {
    slug,
    vertical: "clinic" as const,
    isDemo: false,
    storeName: clinicName,
    niche: `عيادة في ${city}`,
    brandFooter: "مدعوم من رَدّك — استقبال وحجوزات عيادتك 24 ساعة",
    tagline: "رَدّك — استقبال وحجوزات عيادتك على واتساب 24 ساعة",
    dialect: "Saudi Arabic",
    currency: "ريال",
    branches,
    closedWeekdays,
    workingHours: input.workingHours.trim(),
    installments: buildInstallmentsText(input.installments ?? { tabby: false, tamara: false }),
    cancellationPolicy: input.cancellationPolicy.trim(),
    // receptionPhone is ops-only (never committed). The patient-facing number must be confirmed
    // separately and set by the developer before go-live.
    humanHandoffPhone: PLACEHOLDER_HANDOFF_PHONE,
    reassuranceText:
      "🔒 الأسعار والخدمات من قائمة العيادة المعتمدة فقط، ولا نطلب رقم الهوية أو أي بيانات طبية.",
    greetingMessage: buildOnboardedClinicGreeting(clinicName),
    quickPrompts: buildQuickPrompts(input.services),
  };
  const rawConfig = generalType
    ? buildGeneralBusinessConfig(generalType, input, { slug, name: clinicName, city, branches, closedWeekdays })
    : clinicConfig;
  if (generalType && [input.workingHours, input.cancellationPolicy].some((v) => v.trim() === UNCONFIRMED_FIELD)) {
    warnings.push("unconfirmed_fields: working hours or policy were not given in chat; confirm them with the owner");
  }
  warnings.push(
    `humanHandoffPhone_placeholder: set the ${text ? "business's PUBLIC customer-facing" : "clinic's PUBLIC patient-facing"} number in src/stores/${slug}/config.json before go-live`
  );
  if (catalog.length === 0) {
    warnings.push(`catalog_empty: fill src/stores/${slug}/catalog.json with the ${text ? "business's" : "clinic's"} approved services`);
  }

  const config = StoreConfigSchema.parse(rawConfig);
  const validatedCatalog = ClinicCatalogSchema.parse(catalog);

  return {
    slug,
    config,
    catalog: validatedCatalog,
    setupReminders: {
      receptionEmail: input.receptionEmail?.trim() ?? "",
      receptionPhone: input.receptionPhone?.trim() ?? "",
      whatsappMode: input.whatsappMode,
    },
    warnings,
  };
}

/** The downloadable `<slug>-intake.json` content (keeps PII out of the repo; share privately). */
export function buildIntakeFile(input: ClinicOnboardingSubmission, now: Date = new Date()) {
  return {
    kind: INTAKE_KIND,
    version: 1,
    generatedAt: formatRiyadhTimestamp(now),
    submission: input,
  };
}

const WHATSAPP_MODE_LABELS: Record<WhatsAppMode, string> = {
  new_sim: "شريحة جديدة مخصصة للمساعد",
  coexistence: "ربط رقم النشاط الحالي (Coexistence)",
};

export function businessTypeLabel(type: BusinessType | undefined): string {
  return type ? BUSINESS_TYPE_LABELS[type] : "غير محدد";
}

function formatServiceLine(s: ClinicOnboardingService): string {
  const price = s.priceType === "from" ? `يبدأ من ${s.price} ريال` : `${s.price} ريال`;
  const extras = [
    s.duration?.trim() ? `المدة: ${s.duration.trim()}` : "",
    s.offerNote?.trim() ? `عرض: ${s.offerNote.trim()}${s.offerEndsAt ? ` (حتى ${s.offerEndsAt})` : ""}` : "",
    s.branches && s.branches.length > 0 ? `الفروع: ${s.branches.join("، ")}` : "",
  ].filter(Boolean);
  return `• ${s.name.trim()} — ${price}${extras.length ? ` | ${extras.join(" | ")}` : ""}`;
}

function resolveSlug(input: ClinicOnboardingSubmission): string {
  return (input.slug?.trim() || suggestClinicSlug(input.clinicName ?? "", input.city ?? "")).toLowerCase();
}

/** Full Arabic summary (for WhatsApp / clipboard). */
export function buildOnboardingSummaryText(input: ClinicOnboardingSubmission): string {
  const closed = (input.closedWeekdays ?? []).map((d) => WEEKDAY_LABELS_AR[d]).filter(Boolean);
  const lines = [
    "📋 استمارة تفعيل نشاط جديد — رَدّك",
    "",
    `🏷️ نوع النشاط: ${businessTypeLabel(input.businessType)}`,
    `🏢 النشاط: ${input.clinicName}`,
    `🔗 المعرّف: ${resolveSlug(input)}`,
    `📍 المدينة: ${input.city}`,
    `📌 الفروع/مناطق التوصيل: ${effectiveBranches(input).join("، ")}`,
    `📧 إيميل الفريق: ${input.receptionEmail || "—"}`,
    `📞 جوال التواصل: ${input.receptionPhone || "—"}`,
    "",
    `🕘 أوقات العمل: ${input.workingHours}`,
    `📅 أيام الإجازة: ${closed.length ? closed.join("، ") : "لا يوجد"}`,
    `💳 التقسيط: ${buildInstallmentsText(
      input.installments ?? { tabby: false, tamara: false },
      input.businessType && input.businessType !== "clinic" ? "الفريق" : undefined
    )}`,
    `↩️ الإلغاء/التعديل: ${input.cancellationPolicy}`,
    `📱 ربط واتساب: ${WHATSAPP_MODE_LABELS[input.whatsappMode]}`,
    "",
    input.pricingMode === "whatsapp_attachment"
      ? "💰 الأسعار: سيتم إرسال قائمة الأسعار (PDF أو صور) عبر واتساب"
      : `💰 المنتجات/الخدمات والأسعار (${input.services.length}):`,
    ...input.services.map(formatServiceLine),
    "",
    "✅ اعتماد البيانات:",
    `• المعتمد: ${input.approverName}`,
    `• الصفة: ${input.approverRole}`,
    `• وقت الاعتماد: ${input.approvedAt}`,
    "• أقرّ بأن الأسعار والمنتجات والخدمات والسياسات المذكورة معتمدة من إدارة النشاط للرد بها عبر المساعد الذكي (رَدّك).",
  ];
  return lines.join("\n");
}

/**
 * WhatsApp summary with a URL-length guard: when the URL-encoded full text exceeds 6,000 chars,
 * returns a short summary asking the sender to attach `<slug>-intake.json`.
 */
export function buildOnboardingWhatsAppPayload(input: ClinicOnboardingSubmission): {
  text: string;
  truncated: boolean;
} {
  const fullText = buildOnboardingSummaryText(input);
  if (encodeURIComponent(fullText).length <= ONBOARD_WHATSAPP_URL_LIMIT) {
    return { text: fullText, truncated: false };
  }
  const slug = resolveSlug(input);
  const shortSummary = [
    "📋 استمارة تفعيل نشاط — رَدّك",
    `🏷️ ${businessTypeLabel(input.businessType)}`,
    `🏢 ${input.clinicName} — ${input.city}`,
    `💰 عدد المنتجات/الخدمات: ${input.services.length}${input.pricingMode === "whatsapp_attachment" ? " (القائمة ستُرسل كملف)" : ""}`,
    `✅ المعتمد: ${input.approverName} (${input.approverRole})`,
    `🕘 وقت الاعتماد: ${input.approvedAt}`,
    "",
    `📎 التفاصيل كاملة في الملف المرفق ${slug}-intake.json — فضلاً أرفقوا الملف الذي تم تحميله في هذه المحادثة.`,
  ].join("\n");
  return { text: shortSummary, truncated: true };
}

/** `https://wa.me/<number>?text=...` (or `https://wa.me/?text=...` when no number is configured). */
export function buildOnboardingWhatsAppUrl(text: string, phone?: string): string {
  const digits = (phone ?? "").replace(/\D/g, "");
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

/** Ready-to-paste prompt for a coding agent. */
export function formatOnboardingAgentPrompt(input: ClinicOnboardingSubmission): string {
  const slug = resolveSlug(input);
  const attachment = input.pricingMode === "whatsapp_attachment";
  const type = input.businessType;
  const kind = type && type !== "clinic" ? (type === "other" ? "business" : type) : "clinic";
  const audience = kind === "clinic" ? "patient" : "customer";
  const usesBookingSheet = kind === "clinic" || kind === "salon";
  return [
    `Onboard a new LIVE Raddak ${kind} tenant "${input.clinicName}" (slug: ${slug}, city: ${input.city}) in wa-sales-concierge.`,
    ...(kind === "clinic"
      ? []
      : [`Business type: ${businessTypeLabel(type)}. new-clinic generates the matching texts and tool; keep "businessType" in config.json.`]),
    "",
    `1. Save the intake file as ./${slug}-intake.json (do NOT commit it — it contains reception contact + approver PII).`,
    `2. Run: npm run new-clinic -- --from ./${slug}-intake.json`,
    attachment
      ? `3. The ${kind} sent its price list as PDF/images over WhatsApp. Extract every service into src/stores/${slug}/catalog.json using the existing ClinicCatalogSchema (code, name, category, price, priceType "fixed"|"from", inStock: true, description, optional duration, offerNote, offerEndsAt YYYY-MM-DD, branches). Use priceType "from" whenever the list says "يبدأ من"/"ابتداءً من". Never invent prices, offers or services.`
      : `3. Review src/stores/${slug}/catalog.json against the approved services below (priceType and offerEndsAt must be preserved).`,
    `4. Replace the placeholder humanHandoffPhone (${PLACEHOLDER_HANDOFF_PHONE}) with the ${kind}'s confirmed PUBLIC ${audience}-facing number.`,
    usesBookingSheet
      ? `5. Keep receptionEmail / receptionPhone OUT of git: put RECEPTION_EMAIL in the ${kind}'s Apps Script properties (scripts/google-sheet-booking-webhook.gs).`
      : `5. Keep receptionEmail / receptionPhone OUT of git. Orders and leads arrive on Telegram; set TELEGRAM_CHAT_ID_<SLUG> in Vercel to also alert the ${kind}'s own team chat.`,
    `6. Run npm test, npx tsc --noEmit and npm run build.`,
    "",
    `⚠️ IMPORTANT: any prices extracted from images/PDFs MUST be reviewed and approved by the ${kind} on /demo/${slug} before go-live. Do not route the WhatsApp number until the ${kind} confirms.`,
    "",
    "Approved intake summary:",
    buildOnboardingSummaryText(input),
  ].join("\n");
}

export const DEFAULT_RADDAK_META_ADMIN_EMAIL = "mohamedboody730@gmail.com";

export interface MetaActivationChecklist {
  mode: WhatsAppMode;
  modeBadge: string;
  title: string;
  subtitle: string;
  metaAdminEmail: string;
  steps: string[];
  billingNote: string;
  updatesNote: string;
}

/**
 * Tailored post-trial official WhatsApp activation checklist, Meta billing ownership
 * transparency, and managed price/offer updates note for Raddak clinic onboarding.
 */
export function getMetaActivationChecklist(
  mode: WhatsAppMode,
  metaAdminEmail?: string
): MetaActivationChecklist {
  const email = metaAdminEmail?.trim() || DEFAULT_RADDAK_META_ADMIN_EMAIL;
  const isCoexistence = mode === "coexistence";

  const steps = isCoexistence
    ? [
        "حافظة أعمال ميتا (Meta Business Portfolio) باسم النشاط وتحت ملكيته، مع إضافة بطاقة الدفع الخاصة بالنشاط داخل إعدادات فوترة ميتا.",
        "إبقاء رقم النشاط الرسمي مفعّلاً على تطبيق WhatsApp Business في الجوال الأساسي (مع فتح التطبيق مرة كل 13 يوماً على الأقل حسب سياسة ميتا).",
        `عند التفعيل الرسمي بعد اعتماد النسخة التجريبية: دعوة مهندس الربط في رَدّك كـ Admin في حافظة أعمال ميتا على الإيميل ${email} (أو إتمام الربط معاً في جلسة مشاركة شاشة لمدة 15 دقيقة حسب راحتكم).`,
      ]
    : [
        "شريحة جوال سعودية جديدة جاهزة لاستقبال كود التفعيل (SMS أو مكالمة)، غير مفعّلة على تطبيق واتساب في الجوال (أو حذف حسابها من التطبيق قبل الربط مباشرة).",
        "حافظة أعمال ميتا (Meta Business Portfolio) باسم النشاط وتحت ملكيته + إضافة بطاقة الدفع الخاصة بالنشاط في فوترة ميتا + شعار النشاط الرسمي (Logo) بدقة واضحة.",
        `عند التفعيل الرسمي بعد اعتماد النسخة التجريبية: دعوة مهندس الربط في رَدّك كـ Admin في حافظة أعمال ميتا على الإيميل ${email} (أو إتمام الربط معاً في جلسة مشاركة شاشة لمدة 15 دقيقة حسب راحتكم).`,
      ];

  return {
    mode,
    modeBadge: isCoexistence
      ? "ربط رقم النشاط الحالي (Coexistence)"
      : "شريحة جديدة مخصصة للمساعد",
    title: "خطوات ومتطلبات الربط الرسمي على واتساب (بعد اعتماد النسخة التجريبية)",
    subtitle:
      "لا يلزم تجهيز أيٍّ من هذه المتطلبات الآن للحصول على النسخة التجريبية المجانية — نحتاجها فقط عند التفعيل الرسمي بعد تجربتكم واعتمادكم.",
    metaAdminEmail: email,
    steps,
    billingNote:
      "شفافية فوترة ميتا: حساب ميتا وبطاقة الدفع يكونان باسم النشاط وتحت ملكيته الكاملة؛ أول 1,000 رد خدمة شهرياً (الردود على رسائل العملاء الواردة خلال نافذة 24 ساعة) مجاناً من ميتا، وما زاد عنها، وكذلك المحادثات أو الحملات التي يبدأها النشاط التجاري نفسه خارج نافذة الـ 24 ساعة، يُحتسب برسوم ميتا الرسمية مباشرة على حساب ميتا الخاص بالنشاط بدون أي عمولة من رَدّك.",
    updatesNote:
      "تحديث الأسعار والعروض لاحقاً: مجاني ومُدار بالكامل ضمن الاشتراك — في أي وقت ترسلون التعديل أو قائمة الأسعار المحدّثة عبر واتساب لفريق رَدّك ويُحدَّث خلال نفس يوم العمل، مع إيقاف تلقائي للعروض المؤقتة فور انتهاء تاريخها.",
  };
}
