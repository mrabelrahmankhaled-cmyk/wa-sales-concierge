import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import {
  buildSystemPrompt,
  clearSessionHistory,
  detachWhatsappUrlPunctuation,
  getToolDeclarationsForStore,
  isRaddakSalesStore,
  resetModelCooldowns,
  runSalesAgent,
  sanitizeCatalogUrlsInReply,
  type GenAIClientLike,
} from "../src/lib/agent";
import { middleware } from "../src/middleware";
import {
  CLINIC_INBOX_COOKIE_NAME,
  createClinicInboxSessionToken,
  createInboxSessionToken,
  INBOX_COOKIE_NAME,
  isInboxPasswordConfigured,
  verifyClinicInboxPassword,
  verifyClinicInboxSessionToken,
  verifyInboxPassword,
  verifyInboxSessionToken,
} from "../src/lib/inbox-auth";
import {
  claimWaMessageId,
  deleteInboxConversation,
  formatDeliveryErrorHint,
  getInboxConversation,
  getInboxMessages,
  getInboxStorageMode,
  listInboxConversations,
  lookupWamidRecord,
  MAX_MESSAGES_PER_CONVERSATION,
  normalizeWhatsAppPhone,
  recordInboundMessage,
  recordOutboundMessage,
  resetInboxMemoryStore,
  WA_DEDUP_TTL_SECONDS,
  WA_WAMID_INDEX_TTL_SECONDS,
} from "../src/lib/inbox-store";
import { loadStore, searchProducts } from "../src/lib/store";
import { getMetaActivationChecklist, parseClinicOnboardingInput } from "../src/lib/clinicOnboarding";
import { isMetaPixelAllowedPath } from "../src/components/TrackingScripts";
import {
  extractWhatsAppStatuses,
  handleWhatsAppWebhookPost,
  resetWebhookDeduplication,
  sendWhatsAppTextMessage,
  setWebhookTestDependencies,
} from "../src/lib/whatsapp-webhook";
import { POST as webhookPOST } from "../src/app/api/webhook/whatsapp/route";
import { POST as chatPOST } from "../src/app/api/chat/route";
import {
  isBotOrPreviewRequest,
  notifyDemoChatTelegramAlert,
  notifyDemoVisitTelegramAlert,
  parseVercelGeo,
  resetDemoAlertsMemory,
  setDemoAlertsTestOptions,
} from "../src/lib/demo-alerts";
import { resolveTenantSlug } from "../src/lib/whatsappTenants";
import { signMetaPayload } from "../src/lib/whatsappSecurity";
import { flushBackgroundTasks } from "../src/lib/backgroundTasks";
import { DELETE as authDELETE, POST as authPOST } from "../src/app/api/inbox/auth/route";
import { GET as listConversationsGET } from "../src/app/api/inbox/conversations/route";
import {
  DELETE as conversationDELETE,
  GET as conversationDetailGET,
  PATCH as conversationPATCH,
} from "../src/app/api/inbox/conversations/[phone]/route";
import { POST as replyPOST } from "../src/app/api/inbox/conversations/[phone]/reply/route";
import { POST as reactPOST } from "../src/app/api/inbox/conversations/[phone]/react/route";
import { POST as notifyTestPOST } from "../src/app/api/inbox/notifications/test/route";
import {
  DELETE as inboxOnboardingDELETE,
  GET as inboxOnboardingGET,
} from "../src/app/api/inbox/onboarding/route";
import { POST as onboardPOST } from "../src/app/api/onboard/route";
import { processClinicOnboardingIntake, resetOnboardingMemoryStore } from "../src/lib/onboarding-pipeline";

const ENV_KEYS = [
  "NODE_ENV",
  "INBOX_PASSWORD",
  "DEFAULT_STORE_SLUG",
  "WHATSAPP_VERIFY_TOKEN",
  "WHATSAPP_PHONE_NUMBER_ID",
  "WHATSAPP_ACCESS_TOKEN",
  "WHATSAPP_APP_SECRET",
  "GEMINI_API_KEY",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "KV_REST_API_URL",
  "KV_REST_API_TOKEN",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_CHAT_ID",
  "TELEGRAM_NOTIFY_MODE",
  "NEXT_PUBLIC_APP_URL",
  "COEXISTENCE_AUTO_RESUME_HOURS",
  "INBOX_PASSWORD_DEMO_CLINIC",
  "WA_TENANTS_JSON",
  "WA_TOKEN_DEMO_CLINIC",
];

function createMetaTextPayload(params: {
  phoneNumberId?: string;
  from: string;
  id: string;
  body: string;
  name?: string;
}) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "WABA_1",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                phone_number_id: params.phoneNumberId ?? "555111222333",
              },
              ...(params.name
                ? {
                    contacts: [{ wa_id: params.from, profile: { name: params.name } }],
                  }
                : {}),
              messages: [
                {
                  from: params.from,
                  id: params.id,
                  timestamp: "1760000000",
                  type: "text",
                  text: { body: params.body },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

function createMetaMediaPayload(params: {
  phoneNumberId?: string;
  from: string;
  id: string;
  type?: "audio" | "image";
  name?: string;
}) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "WABA_1",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                phone_number_id: params.phoneNumberId ?? "555111222333",
              },
              ...(params.name
                ? {
                    contacts: [{ wa_id: params.from, profile: { name: params.name } }],
                  }
                : {}),
              messages: [
                {
                  from: params.from,
                  id: params.id,
                  timestamp: "1760000000",
                  type: params.type ?? "audio",
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

function createMockRedis() {
  const kv = new Map<string, string>();
  const lists = new Map<string, string[]>();
  const zsets = new Map<string, Map<string, number>>();
  const commands: Array<Array<string | number>> = [];

  const fetchImpl: typeof fetch = async (_input, init) => {
    const cmd = JSON.parse(String(init?.body ?? "[]")) as Array<string | number>;
    commands.push(cmd);
    const op = String(cmd[0]).toUpperCase();

    if (op === "SET") {
      const key = String(cmd[1]);
      const val = String(cmd[2]);
      const hasNx = cmd.includes("NX");
      if (hasNx && kv.has(key)) {
        return new Response(JSON.stringify({ result: null }), { status: 200 });
      }
      kv.set(key, val);
      return new Response(JSON.stringify({ result: "OK" }), { status: 200 });
    }
    if (op === "GET") {
      const key = String(cmd[1]);
      return new Response(JSON.stringify({ result: kv.get(key) ?? null }), { status: 200 });
    }
    if (op === "MGET") {
      const results = cmd.slice(1).map((k) => kv.get(String(k)) ?? null);
      return new Response(JSON.stringify({ result: results }), { status: 200 });
    }
    if (op === "RPUSH") {
      const key = String(cmd[1]);
      const val = String(cmd[2]);
      const list = lists.get(key) ?? [];
      list.push(val);
      lists.set(key, list);
      return new Response(JSON.stringify({ result: list.length }), { status: 200 });
    }
    if (op === "LTRIM") {
      const key = String(cmd[1]);
      const start = Number(cmd[2]);
      const stop = Number(cmd[3]);
      const list = lists.get(key) ?? [];
      const end = stop === -1 ? undefined : stop + 1;
      lists.set(key, list.slice(start, end));
      return new Response(JSON.stringify({ result: "OK" }), { status: 200 });
    }
    if (op === "LRANGE") {
      const key = String(cmd[1]);
      const start = Number(cmd[2]);
      const stop = Number(cmd[3]);
      const list = lists.get(key) ?? [];
      const end = stop === -1 ? undefined : stop + 1;
      return new Response(JSON.stringify({ result: list.slice(start, end) }), { status: 200 });
    }
    if (op === "ZADD") {
      const key = String(cmd[1]);
      const score = Number(cmd[2]);
      const member = String(cmd[3]);
      const z = zsets.get(key) ?? new Map<string, number>();
      z.set(member, score);
      zsets.set(key, z);
      return new Response(JSON.stringify({ result: 1 }), { status: 200 });
    }
    if (op === "ZREVRANGE") {
      const key = String(cmd[1]);
      const start = Number(cmd[2]);
      const stop = Number(cmd[3]);
      const z = zsets.get(key) ?? new Map<string, number>();
      const sorted = [...z.entries()].sort((a, b) => b[1] - a[1]).map((e) => e[0]);
      return new Response(JSON.stringify({ result: sorted.slice(start, stop + 1) }), { status: 200 });
    }
    if (op === "DEL") {
      let deleted = 0;
      for (const k of cmd.slice(1).map(String)) {
        if (kv.delete(k)) deleted += 1;
        if (lists.delete(k)) deleted += 1;
      }
      return new Response(JSON.stringify({ result: deleted }), { status: 200 });
    }
    if (op === "ZREM") {
      const key = String(cmd[1]);
      const member = String(cmd[2]);
      const z = zsets.get(key);
      const removed = z?.delete(member) ? 1 : 0;
      return new Response(JSON.stringify({ result: removed }), { status: 200 });
    }
    if (op === "LSET") {
      const key = String(cmd[1]);
      const rawIdx = Number(cmd[2]);
      const val = String(cmd[3]);
      const list = lists.get(key) ?? [];
      const idx = rawIdx < 0 ? list.length + rawIdx : rawIdx;
      if (idx >= 0 && idx < list.length) {
        list[idx] = val;
        lists.set(key, list);
      }
      return new Response(JSON.stringify({ result: "OK" }), { status: 200 });
    }
    return new Response(JSON.stringify({ result: null }), { status: 200 });
  };

  return { fetchImpl, commands, kv, lists, zsets };
}

describe("11. Raddak B2B Sales Profile (raddak-sales)", () => {
  it("loads and validates raddak-sales schema with verified launch offer facts only", () => {
    const store = loadStore("raddak-sales", { bypassCache: true });
    assert.equal(store.config.slug, "raddak-sales");
    assert.equal(isRaddakSalesStore(store.config), true);
    assert.equal(store.catalog.length, 2);
    assert.ok(store.config.quickPrompts && store.config.quickPrompts.length === 4);

    const serialized = JSON.stringify(store);
    assert.ok(serialized.includes("490"));
    assert.ok(serialized.includes("890"));
    assert.ok(serialized.includes("1,500"));
    assert.ok(serialized.includes("10,000"));
    assert.ok(serialized.includes("حساب ميتا الخاص بالنشاط"));
    assert.ok(serialized.includes("24 ساعة"));
    assert.ok(serialized.includes("https://raddak.app/onboard"));

    const search = searchProducts(store, { query: "باقة" }) as { totalMatches: number };
    assert.ok(search.totalMatches >= 1);

    const prompt = buildSystemPrompt(store);
    for (const expected of [
      "مساعد رَدّك الذكي",
      "490 ريال/شهرياً",
      "890 ريال/شهرياً",
      "لأول 5 أنشطة تجارية فقط",
      "1,500 ريال",
      "10,000 رد ذكي شهرياً",
      "المحادثات أو الحملات التي يبدأها النشاط التجاري نفسه",
      "https://raddak.app/onboard",
      "سؤال تأهيلي واحد فقط",
      "قبل أي دفع",
      "لا تذكر سقف",
      "نشاطكم *متجر*، *مطعم*، *صالون*، *عيادة*، ولا نشاط ثاني؟",
      "رَدّك يرد على عملائكم بالواتساب 24 ساعة، يجاوب على الأسعار والتفاصيل، ويستقبل الطلبات والحجوزات تلقائياً",
      "أول 1,000 رد خدمة شهرياً مجاناً من ميتا",
      "يُمنع منعاً باتاً سؤال العميل عن \"اسم النشاط\" أو \"اسم المسؤول\" في أول رد",
      "escalate_to_human",
      "**نص**",
    ]) {
      assert.ok(prompt.includes(expected), `raddak-sales prompt missing: ${expected}`);
    }
    for (const clinicOnly of ["أسنان", "تجميل وجلدية", "مراجع", "عيادتكم", "لأول 5 عيادات", "المجمعات الطبية"]) {
      assert.equal(prompt.includes(clinicOnly), false, `raddak-sales prompt still clinic-only: ${clinicOnly}`);
      assert.equal(serialized.includes(clinicOnly), false, `raddak-sales store still clinic-only: ${clinicOnly}`);
    }
  });

  it("defaults DEFAULT_STORE_SLUG fallback to raddak-sales when unset", () => {
    const savedSlug = process.env.DEFAULT_STORE_SLUG;
    const savedPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    try {
      delete process.env.DEFAULT_STORE_SLUG;
      process.env.WHATSAPP_PHONE_NUMBER_ID = "555111222333";
      assert.equal(resolveTenantSlug("555111222333"), "raddak-sales");
    } finally {
      if (savedSlug === undefined) delete process.env.DEFAULT_STORE_SLUG;
      else process.env.DEFAULT_STORE_SLUG = savedSlug;
      if (savedPhoneId === undefined) delete process.env.WHATSAPP_PHONE_NUMBER_ID;
      else process.env.WHATSAPP_PHONE_NUMBER_ID = savedPhoneId;
    }
  });
});

describe("12. Persistent Inbox Store (Memory & Upstash/KV Redis REST)", () => {
  const env = process.env as Record<string, string | undefined>;
  let savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, env[k]]));
    for (const k of ENV_KEYS) if (k !== "NODE_ENV") delete env[k];
    resetInboxMemoryStore();
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  });

  it("normalizes Saudi and Arabic-Indic phone numbers and detects storageMode aliases", () => {
    assert.equal(normalizeWhatsAppPhone("+966 55 123 4567"), "966551234567");
    assert.equal(normalizeWhatsAppPhone("0551234567"), "966551234567");
    assert.equal(normalizeWhatsAppPhone("٠٥٥١٢٣٤٥٦٧"), "966551234567");
    assert.equal(normalizeWhatsAppPhone("00966551234567"), "966551234567");
    assert.equal(normalizeWhatsAppPhone("abc"), "");

    assert.equal(getInboxStorageMode(), "memory");
    env.UPSTASH_REDIS_REST_URL = "https://upstash.example.io";
    env.UPSTASH_REDIS_REST_TOKEN = "tok_1";
    assert.equal(getInboxStorageMode(), "redis");

    delete env.UPSTASH_REDIS_REST_URL;
    delete env.UPSTASH_REDIS_REST_TOKEN;
    env.KV_REST_API_URL = "https://kv.example.io";
    env.KV_REST_API_TOKEN = "tok_2";
    assert.equal(getInboxStorageMode(), "redis");
  });

  it("caps stored messages at 200 per phone and sorts conversations descending", async () => {
    const t0 = Date.parse("2026-12-20T10:00:00Z");
    await recordInboundMessage({
      phone: "966500000001",
      customerName: "عيادة أولى",
      storeSlug: "raddak-sales",
      text: "أهلاً",
      now: new Date(t0),
    });
    await recordInboundMessage({
      phone: "966500000002",
      customerName: "عيادة ثانية",
      storeSlug: "raddak-sales",
      text: "كم السعر؟",
      now: new Date(t0 + 60_000),
    });

    const list = await listInboxConversations();
    assert.equal(list[0].phone, "966500000002");
    assert.equal(list[1].phone, "966500000001");

    for (let i = 1; i <= 205; i++) {
      await recordOutboundMessage({
        phone: "966500000001",
        storeSlug: "raddak-sales",
        sender: i % 2 === 0 ? "ai" : "human",
        text: `رسالة ${i}`,
        now: new Date(t0 + i * 1000),
      });
    }
    const msgs = await getInboxMessages("966500000001");
    assert.equal(msgs.length, MAX_MESSAGES_PER_CONVERSATION);
    assert.equal(msgs[msgs.length - 1].text, "رسالة 205");
  });

  it("persists dedup (24h), messages, and conversations via KV_REST_API_* / UPSTASH_REDIS_REST_*", async () => {
    env.KV_REST_API_URL = "https://mock-redis.upstash.io/";
    env.KV_REST_API_TOKEN = "mock-token";
    const redis = createMockRedis();

    assert.equal(await claimWaMessageId("wamid.24H", undefined, { fetchImpl: redis.fetchImpl }), true);
    assert.equal(await claimWaMessageId("wamid.24H", undefined, { fetchImpl: redis.fetchImpl }), false);
    assert.deepEqual(redis.commands[0], ["SET", "raddak:dedup:wamid.24H", "1", "EX", WA_DEDUP_TTL_SECONDS, "NX"]);

    await recordInboundMessage(
      {
        phone: "966559990001",
        customerName: "د. خالد",
        storeSlug: "raddak-sales",
        text: "مرحبا",
        waMessageId: "wamid.IN1",
      },
      { fetchImpl: redis.fetchImpl }
    );

    resetInboxMemoryStore();
    const loaded = await getInboxConversation("966559990001", { fetchImpl: redis.fetchImpl });
    assert.equal(loaded?.customerName, "د. خالد");
    assert.equal(loaded?.unreadCount, 1);

    const listed = await listInboxConversations(20, { fetchImpl: redis.fetchImpl });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].phone, "966559990001");

    const msgs = await getInboxMessages("966559990001", { fetchImpl: redis.fetchImpl });
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].text, "مرحبا");

    // Delete removes conversation, messages, and sorted-set index entry from Redis
    const deleted = await deleteInboxConversation("966559990001", { fetchImpl: redis.fetchImpl });
    assert.equal(deleted, true);
    assert.equal(await getInboxConversation("966559990001", { fetchImpl: redis.fetchImpl }), null);
    assert.equal((await getInboxMessages("966559990001", { fetchImpl: redis.fetchImpl })).length, 0);
    assert.equal((await listInboxConversations(20, { fetchImpl: redis.fetchImpl })).length, 0);
  });
});

describe("13. Webhook Takeover, Escalation Auto-Pause, Media Handling & Auth Routes", () => {
  const env = process.env as Record<string, string | undefined>;
  let savedEnv: Record<string, string | undefined> = {};
  const TEST_PASSWORD = "RaddakTestPassword!2026";
  const PHONE_ID = "555111222333";

  beforeEach(() => {
    savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, env[k]]));
    for (const k of ENV_KEYS) if (k !== "NODE_ENV") delete env[k];
    env.WHATSAPP_PHONE_NUMBER_ID = PHONE_ID;
    env.WHATSAPP_ACCESS_TOKEN = "meta-test-token";
    env.WHATSAPP_VERIFY_TOKEN = "raddak_webhook_2026";
    env.GEMINI_API_KEY = "AIza-fake-key-for-readiness-test";
    env.INBOX_PASSWORD = TEST_PASSWORD;
    // DEFAULT_STORE_SLUG intentionally omitted to verify default fallback to raddak-sales
    resetWebhookDeduplication();
    clearSessionHistory();
    resetModelCooldowns();
    setWebhookTestDependencies(undefined);
  });

  afterEach(async () => {
    await flushBackgroundTasks();
    setWebhookTestDependencies(undefined);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  });

  it("auto-pauses AI on escalate_to_human, suppresses Gemini & media fallbacks when paused, and resumes on PATCH", async () => {
    const sentGraph: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      sentGraph.push({
        url: String(input),
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      return new Response(JSON.stringify({ messages: [{ id: `wamid.OUT_${sentGraph.length}` }] }), {
        status: 200,
      });
    };

    let aiCalls = 0;
    const mockAiClient: GenAIClientLike = {
      models: {
        async generateContent() {
          aiCalls += 1;
          if (aiCalls === 1) {
            return {
              functionCalls: [
                {
                  id: "esc_1",
                  name: "escalate_to_human",
                  args: { reason: "multi_branch_pricing", customerSummary: "عيادة بـ 3 فروع" },
                },
              ],
            };
          }
          if (aiCalls === 2) {
            return { text: "أبشر! تم تحويل طلبك لفريق رَدّك وسيتواصلون معك مباشرة." };
          }
          return { text: "أهلاً بعودتك! نقدر نجهز لك النسخة التجريبية خلال 24 ساعة." };
        },
      },
    };

    // 1. Escalating inbound text -> triggers AI reply + auto-sets aiPaused=true (escalated)
    const r1 = await handleWhatsAppWebhookPost(
      createMetaTextPayload({
        phoneNumberId: PHONE_ID,
        from: "966551110001",
        id: "wamid.T1",
        body: "عندي 3 فروع وأبغى مكالمة مع فريقكم",
        name: "د. سارة",
      }),
      { aiClient: mockAiClient, fetchImpl: mockFetch }
    );
    assert.equal(r1.processed, 1);
    assert.equal(r1.replies.length, 1);
    assert.equal(r1.replies[0].handedOff, true);
    assert.equal(sentGraph.length, 1);
    assert.equal(sentGraph[0].url, `https://graph.facebook.com/v21.0/${PHONE_ID}/messages`);

    const convAfterEsc = await getInboxConversation("966551110001");
    assert.equal(convAfterEsc?.aiPaused, true);
    assert.equal(convAfterEsc?.pausedReason, "escalated");
    assert.equal(convAfterEsc?.storeSlug, "raddak-sales");
    assert.equal(convAfterEsc?.customerName, "د. سارة");
    assert.equal(aiCalls, 2);

    // 2. Duplicate message.id -> ignored
    const dup = await handleWhatsAppWebhookPost(
      createMetaTextPayload({
        phoneNumberId: PHONE_ID,
        from: "966551110001",
        id: "wamid.T1",
        body: "عندي 3 فروع وأبغى مكالمة مع فريقكم",
      }),
      { aiClient: mockAiClient, fetchImpl: mockFetch }
    );
    assert.equal(dup.duplicatesIgnored, 1);
    assert.equal(aiCalls, 2);

    // 3. New text while aiPaused=true -> logged, ZERO Gemini calls, ZERO outbound messages
    const rPaused = await handleWhatsAppWebhookPost(
      createMetaTextPayload({
        phoneNumberId: PHONE_ID,
        from: "966551110001",
        id: "wamid.T2",
        body: "هل وصلتكم رسالتي؟",
      }),
      { aiClient: mockAiClient, fetchImpl: mockFetch }
    );
    assert.equal(rPaused.processed, 1);
    assert.equal(rPaused.replies.length, 0);
    assert.equal(aiCalls, 2, "Gemini must NOT be called when aiPaused is true");
    assert.equal(sentGraph.length, 1, "No outbound message when aiPaused is true");

    // 4. Non-text media while aiPaused=true -> logged as [رسالة صوتية / وسائط], NO fallback reply sent
    const rMediaPaused = await handleWhatsAppWebhookPost(
      createMetaMediaPayload({
        phoneNumberId: PHONE_ID,
        from: "966551110001",
        id: "wamid.A1",
        type: "audio",
      }),
      { aiClient: mockAiClient, fetchImpl: mockFetch }
    );
    assert.equal(rMediaPaused.replies.length, 0);
    assert.equal(sentGraph.length, 1);
    const msgsAfterMedia = await getInboxMessages("966551110001");
    assert.equal(msgsAfterMedia[msgsAfterMedia.length - 1].text, "[رسالة صوتية / وسائط]");

    // 5. Non-text media on a fresh unpaused lead -> logged AND polite text fallback sent
    const rMediaActive = await handleWhatsAppWebhookPost(
      createMetaMediaPayload({
        phoneNumberId: PHONE_ID,
        from: "966552220002",
        id: "wamid.A2",
        type: "image",
      }),
      { aiClient: mockAiClient, fetchImpl: mockFetch }
    );
    assert.equal(rMediaActive.replies.length, 1);
    assert.equal(sentGraph.length, 2);
    assert.equal((await getInboxMessages("966552220002"))[0].text, "[رسالة صوتية / وسائط]");

    // 6. Resume AI via PATCH -> next inbound message invokes Gemini again
    const sessionToken = createInboxSessionToken();
    const patchReq = new NextRequest("http://localhost/api/inbox/conversations/966551110001", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${INBOX_COOKIE_NAME}=${sessionToken}`,
      },
      body: JSON.stringify({ aiPaused: false }),
    });
    const patchRes = await conversationPATCH(patchReq, {
      params: Promise.resolve({ phone: "966551110001" }),
    });
    assert.equal(patchRes.status, 200);

    const rResumed = await handleWhatsAppWebhookPost(
      createMetaTextPayload({
        phoneNumberId: PHONE_ID,
        from: "966551110001",
        id: "wamid.T3",
        body: "تمام أبي التفاصيل",
      }),
      { aiClient: mockAiClient, fetchImpl: mockFetch }
    );
    assert.equal(rResumed.replies.length, 1);
    assert.equal(aiCalls, 3);
    assert.equal(sentGraph.length, 3);
  });

  it("allows raddak-sales webhook POST in production when app secret is unset, and enforces HMAC when set", async () => {
    setWebhookTestDependencies({
      fetchImpl: async () => new Response(JSON.stringify({ messages: [{ id: "m1" }] }), { status: 200 }),
      aiClient: { models: { async generateContent() { return { text: "أهلاً بك في رَدّك" }; } } },
    });

    const raw = JSON.stringify(
      createMetaTextPayload({ phoneNumberId: PHONE_ID, from: "966550000123", id: "wamid.P_NOSEC", body: "مرحبا" })
    );
    env.NODE_ENV = "production";
    const noSecretRes = await webhookPOST(
      new NextRequest("http://localhost/api/webhook/whatsapp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: raw,
      })
    );
    assert.equal(noSecretRes.status, 200);

    env.WHATSAPP_APP_SECRET = "real-meta-secret";
    const badSigRes = await webhookPOST(
      new NextRequest("http://localhost/api/webhook/whatsapp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: raw,
      })
    );
    assert.equal(badSigRes.status, 401);

    const goodSigRes = await webhookPOST(
      new NextRequest("http://localhost/api/webhook/whatsapp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-hub-signature-256": signMetaPayload(raw, "real-meta-secret"),
        },
        body: raw,
      })
    );
    assert.equal(goodSigRes.status, 200);
    env.NODE_ENV = savedEnv.NODE_ENV;
    await flushBackgroundTasks();
  });

  it("enforces fail-closed HMAC cookie auth and human reply routes (/api/inbox/*)", async () => {
    // Unset password => fails closed everywhere
    delete env.INBOX_PASSWORD;
    assert.equal(isInboxPasswordConfigured(), false);
    assert.equal(verifyInboxPassword(TEST_PASSWORD), false);
    assert.equal(verifyInboxSessionToken("v1.1.9999999999." + "a".repeat(64)), false);

    const uncfgRes = await listConversationsGET(
      new NextRequest("http://localhost/api/inbox/conversations")
    );
    assert.equal(uncfgRes.status, 503);

    // Configure password
    env.INBOX_PASSWORD = TEST_PASSWORD;
    assert.equal(verifyInboxPassword("wrong"), false);
    assert.equal(verifyInboxPassword(TEST_PASSWORD), true);

    const badLogin = await authPOST(
      new NextRequest("http://localhost/api/inbox/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "wrong-password" }),
      })
    );
    assert.equal(badLogin.status, 401);

    // Expired & tampered cookies rejected
    const expiredToken = createInboxSessionToken(Date.now() - 30 * 24 * 60 * 60 * 1000);
    assert.equal(verifyInboxSessionToken(expiredToken), false);
    const validToken = createInboxSessionToken();
    const tamperedToken = validToken.slice(0, -1) + (validToken.endsWith("a") ? "b" : "a");
    assert.equal(verifyInboxSessionToken(tamperedToken), false);

    // Valid login sets HttpOnly cookie
    const loginRes = await authPOST(
      new NextRequest("http://localhost/api/inbox/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: TEST_PASSWORD }),
      })
    );
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.get("set-cookie") ?? "";
    assert.ok(setCookie.includes(`${INBOX_COOKIE_NAME}=`));
    assert.ok(/httponly/i.test(setCookie));

    const cookieMatch = new RegExp(`${INBOX_COOKIE_NAME}=([^;]+)`).exec(setCookie);
    const cookieHeader = `${INBOX_COOKIE_NAME}=${cookieMatch![1]}`;

    // Unauthorized GET rejected
    assert.equal(
      (await listConversationsGET(new NextRequest("http://localhost/api/inbox/conversations"))).status,
      401
    );

    // Seed inbound conversation
    await recordInboundMessage({
      phone: "966559876001",
      customerName: "عيادة الياسمين",
      storeSlug: "raddak-sales",
      text: "كم السعر؟",
      phoneNumberId: PHONE_ID,
    });

    // Authorized GET returns readiness booleans & storageMode
    const listRes = await listConversationsGET(
      new NextRequest("http://localhost/api/inbox/conversations", {
        headers: { Cookie: cookieHeader },
      })
    );
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.equal(listData.storageMode, "memory");
    assert.deepEqual(listData.readiness, {
      gemini: true,
      redis: false,
      verifyToken: true,
      phoneNumberId: true,
      accessToken: true,
      telegram: false,
    });
    assert.equal(listData.conversations.length, 1);
    assert.equal(listData.conversations[0].unreadCount, 1);

    // GET detail marks read
    const detailRes = await conversationDetailGET(
      new NextRequest("http://localhost/api/inbox/conversations/966559876001", {
        headers: { Cookie: cookieHeader },
      }),
      { params: Promise.resolve({ phone: "966559876001" }) }
    );
    assert.equal(detailRes.status, 200);
    const detailData = await detailRes.json();
    assert.equal(detailData.conversation.unreadCount, 0);

    // Mock Graph API for human replies
    const outbound: Array<Record<string, unknown>> = [];
    setWebhookTestDependencies({
      fetchImpl: async (_url, init) => {
        outbound.push(JSON.parse(String(init?.body ?? "{}")));
        return new Response(JSON.stringify({ messages: [{ id: `wamid.H_${outbound.length}` }] }), {
          status: 200,
        });
      },
    });

    // Human reply with keepAiActive: true keeps AI active
    const replyKeepRes = await replyPOST(
      new NextRequest("http://localhost/api/inbox/conversations/966559876001/reply", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookieHeader },
        body: JSON.stringify({ text: "أهلاً بك من فريق رَدّك", keepAiActive: true }),
      }),
      { params: Promise.resolve({ phone: "966559876001" }) }
    );
    assert.equal(replyKeepRes.status, 200);
    assert.equal((await replyKeepRes.json()).conversation.aiPaused, false);

    // Default human reply auto-pauses AI (pausedReason: human_replied)
    const replyPauseRes = await replyPOST(
      new NextRequest("http://localhost/api/inbox/conversations/966559876001/reply", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookieHeader },
        body: JSON.stringify({ text: "بتصل عليك الآن إن شاء الله" }),
      }),
      { params: Promise.resolve({ phone: "966559876001" }) }
    );
    assert.equal(replyPauseRes.status, 200);
    const pauseData = await replyPauseRes.json();
    assert.equal(pauseData.conversation.aiPaused, true);
    assert.equal(pauseData.conversation.pausedReason, "human_replied");
    assert.equal(pauseData.message.sender, "human");
    assert.equal(outbound.length, 2);

    // Logout clears cookie
    const logoutRes = await authDELETE(
      new NextRequest("http://localhost/api/inbox/auth", { method: "DELETE" })
    );
    assert.equal(logoutRes.status, 200);
    assert.ok((logoutRes.headers.get("set-cookie") ?? "").includes("Max-Age=0"));
  });

  it("sendWhatsAppTextMessage reports missing credentials cleanly without throwing", async () => {
    delete env.WHATSAPP_ACCESS_TOKEN;
    delete env.WHATSAPP_PHONE_NUMBER_ID;
    const res = await sendWhatsAppTextMessage({ to: "966551234567", text: "تجربة" });
    assert.equal(res.ok, false);
    assert.equal(res.sent, false);
    assert.equal(res.error, "whatsapp_credentials_missing");
  });

  it("handles Meta v27.0 webhook payloads with nullable fields, numeric timestamp, BSUIDs, and mixed changes", async () => {
    assert.equal(
      normalizeWhatsAppPhone("US.13491208655302741918"),
      "US.13491208655302741918"
    );

    const sentGraph: Array<{ url: string; body: Record<string, unknown> }> = [];
    setWebhookTestDependencies({
      fetchImpl: async (url, init) => {
        sentGraph.push({
          url: String(url),
          body: JSON.parse(String(init?.body ?? "{}")),
        });
        return new Response(JSON.stringify({ messages: [{ id: "wamid.V27_OUT" }] }), {
          status: 200,
        });
      },
      aiClient: {
        models: {
          async generateContent() {
            return { text: "يا هلا بك في رَدّك! عرض الإطلاق *490 ريال/شهرياً*." };
          },
        },
      },
    });

    // 1. BSUID-only sender with wa_id: null, profile.name: null, numeric timestamp, and extra status/security change
    const bsuidPayload = {
      object: "whatsapp_business_account",
      entry: [
        {
          id: 1492891068919093,
          changes: [
            { field: "security", value: null },
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: { phone_number_id: PHONE_ID },
                contacts: [
                  {
                    wa_id: null,
                    user_id: "US.13491208655302741918",
                    profile: { name: null, username: "clinic_owner" },
                  },
                ],
                messages: [
                  {
                    id: "wamid.V27_1",
                    from_user_id: "US.13491208655302741918",
                    timestamp: 1760000000,
                    type: "text",
                    text: { body: "السلام عليكم" },
                  },
                ],
              },
            },
          ],
        },
      ],
    };

    const res1 = await webhookPOST(
      new NextRequest("http://localhost/api/webhook/whatsapp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bsuidPayload),
      })
    );
    assert.equal(res1.status, 200);
    await flushBackgroundTasks();

    const convBsuid = await getInboxConversation("US.13491208655302741918");
    assert.equal(convBsuid?.customerName, "clinic_owner");
    assert.equal(sentGraph.length, 1);
    assert.equal(sentGraph[0].url, `https://graph.facebook.com/v27.0/${PHONE_ID}/messages`);
    assert.equal(sentGraph[0].body.recipient, "US.13491208655302741918");
    assert.equal(sentGraph[0].body.to, undefined);

    // 2. Both numeric from and from_user_id present => prefers numeric phone number
    const dualIdPayload = {
      object: "whatsapp_business_account",
      entry: [
        {
          id: "1492891068919093",
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: { phone_number_id: PHONE_ID },
                contacts: [
                  {
                    wa_id: "201012345678",
                    user_id: "EG.13491208655302741918",
                    profile: { name: null },
                  },
                ],
                messages: [
                  {
                    id: "wamid.V27_2",
                    from: "201012345678",
                    from_user_id: "EG.13491208655302741918",
                    timestamp: "1760000005",
                    type: "text",
                    text: { body: "هلا ؟" },
                  },
                ],
              },
            },
          ],
        },
      ],
    };

    const res2 = await webhookPOST(
      new NextRequest("http://localhost/api/webhook/whatsapp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(dualIdPayload),
      })
    );
    assert.equal(res2.status, 200);
    await flushBackgroundTasks();

    assert.equal(sentGraph.length, 2);
    assert.equal(sentGraph[1].url, `https://graph.facebook.com/v21.0/${PHONE_ID}/messages`);
    assert.equal(sentGraph[1].body.to, "201012345678");
    assert.equal(sentGraph[1].body.recipient, undefined);
    const convPhone = await getInboxConversation("201012345678");
    assert.equal(convPhone?.phone, "201012345678");
  });

  it("removes e-commerce SKU wording from raddak-sales tools/fallbacks and silences unsupported Meta events", async () => {
    const store = loadStore("raddak-sales");
    const tools = getToolDeclarationsForStore(store);
    assert.equal(tools.some((t) => t.name === "get_product_by_code"), false);
    const toolsJson = JSON.stringify(tools);
    for (const forbidden of ["B039", "خاتم", "عيار", "engraving", "karat"]) {
      assert.equal(toolsJson.includes(forbidden), false, `raddak-sales tools leaked ${forbidden}`);
    }

    const sentGraph: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (url, init) => {
      sentGraph.push({
        url: String(url),
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      return new Response(JSON.stringify({ messages: [{ id: `wamid.OUT_${sentGraph.length}` }] }), {
        status: 200,
      });
    };

    // Real user image on raddak-sales -> polite Raddak text-only reply (NO B039 / كود القطعة!)
    await handleWhatsAppWebhookPost(
      createMetaMediaPayload({
        phoneNumberId: PHONE_ID,
        from: "966559991111",
        id: "wamid.IMG_RDK",
        type: "image",
      }),
      { fetchImpl: mockFetch }
    );
    assert.equal(sentGraph.length, 1);
    const mediaReply = String((sentGraph[0].body.text as { body: string }).body);
    assert.ok(mediaReply.includes("رَدّك"));
    assert.ok(mediaReply.includes("الرسائل النصية"));
    assert.equal(mediaReply.includes("B039"), false);
    assert.equal(mediaReply.includes("كود القطعة"), false);

    // Meta unsupported OTP/system event -> logged silently, ZERO outbound reply sent!
    const unsupportedPayload = {
      object: "whatsapp_business_account",
      entry: [
        {
          id: "1492891068919093",
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: { phone_number_id: PHONE_ID },
                messages: [
                  {
                    from: "447723442982",
                    id: "wamid.UNSUP_OTP",
                    timestamp: "1760000010",
                    type: "unsupported",
                    errors: [{ code: 131051, title: "Message type unknown" }],
                  },
                ],
              },
            },
          ],
        },
      ],
    };

    const unsupRes = await handleWhatsAppWebhookPost(unsupportedPayload, {
      fetchImpl: mockFetch,
    });
    assert.equal(unsupRes.replies.length, 0);
    assert.equal(sentGraph.length, 1, "Must NEVER send a reply to type: unsupported");
    const unsupMsgs = await getInboxMessages("447723442982");
    assert.equal(unsupMsgs.length, 1);
    assert.equal(unsupMsgs[0].text, "[رسالة نظام / محتوى غير مدعوم من ميتا]");
  });

  it("DELETE /api/inbox/conversations/[phone] enforces auth, returns 404 when absent, and permanently deletes", async () => {
    const token = createInboxSessionToken();
    const cookieHeader = `${INBOX_COOKIE_NAME}=${token}`;

    // Unauthorized => 401
    const unauth = await conversationDELETE(
      new NextRequest("http://localhost/api/inbox/conversations/447723442982", {
        method: "DELETE",
      }),
      { params: Promise.resolve({ phone: "447723442982" }) }
    );
    assert.equal(unauth.status, 401);

    // Absent => 404
    const missing = await conversationDELETE(
      new NextRequest("http://localhost/api/inbox/conversations/447723442982", {
        method: "DELETE",
        headers: { Cookie: cookieHeader },
      }),
      { params: Promise.resolve({ phone: "447723442982" }) }
    );
    assert.equal(missing.status, 404);

    // Seed numeric phone + BSUID conversations and delete both
    await recordInboundMessage({
      phone: "447723442982",
      storeSlug: "raddak-sales",
      text: "[رسالة نظام / محتوى غير مدعوم من ميتا]",
      phoneNumberId: PHONE_ID,
    });
    await recordInboundMessage({
      phone: "EG.2822989438149571",
      storeSlug: "raddak-sales",
      text: "السلام عليكم",
      phoneNumberId: PHONE_ID,
    });

    const del1 = await conversationDELETE(
      new NextRequest("http://localhost/api/inbox/conversations/447723442982", {
        method: "DELETE",
        headers: { Cookie: cookieHeader },
      }),
      { params: Promise.resolve({ phone: "447723442982" }) }
    );
    assert.equal(del1.status, 200);
    assert.deepEqual(await del1.json(), { ok: true, deleted: true, phone: "447723442982" });

    const del2 = await conversationDELETE(
      new NextRequest("http://localhost/api/inbox/conversations/EG.2822989438149571", {
        method: "DELETE",
        headers: { Cookie: cookieHeader },
      }),
      { params: Promise.resolve({ phone: "EG.2822989438149571" }) }
    );
    assert.equal(del2.status, 200);

    const getAfter = await conversationDetailGET(
      new NextRequest("http://localhost/api/inbox/conversations/447723442982", {
        headers: { Cookie: cookieHeader },
      }),
      { params: Promise.resolve({ phone: "447723442982" }) }
    );
    assert.equal(getAfter.status, 404);
    assert.equal((await listInboxConversations()).length, 0);
  });

  it("detaches trailing Arabic punctuation from WhatsApp URLs and redirects glued /onboard%D8%9F paths", async () => {
    const store = loadStore("raddak-sales");
    assert.equal(
      detachWhatsappUrlPunctuation("هل ودك نجهز التجربة عبر الرابط https://raddak.app/onboard؟"),
      "هل ودك نجهز التجربة عبر الرابط https://raddak.app/onboard ؟"
    );
    assert.equal(
      sanitizeCatalogUrlsInReply("تفضل الرابط *https://raddak.app/onboard*", store),
      "تفضل الرابط https://raddak.app/onboard"
    );

    const sentGraph: Array<Record<string, unknown>> = [];
    await sendWhatsAppTextMessage({
      to: "966598201000",
      text: "هل حاب نجهز التجربة المجانية عبر الرابط https://raddak.app/onboard؟",
      fetchImpl: async (_url, init) => {
        sentGraph.push(JSON.parse(String(init?.body ?? "{}")));
        return new Response(JSON.stringify({ messages: [{ id: "wamid.URLFIX" }] }), { status: 200 });
      },
    });
    assert.equal(
      (sentGraph[0].text as { body: string }).body,
      "هل حاب نجهز التجربة المجانية عبر الرابط https://raddak.app/onboard ؟"
    );

    const gluedRes = middleware(new NextRequest("https://raddak.app/onboard%D8%9F"));
    assert.equal(gluedRes.status, 307);
    assert.equal(gluedRes.headers.get("location"), "https://raddak.app/onboard");

    const cleanRes = middleware(new NextRequest("https://raddak.app/onboard"));
    assert.equal(cleanRes.headers.get("location"), null);

    const homeRes = middleware(new NextRequest("https://raddak.app/"));
    assert.equal(homeRes.headers.get("location"), null);
  });

  it("supports native WhatsApp emoji reactions (human & customer) and quote-replies on both phone and BSUID", async () => {
    const token = createInboxSessionToken();
    const cookieHeader = `${INBOX_COOKIE_NAME}=${token}`;
    const sentGraph: Array<{ url: string; body: Record<string, unknown> }> = [];
    setWebhookTestDependencies({
      fetchImpl: async (url, init) => {
        sentGraph.push({
          url: String(url),
          body: JSON.parse(String(init?.body ?? "{}")),
        });
        return new Response(JSON.stringify({ messages: [{ id: `wamid.OUT_${sentGraph.length}` }] }), {
          status: 200,
        });
      },
    });

    await recordInboundMessage({
      phone: "EG.2822989438149571",
      customerName: "Abdulkhaleq",
      storeSlug: "raddak-sales",
      text: "شكراً لكم",
      waMessageId: "wamid.CUST_BSUID_1",
      phoneNumberId: PHONE_ID,
    });
    await recordInboundMessage({
      phone: "966598201000",
      customerName: "ayman",
      storeSlug: "raddak-sales",
      text: "بكم الاشتراك؟",
      waMessageId: "wamid.CUST_NUM_1",
      phoneNumberId: PHONE_ID,
    });

    // 1. Heart reaction on BSUID -> v27.0 + recipient + type: reaction
    const reactBsuid = await reactPOST(
      new NextRequest("http://localhost/api/inbox/conversations/EG.2822989438149571/react", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookieHeader },
        body: JSON.stringify({ waMessageId: "wamid.CUST_BSUID_1", emoji: "❤️" }),
      }),
      { params: Promise.resolve({ phone: "EG.2822989438149571" }) }
    );
    assert.equal(reactBsuid.status, 200);
    assert.equal(sentGraph[0].url, `https://graph.facebook.com/v27.0/${PHONE_ID}/messages`);
    assert.equal(sentGraph[0].body.recipient, "EG.2822989438149571");
    assert.equal(sentGraph[0].body.type, "reaction");
    assert.deepEqual(sentGraph[0].body.reaction, {
      message_id: "wamid.CUST_BSUID_1",
      emoji: "❤️",
    });
    assert.equal((await getInboxMessages("EG.2822989438149571"))[0].reaction, "❤️");

    // 2. Toggle off heart reaction on BSUID -> emoji: ""
    const unreactBsuid = await reactPOST(
      new NextRequest("http://localhost/api/inbox/conversations/EG.2822989438149571/react", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookieHeader },
        body: JSON.stringify({ waMessageId: "wamid.CUST_BSUID_1", emoji: "" }),
      }),
      { params: Promise.resolve({ phone: "EG.2822989438149571" }) }
    );
    assert.equal(unreactBsuid.status, 200);
    assert.equal((await getInboxMessages("EG.2822989438149571"))[0].reaction, undefined);

    // 3. Quote-reply on numeric phone -> v21.0 + to + context.message_id
    const quoteReply = await replyPOST(
      new NextRequest("http://localhost/api/inbox/conversations/966598201000/reply", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookieHeader },
        body: JSON.stringify({
          text: "أهلاً بك ❤️ عرض الإطلاق 490 ريال/شهرياً",
          replyToWaMessageId: "wamid.CUST_NUM_1",
          replyToText: "بكم الاشتراك؟",
          replyToSender: "customer",
        }),
      }),
      { params: Promise.resolve({ phone: "966598201000" }) }
    );
    assert.equal(quoteReply.status, 200);
    assert.equal(sentGraph[2].url, `https://graph.facebook.com/v21.0/${PHONE_ID}/messages`);
    assert.equal(sentGraph[2].body.to, "966598201000");
    assert.deepEqual(sentGraph[2].body.context, { message_id: "wamid.CUST_NUM_1" });
    const savedReply = (await quoteReply.json()).message;
    assert.deepEqual(savedReply.replyTo, {
      waMessageId: "wamid.CUST_NUM_1",
      text: "بكم الاشتراك؟",
      sender: "customer",
    });

    // 4. Inbound customer reaction attaches to target message without sending an auto-reply
    const inboundReact = await handleWhatsAppWebhookPost(
      {
        object: "whatsapp_business_account",
        entry: [
          {
            id: "1492891068919093",
            changes: [
              {
                field: "messages",
                value: {
                  messaging_product: "whatsapp",
                  metadata: { phone_number_id: PHONE_ID },
                  messages: [
                    {
                      from: "966598201000",
                      id: "wamid.CUST_REACT_1",
                      timestamp: "1760000100",
                      type: "reaction",
                      reaction: { message_id: "wamid.CUST_NUM_1", emoji: "🌹" },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
      { fetchImpl: async () => { throw new Error("Must not reply to reaction"); } }
    );
    assert.equal(inboundReact.replies.length, 0);
    const msgsAfterReact = await getInboxMessages("966598201000");
    assert.equal(msgsAfterReact[0].customerReaction, "🌹");
    assert.equal(msgsAfterReact.length, 2, "Reaction updates target bubble in place");
  });
});

describe("15. Instant Telegram Lead Alerts & Test Notification Endpoint", () => {
  const env = process.env as Record<string, string | undefined>;
  let savedEnv: Record<string, string | undefined> = {};
  const TEST_PASSWORD = "RaddakTelegramTest!2026";
  const PHONE_ID = "555111222333";

  beforeEach(() => {
    savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, env[k]]));
    for (const k of ENV_KEYS) if (k !== "NODE_ENV") delete env[k];
    env.WHATSAPP_PHONE_NUMBER_ID = PHONE_ID;
    env.WHATSAPP_ACCESS_TOKEN = "meta-test-token";
    env.WHATSAPP_VERIFY_TOKEN = "raddak_webhook_2026";
    env.GEMINI_API_KEY = "AIza-fake-key";
    env.INBOX_PASSWORD = TEST_PASSWORD;
    env.TELEGRAM_BOT_TOKEN = "999888777:TEST_TOKEN_FAKE_FOR_UNIT_TESTS";
    env.TELEGRAM_CHAT_ID = "123456789";
    env.TELEGRAM_NOTIFY_MODE = "all";
    env.NEXT_PUBLIC_APP_URL = "https://raddak.app";
    resetWebhookDeduplication();
    clearSessionHistory();
    resetModelCooldowns();
    setWebhookTestDependencies(undefined);
  });

  afterEach(async () => {
    await flushBackgroundTasks();
    setWebhookTestDependencies(undefined);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  });

  it("sends HTML-escaped Telegram alerts for new leads, escalations, and paused turns with BSUID deep-links", async () => {
    const tgCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (url.startsWith("https://api.telegram.org/")) {
        tgCalls.push({ url, body });
        return new Response(JSON.stringify({ ok: true, result: { message_id: tgCalls.length } }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ messages: [{ id: "wamid.OUT_TG_1" }] }), { status: 200 });
    };

    let aiStep = 0;
    const mockAiClient: GenAIClientLike = {
      models: {
        async generateContent() {
          aiStep += 1;
          if (aiStep === 1) return { text: "أهلاً بك في *رَدّك*!" };
          if (aiStep === 2) {
            return {
              functionCalls: [
                { id: "esc_tg", name: "escalate_to_human", args: { reason: "call", customerSummary: "طلب مكالمة" } },
              ],
            };
          }
          return { text: "تم تحويلك لفريقنا مباشرة." };
        },
      },
    };

    // 1. New lead with HTML chars & BSUID
    await handleWhatsAppWebhookPost(
      {
        object: "whatsapp_business_account",
        entry: [
          {
            id: "WABA_1",
            changes: [
              {
                field: "messages",
                value: {
                  messaging_product: "whatsapp",
                  metadata: { phone_number_id: PHONE_ID },
                  contacts: [{ user_id: "EG.2822989438149571", profile: { name: "<script>أحمد</script>" } }],
                  messages: [
                    {
                      from_user_id: "EG.2822989438149571",
                      id: "wamid.TG_1",
                      timestamp: "1760000001",
                      type: "text",
                      text: { body: "مرحبا <b>رَدّك</b> & استفسار" },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
      { aiClient: mockAiClient, fetchImpl: mockFetch }
    );

    assert.equal(tgCalls.length, 1);
    const firstText = String(tgCalls[0].body.text);
    assert.ok(firstText.includes("🆕"));
    assert.ok(firstText.includes("&lt;script&gt;أحمد&lt;/script&gt;"));
    assert.ok(firstText.includes("مرحبا &lt;b&gt;رَدّك&lt;/b&gt; &amp; استفسار"));
    assert.ok(firstText.includes("EG.2822989438149571"));
    assert.equal(
      ((tgCalls[0].body.reply_markup as { inline_keyboard: Array<Array<{ url: string }>> }).inline_keyboard[0][0].url),
      "https://raddak.app/inbox?phone=EG.2822989438149571"
    );

    // 2. Escalation -> 🚨 alert
    await handleWhatsAppWebhookPost(
      {
        object: "whatsapp_business_account",
        entry: [
          {
            id: "WABA_1",
            changes: [
              {
                field: "messages",
                value: {
                  messaging_product: "whatsapp",
                  metadata: { phone_number_id: PHONE_ID },
                  messages: [
                    {
                      from_user_id: "EG.2822989438149571",
                      id: "wamid.TG_2",
                      timestamp: "1760000002",
                      type: "text",
                      text: { body: "أبغى مكالمة" },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
      { aiClient: mockAiClient, fetchImpl: mockFetch }
    );
    assert.equal(tgCalls.length, 2);
    assert.ok(String(tgCalls[1].body.text).includes("🚨"));

    // 3. Message while aiPaused=true -> 👤 waiting-for-human alert
    await handleWhatsAppWebhookPost(
      {
        object: "whatsapp_business_account",
        entry: [
          {
            id: "WABA_1",
            changes: [
              {
                field: "messages",
                value: {
                  messaging_product: "whatsapp",
                  metadata: { phone_number_id: PHONE_ID },
                  messages: [
                    {
                      from_user_id: "EG.2822989438149571",
                      id: "wamid.TG_3",
                      timestamp: "1760000003",
                      type: "text",
                      text: { body: "ممكن تردوا؟" },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
      { aiClient: mockAiClient, fetchImpl: mockFetch }
    );
    assert.equal(tgCalls.length, 3);
    assert.ok(String(tgCalls[2].body.text).includes("👤"));
    assert.ok(String(tgCalls[2].body.text).includes("البوت متوقف"));
  });

  it("ignores silent Meta events and honors TELEGRAM_NOTIFY_MODE=important", async () => {
    const tgCalls: Array<Record<string, unknown>> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      if (String(input).startsWith("https://api.telegram.org/")) {
        tgCalls.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ messages: [{ id: "wamid.OUT_MODE" }] }), { status: 200 });
    };
    const mockAi: GenAIClientLike = {
      models: { async generateContent() { return { text: "أهلاً بك!" }; } },
    };

    env.TELEGRAM_NOTIFY_MODE = "important";

    // Silent unsupported event -> 0 alerts
    await handleWhatsAppWebhookPost(
      {
        object: "whatsapp_business_account",
        entry: [
          {
            id: "WABA_1",
            changes: [
              {
                field: "messages",
                value: {
                  messaging_product: "whatsapp",
                  metadata: { phone_number_id: PHONE_ID },
                  messages: [
                    { from: "966550009999", id: "wamid.UNSUP", timestamp: "1760000000", type: "unsupported" },
                  ],
                },
              },
            ],
          },
        ],
      },
      { aiClient: mockAi, fetchImpl: mockFetch }
    );
    assert.equal(tgCalls.length, 0);

    // First message (new lead) -> 1 alert
    await handleWhatsAppWebhookPost(
      createMetaTextPayload({ phoneNumberId: PHONE_ID, from: "966550008888", id: "wamid.IMP_1", body: "السلام عليكم" }),
      { aiClient: mockAi, fetchImpl: mockFetch }
    );
    assert.equal(tgCalls.length, 1);

    // Routine follow-up within 30m -> skipped in "important" mode
    await handleWhatsAppWebhookPost(
      createMetaTextPayload({ phoneNumberId: PHONE_ID, from: "966550008888", id: "wamid.IMP_2", body: "كم السعر؟" }),
      { aiClient: mockAi, fetchImpl: mockFetch }
    );
    assert.equal(tgCalls.length, 1);

    // Media message -> notifies even in "important" mode
    await handleWhatsAppWebhookPost(
      createMetaMediaPayload({ phoneNumberId: PHONE_ID, from: "966550008888", id: "wamid.IMP_3", type: "audio" }),
      { aiClient: mockAi, fetchImpl: mockFetch }
    );
    assert.equal(tgCalls.length, 2);
  });

  it("protects POST /api/inbox/notifications/test and reports telegram readiness", async () => {
    const unauth = await notifyTestPOST(
      new NextRequest("http://localhost/api/inbox/notifications/test", { method: "POST" })
    );
    assert.equal(unauth.status, 401);

    const tgCalls: Array<Record<string, unknown>> = [];
    setWebhookTestDependencies({
      fetchImpl: async (input, init) => {
        if (String(input).startsWith("https://api.telegram.org/")) {
          tgCalls.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });

    const cookie = `${INBOX_COOKIE_NAME}=${createInboxSessionToken()}`;

    const listRes = await listConversationsGET(
      new NextRequest("http://localhost/api/inbox/conversations", { headers: { Cookie: cookie } })
    );
    assert.equal(listRes.status, 200);
    assert.equal((await listRes.json()).readiness.telegram, true);

    const testRes = await notifyTestPOST(
      new NextRequest("http://localhost/api/inbox/notifications/test", {
        method: "POST",
        headers: { Cookie: cookie },
      })
    );
    assert.equal(testRes.status, 200);
    assert.equal(tgCalls.length, 1);
    assert.ok(String(tgCalls[0].text).includes("تم تفعيل إشعارات رَدّك الفورية"));
  });
});

describe("16. /inbox PWA Manifest, Icons & Service Worker", () => {
  it("exposes a valid RTL standalone webmanifest with existing icons and safe SW guards", () => {
    const publicDir = path.join(process.cwd(), "public");
    const manifestPath = path.join(publicDir, "inbox.webmanifest");
    const swPath = path.join(publicDir, "inbox-sw.js");

    assert.ok(fs.existsSync(manifestPath), "public/inbox.webmanifest must exist");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      start_url: string;
      scope: string;
      display: string;
      dir: string;
      theme_color: string;
      icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
    };

    assert.equal(manifest.start_url, "/inbox");
    assert.equal(manifest.scope, "/inbox");
    assert.equal(manifest.display, "standalone");
    assert.equal(manifest.dir, "rtl");
    assert.equal(manifest.theme_color, "#04251C");
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 3);

    for (const icon of manifest.icons) {
      const iconFile = path.join(publicDir, icon.src.replace(/^\/+/, ""));
      assert.ok(fs.existsSync(iconFile), `Icon missing: ${icon.src}`);
      assert.ok(fs.statSync(iconFile).size > 1000, `Icon too small: ${icon.src}`);
    }

    assert.ok(fs.existsSync(swPath), "public/inbox-sw.js must exist");
    const swContent = fs.readFileSync(swPath, "utf8");
    assert.ok(swContent.includes('"/api/"'), "SW must bypass /api/ routes");
    assert.ok(swContent.includes("notificationclick"), "SW must handle notificationclick");
  });
});

describe("17. Technical SEO: robots.ts, sitemap.ts, icon.tsx & opengraph-image.tsx", () => {
  it("exposes valid robots rules, clean public sitemap, and PNG metadata images", async () => {
    const { default: robots } = await import("../src/app/robots");
    const { default: sitemap } = await import("../src/app/sitemap");
    const { default: icon, size: iconSize, contentType: iconType } = await import("../src/app/icon");
    const { default: appleIcon, size: appleSize, contentType: appleType } = await import(
      "../src/app/apple-icon"
    );
    const { default: opengraphImage, size: ogSize, contentType: ogType } = await import(
      "../src/app/opengraph-image"
    );

    const robotsConfig = robots();
    assert.equal(robotsConfig.sitemap, "https://raddak.app/sitemap.xml");
    const rules = Array.isArray(robotsConfig.rules) ? robotsConfig.rules : [robotsConfig.rules];
    const faviconRule = rules.find((r) => r.userAgent === "Google-Favicon");
    assert.ok(faviconRule, "Must explicitly allow Google-Favicon");
    assert.equal(faviconRule.allow, "/");

    const starRule = rules.find((r) => r.userAgent === "*");
    assert.ok(starRule, "Must include wildcard rule");
    assert.equal(starRule.allow, "/");
    assert.deepEqual(starRule.disallow, ["/api/", "/inbox", "/inbox/"]);

    const entries = sitemap();
    assert.deepEqual(
      entries.map((e) => ({ url: e.url, priority: e.priority })),
      [
        { url: "https://raddak.app", priority: 1.0 },
        { url: "https://raddak.app/onboard", priority: 0.9 },
        { url: "https://raddak.app/demo/raddak-sales", priority: 0.8 },
        { url: "https://raddak.app/demo/demo-clinic", priority: 0.5 },
        { url: "https://raddak.app/demo/demo-jewelry", priority: 0.5 },
        { url: "https://raddak.app/privacy", priority: 0.3 },
        { url: "https://raddak.app/terms", priority: 0.3 },
      ]
    );
    assert.ok(!entries.some((e) => e.url.includes("/inbox") || e.url.includes("/api")));

    assert.deepEqual(iconSize, { width: 192, height: 192 });
    assert.equal(iconType, "image/png");
    assert.deepEqual(appleSize, { width: 180, height: 180 });
    assert.equal(appleType, "image/png");
    assert.deepEqual(ogSize, { width: 1200, height: 630 });
    assert.equal(ogType, "image/png");

    const assertValidPngResponse = async (res: Response, label: string) => {
      assert.equal(res.status, 200, `${label} must return 200`);
      assert.ok((res.headers.get("content-type") ?? "").includes("image/png"), `${label} must be image/png`);
      const buf = new Uint8Array(await res.arrayBuffer());
      assert.ok(buf.length > 500, `${label} must be non-empty PNG`);
      assert.deepEqual([...buf.slice(0, 4)], [0x89, 0x50, 0x4e, 0x47], `${label} PNG magic header`);
    };

    await assertValidPngResponse(icon(), "icon.tsx");
    await assertValidPngResponse(appleIcon(), "apple-icon.tsx");
    await assertValidPngResponse(opengraphImage(), "opengraph-image.tsx");

    const ico = fs.readFileSync(path.join(process.cwd(), "src/app/favicon.ico"));
    assert.deepEqual([...ico.subarray(0, 4)], [0, 0, 1, 0], "favicon.ico header");
    assert.equal(ico[6], 48, "favicon.ico leads with a 48px image");
  });

  it("gives every indexable page a unique title, a full-length description and its own canonical", async () => {
    const demo = await import("../src/app/demo/[slug]/page");
    const { SITE_DESCRIPTION, SITE_NAME, SITE_TITLE } = await import("../src/components/landing/seo");
    // Pages that load next/font cannot be imported outside Next, so their metadata is read from source.
    const fromSource = (file: string): import("next").Metadata => {
      const src = fs.readFileSync(path.join(process.cwd(), file), "utf8");
      assert.ok(src.includes("siteName: SITE_NAME"), file);
      return {
        title: /const TITLE =\s*"([^"]+)"/.exec(src)?.[1] ?? SITE_TITLE,
        description: /const DESCRIPTION =\s*"([^"]+)"/.exec(src)?.[1] ?? SITE_DESCRIPTION,
        alternates: { canonical: /canonical: "([^"]+)"/.exec(src)?.[1] },
        openGraph: { siteName: SITE_NAME },
      };
    };
    const demoMeta = (slug: string) => demo.generateMetadata({ params: Promise.resolve({ slug }) });
    const pages: Array<[string, import("next").Metadata]> = [
      ["/", fromSource("src/app/page.tsx")],
      ["/onboard", fromSource("src/app/onboard/page.tsx")],
      ["/privacy", fromSource("src/app/privacy/page.tsx")],
      ["/terms", fromSource("src/app/terms/page.tsx")],
    ];
    for (const slug of ["raddak-sales", "demo-clinic", "demo-jewelry"]) {
      const meta = await demoMeta(slug);
      assert.deepEqual(meta.robots, { index: true, follow: true });
      pages.push([`/demo/${slug}`, meta]);
    }
    assert.equal(new Set(pages.map(([, m]) => m.title)).size, pages.length);
    for (const [url, meta] of pages) {
      const title = String(meta.title);
      const length = String(meta.description).length;
      assert.ok(title.length <= 60, `${url} title is ${title.length}`);
      assert.ok(length >= 135 && length <= 160, `${url} description is ${length}`);
      assert.equal(meta.alternates?.canonical, url);
      assert.equal(meta.openGraph?.siteName, "رَدّك");
    }
    for (const slug of ["darlena", "nwr-lltjmyl-walasnan-ryad", "no-such-store"]) {
      assert.deepEqual((await demoMeta(slug)).robots, { index: false, follow: false }, slug);
    }
  });
});

describe("18. VIP Clinic Onboarding Pipeline (/api/onboard, WhatsApp AI Tool, Media Forwarding & /api/inbox/onboarding)", () => {
  const env = process.env as Record<string, string | undefined>;
  let savedEnv: Record<string, string | undefined> = {};
  const TEST_PASSWORD = "RaddakOnboardTest!2026";
  const PHONE_ID = "555111222333";

  beforeEach(() => {
    savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, env[k]]));
    for (const k of ENV_KEYS) if (k !== "NODE_ENV") delete env[k];
    env.WHATSAPP_PHONE_NUMBER_ID = PHONE_ID;
    env.WHATSAPP_ACCESS_TOKEN = "meta-test-token";
    env.WHATSAPP_VERIFY_TOKEN = "raddak_webhook_2026";
    env.GEMINI_API_KEY = "AIza-fake-key";
    env.INBOX_PASSWORD = TEST_PASSWORD;
    env.TELEGRAM_BOT_TOKEN = "999888777:TEST_TOKEN_FAKE_FOR_UNIT_TESTS";
    env.TELEGRAM_CHAT_ID = "123456789";
    env.TELEGRAM_NOTIFY_MODE = "all";
    env.NEXT_PUBLIC_APP_URL = "https://raddak.app";
    resetWebhookDeduplication();
    resetOnboardingMemoryStore();
    clearSessionHistory();
    resetModelCooldowns();
    setWebhookTestDependencies(undefined);
  });

  afterEach(async () => {
    await flushBackgroundTasks();
    setWebhookTestDependencies(undefined);
    resetOnboardingMemoryStore();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  });

  it("validates POST /api/onboard, delivers intake JSON via Telegram sendDocument, and protects /api/inbox/onboarding", async () => {
    const sentDocs: Array<{ url: string; filename: string; caption: string }> = [];
    setWebhookTestDependencies({
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.includes("/sendDocument")) {
          const form = init?.body as FormData;
          const doc = form.get("document") as File;
          sentDocs.push({
            url,
            filename: doc?.name ?? "",
            caption: String(form.get("caption") ?? ""),
          });
          return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });

    // Reject unauthenticated inbox onboarding access
    assert.equal(
      (await inboxOnboardingGET(new NextRequest("http://localhost/api/inbox/onboarding"))).status,
      401
    );

    // Reject invalid submission (missing clinicName & approval)
    const badRes = await onboardPOST(
      new NextRequest("http://localhost/api/onboard", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ submission: { clinicName: "", city: "الرياض" } }),
      })
    );
    assert.equal(badRes.status, 400);

    // Accept valid submission
    const goodRes = await onboardPOST(
      new NextRequest("http://localhost/api/onboard", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          submission: {
            clinicName: "عيادة النخبة للأسنان",
            city: "الرياض",
            branches: ["فرع الملقا"],
            workingHours: "من السبت إلى الخميس 10 ص - 10 م",
            closedWeekdays: [5],
            installments: { tabby: true, tamara: false },
            cancellationPolicy: "يمكن التعديل قبل 24 ساعة مجاناً.",
            receptionEmail: "reception@nukhba.sa",
            receptionPhone: "0551234567",
            whatsappMode: "coexistence",
            pricingMode: "manual",
            services: [{ name: "تبييض الأسنان", price: 650, priceType: "fixed" }],
            approvedByClinic: true,
            approverName: "د. عبدالله",
            approverRole: "مدير العيادة",
            approvedAt: "2026-12-26 23:15 (Asia/Riyadh)",
          },
        }),
      })
    );
    assert.equal(goodRes.status, 200);
    const body = (await goodRes.json()) as {
      ok: boolean;
      referenceId: string;
      slug: string;
      telegramSent: boolean;
    };
    assert.equal(body.ok, true);
    assert.match(body.referenceId, /^RDK-[A-Z0-9]{4}$/);
    assert.equal(body.telegramSent, true);
    assert.equal(sentDocs.length, 1);
    assert.ok(sentDocs[0].filename.endsWith("-intake.json"));
    assert.ok(sentDocs[0].caption.includes(body.referenceId));
    assert.ok(sentDocs[0].caption.includes("عيادة النخبة للأسنان"));

    // Authenticated GET lists the record, DELETE removes it
    const cookie = `${INBOX_COOKIE_NAME}=${createInboxSessionToken()}`;
    const listRes = await inboxOnboardingGET(
      new NextRequest("http://localhost/api/inbox/onboarding", { headers: { Cookie: cookie } })
    );
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as { records: Array<{ referenceId: string }> };
    assert.equal(listJson.records.length, 1);
    assert.equal(listJson.records[0].referenceId, body.referenceId);

    const delRes = await inboxOnboardingDELETE(
      new NextRequest(`http://localhost/api/inbox/onboarding?ref=${body.referenceId}`, {
        method: "DELETE",
        headers: { Cookie: cookie },
      })
    );
    assert.equal(delRes.status, 200);
  });

  it("captures clinic onboarding leads conversationally via WhatsApp AI tool and sends intake.json to Telegram", async () => {
    const sentDocs: Array<{ filename: string; caption: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("/sendDocument")) {
        const form = init?.body as FormData;
        const doc = form.get("document") as File;
        sentDocs.push({
          filename: doc?.name ?? "",
          caption: String(form.get("caption") ?? ""),
        });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.startsWith("https://api.telegram.org/")) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ messages: [{ id: "wamid.OUT_ONB" }] }), { status: 200 });
    };

    let turn = 0;
    const mockAiClient: GenAIClientLike = {
      models: {
        async generateContent() {
          turn += 1;
          if (turn === 1) {
            return {
              functionCalls: [
                {
                  id: "onb_1",
                  name: "capture_clinic_onboarding_lead",
                  args: {
                    businessType: "clinic",
                    clinicName: "مجمع السمو الطبي",
                    city: "جدة",
                    workingHours: "10 ص - 10 م",
                    services: [{ name: "كشف جلدية", price: 150, priceType: "fixed" }],
                    contactName: "أحمد العتيبي",
                    contactRole: "المدير التنفيذي",
                  },
                },
              ],
            };
          }
          return { text: "تم تسجيل بيانات مجمع السمو الطبي بنجاح!" };
        },
      },
    };

    const res = await handleWhatsAppWebhookPost(
      createMetaTextPayload({
        phoneNumberId: PHONE_ID,
        from: "966558887777",
        id: "wamid.AI_ONB_1",
        body: "اسمي أحمد العتيبي مدير مجمع السمو الطبي في جدة، كشف جلدية 150 ريال",
        name: "أحمد العتيبي",
      }),
      { aiClient: mockAiClient, fetchImpl: mockFetch }
    );

    assert.equal(res.replies.length, 1);
    assert.equal(sentDocs.length, 1);
    assert.ok(sentDocs[0].filename.endsWith("-intake.json"));
    assert.ok(sentDocs[0].caption.includes("مجمع السمو الطبي"));
    assert.ok(sentDocs[0].caption.includes("محادثة واتساب الذكية"));
    assert.ok(sentDocs[0].caption.includes("<b>نوع النشاط:</b> عيادة"));
  });

  it("carries the business type to Telegram and config.json, and keeps old intakes on the clinic output", async () => {
    const submission = {
      businessType: "store",
      clinicName: "متجر لمسة",
      city: "جدة",
      branches: ["منطقة توصيل ".repeat(60)],
      workingHours: "يومياً على مدار الساعة",
      closedWeekdays: [],
      cancellationPolicy: "الاستبدال خلال 7 أيام.",
      whatsappMode: "coexistence",
      pricingMode: "manual",
      services: [{ name: "عباية كريب", price: 289 }],
      approvedByClinic: true,
      approverName: "نورة",
      approverRole: "صاحبة المتجر",
    };
    const captions: string[] = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      captions.push(String((init?.body as FormData).get("caption")));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const { record } = await processClinicOnboardingIntake({
      submission: parseClinicOnboardingInput({ submission }),
      source: "web_form",
      fetchImpl,
    });
    assert.equal(record.businessType, "store");
    assert.equal(record.intakeFile.submission.businessType, "store");
    assert.equal(record.config.businessType, "store");
    assert.ok(record.summaryText.includes("نوع النشاط: متجر إلكتروني"));
    assert.ok(record.agentPrompt.includes("LIVE Raddak store tenant"));
    assert.equal(/clinic's|patient/.test(record.agentPrompt), false);
    assert.ok(captions[0].includes("<b>نوع النشاط:</b> متجر إلكتروني"));
    assert.equal(captions[0].includes("عيادة"), false);
    assert.ok(captions[0].length <= 1000, "caption must not be cut mid-tag");
    assert.ok(captions[0].endsWith("</code>"));

    // Intake files created before the field existed still parse and generate.
    const { businessType: _dropped, ...legacy } = submission;
    const old = await processClinicOnboardingIntake({
      submission: parseClinicOnboardingInput({ submission: legacy }),
      source: "web_form",
      fetchImpl,
    });
    assert.equal(old.record.businessType, undefined);
    assert.equal(old.record.config.businessType, undefined);
    assert.equal(old.record.config.vertical, "clinic");
    assert.equal(old.record.config.brandFooter, "مدعوم من رَدّك — استقبال وحجوزات عيادتك 24 ساعة");
    assert.ok(captions[1].includes("غير محدد"));
    assert.throws(() => parseClinicOnboardingInput({ submission: { ...submission, businessType: "bank" } }));
  });

  it("forwards inbound WhatsApp PDF price lists to Telegram sendDocument", async () => {
    const sentDocs: Array<{ filename: string; mime: string; size: number }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === "https://graph.facebook.com/v21.0/MEDIA_PDF_1") {
        return new Response(
          JSON.stringify({
            url: "https://lookaside.fbsbx.com/mock/prices.pdf",
            mime_type: "application/pdf",
            file_size: 1024,
          }),
          { status: 200 }
        );
      }
      if (url === "https://lookaside.fbsbx.com/mock/prices.pdf") {
        return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]), {
          status: 200,
          headers: { "Content-Type": "application/pdf" },
        });
      }
      if (url.includes("/sendDocument")) {
        const form = init?.body as FormData;
        const doc = form.get("document") as File;
        sentDocs.push({
          filename: doc?.name ?? "",
          mime: doc?.type ?? "",
          size: doc?.size ?? 0,
        });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ messages: [{ id: "wamid.OUT_PDF" }] }), { status: 200 });
    };

    const res = await handleWhatsAppWebhookPost(
      {
        object: "whatsapp_business_account",
        entry: [
          {
            id: "WABA_1",
            changes: [
              {
                field: "messages",
                value: {
                  messaging_product: "whatsapp",
                  metadata: { phone_number_id: PHONE_ID },
                  contacts: [{ wa_id: "966554443333", profile: { name: "عيادة الأمل" } }],
                  messages: [
                    {
                      from: "966554443333",
                      id: "wamid.DOC_1",
                      timestamp: "1760000000",
                      type: "document",
                      document: {
                        id: "MEDIA_PDF_1",
                        filename: "prices-2026.pdf",
                        mime_type: "application/pdf",
                        caption: "قائمة أسعار العيادة",
                      },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
      { fetchImpl: mockFetch }
    );

    assert.equal(res.replies.length, 1);
    assert.ok(res.replies[0].reply.includes("استلام المرفق"));
    assert.equal(sentDocs.length, 1);
    assert.equal(sentDocs[0].filename, "prices-2026.pdf");
    assert.equal(sentDocs[0].mime, "application/pdf");
    assert.equal(sentDocs[0].size, 5);
  });
});

describe("19. Official Clinic Number Coexistence (smb_message_echoes) & Multi-Tenant /inbox/[slug] Isolation", () => {
  const env = process.env as Record<string, string | undefined>;
  let savedEnv: Record<string, string | undefined> = {};
  const MASTER_PW = "MasterRaddak!2026";
  const CLINIC_PW = "ClinicReception!2026";
  const RADDAK_PHONE_ID = "555111222333";
  const CLINIC_PHONE_ID = "999888111222";

  beforeEach(() => {
    savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, env[k]]));
    for (const k of ENV_KEYS) if (k !== "NODE_ENV") delete env[k];
    env.WHATSAPP_PHONE_NUMBER_ID = RADDAK_PHONE_ID;
    env.WHATSAPP_ACCESS_TOKEN = "meta-master-token";
    env.WHATSAPP_VERIFY_TOKEN = "raddak_webhook_2026";
    env.GEMINI_API_KEY = "AIza-fake-key";
    env.INBOX_PASSWORD = MASTER_PW;
    env.INBOX_PASSWORD_DEMO_CLINIC = CLINIC_PW;
    env.WA_TENANTS_JSON = JSON.stringify({ [CLINIC_PHONE_ID]: "demo-clinic" });
    env.WA_TOKEN_DEMO_CLINIC = "meta-clinic-token";
    env.COEXISTENCE_AUTO_RESUME_HOURS = "12";
    resetWebhookDeduplication();
    clearSessionHistory();
    resetModelCooldowns();
    setWebhookTestDependencies(undefined);
  });

  afterEach(async () => {
    await flushBackgroundTasks();
    setWebhookTestDependencies(undefined);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  });

  it("educates raddak-sales prompt on running on the business official number with AI + human coexistence", () => {
    const store = loadStore("raddak-sales", { bypassCache: true });
    const prompt = buildSystemPrompt(store);
    assert.ok(prompt.includes("نفس رقم النشاط الرسمي"));
    assert.ok(prompt.includes("WhatsApp Coexistence"));
    assert.ok(prompt.includes("13 يوماً"));
    assert.ok(prompt.includes("صندوق المحادثات السحابي الخاص بالنشاط"));
  });

  it("auto-pauses AI on smb_message_echoes from clinic mobile app and auto-resumes after idle window", async () => {
    let aiCalls = 0;
    const mockAiClient: GenAIClientLike = {
      models: {
        async generateContent() {
          aiCalls += 1;
          return { text: "أهلاً بكم في عيادتنا!" };
        },
      },
    };
    const mockFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ messages: [{ id: "wamid.OUT_COEX" }] }), { status: 200 });

    // 1. Clinic reception staff replies directly from WhatsApp Business mobile app -> smb_message_echoes
    const echoRes = await handleWhatsAppWebhookPost(
      {
        object: "whatsapp_business_account",
        entry: [
          {
            id: "WABA_CLINIC",
            changes: [
              {
                field: "smb_message_echoes",
                value: {
                  messaging_product: "whatsapp",
                  metadata: { phone_number_id: CLINIC_PHONE_ID },
                  message_echoes: [
                    {
                      id: "wamid.ECHO_1",
                      to: "966551112233",
                      timestamp: "1760000000",
                      type: "text",
                      text: { body: "هلا بك معك الاستقبال" },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
      { aiClient: mockAiClient, fetchImpl: mockFetch }
    );
    assert.equal(echoRes.processed, 1);

    const clinicConv = await getInboxConversation("966551112233", { storeSlug: "demo-clinic" });
    assert.equal(clinicConv?.aiPaused, true);
    assert.equal(clinicConv?.pausedReason, "coexistence_app");
    // Root raddak-sales inbox must NOT see clinic data
    assert.equal(await getInboxConversation("966551112233"), null);

    // 2. Patient replies right away while human staff is active -> AI MUST stay silent
    const pausedTurn = await handleWhatsAppWebhookPost(
      createMetaTextPayload({
        phoneNumberId: CLINIC_PHONE_ID,
        from: "966551112233",
        id: "wamid.PAT_PAUSED",
        body: "تمام شكراً لكم",
      }),
      { aiClient: mockAiClient, fetchImpl: mockFetch }
    );
    assert.equal(pausedTurn.replies.length, 0);
    assert.equal(aiCalls, 0);

    // 3. Simulate 13 hours of silence by backdating lastMessageAt via recordOutboundMessage
    const oldDate = new Date(Date.now() - 13 * 60 * 60 * 1000);
    await recordOutboundMessage(
      {
        phone: "966551112233",
        storeSlug: "demo-clinic",
        sender: "human",
        text: "موعدك مؤكد",
        pauseAi: true,
        pausedReason: "coexistence_app",
        now: oldDate,
      },
      { storeSlug: "demo-clinic" }
    );

    // 4. Returning patient messages after 13h (> 12h idle window) -> AI auto-resumes!
    const resumedTurn = await handleWhatsAppWebhookPost(
      createMetaTextPayload({
        phoneNumberId: CLINIC_PHONE_ID,
        from: "966551112233",
        id: "wamid.PAT_RESUMED",
        body: "السلام عليكم متى دوامكم؟",
      }),
      { aiClient: mockAiClient, fetchImpl: mockFetch }
    );
    assert.equal(resumedTurn.replies.length, 1);
    assert.equal(aiCalls, 1);
    const resumedConv = await getInboxConversation("966551112233", { storeSlug: "demo-clinic" });
    assert.equal(resumedConv?.aiPaused, false);
  });

  it("enforces strict per-clinic inbox cookie isolation from master /inbox and other clinics", async () => {
    await recordInboundMessage({
      phone: "966550000111",
      customerName: "عميل رَدّك",
      storeSlug: "raddak-sales",
      text: "بكم الاشتراك؟",
    });
    await recordInboundMessage({
      phone: "966550000111",
      customerName: "مراجع العيادة",
      storeSlug: "demo-clinic",
      text: "أبغى موعد تبييض",
    });

    assert.equal(verifyClinicInboxPassword("demo-clinic", CLINIC_PW), true);
    assert.equal(verifyClinicInboxPassword("demo-clinic", MASTER_PW), false);

    // Login via /api/inbox/auth with slug=demo-clinic sets scoped clinic cookie
    const loginRes = await authPOST(
      new NextRequest("http://localhost/api/inbox/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: CLINIC_PW, slug: "demo-clinic" }),
      })
    );
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.get("set-cookie") ?? "";
    assert.ok(setCookie.includes(`${CLINIC_INBOX_COOKIE_NAME}=`));
    const clinicToken = new RegExp(`${CLINIC_INBOX_COOKIE_NAME}=([^;]+)`).exec(setCookie)![1];
    assert.equal(verifyClinicInboxSessionToken(clinicToken, "demo-clinic"), true);
    assert.equal(verifyClinicInboxSessionToken(clinicToken, "darlena"), false);

    const clinicCookieHeader = `${CLINIC_INBOX_COOKIE_NAME}=${clinicToken}`;

    // Clinic cookie can read demo-clinic conversations ONLY
    const okClinicRes = await listConversationsGET(
      new NextRequest("http://localhost/api/inbox/conversations?slug=demo-clinic", {
        headers: { Cookie: clinicCookieHeader },
      })
    );
    assert.equal(okClinicRes.status, 200);
    const okClinicJson = (await okClinicRes.json()) as {
      conversations: Array<{ customerName: string }>;
      readiness?: unknown;
    };
    assert.equal(okClinicJson.conversations.length, 1);
    assert.equal(okClinicJson.conversations[0].customerName, "مراجع العيادة");
    assert.equal(okClinicJson.readiness, undefined, "Clinic portal must not expose founder readiness");

    // Clinic cookie is strictly blocked from master /inbox, other clinics, and onboarding leads!
    assert.equal(
      (
        await listConversationsGET(
          new NextRequest("http://localhost/api/inbox/conversations", {
            headers: { Cookie: clinicCookieHeader },
          })
        )
      ).status,
      401
    );
    assert.equal(
      (
        await listConversationsGET(
          new NextRequest("http://localhost/api/inbox/conversations?slug=darlena", {
            headers: { Cookie: clinicCookieHeader },
          })
        )
      ).status,
      401
    );
    assert.equal(
      (
        await inboxOnboardingGET(
          new NextRequest("http://localhost/api/inbox/onboarding", {
            headers: { Cookie: clinicCookieHeader },
          })
        )
      ).status,
      401
    );

    // Master founder cookie CAN inspect both master & clinic inboxes
    const masterCookieHeader = `${INBOX_COOKIE_NAME}=${createInboxSessionToken()}`;
    const masterViewClinic = await listConversationsGET(
      new NextRequest("http://localhost/api/inbox/conversations?slug=demo-clinic", {
        headers: { Cookie: masterCookieHeader },
      })
    );
    assert.equal(masterViewClinic.status, 200);
    const masterJson = (await masterViewClinic.json()) as {
      conversations: Array<{ customerName: string }>;
    };
    assert.equal(masterJson.conversations[0].customerName, "مراجع العيادة");
  });
});

describe("20. Managed Price Updates, Tailored Meta Activation Checklist & Meta Billing Transparency", () => {
  it("builds tailored post-trial Meta activation checklist for coexistence mode", () => {
    const checklist = getMetaActivationChecklist("coexistence");
    assert.equal(checklist.mode, "coexistence");
    assert.equal(checklist.metaAdminEmail, "raddaksa@gmail.com");
    const joinedSteps = checklist.steps.join(" ");
    assert.ok(joinedSteps.includes("WhatsApp Business"));
    assert.ok(joinedSteps.includes("13 يوماً"));
    assert.ok(joinedSteps.includes("raddaksa@gmail.com"));
    assert.ok(joinedSteps.includes("15 دقيقة"));
    assert.ok(checklist.billingNote.includes("المحادثات أو الحملات التي يبدأها النشاط التجاري نفسه"));
    assert.ok(checklist.billingNote.includes("حساب ميتا الخاص بالنشاط"));
    assert.ok(checklist.updatesNote.includes("نفس يوم العمل"));
    assert.ok(checklist.updatesNote.includes("إيقاف تلقائي للعروض المؤقتة"));
  });

  it("builds tailored checklist for new_sim mode and respects custom Meta admin email", () => {
    const checklist = getMetaActivationChecklist("new_sim", "ops@raddak.app");
    assert.equal(checklist.mode, "new_sim");
    assert.equal(checklist.metaAdminEmail, "ops@raddak.app");
    const joinedSteps = checklist.steps.join(" ");
    assert.ok(joinedSteps.includes("شريحة جوال سعودية جديدة"));
    assert.ok(joinedSteps.includes("Logo"));
    assert.ok(joinedSteps.includes("ops@raddak.app"));
    assert.ok(!joinedSteps.includes("13 يوماً"));
    assert.ok(checklist.billingNote.includes("حساب ميتا الخاص بالنشاط"));
    assert.ok(checklist.updatesNote.includes("نفس يوم العمل"));
  });

  it("educates raddak-sales prompt on managed updates, auto-expiring offers, admin email, and Meta billing ownership", () => {
    const store = loadStore("raddak-sales", { bypassCache: true });
    const prompt = buildSystemPrompt(store);
    for (const expected of [
      "نفس يوم العمل",
      "تاريخ انتهاء تلقائي للعروض المؤقتة",
      "raddaksa@gmail.com",
      "15 دقيقة",
      "المحادثات أو الحملات التي يبدأها النشاط التجاري نفسه",
      "حساب ميتا الخاص بالنشاط",
    ]) {
      assert.ok(prompt.includes(expected), `raddak-sales prompt missing: ${expected}`);
    }
  });
});

describe("21. Meta Pixel B2B Compliance, autoConfig Disable & Patient-Demo Route Isolation", () => {
  it("allows Meta Pixel only on B2B public routes and blocks patient/store demos and private inboxes", () => {
    assert.equal(isMetaPixelAllowedPath("/"), true);
    assert.equal(isMetaPixelAllowedPath("/onboard"), true);
    assert.equal(isMetaPixelAllowedPath("/demo/raddak-sales"), true);
    assert.equal(isMetaPixelAllowedPath("/privacy"), true);

    assert.equal(isMetaPixelAllowedPath("/demo/demo-clinic"), false);
    assert.equal(isMetaPixelAllowedPath("/demo/darlena"), false);
    assert.equal(isMetaPixelAllowedPath("/inbox"), false);
    assert.equal(isMetaPixelAllowedPath("/inbox/demo-clinic"), false);
    assert.equal(isMetaPixelAllowedPath("/api/webhook/whatsapp"), false);
  });

  it("disables automatic Meta Pixel DOM/microdata scraping and pushState hooking", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src", "components", "TrackingScripts.tsx"),
      "utf8"
    );
    assert.ok(src.includes("fbq('set', 'autoConfig', false,"));
    assert.ok(src.includes("fbq.disablePushState = true;"));
    assert.ok(src.includes("raddak_b2b_whatsapp_contact"));
    assert.ok(src.includes("raddak_b2b_lead"));
  });
});

describe("22. Public Marketing Pages Match the General-Business Message", () => {
  const PUBLIC_FILES = [
    "src/app/page.tsx",
    "src/app/layout.tsx",
    "src/app/opengraph-image.tsx",
    "src/app/onboard/page.tsx",
    "src/app/privacy/page.tsx",
    "src/components/ClinicOnboardingForm.tsx",
    ...fs
      .readdirSync(path.join(process.cwd(), "src/components/landing"))
      .map((name) => `src/components/landing/${name}`),
  ];
  const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");

  it("contains no medical or cosmetic-treatment wording that could classify the site as Health & Wellness", () => {
    const forbidden =
      /فيلر|بوتوكس|تبييض|مريض|مرضى|مراجع(?!ة)|(?<!ت)طبي(?!ع)|الطب|صحي(?!ح)|أسنان|جلدية|ليزر|عيادات التجميل|عيادتك|patient|dental|medical|beauty/i;
    for (const file of PUBLIC_FILES) {
      const hit = read(file).match(forbidden);
      assert.equal(hit, null, `${file} contains "${hit?.[0]}"`);
    }
  });

  it("explains why Raddak in four points and answers price objections without naming competitors", () => {
    const page = read("src/app/page.tsx");
    const why = page.slice(page.indexOf("const WHY_RADDAK"), page.indexOf("const btnPrimary"));
    assert.equal(why.match(/title:/g)?.length, 4);
    for (const fact of ["Meta Cloud API", "تجهيز وتحديث كامل عنك", "تجربة حية قبل الدفع", "لهجة سعودية طبيعية"]) {
      assert.ok(why.includes(fact), fact);
    }
    assert.ok(page.includes("لماذا رَدّك؟"));

    const prompt = buildSystemPrompt(loadStore("raddak-sales"));
    const start = prompt.indexOf("الرد على اعتراض السعر");
    const objection = prompt.slice(start, prompt.indexOf("ترتيب التأهيل التدريجي", start));
    for (const rule of [
      "ليه أغلى من غيركم؟", "خدمة مُدارة بالكامل", "الربط الرسمي عبر واجهة ميتا", "قبل أي دفع",
      "https://raddak.app/onboard", "يُمنع ذكر اسم أي منافس", "لا تستدعِ له close_off_topic_conversation أبداً",
    ]) {
      assert.ok(start > 0 && objection.includes(rule), rule);
    }
    assert.doesNotMatch(why + objection, /raddak\.com|radk|API Club|QR|باركود/i);
  });

  it("describes a B2B SaaS with the approved launch offer", () => {
    const page = read("src/app/page.tsx");
    assert.ok(page.includes('applicationCategory: "BusinessApplication"'));
    assert.ok(page.includes('price: "490"') && page.includes('priceCurrency: "SAR"'));
    const offer = read("src/components/landing/LaunchOffer.tsx");
    for (const fact of ["490", "890", "1,500", "10,000", "1,000", "لأول 5 أنشطة تجارية", "24 ساعة"]) {
      assert.ok(offer.includes(fact), `offer missing ${fact}`);
    }
    assert.ok(read("src/app/onboard/page.tsx").includes("استمارة تفعيل نشاطك"));
    const form = read("src/components/ClinicOnboardingForm.tsx");
    for (const href of ["/terms", "/privacy"]) {
      assert.ok(form.includes(`href="${href}" target="_blank" rel="noopener noreferrer"`), href);
    }
  });
});

describe("23. WhatsApp Delivery & Read Receipts (wamid Index, Monotonic Statuses & 131047 Errors)", () => {
  const env = process.env as Record<string, string | undefined>;
  let savedEnv: Record<string, string | undefined> = {};
  const PHONE_ID = "555111222333";
  const SYNTHETIC_PHONE = "966500000101";

  beforeEach(() => {
    savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, env[k]]));
    for (const k of ENV_KEYS) if (k !== "NODE_ENV") delete env[k];
    env.WHATSAPP_PHONE_NUMBER_ID = PHONE_ID;
    env.WHATSAPP_ACCESS_TOKEN = "meta-test-token";
    env.WHATSAPP_APP_SECRET = "test-app-secret";
    env.DEFAULT_STORE_SLUG = "raddak-sales";
    env.INBOX_PASSWORD = "ReceiptTestPassword!1";
    env.UPSTASH_REDIS_REST_URL = "https://redis.mock.local";
    env.UPSTASH_REDIS_REST_TOKEN = "mock-redis-token";
    resetWebhookDeduplication();
    clearSessionHistory();
    resetModelCooldowns();
  });

  afterEach(() => {
    setWebhookTestDependencies(undefined);
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete env[k];
      else env[k] = savedEnv[k];
    }
  });

  function statusWebhookPayload(statusEntry: Record<string, unknown>, phoneNumberId = PHONE_ID) {
    return {
      object: "whatsapp_business_account",
      entry: [
        {
          id: "WABA_1",
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: { phone_number_id: phoneNumberId },
                statuses: [statusEntry],
              },
            },
          ],
        },
      ],
    };
  }

  it("indexes outbound AI & human wamids with 30d TTL, transitions sent->delivered->read via webhook, protects out-of-order updates, handles 131047 failed & unknown wamid", async () => {
    const redis = createMockRedis();
    let outboundSeq = 0;
    const mockGraphFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ messages: [{ id: `wamid.OUT_${++outboundSeq}` }] }), {
        status: 200,
      });

    setWebhookTestDependencies({
      fetchImpl: mockGraphFetch,
      redisFetchImpl: redis.fetchImpl,
      aiClient: {
        models: {
          async generateContent() {
            return { text: "يا هلا بك! هذا رد آلي." };
          },
        },
      },
    });

    // 1. Inbound message triggers AI outbound reply -> wamid.OUT_1 indexed with deliveryStatus: "sent"
    await handleWhatsAppWebhookPost(
      createMetaTextPayload({
        phoneNumberId: PHONE_ID,
        from: SYNTHETIC_PHONE,
        id: "wamid.IN_RCPT_1",
        body: "السلام عليكم",
        name: "عميل تجريبي",
      }),
      {
        fetchImpl: mockGraphFetch,
        redisFetchImpl: redis.fetchImpl,
        aiClient: {
          models: {
            async generateContent() {
              return { text: "يا هلا بك! هذا رد آلي." };
            },
          },
        },
      }
    );

    const wamidSetCmd = redis.commands.find(
      (cmd) => cmd[0] === "SET" && cmd[1] === "wa:wamid:wamid.OUT_1"
    );
    assert.ok(wamidSetCmd, "Expected Redis O(1) wamid reverse-lookup key");
    assert.equal(wamidSetCmd[3], "EX");
    assert.equal(wamidSetCmd[4], WA_WAMID_INDEX_TTL_SECONDS);

    // Clear memory store to prove every lookup & update works purely through Redis
    resetInboxMemoryStore();
    const lookup1 = await lookupWamidRecord("wamid.OUT_1", { fetchImpl: redis.fetchImpl });
    assert.equal(lookup1?.phone, SYNTHETIC_PHONE);
    assert.equal(lookup1?.storeSlug, "raddak-sales");

    let msgs = await getInboxMessages(SYNTHETIC_PHONE, { fetchImpl: redis.fetchImpl });
    let outMsg = msgs.find((m) => m.waMessageId === "wamid.OUT_1");
    assert.equal(outMsg?.deliveryStatus, "sent");

    let conv = await getInboxConversation(SYNTHETIC_PHONE, { fetchImpl: redis.fetchImpl });
    assert.equal(conv?.lastMessageSender, "ai");
    assert.equal(conv?.lastMessageDeliveryStatus, "sent");

    // 2. Helper to send signed POST /api/webhook/whatsapp pure statuses event
    const postStatus = async (entry: Record<string, unknown>) => {
      const raw = JSON.stringify(statusWebhookPayload(entry));
      const req = new NextRequest("http://localhost/api/webhook/whatsapp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-hub-signature-256": signMetaPayload(raw, "test-app-secret"),
        },
        body: raw,
      });
      const res = await webhookPOST(req);
      assert.equal(res.status, 200);
      await flushBackgroundTasks();
    };

    assert.equal(
      extractWhatsAppStatuses(
        statusWebhookPayload({ id: "wamid.OUT_1", status: "delivered", timestamp: "1760000010" })
      ).length,
      1
    );

    // sent -> delivered -> read
    await postStatus({ id: "wamid.OUT_1", status: "delivered", timestamp: "1760000010" });
    resetInboxMemoryStore();
    msgs = await getInboxMessages(SYNTHETIC_PHONE, { fetchImpl: redis.fetchImpl });
    assert.equal(msgs.find((m) => m.waMessageId === "wamid.OUT_1")?.deliveryStatus, "delivered");
    conv = await getInboxConversation(SYNTHETIC_PHONE, { fetchImpl: redis.fetchImpl });
    assert.equal(conv?.lastMessageDeliveryStatus, "delivered");

    await postStatus({ id: "wamid.OUT_1", status: "read", timestamp: "1760000020" });
    resetInboxMemoryStore();
    msgs = await getInboxMessages(SYNTHETIC_PHONE, { fetchImpl: redis.fetchImpl });
    assert.equal(msgs.find((m) => m.waMessageId === "wamid.OUT_1")?.deliveryStatus, "read");
    conv = await getInboxConversation(SYNTHETIC_PHONE, { fetchImpl: redis.fetchImpl });
    assert.equal(conv?.lastMessageDeliveryStatus, "read");

    // 3. Out-of-order protection: late `delivered` and `sent` MUST NOT downgrade `read`
    await postStatus({ id: "wamid.OUT_1", status: "delivered", timestamp: "1760000015" });
    await postStatus({ id: "wamid.OUT_1", status: "sent", timestamp: "1760000005" });
    resetInboxMemoryStore();
    msgs = await getInboxMessages(SYNTHETIC_PHONE, { fetchImpl: redis.fetchImpl });
    assert.equal(msgs.find((m) => m.waMessageId === "wamid.OUT_1")?.deliveryStatus, "read");

    // 4. Manual human reply via /api/inbox/conversations/[phone]/reply records wamid.OUT_2 -> failed 131047
    const token = createInboxSessionToken();
    const replyReq = new NextRequest(
      `http://localhost/api/inbox/conversations/${SYNTHETIC_PHONE}/reply`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `${INBOX_COOKIE_NAME}=${token}`,
        },
        body: JSON.stringify({ text: "رد يدوي من الصندوق" }),
      }
    );
    const replyRes = await replyPOST(replyReq, {
      params: Promise.resolve({ phone: SYNTHETIC_PHONE }),
    });
    assert.equal(replyRes.status, 200);
    const replyJson = (await replyRes.json()) as {
      message: { waMessageId?: string; deliveryStatus?: string };
    };
    assert.equal(replyJson.message.waMessageId, "wamid.OUT_2");
    assert.equal(replyJson.message.deliveryStatus, "sent");

    await postStatus({
      id: "wamid.OUT_2",
      status: "failed",
      timestamp: "1760000030",
      errors: [
        {
          code: 131047,
          title: "Re-engagement message",
          error_data: { details: "Message failed to send because more than 24 hours have passed" },
        },
      ],
    });
    resetInboxMemoryStore();
    msgs = await getInboxMessages(SYNTHETIC_PHONE, { fetchImpl: redis.fetchImpl });
    const failedMsg = msgs.find((m) => m.waMessageId === "wamid.OUT_2");
    assert.equal(failedMsg?.deliveryStatus, "failed");
    assert.equal(failedMsg?.deliveryErrorCode, "131047");
    assert.ok(failedMsg?.deliveryErrorMessage?.includes("24 hours"));
    assert.equal(formatDeliveryErrorHint("131047"), "انتهت نافذة الـ 24 ساعة");

    conv = await getInboxConversation(SYNTHETIC_PHONE, { fetchImpl: redis.fetchImpl });
    assert.equal(conv?.lastMessageDeliveryStatus, "failed");

    // 5. Unknown wamid returns 200 OK gracefully with zero errors
    const unknownRes = await handleWhatsAppWebhookPost(
      statusWebhookPayload({ id: "wamid.UNKNOWN_OLD_MSG", status: "read", timestamp: "1760000040" }),
      { redisFetchImpl: redis.fetchImpl }
    );
    assert.equal(unknownRes.statusUpdates, 0);
    assert.equal(unknownRes.processed, 0);
  });
});

describe("24. Live Demo Telegram Alerts (Visit & /api/chat, Geo Flags, Bot Filter & 30-Min Dedup)", () => {
  const env = process.env as Record<string, string | undefined>;
  let savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, env[k]]));
    for (const k of ENV_KEYS) if (k !== "NODE_ENV") delete env[k];
    env.TELEGRAM_BOT_TOKEN = "demo-tg-token";
    env.TELEGRAM_CHAT_ID = "999001";
    env.NEXT_PUBLIC_APP_URL = "https://raddak.app";
    env.UPSTASH_REDIS_REST_URL = "https://redis.mock.local";
    env.UPSTASH_REDIS_REST_TOKEN = "mock-redis-token";
    resetDemoAlertsMemory();
    clearSessionHistory();
    resetModelCooldowns();
  });

  afterEach(() => {
    setDemoAlertsTestOptions(undefined);
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete env[k];
      else env[k] = savedEnv[k];
    }
  });

  it("parses Vercel geo headers with flags, filters bots/WhatsApp previews, deduplicates visits for 30m, and keeps /api/chat non-blocking", async () => {
    const geoSa = parseVercelGeo(
      new Headers({ "x-vercel-ip-country": "SA", "x-vercel-ip-city": "Al%20Khobar" })
    );
    assert.equal(geoSa.formatted, "🇸🇦 السعودية — Al Khobar");

    const geoEg = parseVercelGeo(
      new Headers({ "x-vercel-ip-country": "EG", "x-vercel-ip-city": "Cairo" })
    );
    assert.equal(geoEg.formatted, "🇪🇬 مصر — Cairo");

    // Bot / preview filtering
    for (const ua of [
      "",
      "WhatsApp/2.24.12.78 A",
      "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
      "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      "curl/8.4.0",
      "Mozilla/5.0 HeadlessChrome/120.0",
      "Chrome-Lighthouse",
    ]) {
      assert.equal(isBotOrPreviewRequest(new Headers({ "user-agent": ua })), true, `should filter UA: ${ua}`);
    }
    assert.equal(
      isBotOrPreviewRequest(
        new Headers({ "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)", purpose: "prefetch" })
      ),
      true
    );
    assert.equal(
      isBotOrPreviewRequest(
        new Headers({
          "user-agent":
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
        })
      ),
      false
    );

    const redis = createMockRedis();
    const sentMessages: Array<{ text: string; reply_markup?: { inline_keyboard: Array<Array<{ text: string; url: string }>> } }> = [];
    const tgFetch: typeof fetch = async (_url, init) => {
      sentMessages.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    setDemoAlertsTestOptions({
      enabledInTests: true,
      fetchImpl: tgFetch,
      redisFetchImpl: redis.fetchImpl,
    });

    const realBrowserHeaders = new Headers({
      "user-agent":
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1",
      "x-forwarded-for": "198.51.100.42",
      "x-vercel-ip-country": "SA",
      "x-vercel-ip-city": "Jeddah",
    });

    const reefi = loadStore("reefi-home");
    const ashbaz = loadStore("ashbaz");

    // Internal demos skipped
    const internalRes = await notifyDemoVisitTelegramAlert({
      store: loadStore("raddak-sales"),
      headers: realBrowserHeaders,
    });
    assert.equal(internalRes.skippedReason, "internal_demo");
    assert.equal(sentMessages.length, 0);

    // Smoke-test header skipped
    const smokeRes = await notifyDemoVisitTelegramAlert({
      store: reefi,
      headers: new Headers({
        ...Object.fromEntries(realBrowserHeaders.entries()),
        "x-raddak-smoke-test": "1",
      }),
    });
    assert.equal(smokeRes.skippedReason, "test_or_smoke");

    // First real visit to reefi-home alerts Telegram and hashes IP in Redis
    const firstVisit = await notifyDemoVisitTelegramAlert({ store: reefi, headers: realBrowserHeaders });
    assert.equal(firstVisit.sent, true);
    assert.equal(sentMessages.length, 1);
    assert.ok(sentMessages[0].text.includes("عميل فتح رابط الديمو!"));
    assert.ok(sentMessages[0].text.includes("reefi-home"));
    assert.ok(sentMessages[0].text.includes("🇸🇦 السعودية — Jeddah"));
    assert.ok(sentMessages[0].text.includes("https://raddak.app/demo/reefi-home"));

    // Raw IP must never appear in Redis keys
    assert.equal(
      redis.commands.some((cmd) => String(cmd[1] ?? "").includes("198.51.100.42")),
      false
    );

    // Repeat visit within 30 minutes from same IP to same slug is deduped
    resetDemoAlertsMemory();
    const repeatVisit = await notifyDemoVisitTelegramAlert({ store: reefi, headers: realBrowserHeaders });
    assert.equal(repeatVisit.sent, false);
    assert.equal(repeatVisit.skippedReason, "deduped");
    assert.equal(sentMessages.length, 1);

    // Same IP opening a DIFFERENT demo slug (ashbaz) alerts immediately
    const otherSlugVisit = await notifyDemoVisitTelegramAlert({
      store: ashbaz,
      headers: realBrowserHeaders,
    });
    assert.equal(otherSlugVisit.sent, true);
    assert.equal(sentMessages.length, 2);
    assert.ok(sentMessages[1].text.includes("ashbaz"));

    // Chat alert truncates AI reply snippet and includes /inbox link
    const longReply = "رد تجريبي ".repeat(40);
    const chatAlertRes = await notifyDemoChatTelegramAlert({
      store: ashbaz,
      headers: realBrowserHeaders,
      visitorMessage: "بكم أشبز دجاج؟",
      aiReply: longReply,
    });
    assert.equal(chatAlertRes.sent, true);
    assert.equal(sentMessages.length, 3);
    assert.ok(sentMessages[2].text.includes("تفاعل حي داخل الديمو!"));
    assert.ok(sentMessages[2].text.includes("بكم أشبز دجاج؟"));
    assert.ok(sentMessages[2].text.includes("…"));
    assert.equal(
      sentMessages[2].reply_markup?.inline_keyboard[0][0].url,
      "https://raddak.app/inbox"
    );

    // Telegram outage (500 / thrown error) NEVER throws or breaks callers
    const brokenAlert = await notifyDemoChatTelegramAlert({
      store: ashbaz,
      headers: realBrowserHeaders,
      visitorMessage: "تجربة",
      aiReply: "رد",
      fetchImpl: async () => {
        throw new Error("telegram_down");
      },
    });
    assert.equal(brokenAlert.sent, false);

    // /api/chat smoke-test header safely skips Telegram without breaking response
    const chatRes = await chatPOST(
      new NextRequest("http://localhost/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-raddak-smoke-test": "1",
        },
        body: JSON.stringify({
          storeSlug: "ashbaz",
          sessionId: "smoke-1",
          message: "بكم أشبز دجاج؟",
        }),
      })
    );
    assert.equal(chatRes.status, 200);
    await flushBackgroundTasks();
    assert.equal(sentMessages.length, 3);
  });
});
