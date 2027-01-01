import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import WhatsAppSimulator from "@/components/WhatsAppSimulator";
import { SITE_NAME } from "@/components/landing/seo";
import { isGeminiConfigured } from "@/lib/agent";
import { scheduleBackgroundTask } from "@/lib/backgroundTasks";
import { notifyDemoVisitTelegramAlert } from "@/lib/demo-alerts";
import { getGeneralBusinessType, isClinicStore, isPlaceholderPhone, isPublicDemoSlug, loadStore, StoreNotFoundError } from "@/lib/store";
import type { LoadedStore } from "@/lib/types";

export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  interactiveWidget: "resizes-content",
};

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;

  try {
    const store = loadStore(slug);
    const storeName = store.config.storeName;
    const clinic = isClinicStore(store.config);
    const isRaddakSales = slug === "raddak-sales";
    const general = getGeneralBusinessType(store.config) !== null;
    const isPublicDemo = isPublicDemoSlug(slug);
    const title = isRaddakSales
      ? "جرّب مساعد واتساب الذكي لنشاطك التجاري | رَدّك"
      : isPublicDemo
        ? clinic
          ? "تجربة حجز مواعيد العيادات عبر واتساب | رَدّك"
          : "تجربة الرد التلقائي للمتاجر على واتساب | رَدّك"
      : general
        ? `تجربة المساعد الذكي — ${storeName} | رَدّك`
      : clinic
        ? `تجربة موظف الحجوزات الذكي — ${storeName} | رَدّك`
        : `تجربة المساعد الذكي — ${storeName}`;
    const description = isRaddakSales
      ? "جرّب الرد التلقائي على واتساب بالذكاء الاصطناعي: تحدّث مع مساعد رَدّك باللهجة السعودية، واعرف سعر الاشتراك والتجربة المجانية لنشاطك التجاري في السعودية."
      : isPublicDemo
        ? clinic
          ? "تجربة حية ببيانات افتراضية: اسأل عن الأسعار والفروع واطلب موعداً، وشاهد كيف يستقبل مساعد رَدّك حجوزات العيادات في السعودية على واتساب على مدار الساعة."
          : "تجربة حية ببيانات افتراضية: اسأل عن الأسعار وتوفر المنتجات، وشاهد كيف يرد مساعد رَدّك الذكي على عملاء المتاجر في السعودية عبر واتساب على مدار الساعة."
      : general
        ? `جرّبوا المساعد الذكي لـ ${storeName} على واتساب: رد فوري باللهجة السعودية من القائمة المعتمدة واستقبال طلبات العملاء 24 ساعة.`
      : clinic
        ? "موظفة حجوزات ذكية على واتساب 24 ساعة باللهجة السعودية — ردود فورية من أسعار العيادة المعتمدة وحجز جاهز للاستقبال."
        : `جرّب مستشار المبيعات الذكي المخصص لمتجر ${storeName}: رد فوري على الأسعار وتوفر القطع وتابي وتمارا وروابط الشراء المباشرة.`;

    const canonicalPath = `/demo/${encodeURIComponent(slug)}`;

    return {
      title,
      description,
      alternates: { canonical: canonicalPath },
      robots: isPublicDemo ? { index: true, follow: true } : { index: false, follow: false },
      openGraph: {
        title,
        description,
        url: canonicalPath,
        siteName: SITE_NAME,
        locale: "ar_SA",
        type: "website",
        images: [{ url: "/opengraph-image", width: 1200, height: 630, alt: title }],
      },
      twitter: {
        card: "summary_large_image",
        title,
        description,
        images: ["/opengraph-image"],
      },
    };
  } catch (error) {
    if (error instanceof StoreNotFoundError) {
      return {
        title: "تجربة المساعد الذكي على واتساب | رَدّك",
        description:
          "مساعد واتساب ذكي للأنشطة التجارية في السعودية: رد فوري واستقبال الطلبات والحجوزات.",
        robots: { index: false, follow: false },
      };
    }
    throw error;
  }
}

function cleanCategoryLabel(rawCategory: string): string {
  const stripped = rawCategory.replace(/\s*\([^)]*\)\s*/g, "").trim();
  return stripped || "قطع مميزة";
}

function isShortReadableCode(code: string): boolean {
  const trimmed = code.trim();
  if (!trimmed || trimmed.length > 10) return false;
  // Reject 9+ digit numeric IDs (with or without a leading 'P')
  if (/^[Pp]?\d{8,}$/.test(trimmed)) return false;
  return true;
}

function buildDynamicQuickPrompts(store: LoadedStore): string[] {
  const { catalog, config } = store;
  const inStockItems = catalog.filter((p) => p.inStock);
  const pool = inStockItems.length > 0 ? inStockItems : catalog;

  // 1. Prefer first in-stock product with a short readable alphanumeric code (not a 9+ digit numeric ID)
  const firstProduct =
    pool.find((p) => /^[A-Za-z]{1,4}-?\d{2,5}$/.test(p.code.trim())) ??
    pool.find((p) => isShortReadableCode(p.code)) ??
    pool[0];
  const chip1 = firstProduct
    ? `بكم قطعة ${firstProduct.code} وهل متوفرة؟`
    : "ما هي أبرز القطع المتوفرة حالياً؟";

  // 2. Category + budget derived from actual store catalog prices
  const distinctCategories = Array.from(
    new Set(pool.map((p) => cleanCategoryLabel(p.category)).filter(Boolean))
  );
  // Prefer a second category if available so Chip 1 and Chip 2 showcase variety
  const sampleCategory =
    distinctCategories.find(
      (cat) => firstProduct && cat !== cleanCategoryLabel(firstProduct.category)
    ) ??
    distinctCategories[0] ??
    "منتجات";

  const categoryItems = pool.filter(
    (p) => cleanCategoryLabel(p.category) === sampleCategory && p.price > 0
  );
  const pricedPool = (categoryItems.length > 0 ? categoryItems : pool)
    .map((p) => p.price)
    .filter((price) => price > 0)
    .sort((a, b) => a - b);

  let suggestedBudget = 1500;
  if (pricedPool.length > 0) {
    const midUpperIndex = Math.min(
      pricedPool.length - 1,
      Math.floor(pricedPool.length * 0.65)
    );
    const referencePrice = pricedPool[midUpperIndex];
    const step = referencePrice >= 500 ? 100 : 50;
    suggestedBudget = Math.max(step, Math.ceil((referencePrice * 1.05) / step) * step);
  }

  const currencyLabel =
    config.currency.trim().toUpperCase() === "SAR" ? "ريال" : config.currency.trim();
  const chip2 = `عندكم ${sampleCategory} تحت ${suggestedBudget} ${currencyLabel}؟`;

  // 3. Installments & shipping policy
  const chip3 = "هل متوفر تقسيط تابي وتمارا وكم مدة الشحن؟";

  // 4. Special gift packaging / human handoff trigger
  const chip4 = "أبغى أطلب هدية بتغليف خاص";

  return [chip1, chip2, chip3, chip4];
}

interface DemoStorePageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ debug?: string; inspector?: string }>;
}

export default async function DemoStorePage({
  params,
  searchParams,
}: DemoStorePageProps) {
  const { slug } = await params;
  const resolvedSearch = await searchParams;

  let store;
  try {
    store = loadStore(slug);
  } catch (error) {
    if (error instanceof StoreNotFoundError) {
      notFound();
    }
    throw error;
  }

  if (!isPublicDemoSlug(store.config.slug)) {
    try {
      const reqHeaders = await headers();
      scheduleBackgroundTask(
        () => notifyDemoVisitTelegramAlert({ store, headers: reqHeaders }),
        "demo_visit_alert"
      );
    } catch {
      // Outside request context — ignore safely.
    }
  }

  const showInspector =
    resolvedSearch.debug === "1" ||
    resolvedSearch.debug === "true" ||
    resolvedSearch.inspector === "1";
  const apiKeyConfigured = isGeminiConfigured();
  const { config } = store;
  const clinic = isClinicStore(config);
  const businessType = getGeneralBusinessType(config);
  const quickPrompts =
    config.quickPrompts && config.quickPrompts.length > 0
      ? config.quickPrompts
      : config.quickPromptOverrides && config.quickPromptOverrides.length > 0
        ? config.quickPromptOverrides
        : clinic
          ? [
              "وش الخدمات والعروض المتوفرة؟",
              "وين فروعكم ومتى الدوام؟",
              "أبغى أحجز موعد",
            ]
          : buildDynamicQuickPrompts(store);
  const demoBadge =
    config.demoBadge ?? (clinic && config.isDemo ? "عيادة تجريبية — الأسعار توضيحية" : undefined);

  return (
    <WhatsAppSimulator
      vertical={clinic ? "clinic" : "ecommerce"}
      businessType={businessType ?? undefined}
      isDemo={config.isDemo === true || (businessType !== null && isPlaceholderPhone(config.humanHandoffPhone))}
      demoBadge={demoBadge}
      brandFooter={config.brandFooter}
      storeSlug={store.config.slug}
      storeName={store.config.storeName}
      greetingMessage={store.config.greetingMessage}
      humanHandoffPhone={store.config.humanHandoffPhone}
      reassuranceText={store.config.reassuranceText}
      catalogCount={store.catalog.length}
      quickPrompts={quickPrompts}
      showInspector={showInspector}
      initialApiKeyMissing={!apiKeyConfigured}
    />
  );
}
