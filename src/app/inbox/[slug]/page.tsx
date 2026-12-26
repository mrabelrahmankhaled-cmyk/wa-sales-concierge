import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import InboxClient from "@/components/InboxClient";
import { plexArabic } from "@/components/landing/fonts";
import {
  CLINIC_INBOX_COOKIE_NAME,
  INBOX_COOKIE_NAME,
  isTenantInboxPasswordConfigured,
  verifyClinicInboxSessionToken,
  verifyInboxSessionToken,
} from "@/lib/inbox-auth";
import { loadStore, StoreNotFoundError } from "@/lib/store";

export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#04251C",
  interactiveWidget: "resizes-content",
};

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  if (slug.toLowerCase() === "raddak-sales") {
    return {
      title: "صندوق محادثات رَدّك | إدارة المحادثات والتدخل البشري",
      robots: { index: false, follow: false },
    };
  }
  try {
    const store = loadStore(slug);
    return {
      title: `صندوق استقبال ${store.config.storeName} | رَدّك`,
      description: `لوحة متابعة محادثات واتساب والتدخل البشري الخاصة بـ ${store.config.storeName}.`,
      robots: { index: false, follow: false },
    };
  } catch {
    return {
      title: "صندوق استقبال العيادة | رَدّك",
      robots: { index: false, follow: false },
    };
  }
}

export default async function ClinicInboxPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const cleanSlug = slug.trim().toLowerCase();
  if (cleanSlug === "raddak-sales") {
    redirect("/inbox");
  }

  let store;
  try {
    store = loadStore(cleanSlug);
  } catch (error) {
    if (error instanceof StoreNotFoundError) {
      notFound();
    }
    throw error;
  }

  const cookieStore = await cookies();
  const masterToken = cookieStore.get(INBOX_COOKIE_NAME)?.value;
  const clinicToken = cookieStore.get(CLINIC_INBOX_COOKIE_NAME)?.value;
  const passwordConfigured = isTenantInboxPasswordConfigured(cleanSlug);
  const initialAuthenticated =
    passwordConfigured &&
    (verifyInboxSessionToken(masterToken) || verifyClinicInboxSessionToken(clinicToken, cleanSlug));

  return (
    <div
      dir="rtl"
      className={`${plexArabic.className} fixed inset-0 w-full overflow-hidden overscroll-none bg-[#04251C] text-[#04251C]`}
    >
      <InboxClient
        initialAuthenticated={initialAuthenticated}
        passwordConfigured={passwordConfigured}
        tenantSlug={cleanSlug}
        tenantDisplayName={store.config.storeName}
      />
    </div>
  );
}
