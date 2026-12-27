import React from "react";
import fs from "node:fs";
import path from "node:path";
import { ImageResponse } from "next/og";

export const runtime = "nodejs";
export const alt = "رَدّك — موظف واتساب ذكي لنشاطك 24/7: متاجر، مطاعم، صالونات، عيادات";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/**
 * Wraps the properly shaped Arabic `public/og-raddak.jpg` artwork inside Next.js `ImageResponse`
 * (since Satori lacks HarfBuzz Arabic cursive shaping) with zero external network fetches.
 */
export default function OpengraphImage() {
  const ogJpegPath = path.join(process.cwd(), "public", "og-raddak.jpg");
  const base64 = fs.readFileSync(ogJpegPath).toString("base64");
  const dataUri = `data:image/jpeg;base64,${base64}`;

  return new ImageResponse(
    (
      <div
        style={{
          position: "relative",
          width: "100%",
          height: "100%",
          display: "flex",
          backgroundColor: "#04251C",
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={dataUri}
          alt={alt}
          width={1200}
          height={630}
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
          }}
        />
        <div
          style={{
            position: "absolute",
            inset: 16,
            border: "1px solid rgba(201, 164, 76, 0.45)",
            borderRadius: 12,
            display: "flex",
          }}
        />
      </div>
    ),
    { ...size }
  );
}
