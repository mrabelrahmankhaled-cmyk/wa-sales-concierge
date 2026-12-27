import type { Metadata } from "next";
import Link from "next/link";
import BrandMark from "@/components/landing/BrandMark";
import { plexArabic } from "@/components/landing/fonts";
import { WHATSAPP_DISPLAY, WHATSAPP_URL } from "@/components/landing/tokens";

export const metadata: Metadata = {
  title: "سياسة الخصوصية وحماية البيانات | رَدّك",
  description:
    "سياسة الخصوصية وحماية البيانات وتعليمات حذف البيانات لمنصة رَدّك (raddak.app) لأتمتة خدمة العملاء والمبيعات عبر واتساب للأنشطة التجارية في السعودية.",
  alternates: { canonical: "/privacy" },
  robots: { index: true, follow: true },
  openGraph: {
    title: "سياسة الخصوصية وحماية البيانات | رَدّك",
    description:
      "سياسة الخصوصية وحماية البيانات وتعليمات حذف البيانات لمنصة رَدّك (raddak.app) لأتمتة خدمة العملاء والمبيعات عبر واتساب للأنشطة التجارية في السعودية.",
    url: "/privacy",
    siteName: "رَدّك | Raddak",
    locale: "ar_SA",
    type: "website",
    images: [
      {
        url: "/opengraph-image",
        width: 1200,
        height: 630,
        alt: "سياسة الخصوصية وحماية البيانات | رَدّك",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "سياسة الخصوصية وحماية البيانات | رَدّك",
    description:
      "سياسة الخصوصية وحماية البيانات وتعليمات حذف البيانات لمنصة رَدّك (raddak.app) لأتمتة خدمة العملاء والمبيعات عبر واتساب للأنشطة التجارية في السعودية.",
    images: ["/opengraph-image"],
  },
};

const UPDATED_DATE_AR = "27 ديسمبر 2026";
const UPDATED_DATE_EN = "December 27, 2026";

export default function PrivacyPage() {
  return (
    <div dir="rtl" className={`${plexArabic.className} min-h-screen bg-[#F6F8F7] text-[#04251C] antialiased`}>
      {/* Header */}
      <header className="border-b border-[#C9A44C]/35 bg-[#04251C] text-white">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <Link href="/" className="flex items-center gap-2.5 hover:opacity-90 transition-opacity">
            <BrandMark size={32} />
            <span className="text-lg font-bold">رَدّك</span>
          </Link>
          <Link
            href="/"
            className="rounded-md border border-[#C9A44C]/50 bg-[#063B2C] px-3.5 py-1.5 text-xs font-medium text-[#E5CC8C] hover:bg-[#084d3a] transition-colors"
          >
            العودة للرئيسية
          </Link>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto max-w-4xl px-5 py-10 sm:px-8 sm:py-14">
        <div className="rounded-2xl border border-[#E3EAE7] bg-white p-6 sm:p-10 shadow-xs space-y-8">
          <div className="border-b border-[#E3EAE7] pb-6">
            <p className="text-xs font-semibold text-[#7A5D12]">وثيقة قانونية — raddak.app</p>
            <h1 className="mt-2 text-2xl sm:text-3xl font-bold text-[#04251C]">
              سياسة الخصوصية وحماية البيانات
            </h1>
            <p className="mt-2 text-sm text-[#4D615A]">آخر تحديث: {UPDATED_DATE_AR}</p>
          </div>

          <section className="space-y-3">
            <h2 className="text-lg font-bold text-[#063B2C]">1. من نحن ونطاق الخدمة</h2>
            <p className="text-sm sm:text-[15px] leading-[1.9] text-[#4D615A]">
              <strong className="text-[#04251C]">رَدّك (raddak.app)</strong> منصة برمجية للشركات (B2B SaaS) لأتمتة
              رسائل خدمة العملاء والمبيعات، تساعد الأنشطة التجارية في المملكة العربية السعودية على الرد على استفسارات عملائها
              واستقبال الطلبات والحجوزات عبر واجهة برمجة تطبيقات واتساب السحابية الرسمية (Meta WhatsApp Cloud API). توضح هذه السياسة كيفية جمع البيانات واستخدامها
              وحمايتها وحقك في طلب حذفها، بما يتوافق مع متطلبات نظام حماية البيانات الشخصية السعودي (PDPL) وسياسات منصة Meta.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-bold text-[#063B2C]">2. البيانات التي نجمعها</h2>
            <ul className="list-disc ps-5 space-y-2 text-sm sm:text-[15px] leading-[1.9] text-[#4D615A]">
              <li>رقم الجوال المستخدم في واتساب واسم العرض (Profile Name) كما يظهر في حسابك.</li>
              <li>محتوى الرسائل المرسلة عبر واتساب بغرض الرد على الاستفسار وتقديم الخدمة المطلوبة.</li>
              <li>
                عند تسجيل طلب أو حجز لدى أحد الأنشطة التجارية: نجمع الحد الأدنى فقط (الاسم، رقم الجوال، المدينة، المنتج أو الخدمة،
                الفرع، والوقت المفضل).
              </li>
              <li>
                <strong className="text-[#04251C]">لا نطلب ولا نجمع</strong> رقم الهوية الوطنية أو الإقامة أو تفاصيل
                البطاقات البنكية أو أي بيانات شخصية حساسة داخل المحادثة.
              </li>
            </ul>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-bold text-[#063B2C]">3. كيفية استخدام البيانات ومشاركتها</h2>
            <ul className="list-disc ps-5 space-y-2 text-sm sm:text-[15px] leading-[1.9] text-[#4D615A]">
              <li>الرد الفوري على استفساراتك وتمرير الطلب أو الحجز إلى فريق النشاط التجاري المعني فقط لتأكيده.</li>
              <li>إتاحة متابعة المحادثة من قِبل فريق خدمة العملاء عند الحاجة إلى تدخل بشري.</li>
              <li>نعتمد على واجهة <span dir="ltr">Meta WhatsApp Cloud API</span> الرسمية وبنية استضافة سحابية آمنة لتشغيل الخدمة.</li>
              <li>
                <strong className="text-[#04251C]">لا نبيع بياناتك</strong> ولا نؤجرها ولا نشاركها مع أي طرف ثالث لأغراض
                إعلانية أو تسويقية خارج نطاق تقديم الخدمة.
              </li>
            </ul>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-bold text-[#063B2C]">4. حماية البيانات والاحتفاظ بها</h2>
            <p className="text-sm sm:text-[15px] leading-[1.9] text-[#4D615A]">
              تُنقل جميع البيانات عبر اتصالات مشفّرة (HTTPS/TLS) وتُخزَّن بضوابط وصول صارمة مقتصرة على الأشخاص المخوّلين فقط.
              نحتفظ بسجلات المحادثات للمدة اللازمة لتشغيل الخدمة ومتابعة الطلبات، ولا نحتفظ ببيانات غير لازمة بعد انتهاء الغرض
              منها أو بعد تنفيذ طلب الحذف.
            </p>
          </section>

          <section
            id="data-deletion"
            className="scroll-mt-24 rounded-xl border border-[#C9A44C]/45 bg-[#FFFBF0] p-5 space-y-3"
          >
            <h2 className="text-lg font-bold text-[#04251C]">5. حقوقك وطلب حذف البيانات</h2>
            <p className="text-sm sm:text-[15px] leading-[1.9] text-[#4D615A]">
              يحق لك في أي وقت طلب الاطلاع على بياناتك أو تصحيحها أو حذفها نهائياً. لحذف بيانات محادثتك عبر واتساب:
            </p>
            <ol className="list-decimal ps-5 space-y-1.5 text-sm sm:text-[15px] leading-[1.9] text-[#04251C]">
              <li>
                أرسل رسالة عبر واتساب إلى الرقم الرسمي{" "}
                <a
                  href={WHATSAPP_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  dir="ltr"
                  className="font-semibold text-[#063B2C] underline underline-offset-4"
                >
                  {WHATSAPP_DISPLAY}
                </a>{" "}
                تتضمن عبارة <strong>&quot;حذف بياناتي&quot;</strong>.
              </li>
              <li>يقوم فريق رَدّك بالتحقق من ملكية الرقم وحذف سجلات المحادثة المرتبطة به نهائياً خلال <strong>48 ساعة عمل</strong>.</li>
              <li>نرسل لك رسالة تأكيد بعد إتمام الحذف.</li>
            </ol>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-bold text-[#063B2C]">6. التواصل معنا</h2>
            <p className="text-sm sm:text-[15px] leading-[1.9] text-[#4D615A]">
              لأي استفسار يتعلق بالخصوصية أو حماية البيانات، يرجى التواصل معنا عبر واتساب على الرقم{" "}
              <a
                href={WHATSAPP_URL}
                target="_blank"
                rel="noopener noreferrer"
                dir="ltr"
                className="font-semibold text-[#063B2C] underline underline-offset-4"
              >
                {WHATSAPP_DISPLAY}
              </a>{" "}
              أو زيارة موقعنا{" "}
              <a href="https://raddak.app" dir="ltr" className="font-semibold text-[#063B2C] underline underline-offset-4">
                https://raddak.app
              </a>
              .
            </p>
          </section>

          {/* Concise English Summary for Meta Platform Verification */}
          <section
            dir="ltr"
            lang="en"
            className="border-t border-[#E3EAE7] pt-6 space-y-3 text-left text-sm leading-relaxed text-[#4D615A]"
          >
            <h2 className="text-base font-bold text-[#04251C]">
              Privacy Policy &amp; User Data Deletion Instructions (English Summary)
            </h2>
            <p className="text-xs text-[#4D615A]/80">Last updated: {UPDATED_DATE_EN}</p>
            <p>
              <strong>Raddak (raddak.app)</strong> is a B2B SaaS platform that automates WhatsApp customer service and
              sales messaging for businesses in Saudi Arabia (online stores, restaurants, salons, clinics and others) using the official Meta WhatsApp Cloud API.
            </p>
            <p>
              <strong>Data Collected &amp; Use:</strong> We process only your WhatsApp phone number, profile name, message
              content, and minimal order or booking details (name, mobile number, city, requested product or service, branch, and preferred time).
              We do not request national ID numbers, payment card details, or other sensitive personal data inside chat. Data is used strictly
              to respond to your inquiry, support human handoff when needed, and forward orders and booking requests to the relevant business.
              We never sell or rent user data to third parties.
            </p>
            <p>
              <strong>Data Deletion Requests:</strong> To permanently delete your WhatsApp conversation data, message us on
              WhatsApp at{" "}
              <a href={WHATSAPP_URL} target="_blank" rel="noopener noreferrer" className="font-semibold text-[#063B2C] underline">
                {WHATSAPP_DISPLAY}
              </a>{" "}
              with the phrase <strong>&quot;حذف بياناتي&quot;</strong> or <strong>&quot;Delete my data&quot;</strong>. Verified
              requests are permanently deleted within 48 business hours.
            </p>
          </section>
        </div>
      </main>

      <footer className="border-t border-[#E3EAE7] bg-white">
        <div className="mx-auto flex max-w-4xl flex-col items-center justify-between gap-3 px-5 py-6 text-xs text-[#4D615A] sm:flex-row sm:px-8">
          <div className="flex items-center gap-2">
            <BrandMark size={22} />
            <span className="font-semibold text-[#04251C]">رَدّك</span>
          </div>
          <p>
            © {new Date().getFullYear()} رَدّك — <span dir="ltr">raddak.app</span>
          </p>
        </div>
      </footer>
    </div>
  );
}
