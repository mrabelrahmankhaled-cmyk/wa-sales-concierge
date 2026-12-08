import { IBM_Plex_Sans_Arabic } from "next/font/google";

/** Landing-page typeface (scoped to the homepage so /demo and /onboard keep their current look). */
export const plexArabic = IBM_Plex_Sans_Arabic({
  subsets: ["arabic"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
});
