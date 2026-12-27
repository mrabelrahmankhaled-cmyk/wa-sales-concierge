#!/usr/bin/env node
/**
 * رَدّك (Raddak) — fast clinic onboarding helper.
 *
 * Usage:
 *   npm run new-clinic -- --slug <slug> --name "<clinic name>" --city "<city>" [--phone "+9665XXXXXXXX"] [--force]
 *   npm run new-clinic -- --from ./<slug>-intake.json [--force]     (file downloaded from /onboard)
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
  const out = { slug: "", name: "", city: "", phone: "", from: "", force: false };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => (argv[i + 1] !== undefined ? String(argv[++i]) : "");
    if (arg === "--slug") out.slug = next().trim();
    else if (arg === "--name") out.name = next().trim();
    else if (arg === "--city") out.city = next().trim();
    else if (arg === "--phone") out.phone = next().trim();
    else if (arg === "--from") out.from = next().trim();
    else if (arg === "--force") out.force = true;
  }
  return out;
}

export function buildClinicGreeting(name) {
  return (
    `يا هلا ومرحباً بك في ${name} 🌿\n` +
    "أنت تتحدث الآن مع المساعد الآلي للحجوزات (رَدّك)، والبيانات التي تشاركها تُستخدم فقط لتأكيد موعدك مع العيادة.\n" +
    "كيف أقدر أخدمك اليوم؟ تقدر تسأل عن الأسعار والعروض أو تحجز موعدك مباشرة."
  );
}

export function buildClinicConfig({ slug, name, city, phone }) {
  return {
    slug,
    vertical: "clinic",
    isDemo: false,
    storeName: name,
    brandFooter: "مدعوم من رَدّك — استقبال وحجوزات عيادتك 24 ساعة",
    tagline: "رَدّك — استقبال وحجوزات عيادتك على واتساب 24 ساعة",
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

async function main() {
  const args = parseNewClinicArgs(process.argv);
  if (args.from) {
    await mainFromIntake(args);
    return;
  }
  if (!args.slug || !args.name || !args.city) {
    console.error(
      'Usage:\n  npm run new-clinic -- --slug <slug> --name "<clinic name>" --city "<city>" [--phone "+9665XXXXXXXX"] [--force]\n' +
        "  npm run new-clinic -- --from ./<slug>-intake.json [--force]"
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

  printGoLive(args.slug);
}

function printGoLive(slug, businessType) {
  const takesBookings = !businessType || businessType === "salon";
  const envSlug = normalizeEnvSlug(slug);
  console.log("🚀 Go-live: add these Vercel environment variables (secrets stay OUT of config.json):");
  for (const line of goLiveEnvVarNames(slug, businessType)) {
    console.log(`   ${line}`);
  }
  console.log(
    `   Route the number: set "whatsappPhoneNumberId" in src/stores/${slug}/config.json` +
      ` or add it to WA_TENANTS_JSON. (<SLUG> for this tenant = ${envSlug})`
  );
  console.log(`   Preview URL: /demo/${slug}`);
  console.log(
    takesBookings
      ? "   Booking sheet setup: scripts/google-sheet-booking-webhook.gs (setup steps at the top).\n"
      : "   Orders and leads arrive on Telegram and in /inbox.\n"
  );
}

/**
 * `--from <file>`: builds the tenant from an /onboard intake JSON using the SAME TypeScript module the
 * browser form uses (src/lib/clinicOnboarding.ts, loaded via tsx — already a devDependency), so both
 * paths produce identical files. Reception email/phone and approver details are NEVER written to config.json.
 */
export async function scaffoldClinicFromIntake(intakePath, { force = false } = {}, rootDir = process.cwd()) {
  const absolute = path.resolve(rootDir, intakePath);
  if (!fs.existsSync(absolute)) throw new Error(`Intake file not found: ${intakePath}`);
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(absolute, "utf-8"));
  } catch {
    throw new Error(`Intake file is not valid JSON: ${intakePath}`);
  }

  const { tsImport } = await import("tsx/esm/api");
  const onboarding = await tsImport("../src/lib/clinicOnboarding.ts", import.meta.url);
  let files;
  try {
    const submission = onboarding.parseClinicOnboardingInput(raw);
    files = onboarding.buildClinicFilesFromOnboarding(submission);
  } catch (err) {
    if (err && Array.isArray(err.issues)) {
      throw new Error(`Intake rejected:\n  - ${err.issues.join("\n  - ")}`);
    }
    throw err;
  }

  const outDir = path.join(rootDir, "src", "stores", files.slug);
  if (fs.existsSync(outDir) && !force) {
    throw new Error(`src/stores/${files.slug}/ already exists. Pass --force to overwrite.`);
  }
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "config.json"), JSON.stringify(files.config, null, 2) + "\n");
  fs.writeFileSync(path.join(outDir, "catalog.json"), JSON.stringify(files.catalog, null, 2) + "\n");
  return { outDir, ...files };
}

async function mainFromIntake(args) {
  const { slug, config, catalog, setupReminders, warnings } = await scaffoldClinicFromIntake(args.from, {
    force: args.force,
  });
  const bar = "!".repeat(78);
  console.log(`✅ Scaffolded ${config.businessType ?? "clinic"} "${config.storeName}" from ${args.from}`);
  console.log(`   📁 Config:  src/stores/${slug}/config.json`);
  console.log(`   📦 Catalog: src/stores/${slug}/catalog.json (${catalog.length} ${config.businessType ? "items" : "services"})`);
  console.log(`   🌐 Preview: http://localhost:3000/demo/${slug}  (the owner must review & approve here before go-live)`);

  console.warn(`\n${bar}`);
  if (catalog.length === 0) {
    console.warn(
      `WARNING: Fill src/stores/${slug}/catalog.json with this ${config.businessType ? "business's real items" : "clinic's real services"} before sharing the link.`
    );
  }
  console.warn(
    `WARNING: humanHandoffPhone is a placeholder (+966500000000). Set the PUBLIC customer-facing number in src/stores/${slug}/config.json.`
  );
  for (const w of warnings) {
    if (!w.startsWith("humanHandoffPhone") && !w.startsWith("catalog_empty")) console.warn(`WARNING: ${w}`);
  }
  console.warn(`${bar}\n`);

  console.log("🔐 Setup reminders — do NOT commit these to GitHub (keep the intake JSON out of the repo):");
  if (!config.businessType || config.businessType === "salon") console.log(
    `   RECEPTION_EMAIL (Apps Script → Project Settings → Script Properties): ${setupReminders.receptionEmail || "(not provided)"}`
  );
  console.log(`   receptionPhone (ops reference only): ${setupReminders.receptionPhone || "(not provided)"}`);
  console.log(
    `   WhatsApp mode: ${
      setupReminders.whatsappMode === "coexistence"
        ? "Coexistence (existing business number — app must be opened at least every 13 days)"
        : "New SIM"
    }\n`
  );
  printGoLive(slug, config.businessType);
}

/** `raddak-riyadh` -> `RADDAK_RIYADH` (must match src/lib/whatsappTenants.ts#normalizeEnvSlug). */
export function normalizeEnvSlug(slug) {
  return String(slug).toUpperCase().replace(/[^A-Z0-9]/g, "_");
}

/** Exact per-tenant env var names needed for go-live. */
export function goLiveEnvVarNames(slug, businessType) {
  const s = normalizeEnvSlug(slug);
  return [
    `WA_TOKEN_${s}=            # Meta Graph API access token for this business's number`,
    `WA_APP_SECRET_${s}=       # Only if the business uses its OWN Meta App (else WHATSAPP_APP_SECRET)`,
    ...(!businessType || businessType === "salon"
      ? [
          `BOOKING_WEBHOOK_URL_${s}= # Apps Script web app /exec URL`,
          `BOOKING_WEBHOOK_SECRET_${s}= # Same value as the script's WEBHOOK_SECRET property`,
        ]
      : [`TELEGRAM_CHAT_ID_${s}=    # Optional: the business's own team chat for new orders/leads`]),
  ];
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  main().catch((err) => {
    console.error("❌ Clinic scaffold failed:", err?.message || err);
    process.exit(1);
  });
}
