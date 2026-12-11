/**
 * `photo_card` (the "fun" answer): a heading, then the photo in a rounded frame. The picture comes from
 * `PHOTO_IMAGES` by the block's closed `image` id, so the payload can only pick a photo the owner configured.
 * A photo with no file is not drawn (the heading still stands), never a broken image.
 *
 * Shown at 4:3 and cropped, not stretched (`object-cover`); `object-top`-ish positioning keeps the face in
 * frame for the selfie it was designed around.
 */
import Image from "next/image";
import type { AnswerBlock } from "../../lib/chat/response.ts";
import type { ScreenCopy } from "./copy.ts";
import { PHOTO_IMAGES } from "./images.ts";

type Photo = Extract<AnswerBlock, { type: "photo_card" }>;

export function PhotoCard({ copy, block }: { copy: ScreenCopy; block: Photo }) {
  const src = PHOTO_IMAGES[block.image];
  return (
    <section className="flex flex-col gap-sm">
      <h2 className="text-card-heading text-ink md:text-section-heading">{block.title}</h2>
      {src !== null && (
        <figure className="rounded-xl border border-border bg-surface p-xs shadow-sm">
          <div className="relative aspect-[4/3] w-full overflow-hidden rounded-lg bg-surface-subtle">
            <Image
              src={src}
              alt={copy.images.photos[block.image]}
              fill
              sizes="(min-width: 768px) 720px, 100vw"
              className="object-cover object-[50%_35%]"
            />
          </div>
        </figure>
      )}
    </section>
  );
}
