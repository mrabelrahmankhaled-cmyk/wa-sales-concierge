import Link from "next/link";
import BrandMark from "./BrandMark";

const NAV = [
  { href: "#service", label: "الخدمة" },
  { href: "#how-it-works", label: "آلية العمل" },
  { href: "#contact", label: "تواصل معنا" },
];

export default function SiteHeader() {
  return (
    <header className="sticky top-0 z-30 border-b border-[#E3EAE7] bg-white/95 backdrop-blur supports-[backdrop-filter]:bg-white/85">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-5 sm:px-8">
        <Link href="/" className="flex items-center gap-2.5" aria-label="رَدّك — الصفحة الرئيسية">
          <BrandMark size={34} />
          <span className="text-xl font-bold text-[#04251C]">رَدّك</span>
        </Link>

        <nav aria-label="روابط الصفحة" className="hidden md:block">
          <ul className="flex items-center gap-8 text-[15px] text-[#4D615A]">
            {NAV.map((item) => (
              <li key={item.href}>
                <a href={item.href} className="transition-colors hover:text-[#063B2C]">
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <Link
          href="/onboard"
          className="rounded-md bg-[#063B2C] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#04251C] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#063B2C]"
        >
          اطلب تجربة مجانية
        </Link>
      </div>
      {/* Mobile: the three anchors on a quiet second row */}
      <nav aria-label="روابط الصفحة" className="border-t border-[#E3EAE7] md:hidden">
        <ul className="mx-auto flex h-10 max-w-6xl items-center justify-center gap-7 px-5 text-sm text-[#4D615A]">
          {NAV.map((item) => (
            <li key={item.href}>
              <a href={item.href} className="hover:text-[#063B2C]">
                {item.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
    </header>
  );
}
