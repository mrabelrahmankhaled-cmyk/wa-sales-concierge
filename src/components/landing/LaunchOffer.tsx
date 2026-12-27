import Link from "next/link";

/** Launch offer — single source of truth for every placement on the homepage. */
export const OFFER = {
  price: "490 ريال",
  period: "شهرياً",
  originalPrice: "890 ريال/شهرياً",
  setup: "تأسيس وربط مجاني",
  setupOriginal: "1,500 ريال",
  seats: "لأول 5 أنشطة تجارية",
  replies: "حتى 10,000 رد ذكي شهرياً",
  scopeNote:
    "عرض الإطلاق لأول 5 أنشطة تجارية — يشمل حتى 10,000 رد ذكي شهرياً. أول 1,000 رد خدمة شهرياً مجاناً من ميتا، وما زاد يُدفع لميتا مباشرة من حساب نشاطكم.",
  metaNote: "أول 1,000 رد خدمة شهرياً مجاناً من ميتا، وما زاد يُدفع لميتا مباشرة من حساب نشاطكم.",
  trial: "نسخة تجريبية حية ببيانات نشاطك خلال 24 ساعة قبل الدفع",
} as const;

/** Slim strip above the sticky header. Scrolls away with the page; no animation. */
export function AnnouncementBar() {
  return (
    <div className="border-b border-[#C9A44C]/45 bg-[#04251C] text-white/90">
      <p className="mx-auto max-w-6xl px-5 py-2.5 text-center text-[13px] leading-[1.7] sm:px-8 sm:text-sm">
        عرض الإطلاق لأول 5 أنشطة تجارية: <span className="font-semibold text-white">490 ريال/شهرياً</span> بدلاً من
        890 ريال — والتأسيس مجاني{" "}
        <Link
          href="/onboard"
          className="ms-1.5 whitespace-nowrap font-medium text-[#E5CC8C] underline decoration-[#C9A44C]/70 underline-offset-4 hover:text-white"
        >
          احجز مكانك
        </Link>
      </p>
    </div>
  );
}

/** Quiet offer block under the hero buttons. */
export function HeroOffer() {
  return (
    <div className="mt-7 max-w-xl border border-[#E3EAE7] bg-[#F6F8F7]">
      <div className="flex flex-col sm:flex-row">
        <div className="px-5 py-4 sm:flex-1">
          <p className="text-xs font-medium text-[#4D615A]">عرض الإطلاق</p>
          <p className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="text-2xl font-bold text-[#063B2C]">
              {OFFER.price}
              <span className="text-base font-semibold">/{OFFER.period}</span>
            </span>
            <span className="text-sm text-[#4D615A]">
              بدلاً من <s className="decoration-[#4D615A]/70">{OFFER.originalPrice}</s>
            </span>
          </p>
        </div>
        <div className="border-t border-[#E3EAE7] px-5 py-4 sm:flex-1 sm:border-s sm:border-t-0">
          <p className="text-xs font-medium text-[#4D615A]">التأسيس</p>
          <p className="mt-1 text-[15px] font-semibold leading-snug text-[#04251C]">
            التأسيس مجاني{" "}
            <span className="whitespace-nowrap text-sm font-normal text-[#4D615A]">
              (بدلاً من <s className="decoration-[#4D615A]/70">{OFFER.setupOriginal}</s>)
            </span>
          </p>
        </div>
      </div>
      <p className="border-t border-[#E3EAE7] px-5 py-2.5 text-xs leading-relaxed text-[#4D615A]">
        {OFFER.seats} • {OFFER.replies}
        <span className="mt-0.5 block font-medium text-[#063B2C]">{OFFER.trial}</span>
        <span className="mt-0.5 block text-[11px] text-[#4D615A]/85">
          {OFFER.metaNote}
        </span>
      </p>
    </div>
  );
}
