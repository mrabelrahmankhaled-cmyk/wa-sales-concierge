/** Zero-token guard: social-link spam strikes and the daily AI-reply cap per number. */
import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";
import {
  addSpamStrike,
  buildDailyCapReply,
  DAILY_CAP_NOTE,
  getMaxAiRepliesPerDay,
  GUARD_TTL_SECONDS,
  isSocialLinkSpam,
  SPAM_FIRST_REPLY,
  SPAM_PAUSED_NOTE,
} from "../src/lib/abuseGuard";
import { buildSystemPrompt, clearSessionHistory, resetModelCooldowns, type GenAIClientLike } from "../src/lib/agent";
import { getInboxConversation, getInboxMessages, updateInboxConversationState } from "../src/lib/inbox-store";
import { loadStore } from "../src/lib/store";
import { handleWhatsAppWebhookPost, resetWebhookDeduplication } from "../src/lib/whatsapp-webhook";

const SALES = "555111222333";
const CLINIC = "111110009";
const PHONE = "966551112222";
const SPAM = "https://www.facebook.com/share/r/1AbCdEfGh/?mibextid=wwXIfr";

const savedEnv = { ...process.env };
for (const key of Object.keys(process.env)) {
  if (/^(WA_|WHATSAPP_|TELEGRAM_|UPSTASH_|KV_|BOOKING_|RESEND_|GEMINI_|MAX_AI_|DEFAULT_STORE)/.test(key)) delete process.env[key];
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
  clearSessionHistory();
  resetModelCooldowns();
  delete process.env.MAX_AI_REPLIES_PER_NUMBER_PER_DAY;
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
    process.env.MAX_AI_REPLIES_PER_NUMBER_PER_DAY = "3";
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

  it("defaults to 20 and ignores invalid values", () => {
    for (const raw of [undefined, "", "0", "-5", "abc"]) {
      if (raw === undefined) delete process.env.MAX_AI_REPLIES_PER_NUMBER_PER_DAY;
      else process.env.MAX_AI_REPLIES_PER_NUMBER_PER_DAY = raw;
      assert.equal(getMaxAiRepliesPerDay(), 20);
    }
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
