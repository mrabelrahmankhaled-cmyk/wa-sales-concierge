import Image from "next/image";

/** Logo crop: the source image has wide padding around the mark, so it is scaled inside a rounded frame. */
export default function BrandMark({ size = 36 }: { size?: number }) {
  return (
    <span
      className="relative inline-block shrink-0 overflow-hidden rounded-[10px] bg-[#063B2C]"
      style={{ width: size, height: size }}
    >
      <Image
        src="/raddak-logo.jpg"
        alt=""
        width={size * 2}
        height={size * 2}
        className="h-full w-full scale-[1.55] object-cover"
        priority
      />
    </span>
  );
}
