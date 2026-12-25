import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "Google-Favicon",
        allow: "/",
      },
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/api/", "/inbox", "/inbox/"],
      },
    ],
    sitemap: "https://raddak.app/sitemap.xml",
  };
}
