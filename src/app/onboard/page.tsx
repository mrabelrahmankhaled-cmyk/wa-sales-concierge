import type { Metadata, Viewport } from "next";
import ClinicOnboardingForm from "@/components/ClinicOnboardingForm";
import { plexArabic } from "@/components/landing/fonts";
import { DEFAULT_RADDAK_META_ADMIN_EMAIL } from "@/lib/clinicOnboarding";

const TITLE = "استمارة تفعيل نشاطك والتجربة المجانية | رَدّك";
const DESCRIPTION =
  "سجّل بيانات نشاطك التجاري (المنتجات أو الخدمات والأسعار) لتجهيز نسخة تجريبية مجانية حية من موظف واتساب الذكي رَدّك خلال 24 ساعة: متاجر، مطاعم، صالونات، عيادات وأي نشاط على واتساب.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/onboard" },
  robots: { index: true, follow: true },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: "/onboard",
    siteName: "رَدّك | Raddak",
    locale: "ar_SA",
    type: "website",
    images: [{ url: "/opengraph-image", width: 1200, height: 630, alt: TITLE }],
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
    images: ["/opengraph-image"],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export default async function OnboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const devMode = params.dev === "1";
  return (
    <div dir="rtl" className={plexArabic.className}>
      <ClinicOnboardingForm
        devMode={devMode}
        whatsappNumber={
          // NEXT_PUBLIC_RAHB_ONBOARD_WHATSAPP: silent fallback for deployments set up before the rebrand.
          process.env.NEXT_PUBLIC_RADDAK_ONBOARD_WHATSAPP ||
          process.env.NEXT_PUBLIC_RAHB_ONBOARD_WHATSAPP ||
          "966594149566"
        }
        metaAdminEmail={
          process.env.NEXT_PUBLIC_RADDAK_META_ADMIN_EMAIL?.trim() ||
          DEFAULT_RADDAK_META_ADMIN_EMAIL
        }
      />
    </div>
  );
}
