/** Zero-token guard: social-link spam strikes and the daily AI-reply cap per number. */
import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { POST as chatPOST } from "../src/app/api/chat/route";
import {
  addSpamStrike,
  buildDailyCapReply,
  buildOffTopicPausedNote,
  DAILY_CAP_NOTE,
  DEFAULT_MAX_AI_REPLIES_PER_DAY,
  DEFAULT_MAX_AI_REPLIES_RADDAK_SALES_PER_DAY,
  getMaxAiRepliesPerDay,
  GUARD_TTL_SECONDS,
  isRepeatedShortFillerAbuse,
  isSocialLinkSpam,
  REPEATED_FILLER_REASON,
  SPAM_FIRST_REPLY,
  SPAM_PAUSED_NOTE,
} from "../src/lib/abuseGuard";
import {
  buildSystemPrompt,
  clearSessionHistory,
  resetModelCooldowns,
  runSalesAgent,
  type GenAIClientLike,
} from "../src/lib/agent";
import {
  checkDemoRateLimit,
  DEMO_RATE_LIMITED_MESSAGE,
  resetDemoRateLimitMemory,
  setDemoRateLimitTestOptions,
} from "../src/lib/demo-rate-limit";
import { getInboxConversation, getInboxMessages, updateInboxConversationState } from "../src/lib/inbox-store";
import { loadStore } from "../src/lib/store";
import { handleWhatsAppWebhookPost, resetWebhookDeduplication } from "../src/lib/whatsapp-webhook";

const SALES = "555111222333";
const CLINIC = "111110009";
const PHONE = "966551112222";
const SPAM = "https://www.facebook.com/share/r/1AbCdEfGh/?mibextid=wwXIfr";

const savedEnv = { ...process.env };
for (const key of Object.keys(process.env)) {
  if (/^(WA_|WHATSAPP_|TELEGRAM_|UPSTASH_|KV_|BOOKING_|RESEND_|GEMINI_|MAX_AI_|DEMO_|DEFAULT_STORE)/.test(key)) delete process.env[key];
}
Object.assign(process.env, {
  WHATSAPP_PHONE_NUMBER_ID: SALES,
  WHATSAPP_ACCESS_TOKEN: "test",
  WA_TENANTS_JSON: JSON.stringify({ [CLINIC]: "demo-clinic" }),
  WA_TOKEN_DEMO_CLINIC: "test",
  TELEGRAM_BOT_TOKEN: "bot",
  TELEGRAM_CHAT_ID: "1",
});
after(() => {
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
});

let seq = 0;
let whatsappSent: string[] = [];
let telegramSent: string[] = [];
let geminiCalls = 0;
let lastContents = "";
let tool: { name: string; args: Record<string, unknown> } | null = null;

const fetchImpl: typeof fetch = async (url, init) => {
  const body = JSON.parse(String(init?.body ?? "{}"));
  if (String(url).includes("api.telegram.org")) telegramSent.push(body.text);
  else whatsappSent.push(body.text?.body);
  return new Response(JSON.stringify({ ok: true, messages: [{ id: `wamid.OUT${++seq}` }] }), { status: 200 });
};
const aiClient: GenAIClientLike = {
  models: {
    async generateContent({ contents }) {
      geminiCalls += 1;
      lastContents = JSON.stringify(contents);
      if (tool) {
        const call = tool;
        tool = null;
        return { functionCalls: [call] };
      }
      return { text: "رد ذكي" };
    },
  },
};
const say = (body: string, phoneNumberId = SALES, from = PHONE) =>
  handleWhatsAppWebhookPost(
    {
      object: "whatsapp_business_account",
      entry: [{ id: "W", changes: [{ field: "messages", value: {
        messaging_product: "whatsapp",
        metadata: { phone_number_id: phoneNumberId },
        messages: [{ from, id: `wamid.IN${++seq}`, timestamp: "1760000000", type: "text", text: { body } }],
      } }] }],
    },
    { aiClient, fetchImpl }
  );

beforeEach(() => {
  resetWebhookDeduplication();
  resetDemoRateLimitMemory();
  setDemoRateLimitTestOptions(undefined);
  clearSessionHistory();
  resetModelCooldowns();
  delete process.env.MAX_AI_REPLIES_PER_NUMBER_PER_DAY;
  delete process.env.MAX_AI_REPLIES_RADDAK_SALES_PER_DAY;
  delete process.env.DEMO_BURST_LIMIT_PER_MIN;
  delete process.env.DEMO_DAILY_LIMIT_PER_IP;
  whatsappSent = [];
  telegramSent = [];
  geminiCalls = 0;
  tool = null;
});

describe("Social link spam", () => {
  it("tells forwarded clips apart from business messages", () => {
    for (const spam of [
      SPAM, "fb.watch/abc123", "https://vt.tiktok.com/ZS12/", "شوفوا هالمقطع https://www.instagram.com/reel/Cx1/",
      "https://youtu.be/dQw4", "https://youtube.com/shorts/abc?feature=share", "Masalla https://m.facebook.com/share/v/1/",
    ]) assert.equal(isSocialLinkSpam(spam), true, spam);
    for (const ok of [
      "السلام عليكم", "Good", "https://my-store.salla.sa/p123", "https://notfacebook.com/share/1", "https://instagram.com/mystore",
      "كم السعر؟ https://fb.watch/abc", "عندي صالون وهذا شغلنا https://www.instagram.com/reel/Cx1/",
      "رَدّك شفت إعلانكم https://www.facebook.com/share/r/1/", "what is the price https://youtu.be/x", "هذا حسابنا https://tiktok.com/@shop",
    ]) assert.equal(isSocialLinkSpam(ok), false, ok);
  });

  it("strike 1 sends the static reply without calling Gemini", async () => {
    const res = await say(SPAM);
    assert.equal(geminiCalls, 0);
    assert.deepEqual(whatsappSent, [SPAM_FIRST_REPLY]);
    assert.equal(res.replies.length, 1);
    assert.equal((await getInboxConversation(PHONE))?.aiPaused, false);
  });

  it("strike 2 pauses silently, keeps the message and leaves a note; a human can resume", async () => {
    await say(SPAM);
    whatsappSent = [];
    telegramSent = [];
    const res = await say("https://www.tiktok.com/@x/video/1");
    assert.equal(geminiCalls, 0);
    assert.deepEqual(whatsappSent, []);
    assert.deepEqual(res.replies, []);
    assert.equal(telegramSent.length, 1);

    const conversation = await getInboxConversation(PHONE);
    assert.equal(conversation?.aiPaused, true);
    assert.equal(conversation?.pausedReason, "spam_guard");
    const messages = await getInboxMessages(PHONE);
    assert.deepEqual(messages.slice(-2).map((m) => [m.sender, m.text]), [
      ["customer", "https://www.tiktok.com/@x/video/1"],
      ["system", SPAM_PAUSED_NOTE],
    ]);

    // More links are stored without alerts; a real message still reaches the team.
    await say(SPAM);
    assert.equal(telegramSent.length, 1);
    await say("عندي متجر وأبغى الخدمة");
    assert.equal(telegramSent.length, 2);
    assert.equal(geminiCalls, 0);

    await updateInboxConversationState(PHONE, { aiPaused: false });
    await say("عندي متجر وأبغى الخدمة");
    assert.equal(geminiCalls, 1);
    assert.equal(lastContents.includes("🛑"), false, "system notes never reach the model");
  });

  it("legitimate messages, known leads and client tenants pass to Gemini", async () => {
    await say("السلام عليكم، كم سعر الاشتراك؟ هذا متجري https://my-store.salla.sa");
    await say("https://www.instagram.com/reel/Cx1/"); // same lead sharing their work
    await say("https://www.instagram.com/reel/Cx1/", CLINIC); // a client's customer asking about a clip
    assert.equal(geminiCalls, 3);
    assert.deepEqual(whatsappSent, ["رد ذكي", "رد ذكي", "رد ذكي"]);
  });
});

describe("Daily cap per number", () => {
  it("hands off once, pauses, and gives a fresh allowance after a human resumes", async () => {
    process.env.MAX_AI_REPLIES_RADDAK_SALES_PER_DAY = "3";
    for (let i = 0; i < 6; i++) await say(`سؤال ${i}`);
    assert.equal(geminiCalls, 3);
    assert.equal(whatsappSent.length, 4);
    assert.equal(whatsappSent[3], buildDailyCapReply(true));
    const conversation = await getInboxConversation(PHONE);
    assert.equal(conversation?.aiPaused, true);
    assert.equal(conversation?.pausedReason, "daily_cap");
    assert.ok((await getInboxMessages(PHONE)).some((m) => m.sender === "system" && m.text === DAILY_CAP_NOTE));

    await say("سؤال", SALES, "966553334444");
    assert.equal(geminiCalls, 4, "other numbers are unaffected");
    await updateInboxConversationState(PHONE, { aiPaused: false });
    await say("رجعت لكم");
    assert.equal(geminiCalls, 5);
  });

  it("restarts after a completed booking, and addresses client customers correctly", async () => {
    process.env.MAX_AI_REPLIES_PER_NUMBER_PER_DAY = "2";
    await say("مرحبا", CLINIC);
    tool = { name: "capture_booking_request", args: {
      patientName: "تجربة", phone: "0500000000", serviceName: "هيدرافيشل", branch: "العليا", preferredDay: "السبت", preferredTimeSlot: "مساءً",
    } };
    await say("احجز لي", CLINIC);
    await say("شكراً", CLINIC);
    await say("سؤال", CLINIC);
    assert.equal(whatsappSent.filter((t) => t === "رد ذكي").length, 4);
    await say("سؤال", CLINIC);
    assert.equal(whatsappSent.at(-1), buildDailyCapReply(false));
    assert.equal(buildDailyCapReply(false).includes("نشاطك"), false);
  });

  it("defaults to 20 for clients, 10 for raddak-sales, and ignores invalid values", () => {
    for (const raw of [undefined, "", "0", "-5", "abc"]) {
      if (raw === undefined) {
        delete process.env.MAX_AI_REPLIES_PER_NUMBER_PER_DAY;
        delete process.env.MAX_AI_REPLIES_RADDAK_SALES_PER_DAY;
      } else {
        process.env.MAX_AI_REPLIES_PER_NUMBER_PER_DAY = raw;
        process.env.MAX_AI_REPLIES_RADDAK_SALES_PER_DAY = raw;
      }
      assert.equal(getMaxAiRepliesPerDay(), DEFAULT_MAX_AI_REPLIES_PER_DAY);
      assert.equal(getMaxAiRepliesPerDay("demo-clinic"), 20);
      assert.equal(getMaxAiRepliesPerDay("raddak-sales"), DEFAULT_MAX_AI_REPLIES_RADDAK_SALES_PER_DAY);
      assert.equal(getMaxAiRepliesPerDay("raddak-sales"), 10);
    }
    process.env.MAX_AI_REPLIES_PER_NUMBER_PER_DAY = "25";
    assert.equal(getMaxAiRepliesPerDay("demo-clinic"), 25);
    assert.equal(getMaxAiRepliesPerDay("raddak-sales"), 10, "raddak-sales uses its own stricter env var");
    process.env.MAX_AI_REPLIES_RADDAK_SALES_PER_DAY = "7";
    assert.equal(getMaxAiRepliesPerDay("raddak-sales"), 7);
  });
});

describe("Counter storage", () => {
  it("uses expiring Redis keys per tenant, and falls back to memory when Redis fails", async () => {
    process.env.KV_REST_API_URL = "https://redis.test";
    process.env.KV_REST_API_TOKEN = "t";
    try {
      const commands: unknown[][] = [];
      const redis: typeof fetch = async (_url, init) => {
        const command = JSON.parse(String(init?.body));
        commands.push(command);
        return new Response(JSON.stringify({ result: command[0] === "INCR" ? 7 : "OK" }), { status: 200 });
      };
      assert.equal(await addSpamStrike("0551112222", { fetchImpl: redis, storeSlug: "raddak-sales" }), 7);
      const key = `raddak:guard:spam:raddak-sales:${PHONE}`;
      assert.deepEqual(commands, [["SET", key, 0, "EX", GUARD_TTL_SECONDS, "NX"], ["INCR", key]]);

      const down: typeof fetch = async () => new Response("", { status: 500 });
      assert.equal(await addSpamStrike(PHONE, { fetchImpl: down }), 1);
      assert.equal(await addSpamStrike(PHONE, { fetchImpl: down }), 2);
    } finally {
      delete process.env.KV_REST_API_URL;
      delete process.env.KV_REST_API_TOKEN;
    }
  });
});

it("raddak-sales prompt refuses gibberish as a name", () => {
  const prompt = buildSystemPrompt(loadStore("raddak-sales"));
  for (const word of ["Good", "Amin", "Masalla", "Ok", "اسم دولة", "مرة واحدة فقط"]) assert.ok(prompt.includes(word), word);
});

describe("AI off-topic auto-pause tool (close_off_topic_conversation)", () => {
  it("blocks closing on the very first user turn, then closes cleanly on persistent turn 2+", async () => {
    let step = 0;
    const mockClient: GenAIClientLike = {
      models: {
        async generateContent({ contents }) {
          step += 1;
          const serialized = JSON.stringify(contents);
          // Turn 1: model tries to close immediately -> must be blocked by server guard
          if (step === 1) {
            return {
              functionCalls: [
                { name: "close_off_topic_conversation", args: { reason: "كلام غير واضح" } },
              ],
            };
          }
          if (step === 2) {
            assert.ok(serialized.includes("firstTurnBlocked"));
            return { text: "حياك الله 🌿 هذا الرقم مخصص لأصحاب الأنشطة التجارية. هل عندك نشاط تجاري؟" };
          }
          // Turn 2: user persists -> model calls close_off_topic_conversation -> allowed!
          if (step === 3) {
            return {
              functionCalls: [
                { name: "close_off_topic_conversation", args: { reason: "طلب توظيف / موضوع شخصي خارج النشاط" } },
              ],
            };
          }
          return { text: "هذا الرقم مخصص لاستفسارات الأنشطة التجارية فقط 🌿 حياك الله متى ما احتجت الخدمة." };
        },
      },
    };

    const turn1 = await runSalesAgent({
      storeSlug: "raddak-sales",
      sessionId: "ot-1",
      message: "أبغى وظيفة عندكم",
      client: mockClient,
    });
    assert.equal(turn1.closedOffTopic, undefined);
    assert.equal(turn1.handedOff, false);
    assert.equal(turn1.toolCalls[0]?.result.firstTurnBlocked, true);

    const turn2 = await runSalesAgent({
      storeSlug: "raddak-sales",
      sessionId: "ot-1",
      message: "ارسل لي رابط التوظيف بالله",
      client: mockClient,
    });
    assert.equal(turn2.closedOffTopic, true);
    assert.equal(turn2.offTopicReason, "طلب توظيف / موضوع شخصي خارج النشاط");
    assert.equal(turn2.handedOff, false);
    assert.ok(turn2.reply.includes("الأنشطة التجارية"));
  });

  it("never triggers off-topic close on legitimate price questions or human escalations", async () => {
    const escalationClient: GenAIClientLike = {
      models: {
        async generateContent() {
          if (tool) {
            const call = tool;
            tool = null;
            return { functionCalls: [call] };
          }
          return { text: "تم تحويل طلبك للفريق." };
        },
      },
    };

    const priceTurn = await runSalesAgent({
      storeSlug: "raddak-sales",
      sessionId: "legit-1",
      message: "كم السعر وعندكم تصميم مواقع؟",
      client: escalationClient,
    });
    assert.equal(priceTurn.closedOffTopic, undefined);
    assert.equal(priceTurn.handedOff, false);

    tool = {
      name: "escalate_to_human",
      args: { reason: "human_rep_request", customerSummary: "عميل يطلب التواصل مع موظف" },
    };
    const handoffTurn = await runSalesAgent({
      storeSlug: "raddak-sales",
      sessionId: "legit-1",
      message: "أبغى أكلم موظف",
      client: escalationClient,
    });
    assert.equal(handoffTurn.handedOff, true);
    assert.equal(handoffTurn.closedOffTopic, undefined);
  });

  it("webhook pauses thread silently on Telegram, logs 🚫 note, and skips Gemini afterwards until resumed", async () => {
    // Turn 1: normal clarification (no tool call)
    await say("أبغى وظيفة");
    assert.equal(geminiCalls, 1);
    assert.equal((await getInboxConversation(PHONE))?.aiPaused, false);

    whatsappSent = [];
    telegramSent = [];
    const reason = "طلب توظيف خارج الخدمة";
    tool = { name: "close_off_topic_conversation", args: { reason } };

    // Turn 2: persistent off-topic -> 2 model steps (tool call + closing reply), pauses with off_topic, logs 🚫 note, no Telegram spam
    const res = await say("طيب وش راتب الموظف؟");
    assert.equal(geminiCalls, 3);
    assert.equal(res.replies.length, 1);
    assert.equal(whatsappSent.length, 1);
    assert.equal(telegramSent.length, 0, "off-topic auto-close must keep Telegram clean");

    const conv = await getInboxConversation(PHONE);
    assert.equal(conv?.aiPaused, true);
    assert.equal(conv?.pausedReason, "off_topic");
    const msgs = await getInboxMessages(PHONE);
    assert.ok(
      msgs.some((m) => m.sender === "system" && m.text === buildOffTopicPausedNote(reason)),
      "expected 🚫 off-topic system note in /inbox"
    );

    // Turn 3: subsequent off-topic message costs 0 Gemini calls, 0 WhatsApp replies, and 0 Telegram alerts
    whatsappSent = [];
    await say("ههههه طيب كيف الجو");
    assert.equal(geminiCalls, 3);
    assert.equal(whatsappSent.length, 0);
    assert.equal(telegramSent.length, 0);

    // Manual resume works cleanly
    await updateInboxConversationState(PHONE, { aiPaused: false });
    await say("عندي متجر عطور وأبغى الاشتراك");
    assert.equal(geminiCalls, 4);
  });

  it("zero-token safety net auto-pauses on 3rd identical short non-business filler without calling Gemini", async () => {
    await say("Good");
    assert.equal(geminiCalls, 1);
    await say("good");
    assert.equal(geminiCalls, 2);

    whatsappSent = [];
    telegramSent = [];
    const pausedRes = await say("  GOOD ");
    assert.equal(geminiCalls, 2, "3rd identical filler must NOT call Gemini");
    assert.equal(pausedRes.replies.length, 0);
    assert.equal(whatsappSent.length, 0);
    assert.equal(telegramSent.length, 0);

    const conv = await getInboxConversation(PHONE);
    assert.equal(conv?.aiPaused, true);
    assert.equal(conv?.pausedReason, "off_topic");
    const msgs = await getInboxMessages(PHONE);
    assert.ok(
      msgs.some((m) => m.sender === "system" && m.text === buildOffTopicPausedNote(REPEATED_FILLER_REASON))
    );

    // Qualified business threads and client stores are 100% unaffected
    const qualifiedPhone = "966559998888";
    await say("عندي متجر عطور", SALES, qualifiedPhone);
    await say("تمام", SALES, qualifiedPhone);
    await say("تمام", SALES, qualifiedPhone);
    await say("تمام", SALES, qualifiedPhone);
    assert.equal((await getInboxConversation(qualifiedPhone))?.aiPaused, false);

    const clinicPhone = "966557776666";
    await say("ok", CLINIC, clinicPhone);
    await say("ok", CLINIC, clinicPhone);
    await say("ok", CLINIC, clinicPhone);
    assert.equal((await getInboxConversation(clinicPhone, { storeSlug: "demo-clinic" }))?.aiPaused, false);

    // Pure helper ignores phone numbers and long messages, and resets after a system/human boundary
    assert.equal(
      isRepeatedShortFillerAbuse("0551234567", [
        { sender: "customer", text: "0551234567" },
        { sender: "customer", text: "0551234567" },
      ]),
      false
    );
    assert.equal(
      isRepeatedShortFillerAbuse("good", [
        { sender: "customer", text: "good" },
        { sender: "customer", text: "good" },
        { sender: "system", text: "resumed" },
        { sender: "customer", text: "good" },
      ]),
      false
    );
  });

  it("enforces masculine self-reference and farewell-requires-tool rule in raddak-sales prompt", () => {
    const prompt = buildSystemPrompt(loadStore("raddak-sales", { bypassCache: true }));
    for (const expected of ["حاب أساعدك", "حابة", "المذكر", "نهارك سعيد", "قبل استدعاء أداة"]) {
      assert.ok(prompt.includes(expected), `raddak-sales prompt missing: ${expected}`);
    }
    const cfg = loadStore("raddak-sales", { bypassCache: true }).config;
    assert.ok(cfg.personaInstructions?.includes("المذكر"));
  });
});

describe("Web demo IP rate limiter (/api/chat)", () => {
  const postChat = (body: unknown, ip = "203.0.113.10") =>
    chatPOST(
      new NextRequest("http://localhost/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": `${ip}, 10.0.0.1`,
        },
        body: typeof body === "string" ? body : JSON.stringify(body),
      })
    );

  it("does not count invalid JSON, empty/oversized messages, reset, or unknown store slugs", async () => {
    process.env.DEMO_BURST_LIMIT_PER_MIN = "1";
    process.env.DEMO_DAILY_LIMIT_PER_IP = "1";
    delete process.env.GEMINI_API_KEY;

    assert.equal((await postChat("{bad json")).status, 400);
    assert.equal((await postChat({ storeSlug: "raddak-sales", sessionId: "s1", message: "   " })).status, 400);
    assert.equal(
      (await postChat({ storeSlug: "raddak-sales", sessionId: "s1", message: "ا".repeat(900) })).status,
      400
    );
    assert.equal(
      (await postChat({ storeSlug: "raddak-sales", sessionId: "s1", action: "reset" })).status,
      200
    );
    assert.equal(
      (await postChat({ storeSlug: "nonexistent-store", sessionId: "s1", message: "مرحبا" })).status,
      404
    );

    // First legitimate request still succeeds because none of the above consumed quota
    const okRes = await postChat({ storeSlug: "raddak-sales", sessionId: "s1", message: "مرحبا" });
    assert.equal(okRes.status, 200);

    // Second legitimate request breaches burst limit -> HTTP 429 + Arabic message + Retry-After
    const blockedRes = await postChat({ storeSlug: "raddak-sales", sessionId: "s1", message: "كم السعر؟" });
    assert.equal(blockedRes.status, 429);
    assert.ok(Number(blockedRes.headers.get("retry-after")) >= 1);
    const blockedJson = (await blockedRes.json()) as { error: string; message: string };
    assert.equal(blockedJson.error, "rate_limited");
    assert.equal(blockedJson.message, DEMO_RATE_LIMITED_MESSAGE);

    // Different IP is completely isolated
    const otherIpRes = await postChat(
      { storeSlug: "raddak-sales", sessionId: "s2", message: "مرحبا" },
      "198.51.100.42"
    );
    assert.equal(otherIpRes.status, 200);
  });

  it("enforces daily limit independently after the burst window resets", async () => {
    process.env.DEMO_BURST_LIMIT_PER_MIN = "2";
    process.env.DEMO_DAILY_LIMIT_PER_IP = "3";
    const mkHeaders = () => new Headers({ "x-real-ip": "192.0.2.55" });

    assert.equal((await checkDemoRateLimit(mkHeaders(), { nowMs: 1_000 })).allowed, true);
    assert.equal((await checkDemoRateLimit(mkHeaders(), { nowMs: 2_000 })).allowed, true);
    const burst = await checkDemoRateLimit(mkHeaders(), { nowMs: 3_000 });
    assert.equal(burst.allowed, false);
    assert.equal(burst.reason, "burst");
    assert.ok(burst.retryAfterSeconds > 0 && burst.retryAfterSeconds <= 60);

    // 61s later: burst window expired, 1 daily slot left
    assert.equal((await checkDemoRateLimit(mkHeaders(), { nowMs: 65_000 })).allowed, true);
    const daily = await checkDemoRateLimit(mkHeaders(), { nowMs: 66_000 });
    assert.equal(daily.allowed, false);
    assert.equal(daily.reason, "daily");
    assert.ok(daily.retryAfterSeconds > 60);
  });

  it("uses hashed Upstash Redis keys and falls back to memory on Redis outage", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://redis.test";
    process.env.UPSTASH_REDIS_REST_TOKEN = "t";
    process.env.DEMO_BURST_LIMIT_PER_MIN = "2";
    process.env.DEMO_DAILY_LIMIT_PER_IP = "20";
    try {
      const commands: unknown[][] = [];
      const mockRedis: typeof fetch = async (_url, init) => {
        const cmd = JSON.parse(String(init?.body));
        commands.push(cmd);
        if (cmd[0] === "INCR") return new Response(JSON.stringify({ result: 3 }), { status: 200 });
        if (cmd[0] === "TTL") return new Response(JSON.stringify({ result: 42 }), { status: 200 });
        return new Response(JSON.stringify({ result: "OK" }), { status: 200 });
      };
      const rawIp = "203.0.113.99";
      const res = await checkDemoRateLimit(new Headers({ "x-forwarded-for": rawIp }), {
        fetchImpl: mockRedis,
      });
      assert.equal(res.allowed, false);
      assert.equal(res.reason, "burst");
      assert.equal(res.retryAfterSeconds, 42);
      const serialized = JSON.stringify(commands);
      assert.ok(serialized.includes("raddak:demo:rl:burst:"));
      assert.equal(serialized.includes(rawIp), false, "raw visitor IP must not appear in Redis keys");

      const downRedis: typeof fetch = async () => new Response("", { status: 500 });
      const fallback1 = await checkDemoRateLimit(new Headers({ "x-forwarded-for": rawIp }), {
        fetchImpl: downRedis,
      });
      assert.equal(fallback1.allowed, true);
    } finally {
      delete process.env.UPSTASH_REDIS_REST_URL;
      delete process.env.UPSTASH_REDIS_REST_TOKEN;
    }
  });
});
