/**
 * The RR monogram. Two files, one per theme; CSS (`.theme-light-only` / `.theme-dark-only` in globals.css)
 * shows exactly one, following the same system-preference and `[data-theme]` paths as the colour tokens, so
 * no JavaScript decides which. `alt` is empty where a labelled link or the adjacent text already names it.
 */
import Image from "next/image";
import { LOGO_IMAGES } from "./images.ts";

export function BrandLogo({ className, alt = "" }: { className: string; alt?: string }) {
  return (
    <>
      <Image src={LOGO_IMAGES.light} alt={alt} width={64} height={64} className={`theme-light-only ${className}`} />
      <Image src={LOGO_IMAGES.dark} alt={alt} width={64} height={64} className={`theme-dark-only ${className}`} />
    </>
  );
}
