import fs from "node:fs";
import path from "node:path";

export const size = { width: 192, height: 192 };
export const contentType = "image/png";
export const dynamic = "force-static";

/** Brand emblem cropped from `public/raddak-logo.jpg`, prerendered at build time. */
export default function Icon() {
  const png = fs.readFileSync(path.join(process.cwd(), "public", "icons", "raddak-192.png"));
  return new Response(new Uint8Array(png), { headers: { "Content-Type": contentType } });
}
