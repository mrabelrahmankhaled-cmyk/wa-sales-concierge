import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, beforeEach } from "node:test";
import { NextRequest } from "next/server";
import {
  escalateToHuman,
  getProductByCode,
  getStorePolicy,
  isClinicStore,
  listStoreSlugs,
  loadStore,
  searchProducts,
  StoreNotFoundError,
} from "../src/lib/store";
import {
  buildPoliteFallbackReply,
  buildSystemPrompt,
  clearSessionHistory,
  getToolDeclarationsForStore,
  getCandidateModelsForTurn,
  getModelCooldownExpiry,
  getSessionTurns,
  MAX_SESSION_TURNS,
  MODEL_COOLDOWN_MS,
  resetModelCooldowns,
  runSalesAgent,
  sanitizeCatalogUrlsInReply,
  SESSION_TTL_MS,
  type GenAIClientLike,
} from "../src/lib/agent";
import {
  extractWhatsAppMessages,
  handleWhatsAppWebhookPost,
  resetWebhookDeduplication,
} from "../src/lib/whatsapp-webhook";
import { GET as webhookGET } from "../src/app/api/webhook/whatsapp/route";
import {
  importFromUrl,
  parseProductPageHtml,
  parseSitemapXml,
} from "../scripts/import-store.mjs";
import {
  captureBookingRequest,
  resolveArabicRelativeDay,
  validateSaudiMobile,
} from "../src/lib/clinic";
import {
  CatalogSchema,
  ClinicCatalogSchema,
  StoreConfigSchema,
  type Product,
} from "../src/lib/types";

describe("1. Multi-Store Loader & Zero-Hallucination Tool Functions", () => {
  it("loads and validates demo-jewelry config and 10 realistic catalog items", () => {
    const store = loadStore("demo-jewelry", { bypassCache: true });
    assert.equal(store.config.slug, "demo-jewelry");
    assert.equal(store.config.currency, "SAR");
    assert.equal(store.catalog.length, 10);

    const outOfStockItems = store.catalog.filter((p) => !p.inStock);
    assert.ok(outOfStockItems.length >= 2, "Expected at least 2 out-of-stock products");

    for (const item of store.catalog) {
      assert.ok(item.price >= 450 && item.price <= 3200, `Price out of range: ${item.price}`);
    }
  });

  it("rejects invalid or non-existent store slugs safely", () => {
    assert.throws(() => loadStore("../outside"), StoreNotFoundError);
    assert.throws(() => loadStore("non-existent-store"), StoreNotFoundError);
  });

  it("get_product_by_code is case-insensitive and handles missing codes", () => {
    const store = loadStore("demo-jewelry");

    const upper = getProductByCode(store, { code: "B039" });
    const lower = getProductByCode(store, { code: "b039" });
    assert.equal(upper.found, true);
    assert.equal(lower.found, true);
    assert.equal((lower.product as Product).code, "B039");
    assert.equal((lower.product as Product).price, 1290);
    assert.equal((lower.product as Product).inStock, true);

    const missing = getProductByCode(store, { code: "Z999" });
    assert.equal(missing.found, false);
  });

  it("search_products supports Arabic queries, karat filtering, maxPrice, and inStockOnly", () => {
    const store = loadStore("demo-jewelry");

    const rings21Under1500 = searchProducts(store, {
      query: "خواتم عيار 21",
      maxPrice: 1500,
      inStockOnly: true,
    });

    const products = rings21Under1500.products as Product[];
    assert.ok(products.length >= 2, "Should find 21K rings under 1500 SAR");
    for (const p of products) {
      assert.equal(p.inStock, true);
      assert.equal(p.karat, "21K");
      assert.ok(p.price <= 1500);
      assert.ok(p.category.includes("خواتم"));
    }

    const allNecklacesInStock = searchProducts(store, {
      category: "عقود",
      inStockOnly: true,
    });
    const necklaceCodes = (allNecklacesInStock.products as Product[]).map((p) => p.code);
    assert.ok(!necklaceCodes.includes("N219"), "Out-of-stock N219 must be excluded");
  });

  it("get_store_policy returns accurate shipping, installments (Tabby/Tamara), returns, and working hours", () => {
    const store = loadStore("demo-jewelry");

    const installments = getStorePolicy(store, { topic: "installments" });
    assert.equal(installments.topic, "installments");
    assert.ok(JSON.stringify(installments.installments).includes("Tabby"));
    assert.ok(JSON.stringify(installments.installments).includes("Tamara"));

    const shipping = getStorePolicy(store, { topic: "shipping" });
    assert.equal(shipping.topic, "shipping");
    assert.equal(shipping.shippingPolicy, store.config.shippingPolicy);

    const hours = getStorePolicy(store, { topic: "working_hours" });
    assert.equal(hours.workingHours, store.config.workingHours);
  });
});

describe("2. Out-of-Stock Detection & Human Escalation Tool Output", () => {
  it("flags out-of-stock products clearly in get_product_by_code", () => {
    const store = loadStore("demo-jewelry");
    const outOfStockLookup = getProductByCode(store, { code: "B042" });

    assert.equal(outOfStockLookup.found, true);
    assert.equal((outOfStockLookup.product as Product).inStock, false);
    assert.ok(String(outOfStockLookup.stockNote).includes("غير متوفرة"));
  });

  it("escalate_to_human returns structured handoff payload with store phone & summary", () => {
    const store = loadStore("demo-jewelry");
    const escalation = escalateToHuman(store, {
      reason: "custom_sizing_and_discount",
      customerSummary: "العميل يطلب تفصيل مقاس خاص مع خصم إضافي على الخاتم",
    });

    assert.equal(escalation.escalated, true);
    assert.equal(escalation.humanHandoffPhone, store.config.humanHandoffPhone);
    assert.equal(escalation.reason, "custom_sizing_and_discount");
  });
});

describe("3. Meta WhatsApp Cloud API Webhook (GET Verification & POST Deduplication)", () => {
  beforeEach(() => {
    resetWebhookDeduplication();
    clearSessionHistory();
    resetModelCooldowns();
    process.env.WHATSAPP_VERIFY_TOKEN = "test_secret_verify_token";
    process.env.WHATSAPP_ACCESS_TOKEN = "test_meta_access_token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "9988776655";
    process.env.DEFAULT_STORE_SLUG = "demo-jewelry";
  });

  it("GET /api/webhook/whatsapp returns 200 challenge on valid token and 403 on mismatch", async () => {
    const validReq = new NextRequest(
      "http://localhost:3000/api/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=test_secret_verify_token&hub.challenge=123456789"
    );
    const validRes = await webhookGET(validReq);
    assert.equal(validRes.status, 200);
    assert.equal(await validRes.text(), "123456789");

    const invalidReq = new NextRequest(
      "http://localhost:3000/api/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=wrong_token&hub.challenge=123456789"
    );
    const invalidRes = await webhookGET(invalidReq);
    assert.equal(invalidRes.status, 403);
  });

  it("extracts Meta webhook messages, suppresses duplicate message.id retries, and sends Graph API reply", async () => {
    const sampleMetaPayload = {
      object: "whatsapp_business_account",
      entry: [
        {
          id: "WABA_ID",
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: { phone_number_id: "9988776655" },
                messages: [
                  {
                    from: "966501112233",
                    id: "wamid.HBgMOTY2NTAxMTEyMjMzFQIAEhggAA==",
                    timestamp: "1710000000",
                    type: "text",
                    text: { body: "بكم قطعة B039؟" },
                  },
                ],
              },
            },
          ],
        },
      ],
    };

    const extracted = extractWhatsAppMessages(sampleMetaPayload);
    assert.equal(extracted.length, 1);
    assert.equal(extracted[0].from, "966501112233");
    assert.equal(extracted[0].textBody, "بكم قطعة B039؟");

    let callIndex = 0;
    const mockAiClient: GenAIClientLike = {
      models: {
        async generateContent() {
          callIndex += 1;
          if (callIndex === 1) {
            return {
              functionCalls: [{ id: "c1", name: "get_product_by_code", args: { code: "B039" } }],
            };
          }
          return {
            text: "يا هلا بك! قطعة *B039* متوفرة بسعر *1290 ريال*: https://salla.sa/ruwaa-jewelry/bracelet-b039",
          };
        },
      },
    };

    const outboundCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      outboundCalls.push({
        url: String(input),
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      return new Response(JSON.stringify({ messages: [{ id: "out_1" }] }), { status: 200 });
    };

    const firstRun = await handleWhatsAppWebhookPost(sampleMetaPayload, {
      aiClient: mockAiClient,
      fetchImpl: mockFetch,
    });
    assert.equal(firstRun.processed, 1);
    assert.equal(firstRun.duplicatesIgnored, 0);
    assert.equal(outboundCalls.length, 1);
    assert.equal(
      outboundCalls[0].url,
      "https://graph.facebook.com/v21.0/9988776655/messages"
    );
    assert.equal(outboundCalls[0].body.to, "966501112233");

    const retryRun = await handleWhatsAppWebhookPost(sampleMetaPayload, {
      aiClient: mockAiClient,
      fetchImpl: mockFetch,
    });
    assert.equal(retryRun.processed, 0);
    assert.equal(retryRun.duplicatesIgnored, 1);
    assert.equal(outboundCalls.length, 1, "Duplicate message.id must not re-send Graph API reply");
  });

  it("handles non-text WhatsApp messages (e.g., audio/image) gracefully", async () => {
    const imagePayload = {
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              value: {
                messages: [
                  {
                    from: "966509998877",
                    id: "wamid.IMAGE_MSG_1",
                    type: "image",
                  },
                ],
              },
            },
          ],
        },
      ],
    };

    const sentBodies: string[] = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}"));
      sentBodies.push(parsed.text?.body ?? "");
      return new Response("{}", { status: 200 });
    };

    const res = await handleWhatsAppWebhookPost(imagePayload, { fetchImpl: mockFetch });
    assert.equal(res.processed, 1);
    assert.equal(sentBodies.length, 1);
    assert.ok(sentBodies[0].includes("الرسائل النصية"));
  });
});

describe("4. Agent Tool-Loop Execution, Multi-Model Failover & Session Memory", () => {
  beforeEach(() => {
    clearSessionHistory();
    resetModelCooldowns();
    delete process.env.GEMINI_MODEL;
    delete process.env.GEMINI_FALLBACK_MODELS;
    delete process.env.GEMINI_CALL_TIMEOUT_MS;
  });

  it("executes multi-step tool loop for out-of-stock item -> alternative search -> reply", async () => {
    let turnStep = 0;
    const mockClient: GenAIClientLike = {
      models: {
        async generateContent({ contents, config }) {
          assert.deepEqual(
            (config as Record<string, unknown>)?.thinkingConfig,
            { thinkingBudget: 0 },
            "Should pass thinkingConfig: { thinkingBudget: 0 } by default"
          );
          turnStep += 1;
          if (turnStep === 1) {
            return {
              functionCalls: [{ id: "tc_1", name: "get_product_by_code", args: { code: "B042" } }],
            };
          }
          if (turnStep === 2) {
            const lastMsg = contents[contents.length - 1];
            const fnResp = lastMsg.parts?.[0]?.functionResponse?.response as Record<
              string,
              unknown
            >;
            assert.equal((fnResp.product as Product).inStock, false);

            return {
              functionCalls: [
                {
                  id: "tc_2",
                  name: "search_products",
                  args: { category: "أساور", inStockOnly: true },
                },
              ],
            };
          }
          return {
            text: "حياك الله! سوار *B042* غير متوفر حالياً، لكن نرشح لك سوار *B039* المتوفر بسعر *1290 ريال*: https://salla.sa/ruwaa-jewelry/bracelet-b039",
          };
        },
      },
    };

    const result = await runSalesAgent({
      storeSlug: "demo-jewelry",
      sessionId: "sim-1",
      message: "بكم قطعة B042 وهل متوفرة؟",
      client: mockClient,
    });

    assert.equal(result.handedOff, false);
    assert.equal(result.modelUsed, "gemini-3.5-flash-lite");
    assert.equal(result.toolCalls.length, 2);
    assert.equal(result.toolCalls[0].name, "get_product_by_code");
    assert.equal(result.toolCalls[1].name, "search_products");
    assert.ok(result.reply.includes("https://salla.sa/ruwaa-jewelry/bracelet-b039"));
  });

  it("immediately fails over on 503 UNAVAILABLE, places primary model in 5-minute cooldown, and skips it on next turn", async () => {
    const t0 = 1_750_000_000_000;
    const attemptedModels: string[] = [];

    const mockClient: GenAIClientLike = {
      models: {
        async generateContent({ model }) {
          attemptedModels.push(model);
          if (model === "gemini-3.5-flash-lite") {
            const err = Object.assign(
              new Error('{"error":{"code":503,"message":"The model is overloaded.","status":"UNAVAILABLE"}}'),
              { status: 503 }
            );
            throw err;
          }
          return {
            text: `رد سريع من النموذج البديل *${model}*`,
          };
        },
      },
    };

    assert.equal(MODEL_COOLDOWN_MS, 300_000, "Cooldown duration must be 5 minutes (300000 ms)");

    // Turn 1 at t0: tries gemini-3.5-flash-lite -> 503 -> immediately fails over to gemini-3.1-flash-lite
    const turn1 = await runSalesAgent({
      storeSlug: "demo-jewelry",
      sessionId: "failover-sess",
      message: "السلام عليكم",
      client: mockClient,
      now: t0,
    });

    assert.equal(turn1.modelUsed, "gemini-3.1-flash-lite");
    assert.deepEqual(attemptedModels, ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]);
    assert.equal(
      getModelCooldownExpiry("gemini-3.5-flash-lite", t0 + 120_000),
      t0 + MODEL_COOLDOWN_MS
    );

    // Turn 2 at t0 + 2 minutes (still within 5-minute cooldown): skips gemini-3.5-flash-lite completely!
    attemptedModels.length = 0;
    const turn2 = await runSalesAgent({
      storeSlug: "demo-jewelry",
      sessionId: "failover-sess",
      message: "شكراً لكم",
      client: mockClient,
      now: t0 + 120_000,
    });

    assert.equal(turn2.modelUsed, "gemini-3.1-flash-lite");
    assert.deepEqual(
      attemptedModels,
      ["gemini-3.1-flash-lite"],
      "Cooling-down model must be skipped during 5-minute cooldown window"
    );

    // After 5-minute cooldown expires, gemini-3.5-flash-lite is eligible again
    const candidatesAfterExpiry = getCandidateModelsForTurn(t0 + MODEL_COOLDOWN_MS + 1);
    assert.equal(candidatesAfterExpiry[0], "gemini-3.5-flash-lite");
  });

  it("aborts a hanging primary model on GEMINI_CALL_TIMEOUT_MS, marks 5m cooldown, and fails over quickly", async () => {
    process.env.GEMINI_CALL_TIMEOUT_MS = "45";
    const t0 = 1_760_000_000_000;
    const attemptedModels: string[] = [];
    let abortSignalFired = false;

    const hangingThenFastClient: GenAIClientLike = {
      models: {
        async generateContent({ model, config }) {
          attemptedModels.push(model);
          if (model === "gemini-3.5-flash-lite") {
            const signal = (config as { abortSignal?: AbortSignal } | undefined)?.abortSignal;
            return await new Promise((_resolve, reject) => {
              signal?.addEventListener("abort", () => {
                abortSignalFired = true;
                reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
              });
            });
          }
          return {
            text: "تم الرد فوراً من النموذج الثاني بدون تعليق!",
          };
        },
      },
    };

    const startWall = Date.now();
    const res = await runSalesAgent({
      storeSlug: "demo-jewelry",
      sessionId: "timeout-sess",
      message: "هل المحل مفتوح؟",
      client: hangingThenFastClient,
      now: t0,
    });
    const elapsedMs = Date.now() - startWall;

    assert.equal(res.modelUsed, "gemini-3.1-flash-lite");
    assert.equal(abortSignalFired, true, "AbortSignal should fire when per-call timeout expires");
    assert.deepEqual(attemptedModels, ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]);
    assert.ok(elapsedMs < 1000, `Expected fast failover under 1000ms, took ${elapsedMs}ms`);
    assert.equal(
      getModelCooldownExpiry("gemini-3.5-flash-lite", t0 + 60_000),
      t0 + MODEL_COOLDOWN_MS,
      "Timed-out model should be placed in 5-minute cooldown"
    );
  });

  it("retries once without thinkingConfig if a model rejects thinkingConfig with HTTP 400", async () => {
    const configsSeen: Array<Record<string, unknown>> = [];
    const mockClient: GenAIClientLike = {
      models: {
        async generateContent({ config }) {
          const cfg = (config ?? {}) as Record<string, unknown>;
          configsSeen.push(cfg);
          if (cfg.thinkingConfig) {
            throw Object.assign(
              new Error('{"error":{"code":400,"status":"INVALID_ARGUMENT","message":"thinkingConfig is not supported for this model"}}'),
              { status: 400 }
            );
          }
          return { text: "تم الرد بنجاح بعد إعادة المحاولة بدون thinkingConfig" };
        },
      },
    };

    const res = await runSalesAgent({
      storeSlug: "demo-jewelry",
      sessionId: "no-thinking-support",
      message: "مرحبا",
      client: mockClient,
    });

    assert.equal(res.modelUsed, "gemini-3.5-flash-lite");
    assert.equal(configsSeen.length, 2);
    assert.deepEqual(configsSeen[0].thinkingConfig, { thinkingBudget: 0 });
    assert.equal(configsSeen[1].thinkingConfig, undefined);
  });

  it("picks the model with earliest expiring cooldown when ALL models are in cooldown", async () => {
    process.env.GEMINI_MODEL = "gemini-3.7-flash";
    process.env.GEMINI_FALLBACK_MODELS = "gemini-3.6-flash";

    const failOnceClient: GenAIClientLike = {
      models: {
        async generateContent() {
          throw Object.assign(new Error("503 UNAVAILABLE"), { status: 503 });
        },
      },
    };

    // Put gemini-3.7-flash into cooldown at t=1000, and gemini-3.6-flash at t=5000
    resetModelCooldowns();
    try {
      await failOnceClient.models.generateContent({ model: "noop", contents: [] });
    } catch {
      // ignore
    }
    await runSalesAgent({
      storeSlug: "demo-jewelry",
      sessionId: "earliest-cd",
      message: "اختبار",
      client: {
        models: {
          async generateContent({ model }) {
            if (model === "gemini-3.7-flash") {
              throw Object.assign(new Error("503 UNAVAILABLE"), { status: 503 });
            }
            return { text: "ok" };
          },
        },
      },
      now: 1_000,
    });
    // Now put gemini-3.6-flash into cooldown at t=5000 (expires at 65000, whereas 3.7 expires at 61000)
    await runSalesAgent({
      storeSlug: "demo-jewelry",
      sessionId: "earliest-cd",
      message: "اختبار 2",
      client: failOnceClient,
      now: 5_000,
    });

    // At t=10000 both are in cooldown; earliest expiring is gemini-3.7-flash (61000 < 65000)
    assert.deepEqual(getCandidateModelsForTurn(10_000), ["gemini-3.7-flash"]);
  });

  it("never leaks raw JSON errors to the customer bubble when all models fail", async () => {
    process.env.GEMINI_MODEL = "gemini-3.7-flash";
    process.env.GEMINI_FALLBACK_MODELS = "gemini-3.6-flash";

    const failingClient: GenAIClientLike = {
      models: {
        async generateContent() {
          throw new Error('{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"Quota exceeded"}}');
        },
      },
    };

    const res = await runSalesAgent({
      storeSlug: "demo-jewelry",
      sessionId: "all-down",
      message: "بكم B039؟",
      client: failingClient,
    });

    assert.ok(!res.reply.includes("RESOURCE_EXHAUSTED"), "Customer bubble must not contain raw JSON error");
    assert.ok(res.reply.includes("+966550123456"), "Fallback reply should politely offer handoff phone");
    assert.ok(res.debugError?.includes("RESOURCE_EXHAUSTED"), "Developer Inspector should receive debugError");
  });

  it("sets handedOff: true when escalate_to_human tool is invoked", async () => {
    let step = 0;
    const mockClient: GenAIClientLike = {
      models: {
        async generateContent() {
          step += 1;
          if (step === 1) {
            return {
              functionCalls: [
                {
                  id: "esc_1",
                  name: "escalate_to_human",
                  args: {
                    reason: "custom_size_and_discount",
                    customerSummary: "العميل يطلب تفصيل مقاس خاص وخصم",
                  },
                },
              ],
            };
          }
          return {
            text: "أبشر بعزك! تم تحويل طلبك لمستشار المبيعات المختص للتفصيل الخاص على الرقم +966550123456.",
          };
        },
      },
    };

    const result = await runSalesAgent({
      storeSlug: "demo-jewelry",
      sessionId: "sim-handoff",
      message: "أبغى تفصيل مقاس خاص وخصم",
      client: mockClient,
    });

    assert.equal(result.handedOff, true);
    assert.equal(result.toolCalls.length, 1);
    assert.equal(result.toolCalls[0].name, "escalate_to_human");
  });

  it("enforces 12-turn cap and 30-minute TTL on in-memory session history", async () => {
    const baseTime = 1_700_000_000_000;
    const mockClient: GenAIClientLike = {
      models: {
        async generateContent() {
          return { text: "رد تجريبي" };
        },
      },
    };

    for (let i = 1; i <= 15; i++) {
      await runSalesAgent({
        storeSlug: "demo-jewelry",
        sessionId: "ttl-session",
        message: `رسالة رقم ${i}`,
        client: mockClient,
        now: baseTime + i * 1000,
      });
    }

    const activeTurns = getSessionTurns("demo-jewelry", "ttl-session", baseTime + 20_000);
    assert.equal(activeTurns.length, MAX_SESSION_TURNS);
    assert.equal(activeTurns[0].userText, "رسالة رقم 4");
    assert.equal(activeTurns[11].userText, "رسالة رقم 15");

    const expiredTurns = getSessionTurns(
      "demo-jewelry",
      "ttl-session",
      baseTime + 20_000 + SESSION_TTL_MS + 1000
    );
    assert.equal(expiredTurns.length, 0);
  });
});

describe("5. Store Importer CLI (CSV, Sitemap XML & Schema.org JSON-LD Product Parsing)", () => {
  it("extracts Salla & Zid product URLs and nested product sitemaps from sitemap.xml", () => {
    const sampleIndexXml = `<?xml version="1.0" encoding="UTF-8"?>
      <sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
        <sitemap><loc>https://gold-demo.sa/sitemap_pages.xml</loc></sitemap>
        <sitemap><loc>https://gold-demo.sa/sitemap_products.xml</loc></sitemap>
      </sitemapindex>`;

    const indexParsed = parseSitemapXml(sampleIndexXml, "https://gold-demo.sa");
    assert.deepEqual(indexParsed.nestedProductSitemaps, [
      "https://gold-demo.sa/sitemap_products.xml",
    ]);

    const sampleProductSitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
      <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
        <url><loc>https://gold-demo.sa/</loc></url>
        <url><loc>https://gold-demo.sa/pages/privacy</loc></url>
        <url><loc>https://gold-demo.sa/gold-bracelet-b039/p19283746</loc></url>
        <url><loc>https://gold-demo.sa/products/21k-bahraini-ring-r112</loc></url>
      </urlset>`;

    const urlsetParsed = parseSitemapXml(sampleProductSitemapXml, "https://gold-demo.sa");
    assert.deepEqual(urlsetParsed.productUrls, [
      "https://gold-demo.sa/gold-bracelet-b039/p19283746",
      "https://gold-demo.sa/products/21k-bahraini-ring-r112",
    ]);
  });

  it("parses Schema.org JSON-LD Product, extracts [B039] code, karat, weight, and stock status", () => {
    const productHtml = `<!doctype html>
      <html lang="ar">
      <head>
        <script type="application/ld+json">
          {
            "@context": "https://schema.org/",
            "@type": "Product",
            "name": "سوار ذهب إيطالي عيار 18 وزن 3.45 جرام [B039]",
            "description": "سوار ناعم عيار 18 مناسب للهدايا",
            "category": "أساور ذهب",
            "offers": {
              "@type": "Offer",
              "priceCurrency": "SAR",
              "price": "1290.00",
              "availability": "https://schema.org/InStock"
            }
          }
        </script>
      </head>
      <body><h1>سوار ذهب [B039]</h1></body>
      </html>`;

    const parsed = parseProductPageHtml(
      productHtml,
      "https://gold-demo.sa/gold-bracelet/p19283746",
      1
    );
    assert.ok(parsed);
    assert.equal(parsed.code, "B039");
    assert.equal(parsed.price, 1290);
    assert.equal(parsed.inStock, true);
    assert.equal(parsed.karat, "18K");
    assert.equal(parsed.weightGrams, 3.45);
  });

  it("prioritizes short alphanumeric title code [R039] over 10-digit numeric Salla JSON-LD sku", () => {
    const sallaProductHtml = `<!doctype html>
      <html lang="ar">
      <head>
        <script type="application/ld+json">
          {
            "@context": "https://schema.org/",
            "@type": "Product",
            "sku": "1928559766",
            "name": "[R039] خاتم من الفضة لون روز قولد",
            "offers": {
              "@type": "Offer",
              "price": "85",
              "availability": "https://schema.org/InStock"
            }
          }
        </script>
      </head>
      <body><h1>[R039] خاتم من الفضة لون روز قولد</h1></body>
      </html>`;

    const parsed = parseProductPageHtml(
      sallaProductHtml,
      "https://emerald-jw.com/r039-خاتم-من-الفضة-لون-روز-قولد/p1928559766",
      1
    );
    assert.ok(parsed);
    assert.equal(parsed.code, "R039");

    const emeraldStore = loadStore("emerald-jw", { bypassCache: true });
    assert.equal(emeraldStore.catalog[0].code, "R039");
    assert.equal(emeraldStore.catalog[0].inStock, true);
  });

  it("falls back to sitemap.xml when Salla/Zid homepage renders 0 client-side products", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === "https://client-salla.sa/") {
        return new Response(
          `<html>
            <head><meta property="og:site_name" content="مجوهرات الأصالة" /></head>
            <body>
              <footer>شحن مجاني للطلبات فوق 999 ريال عبر سمسا • متوفر تابي وتمارا • واتساب: <a href="https://wa.me/966551234567">تواصل</a></footer>
              <div id="salla-client-grid"></div>
            </body>
          </html>`,
          { status: 200 }
        );
      }
      if (url === "https://client-salla.sa/sitemap.xml") {
        return new Response(
          `<?xml version="1.0" encoding="UTF-8"?>
           <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
             <url><loc>https://client-salla.sa/ring-r201/p55443322</loc></url>
           </urlset>`,
          { status: 200 }
        );
      }
      if (url === "https://client-salla.sa/ring-r201/p55443322") {
        return new Response(
          `<html><head>
            <script type="application/ld+json">
              {"@type":"Product","sku":"R201","name":"خاتم ذهب عيار 21","offers":{"price":"1420","availability":"https://schema.org/OutOfStock"}}
            </script>
          </head><body></body></html>`,
          { status: 200 }
        );
      }
      return new Response("Not found", { status: 404 });
    };

    const imported = await importFromUrl("https://client-salla.sa/", {
      limit: 5,
      fetchImpl: mockFetch,
    });

    assert.equal(imported.metadata?.detectedStoreName, "مجوهرات الأصالة");
    assert.equal(imported.metadata?.detectedPhone, "+966551234567");
    assert.deepEqual(imported.metadata?.installments.providers, ["Tabby", "Tamara"]);
    assert.equal(imported.products.length, 1);
    assert.equal(imported.products[0].code, "R201");
    assert.equal(imported.products[0].price, 1420);
    assert.equal(imported.products[0].inStock, false);
  });

  it("scaffolds a valid multi-store folder from a local CSV and passes Zod validation", () => {
    const tmpCsv = path.join(os.tmpdir(), `sample-store-${Date.now()}.csv`);
    const testSlug = "tmp-csv-jewelry-test";
    const targetStoreDir = path.join(process.cwd(), "src", "stores", testSlug);

    const csvContent = [
      "code,name,category,karat,weightGrams,price,inStock,url,description",
      'K901,"خاتم ذهب عيار 21 كلاسيك","خواتم",21K,2.8,1190,true,https://example.sa/p/k901,"خاتم ذهب صافي عيار 21"',
      'K902,"عقد ذهب عيار 18 ناعم","عقود",18K,3.1,1050,false,https://example.sa/p/k902,"عقد ناعم للهدايا"',
    ].join("\n");

    fs.writeFileSync(tmpCsv, csvContent, "utf-8");

    try {
      execFileSync(
        process.execPath,
        ["scripts/import-store.mjs", tmpCsv, "--slug", testSlug, "--name", "متجر اختبار"],
        { cwd: process.cwd(), stdio: "pipe" }
      );

      const loaded = loadStore(testSlug, { bypassCache: true });
      assert.equal(loaded.config.storeName, "متجر اختبار");
      assert.equal(loaded.catalog.length, 2);
      assert.equal(loaded.catalog[0].code, "K901");
      assert.equal(loaded.catalog[1].inStock, false);
    } finally {
      fs.rmSync(tmpCsv, { force: true });
      fs.rmSync(targetStoreDir, { recursive: true, force: true });
    }
  });
});

describe("6. Darlena Tenant (Winter Jalabiyas, Cloche Abayas, <=199 SAR & Riyadh Delivery)", () => {
  it("loads darlena store, includes all required product URLs, and matches winter jalabiyas & cloche abayas", () => {
    const darlena = loadStore("darlena", { bypassCache: true });
    assert.equal(darlena.config.slug, "darlena");
    assert.equal(darlena.config.humanHandoffPhone, "+966597818555");
    assert.ok(darlena.config.personaInstructions?.includes("أبشري"));

    const urls = darlena.catalog.map((p) => p.url);
    assert.ok(
      urls.includes(
        "https://darlena.com/%D8%AC%D9%84%D8%A7%D8%A8%D9%8A%D8%A9-%D8%B4%D8%AA%D9%88%D9%8A%D8%A9-%D8%B4%D8%A7%D9%85%D9%88%D8%A7%D9%87-%D9%85%D8%B9-%D9%83%D8%B4%D9%85%D9%8A%D8%B1%D9%8A-%D9%85%D8%B4%D8%AC%D8%B1/p1529656934"
      ),
      "Must contain p1529656934 winter jalabiya"
    );
    assert.ok(
      urls.includes(
        "https://darlena.com/%D8%AC%D9%84%D8%A7%D8%A8%D9%8A%D8%A9-%D8%B4%D8%AA%D9%88%D9%8A%D8%A9-%D8%B2%D9%8A%D8%AA%D9%8A-%D8%B4%D8%A7%D9%85%D9%88%D8%A7%D9%87-%D9%85%D8%B9-%D9%83%D8%B4%D9%85%D9%8A%D8%B1%D9%8A/p1389060371"
      ),
      "Must contain p1389060371 olive winter jalabiya"
    );
    assert.ok(
      urls.includes(
        "https://darlena.com/%D8%B9%D8%A8%D8%A7%D9%8A%D9%87-%D9%83%D9%84%D9%88%D8%B4-%D8%A8%D9%82%D8%B5%D9%87-%D8%B7%D9%88%D9%84%D9%8A%D9%87/p1093223916"
      ),
      "Must contain p1093223916 cloche abaya"
    );

    const winterRes = searchProducts(darlena, { query: "أبي جلابية شتوية", inStockOnly: true });
    assert.ok((winterRes.products as Product[]).length >= 2);
    assert.ok((winterRes.products as Product[])[0].name.includes("جلابية شتوية"));

    const clocheRes = searchProducts(darlena, { query: "عباية كلوش", inStockOnly: true });
    assert.ok((clocheRes.products as Product[]).some((p) => p.code === "7064"));

    const shipPolicy = getStorePolicy(darlena, { topic: "shipping" });
    assert.ok(String(shipPolicy.shippingPolicy).includes("الرياض"));
    assert.ok(String(shipPolicy.shippingPolicy).includes("24 ساعة"));

    // Verify deterministic URL repair if LLM corrupts percent-encoded Arabic bytes
    const corrupted =
      "تفضلي الرابط: https://darlena.com/%D8%AC%D9%84%D8%A7%.هـ/p1529656934.";
    const repaired = sanitizeCatalogUrlsInReply(corrupted, darlena);
    assert.equal(
      repaired,
      "تفضلي الرابط: https://darlena.com/%D8%AC%D9%84%D8%A7%D8%A8%D9%8A%D8%A9-%D8%B4%D8%AA%D9%88%D9%8A%D8%A9-%D8%B4%D8%A7%D9%85%D9%88%D8%A7%D9%87-%D9%85%D8%B9-%D9%83%D8%B4%D9%85%D9%8A%D8%B1%D9%8A-%D9%85%D8%B4%D8%AC%D8%B1/p1529656934."
    );
  });
});

describe("7. Rahb Clinic Vertical (demo-clinic, Booking Capture, Riyadh Dates & Guardrails)", () => {
  // Sunday 2026-12-06 12:00 in Asia/Riyadh (UTC+3)
  const SUNDAY_NOON_RIYADH = new Date("2026-12-06T09:00:00Z");

  const validBooking = {
    patientName: "نورة",
    phone: "0551234567",
    serviceName: "تنظيف وتلميع أسنان",
    branch: "العليا",
    preferredDay: "بكرة",
    preferredTimeSlot: "مساءً",
  };

  beforeEach(() => {
    clearSessionHistory();
    resetModelCooldowns();
    delete process.env.GEMINI_MODEL;
    delete process.env.GEMINI_FALLBACK_MODELS;
    delete process.env.GEMINI_CALL_TIMEOUT_MS;
  });

  it("loads demo-clinic cleanly alongside every existing e-commerce tenant", () => {
    const slugs = listStoreSlugs();
    for (const required of ["demo-clinic", "demo-jewelry", "emerald-jw", "darlena"]) {
      assert.ok(slugs.includes(required), `Missing tenant ${required}`);
    }
    for (const slug of slugs) {
      const store = loadStore(slug, { bypassCache: true });
      if (slug === "demo-clinic") continue;
      assert.equal(isClinicStore(store.config), false, `${slug} must default to e-commerce`);
      assert.ok(store.catalog.length > 0);
      assert.ok(store.catalog.every((p) => typeof p.url === "string" && p.url.length > 0));
    }

    const clinic = loadStore("demo-clinic", { bypassCache: true });
    assert.equal(clinic.config.vertical, "clinic");
    assert.equal(clinic.config.isDemo, true);
    assert.equal(clinic.config.demoBadge, "عيادة تجريبية — الأسعار توضيحية");
    assert.equal(clinic.config.quickPrompts?.length, 4);
    assert.equal(clinic.catalog.length, 12);
    assert.ok(clinic.catalog.every((p) => p.url === undefined), "Clinic services must not carry fake URLs");
    // PDPL notice lives only in the greeting (no separate pdplNotice field).
    assert.ok(clinic.config.greetingMessage.includes("تُستخدم فقط لتأكيد موعدك"));
    assert.equal((clinic.config as Record<string, unknown>).pdplNotice, undefined);

    const laser = searchProducts(clinic, { query: "كم سعر جلسة الليزر كامل الجسم؟" });
    assert.equal((laser.products as Product[])[0].code, "LZR-FULL");
    const policy = getStorePolicy(clinic, { topic: "branches" });
    assert.deepEqual(policy.branches, ["الرياض — حي العليا", "الرياض — حي الياسمين"]);
  });

  it("e-commerce validation stays strict while an empty clinic catalog ([]) is valid", () => {
    assert.equal(StoreConfigSchema.safeParse({ ...loadStore("demo-jewelry").config, shippingPolicy: undefined }).success, false);
    assert.equal(CatalogSchema.safeParse([]).success, false);
    assert.equal(ClinicCatalogSchema.safeParse([]).success, true);
  });

  it("new-clinic CLI scaffolds an empty catalog without demo prices and prints a loud warning", () => {
    const slug = "tmp-rahb-clinic-test";
    const dir = path.join(process.cwd(), "src", "stores", slug);
    try {
      const out = execFileSync(
        process.execPath,
        ["scripts/new-clinic.mjs", "--slug", slug, "--name", "عيادة اختبار", "--city", "جدة"],
        { cwd: process.cwd(), stdio: "pipe", encoding: "utf-8" }
      );
      void out;
      const catalogRaw = fs.readFileSync(path.join(dir, "catalog.json"), "utf-8");
      assert.deepEqual(JSON.parse(catalogRaw), []);

      const loaded = loadStore(slug, { bypassCache: true });
      assert.equal(loaded.config.vertical, "clinic");
      assert.equal(loaded.config.isDemo, false);
      assert.equal(loaded.config.demoBadge, undefined);
      assert.equal(loaded.catalog.length, 0);
      assert.ok(loaded.config.greetingMessage.includes("عيادة اختبار"));
      assert.ok(loaded.config.greetingMessage.includes("تُستخدم فقط لتأكيد موعدك"));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("new-clinic CLI emits the exact catalog WARNING on stderr", () => {
    const slug = "tmp-rahb-clinic-warn";
    const dir = path.join(process.cwd(), "src", "stores", slug);
    try {
      const res = spawnSync(
        process.execPath,
        ["scripts/new-clinic.mjs", "--slug", slug, "--name", "عيادة", "--city", "الرياض"],
        { cwd: process.cwd(), encoding: "utf-8" }
      );
      assert.equal(res.status, 0);
      assert.ok(
        res.stderr.includes(
          `WARNING: Fill src/stores/${slug}/catalog.json with this clinic's real services before sharing the link.`
        )
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("accepts 05XXXXXXXX and +9665XXXXXXXX Saudi mobiles and rejects invalid numbers", () => {
    const clinic = loadStore("demo-clinic");
    for (const phone of ["0551234567", "+966551234567", "055 123 4567", "+966-55-123-4567", "٠٥٥١٢٣٤٥٦٧"]) {
      const res = captureBookingRequest(clinic, { ...validBooking, phone }, SUNDAY_NOON_RIYADH);
      assert.equal(res.ok, true, `Expected valid: ${phone}`);
    }
    for (const phone of ["0451234567", "055123456", "05512345678", "+966451234567", "96655123456", "+20551234567", "abc"]) {
      const res = captureBookingRequest(clinic, { ...validBooking, phone }, SUNDAY_NOON_RIYADH);
      assert.deepEqual(
        { ok: res.ok, error: res.error },
        { ok: false, error: "invalid_saudi_phone" },
        `Expected invalid: ${phone}`
      );
    }
    assert.equal(validateSaudiMobile("+966 55 123 4567").ok, true);

    // Bare 12-digit 9665XXXXXXXX (no "+" / "00") is normalized to +9665XXXXXXXX.
    assert.deepEqual(validateSaudiMobile("966594149567"), { ok: true, normalized: "+966594149567" });
    const bare = captureBookingRequest(clinic, { ...validBooking, phone: "966594149567" }, SUNDAY_NOON_RIYADH);
    assert.equal(bare.ok, true);
    assert.ok(String(bare.summary).includes("+966594149567"));
    assert.equal(validateSaudiMobile("96659414956").ok, false);
    assert.equal(validateSaudiMobile("966494149567").ok, false);
  });

  it("resolves relative Arabic days to Asia/Riyadh calendar dates", () => {
    const tomorrow = resolveArabicRelativeDay("بكرة", SUNDAY_NOON_RIYADH);
    assert.ok(tomorrow.ok);
    assert.equal(tomorrow.isoDate, "2026-12-07");
    assert.equal(tomorrow.weekday, "الاثنين");
    assert.equal(tomorrow.label, "الاثنين 7 ديسمبر 2026");

    const nextSunday = resolveArabicRelativeDay("الأحد الجاي", SUNDAY_NOON_RIYADH);
    assert.ok(nextSunday.ok);
    assert.equal(nextSunday.isoDate, "2026-12-13");

    const afterTomorrow = resolveArabicRelativeDay("بعد بكرة", SUNDAY_NOON_RIYADH);
    assert.ok(afterTomorrow.ok);
    assert.equal(afterTomorrow.isoDate, "2026-12-08");

    const thursday = resolveArabicRelativeDay("الخميس", SUNDAY_NOON_RIYADH);
    assert.ok(thursday.ok);
    assert.equal(thursday.isoDate, "2026-12-10");

    const today = resolveArabicRelativeDay("اليوم", SUNDAY_NOON_RIYADH);
    assert.ok(today.ok);
    assert.equal(today.isoDate, "2026-12-06");

    // 22:30 UTC Sunday is already 01:30 Monday in Riyadh => "بكرة" is Tuesday.
    const lateNight = resolveArabicRelativeDay("بكرة", new Date("2026-12-06T22:30:00Z"));
    assert.ok(lateNight.ok);
    assert.equal(lateNight.isoDate, "2026-12-08");

    assert.equal(resolveArabicRelativeDay("2026-12-01", SUNDAY_NOON_RIYADH).ok, false);
    assert.equal(resolveArabicRelativeDay("وقت ما", SUNDAY_NOON_RIYADH).ok, false);

    // Clinic is closed on Friday (closedWeekdays: [5]).
    const clinic = loadStore("demo-clinic");
    const friday = captureBookingRequest(clinic, { ...validBooking, preferredDay: "الجمعة" }, SUNDAY_NOON_RIYADH);
    assert.equal(friday.error, "clinic_closed_on_day");
  });

  it("rejects services missing from the approved catalog instead of mapping them loosely", () => {
    const clinic = loadStore("demo-clinic");
    const res = captureBookingRequest(clinic, { ...validBooking, serviceName: "زراعة شعر" }, SUNDAY_NOON_RIYADH);
    assert.equal(res.ok, false);
    assert.equal(res.error, "service_not_in_catalog");
    const missing = captureBookingRequest(clinic, { ...validBooking, patientName: "" }, SUNDAY_NOON_RIYADH);
    assert.equal(missing.error, "missing_fields");
  });

  it("demo booking performs no disk writes or PII logs and returns a structured RHB- confirmation", async () => {
    const writes: string[] = [];
    const logs: string[] = [];
    const originals = {
      writeFileSync: fs.writeFileSync,
      appendFileSync: fs.appendFileSync,
      writeFile: fs.promises.writeFile,
      appendFile: fs.promises.appendFile,
      log: console.log,
      info: console.info,
      warn: console.warn,
      error: console.error,
      debug: console.debug,
    };
    const fsMut = fs as unknown as Record<string, unknown>;
    const fspMut = fs.promises as unknown as Record<string, unknown>;
    const conMut = console as unknown as Record<string, unknown>;
    fsMut.writeFileSync = (p: unknown) => void writes.push(String(p));
    fsMut.appendFileSync = (p: unknown) => void writes.push(String(p));
    fspMut.writeFile = async (p: unknown) => void writes.push(String(p));
    fspMut.appendFile = async (p: unknown) => void writes.push(String(p));
    for (const level of ["log", "info", "warn", "error", "debug"]) {
      conMut[level] = (...args: unknown[]) => void logs.push(args.map(String).join(" "));
    }

    let step = 0;
    const mockClient: GenAIClientLike = {
      models: {
        async generateContent({ config }) {
          step += 1;
          if (step === 1) {
            const decls = (config?.tools as Array<{ functionDeclarations: Array<{ name: string }> }>)[0]
              .functionDeclarations.map((d) => d.name);
            assert.ok(decls.includes("capture_booking_request"));
            assert.ok(!decls.includes("get_product_by_code"));
            return {
              functionCalls: [
                {
                  id: "bk_1",
                  name: "capture_booking_request",
                  args: { ...validBooking, phone: "+966551234567" },
                },
              ],
            };
          }
          return { text: "تم تسجيل طلبك 🌿 وسيتواصل معك الاستقبال لتأكيد الموعد." };
        },
      },
    };

    let result;
    try {
      result = await runSalesAgent({
        storeSlug: "demo-clinic",
        sessionId: "clinic-demo-booking",
        message: "أبغى أحجز تنظيف أسنان بكرة المساء فرع العليا، نورة 0551234567",
        client: mockClient,
        now: SUNDAY_NOON_RIYADH.getTime(),
      });
    } finally {
      fsMut.writeFileSync = originals.writeFileSync;
      fsMut.appendFileSync = originals.appendFileSync;
      fspMut.writeFile = originals.writeFile;
      fspMut.appendFile = originals.appendFile;
      for (const level of ["log", "info", "warn", "error", "debug"] as const) {
        conMut[level] = originals[level];
      }
    }

    assert.deepEqual(writes, [], "Demo booking must not write to disk");
    assert.ok(
      logs.every((l) => !l.includes("نورة") && !l.includes("551234567")),
      `Demo booking must not log PII: ${logs.join(" | ")}`
    );

    assert.ok(result.booking, "Expected booking confirmation on the agent result");
    assert.match(result.booking!.referenceId, /^RHB-[A-Z0-9]{4}$/);
    assert.equal(result.booking!.status, "pending_reception_confirmation");
    assert.equal(result.booking!.resolvedDate, "2026-12-07");

    const call = result.toolCalls.find((tc) => tc.name === "capture_booking_request")!;
    assert.equal(call.result.ok, true);
    assert.equal(call.result.status, "pending_reception_confirmation");
    assert.equal(call.result.persisted, false);
    assert.equal(call.result.isDemo, true);
    const summary = String(call.result.summary);
    assert.ok(summary.includes("بكرة"), "Summary keeps the original phrase");
    assert.ok(summary.includes("2026-12-07"), "Summary includes the resolved ISO date");
    assert.ok(summary.includes("الاثنين 7 ديسمبر 2026"), "Summary includes the Arabic date label");
  });

  it("clinic system prompt enforces medical, anti-discount, PDPL, date, and WhatsApp-format rules", () => {
    const clinic = loadStore("demo-clinic");
    const prompt = buildSystemPrompt(clinic, SUNDAY_NOON_RIYADH);
    for (const fragment of [
      "Asia/Riyadh",
      "الأحد 6 ديسمبر 2026",
      "2026-12-06",
      "يُمنع تشخيص",
      "الحمل",
      "الرضاعة",
      "البنسلين",
      "خصم 50%",
      "escalate_to_human",
      "رقم الهوية",
      "PDPL",
      "capture_booking_request",
      "**نص**",
    ]) {
      assert.ok(prompt.includes(fragment), `Clinic prompt missing: ${fragment}`);
    }

    // Gender mirroring with a neutral default (never assume feminine).
    assert.ok(prompt.includes("صيغة محايدة"));
    assert.ok(prompt.includes("ولا تفترضي التأنيث"));

    // Demo tenant never surfaces the placeholder reception phone to patients.
    assert.ok(!prompt.includes(clinic.config.humanHandoffPhone));
    assert.ok(!buildPoliteFallbackReply(clinic).includes(clinic.config.humanHandoffPhone));
    const esc = escalateToHuman(clinic, { reason: "discount_request", customerSummary: "طلب خصم" });
    assert.equal(esc.humanHandoffPhone, undefined);
    assert.equal(getStorePolicy(clinic, { topic: "all" }).receptionPhone, undefined);

    // E-commerce prompt and tools are untouched by the clinic vertical.
    const jewelry = loadStore("demo-jewelry");
    const ecomPrompt = buildSystemPrompt(jewelry);
    assert.ok(!ecomPrompt.includes("capture_booking_request"));
    assert.ok(ecomPrompt.includes("مستشار مبيعات"));
    assert.ok(
      !getToolDeclarationsForStore(jewelry).some((d) => d.name === "capture_booking_request")
    );
  });
});
