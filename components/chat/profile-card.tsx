/**
 * `profile_card` (the "about me" answer): the owner's portrait beside his name, headline and summary, the tags
 * under them, and the rest as paragraphs below. One column on a phone, the portrait on the left from `md`.
 *
 * The portrait is app configuration (`PROFILE_IMAGE`), never part of the payload: the block has no image
 * field, so a model cannot change whose face it shows. With no file the monogram slot of `Avatar` would be
 * wrong at this size, so the picture is simply not drawn and the text takes the full width.
 */
import Image from "next/image";
import type { AnswerBlock } from "../../lib/chat/response.ts";
import type { ScreenCopy } from "./copy.ts";
import { PROFILE_IMAGE } from "./images.ts";

type Profile = Extract<AnswerBlock, { type: "profile_card" }>;

export function ProfileCard({ copy, block }: { copy: ScreenCopy; block: Profile }) {
  return (
    <section className="flex flex-col gap-md">
      <div className={`grid gap-md ${PROFILE_IMAGE === null ? "" : "md:grid-cols-[16rem_minmax(0,1fr)] md:gap-lg"}`}>
        {PROFILE_IMAGE !== null && (
          <div className="relative aspect-square w-full max-w-64 overflow-hidden rounded-xl border border-border bg-surface-subtle md:max-w-none">
            <Image src={PROFILE_IMAGE} alt={copy.images.profile} fill sizes="(min-width: 768px) 256px, 256px" className="object-cover" />
          </div>
        )}
        <div className="flex min-w-0 flex-col gap-sm">
          <div className="flex flex-col gap-xxs">
            <h2 className="text-section-heading text-ink">{block.name}</h2>
            <p className="text-caption text-muted">{block.headline}</p>
          </div>
          <p className="text-body text-ink-secondary">{block.summary}</p>
          {block.tags !== undefined && block.tags.length > 0 && (
            <ul className="flex flex-wrap gap-xs">
              {block.tags.map((tag, index) => (
                <li key={index} className="rounded-pill border border-border bg-surface-subtle px-sm py-xxs text-caption text-ink">
                  {tag}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      {block.details?.map((paragraph, index) => (
        <p key={index} className="text-body text-ink-secondary">
          {paragraph}
        </p>
      ))}
    </section>
  );
}
