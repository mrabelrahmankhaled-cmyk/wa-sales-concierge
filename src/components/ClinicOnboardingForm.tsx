"use client";

import { useMemo, useState } from "react";
import {
  buildClinicFilesFromOnboarding,
  buildIntakeFile,
  buildOnboardingSummaryText,
  buildOnboardingWhatsAppPayload,
  buildOnboardingWhatsAppUrl,
  ClinicOnboardingError,
  formatOnboardingAgentPrompt,
  formatRiyadhTimestamp,
  suggestClinicSlug,
  WEEKDAY_LABELS_AR,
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
}

const ISSUE_LABELS: Record<string, string> = {
  clinicName_required: "اسم العيادة مطلوب",
  city_required: "المدينة مطلوبة",
  workingHours_required: "ساعات العمل مطلوبة",
  cancellationPolicy_required: "سياسة الإلغاء/التعديل مطلوبة",
  receptionEmail_invalid: "إيميل الاستقبال غير صحيح",
  approverName_required: "اسم المعتمد مطلوب",
  approverRole_required: "الصفة / المنصب مطلوبة",
};

function describeIssue(issue: string): string {
  if (ISSUE_LABELS[issue]) return ISSUE_LABELS[issue];
  if (issue.startsWith("approval_required")) return "يرجى تأكيد إقرار اعتماد البيانات من إدارة العيادة";
  if (issue.startsWith("services_required")) return "أضيفوا خدمة واحدة على الأقل أو اختاروا إرسال قائمة الأسعار عبر واتساب";
  if (issue.startsWith("slug_reserved")) return 'المعرّف اللاتيني لا يمكن أن يبدأ بـ "demo-"';
  if (issue.startsWith("slug_invalid")) return "المعرّف اللاتيني يقبل حروفاً إنجليزية صغيرة وأرقاماً وشرطات فقط";
  const svc = issue.match(/^service_(\d+)_(\w+)/);
  if (svc) {
    const n = svc[1];
    const map: Record<string, string> = {
      name: `الخدمة ${n}: الاسم مطلوب`,
      price: `الخدمة ${n}: السعر غير صحيح`,
      offerEndsAt: `الخدمة ${n}: تاريخ انتهاء العرض غير صحيح`,
      unknown: `الخدمة ${n}: فرع غير موجود في قائمة الفروع`,
    };
    return map[svc[2]] ?? `الخدمة ${n}: بيانات غير صحيحة`;
  }
  return issue;
}

const inputCls =
  "w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20";
const labelCls = "block text-sm font-semibold text-slate-700 mb-1.5";
const hintCls = "mt-1 text-xs text-slate-500 leading-relaxed";
const cardCls = "rounded-2xl border border-slate-200/80 bg-white p-5 sm:p-6 shadow-sm space-y-4";
const btnSecondary =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-teal-600/30 bg-teal-50 px-4 py-2.5 text-sm font-semibold text-teal-800 hover:bg-teal-100 transition cursor-pointer";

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
    <div className="flex items-start gap-3">
      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-teal-600 text-sm font-bold text-white">
        {n}
      </span>
      <div>
        <h2 className="text-base sm:text-lg font-bold text-slate-900">{title}</h2>
        {sub && <p className="text-xs sm:text-sm text-slate-500 mt-0.5">{sub}</p>}
      </div>
    </div>
  );
}

export default function ClinicOnboardingForm({ devMode, whatsappNumber }: Props) {
  // Section 1
  const [clinicName, setClinicName] = useState("");
  const [slug, setSlug] = useState("");
  const [city, setCity] = useState("");
  const [branches, setBranches] = useState<string[]>([""]);
  const [receptionEmail, setReceptionEmail] = useState("");
  const [receptionPhone, setReceptionPhone] = useState("");
  // Section 2
  const [workingHours, setWorkingHours] = useState("");
  const [closedWeekdays, setClosedWeekdays] = useState<number[]>([5]);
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

  const [issues, setIssues] = useState<string[]>([]);
  const [result, setResult] = useState<{
    submission: ClinicOnboardingSubmission;
    files: ClinicOnboardingFiles;
    whatsapp: { text: string; truncated: boolean };
  } | null>(null);
  const [copied, setCopied] = useState<string>("");

  const cleanBranches = useMemo(
    () => Array.from(new Set(branches.map((b) => b.trim()).filter(Boolean))),
    [branches]
  );
  const branchOptions = cleanBranches.length > 0 ? cleanBranches : city.trim() ? [city.trim()] : [];
  const suggestedSlug = clinicName.trim() ? suggestClinicSlug(clinicName, city) : "";

  const updateService = (id: number, patch: Partial<ServiceRow>) =>
    setServices((rows) => rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const buildSubmission = (): ClinicOnboardingSubmission => ({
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
        price: r.price.trim() === "" ? Number.NaN : Number(r.price.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))),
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

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const submission = buildSubmission();
    try {
      const files = buildClinicFilesFromOnboarding(submission);
      const finalSubmission = { ...submission, slug: files.slug };
      setIssues([]);
      setResult({ submission: finalSubmission, files, whatsapp: buildOnboardingWhatsAppPayload(finalSubmission) });
      setTimeout(() => document.getElementById("onboard-result")?.scrollIntoView({ behavior: "smooth" }), 50);
    } catch (err) {
      setResult(null);
      setIssues(err instanceof ClinicOnboardingError ? err.issues : [String(err)]);
      setTimeout(() => document.getElementById("onboard-issues")?.scrollIntoView({ behavior: "smooth" }), 50);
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

  return (
    <main className="min-h-screen bg-gradient-to-b from-teal-50 via-slate-50 to-white px-4 py-8 sm:py-12">
      <div className="mx-auto max-w-3xl space-y-6">
        <header className="text-center space-y-2">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-teal-600 text-2xl font-bold text-white shadow-md">
            ر
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">استمارة تفعيل عيادة جديدة</h1>
          <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
            رَدّك — موظفة الاستقبال والحجوزات الذكية على واتساب. عبّوا بيانات العيادة المعتمدة، وبنجهّز مساعدكم
            خلال وقت قصير 🌿
          </p>
          <p className="text-xs text-slate-500">
            🔒 الاستمارة تعمل بالكامل داخل متصفحكم — لا يتم حفظ أي بيانات على خوادمنا.
          </p>
        </header>

        <form onSubmit={onSubmit} className="space-y-6" noValidate>
          {/* Section 1 */}
          <section className={cardCls}>
            <SectionTitle n={1} title="البيانات الأساسية" />
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className={labelCls} htmlFor="clinicName">اسم العيادة *</label>
                <input id="clinicName" className={inputCls} value={clinicName} onChange={(e) => setClinicName(e.target.value)} placeholder="مثال: عيادات النخبة للجلدية والتجميل" />
              </div>
              <div>
                <label className={labelCls} htmlFor="city">المدينة *</label>
                <input id="city" className={inputCls} value={city} onChange={(e) => setCity(e.target.value)} placeholder="مثال: الرياض" />
              </div>
            </div>

            <div>
              <span className={labelCls}>الفروع</span>
              <div className="space-y-2">
                {branches.map((b, i) => (
                  <div key={i} className="flex gap-2">
                    <input
                      className={inputCls}
                      value={b}
                      onChange={(e) => setBranches((list) => list.map((x, j) => (j === i ? e.target.value : x)))}
                      placeholder={`مثال: فرع ${i === 0 ? "حي الملقا" : "حي النرجس"}`}
                      aria-label={`الفرع ${i + 1}`}
                    />
                    {branches.length > 1 && (
                      <button type="button" className="shrink-0 rounded-xl border border-slate-200 px-3 text-slate-500 hover:bg-slate-50 cursor-pointer" onClick={() => setBranches((list) => list.filter((_, j) => j !== i))} aria-label="حذف الفرع">
                        ✕
                      </button>
                    )}
                  </div>
                ))}
              </div>
              <button type="button" className="mt-2 text-sm font-semibold text-teal-700 hover:text-teal-900 cursor-pointer" onClick={() => setBranches((list) => [...list, ""])}>
                + إضافة فرع
              </button>
              <p className={hintCls}>إذا تُركت فارغة سنستخدم اسم المدينة كفرع واحد.</p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className={labelCls} htmlFor="receptionEmail">إيميل الاستقبال لاستلام الحجوزات</label>
                <input id="receptionEmail" type="email" dir="ltr" className={`${inputCls} text-left`} value={receptionEmail} onChange={(e) => setReceptionEmail(e.target.value)} placeholder="reception@clinic.sa" />
              </div>
              <div>
                <label className={labelCls} htmlFor="receptionPhone">رقم هاتف الاستقبال</label>
                <input id="receptionPhone" type="tel" dir="ltr" className={`${inputCls} text-left`} value={receptionPhone} onChange={(e) => setReceptionPhone(e.target.value)} placeholder="05XXXXXXXX" />
              </div>
            </div>
            <p className="rounded-xl bg-teal-50 px-3.5 py-2.5 text-xs text-teal-900 leading-relaxed">
              🔐 الإيميل ورقم الهاتف للإعداد التشغيلي فقط (استلام طلبات الحجز والتنسيق معكم)، ولا يظهران للمراجعين
              ولا يُحفظان في ملفات المساعد.
            </p>

            {devMode && (
              <div>
                <label className={labelCls} htmlFor="slug">المعرّف اللاتيني (slug) — اختياري</label>
                <input id="slug" dir="ltr" className={`${inputCls} text-left font-mono`} value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} placeholder={suggestedSlug || "clinic-riyadh"} />
                <p className={hintCls}>المقترح تلقائياً: <span className="font-mono">{suggestedSlug || "—"}</span></p>
              </div>
            )}
          </section>

          {/* Section 2 */}
          <section className={cardCls}>
            <SectionTitle n={2} title="أوقات العمل والسياسات" />
            <div>
              <label className={labelCls} htmlFor="workingHours">ساعات العمل *</label>
              <input id="workingHours" className={inputCls} value={workingHours} onChange={(e) => setWorkingHours(e.target.value)} placeholder="مثال: من السبت إلى الخميس، 10 صباحاً - 10 مساءً" />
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
                      onClick={() => setClosedWeekdays((list) => (on ? list.filter((d) => d !== day) : [...list, day]))}
                      className={`rounded-full border px-3.5 py-1.5 text-sm transition cursor-pointer ${on ? "border-teal-600 bg-teal-600 text-white" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"}`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <span className={labelCls}>التقسيط</span>
              <div className="flex flex-wrap gap-4 text-sm text-slate-700">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" className="h-4 w-4 accent-teal-600" checked={tabby} onChange={(e) => setTabby(e.target.checked)} /> تابي (Tabby)
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" className="h-4 w-4 accent-teal-600" checked={tamara} onChange={(e) => setTamara(e.target.checked)} /> تمارا (Tamara)
                </label>
              </div>
              <input className={`${inputCls} mt-2`} value={installmentsNote} onChange={(e) => setInstallmentsNote(e.target.value)} placeholder="ملاحظة إضافية (اختياري): مثال: التقسيط متاح للباقات فوق 1000 ريال" aria-label="ملاحظة التقسيط" />
            </div>

            <div>
              <label className={labelCls} htmlFor="cancellationPolicy">سياسة الإلغاء / التعديل *</label>
              <textarea id="cancellationPolicy" rows={2} className={inputCls} value={cancellationPolicy} onChange={(e) => setCancellationPolicy(e.target.value)} placeholder="مثال: يمكن إلغاء أو تعديل الموعد مجاناً قبل 24 ساعة من موعده." />
            </div>

            <fieldset>
              <legend className={labelCls}>ربط الواتساب</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className={`rounded-xl border p-3.5 cursor-pointer transition ${whatsappMode === "new_sim" ? "border-teal-600 bg-teal-50" : "border-slate-200 hover:bg-slate-50"}`}>
                  <span className="flex items-center gap-2 font-semibold text-sm text-slate-900">
                    <input type="radio" name="whatsappMode" className="accent-teal-600" checked={whatsappMode === "new_sim"} onChange={() => setWhatsappMode("new_sim")} />
                    شريحة جديدة
                  </span>
                  <span className={hintCls + " block"}>رقم مخصص للمساعد الذكي — الأسهل والأسرع في التفعيل.</span>
                </label>
                <label className={`rounded-xl border p-3.5 cursor-pointer transition ${whatsappMode === "coexistence" ? "border-teal-600 bg-teal-50" : "border-slate-200 hover:bg-slate-50"}`}>
                  <span className="flex items-center gap-2 font-semibold text-sm text-slate-900">
                    <input type="radio" name="whatsappMode" className="accent-teal-600" checked={whatsappMode === "coexistence"} onChange={() => setWhatsappMode("coexistence")} />
                    ربط رقم العيادة الحالي عبر Coexistence
                  </span>
                  <span className={hintCls + " block"}>
                    يبقى رقمكم الحالي على تطبيق واتساب للأعمال. يُشترط فتح التطبيق على الجوال مرة واحدة على الأقل كل 13
                    يوماً، وسيتم فصل الأجهزة المرتبطة (واتساب ويب/سطح المكتب) عند الربط.
                  </span>
                </label>
              </div>
            </fieldset>
          </section>

          {/* Section 3 */}
          <section className={cardCls}>
            <SectionTitle n={3} title="الخدمات والأسعار" sub="الأسعار هنا هي اللي بيرد بها المساعد حرفياً — لا يخترع أي سعر أو عرض." />
            <div className="grid gap-2 sm:grid-cols-2">
              {([
                ["manual", "إدخال الخدمات هنا"],
                ["whatsapp_attachment", "سأرسل قائمة الأسعار (PDF أو صور) عبر واتساب"],
              ] as const).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={pricingMode === mode}
                  onClick={() => setPricingMode(mode)}
                  className={`rounded-xl border px-3.5 py-2.5 text-sm font-semibold transition cursor-pointer ${pricingMode === mode ? "border-teal-600 bg-teal-600 text-white" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"}`}
                >
                  {label}
                </button>
              ))}
            </div>

            {pricingMode === "whatsapp_attachment" ? (
              <p className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-3 text-sm text-amber-950 leading-relaxed">
                📎 أرسلوا قائمة الأسعار المعتمدة في نفس محادثة الواتساب بعد إرسال الاستمارة. سنجهّز الخدمات منها
                ونرسل لكم رابط تجربة لمراجعتها واعتمادها قبل التشغيل الفعلي.
              </p>
            ) : (
              <div className="space-y-3">
                {services.map((row, idx) => (
                  <div key={row.id} className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-bold text-slate-800">خدمة {idx + 1}</span>
                      {services.length > 1 && (
                        <button type="button" className="text-xs text-rose-600 hover:text-rose-800 cursor-pointer" onClick={() => setServices((rows) => rows.filter((r) => r.id !== row.id))}>
                          حذف
                        </button>
                      )}
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <input className={inputCls} value={row.name} onChange={(e) => updateService(row.id, { name: e.target.value })} placeholder="اسم الخدمة (مثال: ليزر كامل الجسم)" aria-label="اسم الخدمة" />
                      <div className="flex gap-2">
                        <input className={inputCls} inputMode="decimal" value={row.price} onChange={(e) => updateService(row.id, { price: e.target.value })} placeholder="السعر بالريال" aria-label="السعر بالريال" />
                        <select className={`${inputCls} max-w-[9rem]`} value={row.priceType} onChange={(e) => updateService(row.id, { priceType: e.target.value as PriceType })} aria-label="نوع السعر">
                          <option value="fixed">سعر ثابت</option>
                          <option value="from">يبدأ من</option>
                        </select>
                      </div>
                      <input className={inputCls} value={row.duration} onChange={(e) => updateService(row.id, { duration: e.target.value })} placeholder="المدة (اختياري، مثال: 45 دقيقة)" aria-label="المدة" />
                      <input className={inputCls} value={row.offerNote} onChange={(e) => updateService(row.id, { offerNote: e.target.value })} placeholder="ملاحظة العرض (اختياري)" aria-label="ملاحظة العرض" />
                      {row.offerNote.trim() && (
                        <div>
                          <label className="block text-xs font-semibold text-slate-600 mb-1">تاريخ انتهاء العرض</label>
                          <input type="date" dir="ltr" className={inputCls} value={row.offerEndsAt} onChange={(e) => updateService(row.id, { offerEndsAt: e.target.value })} aria-label="تاريخ انتهاء العرض" />
                          <p className={hintCls}>بعد هذا التاريخ لن يذكر المساعد العرض نهائياً.</p>
                        </div>
                      )}
                    </div>
                    {branchOptions.length > 1 && (
                      <div className="flex flex-wrap items-center gap-3 text-sm text-slate-700">
                        <span className="text-xs font-semibold text-slate-600">متوفرة في:</span>
                        {branchOptions.map((b) => (
                          <label key={b} className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              className="h-4 w-4 accent-teal-600"
                              checked={row.branches.includes(b)}
                              onChange={(e) =>
                                updateService(row.id, {
                                  branches: e.target.checked ? [...row.branches, b] : row.branches.filter((x) => x !== b),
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
                <button type="button" className={btnSecondary} onClick={() => setServices((rows) => [...rows, newRow()])}>
                  + إضافة خدمة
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
                <input id="approverName" className={inputCls} value={approverName} onChange={(e) => setApproverName(e.target.value)} />
              </div>
              <div>
                <label className={labelCls} htmlFor="approverRole">الصفة / المنصب *</label>
                <input id="approverRole" className={inputCls} value={approverRole} onChange={(e) => setApproverRole(e.target.value)} placeholder="مثال: مدير العيادة" />
              </div>
            </div>
            <label className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-sm text-slate-800 cursor-pointer">
              <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-teal-600" checked={approved} onChange={(e) => setApproved(e.target.checked)} />
              <span>أقرّ بأن الأسعار والخدمات والسياسات المذكورة معتمدة من إدارة العيادة للرد بها عبر المساعد الذكي (رَدّك).</span>
            </label>
            <p className={hintCls}>يُسجَّل وقت الاعتماد تلقائياً بتوقيت الرياض عند الإرسال.</p>
          </section>

          {issues.length > 0 && (
            <div id="onboard-issues" role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900">
              <p className="font-bold mb-1.5">فضلاً راجعوا الحقول التالية:</p>
              <ul className="list-disc pr-5 space-y-0.5">
                {issues.map((i) => (
                  <li key={i}>{describeIssue(i)}</li>
                ))}
              </ul>
            </div>
          )}

          <button type="submit" className="w-full rounded-2xl bg-teal-600 px-6 py-3.5 text-base font-bold text-white shadow-md hover:bg-teal-700 transition cursor-pointer">
            تجهيز وإرسال الاستمارة
          </button>
        </form>

        {result && (
          <section id="onboard-result" className={`${cardCls} border-teal-300`}>
            <SectionTitle n={5} title="الاستمارة جاهزة ✅" sub={`وقت الاعتماد: ${result.submission.approvedAt}`} />
            {result.whatsapp.truncated && (
              <p className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-3 text-sm text-amber-950 leading-relaxed">
                ⚠️ تفاصيل الاستمارة أطول من حد رسالة الواتساب. فضلاً <strong>حمّلوا ملف البيانات (JSON) أولاً</strong>،
                ثم اضغطوا &quot;إرسال الاستمارة عبر واتساب&quot; وأرفقوا الملف <span className="font-mono" dir="ltr">{intakeFilename}</span> في
                نفس المحادثة.
              </p>
            )}
            <div className="flex flex-col sm:flex-row flex-wrap gap-2">
              <a
                href={buildOnboardingWhatsAppUrl(result.whatsapp.text, whatsappNumber)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#25d366] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#1ebe5a] transition"
              >
                إرسال الاستمارة عبر واتساب
              </a>
              <button type="button" className={btnSecondary} onClick={() => downloadJson(intakeFilename, buildIntakeFile(result.submission))}>
                تحميل ملف البيانات (JSON)
              </button>
              <button type="button" className={btnSecondary} onClick={() => copy("summary", buildOnboardingSummaryText(result.submission))}>
                {copied === "summary" ? "تم النسخ ✓" : "نسخ الملخص"}
              </button>
              {devMode && (
                <button type="button" className={btnSecondary} onClick={() => copy("prompt", formatOnboardingAgentPrompt(result.submission))}>
                  {copied === "prompt" ? "تم النسخ ✓" : "نسخ برومبت جاهز للـ Agent"}
                </button>
              )}
            </div>

            <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-xl bg-slate-50 p-3.5 text-xs text-slate-800 leading-relaxed">
              {buildOnboardingSummaryText(result.submission)}
            </pre>

            {devMode && (
              <div className="space-y-3" dir="ltr">
                <div className="rounded-xl bg-slate-900 p-3.5 text-xs text-emerald-200 font-mono">
                  npm run new-clinic -- --from {intakeFilename}
                </div>
                {result.files.warnings.length > 0 && (
                  <ul className="rounded-xl bg-amber-50 p-3.5 text-xs text-amber-900 list-disc pl-5 space-y-0.5">
                    {result.files.warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                )}
                <details open className="rounded-xl border border-slate-200">
                  <summary className="cursor-pointer px-3.5 py-2 text-sm font-semibold text-slate-700">src/stores/{result.files.slug}/config.json</summary>
                  <pre className="max-h-80 overflow-auto p-3.5 text-xs text-slate-800">{JSON.stringify(result.files.config, null, 2)}</pre>
                </details>
                <details className="rounded-xl border border-slate-200">
                  <summary className="cursor-pointer px-3.5 py-2 text-sm font-semibold text-slate-700">src/stores/{result.files.slug}/catalog.json ({result.files.catalog.length})</summary>
                  <pre className="max-h-80 overflow-auto p-3.5 text-xs text-slate-800">{JSON.stringify(result.files.catalog, null, 2)}</pre>
                </details>
              </div>
            )}
          </section>
        )}

        <footer className="pb-6 text-center text-xs text-slate-400">رَدّك — استقبال وحجوزات عيادتك على واتساب 24 ساعة</footer>
      </div>
    </main>
  );
}
