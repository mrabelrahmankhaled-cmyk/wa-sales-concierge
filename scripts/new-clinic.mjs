#!/usr/bin/env node
/**
 * رَحْب (Rahb) — fast clinic onboarding helper.
 *
 * Usage:
 *   npm run new-clinic -- --slug <slug> --name "<clinic name>" --city "<city>" [--phone "+9665XXXXXXXX"] [--force]
 *
 * Creates:
 *   src/stores/<slug>/config.json   (vertical: "clinic", isDemo: false, no demoBadge, PDPL greeting)
 *   src/stores/<slug>/catalog.json  ([] — demo prices are NEVER copied)
 *
 * Pure ESM, zero extra dependencies.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function parseNewClinicArgs(argv) {
  const out = { slug: "", name: "", city: "", phone: "", force: false };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => (argv[i + 1] !== undefined ? String(argv[++i]) : "");
    if (arg === "--slug") out.slug = next().trim();
    else if (arg === "--name") out.name = next().trim();
    else if (arg === "--city") out.city = next().trim();
    else if (arg === "--phone") out.phone = next().trim();
    else if (arg === "--force") out.force = true;
  }
  return out;
}

export function buildClinicGreeting(name) {
  return (
    `يا هلا ومرحباً بك في ${name} 🌿\n` +
    "أنت تتحدث الآن مع المساعد الآلي للحجوزات (رَحْب)، والبيانات التي تشاركها تُستخدم فقط لتأكيد موعدك مع العيادة.\n" +
    "كيف أقدر أخدمك اليوم؟ تقدر تسأل عن الأسعار والعروض أو تحجز موعدك مباشرة."
  );
}

export function buildClinicConfig({ slug, name, city, phone }) {
  return {
    slug,
    vertical: "clinic",
    isDemo: false,
    storeName: name,
    brandFooter: "مدعوم من رَحْب — استقبال وحجوزات عيادتك 24 ساعة",
    tagline: "رَحْب — استقبال وحجوزات عيادتك على واتساب 24 ساعة",
    dialect: "Saudi Arabic",
    currency: "ريال",
    branches: [city],
    workingHours: "يرجى التواصل مع الاستقبال لمعرفة أوقات الدوام.",
    installments: "يرجى التواصل مع الاستقبال لمعرفة خيارات الدفع والتقسيط المتاحة.",
    cancellationPolicy:
      "لإلغاء الموعد أو تعديله يرجى التواصل مع الاستقبال قبل الموعد بوقت كافٍ.",
    humanHandoffPhone: phone || "+966500000000",
    reassuranceText:
      "🔒 الأسعار والخدمات من قائمة العيادة المعتمدة فقط، ولا نطلب رقم الهوية أو أي بيانات طبية.",
    greetingMessage: buildClinicGreeting(name),
  };
}

export function scaffoldClinic({ slug, name, city, phone = "", force = false }, rootDir = process.cwd()) {
  if (!slug || !/^[a-z0-9-]+$/i.test(slug)) {
    throw new Error("--slug is required and may contain only letters, numbers, and hyphens.");
  }
  if (slug.toLowerCase().startsWith("demo-")) {
    throw new Error('Real clinic slugs must not start with "demo-" (reserved for demo tenants).');
  }
  if (!name) throw new Error('--name "<clinic name>" is required.');
  if (!city) throw new Error('--city "<city>" is required.');

  const outDir = path.join(rootDir, "src", "stores", slug);
  if (fs.existsSync(outDir) && !force) {
    throw new Error(`src/stores/${slug}/ already exists. Pass --force to overwrite.`);
  }
  fs.mkdirSync(outDir, { recursive: true });

  const config = buildClinicConfig({ slug, name, city, phone });
  fs.writeFileSync(path.join(outDir, "config.json"), JSON.stringify(config, null, 2) + "\n");
  // Intentionally empty: real clinics must never inherit demo/placeholder prices.
  fs.writeFileSync(path.join(outDir, "catalog.json"), "[]\n");
  return { outDir, config };
}

function main() {
  const args = parseNewClinicArgs(process.argv);
  if (!args.slug || !args.name || !args.city) {
    console.error(
      'Usage:\n  npm run new-clinic -- --slug <slug> --name "<clinic name>" --city "<city>" [--phone "+9665XXXXXXXX"] [--force]'
    );
    process.exit(1);
  }

  scaffoldClinic(args);
  const bar = "!".repeat(78);
  console.log(`✅ Scaffolded clinic "${args.name}"`);
  console.log(`   📁 Config:  src/stores/${args.slug}/config.json`);
  console.log(`   📦 Catalog: src/stores/${args.slug}/catalog.json (empty)`);
  console.log(`   🌐 Demo UI: http://localhost:3000/demo/${args.slug}`);
  console.warn(`\n${bar}`);
  console.warn(
    `WARNING: Fill src/stores/${args.slug}/catalog.json with this clinic's real services before sharing the link.`
  );
  console.warn(
    "WARNING: Also review workingHours, installments, cancellationPolicy, branches and humanHandoffPhone in config.json."
  );
  if (!args.phone) {
    console.warn("WARNING: humanHandoffPhone is a placeholder (+966500000000). Pass --phone or edit config.json.");
  }
  console.warn(`${bar}\n`);

  const envSlug = normalizeEnvSlug(args.slug);
  console.log("🚀 Go-live: add these Vercel environment variables (secrets stay OUT of config.json):");
  for (const line of goLiveEnvVarNames(args.slug)) {
    console.log(`   ${line}`);
  }
  console.log(
    `   Route the number: set "whatsappPhoneNumberId" in src/stores/${args.slug}/config.json` +
      ` or add it to WA_TENANTS_JSON. (<SLUG> for this clinic = ${envSlug})`
  );
  console.log("   Booking sheet setup: scripts/google-sheet-booking-webhook.gs (setup steps at the top).\n");
}

/** `rahb-riyadh` -> `RAHB_RIYADH` (must match src/lib/whatsappTenants.ts#normalizeEnvSlug). */
export function normalizeEnvSlug(slug) {
  return String(slug).toUpperCase().replace(/[^A-Z0-9]/g, "_");
}

/** Exact per-tenant env var names needed for go-live. */
export function goLiveEnvVarNames(slug) {
  const s = normalizeEnvSlug(slug);
  return [
    `WA_TOKEN_${s}=            # Meta Graph API access token for this clinic's number`,
    `WA_APP_SECRET_${s}=       # Only if the clinic uses its OWN Meta App (else WHATSAPP_APP_SECRET)`,
    `BOOKING_WEBHOOK_URL_${s}= # Apps Script web app /exec URL`,
    `BOOKING_WEBHOOK_SECRET_${s}= # Same value as the script's WEBHOOK_SECRET property`,
  ];
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  try {
    main();
  } catch (err) {
    console.error("❌ Clinic scaffold failed:", err?.message || err);
    process.exit(1);
  }
}
