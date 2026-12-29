import type { Metadata, Viewport } from "next";
import ClinicOnboardingForm from "@/components/ClinicOnboardingForm";
import { plexArabic } from "@/components/landing/fonts";
import { SITE_NAME } from "@/components/landing/seo";
import { DEFAULT_RADDAK_META_ADMIN_EMAIL } from "@/lib/clinicOnboarding";

const TITLE = "استمارة تفعيل نشاطك والتجربة المجانية | رَدّك";
const DESCRIPTION =
  "سجّل بيانات نشاطك وأسعارك ونجهّز لك خلال 24 ساعة تجربة مجانية لموظف واتساب الذكي، مع ربط واتساب ميتا الرسمي للمتاجر والمطاعم والعيادات والصالونات.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/onboard" },
  robots: { index: true, follow: true },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: "/onboard",
    siteName: SITE_NAME,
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
