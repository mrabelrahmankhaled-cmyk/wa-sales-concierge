import React from "react";
import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "#04251C",
        }}
      >
        <svg width="180" height="180" viewBox="0 0 192 192" fill="none">
          <path
            d="M121 53 A54 54 0 1 0 46 130 L32 160 L64 146 A54 54 0 0 0 140 77"
            stroke="#FFFFFF"
            strokeWidth="14"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M68 98 L90 122 L156 46"
            stroke="#FFFFFF"
            strokeWidth="16"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M158 56 L162.5 69.5 L176 74 L162.5 78.5 L158 92 L153.5 78.5 L140 74 L153.5 69.5 Z"
            fill="#C9A44C"
          />
        </svg>
      </div>
    ),
    { ...size }
  );
}
