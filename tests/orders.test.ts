/**
 * Business-type aware tenants: generated files, order / lead capture, team notification, media replies.
 * Tenants are generated into a temp folder (this file runs in its own process), never into src/stores.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { GenAIClientLike } from "../src/lib/agent";
import type { ClinicOnboardingSubmission } from "../src/lib/clinicOnboarding";
import type { BusinessType } from "../src/lib/types";

const repoRoot = process.cwd();
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "raddak-orders-"));
for (const slug of ["raddak-sales", "demo-clinic", "demo-jewelry"]) {
  fs.cpSync(path.join(repoRoot, "src/stores", slug), path.join(tmpRoot, "src/stores", slug), { recursive: true });
}
process.chdir(tmpRoot);
for (const key of Object.keys(process.env)) {
  if (/^(WA_|WHATSAPP_|TELEGRAM_|UPSTASH_|KV_|BOOKING_|RESEND_|ALLOW_WEB_|GEMINI_)/.test(key)) delete process.env[key];
}

const load = async () => ({
  ...(await import("../src/lib/clinicOnboarding")),
  ...(await import("../src/lib/agent")),
  ...(await import("../src/lib/store")),
  ...(await import("../src/lib/orders")),
  ...(await import("../src/lib/orderText")),
  ...(await import("../src/lib/inbox-store")),
  ...(await import("../src/lib/whatsapp-webhook")),
  ...(await import("../src/lib/bookingNotifier")),
});
const libPromise = load();

const CLINIC_WORDS = /عياد|عيادة|طبي|مريض|مراجع|الاستقبال|حجز|حجوزات|موعد/;

function intake(businessType: BusinessType | undefined, over: Partial<ClinicOnboardingSubmission> = {}) {
  return {
    ...(businessType ? { businessType } : {}),
    clinicName: "لمسة",
    slug: `t-${businessType ?? "legacy"}`,
    city: "جدة",
    branches: ["جدة — حي الروضة", "جدة — حي السلامة"],
    workingHours: "يومياً 10 ص - 12 م",
    closedWeekdays: [],
    installments: { tabby: false, tamara: false },
    cancellationPolicy: "الاستبدال خلال 7 أيام.",
    receptionEmail: "team@example.com",
    receptionPhone: "0500000001",
    whatsappMode: "coexistence",
    pricingMode: "manual",
    services: [{ name: "الصنف الأول", price: 100, priceType: "fixed" }],
    approvedByClinic: true,
    approverName: "نورة",
    approverRole: "المالكة",
    approvedAt: "2026-12-27 10:00 (Asia/Riyadh)",
    ...over,
  } as ClinicOnboardingSubmission;
}

const TENANTS: Array<[string, BusinessType, ClinicOnboardingSubmission["services"]]> = [
  ["111110001", "store", [
    { name: "عباية كريب", price: 289, priceType: "fixed", offerNote: "طرحة هدية", offerEndsAt: "2027-12-31" },
    { name: "عباية كتان", price: 320, priceType: "fixed" },
    { name: "طرحة شيفون", price: 45.5, priceType: "from" },
  ]],
  ["111110002", "restaurant", [
    { name: "برجر لحم", price: 32, priceType: "fixed" },
    { name: "بطاطس", price: 12, priceType: "fixed" },
  ]],
  ["111110003", "salon", [{ name: "صبغة شعر", price: 250, priceType: "from" }]],
  ["111110004", "other", [{ name: "تنظيف مكيفات", price: 90, priceType: "from" }]],
];

const ready = libPromise.then((lib) => {
  const routes: Record<string, string> = { "555111222333": "raddak-sales", "111110009": "demo-clinic" };
  for (const [phoneId, type, services] of TENANTS) {
    const files = lib.buildClinicFilesFromOnboarding(intake(type, { services }));
    const catalog = files.catalog.map((p) => (p.name === "عباية كريب" ? { ...p, sizes: ["M", "L"] } : p));
    const dir = path.join(tmpRoot, "src/stores", files.slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify(files.config));
    fs.writeFileSync(path.join(dir, "catalog.json"), JSON.stringify(catalog));
    routes[phoneId] = files.slug;
    process.env[`WA_TOKEN_T_${type.toUpperCase()}`] = "test";
  }
  process.env.WA_TENANTS_JSON = JSON.stringify(routes);
  process.env.WHATSAPP_ACCESS_TOKEN = "test";
  process.env.WA_TOKEN_DEMO_CLINIC = "test";
  process.env.WA_TOKEN_RADDAK_SALES = "test";
  process.env.TELEGRAM_BOT_TOKEN = "bot";
  process.env.TELEGRAM_CHAT_ID = "1";
  return lib;
});

after(() => {
  process.chdir(repoRoot);
  // Windows can briefly lock new files (antivirus, indexer): retry, and never fail the run over a temp folder.
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {}
});

let msgSeq = 0;
function inbound(phoneNumberId: string, message: Record<string, unknown>) {
  return {
    object: "whatsapp_business_account",
    entry: [{ id: "W", changes: [{ field: "messages", value: {
      messaging_product: "whatsapp",
      metadata: { phone_number_id: phoneNumberId },
      messages: [{ from: "966551112222", id: `wamid.T${++msgSeq}`, timestamp: "1760000000", ...message }],
    } }] }],
  };
}

/** Records Telegram and WhatsApp traffic without any network access. */
function mockNetwork() {
  const telegram: Array<{ chat_id: string; text: string }> = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    if (String(url).startsWith("https://api.telegram.org/")) telegram.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ ok: true, messages: [{ id: `wamid.OUT${++msgSeq}` }] }), { status: 200 });
  };
  return { telegram, fetchImpl };
}

/** Model double: calls the given tool; with no tool it just talks. */
function callsTool(name: string, args: Record<string, unknown>): GenAIClientLike & { calls: number } {
  const client = {
    calls: 0,
    models: {
      async generateContent() {
        client.calls += 1;
        return { functionCalls: [{ id: `c${client.calls}`, name, args }] };
      },
    },
  };
  return client;
}

beforeEach(async () => {
  const lib = await ready;
  lib.clearSessionHistory();
  lib.resetInboxMemoryStore();
  lib.resetModelCooldowns();
});

describe("Generated tenant files per business type", () => {
  it("store and restaurant files carry no clinic or booking wording and enable orders", async () => {
    const lib = await ready;
    for (const type of ["store", "restaurant"] as const) {
      const store = lib.loadStore(`t-${type}`);
      assert.equal(CLINIC_WORDS.test(JSON.stringify(store)), false, `${type}: ${JSON.stringify(store.config)}`);
      assert.equal(store.config.businessType, type);
      assert.ok(store.config.shippingPolicy?.includes("حي الروضة"));
      assert.ok(store.config.returnPolicy);
      assert.equal(CLINIC_WORDS.test(lib.buildSystemPrompt(store)), false);
      const tools = lib.getToolDeclarationsForStore(store).map((t) => t.name);
      assert.ok(tools.includes("capture_order_request"));
      assert.equal(tools.includes("capture_booking_request"), false);
    }
    assert.ok(lib.loadStore("t-restaurant").config.greetingMessage.includes("المنيو"));
    assert.ok(lib.loadStore("t-store").config.greetingMessage.includes("المنتجات"));
  });

  it("salon enables bookings, other enables leads, neither mentions a clinic", async () => {
    const lib = await ready;
    const names = (slug: string) => lib.getToolDeclarationsForStore(lib.loadStore(slug)).map((t) => t.name);
    assert.ok(names("t-salon").includes("capture_booking_request"));
    assert.equal(names("t-salon").includes("capture_order_request"), false);
    assert.ok(names("t-other").includes("capture_customer_lead"));
    for (const slug of ["t-salon", "t-other"]) {
      const store = lib.loadStore(slug);
      const all = JSON.stringify([store, lib.getToolDeclarationsForStore(store), lib.buildSystemPrompt(store)])
        // Internal routing flag: salons share the booking engine.
        .replace('"vertical":"clinic"', "");
      assert.equal(/عيادة|عيادات|\bclinic\b/.test(all), false, slug);
    }
  });

  it("clinic output is identical with or without the type, and keeps its texts and tool", async () => {
    const lib = await ready;
    const typed = lib.buildClinicFilesFromOnboarding(intake("clinic", { slug: "same" }));
    const legacy = lib.buildClinicFilesFromOnboarding(intake(undefined, { slug: "same" }));
    assert.deepEqual(typed.config, legacy.config);
    assert.deepEqual(typed.catalog, legacy.catalog);
    assert.equal(typed.config.businessType, undefined);
    assert.equal(typed.catalog[0].category, "خدمات العيادة");
    assert.ok(typed.config.greetingMessage.includes("المساعد الآلي للحجوزات (رَدّك)"));
    const tools = lib.getToolDeclarationsForStore({ config: typed.config, catalog: typed.catalog });
    assert.equal(tools, lib.CLINIC_TOOL_DECLARATIONS);
  });

  it("existing tenants keep their tools", async () => {
    const lib = await ready;
    assert.equal(lib.getToolDeclarationsForStore(lib.loadStore("demo-clinic")), lib.CLINIC_TOOL_DECLARATIONS);
    assert.equal(lib.getToolDeclarationsForStore(lib.loadStore("demo-jewelry")), lib.SALES_TOOL_DECLARATIONS);
    assert.equal(lib.getToolDeclarationsForStore(lib.loadStore("raddak-sales")), lib.RADDAK_SALES_TOOL_DECLARATIONS);
  });

  it("never shows chat placeholders to customers, and accepts an empty price list", async () => {
    const lib = await ready;
    const files = lib.buildClinicFilesFromOnboarding(
      intake("restaurant", {
        workingHours: lib.UNCONFIRMED_FIELD,
        cancellationPolicy: lib.UNCONFIRMED_FIELD,
        pricingMode: "whatsapp_attachment",
        services: [],
      })
    );
    assert.equal(JSON.stringify(files.config).includes("لم تُحدد"), false);
    assert.ok(files.warnings.some((w) => w.startsWith("unconfirmed_fields")));
    assert.deepEqual(files.catalog, []);
  });
});

describe("Order capture", () => {
  const order = {
    items: [
      { name: "عباية كريب", quantity: 2, size: "l", color: "أسود" },
      { name: "طرحة شيفون", quantity: 1, color: "غير محدد" },
    ],
    customerName: "سارة",
    phone: "0551234567",
    deliveryLocation: "جدة، حي الروضة",
  };

  it("asks only for what is missing, and rejects what the catalog does not support", async () => {
    const lib = await ready;
    const store = lib.loadStore("t-store");
    const run = (over: Record<string, unknown>) => lib.captureOrderRequest(store, { ...order, ...over });
    assert.deepEqual(run({ phone: "", deliveryLocation: "" }).missing, ["phone", "deliveryLocation"]);
    assert.deepEqual(run({ items: [] }).missing, ["items"]);
    assert.equal(run({ phone: "12345" }).error, "invalid_saudi_phone");
    assert.equal(run({ items: [{ name: "فستان سهرة", quantity: 1 }] }).error, "item_not_in_catalog");
    assert.deepEqual(run({ items: [{ name: "عباية", quantity: 1 }] }).options, ["عباية كريب", "عباية كتان"]);
    assert.equal(run({ items: [{ name: "عباية كريب", quantity: 1 }] }).error, "size_required");
    assert.equal(run({ items: [{ name: "عباية كريب", quantity: 1, size: "XXL" }] }).error, "size_not_available");
    for (const quantity of [0, -1, 1.5, 1000]) {
      assert.equal(run({ items: [{ name: "عباية كتان", quantity }] }).error, "invalid_quantity");
    }
  });

  it("registers only after the customer approves exactly the summary shown", async () => {
    const lib = await ready;
    const store = lib.loadStore("t-store");
    const first = lib.captureOrderRequest(store, order, { customerText: "نعم" });
    assert.equal(first.ok, false);
    assert.equal(first.status, "needs_confirmation");
    const summary = String(first.customerReply);
    assert.ok(summary.includes("• عباية كريب × 2 (مقاس L، أسود) — 578 ريال"));
    assert.ok(summary.includes("*يبدأ من 623.5 ريال*"));
    assert.equal(summary.includes("غير محدد"), false);

    const reply = (customerText: string, over = {}) =>
      lib.captureOrderRequest(store, { ...order, ...over }, { lastAssistantText: summary, customerText });
    assert.equal(reply("نعم اعتمد").ok, true);
    assert.equal(reply("تمام بس غير العنوان").ok, false);
    assert.equal(reply("لا").ok, false);
    assert.equal(reply("تمام، كم التوصيل؟").ok, false);
    // More than a plain yes: any difference from the summary shows a new one.
    assert.equal(reply("تمام وصلوه الرياض", { deliveryLocation: "الرياض" }).ok, false);
    assert.equal(reply("تمام وزيد طرحة", { items: order.items.slice(0, 1) }).ok, false);
    // A plain yes registers what the customer saw, even when the model rewords or drops something.
    for (const yes of ["ايه", "نعم", "تمام اعتمد الطلب", "👍", "أوكي 🌹"]) {
      const drifted = reply(yes, { customerName: "سارة علي", items: [{ name: "عباية كريب", quantity: 2, notes: "لون أسود" }] });
      assert.equal(drifted.ok, true, yes);
      const lines = String(drifted.customerReply);
      for (const line of summary.split("\n").filter((l) => l.startsWith("•"))) assert.ok(lines.includes(line), line);
    }
    const tampered = lib.captureOrderRequest(store, {}, { lastAssistantText: summary.replace("623.5", "1"), customerText: "نعم" });
    assert.equal(tampered.ok, false);

    const registered = String(reply("نعم").customerReply);
    assert.ok(registered.startsWith(lib.ORDER_REGISTERED_PREFIX));
    assert.equal(lib.captureOrderRequest(store, order, { lastAssistantText: registered, customerText: "تمام" }).error, "already_registered");
  });

  it("WhatsApp: summary, approval, team alert and a clear /inbox record", async () => {
    const lib = await ready;
    process.env.TELEGRAM_CHAT_ID_T_RESTAURANT = "77";
    const net = mockNetwork();
    const ai = callsTool("capture_order_request", {
      items: [{ name: "برجر لحم", quantity: 2, notes: "بدون بصل <b>" }, { name: "بطاطس", quantity: 1 }],
      customerName: "خالد",
      phone: "0551234567",
      deliveryLocation: "جدة، حي السلامة",
    });
    const say = (body: string) =>
      lib.handleWhatsAppWebhookPost(inbound("111110002", { type: "text", text: { body } }), {
        aiClient: ai,
        fetchImpl: net.fetchImpl,
      });

    const first = await say("2 برجر لحم بدون بصل وبطاطس، خالد 0551234567 جدة حي السلامة");
    assert.ok(first.replies[0].reply.endsWith("نعتمد الطلب؟"));
    assert.equal(net.telegram.some((m) => m.text.includes("طلب جديد — لمسة")), false);

    // Survives a cold start: the approval is matched against the stored /inbox history.
    lib.clearSessionHistory();
    net.telegram.length = 0;
    const second = await say("نعم اعتمد");
    const reply = second.replies[0].reply;
    assert.ok(reply.startsWith(lib.ORDER_REGISTERED_PREFIX));
    const reference = reply.match(/RDK-[A-Z0-9]{4}/)?.[0];
    assert.ok(reference);

    const alerts = net.telegram.filter((m) => m.text.includes("طلب جديد — لمسة"));
    assert.deepEqual(alerts.map((m) => String(m.chat_id)).sort(), ["1", "77"]);
    for (const part of [reference!, "برجر لحم × 2", "بدون بصل &lt;b&gt;", "بطاطس × 1", "76 ريال", "خالد", "0551234567", "جدة، حي السلامة"]) {
      assert.ok(alerts[0].text.includes(part), part);
    }
    const conversation = await lib.getInboxConversation("966551112222", { storeSlug: "t-restaurant" });
    assert.ok(lib.isRegisteredOrderText(conversation?.lastMessageText));
    assert.equal(conversation?.aiPaused, false);
    assert.equal(ai.calls, 2, "summaries are sent as written, without another model call");
  });

  it("registers an interested customer for other businesses", async () => {
    const lib = await ready;
    const net = mockNetwork();
    const res = await lib.handleWhatsAppWebhookPost(
      inbound("111110004", { type: "text", text: { body: "أبغى تنظيف 3 مكيفات، فهد 0559876543" } }),
      {
        aiClient: callsTool("capture_customer_lead", { request: "تنظيف 3 مكيفات", customerName: "فهد", phone: "0559876543" }),
        fetchImpl: net.fetchImpl,
      }
    );
    assert.ok(res.replies[0].reply.startsWith(lib.ORDER_REGISTERED_PREFIX));
    const alert = net.telegram.find((m) => m.text.includes("عميل مهتم جديد"));
    assert.ok(alert?.text.includes("تنظيف 3 مكيفات") && alert.text.includes("0559876543"));
  });

  it("web demo turns do not alert the team", async () => {
    const lib = await ready;
    const store = lib.loadStore("t-other");
    const result = await lib.runSalesAgent({
      storeSlug: "t-other",
      sessionId: "web",
      message: "فهد 0559876543 تنظيف",
      client: callsTool("capture_customer_lead", { request: "تنظيف", customerName: "فهد", phone: "0559876543" }),
    });
    const net = mockNetwork();
    const sent = await lib.notifyBookingFromAgentResult({
      store, result, channel: "web", conversationId: "web:1", fetchImpl: net.fetchImpl,
    });
    assert.equal(sent?.skippedReason, "web_channel_disabled");
    assert.equal(net.telegram.length, 0);
  });

  it("clinics, older stores and raddak-sales cannot reach the order tool", async () => {
    const lib = await ready;
    for (const storeSlug of ["demo-clinic", "demo-jewelry", "raddak-sales"]) {
      let calls = 0;
      const client: GenAIClientLike = {
        models: {
          async generateContent() {
            calls += 1;
            return calls === 1
              ? { functionCalls: [{ name: "capture_order_request", args: order }] }
              : { text: "تمام" };
          },
        },
      };
      const result = await lib.runSalesAgent({ storeSlug, sessionId: "x", message: "أبغى أطلب", client });
      assert.equal(result.booking, undefined);
      assert.ok(String(result.toolCalls[0].result.error).startsWith("Unknown tool"));
    }
  });
});

describe("Media replies", () => {
  it("mention no clinic for raddak-sales and general businesses; clinics keep their reply", async () => {
    const lib = await ready;
    for (const phoneId of ["555111222333", "111110001", "111110002", "111110003", "111110004"]) {
      for (const type of ["image", "document", "audio"]) {
        const res = await lib.handleWhatsAppWebhookPost(inbound(phoneId, { type, [type]: { id: "M" } }), {
          fetchImpl: mockNetwork().fetchImpl,
        });
        const reply = res.replies[0].reply;
        assert.equal(/عياد/.test(reply), false, reply);
        assert.ok(reply.includes("الرسائل النصية"));
        assert.equal(reply.includes("+966500000000"), false);
      }
    }
    const clinic = await lib.handleWhatsAppWebhookPost(inbound("111110009", { type: "image", image: { id: "M" } }), {
      fetchImpl: mockNetwork().fetchImpl,
    });
    assert.ok(clinic.replies[0].reply.includes("الرسائل النصية"));
  });
});
