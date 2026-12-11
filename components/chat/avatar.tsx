/**
 * The round portrait slot: the avatar file when the image map has one, the RR monogram when it does not.
 * The caller sizes it (`className` carries the `size-*`); this fills that box, so the layout is the same
 * with or without a file and nothing shifts when one is added.
 *
 * `framed` draws the prototype's surface-coloured ring between the border and the picture (the home avatar).
 * `eager` is for the one above the fold (the home avatar); the rest load lazily.
 */
import Image from "next/image";
import { BrandLogo } from "./brand-logo.tsx";

export function Avatar({
  src,
  alt,
  className,
  sizes = "128px",
  eager = false,
  framed = false,
}: {
  src: string | null;
  alt: string;
  className: string;
  sizes?: string;
  eager?: boolean;
  framed?: boolean;
}) {
  return (
    <span className={`relative block shrink-0 overflow-hidden rounded-pill border border-border ${framed ? "bg-surface p-xxs" : "bg-surface-subtle"} ${className}`}>
      <span className="relative block size-full overflow-hidden rounded-pill">
        {src === null ? (
          <span className="flex size-full items-center justify-center p-xxs">
            <BrandLogo className="size-full object-contain" />
          </span>
        ) : (
          <Image
            src={src}
            alt={alt}
            fill
            sizes={sizes}
            loading={eager ? "eager" : "lazy"}
            fetchPriority={eager ? "high" : "auto"}
            className="object-cover"
          />
        )}
      </span>
    </span>
  );
}
