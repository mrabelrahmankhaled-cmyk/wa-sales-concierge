import Link from "next/link";

const LINKS = [
  { href: "/privacy", label: "سياسة الخصوصية" },
  { href: "/terms", label: "الشروط والأحكام" },
];

export default function LegalLinks() {
  return (
    <nav aria-label="روابط قانونية" className="flex items-center gap-5">
      {LINKS.map((link) => (
        <Link key={link.href} href={link.href} className="underline-offset-4 hover:text-[#063B2C] hover:underline">
          {link.label}
        </Link>
      ))}
    </nav>
  );
}
