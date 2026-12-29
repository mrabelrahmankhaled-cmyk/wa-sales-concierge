import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import BrandMark from "@/components/landing/BrandMark";
import LegalLinks from "@/components/landing/LegalLinks";
import { plexArabic } from "@/components/landing/fonts";
import { SITE_NAME } from "@/components/landing/seo";

const TITLE = "الشروط والأحكام | رَدّك";
const DESCRIPTION =
  "شروط استخدام رَدّك لتشغيل مساعد واتساب الذكي في السعودية: التجربة المجانية، الاشتراك الشهري والإلغاء، ملكية رقم الواتساب ورسوم ميتا، والاستخدام المقبول.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/terms" },
  robots: { index: true, follow: true },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: "/terms",
    siteName: SITE_NAME,
    locale: "ar_SA",
    type: "website",
    images: [{ url: "/opengraph-image", width: 1200, height: 630, alt: TITLE }],
  },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, images: ["/opengraph-image"] },
};

const UPDATED_DATE_AR = "29 ديسمبر 2026";
const EMAIL = "raddaksa@gmail.com";
const linkClass = "font-semibold text-[#063B2C] underline underline-offset-4";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3 text-sm leading-[1.9] text-[#4D615A] sm:text-[15px]">
      <h2 className="text-lg font-bold text-[#063B2C]">{title}</h2>
      {children}
    </section>
  );
}

function List({ items }: { items: string[] }) {
  return (
    <ul className="list-disc space-y-2 pr-5">
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  );
}

export default function TermsPage() {
  return (
    <div dir="rtl" className={`${plexArabic.className} min-h-screen bg-[#F6F8F7] text-[#04251C] antialiased`}>
      <header className="border-b border-[#C9A44C]/35 bg-[#04251C] text-white">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <Link href="/" className="flex items-center gap-2.5 transition-opacity hover:opacity-90">
            <BrandMark size={32} />
            <span className="text-lg font-bold">رَدّك</span>
          </Link>
          <Link
            href="/"
            className="rounded-md border border-[#C9A44C]/50 bg-[#063B2C] px-3.5 py-1.5 text-xs font-medium text-[#E5CC8C] transition-colors hover:bg-[#084d3a]"
          >
            العودة للرئيسية
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-5 py-10 sm:px-8 sm:py-14">
        <div className="space-y-8 rounded-2xl border border-[#E3EAE7] bg-white p-6 shadow-xs sm:p-10">
          <div className="border-b border-[#E3EAE7] pb-6">
            <h1 className="text-2xl font-bold sm:text-3xl">الشروط والأحكام</h1>
            <p className="mt-2 text-sm text-[#4D615A]">آخر تحديث: {UPDATED_DATE_AR}</p>
            <p className="mt-4 text-sm leading-[1.9] text-[#4D615A] sm:text-[15px]">
              توضح هذه الشروط العلاقة بين <strong className="text-[#04251C]">رَدّك</strong> (
              <span dir="ltr">raddak.app</span>) والنشاط التجاري المستفيد من الخدمة («العميل»). بدء التجربة أو الاشتراك
              يعني الموافقة عليها.
            </p>
          </div>

          <Section title="1. طبيعة الخدمة">
            <p>
              رَدّك خدمة مُدارة لتشغيل مساعد واتساب ذكي للأنشطة التجارية عبر واجهة ميتا الرسمية{" "}
              <span dir="ltr" className="inline-block whitespace-nowrap">
                (Meta Cloud API)
              </span>
              . تشمل الخدمة تجهيز المساعد ببيانات النشاط وأسعاره، وتحديثها عند طلب العميل. وتعتمد على خدمات أطراف أخرى
              مثل واتساب وميتا، وقد تتأثر بأي توقف أو تغيير من جهتها.
            </p>
          </Section>

          <Section title="2. التجربة المجانية والاشتراك">
            <List
              items={[
                "نجهّز نسخة تجريبية ببيانات النشاط قبل أي دفع، ولا يترتب عليها أي التزام بالاشتراك.",
                "تبدأ باقة الإطلاق من 490 ريالاً سعودياً شهرياً (وفق العرض المعلن وقت التسجيل) وتشمل حتى 10,000 رد ذكي شهرياً، وتُدفع مقدماً. يسري سعر الاشتراك المعتمد وقت التسجيل، ونُشعر العميل مسبقاً قبل أي تغيير.",
                "لا يتطلب الاشتراك أي التزام طويل الأمد.",
                "نظراً لتوفّر تجربة حية مجانية ببيانات النشاط قبل الاشتراك، فإن رسوم الشهر المدفوع غير قابلة للاسترداد بعد بدء التشغيل، ويمكن للعميل الإلغاء في أي وقت قبل موعد التجديد التالي لتستمر الخدمة حتى نهاية الشهر المدفوع.",
              ]}
            />
          </Section>

          <Section title="3. ملكية الرقم ورسوم ميتا">
            <List
              items={[
                "يظل رقم الواتساب وحساب Meta Business مملوكين للعميل بالكامل، أثناء الاشتراك وبعد انتهائه.",
                "العميل مسؤول عن الالتزام بسياسات واتساب وميتا.",
                "أي رسوم محادثات تفرضها ميتا، إن وُجدت، تُدفع من العميل إلى ميتا مباشرة، وهي غير مشمولة في الاشتراك.",
              ]}
            />
          </Section>

          <Section title="4. دقة الردود وتحديث البيانات">
            <List
              items={[
                "يعتمد المساعد على الأسعار والبيانات التي يزودنا بها العميل، والعميل مسؤول عن صحتها وعن إبلاغنا بأي تعديل في الأسعار أو السياسات.",
                "الردود آلية وقد تحتمل الخطأ، وننصح بمراجعة الطلبات والحجوزات قبل تأكيدها.",
                "لا تُعد الردود استشارة طبية أو قانونية، ولا يُعتمد عليها بديلاً عن المختص.",
              ]}
            />
          </Section>

          <Section title="5. الاستخدام المقبول وحماية الحساب">
            <p>يُمنع استخدام الخدمة في:</p>
            <List
              items={[
                "الرسائل المزعجة (السبام) أو مراسلة أشخاص دون موافقتهم.",
                "أي نشاط يخالف الأنظمة المعمول بها في المملكة العربية السعودية أو سياسات ميتا.",
              ]}
            />
            <p>ويحق لنا إيقاف الخدمة عند المخالفة، حمايةً لرقم العميل ولبقية المستخدمين.</p>
          </Section>

          <Section title="6. التواصل وتحديث الشروط">
            <p>
              للاستفسار أو طلب الإلغاء:{" "}
              <a href={`mailto:${EMAIL}`} dir="ltr" className={`inline-block ${linkClass}`}>
                {EMAIL}
              </a>
            </p>
            <p>
              قد نحدّث هذه الشروط من وقت لآخر، ويُنشر التحديث في هذه الصفحة مع تاريخه. وتوضح{" "}
              <Link href="/privacy" className={linkClass}>
                سياسة الخصوصية
              </Link>{" "}
              طريقة تعاملنا مع البيانات.
            </p>
          </Section>
        </div>
      </main>

      <footer className="border-t border-[#E3EAE7] bg-white">
        <div className="mx-auto flex max-w-4xl flex-col items-center justify-between gap-3 px-5 py-6 text-xs text-[#4D615A] sm:flex-row sm:px-8">
          <div className="flex items-center gap-2">
            <BrandMark size={22} />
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
