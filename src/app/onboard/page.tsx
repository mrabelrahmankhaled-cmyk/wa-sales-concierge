import type { Metadata, Viewport } from "next";
import ClinicOnboardingForm from "@/components/ClinicOnboardingForm";

const TITLE = "رَدّك | استمارة تفعيل عيادة جديدة";
const DESCRIPTION =
  "استمارة اعتماد بيانات العيادة (الخدمات والأسعار والسياسات) لتفعيل موظفة الحجوزات الذكية رَدّك على واتساب.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  robots: { index: false, follow: false },
  openGraph: { title: TITLE, description: DESCRIPTION, locale: "ar_SA", type: "website" },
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
    <ClinicOnboardingForm
      devMode={devMode}
      whatsappNumber={
        // NEXT_PUBLIC_RAHB_ONBOARD_WHATSAPP: silent fallback for deployments set up before the rebrand.
        process.env.NEXT_PUBLIC_RADDAK_ONBOARD_WHATSAPP || process.env.NEXT_PUBLIC_RAHB_ONBOARD_WHATSAPP || ""
      }
    />
  );
}
