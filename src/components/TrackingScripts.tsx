"use client";

import { usePathname } from "next/navigation";
import Script from "next/script";
import { useEffect, useRef } from "react";

type WindowWithTrackers = Window & {
  gtag?: (...args: unknown[]) => void;
  fbq?: (...args: unknown[]) => void;
};

const RAW_GA_ID = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID?.trim() ?? "";
const RAW_PIXEL_ID = process.env.NEXT_PUBLIC_META_PIXEL_ID?.trim() ?? "";

const GA_MEASUREMENT_ID =
  /^G-[A-Z0-9]{4,20}$/i.test(RAW_GA_ID) && !/^G-X+$/i.test(RAW_GA_ID) ? RAW_GA_ID : "";
const META_PIXEL_ID = /^\d{8,24}$/.test(RAW_PIXEL_ID) ? RAW_PIXEL_ID : "";

/**
 * Restricts Meta Pixel strictly to B2B software marketing routes.
 * Blocks private inbox routes, API routes, and patient/store simulation demos
 * (e.g. /demo/demo-clinic, /demo/darlena) so Meta's automated health scanner
 * never sees simulated patient-booking UI text.
 */
export function isMetaPixelAllowedPath(pathname: string | null | undefined): boolean {
  const p = (pathname || "/").trim() || "/";
  if (p.startsWith("/inbox") || p.startsWith("/api")) return false;
  if (p === "/demo" || p.startsWith("/demo/")) {
    return p === "/demo/raddak-sales" || p.startsWith("/demo/raddak-sales/");
  }
  return true;
}

export function trackLeadEvent(source?: string): void {
  if (typeof window === "undefined") return;
  const w = window as WindowWithTrackers;
  if (META_PIXEL_ID && typeof w.fbq === "function" && isMetaPixelAllowedPath(window.location.pathname)) {
    const contentName =
      source === "onboard_form_submit" || source === "onboard_whatsapp_send"
        ? source
        : "raddak_b2b_lead";
    w.fbq("track", "Lead", {
      content_name: contentName,
      currency: "SAR",
      value: 490,
    });
  }
  if (GA_MEASUREMENT_ID && typeof w.gtag === "function") {
    w.gtag("event", "generate_lead", {
      event_category: "conversion",
      event_label: source ?? "raddak_lead",
      currency: "SAR",
      value: 490,
    });
  }
}

export function trackContactEvent(source?: string): void {
  if (typeof window === "undefined") return;
  const w = window as WindowWithTrackers;
  if (META_PIXEL_ID && typeof w.fbq === "function" && isMetaPixelAllowedPath(window.location.pathname)) {
    w.fbq("track", "Contact", {
      content_name: "raddak_b2b_whatsapp_contact",
    });
  }
  if (GA_MEASUREMENT_ID && typeof w.gtag === "function") {
    w.gtag("event", "contact", {
      event_category: "engagement",
      event_label: source ?? "whatsapp_click",
    });
  }
}

export default function TrackingScripts() {
  const pathname = usePathname();
  const isPrivateInbox = Boolean(pathname?.startsWith("/inbox"));
  const allowGa = Boolean(GA_MEASUREMENT_ID) && !isPrivateInbox;
  const allowMetaPixel = Boolean(META_PIXEL_ID) && isMetaPixelAllowedPath(pathname);
  const initialPathSentRef = useRef(false);
  const metaPixelBootstrappedRef = useRef(false);
  const onboardLeadFiredRef = useRef(false);

  // Track client-side route transitions without touching useSearchParams()
  useEffect(() => {
    if (isPrivateInbox || (!allowGa && !allowMetaPixel)) return;

    const w = window as WindowWithTrackers;
    const pagePath = `${pathname || "/"}${window.location.search || ""}`;

    if (!initialPathSentRef.current) {
      initialPathSentRef.current = true;
      if (allowMetaPixel) metaPixelBootstrappedRef.current = true;
      return;
    }

    if (allowGa && typeof w.gtag === "function") {
      w.gtag("config", GA_MEASUREMENT_ID, { page_path: pagePath });
    }
    if (allowMetaPixel) {
      if (!metaPixelBootstrappedRef.current) {
        // Inline bootstrap Script fires initial PageView on first allowed mount
        metaPixelBootstrappedRef.current = true;
      } else if (typeof w.fbq === "function") {
        w.fbq("track", "PageView");
      }
    }
  }, [pathname, isPrivateInbox, allowGa, allowMetaPixel]);

  // Zero-touch delegated conversion listeners (WhatsApp CTAs + validated /onboard submission)
  useEffect(() => {
    if (isPrivateInbox || (!allowGa && !allowMetaPixel)) return;

    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest?.('a[href*="wa.me"], a[href*="api.whatsapp.com"]');
      if (!anchor) return;
      const source = pathname || "/";
      trackContactEvent(source);
      if (anchor.closest("#onboard-result") && !onboardLeadFiredRef.current) {
        onboardLeadFiredRef.current = true;
        trackLeadEvent("onboard_whatsapp_send");
      }
    };

    const onSubmit = () => {
      if (pathname !== "/onboard") return;
      window.setTimeout(() => {
        if (document.getElementById("onboard-result") && !onboardLeadFiredRef.current) {
          onboardLeadFiredRef.current = true;
          trackLeadEvent("onboard_form_submit");
        }
      }, 80);
    };

    document.addEventListener("click", onClick);
    document.addEventListener("submit", onSubmit);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("submit", onSubmit);
    };
  }, [pathname, isPrivateInbox, allowGa, allowMetaPixel]);

  if (isPrivateInbox || (!allowGa && !allowMetaPixel)) {
    return null;
  }

  return (
    <>
      {allowGa && (
        <>
          <Script
            src={`https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`}
            strategy="afterInteractive"
          />
          <Script id="raddak-ga4-init" strategy="afterInteractive">
            {`window.dataLayer = window.dataLayer || [];
function gtag(){dataLayer.push(arguments);}
window.gtag = gtag;
gtag('js', new Date());
gtag('config', '${GA_MEASUREMENT_ID}');`}
          </Script>
        </>
      )}

      {allowMetaPixel && (
        <Script id="raddak-meta-pixel-init" strategy="afterInteractive">
          {`!function(f,b,e,v,n,t,s)
{if(f.fbq)return;n=f.fbq=function(){n.callMethod?
n.callMethod.apply(n,arguments):n.queue.push(arguments)};
if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';
n.queue=[];t=b.createElement(e);t.async=!0;
t.src=v;s=b.getElementsByTagName(e)[0];
s.parentNode.insertBefore(t,s)}(window, document,'script',
'https://connect.facebook.net/en_US/fbevents.js');
fbq.disablePushState = true;
fbq('set', 'autoConfig', false, '${META_PIXEL_ID}');
fbq('init', '${META_PIXEL_ID}');
fbq('track', 'PageView');`}
        </Script>
      )}
    </>
  );
}
