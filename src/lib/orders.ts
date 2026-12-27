/**
 * Order capture (stores & restaurants) and lead capture (other businesses).
 *
 * Pure in-memory validation: no disk/DB writes and no logging of customer PII. Every customer-facing
 * summary is built here, never by the model, so prices, quantities and totals always come from the
 * approved catalog. An order is registered only after the customer saw that exact summary and agreed.
 */
import { generateBookingReference, validateSaudiMobile } from "./clinic";
import { ORDER_REGISTERED_PREFIX } from "./orderText";
import { expandTokenVariants, normalizeSearchText } from "./store";
import type { LoadedStore, OrderDetails, OrderLine, Product } from "./types";

/** Closing question of an order summary that is still waiting for the customer's approval. */
export const ORDER_CONFIRM_QUESTION = "نعتمد الطلب؟";
const ORDER_SUMMARY_TITLE = "*ملخص الطلب*";

const MAX_LINES = 20;
const MAX_QUANTITY = 99;
const AFFIRMATIVE =
  /(^|\s)(نعم|ايه|اي|ايوه|ايوا|اعتمد|اعتمدوا|اعتمده|معتمد|تمام|موافق|موافقه|اكد|اكيد|اوك|اوكي|اوكيه|صح|صحيح|ابشر|يلا|ok|okay|yes|confirm)(\s|$)/i;
const NEGATIVE = /(^|\s)(لا|مو|مب|غير|غيري|غيروا|بدل|عدل|عدلي|الغ|الغاء|كنسل|cancel|no|بس)(\s|$)/i;

/** Clear "yes" to a pending summary, with nothing in it that sounds like a change or refusal. */
export function isAffirmativeReply(text: string): boolean {
  if (/[?؟]/.test(text)) return false;
  if (/^\s*👍/u.test(text)) return true;
  const norm = normalizeSearchText(text);
  return norm.length <= 60 && AFFIRMATIVE.test(norm) && !NEGATIVE.test(norm);
}

const YES_FILLERS = new Set(
  "الطلب طلبي عليه كذا شكرا مشكور مشكورين يعطيك يعطيكم العافيه الله يعافيك تسلم تسلمين يا من فضلك خلاص".split(" ")
);

/** Approval and nothing else ("ايه", "تمام اعتمد الطلب"), so it cannot hide a change to the order. */
function isPlainApproval(text: string): boolean {
  if (!isAffirmativeReply(text)) return false;
  return normalizeSearchText(text.replace(/\p{Extended_Pictographic}|\p{Emoji_Modifier}|\uFE0F/gu, " "))
    .split(" ")
    .filter(Boolean)
    .every((word) => AFFIRMATIVE.test(word) || YES_FILLERS.has(word));
}

/** Free text from the model on one line; "not given" fillers count as empty. */
const text = (value: unknown, max = 200): string => {
  const clean = (typeof value === "string" ? value : typeof value === "number" ? String(value) : "")
    .replace(/[*\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
  return /^(غير محدد|لا يوجد|بدون ملاحظات)$/.test(clean) ? "" : clean;
};

type ItemMatch = { product: Product } | { options: string[] };

/** Every meaningful word must appear in the same item. Equally good matches are returned as options. */
function matchItem(store: LoadedStore, raw: string): ItemMatch {
  const query = normalizeSearchText(raw);
  const exact = store.catalog.find(
    (p) => normalizeSearchText(p.name) === query || p.code.toLowerCase() === raw.toLowerCase()
  );
  if (exact) return { product: exact };

  const tokens = query.split(" ").filter((t) => t.length >= 2);
  if (tokens.length === 0) return { options: [] };
  const matches = store.catalog.filter((p) => {
    const name = normalizeSearchText(p.name);
    return tokens.every((t) => expandTokenVariants(t).some((v) => name.includes(v)));
  });
  return matches.length === 1 ? { product: matches[0] } : { options: matches.slice(0, 5).map((p) => p.name) };
}

function lineText(line: OrderLine, currency: string): string {
  const options = [line.size ? `مقاس ${line.size}` : "", line.color, line.notes].filter(Boolean).join("، ");
  const price = `${line.priceFrom ? "يبدأ من " : ""}${line.lineTotal} ${currency}`;
  return `• ${line.name} × ${line.quantity}${options ? ` (${options})` : ""} — ${price}`;
}

function totalLine(order: OrderDetails): string {
  const from = order.items.some((l) => l.priceFrom) ? "يبدأ من " : "";
  return `• الإجمالي: *${from}${order.total} ${order.currency}* (بدون رسوم التوصيل إن وُجدت)`;
}

export function formatOrderLines(order: OrderDetails): string[] {
  return [
    ...order.items.map((l) => lineText(l, order.currency)),
    totalLine(order),
    `• الاسم: ${order.customerName}`,
    `• الجوال: ${order.phone}`,
    `• التوصيل: ${order.deliveryLocation}`,
    ...(order.notes ? [`• ملاحظات: ${order.notes}`] : []),
  ];
}

const pendingSummary = (order: OrderDetails): string =>
  [ORDER_SUMMARY_TITLE, ...formatOrderLines(order), "", ORDER_CONFIRM_QUESTION].join("\n");

/** Rebuilds the order from a pending summary. Null unless it renders back to exactly the same text. */
function orderFromSummary(store: LoadedStore, shown: string): OrderDetails | null {
  const lines = shown.trim().split("\n");
  const field = (label: string) => lines.find((l) => l.startsWith(`• ${label}: `))?.slice(label.length + 4) ?? "";
  const items: OrderLine[] = [];
  for (const line of lines) {
    const match = line.match(/^• (.+?) × (\d+)(?: \((.*)\))? — /);
    if (!match) continue;
    const product = store.catalog.find((p) => p.name === match[1]);
    if (!product?.inStock) return null;
    items.push(orderLine(product, Number(match[2]), { notes: match[3] }));
  }
  const notes = field("ملاحظات");
  const order: OrderDetails = {
    kind: "order",
    customerName: field("الاسم"),
    phone: field("الجوال"),
    deliveryLocation: field("التوصيل"),
    items,
    total: sumLines(items),
    currency: store.config.currency,
    ...(notes ? { notes } : {}),
  };
  return items.length > 0 && pendingSummary(order) === shown.trim() ? order : null;
}

function orderLine(
  product: Product,
  quantity: number,
  options: { size?: string; color?: string; notes?: string }
): OrderLine {
  return {
    code: product.code,
    name: product.name,
    quantity,
    unitPrice: product.price,
    lineTotal: Math.round(product.price * quantity * 100) / 100,
    ...(product.priceType === "from" ? { priceFrom: true } : {}),
    ...(options.size ? { size: options.size } : {}),
    ...(options.color ? { color: options.color } : {}),
    ...(options.notes ? { notes: options.notes } : {}),
  };
}

const sumLines = (items: OrderLine[]): number => Math.round(items.reduce((sum, l) => sum + l.lineTotal, 0) * 100) / 100;

function registerOrder(store: LoadedStore, order: OrderDetails): Record<string, unknown> {
  const referenceId = generateBookingReference();
  return {
    ok: true,
    status: "pending_team_confirmation",
    referenceId,
    order,
    customerReply: [
      `${ORDER_REGISTERED_PREFIX} يا ${order.customerName}`,
      `رقم الطلب: *${referenceId}*`,
      ...formatOrderLines(order),
      "",
      `فريق *${store.config.storeName}* بيتواصل معك لتأكيد الطلب والتوصيل 🌿`,
    ].join("\n"),
  };
}

export interface CaptureOrderContext {
  /** Previous assistant message: proves which summary the customer is answering. */
  lastAssistantText?: string;
  /** The customer's current message. */
  customerText?: string;
}

/**
 * Tool: `capture_order_request`. Returns `ok: true` once registered, `status: "needs_confirmation"` with
 * a summary to approve, or `ok: false` with the single thing to ask the customer about.
 */
export function captureOrderRequest(
  store: LoadedStore,
  args: Record<string, unknown>,
  context: CaptureOrderContext = {}
): Record<string, unknown> {
  // A plain "yes" registers the summary the customer saw, whatever wording the model passes this time.
  const shown = context.lastAssistantText ?? "";
  if (isPlainApproval(context.customerText ?? "")) {
    const approvedOrder = orderFromSummary(store, shown);
    if (approvedOrder) return registerOrder(store, approvedOrder);
  }

  const rawItems = (Array.isArray(args.items) ? args.items : []).filter(
    (i): i is Record<string, unknown> => Boolean(i && typeof i === "object" && text((i as { name?: unknown }).name))
  );
  const customerName = text(args.customerName, 80);
  const deliveryLocation = text(args.deliveryLocation);

  // Items first: no point collecting a phone number for something the business does not sell.
  if (rawItems.length > MAX_LINES) return { ok: false, error: "too_many_items", max: MAX_LINES };
  const items: OrderLine[] = [];
  for (const raw of rawItems) {
    const requested = text(raw.name);
    const match = matchItem(store, requested);
    if (!("product" in match)) {
      return match.options.length > 0
        ? { ok: false, error: "ambiguous_item", requested, options: match.options, hint: "اسأل العميل أي خيار يقصد." }
        : {
            ok: false,
            error: "item_not_in_catalog",
            requested,
            hint: "الصنف غير موجود في القائمة المعتمدة؛ وضّح ذلك واقترح بديلاً من search_products أو حوّل للفريق.",
          };
    }
    const { product } = match;
    if (!product.inStock) return { ok: false, error: "item_out_of_stock", item: product.name };

    const quantity = raw.quantity === undefined ? 1 : Number(raw.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
      return { ok: false, error: "invalid_quantity", item: product.name, max: MAX_QUANTITY };
    }
    let size = text(raw.size, 40);
    if (product.sizes && product.sizes.length > 0) {
      const known = product.sizes.find((s) => normalizeSearchText(s) === normalizeSearchText(size));
      if (!known) {
        return { ok: false, error: size ? "size_not_available" : "size_required", item: product.name, availableSizes: product.sizes };
      }
      size = known;
    }
    const color = text(raw.color, 40);
    const notes = text(raw.notes, 120);
    items.push(orderLine(product, quantity, { size, color, notes }));
  }

  const missing = [
    items.length === 0 ? "items" : "",
    customerName ? "" : "customerName",
    text(args.phone) ? "" : "phone",
    deliveryLocation ? "" : "deliveryLocation",
  ].filter(Boolean);
  if (missing.length > 0) {
    return { ok: false, error: "missing_fields", missing, hint: `اسأل الآن عن ${missing[0]} فقط بسؤال واحد قصير.` };
  }

  const phone = validateSaudiMobile(text(args.phone, 40));
  if (!phone.ok) {
    return { ok: false, error: "invalid_saudi_phone", hint: "اطلب رقم جوال سعودي صحيح بصيغة 05XXXXXXXX أو +9665XXXXXXXX." };
  }

  const notes = text(args.notes);
  const order: OrderDetails = {
    kind: "order",
    customerName,
    phone: phone.normalized,
    deliveryLocation,
    items,
    total: sumLines(items),
    currency: store.config.currency,
    ...(notes ? { notes } : {}),
  };

  // Otherwise the approval only counts for exactly the summary the customer saw; any difference shows a new summary.
  if (shown.startsWith(ORDER_REGISTERED_PREFIX) && formatOrderLines(order).every((l) => shown.includes(l))) {
    return { ok: false, error: "already_registered", hint: "الطلب مسجّل من قبل؛ لا تسجله مرة ثانية." };
  }
  const approved = pendingSummary(order);
  if (shown.trim() !== approved || !isAffirmativeReply(context.customerText ?? "")) {
    return {
      ok: false,
      status: "needs_confirmation",
      customerReply: approved,
    };
  }

  return registerOrder(store, order);
}

/** Tool: `capture_customer_lead` for businesses that sell neither items nor bookable appointments. */
export function captureCustomerLead(store: LoadedStore, args: Record<string, unknown>): Record<string, unknown> {
  const customerName = text(args.customerName, 80);
  const request = text(args.request, 300);
  const deliveryLocation = text(args.location);
  const missing = [request ? "" : "request", customerName ? "" : "customerName", text(args.phone) ? "" : "phone"].filter(Boolean);
  if (missing.length > 0) {
    return { ok: false, error: "missing_fields", missing, hint: `اسأل الآن عن ${missing[0]} فقط بسؤال واحد قصير.` };
  }
  const phone = validateSaudiMobile(text(args.phone, 40));
  if (!phone.ok) {
    return { ok: false, error: "invalid_saudi_phone", hint: "اطلب رقم جوال سعودي صحيح بصيغة 05XXXXXXXX أو +9665XXXXXXXX." };
  }
  const referenceId = generateBookingReference();
  const order: OrderDetails = {
    kind: "lead",
    customerName,
    phone: phone.normalized,
    deliveryLocation,
    items: [],
    total: 0,
    currency: store.config.currency,
    notes: request,
  };
  return {
    ok: true,
    status: "pending_team_confirmation",
    referenceId,
    order,
    customerReply: [
      `${ORDER_REGISTERED_PREFIX} يا ${customerName}`,
      `رقم الطلب: *${referenceId}*`,
      `• المطلوب: ${request}`,
      `• الجوال: ${phone.normalized}`,
      ...(deliveryLocation ? [`• الموقع: ${deliveryLocation}`] : []),
      "",
      `فريق *${store.config.storeName}* بيتواصل معك قريب 🌿`,
    ].join("\n"),
  };
}
