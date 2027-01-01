import fs from "node:fs";
import path from "node:path";
import {
  type BusinessType,
  CatalogSchema,
  ClinicCatalogSchema,
  type EscalateToHumanArgs,
  type GetProductByCodeArgs,
  type GetStorePolicyArgs,
  type ListFullCatalogArgs,
  type LoadedStore,
  type Product,
  type SearchProductsArgs,
  type StoreConfig,
  StoreConfigSchema,
} from "./types";

const STORES_DIR = path.join(process.cwd(), "src", "stores");
const storeCache = new Map<string, LoadedStore>();

export class StoreNotFoundError extends Error {
  constructor(slug: string) {
    super(`Store "${slug}" was not found under src/stores/${slug}/`);
    this.name = "StoreNotFoundError";
  }
}

function validateSlugFormat(slug: string): string {
  const clean = slug.trim();
  if (!/^[a-z0-9-]+$/i.test(clean)) {
    throw new StoreNotFoundError(slug);
  }
  return clean;
}

/**
 * Lists all valid store slugs available under `src/stores/`.
 */
export function listStoreSlugs(): string[] {
  if (!fs.existsSync(STORES_DIR)) return [];
  return fs
    .readdirSync(STORES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^[a-z0-9-]+$/i.test(entry.name))
    .filter((entry) => {
      const dir = path.join(STORES_DIR, entry.name);
      return (
        fs.existsSync(path.join(dir, "config.json")) &&
        fs.existsSync(path.join(dir, "catalog.json"))
      );
    })
    .map((entry) => entry.name);
}

export class SecretInStoreConfigError extends Error {
  constructor(slug: string, keys: string[]) {
    super(
      `src/stores/${slug}/config.json must not contain secrets (${keys.join(", ")}). ` +
        "Move access tokens / app secrets to environment variables (WA_TOKEN_<SLUG>, WA_APP_SECRET_<SLUG>)."
    );
    this.name = "SecretInStoreConfigError";
  }
}

const FORBIDDEN_CONFIG_KEYS = new Set(["accesstoken", "appsecret", "webhooksecret"]);
const SECRET_LIKE_KEY = /(secret|token|apikey|api_key|password)$/i;

/**
 * Rejects secret material accidentally committed to a tenant `config.json` (checked recursively).
 * Secrets must live exclusively in environment variables.
 */
export function assertNoSecretsInConfig(rawConfig: unknown, slug = "unknown"): void {
  const offending: string[] = [];
  const walk = (value: unknown, pathPrefix: string) => {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      const keyPath = pathPrefix ? `${pathPrefix}.${key}` : key;
      if (FORBIDDEN_CONFIG_KEYS.has(key.toLowerCase()) || SECRET_LIKE_KEY.test(key)) {
        offending.push(keyPath);
      }
      walk(child, keyPath);
    }
  };
  walk(rawConfig, "");
  if (offending.length > 0) {
    throw new SecretInStoreConfigError(slug, offending);
  }
}

/**
 * Loads and strictly validates `config.json` and `catalog.json` for a store slug.
 */
export function loadStore(slug: string, options?: { bypassCache?: boolean }): LoadedStore {
  const cleanSlug = validateSlugFormat(slug);
  if (!options?.bypassCache && storeCache.has(cleanSlug)) {
    return storeCache.get(cleanSlug)!;
  }

  const storeDir = path.join(STORES_DIR, cleanSlug);
  const configPath = path.join(storeDir, "config.json");
  const catalogPath = path.join(storeDir, "catalog.json");

  if (!fs.existsSync(configPath) || !fs.existsSync(catalogPath)) {
    throw new StoreNotFoundError(cleanSlug);
  }

  const rawConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
  const rawCatalog = JSON.parse(fs.readFileSync(catalogPath, "utf-8"));

  assertNoSecretsInConfig(rawConfig, cleanSlug);
  const config = StoreConfigSchema.parse(rawConfig);
  // Clinics may ship an empty catalog ([]) right after scaffolding; e-commerce stays strict.
  const catalog: Product[] = isClinicStore(config) || config.businessType
    ? ClinicCatalogSchema.parse(rawCatalog)
    : CatalogSchema.parse(rawCatalog);

  const loaded: LoadedStore = { config, catalog };
  storeCache.set(cleanSlug, loaded);
  return loaded;
}

/** Returns true when the tenant runs the clinic vertical. Omitted vertical => e-commerce. */
export function isClinicStore(config: Pick<StoreConfig, "vertical">): boolean {
  return config.vertical === "clinic";
}

/** Business type for tenants with their own wording. Null for clinics and every pre-existing tenant. */
export function getGeneralBusinessType(
  config: Pick<StoreConfig, "businessType">
): Exclude<BusinessType, "clinic"> | null {
  return config.businessType && config.businessType !== "clinic" ? config.businessType : null;
}

/** Stores and restaurants that opted into order capture. */
export function isOrderStore(config: Pick<StoreConfig, "businessType">): boolean {
  return config.businessType === "store" || config.businessType === "restaurant";
}

/** True until the developer sets the tenant's real public number. Never show it to customers. */
export function isPlaceholderPhone(phone: string): boolean {
  return phone.replace(/\D/g, "") === "966500000000";
}

/** Today's calendar date in Asia/Riyadh as `YYYY-MM-DD`. */
export function getRiyadhIsoDate(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** True when the offer's last valid day (`offerEndsAt`, Asia/Riyadh) is before today. */
export function isOfferExpired(product: Pick<Product, "offerEndsAt">, now: Date = new Date()): boolean {
  if (!product.offerEndsAt) return false;
  return getRiyadhIsoDate(now) > product.offerEndsAt;
}

/**
 * Prepares a clinic service for the model: expired offers are stripped in code (the model never
 * sees them) and `priceType` is made explicit with a ready-to-use Arabic price label.
 */
export function presentClinicService(
  product: Product,
  currency: string,
  now: Date = new Date()
): Record<string, unknown> {
  const { offerNote, offerEndsAt, ...rest } = product;
  const priceType = product.priceType ?? "fixed";
  const out: Record<string, unknown> = {
    ...rest,
    priceType,
    priceLabel: priceType === "from" ? `يبدأ من ${product.price} ${currency}` : `${product.price} ${currency}`,
  };
  if (offerNote && !isOfferExpired(product, now)) {
    out.offerNote = offerNote;
    if (offerEndsAt) out.offerEndsAt = offerEndsAt;
  }
  return out;
}

/** Raddak's own demo pages. Client previews under /demo/<slug> stay out of search engines. */
export function isPublicDemoSlug(slug: string): boolean {
  return slug === "raddak-sales" || slug.startsWith("demo-");
}

/** Demo tenants never persist or log booking PII. */
export function isDemoStore(config: Pick<StoreConfig, "isDemo" | "slug">): boolean {
  return config.isDemo === true || config.slug.toLowerCase().startsWith("demo-");
}

/**
 * Normalizes Arabic & English text for resilient search across singular/plural & spelling variants.
 */
export function normalizeSearchText(input: string): string {
  return input
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "") // strip tashkeel & tatweel
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/[()[\]{}،؛؟,.;:!?'"«»\-_/\\]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Expands common Saudi e-commerce Arabic/English synonyms (jewelry, abayas, jalabiyas, fashion,
 * furniture & home decor) so singular/plural queries match seamlessly.
 */
const SYNONYM_GROUPS: string[][] = [
  ["خاتم", "خواتم", "دبله", "دبل", "محبس", "ring", "rings"],
  ["سوار", "اسواره", "اساور", "انسيال", "غويشه", "بناجر", "bracelet", "bracelets"],
  ["عقد", "عقود", "سلسال", "سلاسل", "سبحه", "قلاده", "تعليقه", "تشوكر", "necklace", "necklaces"],
  ["حلق", "حلقان", "اقراط", "قرط", "تركيه", "earring", "earrings"],
  ["طقم", "اطقم", "شبكه", "set", "sets"],
  ["عبايه", "عبايات", "عبايا", "عباءه", "عباءات", "abaya", "abayas"],
  ["جلابيه", "جلابيات", "مخور", "مخاوير", "jalabiya", "jalabiyas"],
  ["شتويه", "شتوي", "شتاء", "شتويات"],
  ["طرحه", "طرح", "شيله", "شيلات", "خمار", "خمارات", "veil", "scarf"],
  ["نقاب", "نقابات", "niqab"],
  ["فستان", "فساتين", "dress", "dresses"],
  ["21k", "21", "عيار 21"],
  ["18k", "18", "عيار 18"],
  ["24k", "24", "عيار 24"],
  // Clinic services (beauty, dermatology & dental)
  ["ليزر", "الليزر", "laser"],
  ["فيلر", "فلر", "filler"],
  ["بوتوكس", "botox"],
  ["هيدرافيشل", "هايدرافيشل", "هيدرا", "hydrafacial"],
  ["اسنان", "الاسنان", "dental", "teeth"],
  ["تبييض", "whitening"],
  ["تقشير", "peel", "peeling"],
  ["نضاره", "skin booster", "سكين بوستر"],
  ["كشف", "استشاره", "consultation"],
  // Furniture & home decor
  ["طاوله", "طاولات", "طاولتين", "table", "tables"],
  ["مدخل", "مداخل", "كونسول", "console"],
  ["مرايا", "مرايات", "مرايه", "مراه", "مريا", "mirror", "mirrors"],
  ["كرسي", "كراسي", "مقعد", "مقاعد", "chair", "chairs"],
  ["لوحه", "لوحات", "جداريه", "حائط", "art", "frame"],
  ["عربيه", "عربيات", "ترولي", "عربه", "تقديم", "trolley", "cart"],
  ["كوفي", "قهوه", "coffee"],
  ["دولاب", "دواليب", "خزانه", "بوفيه", "cabinet"],
  // Bukhari & Uzbek restaurant dishes
  ["ششبرك", "شيشبرك", "شيش برك", "shishbarak", "shoshbarak"],
  ["شوربه", "شربه", "مرق", "soup"],
  ["صمصو", "سامسو", "سيمسو", "سمسو", "samso"],
  ["منتو", "مانتو", "مينتو", "manto", "mento"],
  ["قوشنان", "كوشنان", "غوشنان", "koshnan", "goshnan"],
  ["لغمن", "لاغمان", "لقمن", "نودلز", "laghman", "noodles"],
  ["يطازه", "يطازا", "يوطازا", "yotaza"],
  ["جواوا", "جيواوا", "jiwawa"],
  ["مفرزن", "مفرزنات", "مجمد", "frozen"],
];

export function expandTokenVariants(token: string): string[] {
  const norm = normalizeSearchText(token);
  if (!norm) return [];
  const variants = new Set<string>([norm]);
  // Strip Arabic definite article "ال"
  if (norm.startsWith("ال") && norm.length > 3) {
    variants.add(norm.slice(2));
  }
  for (const group of SYNONYM_GROUPS) {
    const normalizedGroup = group.map(normalizeSearchText);
    const hasMatch = [...variants].some((v) => normalizedGroup.includes(v));
    if (hasMatch) {
      for (const item of normalizedGroup) {
        variants.add(item);
      }
    }
  }
  return [...variants];
}

const STOP_WORDS = new Set(
  [
    "في",
    "من",
    "على",
    "الي",
    "عن",
    "مع",
    "او",
    "هل",
    "عندكم",
    "عندي",
    "ابغي",
    "ابي",
    "اريد",
    "بكم",
    "كم",
    "سعر",
    "تحت",
    "فوق",
    "اقل",
    "ريال",
    "سعودي",
    "متوفر",
    "متوفره",
    "موجود",
    "قطعه",
    "ذهب",
    "عيار",
    "sar",
    "in",
    "under",
    "for",
    "the",
    "and",
  ].map(normalizeSearchText)
);

const BROWSE_CATALOG_WORDS = new Set(
  [
    "منيو",
    "المنيو",
    "قائمه",
    "القائمه",
    "طعام",
    "الطعام",
    "اكل",
    "الاكل",
    "اصناف",
    "الاصناف",
    "منتجات",
    "المنتجات",
    "قطع",
    "القطع",
    "كتالوج",
    "الكتالوج",
    "خدمات",
    "الخدمات",
    "عروض",
    "العروض",
    "كامل",
    "كامله",
    "كل",
    "الكل",
    "جميع",
    "باقي",
    "بقيه",
    "اعرض",
    "اعرضلي",
    "وريني",
    "عطني",
    "ارسلي",
    "شوف",
    "ايش",
    "وش",
    "اي",
    "ايه",
    "اى",
    "هو",
    "هي",
    "ياريت",
    "ياليت",
    "لو",
    "سمحت",
    "menu",
    "catalog",
    "full",
    "all",
    "list",
    "items",
    "products",
    "everything",
  ].map(normalizeSearchText)
);

export const MAX_FULL_CATALOG_ITEMS = 80;

/**
 * Orders signature/main categories ahead of starters, frozen items, sides/salads, and drinks/add-ons
 * so broad browsing NEVER puts 3-SAR water or sauces above main dishes. Non-restaurant categories
 * get rank 25 and preserve their curated first-seen order in catalog.json.
 */
export function getCategoryPriorityRank(rawCategory: string): number {
  const norm = normalizeSearchText(rawCategory);
  if (/رييسي|رئيسي|وجبات|صواني|بوكس|مشويات|شوايه/.test(norm)) return 10;
  if (/مقبلات|معجنات|فطاير|سمبوس|شورب/.test(norm)) return 20;
  if (/مفرزن/.test(norm)) return 30;
  if (/سلط|جانبي|اضاف|صوص/.test(norm)) return 40;
  if (/مشروب|عصير|عصاير|مياه|حلي|حلويات/.test(norm)) return 50;
  return 25;
}

export function sortCatalogForBrowsing(items: Product[]): Product[] {
  const categoryFirstSeen = new Map<string, number>();
  const itemOriginalIndex = new Map<Product, number>();
  items.forEach((item, idx) => {
    if (!categoryFirstSeen.has(item.category)) {
      categoryFirstSeen.set(item.category, idx);
    }
    itemOriginalIndex.set(item, idx);
  });

  return [...items].sort((a, b) => {
    const rankDiff = getCategoryPriorityRank(a.category) - getCategoryPriorityRank(b.category);
    if (rankDiff !== 0) return rankDiff;
    const catOrderDiff =
      (categoryFirstSeen.get(a.category) ?? 0) - (categoryFirstSeen.get(b.category) ?? 0);
    if (catOrderDiff !== 0) return catOrderDiff;
    if (a.inStock !== b.inStock) return a.inStock ? -1 : 1;
    return (itemOriginalIndex.get(a) ?? 0) - (itemOriginalIndex.get(b) ?? 0);
  });
}

function formatCurrencyLabel(currency: string): string {
  return currency.trim().toUpperCase() === "SAR" ? "ريال" : currency.trim();
}

function buildGroupedCatalogView(
  store: LoadedStore,
  sortedItems: Product[],
  now: Date = new Date()
): {
  capped: Product[];
  categories: Array<{ category: string; count: number; items: Array<Record<string, unknown>> }>;
  formattedCatalog: string;
} {
  const clinicOrGeneral =
    isClinicStore(store.config) || getGeneralBusinessType(store.config) !== null;
  const currencyLabel = formatCurrencyLabel(store.config.currency);
  const capped = sortedItems.slice(0, MAX_FULL_CATALOG_ITEMS);

  const grouped = new Map<string, Product[]>();
  for (const item of capped) {
    const existing = grouped.get(item.category);
    if (existing) existing.push(item);
    else grouped.set(item.category, [item]);
  }

  const categories: Array<{
    category: string;
    count: number;
    items: Array<Record<string, unknown>>;
  }> = [];
  const formattedSections: string[] = [];

  for (const [catName, items] of grouped.entries()) {
    const presentedItems: Array<Record<string, unknown>> = items.map((p) => {
      if (clinicOrGeneral) {
        return presentClinicService(p, currencyLabel, now);
      }
      return {
        code: p.code,
        name: p.name,
        category: p.category,
        price: p.price,
        priceLabel: `${p.price} ${currencyLabel}`,
        inStock: p.inStock,
        ...(p.karat ? { karat: p.karat } : {}),
        ...(p.sizes ? { sizes: p.sizes } : {}),
        ...(p.url ? { url: p.url } : {}),
        description: p.description,
      };
    });

    categories.push({
      category: catName,
      count: items.length,
      items: presentedItems,
    });

    const lines = items.map((p) => {
      const priceLabel =
        p.priceType === "from" ? `يبدأ من ${p.price} ${currencyLabel}` : `${p.price} ${currencyLabel}`;
      const activeOffer = p.offerNote && !isOfferExpired(p, now) ? p.offerNote : undefined;
      return `• ${p.name} — *${priceLabel}*${activeOffer ? ` (${activeOffer})` : ""}${!p.inStock ? " (نفدت الكمية حالياً)" : ""}`;
    });
    formattedSections.push(`*${catName}*\n${lines.join("\n")}`);
  }

  return {
    capped,
    categories,
    formattedCatalog: formattedSections.join("\n\n"),
  };
}

/**
 * Tool: `list_full_catalog`
 * Returns the complete approved menu / product catalog grouped by category (main/signature
 * categories first) with exact prices and zero cheapest-first distortion.
 */
export function listFullCatalog(
  store: LoadedStore,
  args: ListFullCatalogArgs = {},
  now: Date = new Date()
): Record<string, unknown> {
  const { category, inStockOnly = false } = args;

  const filtered = store.catalog.filter((product) => {
    if (inStockOnly && !product.inStock) {
      return false;
    }
    if (category && category.trim()) {
      const catVariants = expandTokenVariants(category);
      const productCatNorm = normalizeSearchText(`${product.category} ${product.name}`);
      if (!catVariants.some((variant) => productCatNorm.includes(variant))) {
        return false;
      }
    }
    return true;
  });

  const sorted = sortCatalogForBrowsing(filtered);
  const { capped, categories, formattedCatalog } = buildGroupedCatalogView(store, sorted, now);

  return {
    storeName: store.config.storeName,
    currency: store.config.currency,
    totalCatalogItems: store.catalog.length,
    returnedItemsCount: capped.length,
    inStockCount: capped.filter((p) => p.inStock).length,
    isCompleteCatalog: capped.length === filtered.length && !(category && category.trim()),
    categories,
    formattedCatalog,
    strictInstruction:
      "التزم حرفياً بهذه القائمة المعتمدة فقط. يُمنع منعاً باتاً اختلاق أو إضافة أو تخمين أي صنف أو منتج أو سعر غير موجود في categories أعلاه.",
  };
}

/**
 * Tool 1: `get_product_by_code`
 * Case-insensitive exact or partial lookup by product code (e.g., `B039` or `b039`).
 */
export function getProductByCode(
  store: LoadedStore,
  args: GetProductByCodeArgs,
  now: Date = new Date()
): Record<string, unknown> {
  // Onboarded tenants use offers / "from" prices whatever their business type is.
  const clinic = isClinicStore(store.config) || getGeneralBusinessType(store.config) !== null;
  const present = (p: Product): unknown =>
    clinic ? presentClinicService(p, store.config.currency, now) : p;
  const rawCode = (args.code ?? "").trim();
  if (!rawCode) {
    return {
      found: false,
      error: "يرجى تزويد كود القطعة للبحث عنها.",
    };
  }

  const target = rawCode.toLowerCase();
  const exact = store.catalog.find((p) => p.code.toLowerCase() === target);

  if (exact) {
    return {
      found: true,
      matchType: "exact",
      currency: store.config.currency,
      product: present(exact),
      stockNote: exact.inStock
        ? "متوفرة حالياً وجاهزة للشحن الفوري"
        : "غير متوفرة حالياً (نفدت الكمية) — استخدم أداة search_products لاقتراح بديل متوفر من نفس الفئة",
    };
  }

  const partialMatches = store.catalog.filter(
    (p) =>
      p.code.toLowerCase().includes(target) || target.includes(p.code.toLowerCase())
  );

  if (partialMatches.length > 0) {
    return {
      found: true,
      matchType: "partial",
      currency: store.config.currency,
      product: present(partialMatches[0]),
      matches: partialMatches.map(present),
    };
  }

  return {
    found: false,
    requestedCode: rawCode,
    message: `لا توجد قطعة مسجلة بالكود "${rawCode}" في كتالوج المتجر.`,
  };
}

/**
 * Tool 2: `search_products`
 * Searches Arabic/English product names, categories, karat, and descriptions with strict price/stock filters.
 */
export function searchProducts(
  store: LoadedStore,
  args: SearchProductsArgs,
  now: Date = new Date()
): Record<string, unknown> {
  // Onboarded tenants use offers / "from" prices whatever their business type is.
  const clinic = isClinicStore(store.config) || getGeneralBusinessType(store.config) !== null;
  const { query = "", maxPrice, category, inStockOnly = false } = args;

  let candidates = store.catalog.filter((product) => {
    if (inStockOnly && !product.inStock) {
      return false;
    }
    if (typeof maxPrice === "number" && !Number.isNaN(maxPrice) && product.price > maxPrice) {
      return false;
    }
    if (category && category.trim()) {
      const catVariants = expandTokenVariants(category);
      const productCatNorm = normalizeSearchText(
        `${product.category} ${product.name}`
      );
      const matchesCat = catVariants.some((variant) => productCatNorm.includes(variant));
      if (!matchesCat) {
        return false;
      }
    }
    return true;
  });

  const normalizedQuery = normalizeSearchText(query);
  const rawTokens = normalizedQuery
    .split(" ")
    .filter((tok) => tok.length > 0 && !STOP_WORDS.has(tok));
  const isRaddakSales = store.config.slug === "raddak-sales";
  const effectiveTokens = isRaddakSales
    ? rawTokens
    : rawTokens.filter((tok) => !BROWSE_CATALOG_WORDS.has(tok));

  if (effectiveTokens.length > 0) {
    const scored = candidates
      .map((product) => {
        const searchableBlob = normalizeSearchText(
          [
            product.code,
            product.name,
            product.category,
            product.karat ?? "",
            (product.sizes ?? []).join(" "),
            product.description,
            // Expired offers are not searchable (and never reach the model).
            clinic && isOfferExpired(product, now) ? "" : product.offerNote ?? "",
          ].join(" ")
        );

        let score = 0;
        let matchedTokens = 0;

        for (const token of effectiveTokens) {
          // Exact karat check so "21" doesn't accidentally match "18" and vice-versa
          if (token === "18" || token === "21" || token === "22" || token === "24") {
            const productKaratNorm = normalizeSearchText(product.karat ?? "");
            if (
              productKaratNorm.includes(token) ||
              searchableBlob.includes(`عيار ${token}`) ||
              searchableBlob.includes(`${token}k`)
            ) {
              score += 5;
              matchedTokens += 1;
            }
            continue;
          }

          const variants = expandTokenVariants(token);
          const hit = variants.some((v) => searchableBlob.includes(v));
          if (hit) {
            const normName = normalizeSearchText(product.name);
            score += variants.some((v) => normName.includes(v)) ? 4 : 2;
            matchedTokens += 1;
          }
        }

        // Boost in-stock items slightly when sorting
        if (product.inStock && matchedTokens > 0) {
          score += 0.5;
        }

        return { product, score, matchedTokens };
      })
      .filter((entry) => entry.matchedTokens > 0);

    // Require all specified karat constraints if present in tokens
    const karatTokens = effectiveTokens.filter((t) => ["18", "21", "22", "24"].includes(t));
    const filteredScored =
      karatTokens.length > 0
        ? scored.filter(({ product }) => {
            const kNorm = normalizeSearchText(`${product.karat ?? ""} ${product.name}`);
            return karatTokens.every(
              (kt) => kNorm.includes(`${kt}k`) || kNorm.includes(`عيار ${kt}`) || kNorm === kt
            );
          })
        : scored;

    // Prefer items matching the most tokens
    filteredScored.sort((a, b) => {
      if (b.matchedTokens !== a.matchedTokens) return b.matchedTokens - a.matchedTokens;
      if (b.score !== a.score) return b.score - a.score;
      return a.product.price - b.product.price;
    });

    candidates = filteredScored.map((entry) => entry.product);
  } else if (isRaddakSales) {
    // Keep existing raddak-sales behavior untouched
    candidates.sort((a, b) => {
      if (a.inStock !== b.inStock) return a.inStock ? -1 : 1;
      return a.price - b.price;
    });
  } else {
    // Broad catalog/menu or category browse: keep signature/main categories first
    candidates = sortCatalogForBrowsing(candidates);

    if (typeof maxPrice !== "number") {
      const { capped, categories, formattedCatalog } = buildGroupedCatalogView(
        store,
        candidates,
        now
      );
      return {
        currency: store.config.currency,
        totalMatches: candidates.length,
        totalCatalogItems: store.catalog.length,
        filtersApplied: {
          query: query || null,
          maxPrice: null,
          category: category || null,
          inStockOnly,
        },
        products: clinic
          ? capped.map((p) => presentClinicService(p, store.config.currency, now))
          : capped,
        categories,
        formattedCatalog,
        strictInstruction:
          "التزم حرفياً بهذه القائمة المعتمدة فقط. يُمنع منعاً باتاً اختلاق أو إضافة أو تخمين أي صنف أو منتج أو سعر غير موجود في categories أعلاه.",
      };
    }

    return {
      currency: store.config.currency,
      totalMatches: candidates.length,
      filtersApplied: {
        query: query || null,
        maxPrice,
        category: category || null,
        inStockOnly,
      },
      products: clinic
        ? candidates.slice(0, 12).map((p) => presentClinicService(p, store.config.currency, now))
        : candidates.slice(0, 12),
    };
  }

  return {
    currency: store.config.currency,
    totalMatches: candidates.length,
    filtersApplied: {
      query: query || null,
      maxPrice: maxPrice ?? null,
      category: category || null,
      inStockOnly,
    },
    products: clinic
      ? candidates.slice(0, 6).map((p) => presentClinicService(p, store.config.currency, now))
      : candidates.slice(0, 6),
  };
}

function formatInstallments(config: StoreConfig): unknown {
  return config.installments;
}

/**
 * Tool 3: `get_store_policy`
 * Returns exact shipping, installments (Tabby/Tamara), returns, or working hours from `config.json`.
 */
export function getStorePolicy(
  store: LoadedStore,
  args: GetStorePolicyArgs
): Record<string, unknown> {
  const rawTopic = (args.topic ?? "all").toLowerCase().trim();
  const { config } = store;

  if (isClinicStore(config)) {
    return getClinicPolicy(store, rawTopic);
  }

  if (
    rawTopic === "shipping" ||
    rawTopic.includes("شحن") ||
    rawTopic.includes("توصيل") ||
    rawTopic.includes("delivery")
  ) {
    return {
      topic: "shipping",
      storeName: config.storeName,
      shippingPolicy: config.shippingPolicy,
    };
  }

  if (
    rawTopic === "installments" ||
    rawTopic.includes("تقسيط") ||
    rawTopic.includes("تابي") ||
    rawTopic.includes("تمارا") ||
    rawTopic.includes("tabby") ||
    rawTopic.includes("tamara")
  ) {
    return {
      topic: "installments",
      storeName: config.storeName,
      currency: config.currency,
      installments: formatInstallments(config),
    };
  }

  if (
    rawTopic === "returns" ||
    rawTopic.includes("استرجاع") ||
    rawTopic.includes("استبدال") ||
    rawTopic.includes("return") ||
    rawTopic.includes("exchange")
  ) {
    return {
      topic: "returns",
      storeName: config.storeName,
      returnPolicy:
        config.returnPolicy ??
        "يرجى التواصل مع خدمة العملاء لمعرفة تفاصيل الاستبدال والاسترجاع حسب نوع القطعة.",
    };
  }

  if (
    rawTopic === "working_hours" ||
    rawTopic.includes("دوام") ||
    rawTopic.includes("ساعات") ||
    rawTopic.includes("hours")
  ) {
    return {
      topic: "working_hours",
      storeName: config.storeName,
      workingHours: config.workingHours,
    };
  }

  return {
    topic: "all",
    ...(getGeneralBusinessType(config) ? { branches: config.branches ?? [] } : {}),
    storeName: config.storeName,
    currency: config.currency,
    shippingPolicy: config.shippingPolicy,
    installments: formatInstallments(config),
    returnPolicy:
      config.returnPolicy ??
      "يرجى التواصل مع خدمة العملاء لمعرفة تفاصيل الاستبدال والاسترجاع حسب نوع القطعة.",
    workingHours: config.workingHours,
    ...(getGeneralBusinessType(config) && isPlaceholderPhone(config.humanHandoffPhone)
      ? {}
      : { humanHandoffPhone: config.humanHandoffPhone }),
  };
}

const CLINIC_CANCELLATION_FALLBACK =
  "لإلغاء الموعد أو تعديله يرجى التواصل مع الاستقبال قبل الموعد بوقت كافٍ.";

/**
 * Clinic variant of `get_store_policy`: branches, working hours, Tabby/Tamara, cancellation/reschedule.
 */
function getClinicPolicy(store: LoadedStore, rawTopic: string): Record<string, unknown> {
  const { config } = store;
  const base = { topic: rawTopic, clinicName: config.storeName };

  if (rawTopic === "branches" || rawTopic.includes("فرع") || rawTopic.includes("فروع") || rawTopic.includes("موقع")) {
    return { ...base, topic: "branches", branches: config.branches ?? [] };
  }
  if (
    rawTopic === "installments" ||
    rawTopic.includes("تقسيط") ||
    rawTopic.includes("تابي") ||
    rawTopic.includes("تمارا") ||
    rawTopic.includes("tabby") ||
    rawTopic.includes("tamara")
  ) {
    return { ...base, topic: "installments", currency: config.currency, installments: config.installments };
  }
  if (
    rawTopic === "cancellation" ||
    rawTopic === "returns" ||
    rawTopic.includes("الغاء") ||
    rawTopic.includes("إلغاء") ||
    rawTopic.includes("تأجيل") ||
    rawTopic.includes("تعديل")
  ) {
    return {
      ...base,
      topic: "cancellation",
      cancellationPolicy: config.cancellationPolicy ?? CLINIC_CANCELLATION_FALLBACK,
    };
  }
  if (rawTopic === "working_hours" || rawTopic.includes("دوام") || rawTopic.includes("ساعات") || rawTopic.includes("hours")) {
    return { ...base, topic: "working_hours", workingHours: config.workingHours };
  }
  return {
    ...base,
    topic: "all",
    currency: config.currency,
    branches: config.branches ?? [],
    workingHours: config.workingHours,
    installments: config.installments,
    cancellationPolicy: config.cancellationPolicy ?? CLINIC_CANCELLATION_FALLBACK,
    ...(isDemoStore(config) ? {} : { receptionPhone: config.humanHandoffPhone }),
  };
}

/**
 * Tool 4: `escalate_to_human`
 * Flags the conversation for a human sales rep.
 */
export function escalateToHuman(
  store: LoadedStore,
  args: EscalateToHumanArgs
): Record<string, unknown> {
  return {
    escalated: true,
    storeName: store.config.storeName,
    // Demo clinics use a placeholder number that must never be surfaced to patients.
    ...(isClinicStore(store.config) && isDemoStore(store.config)
      ? { demoNote: "نسخة تجريبية: لا تذكر أي رقم هاتف للاستقبال." }
      : getGeneralBusinessType(store.config) && isPlaceholderPhone(store.config.humanHandoffPhone)
        ? {}
        : { humanHandoffPhone: store.config.humanHandoffPhone }),
    workingHours: store.config.workingHours,
    reason: args.reason,
    customerSummary: args.customerSummary,
    note: isClinicStore(store.config)
      ? "تم تحويل الطلب لموظفة الاستقبال وستتواصل مع العميل مباشرة."
      : "تم تسجيل طلب التحويل لمستشار المبيعات المختص وسيتواصل مع العميل مباشرة.",
  };
}
