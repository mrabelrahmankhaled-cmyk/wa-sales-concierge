import type { Metadata } from "next";
import Link from "next/link";
import BrandMark from "@/components/landing/BrandMark";
import HeroConversation from "@/components/landing/HeroConversation";
import { AnnouncementBar, HeroOffer, OFFER } from "@/components/landing/LaunchOffer";
import SiteHeader from "@/components/landing/SiteHeader";
import LegalLinks from "@/components/landing/LegalLinks";
import { plexArabic } from "@/components/landing/fonts";
import { SITE_DESCRIPTION, SITE_NAME, SITE_TITLE } from "@/components/landing/seo";
import { WHATSAPP_DISPLAY, WHATSAPP_URL } from "@/components/landing/tokens";

const TITLE = SITE_TITLE;
const DESCRIPTION = SITE_DESCRIPTION;

const JSON_LD = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": "https://raddak.app/#organization",
      name: SITE_NAME,
      alternateName: "Raddak",
      url: "https://raddak.app",
      logo: { "@type": "ImageObject", url: "https://raddak.app/icon", width: 192, height: 192 },
      description: DESCRIPTION,
      email: "raddaksa@gmail.com",
      areaServed: "SA",
      contactPoint: {
        "@type": "ContactPoint",
        telephone: "+966-59-414-9566",
        contactType: "sales",
        areaServed: "SA",
        availableLanguage: ["ar", "en"],
      },
    },
    {
      "@type": "WebSite",
      "@id": "https://raddak.app/#website",
      url: "https://raddak.app",
      name: SITE_NAME,
      alternateName: ["Raddak", "ردك", "raddak.app"],
      inLanguage: "ar-SA",
      publisher: { "@id": "https://raddak.app/#organization" },
    },
    {
      "@type": "SoftwareApplication",
      "@id": "https://raddak.app/#software",
      name: "رَدّك — أتمتة خدمة عملاء ومبيعات واتساب للأنشطة التجارية",
      applicationCategory: "BusinessApplication",
      applicationSubCategory: "WhatsApp customer service and sales automation (B2B SaaS)",
      audience: { "@type": "BusinessAudience", audienceType: "الأنشطة التجارية" },
      operatingSystem: "Web / WhatsApp",
      inLanguage: "ar-SA",
      description: DESCRIPTION,
      provider: { "@id": "https://raddak.app/#organization" },
      offers: {
        "@type": "Offer",
        price: "490",
        priceCurrency: "SAR",
        priceSpecification: {
          "@type": "UnitPriceSpecification",
          price: "490",
          priceCurrency: "SAR",
          unitCode: "MON",
          billingIncrement: 1,
        },
        areaServed: "SA",
        availability: "https://schema.org/InStock",
        url: "https://raddak.app/onboard",
      },
    },
  ],
};

export const metadata: Metadata = {
  metadataBase: new URL("https://raddak.app"),
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/" },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: "/",
    siteName: SITE_NAME,
    locale: "ar_SA",
    type: "website",
    images: [{ url: "/opengraph-image", width: 1200, height: 630, alt: TITLE }],
  },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, images: ["/opengraph-image"] },
};

const SERVICES = [
  {
    title: "رد في ثوانٍ بلهجة عميلك 24/7",
    body: "يجاوب على الأسعار والتوفر والعروض والفروع وأوقات الدوام بأسلوب نشاطكم، حتى آخر الليل وفي الإجازات.",
  },
  {
    title: "يستقبل الطلبات والحجوزات",
    body: "يجمع اسم العميل ورقم جواله وتفاصيل الطلب أو الموعد، ويسلّمها لفريقكم مرتبة وجاهزة للتأكيد.",
  },
  {
    title: "بياناتكم وحسابكم ملككم",
    body: "التشغيل على رقم واتساب وحساب ميتا الخاصين بنشاطكم، وبيانات عملائكم تصل لفريقكم فقط.",
  },
  {
    title: "تجهيز بدون تعقيد تقني",
    body: "فريق رَدّك يجهّز المساعد بمنتجاتكم وأسعاركم ومواعيدكم ويشغّله عن بُعد، مع دعم فني مستمر.",
  },
];

const BUSINESS_TYPES = ["المتاجر", "المطاعم", "الصالونات", "العيادات", "وأي نشاط على واتساب"];

const STEPS = [
  {
    n: "01",
    title: "اربط واتساب نشاطك",
    body: "على رقمكم الحالي أو رقم جديد مخصص، وفريق رَدّك يتولى الإعداد معكم خطوة بخطوة.",
  },
  {
    n: "02",
    title: "زوّده بمعلومات نشاطك",
    body: "منتجاتكم أو خدماتكم وأسعاركم ومواعيدكم، عبر استمارة تاخذ دقائق أو ملف ترسلونه على واتساب.",
  },
  {
    n: "03",
    title: "يبدأ يرد ويبيع عنك",
    body: "يجاوب عملاءكم ويستقبل الطلبات والحجوزات تلقائياً على مدار الساعة، وفريقكم يتدخل متى ما أراد.",
  },
];

const WHY_RADDAK = [
  {
    title: "ربط واتساب الرسمي من ميتا",
    latinNote: "(Meta Cloud API)",
    body: "أمان واستقرار لرقم نشاطك التجاري بالطريقة المعتمدة رسمياً.",
  },
  {
    title: "تجهيز وتحديث كامل عنك",
    body: "نجهّز المساعد ببيانات نشاطك وأسعارك ونحدّث عروضك مستقبلاً عنك، بدون ما تضيع وقتك في تدريب بوتات أو لوحات معقدة.",
  },
  {
    title: "تجربة حية قبل الدفع",
    body: "نجهّز لك نسخة تجريبية ببيانات نشاطك الحقيقية تختبرها بنفسك قبل ما تدفع ريال واحد.",
  },
  {
    title: "لهجة سعودية طبيعية، وطلبات وحجوزات 24/7",
    body: "يرد كموظف سعودي محترف، ويحوّل لك الطلبات والحجوزات مرتّبة.",
  },
];

const btnPrimary =
  "inline-flex items-center justify-center rounded-md bg-[#063B2C] px-6 py-3.5 text-[15px] font-semibold text-white transition-colors hover:bg-[#04251C] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#063B2C]";
const btnSecondary =
  "inline-flex items-center justify-center rounded-md border border-[#063B2C] bg-white px-6 py-3.5 text-[15px] font-semibold text-[#063B2C] transition-colors hover:bg-[#F6F8F7] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#063B2C]";

export default function HomePage() {
  return (
    <div className={`${plexArabic.className} min-h-screen bg-white text-[#04251C] antialiased`}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(JSON_LD) }}
      />
      <AnnouncementBar />
      <SiteHeader />

      <main>
        {/* ── Hero ───────────────────────────────────────────── */}
        <section className="mx-auto grid max-w-6xl items-center gap-12 px-5 pb-16 pt-8 sm:px-8 md:pt-16 lg:grid-cols-[1.05fr_1fr] lg:gap-16 lg:pb-24 lg:pt-14">
          <div>
            <h1 className="max-w-[16ch] text-[2.1rem] font-bold leading-[1.3] sm:text-5xl sm:leading-[1.25]">
              موظف واتساب ذكي يرد عن نشاطك 24 ساعة
            </h1>
            <ul aria-label="الأنشطة التي نخدمها" className="mt-4 flex flex-wrap gap-2">
              {BUSINESS_TYPES.map((type) => (
                <li
                  key={type}
                  className="rounded-md border border-[#E3EAE7] bg-[#F6F8F7] px-3 py-1 text-sm font-medium text-[#063B2C]"
                >
                  {type}
                </li>
              ))}
            </ul>
            <p className="mt-4 max-w-[58ch] text-base leading-[1.85] text-[#4D615A] sm:text-lg sm:leading-[1.95]">
              يرد على عملائك في ثوانٍ وبلهجتهم، ويستقبل الطلبات والحجوزات تلقائياً. بدون راتب ولا إجازات ولا دوام 8
              ساعات.
            </p>
            <div className="mt-6 flex flex-col gap-3 sm:flex-row">
              <Link href="/onboard" className={btnPrimary}>
                سجّل بيانات نشاطك لتجربة مجانية
              </Link>
              <a href={WHATSAPP_URL} target="_blank" rel="noopener noreferrer" className={btnSecondary}>
                تواصل عبر واتساب
              </a>
            </div>
            <HeroOffer />
          </div>

          <HeroConversation />
        </section>

        {/* ── Service ────────────────────────────────────────── */}
        <section id="service" className="scroll-mt-28 border-t border-[#E3EAE7] bg-[#F6F8F7] md:scroll-mt-20">
          <div className="mx-auto max-w-6xl px-5 py-20 sm:px-8 lg:py-24">
            <div className="max-w-2xl">
              <h2 className="text-3xl font-bold leading-snug sm:text-[2.1rem]">ما الذي يقدمه رَدّك لنشاطكم</h2>
              <p className="mt-4 max-w-[60ch] text-[17px] leading-[1.9] text-[#4D615A]">
                موظف خدمة عملاء ومبيعات على واتساب، يلتزم بمنتجاتكم وأسعاركم المعتمدة فقط، ويسلّم فريقكم طلبات وحجوزات
                جاهزة للتأكيد.
              </p>
            </div>

            <div className="mt-12 grid gap-px overflow-hidden border border-[#E3EAE7] bg-[#E3EAE7] sm:grid-cols-2">
              {SERVICES.map((s, i) => (
                <article key={s.title} className="bg-white p-7 sm:p-9">
                  <p className="text-sm font-medium text-[#4D615A] tabular-nums" dir="ltr" style={{ textAlign: "right" }}>
                    {String(i + 1).padStart(2, "0")}
                  </p>
                  <h3 className="mt-3 text-xl font-semibold leading-snug">{s.title}</h3>
                  <p className="mt-3 max-w-[52ch] text-base leading-[1.9] text-[#4D615A]">{s.body}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* ── How it works ───────────────────────────────────── */}
        <section id="how-it-works" className="scroll-mt-28 border-t border-[#E3EAE7] md:scroll-mt-20">
          <div className="mx-auto max-w-6xl px-5 py-20 sm:px-8 lg:py-24">
            <h2 className="text-3xl font-bold leading-snug sm:text-[2.1rem]">آلية العمل</h2>
            <p className="mt-4 max-w-[60ch] text-[17px] leading-[1.9] text-[#4D615A]">
              ثلاث خطوات بسيطة، وقبل أي دفع نجهّز لكم خلال 24 ساعة نسخة تجريبية حية ببيانات نشاطكم.
            </p>

            <ol className="mt-12 grid gap-10 md:grid-cols-3 md:gap-0">
              {STEPS.map((step, i) => (
                <li
                  key={step.n}
                  className={`border-t border-[#04251C] pt-6 md:pe-10 ${i > 0 ? "md:ps-10 md:border-s md:border-s-[#E3EAE7]" : ""}`}
                >
                  <span className="block text-4xl font-light text-[#063B2C] tabular-nums" dir="ltr" style={{ textAlign: "right" }}>
                    {step.n}
                  </span>
                  <h3 className="mt-5 text-xl font-semibold leading-snug">{step.title}</h3>
                  <p className="mt-3 max-w-[44ch] text-base leading-[1.9] text-[#4D615A]">{step.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* ── Why Raddak ─────────────────────────────────────── */}
        <section id="why-raddak" className="scroll-mt-28 border-t border-[#E3EAE7] bg-[#F6F8F7] md:scroll-mt-20">
          <div className="mx-auto grid max-w-6xl gap-10 px-5 py-20 sm:px-8 lg:grid-cols-[1fr_2fr] lg:gap-16 lg:py-24">
            <h2 className="text-3xl font-bold leading-snug sm:text-[2.1rem]">لماذا رَدّك؟</h2>
            <ul className="divide-y divide-[#E3EAE7] border-y border-[#E3EAE7]">
              {WHY_RADDAK.map((point) => (
                <li key={point.title} className="grid gap-2 py-6 md:grid-cols-[1fr_1.5fr] md:gap-8">
                  <h3 className="text-lg font-semibold leading-snug text-[#063B2C]">
                    {point.title}
                    {point.latinNote && (
                      <>
                        {" "}
                        <span dir="ltr" className="inline-block whitespace-nowrap">
                          {point.latinNote}
                        </span>
                      </>
                    )}
                  </h3>
                  <p className="text-base leading-[1.9] text-[#4D615A]">{point.body}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* ── Onboarding CTA band ───────────────────────────── */}
        <section className="bg-[#063B2C]">
          <div className="mx-auto max-w-6xl px-5 py-16 sm:px-8 lg:py-20">
            <div className="flex flex-col gap-8 border border-[#C9A44C]/45 px-6 py-10 sm:px-10 md:flex-row md:items-center md:justify-between lg:px-14">
              <div className="max-w-[56ch]">
                <h2 className="text-2xl font-bold leading-snug text-white sm:text-3xl">
                  جرّب رَدّك ببيانات نشاطك قبل الاشتراك
                </h2>
                <p className="mt-4 text-lg font-semibold leading-relaxed text-[#E5CC8C]">
                  490 ريال/شهرياً بدلاً من 890 ريال/شهرياً مع تأسيس مجاني لأول 5 أنشطة تجارية
                </p>
                <p className="mt-4 text-[17px] leading-[1.9] text-white/75">
                  عبّوا استمارة النشاط، ونجهّز لكم خلال 24 ساعة نسخة تجريبية مجانية تعمل بمنتجاتكم أو خدماتكم وأسعاركم
                  الفعلية، تجربونها بأنفسكم قبل أي دفع.
                </p>
                <p className="mt-3 text-sm leading-relaxed text-white/55">{OFFER.scopeNote}</p>
              </div>
              <Link
                href="/onboard"
                className="inline-flex shrink-0 items-center justify-center rounded-md bg-white px-6 py-3.5 text-[15px] font-semibold text-[#063B2C] transition-colors hover:bg-[#F6F8F7] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                ابدأ تعبئة استمارة التجربة المجانية
              </Link>
            </div>
          </div>
        </section>

        {/* ── Contact ────────────────────────────────────────── */}
        <section id="contact" className="scroll-mt-28 md:scroll-mt-20">
          <div className="mx-auto grid max-w-6xl gap-10 px-5 py-20 sm:px-8 md:grid-cols-[1.2fr_1fr] md:items-end lg:py-24">
            <div>
              <h2 className="text-3xl font-bold leading-snug sm:text-[2.1rem]">تواصل معنا</h2>
              <p className="mt-4 max-w-[56ch] text-[17px] leading-[1.9] text-[#4D615A]">
                لأي استفسار عن رَدّك أو لترتيب التجربة المجانية لنشاطكم، راسلونا مباشرة على واتساب أو ابدأوا
                بتعبئة الاستمارة.
              </p>
              <p className="mt-6 text-sm leading-relaxed text-[#4D615A]">
                نخدم المتاجر والمطاعم والصالونات والعيادات وكل نشاط تجاري على واتساب في السعودية. التشغيل والدعم الفني عن بُعد.
              </p>
            </div>

            <div className="flex flex-col gap-3">
              <a
                href={WHATSAPP_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-between gap-4 rounded-md border border-[#E3EAE7] px-5 py-4 transition-colors hover:border-[#063B2C]"
              >
                <span className="text-[15px] font-semibold text-[#04251C]">واتساب</span>
                <span className="text-[15px] font-medium text-[#063B2C] tabular-nums" dir="ltr">
                  {WHATSAPP_DISPLAY}
                </span>
              </a>
              <Link href="/onboard" className={btnPrimary}>
                استمارة تفعيل نشاطك
              </Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#E3EAE7]">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-5 py-8 text-sm text-[#4D615A] sm:flex-row sm:px-8">
          <div className="flex items-center gap-2.5">
            <BrandMark size={26} />
            <span className="font-semibold text-[#04251C]">رَدّك</span>
          </div>
          <LegalLinks />
          <p>
            © {new Date().getFullYear()} رَدّك — <span dir="ltr">raddak.app</span>
          </p>
        </div>
      </footer>
    </div>
  );
}
