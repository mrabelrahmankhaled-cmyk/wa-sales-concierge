"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import BrandMark from "@/components/landing/BrandMark";
import {
  BUSINESS_TYPE_LABELS,
  BUSINESS_TYPES,
  businessTypeLabel,
  buildClinicFilesFromOnboarding,
  buildIntakeFile,
  buildOnboardingSummaryText,
  buildOnboardingWhatsAppUrl,
  ClinicOnboardingError,
  DEFAULT_RADDAK_META_ADMIN_EMAIL,
  formatOnboardingAgentPrompt,
  formatRiyadhTimestamp,
  getMetaActivationChecklist,
  suggestClinicSlug,
  WEEKDAY_LABELS_AR,
  type BusinessType,
  type ClinicOnboardingFiles,
  type ClinicOnboardingSubmission,
  type PriceType,
  type PricingMode,
  type WhatsAppMode,
} from "@/lib/clinicOnboarding";

interface ServiceRow {
  id: number;
  name: string;
  price: string;
  priceType: PriceType;
  duration: string;
  offerNote: string;
  offerEndsAt: string;
  branches: string[];
}

interface Props {
  devMode: boolean;
  whatsappNumber: string;
  metaAdminEmail?: string;
}

/** Placeholder examples per business type (generic until one is picked). */
const EXAMPLES: Record<BusinessType, { name: string; branch: string; item: string; policy: string }> = {
  store: {
    name: "مثال: متجر لمسة للعبايات",
    branch: "مثال: توصيل لجميع مدن المملكة",
    item: "اسم المنتج (مثال: عباية كريب سوداء)",
    policy: "مثال: الاستبدال خلال 7 أيام من الاستلام بحالة المنتج الأصلية.",
  },
  restaurant: {
    name: "مثال: مطعم ديوان الشام",
    branch: "مثال: فرع حي الملقا",
    item: "اسم الصنف (مثال: مشاوي مشكلة)",
    policy: "مثال: يمكن تعديل أو إلغاء الطلب قبل بدء التجهيز.",
  },
  salon: {
    name: "مثال: صالون لمسات",
    branch: "مثال: فرع حي النرجس",
    item: "اسم الخدمة (مثال: قص وتصفيف)",
    policy: "مثال: يمكن إلغاء أو تعديل الموعد مجاناً قبل 24 ساعة.",
  },
  clinic: {
    name: "مثال: عيادات النخبة",
    branch: "مثال: فرع حي الملقا",
    item: "اسم الخدمة (مثال: كشف واستشارة)",
    policy: "مثال: يمكن إلغاء أو تعديل الموعد مجاناً قبل 24 ساعة.",
  },
  other: {
    name: "مثال: مؤسسة إتقان للخدمات",
    branch: "مثال: الرياض وضواحيها",
    item: "اسم المنتج أو الخدمة",
    policy: "مثال: يمكن الإلغاء أو التعديل مجاناً قبل 24 ساعة.",
  },
};

const ISSUE_LABELS: Record<string, string> = {
  businessType_required: "اختاروا نوع النشاط",
  clinicName_required: "اسم النشاط التجاري مطلوب",
  city_required: "المدينة مطلوبة",
  workingHours_required: "ساعات العمل مطلوبة",
  cancellationPolicy_required: "سياسة الإلغاء/التعديل/الاستبدال مطلوبة",
  receptionEmail_invalid: "إيميل استلام الطلبات غير صحيح",
  approverName_required: "اسم المعتمد مطلوب",
  approverRole_required: "الصفة / المنصب مطلوبة",
};

function describeIssue(issue: string): string {
  if (ISSUE_LABELS[issue]) return ISSUE_LABELS[issue];
  if (issue.startsWith("approval_required")) return "يرجى تأكيد إقرار اعتماد البيانات من إدارة النشاط";
  if (issue.startsWith("services_required")) return "أضيفوا منتجاً أو خدمة واحدة على الأقل أو اختاروا إرسال قائمة الأسعار عبر واتساب";
  if (issue.startsWith("slug_reserved")) return 'المعرّف اللاتيني لا يمكن أن يبدأ بـ "demo-"';
  if (issue.startsWith("slug_invalid")) return "المعرّف اللاتيني يقبل حروفاً إنجليزية صغيرة وأرقاماً وشرطات فقط";
  const svc = issue.match(/^service_(\d+)_(\w+)/);
  if (svc) {
    const n = svc[1];
    const map: Record<string, string> = {
      name: `المنتج/الخدمة ${n}: الاسم مطلوب`,
      price: `المنتج/الخدمة ${n}: السعر غير صحيح`,
      offerEndsAt: `المنتج/الخدمة ${n}: تاريخ انتهاء العرض غير صحيح`,
      unknown: `المنتج/الخدمة ${n}: فرع غير موجود في قائمة الفروع`,
    };
    return map[svc[2]] ?? `المنتج/الخدمة ${n}: بيانات غير صحيحة`;
  }
  return issue;
}

const inputCls =
  "w-full rounded-xl border border-[#E3EAE7] bg-white px-3.5 py-2.5 text-sm text-[#04251C] placeholder:text-[#4D615A]/55 focus:border-[#063B2C] focus:outline-none focus:ring-2 focus:ring-[#063B2C]/15 transition";
const labelCls = "block text-sm font-semibold text-[#04251C] mb-1.5";
const hintCls = "mt-1 text-xs text-[#4D615A] leading-relaxed";
const cardCls = "rounded-2xl border border-[#E3EAE7] bg-white p-5 sm:p-7 shadow-xs space-y-5";
const btnSecondary =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-[#063B2C]/25 bg-[#F6F8F7] px-4 py-2.5 text-sm font-semibold text-[#063B2C] hover:bg-[#E6F4EE] transition cursor-pointer";

let rowSeq = 1;
const newRow = (): ServiceRow => ({
  id: rowSeq++,
  name: "",
  price: "",
  priceType: "fixed",
  duration: "",
  offerNote: "",
  offerEndsAt: "",
  branches: [],
});

function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function SectionTitle({ n, title, sub }: { n: number; title: string; sub?: string }) {
  return (
    <div className="flex items-start gap-3 pb-1 border-b border-[#E3EAE7]/70">
      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#063B2C] text-xs font-bold text-[#E5CC8C]">
        {n}
      </span>
      <div className="pb-2">
        <h2 className="text-base sm:text-lg font-bold text-[#04251C]">{title}</h2>
        {sub && <p className="text-xs sm:text-sm text-[#4D615A] mt-0.5 leading-relaxed">{sub}</p>}
      </div>
    </div>
  );
}

export default function ClinicOnboardingForm({
  devMode,
  whatsappNumber,
  metaAdminEmail = DEFAULT_RADDAK_META_ADMIN_EMAIL,
}: Props) {
  // Section 1
  const [businessType, setBusinessType] = useState<BusinessType | null>(null);
  const [clinicName, setClinicName] = useState("");
  const [slug, setSlug] = useState("");
  const [city, setCity] = useState("");
  const [branches, setBranches] = useState<string[]>([""]);
  const [receptionEmail, setReceptionEmail] = useState("");
  const [receptionPhone, setReceptionPhone] = useState("");
  // Section 2
  const [workingHours, setWorkingHours] = useState("");
  const [closedWeekdays, setClosedWeekdays] = useState<number[]>([]);
  const [closedDaysTouched, setClosedDaysTouched] = useState(false);
  const [tabby, setTabby] = useState(false);
  const [tamara, setTamara] = useState(false);
  const [installmentsNote, setInstallmentsNote] = useState("");
  const [cancellationPolicy, setCancellationPolicy] = useState("");
  const [whatsappMode, setWhatsappMode] = useState<WhatsAppMode>("new_sim");
  // Section 3
  const [pricingMode, setPricingMode] = useState<PricingMode>("manual");
  const [services, setServices] = useState<ServiceRow[]>(() => [newRow()]);
  // Section 4
  const [approverName, setApproverName] = useState("");
  const [approverRole, setApproverRole] = useState("");
  const [approved, setApproved] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [issues, setIssues] = useState<string[]>([]);
  const [result, setResult] = useState<{
    referenceId: string;
    submission: ClinicOnboardingSubmission;
    files: ClinicOnboardingFiles;
  } | null>(null);
  const [copied, setCopied] = useState<string>("");

  const cleanBranches = useMemo(
    () => Array.from(new Set(branches.map((b) => b.trim()).filter(Boolean))),
    [branches]
  );
  const branchOptions = cleanBranches.length > 0 ? cleanBranches : city.trim() ? [city.trim()] : [];
  const suggestedSlug = clinicName.trim() ? suggestClinicSlug(clinicName, city) : "";

  const examples = EXAMPLES[businessType ?? "other"];

  const pickBusinessType = (type: BusinessType) => {
    setBusinessType(type);
    // Clinics usually close on Friday; other businesses usually do not. Never override a manual choice.
    if (!closedDaysTouched) setClosedWeekdays(type === "clinic" ? [5] : []);
  };

  const updateService = (id: number, patch: Partial<ServiceRow>) =>
    setServices((rows) => rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const buildSubmission = (): ClinicOnboardingSubmission => ({
    ...(businessType ? { businessType } : {}),
    clinicName: clinicName.trim(),
    slug: slug.trim() || undefined,
    city: city.trim(),
    branches: cleanBranches,
    workingHours: workingHours.trim(),
    closedWeekdays: [...closedWeekdays].sort((a, b) => a - b),
    installments: { tabby, tamara, note: installmentsNote.trim() || undefined },
    cancellationPolicy: cancellationPolicy.trim(),
    receptionEmail: receptionEmail.trim(),
    receptionPhone: receptionPhone.trim(),
    whatsappMode,
    pricingMode,
    services: services
      .filter((r) => r.name.trim() || r.price.trim())
      .map((r) => ({
        name: r.name.trim(),
        price:
          r.price.trim() === ""
            ? Number.NaN
            : Number(r.price.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))),
        priceType: r.priceType,
        duration: r.duration.trim() || undefined,
        offerNote: r.offerNote.trim() || undefined,
        offerEndsAt: r.offerNote.trim() && r.offerEndsAt ? r.offerEndsAt : undefined,
        branches: r.branches.length > 0 ? r.branches : undefined,
      })),
    approvedByClinic: approved,
    approverName: approverName.trim(),
    approverRole: approverRole.trim(),
    approvedAt: formatRiyadhTimestamp(new Date()),
  });

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitError(null);
    const submission = buildSubmission();

    let files: ClinicOnboardingFiles;
    try {
      files = buildClinicFilesFromOnboarding(submission);
      if (!businessType) throw new ClinicOnboardingError([]);
    } catch (err) {
      setResult(null);
      setIssues([
        ...(businessType ? [] : ["businessType_required"]),
        ...(err instanceof ClinicOnboardingError ? err.issues : [String(err)]),
      ]);
      setTimeout(() => document.getElementById("onboard-issues")?.scrollIntoView({ behavior: "smooth" }), 50);
      return;
    }

    const finalSubmission = { ...submission, slug: files.slug };
    setIssues([]);
    setSubmitting(true);

    try {
      const res = await fetch("/api/onboard", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ submission: finalSubmission }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        referenceId?: string;
        error?: string;
        issues?: string[];
      } | null;

      if (!res.ok || !data?.ok || !data.referenceId) {
        if (Array.isArray(data?.issues) && data.issues.length > 0) {
          setIssues(data.issues);
          setTimeout(() => document.getElementById("onboard-issues")?.scrollIntoView({ behavior: "smooth" }), 50);
        } else {
          setSubmitError(data?.error || "تعذر إرسال الاستمارة حالياً. يرجى المحاولة مرة أخرى.");
        }
        return;
      }

      setResult({
        referenceId: data.referenceId,
        submission: finalSubmission,
        files,
      });
      setTimeout(() => document.getElementById("onboard-result")?.scrollIntoView({ behavior: "smooth" }), 50);
    } catch {
      setSubmitError("حدث خطأ في الاتصال بالشبكة. تأكد من الاتصال وحاول مرة أخرى.");
    } finally {
      setSubmitting(false);
    }
  };

  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied(""), 2000);
    } catch {
      setCopied("");
    }
  };

  const intakeFilename = result ? `${result.files.slug}-intake.json` : "";
  const formChecklist = getMetaActivationChecklist(whatsappMode, metaAdminEmail);
  const resultChecklist = result
    ? getMetaActivationChecklist(result.submission.whatsappMode, metaAdminEmail)
    : null;
  const followUpWhatsAppMessage = result
    ? result.submission.pricingMode === "whatsapp_attachment"
      ? `مرحباً فريق رَدّك 🌿 تم اعتماد استمارة (${result.submission.clinicName}) برقم طلب #${result.referenceId}، ومرفق لكم قائمة الأسعار المعتمدة:`
      : `مرحباً فريق رَدّك 🌿 تم إرسال بيانات (${result.submission.clinicName}) برقم طلب #${result.referenceId} بانتظار رابط النسخة التجريبية.`
    : "";

  return (
    <div className="min-h-screen bg-[#F6F8F7] text-[#04251C]">
      {/* Luxury Emerald Header */}
      <header className="border-b border-[#C9A44C]/40 bg-[#04251C] text-white">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 py-4 flex items-center justify-between gap-3">
          <Link href="/" className="flex items-center gap-2.5 hover:opacity-90 transition-opacity">
            <BrandMark size={36} />
            <span className="text-lg font-bold">رَدّك</span>
          </Link>
          <Link
            href="/"
            className="rounded-lg border border-[#C9A44C]/50 bg-[#063B2C] px-3 py-1.5 text-xs font-medium text-[#E5CC8C] hover:bg-[#084d3a] transition-colors"
          >
            العودة للرئيسية
          </Link>
        </div>

        <div className="mx-auto max-w-3xl px-4 sm:px-6 pb-9 pt-4 text-center space-y-3">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#C9A44C]/55 bg-[#063B2C] px-3.5 py-1 text-xs font-semibold text-[#E5CC8C]">
            ✨ نسخة تجريبية مجانية حية خلال 24 ساعة قبل أي دفع
          </span>
          <h1 className="text-2xl sm:text-3xl font-bold leading-snug">
            استمارة تفعيل نشاطك
          </h1>
          <p className="mx-auto max-w-xl text-sm sm:text-[15px] text-white/80 leading-relaxed">
            اعتمدوا بيانات نشاطكم خلال دقيقتين، وسيتولى فريق رَدّك تجهيز مساعدكم الذكي على واتساب بمنتجاتكم أو خدماتكم
            وأسعاركم الفعلية مباشرةً.
          </p>
          <p className="text-[11px] text-white/60">
            🔒 بياناتكم مشفّرة ومخصصة لتجهيز مساعد نشاطكم فقط — ولا نطلب أي كلمات مرور أو بطاقات بنكية.
          </p>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 sm:px-6 py-8 sm:py-10 space-y-6">
        {result ? (
          <section
            id="onboard-result"
            className="rounded-2xl border-2 border-[#C9A44C]/70 bg-white p-6 sm:p-8 shadow-sm space-y-6"
          >
            <div className="text-center space-y-3">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#04251C] text-2xl text-[#E5CC8C] shadow-md">
                ✓
              </div>
              <h2 className="text-xl sm:text-2xl font-bold text-[#04251C]">
                تم اعتماد واستلام بيانات نشاطكم بنجاح!
              </h2>
              <div className="inline-flex items-center gap-2 rounded-full border border-[#C9A44C] bg-[#FFFBF0] px-4 py-1.5 text-sm font-bold text-[#04251C]">
                <span>رقم الطلب:</span>
                <span dir="ltr" className="font-mono text-[#063B2C]">
                  #{result.referenceId}
                </span>
              </div>
              <p className="mx-auto max-w-lg text-sm text-[#4D615A] leading-relaxed">
                شكراً لكم — وصلت بيانات <strong className="text-[#04251C]">{result.submission.clinicName}</strong>{" "}
                مباشرة إلى فريق التجهيز في رَدّك.
                {result.submission.pricingMode === "whatsapp_attachment"
                  ? " يتبقى فقط إرسال ملف قائمة الأسعار عبر واتساب لنُجهّز نسختكم التجريبية خلال 24 ساعة."
                  : " يجري الآن تجهيز نسختكم التجريبية الحية ببيانات نشاطكم، وسيصلكم رابط التجربة على واتساب خلال 24 ساعة."}
              </p>
            </div>

            <div className="rounded-xl border border-[#E3EAE7] bg-[#F6F8F7] p-4 grid gap-3 sm:grid-cols-2 text-sm">
              <div>
                <span className="text-xs text-[#4D615A] block">النشاط والمدينة</span>
                <strong className="text-[#04251C]">
                  {result.submission.clinicName} ({businessTypeLabel(result.submission.businessType)}) — {result.submission.city}
                </strong>
              </div>
              <div>
                <span className="text-xs text-[#4D615A] block">المنتجات / الخدمات المعتمدة</span>
                <strong className="text-[#04251C]">
                  {result.submission.pricingMode === "whatsapp_attachment"
                    ? "ستُرسل قائمة الأسعار عبر واتساب"
                    : `${result.submission.services.length} منتج/خدمة`}
                </strong>
              </div>
              <div>
                <span className="text-xs text-[#4D615A] block">المعتمد</span>
                <strong className="text-[#04251C]">
                  {result.submission.approverName} ({result.submission.approverRole})
                </strong>
              </div>
              <div>
                <span className="text-xs text-[#4D615A] block">وقت الاعتماد</span>
                <strong className="text-[#04251C]" dir="ltr">
                  {result.submission.approvedAt}
                </strong>
              </div>
            </div>

            {resultChecklist && (
              <div className="rounded-xl border border-[#C9A44C]/55 bg-[#FFFBF0]/70 p-4 sm:p-5 space-y-3.5 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-bold text-[#04251C]">
                    📋 {resultChecklist.title}
                  </h3>
                  <span className="inline-flex items-center rounded-full border border-[#063B2C]/20 bg-[#E6F4EE] px-2.5 py-0.5 text-xs font-semibold text-[#063B2C]">
                    {resultChecklist.modeBadge}
                  </span>
                </div>
                <p className="text-xs text-[#4D615A] leading-relaxed">
                  {resultChecklist.subtitle}
                </p>
                <ol className="space-y-2 pr-1">
                  {resultChecklist.steps.map((step, idx) => (
                    <li key={idx} className="flex items-start gap-2.5 text-xs sm:text-sm text-[#04251C] leading-relaxed">
                      <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#063B2C] text-[11px] font-bold text-[#E5CC8C]">
                        {idx + 1}
                      </span>
                      <span>{step}</span>
                    </li>
                  ))}
                </ol>
                <div className="rounded-xl border border-[#063B2C]/20 bg-white px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <span className="block text-[11px] font-semibold text-[#4D615A]">
                      إيميل دعوة مهندس الربط (Admin في حافظة أعمال ميتا):
                    </span>
                    <span dir="ltr" className="block font-mono text-xs sm:text-sm font-bold text-[#04251C] break-all">
                      {resultChecklist.metaAdminEmail}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => copy("meta-email-result", resultChecklist.metaAdminEmail)}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#063B2C] hover:bg-[#04251C] px-3 py-1.5 text-xs font-semibold text-[#E5CC8C] transition cursor-pointer shrink-0"
                  >
                    {copied === "meta-email-result" ? "تم نسخ الإيميل ✓" : "نسخ الإيميل"}
                  </button>
                </div>
                <div className="space-y-2 pt-0.5 text-xs leading-relaxed">
                  <p className="rounded-lg border border-[#E3EAE7] bg-white/90 px-3 py-2 text-[#04251C]">
                    💳 {resultChecklist.billingNote}
                  </p>
                  <p className="rounded-lg border border-[#E3EAE7] bg-white/90 px-3 py-2 text-[#04251C]">
                    🔄 {resultChecklist.updatesNote}
                  </p>
                </div>
              </div>
            )}

            <div className="flex flex-col sm:flex-row justify-center gap-3">
              {result.submission.pricingMode === "whatsapp_attachment" ? (
                <a
                  href={buildOnboardingWhatsAppUrl(followUpWhatsAppMessage, whatsappNumber)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#063B2C] hover:bg-[#04251C] px-6 py-3.5 text-sm font-bold text-white shadow-sm transition"
                >
                  📎 إرسال ملف قائمة الأسعار الآن عبر واتساب
                </a>
              ) : (
                <a
                  href={buildOnboardingWhatsAppUrl(followUpWhatsAppMessage, whatsappNumber)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#063B2C] hover:bg-[#04251C] px-6 py-3.5 text-sm font-bold text-white shadow-sm transition"
                >
                  💬 إشعار سريع عبر واتساب (اختياري)
                </a>
              )}
              <Link
                href="/"
                className="inline-flex items-center justify-center rounded-xl border border-[#E3EAE7] bg-white hover:bg-[#F6F8F7] px-5 py-3.5 text-sm font-semibold text-[#04251C] transition"
              >
                العودة إلى الرئيسية
              </Link>
            </div>

            {devMode && (
              <div className="border-t border-[#E3EAE7] pt-5 space-y-3">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={btnSecondary}
                    onClick={() => downloadJson(intakeFilename, buildIntakeFile(result.submission))}
                  >
                    تحميل ملف البيانات (JSON)
                  </button>
                  <button
                    type="button"
                    className={btnSecondary}
                    onClick={() => copy("summary", buildOnboardingSummaryText(result.submission))}
                  >
                    {copied === "summary" ? "تم النسخ ✓" : "نسخ الملخص"}
                  </button>
                  <button
                    type="button"
                    className={btnSecondary}
                    onClick={() => copy("prompt", formatOnboardingAgentPrompt(result.submission))}
                  >
                    {copied === "prompt" ? "تم النسخ ✓" : "نسخ برومبت جاهز للـ Agent"}
                  </button>
                </div>
                <div className="space-y-3" dir="ltr">
                  <div className="rounded-xl bg-[#04251C] p-3.5 text-xs text-[#E5CC8C] font-mono">
                    npm run new-clinic -- --from {intakeFilename}
                  </div>
                  <details open className="rounded-xl border border-[#E3EAE7]">
                    <summary className="cursor-pointer px-3.5 py-2 text-sm font-semibold text-[#04251C]">
                      src/stores/{result.files.slug}/config.json
                    </summary>
                    <pre className="max-h-72 overflow-auto p-3.5 text-xs text-[#04251C]">
                      {JSON.stringify(result.files.config, null, 2)}
                    </pre>
                  </details>
                  <details className="rounded-xl border border-[#E3EAE7]">
                    <summary className="cursor-pointer px-3.5 py-2 text-sm font-semibold text-[#04251C]">
                      src/stores/{result.files.slug}/catalog.json ({result.files.catalog.length})
                    </summary>
                    <pre className="max-h-72 overflow-auto p-3.5 text-xs text-[#04251C]">
                      {JSON.stringify(result.files.catalog, null, 2)}
                    </pre>
                  </details>
                </div>
              </div>
            )}
          </section>
        ) : (
          <form onSubmit={onSubmit} className="space-y-6" noValidate>
            {/* Section 1 */}
            <section className={cardCls}>
              <SectionTitle n={1} title="البيانات الأساسية" />
              <fieldset>
                <legend className={labelCls}>نوع النشاط *</legend>
                <div className="flex flex-wrap gap-2">
                  {BUSINESS_TYPES.map((type) => (
                    <button
                      key={type}
                      type="button"
                      aria-pressed={businessType === type}
                      onClick={() => pickBusinessType(type)}
                      className={`rounded-xl border px-3.5 py-2 text-sm font-semibold transition cursor-pointer ${
                        businessType === type
                          ? "border-[#063B2C] bg-[#063B2C] text-white"
                          : "border-[#E3EAE7] bg-white text-[#4D615A] hover:bg-[#F6F8F7]"
                      }`}
                    >
                      {BUSINESS_TYPE_LABELS[type]}
                    </button>
                  ))}
                </div>
              </fieldset>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className={labelCls} htmlFor="clinicName">اسم النشاط التجاري *</label>
                  <input
                    id="clinicName"
                    className={inputCls}
                    value={clinicName}
                    onChange={(e) => setClinicName(e.target.value)}
                    placeholder={examples.name}
                  />
                </div>
                <div>
                  <label className={labelCls} htmlFor="city">المدينة *</label>
                  <input
                    id="city"
                    className={inputCls}
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    placeholder="مثال: الرياض"
                  />
                </div>
              </div>

              <div>
                <span className={labelCls}>الفروع أو مناطق التوصيل</span>
                <div className="space-y-2">
                  {branches.map((b, i) => (
                    <div key={i} className="flex gap-2">
                      <input
                        className={inputCls}
                        value={b}
                        onChange={(e) =>
                          setBranches((list) => list.map((x, j) => (j === i ? e.target.value : x)))
                        }
                        placeholder={i === 0 ? examples.branch : "فرع أو منطقة أخرى"}
                        aria-label={`الفرع أو المنطقة ${i + 1}`}
                      />
                      {branches.length > 1 && (
                        <button
                          type="button"
                          className="shrink-0 rounded-xl border border-[#E3EAE7] px-3 text-[#4D615A] hover:bg-[#F6F8F7] cursor-pointer"
                          onClick={() => setBranches((list) => list.filter((_, j) => j !== i))}
                          aria-label="حذف الفرع"
                        >
                          ✕
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  className="mt-2 text-sm font-semibold text-[#063B2C] hover:text-[#04251C] cursor-pointer"
                  onClick={() => setBranches((list) => [...list, ""])}
                >
                  + إضافة فرع أو منطقة
                </button>
                <p className={hintCls}>إذا تُركت فارغة سنستخدم اسم المدينة.</p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className={labelCls} htmlFor="receptionEmail">إيميل استلام الطلبات والحجوزات</label>
                  <input
                    id="receptionEmail"
                    type="email"
                    dir="ltr"
                    className={`${inputCls} text-left`}
                    value={receptionEmail}
                    onChange={(e) => setReceptionEmail(e.target.value)}
                    placeholder="orders@example.sa"
                  />
                </div>
                <div>
                  <label className={labelCls} htmlFor="receptionPhone">رقم جوال التواصل</label>
                  <input
                    id="receptionPhone"
                    type="tel"
                    dir="ltr"
                    className={`${inputCls} text-left`}
                    value={receptionPhone}
                    onChange={(e) => setReceptionPhone(e.target.value)}
                    placeholder="05XXXXXXXX"
                  />
                </div>
              </div>
              <p className="rounded-xl border border-[#E3EAE7] bg-[#F6F8F7] px-3.5 py-2.5 text-xs text-[#4D615A] leading-relaxed">
                🔐 الإيميل ورقم الجوال للإعداد التشغيلي وإرسال رابط النسخة التجريبية فقط، ولا يظهران لعملائكم.
              </p>

              {devMode && (
                <div>
                  <label className={labelCls} htmlFor="slug">المعرّف اللاتيني (slug) — اختياري</label>
                  <input
                    id="slug"
                    dir="ltr"
                    className={`${inputCls} text-left font-mono`}
                    value={slug}
                    onChange={(e) => setSlug(e.target.value.toLowerCase())}
                    placeholder={suggestedSlug || "my-business-riyadh"}
                  />
                  <p className={hintCls}>
                    المقترح تلقائياً: <span className="font-mono">{suggestedSlug || "—"}</span>
                  </p>
                </div>
              )}
            </section>

            {/* Section 2 */}
            <section className={cardCls}>
              <SectionTitle n={2} title="أوقات العمل والسياسات" />
              <div>
                <label className={labelCls} htmlFor="workingHours">ساعات العمل *</label>
                <input
                  id="workingHours"
                  className={inputCls}
                  value={workingHours}
                  onChange={(e) => setWorkingHours(e.target.value)}
                  placeholder="مثال: من السبت إلى الخميس، 10 صباحاً - 10 مساءً"
                />
              </div>

              <div>
                <span className={labelCls}>أيام الإجازة الأسبوعية</span>
                <div className="flex flex-wrap gap-2">
                  {WEEKDAY_LABELS_AR.map((label, day) => {
                    const on = closedWeekdays.includes(day);
                    return (
                      <button
                        key={day}
                        type="button"
                        aria-pressed={on}
                        onClick={() => {
                          setClosedDaysTouched(true);
                          setClosedWeekdays((list) =>
                            on ? list.filter((d) => d !== day) : [...list, day]
                          );
                        }}
                        className={`rounded-full border px-3.5 py-1.5 text-sm transition cursor-pointer ${
                          on
                            ? "border-[#063B2C] bg-[#063B2C] text-white font-semibold"
                            : "border-[#E3EAE7] bg-white text-[#4D615A] hover:bg-[#F6F8F7]"
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <span className={labelCls}>التقسيط</span>
                <div className="flex flex-wrap gap-4 text-sm text-[#04251C]">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-[#063B2C]"
                      checked={tabby}
                      onChange={(e) => setTabby(e.target.checked)}
                    />{" "}
                    تابي (Tabby)
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-[#063B2C]"
                      checked={tamara}
                      onChange={(e) => setTamara(e.target.checked)}
                    />{" "}
                    تمارا (Tamara)
                  </label>
                </div>
                <input
                  className={`${inputCls} mt-2`}
                  value={installmentsNote}
                  onChange={(e) => setInstallmentsNote(e.target.value)}
                  placeholder="ملاحظة إضافية (اختياري): مثال: التقسيط متاح للطلبات فوق 1000 ريال"
                  aria-label="ملاحظة التقسيط"
                />
              </div>

              <div>
                <label className={labelCls} htmlFor="cancellationPolicy">سياسة الإلغاء / التعديل / الاستبدال *</label>
                <textarea
                  id="cancellationPolicy"
                  rows={2}
                  className={inputCls}
                  value={cancellationPolicy}
                  onChange={(e) => setCancellationPolicy(e.target.value)}
                  placeholder={examples.policy}
                />
              </div>

              <fieldset>
                <legend className={labelCls}>طريقة ربط واتساب النشاط</legend>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label
                    className={`rounded-xl border p-3.5 cursor-pointer transition ${
                      whatsappMode === "new_sim"
                        ? "border-[#063B2C] bg-[#E6F4EE]/55"
                        : "border-[#E3EAE7] hover:bg-[#F6F8F7]"
                    }`}
                  >
                    <span className="flex items-center gap-2 font-semibold text-sm text-[#04251C]">
                      <input
                        type="radio"
                        name="whatsappMode"
                        className="accent-[#063B2C]"
                        checked={whatsappMode === "new_sim"}
                        onChange={() => setWhatsappMode("new_sim")}
                      />
                      شريحة جديدة
                    </span>
                    <span className={`${hintCls} block`}>رقم مخصص للمساعد الذكي — الأسهل والأسرع في التفعيل.</span>
                  </label>
                  <label
                    className={`rounded-xl border p-3.5 cursor-pointer transition ${
                      whatsappMode === "coexistence"
                        ? "border-[#063B2C] bg-[#E6F4EE]/55"
                        : "border-[#E3EAE7] hover:bg-[#F6F8F7]"
                    }`}
                  >
                    <span className="flex items-center gap-2 font-semibold text-sm text-[#04251C]">
                      <input
                        type="radio"
                        name="whatsappMode"
                        className="accent-[#063B2C]"
                        checked={whatsappMode === "coexistence"}
                        onChange={() => setWhatsappMode("coexistence")}
                      />
                      ربط رقم النشاط الحالي (Coexistence)
                    </span>
                    <span className={`${hintCls} block`}>
                      يبقى رقمكم الحالي على تطبيق واتساب للأعمال مع فتح التطبيق مرة كل 13 يوماً على الأقل.
                    </span>
                  </label>
                </div>
                <details className="mt-3 rounded-xl border border-[#E3EAE7] bg-[#F6F8F7] px-4 py-3 text-xs sm:text-sm text-[#04251C]">
                  <summary className="cursor-pointer font-semibold text-[#063B2C] select-none leading-relaxed">
                    📋 متطلبات الربط الرسمي لاحقاً ({formChecklist.modeBadge}) وتحديث الأسعار وفوترة ميتا
                  </summary>
                  <div className="mt-3 space-y-3 border-t border-[#E3EAE7] pt-3">
                    <p className="rounded-lg border border-[#C9A44C]/45 bg-[#FFFBF0] px-3 py-2 text-xs text-[#04251C] leading-relaxed">
                      ✨ {formChecklist.subtitle}
                    </p>
                    <ol className="space-y-2 pr-1">
                      {formChecklist.steps.map((step, idx) => (
                        <li key={idx} className="flex items-start gap-2.5 text-xs text-[#04251C] leading-relaxed">
                          <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#063B2C] text-[11px] font-bold text-[#E5CC8C]">
                            {idx + 1}
                          </span>
                          <span>{step}</span>
                        </li>
                      ))}
                    </ol>
                    <div className="rounded-lg border border-[#063B2C]/20 bg-white px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                      <span dir="ltr" className="font-mono text-xs font-semibold text-[#04251C] break-all">
                        {formChecklist.metaAdminEmail}
                      </span>
                      <button
                        type="button"
                        onClick={() => copy("meta-email-form", formChecklist.metaAdminEmail)}
                        className="rounded-lg border border-[#063B2C]/25 bg-[#E6F4EE] hover:bg-[#d5ece2] px-2.5 py-1 text-[11px] font-semibold text-[#063B2C] transition cursor-pointer shrink-0"
                      >
                        {copied === "meta-email-form" ? "تم النسخ ✓" : "نسخ الإيميل"}
                      </button>
                    </div>
                    <div className="space-y-2 text-xs leading-relaxed">
                      <p className="rounded-lg border border-[#E3EAE7] bg-white px-3 py-2 text-[#4D615A]">
                        💳 {formChecklist.billingNote}
                      </p>
                      <p className="rounded-lg border border-[#E3EAE7] bg-white px-3 py-2 text-[#4D615A]">
                        🔄 {formChecklist.updatesNote}
                      </p>
                    </div>
                  </div>
                </details>
              </fieldset>
            </section>

            {/* Section 3 */}
            <section className={cardCls}>
              <SectionTitle
                n={3}
                title="المنتجات أو الخدمات والأسعار"
                sub="الأسعار هنا هي التي يلتزم بها المساعد حرفياً — بدون اختراع أي سعر أو عرض."
              />
              <div className="grid gap-2 sm:grid-cols-2">
                {(
                  [
                    ["manual", "إدخال المنتجات أو الخدمات هنا"],
                    ["whatsapp_attachment", "سأرسل قائمة الأسعار أو المنيو (PDF أو صور) عبر واتساب"],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={pricingMode === mode}
                    onClick={() => setPricingMode(mode)}
                    className={`rounded-xl border px-3.5 py-2.5 text-sm font-semibold transition cursor-pointer ${
                      pricingMode === mode
                        ? "border-[#063B2C] bg-[#063B2C] text-white"
                        : "border-[#E3EAE7] bg-white text-[#4D615A] hover:bg-[#F6F8F7]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {pricingMode === "whatsapp_attachment" ? (
                <p className="rounded-xl border border-[#C9A44C]/55 bg-[#FFFBF0] px-4 py-3 text-sm text-[#04251C] leading-relaxed">
                  📎 بعد اعتماد الاستمارة سيظهر لكم زر مباشر لإرسال ملف قائمة الأسعار (PDF أو صور) إلى فريق رَدّك
                  على واتساب مباشرة.
                </p>
              ) : (
                <div className="space-y-3">
                  {services.map((row, idx) => (
                    <div
                      key={row.id}
                      className="rounded-xl border border-[#E3EAE7] bg-[#F6F8F7]/70 p-3.5 space-y-3"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-bold text-[#04251C]">منتج / خدمة {idx + 1}</span>
                        {services.length > 1 && (
                          <button
                            type="button"
                            className="text-xs text-rose-600 hover:text-rose-800 cursor-pointer"
                            onClick={() => setServices((rows) => rows.filter((r) => r.id !== row.id))}
                          >
                            حذف
                          </button>
                        )}
                      </div>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <input
                          className={inputCls}
                          value={row.name}
                          onChange={(e) => updateService(row.id, { name: e.target.value })}
                          placeholder={examples.item}
                          aria-label="اسم المنتج أو الخدمة"
                        />
                        <div className="flex gap-2">
                          <input
                            className={inputCls}
                            inputMode="decimal"
                            value={row.price}
                            onChange={(e) => updateService(row.id, { price: e.target.value })}
                            placeholder="السعر بالريال"
                            aria-label="السعر بالريال"
                          />
                          <select
                            className={`${inputCls} max-w-[9rem]`}
                            value={row.priceType}
                            onChange={(e) =>
                              updateService(row.id, { priceType: e.target.value as PriceType })
                            }
                            aria-label="نوع السعر"
                          >
                            <option value="fixed">سعر ثابت</option>
                            <option value="from">يبدأ من</option>
                          </select>
                        </div>
                        <input
                          className={inputCls}
                          value={row.duration}
                          onChange={(e) => updateService(row.id, { duration: e.target.value })}
                          placeholder="المدة (اختياري، مثال: 45 دقيقة أو 2–3 أيام)"
                          aria-label="المدة"
                        />
                        <input
                          className={inputCls}
                          value={row.offerNote}
                          onChange={(e) => updateService(row.id, { offerNote: e.target.value })}
                          placeholder="ملاحظة العرض (اختياري)"
                          aria-label="ملاحظة العرض"
                        />
                        {row.offerNote.trim() && (
                          <div>
                            <label className="block text-xs font-semibold text-[#4D615A] mb-1">
                              تاريخ انتهاء العرض
                            </label>
                            <input
                              type="date"
                              dir="ltr"
                              className={inputCls}
                              value={row.offerEndsAt}
                              onChange={(e) => updateService(row.id, { offerEndsAt: e.target.value })}
                              aria-label="تاريخ انتهاء العرض"
                            />
                            <p className={hintCls}>بعد هذا التاريخ لن يذكر المساعد العرض نهائياً.</p>
                          </div>
                        )}
                      </div>
                      {branchOptions.length > 1 && (
                        <div className="flex flex-wrap items-center gap-3 text-sm text-[#04251C]">
                          <span className="text-xs font-semibold text-[#4D615A]">متوفرة في:</span>
                          {branchOptions.map((b) => (
                            <label key={b} className="inline-flex items-center gap-1.5 cursor-pointer">
                              <input
                                type="checkbox"
                                className="h-4 w-4 accent-[#063B2C]"
                                checked={row.branches.includes(b)}
                                onChange={(e) =>
                                  updateService(row.id, {
                                    branches: e.target.checked
                                      ? [...row.branches, b]
                                      : row.branches.filter((x) => x !== b),
                                  })
                                }
                              />
                              {b}
                            </label>
                          ))}
                          <span className={hintCls}>(بدون اختيار = جميع الفروع)</span>
                        </div>
                      )}
                    </div>
                  ))}
                  <button
                    type="button"
                    className={btnSecondary}
                    onClick={() => setServices((rows) => [...rows, newRow()])}
                  >
                    + إضافة منتج أو خدمة
                  </button>
                </div>
              )}
            </section>

            {/* Section 4 */}
            <section className={cardCls}>
              <SectionTitle n={4} title="اعتماد البيانات" />
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className={labelCls} htmlFor="approverName">اسم المعتمد *</label>
                  <input
                    id="approverName"
                    className={inputCls}
                    value={approverName}
                    onChange={(e) => setApproverName(e.target.value)}
                    placeholder="الاسم الكريم"
                  />
                </div>
                <div>
                  <label className={labelCls} htmlFor="approverRole">الصفة / المنصب *</label>
                  <input
                    id="approverRole"
                    className={inputCls}
                    value={approverRole}
                    onChange={(e) => setApproverRole(e.target.value)}
                    placeholder="مثال: صاحب النشاط أو المدير"
                  />
                </div>
              </div>
              <label className="flex items-start gap-3 rounded-xl border border-[#E3EAE7] bg-[#F6F8F7] p-3.5 text-sm text-[#04251C] cursor-pointer">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[#063B2C]"
                  checked={approved}
                  onChange={(e) => setApproved(e.target.checked)}
                />
                <span>
                  أقرّ بأن الأسعار والمنتجات والخدمات والسياسات المذكورة معتمدة من إدارة النشاط للرد بها عبر المساعد الذكي
                  (رَدّك).
                </span>
              </label>
              <p className={hintCls}>يُسجَّل وقت الاعتماد تلقائياً بتوقيت الرياض عند الإرسال.</p>
            </section>

            {issues.length > 0 && (
              <div
                id="onboard-issues"
                role="alert"
                className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900"
              >
                <p className="font-bold mb-1.5">فضلاً راجعوا الحقول التالية:</p>
                <ul className="list-disc pr-5 space-y-0.5">
                  {issues.map((i) => (
                    <li key={i}>{describeIssue(i)}</li>
                  ))}
                </ul>
              </div>
            )}

            {submitError && (
              <div
                role="alert"
                className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900 font-medium"
              >
                {submitError}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-2xl bg-[#063B2C] hover:bg-[#04251C] disabled:opacity-60 px-6 py-4 text-base font-bold text-white shadow-md transition cursor-pointer border border-[#C9A44C]/40"
            >
              {submitting ? "جاري إرسال واعتماد البيانات..." : "اعتماد وإرسال طلب النسخة التجريبية ✨"}
            </button>
            {/* New tab, so opening a link never discards what was typed in the form. */}
            <p className="text-center text-xs leading-relaxed text-[#4D615A]">
              بإرسال الاستمارة أنت توافق على{" "}
              <a href="/terms" target="_blank" rel="noopener noreferrer" className="font-semibold text-[#063B2C] underline underline-offset-4">
                الشروط والأحكام
              </a>{" "}
              و
              <a href="/privacy" target="_blank" rel="noopener noreferrer" className="font-semibold text-[#063B2C] underline underline-offset-4">
                سياسة الخصوصية
              </a>
            </p>
          </form>
        )}

        <footer className="pb-6 text-center text-xs text-[#4D615A]">
          رَدّك — موظف واتساب ذكي لنشاطك 24 ساعة •{" "}
          <span dir="ltr">raddak.app</span>
        </footer>
      </main>
    </div>
  );
}
