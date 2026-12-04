import { z } from "zod";

export const CORPUS_TYPES = ["bio", "project", "experience", "skill", "faq"] as const;

const isRealDate = (value: string) => {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

export const frontmatterSchema = z.strictObject({
  id: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "must be a kebab-case slug (lowercase letters, digits, hyphens)"),
  title: z.string().min(1, "must not be empty"),
  type: z.enum(CORPUS_TYPES),
  lang: z.literal("en", "must be exactly \"en\""),
  updated: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "must be an ISO date in the form YYYY-MM-DD")
    .refine(isRealDate, "must be a real calendar date"),
});

export type Frontmatter = z.infer<typeof frontmatterSchema>;
