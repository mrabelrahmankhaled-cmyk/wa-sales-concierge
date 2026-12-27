import { randomInt } from "node:crypto";
import { expandTokenVariants, isDemoStore, normalizeSearchText } from "./store";
import type { CaptureBookingRequestArgs, LoadedStore, Product } from "./types";

export const CLINIC_TIMEZONE = "Asia/Riyadh";
export const SAUDI_MOBILE_REGEX = /^(?:05\d{8}|\+9665\d{8})$/;

const AR_WEEKDAYS = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
const AR_MONTHS = [
  "يناير",
  "فبراير",
  "مارس",
  "أبريل",
  "مايو",
  "يونيو",
  "يوليو",
  "أغسطس",
  "سبتمبر",
  "أكتوبر",
  "نوفمبر",
  "ديسمبر",
];

/** Converts Arabic-Indic / Persian digits to ASCII digits. */
function toAsciiDigits(input: string): string {
  return input
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

// ---------------------------------------------------------------------------
// Saudi mobile validation
// ---------------------------------------------------------------------------

export type PhoneValidation =
  | { ok: true; normalized: string }
  | { ok: false; error: "invalid_saudi_phone" };

/**
 * Normalizes spaces / dashes / dots / parentheses (and Arabic digits, 00966 prefix, bare 9665XXXXXXXX)
 * then validates strictly against `05XXXXXXXX` or `+9665XXXXXXXX`.
 */
export function validateSaudiMobile(raw: string): PhoneValidation {
  let cleaned = toAsciiDigits(String(raw ?? "")).replace(/[\s\-.()‎‏]/g, "");
  if (cleaned.startsWith("00966")) cleaned = `+966${cleaned.slice(5)}`;
  else if (/^9665\d{8}$/.test(cleaned)) cleaned = `+${cleaned}`;
  return SAUDI_MOBILE_REGEX.test(cleaned)
    ? { ok: true, normalized: cleaned }
    : { ok: false, error: "invalid_saudi_phone" };
}

// ---------------------------------------------------------------------------
// Asia/Riyadh calendar helpers
// ---------------------------------------------------------------------------

interface CalendarDate {
  year: number;
  month: number; // 1-12
  day: number;
}

/** Today's calendar date in Asia/Riyadh. */
export function getRiyadhCalendarDate(now: Date = new Date()): CalendarDate {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: CLINIC_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day") };
}

function addDays(date: CalendarDate, days: number): CalendarDate {
  const d = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function weekdayOf(date: CalendarDate): number {
  return new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
}

function toIso(date: CalendarDate): string {
  return `${date.year}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(2, "0")}`;
}

function compareDates(a: CalendarDate, b: CalendarDate): number {
  return toIso(a).localeCompare(toIso(b));
}

/** Arabic label such as "الاثنين 7 ديسمبر 2026" (Gregorian, Latin digits). */
export function formatArabicDateLabel(date: CalendarDate): string {
  return `${AR_WEEKDAYS[weekdayOf(date)]} ${date.day} ${AR_MONTHS[date.month - 1]} ${date.year}`;
}

/** Context line injected into the clinic system prompt. */
export function describeRiyadhToday(now: Date = new Date()): { isoDate: string; label: string } {
  const today = getRiyadhCalendarDate(now);
  return { isoDate: toIso(today), label: formatArabicDateLabel(today) };
}

// ---------------------------------------------------------------------------
// Relative Arabic day resolution
// ---------------------------------------------------------------------------

export type DayResolution =
  | {
      ok: true;
      original: string;
      isoDate: string;
      weekday: string;
      label: string;
      weekdayIndex: number;
    }
  | { ok: false; original: string; error: "unresolved_preferred_day" | "date_in_past" };

/** Normalized weekday stems (after `normalizeSearchText`, ال stripped). */
const WEEKDAY_STEMS: Array<{ index: number; stems: string[] }> = [
  { index: 0, stems: ["احد"] },
  { index: 1, stems: ["اثنين", "اثنان", "اتنين"] },
  { index: 2, stems: ["ثلاثاء", "ثلاثا", "ثلوث"] },
  { index: 3, stems: ["اربعاء", "اربعا", "اربع"] },
  { index: 4, stems: ["خميس"] },
  { index: 5, stems: ["جمعه"] },
  { index: 6, stems: ["سبت"] },
];

const NEXT_MARKERS = ["الجاي", "الجايه", "الجاييه", "القادم", "القادمه", "الياي", "الي بعده", "اللي بعده"];
const TOMORROW_WORDS = ["بكره", "بكرا", "بكرة", "غدا", "غد", "الغد", "باكر", "باچر", "بكير"];

/**
 * Resolves relative Arabic day expressions ("اليوم", "بكرة", "بعد بكرة", "الأحد الجاي", "الخميس",
 * "2026-12-10", "10/12") to a concrete Asia/Riyadh calendar date.
 */
export function resolveArabicRelativeDay(phrase: string, now: Date = new Date()): DayResolution {
  const original = String(phrase ?? "").trim();
  const today = getRiyadhCalendarDate(now);
  const ascii = toAsciiDigits(original);
  const norm = normalizeSearchText(ascii);
  const tokens = norm.split(" ").filter(Boolean);

  const ok = (date: CalendarDate): DayResolution => {
    if (compareDates(date, today) < 0) return { ok: false, original, error: "date_in_past" };
    const weekdayIndex = weekdayOf(date);
    return {
      ok: true,
      original,
      isoDate: toIso(date),
      weekday: AR_WEEKDAYS[weekdayIndex],
      label: formatArabicDateLabel(date),
      weekdayIndex,
    };
  };

  if (!norm) return { ok: false, original, error: "unresolved_preferred_day" };

  // Explicit ISO date: 2026-12-10
  const iso = ascii.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    const date = { year: +iso[1], month: +iso[2], day: +iso[3] };
    return isValidCalendarDate(date) ? ok(date) : { ok: false, original, error: "unresolved_preferred_day" };
  }

  // Day/month(/year): 10/12 or 10/12/2026
  const dm = ascii.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/);
  if (dm) {
    let date: CalendarDate = { year: dm[3] ? +dm[3] : today.year, month: +dm[2], day: +dm[1] };
    if (!isValidCalendarDate(date)) return { ok: false, original, error: "unresolved_preferred_day" };
    if (!dm[3] && compareDates(date, today) < 0) date = { ...date, year: date.year + 1 };
    return ok(date);
  }

  // "بعد بكرة" / "بعد غد" — must be checked before "بكرة"
  const hasBaad = tokens.includes("بعد");
  const hasTomorrow = tokens.some((t) => TOMORROW_WORDS.map(normalizeSearchText).includes(t));
  if (hasBaad && hasTomorrow) return ok(addDays(today, 2));
  if (hasTomorrow) return ok(addDays(today, 1));

  if (tokens.includes("اليوم") || tokens.includes("الليله")) {
    return ok(today);
  }

  // Weekday names, optionally followed by "الجاي/القادم"
  for (const { index, stems } of WEEKDAY_STEMS) {
    const matches = tokens.some((tok) => {
      const bare = tok.startsWith("ال") ? tok.slice(2) : tok;
      return stems.includes(bare) || stems.includes(tok);
    });
    if (!matches) continue;

    const explicitNext = NEXT_MARKERS.some((m) => norm.includes(normalizeSearchText(m)));
    const diff = (index - weekdayOf(today) + 7) % 7;
    // "الأحد الجاي" => the coming Sunday strictly after today; bare "الأحد" => soonest (today counts).
    const offset = diff === 0 && explicitNext ? 7 : diff;
    return ok(addDays(today, offset));
  }

  return { ok: false, original, error: "unresolved_preferred_day" };
}

function isValidCalendarDate(date: CalendarDate): boolean {
  if (date.month < 1 || date.month > 12 || date.day < 1 || date.day > 31) return false;
  const d = new Date(Date.UTC(date.year, date.month - 1, date.day));
  return d.getUTCMonth() === date.month - 1 && d.getUTCDate() === date.day;
}

// ---------------------------------------------------------------------------
// Time slot & branch normalization
// ---------------------------------------------------------------------------

export function normalizeTimeSlot(raw: string): "صباحاً" | "مساءً" | null {
  const norm = normalizeSearchText(String(raw ?? ""));
  if (!norm) return null;
  if (/صباح|صبح|ضحي|morning|\bam\b/.test(norm)) return "صباحاً";
  if (/مساء|مسا|العصر|عصر|المغرب|مغرب|الليل|ليل|العشاء|evening|night|afternoon|\bpm\b/.test(norm)) {
    return "مساءً";
  }
  return null;
}

function matchBranch(store: LoadedStore, raw: string): string | null {
  const branches = store.config.branches ?? [];
  const norm = normalizeSearchText(String(raw ?? ""));
  if (!norm) return null;
  if (branches.length === 0) return String(raw).trim();
  const stripHay = (s: string) =>
    normalizeSearchText(s)
      .split(" ")
      .filter((t) => t && t !== "حي" && t !== "فرع")
      .join(" ");
  const target = stripHay(raw);
  for (const branch of branches) {
    const b = stripHay(branch);
    if (b === target || b.includes(target) || target.includes(b)) return branch;
    // Match on the distinctive district word (e.g. "العليا" / "الياسمين")
    const districtTokens = b.split(" ").filter((t) => t.length > 2 && t !== "الرياض");
    if (districtTokens.some((t) => target.includes(t) || target.includes(t.replace(/^ال/, "")))) {
      return branch;
    }
  }
  return null;
}

const SERVICE_FILLER_WORDS = new Set(
  [
    "جلسه", "جلسات", "موعد", "حجز", "احجز", "خدمه", "عرض", "عروض", "باقه", "سعر",
    "ابغي", "ابي", "في", "من", "مع", "او", "على", "عند", "عندكم",
  ].map(normalizeSearchText)
);

/**
 * Strict service matcher: every meaningful word must appear in the SAME catalog service
 * (name/category/description/offer), so absent services (e.g. "زراعة شعر") are never silently
 * mapped to a loosely related one (e.g. hair mesotherapy).
 */
function matchService(store: LoadedStore, raw: string): Product | null {
  const query = String(raw ?? "").trim();
  if (!query) return null;
  const normQuery = normalizeSearchText(query);
  const exact = store.catalog.find(
    (p) => normalizeSearchText(p.name) === normQuery || p.code.toLowerCase() === query.toLowerCase()
  );
  if (exact) return exact;

  const tokens = normQuery.split(" ").filter((t) => t.length >= 2 && !SERVICE_FILLER_WORDS.has(t));
  if (tokens.length === 0) return null;

  let best: { product: Product; nameHits: number } | null = null;
  for (const product of store.catalog) {
    const nameNorm = normalizeSearchText(product.name);
    const blob = normalizeSearchText(
      [product.name, product.category, product.description, product.offerNote ?? ""].join(" ")
    );
    let nameHits = 0;
    const allMatched = tokens.every((tok) => {
      const variants = expandTokenVariants(tok);
      if (variants.some((v) => nameNorm.includes(v))) nameHits += 1;
      return variants.some((v) => blob.includes(v));
    });
    if (allMatched && (!best || nameHits > best.nameHits)) best = { product, nameHits };
  }
  return best?.product ?? null;
}

// ---------------------------------------------------------------------------
// capture_booking_request
// ---------------------------------------------------------------------------

const REQUIRED_FIELDS: Array<keyof CaptureBookingRequestArgs> = [
  "patientName",
  "phone",
  "serviceName",
  "branch",
  "preferredDay",
  "preferredTimeSlot",
];

const REF_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function generateBookingReference(): string {
  let id = "";
  for (let i = 0; i < 4; i++) id += REF_ALPHABET[randomInt(REF_ALPHABET.length)];
  return `RDK-${id}`;
}

/**
 * Tool: `capture_booking_request`
 *
 * Validates the 6 PDPL-minimal booking fields and returns a confirmation payload for the chat UI.
 * It NEVER writes to disk/DB and NEVER logs PII. For demo tenants this is guaranteed by contract
 * (`persisted: false`); live tenants receive the same payload until a reception integration is wired.
 */
export function captureBookingRequest(
  store: LoadedStore,
  args: Partial<CaptureBookingRequestArgs>,
  now: Date = new Date()
): Record<string, unknown> {
  const values = Object.fromEntries(
    REQUIRED_FIELDS.map((f) => [f, typeof args[f] === "string" ? String(args[f]).trim() : ""])
  ) as Record<keyof CaptureBookingRequestArgs, string>;

  const missing = REQUIRED_FIELDS.filter((f) => !values[f]);
  if (missing.length > 0) {
    return {
      ok: false,
      error: "missing_fields",
      missing,
      hint: "اسأل المراجع بلطف عن البيانات الناقصة فقط (دون طلب رقم الهوية أو أي بيانات طبية).",
    };
  }

  const phone = validateSaudiMobile(values.phone);
  if (!phone.ok) {
    return {
      ok: false,
      error: "invalid_saudi_phone",
      hint: "اطلب بلطف رقم جوال سعودي صحيح بصيغة 05XXXXXXXX أو +9665XXXXXXXX.",
    };
  }

  const service = matchService(store, values.serviceName);
  if (!service) {
    return {
      ok: false,
      error: "service_not_in_catalog",
      hint: `الخدمة غير موجودة في ${store.config.businessType === "salon" ? "قائمة الخدمات المعتمدة" : "قائمة خدمات العيادة المعتمدة"}؛ وضّح ذلك واعرض التحويل للاستقبال.`,
    };
  }

  const branch = matchBranch(store, values.branch);
  if (!branch) {
    return {
      ok: false,
      error: "invalid_branch",
      availableBranches: store.config.branches ?? [],
    };
  }
  if (service.branches && service.branches.length > 0 && !service.branches.includes(branch)) {
    return {
      ok: false,
      error: "service_not_available_at_branch",
      service: service.name,
      availableBranches: service.branches,
    };
  }

  const day = resolveArabicRelativeDay(values.preferredDay, now);
  if (!day.ok) {
    return {
      ok: false,
      error: day.error,
      hint: "اطلب يوماً واضحاً مثل: بكرة، بعد بكرة، الأحد الجاي، أو تاريخ محدد.",
    };
  }
  if ((store.config.closedWeekdays ?? []).includes(day.weekdayIndex)) {
    return {
      ok: false,
      error: "clinic_closed_on_day",
      resolvedDate: day.isoDate,
      resolvedDateLabel: day.label,
      workingHours: store.config.workingHours,
    };
  }

  const slot = normalizeTimeSlot(values.preferredTimeSlot);
  if (!slot) {
    return {
      ok: false,
      error: "invalid_time_slot",
      hint: "اسأل المراجع: تفضّل الفترة الصباحية أو المسائية؟",
    };
  }

  const referenceId = generateBookingReference();
  const dayPhrase =
    normalizeSearchText(day.original) === normalizeSearchText(day.weekday)
      ? day.label
      : `${day.original} — ${day.label}`;
  const summary = [
    `*ملخص طلب الحجز* (${referenceId})`,
    `• الاسم: ${values.patientName}`,
    `• الجوال: ${phone.normalized}`,
    `• الخدمة: ${service.name}`,
    `• الفرع: ${branch}`,
    `• اليوم: ${dayPhrase} (${day.isoDate})`,
    `• الفترة: ${slot}`,
    `• الحالة: بانتظار تأكيد الاستقبال للموعد النهائي`,
  ].join("\n");

  return {
    ok: true,
    status: "pending_reception_confirmation",
    referenceId,
    resolvedDate: day.isoDate,
    resolvedDateLabel: day.label,
    originalDayPhrase: day.original,
    timeSlot: slot,
    service: {
      code: service.code,
      name: service.name,
      price: service.price,
      priceType: service.priceType ?? "fixed",
      currency: store.config.currency,
    },
    branch,
    // Validated fields kept structured for reception delivery (bookingNotifier). Never logged.
    patientName: values.patientName,
    phone: phone.normalized,
    summary,
    persisted: false,
    isDemo: isDemoStore(store.config),
  };
}
