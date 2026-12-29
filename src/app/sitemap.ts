import type { MetadataRoute } from "next";
import { isPublicDemoSlug, listStoreSlugs } from "@/lib/store";

export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date();

  return [
    {
      url: "https://raddak.app",
      lastModified,
      changeFrequency: "weekly",
      priority: 1.0,
    },
    {
      url: "https://raddak.app/onboard",
      lastModified,
      changeFrequency: "weekly",
      priority: 0.9,
    },
    {
      url: "https://raddak.app/demo/raddak-sales",
      lastModified,
      changeFrequency: "weekly",
      priority: 0.8,
    },
    ...listStoreSlugs()
      .filter((slug) => slug !== "raddak-sales" && isPublicDemoSlug(slug))
      .map((slug) => ({
        url: `https://raddak.app/demo/${slug}`,
        lastModified,
        changeFrequency: "monthly" as const,
        priority: 0.5,
      })),
    {
      url: "https://raddak.app/privacy",
      lastModified,
      changeFrequency: "monthly",
      priority: 0.3,
    },
    {
      url: "https://raddak.app/terms",
      lastModified,
      changeFrequency: "monthly",
      priority: 0.3,
    },
  ];
}
