/**
 * Zero-token guard in front of the model: random social-link forwards and a soft daily cap per number.
 * Counters live 24h in Redis (memory fallback). Nothing here calls the model or logs customer text.
 */
import { incrementInboxCounter, resetInboxCounter, type InboxStoreOptions } from "./inbox-store";
import { normalizeSearchText } from "./store";

export const GUARD_TTL_SECONDS = 86_400;
export const DEFAULT_MAX_AI_REPLIES_PER_DAY = 20;
export const DEFAULT_MAX_AI_REPLIES_RADDAK_SALES_PER_DAY = 10;

export const SPAM_FIRST_REPLY =
  "حياك الله 🌿 هذا الرقم مخصص لأصحاب الأنشطة التجارية في السعودية الراغبين في تفعيل مساعد رَدّك للواتساب. إذا عندك نشاط تجاري اكتب لنا نوع نشاطك وسنخدمك فوراً.";
export const SPAM_PAUSED_NOTE = "🛑 تم إيقاف الرد الذكي تلقائياً بسبب رسائل غير متعلقة / روابط عشوائية";
export const DAILY_CAP_NOTE = "🛑 تم إيقاف الرد الذكي تلقائياً بعد تجاوز الحد اليومي للردود على هذا الرقم";

/** Inbox system note recorded when `close_off_topic_conversation` auto-pauses a thread. */
export function buildOffTopicPausedNote(reason?: string): string {
  const clean = (reason ?? "").trim() || "دردشة عشوائية غير متعلقة بالخدمة";
  return `🚫 خارج السياق — تم إيقاف الرد الذكي تلقائياً (${clean})`;
}

/** Handoff text at the daily cap. Customers of client tenants are not business owners. */
export function buildDailyCapReply(isRaddakSales: boolean): string {
  return `يسعدنا نكمل معك مباشرة مع فريقنا — اترك تفاصيل ${isRaddakSales ? "نشاطك" : "طلبك"} وسيتواصل معك أحد المختصين قريباً.`;
}

const SOCIAL_SHARE_LINK =
  /(?:^|[^a-z0-9.-])(?:[a-z0-9-]+\.)*(?:facebook\.com\/(?:share|reel)|fb\.watch|tiktok\.com|instagram\.com\/(?:share\/)?reels?|youtu\.be|youtube\.com\/shorts)(?![a-z0-9-])/i;
const ANY_LINK = /https?:\/\/\S+|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/\S*)?/gi;

/** Matched after normalizeSearchText (no tashkeel, ة→ه, أ→ا) and only outside links. */
const BUSINESS_INTENT_AR =
  /سعر|اسعار|بكم|تكلف|اشتراك|اشترك|متجر|متاجر|محل|عياد|مطعم|مطاعم|كافيه|كوفي|مقهي|صالون|مشغل|حجز|موعد|طلب|تجرب|ردك|نشاط|شركه|مشروع|خدمه|خدمات|منتج|باقه|باقات|حسابنا|صفحتنا|مساعد|(?:^| )كم(?: |$)/;
const BUSINESS_INTENT_EN =
  /\b(?:price|pricing|cost|how much|demo|trial|store|shop|restaurant|cafe|salon|clinic|business|company|subscri\w*|book(?:ing)?|order|service|raddak)/i;

export function hasBusinessIntent(text: string): boolean {
  const words = text.replace(ANY_LINK, " ");
  return BUSINESS_INTENT_AR.test(normalizeSearchText(words)) || BUSINESS_INTENT_EN.test(words);
}

/** A forwarded social clip with no sign of business interest in the message. */
export function isSocialLinkSpam(text: string): boolean {
  return SOCIAL_SHARE_LINK.test(text) && !hasBusinessIntent(text);
}

export function getMaxAiRepliesPerDay(storeSlug?: string): number {
  const isRaddakSales = storeSlug?.trim().toLowerCase() === "raddak-sales";
  if (isRaddakSales) {
    const rawSales = process.env.MAX_AI_REPLIES_RADDAK_SALES_PER_DAY?.trim() ?? "";
    return /^[1-9]\d{0,5}$/.test(rawSales)
      ? Number(rawSales)
      : DEFAULT_MAX_AI_REPLIES_RADDAK_SALES_PER_DAY;
  }
  const raw = process.env.MAX_AI_REPLIES_PER_NUMBER_PER_DAY?.trim() ?? "";
  return /^[1-9]\d{0,5}$/.test(raw) ? Number(raw) : DEFAULT_MAX_AI_REPLIES_PER_DAY;
}

/** Spam strikes for this number in the last 24h, including this one. */
export function addSpamStrike(phone: string, options?: InboxStoreOptions): Promise<number> {
  return incrementInboxCounter("spam", phone, GUARD_TTL_SECONDS, options);
}

/** Counts one AI reply. False once the number is past its daily allowance. */
export async function takeDailyAiReply(phone: string, options?: InboxStoreOptions): Promise<boolean> {
  return (
    (await incrementInboxCounter("ai-replies", phone, GUARD_TTL_SECONDS, options)) <=
    getMaxAiRepliesPerDay(options?.storeSlug)
  );
}

/** After a registered order / booking / onboarding request, or an automatic pause: start a fresh allowance. */
export function resetDailyAiReplies(phone: string, options?: InboxStoreOptions): Promise<void> {
  return resetInboxCounter("ai-replies", phone, options);
}
