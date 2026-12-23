import { NextRequest, NextResponse } from "next/server";

const TRAILING_PUNCTUATION_RE = /[؟،؛!*.,:;)»”\s]+$/;

/**
 * Redirects URLs that accidentally had WhatsApp Arabic/ASCII punctuation glued onto the end
 * (for example `/onboard%D8%9F` from `https://raddak.app/onboard؟`) to their clean canonical path.
 */
export function middleware(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;
  if (!pathname || pathname === "/") {
    return NextResponse.next();
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return NextResponse.next();
  }

  const cleaned = decoded.replace(TRAILING_PUNCTUATION_RE, "");
  if (cleaned && cleaned !== decoded && cleaned.startsWith("/")) {
    const redirectUrl = request.nextUrl.clone();
    redirectUrl.pathname = cleaned;
    return NextResponse.redirect(redirectUrl, 307);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico).*)"],
};
