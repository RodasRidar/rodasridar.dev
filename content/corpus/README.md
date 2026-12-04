# Corpus authoring guide

Every fact the chat says about Richard comes from the markdown files in this folder. Add a file, run the lint, commit. Nothing else feeds the bot.

## Quick path

1. Create `content/corpus/<area>/<id>.md` (the filename is the `id` plus `.md`).
2. Fill the five frontmatter fields below, then write the body in English.
3. Run `pnpm corpus:lint`. Fix every line it reports.
4. Commit only when the lint prints `OK`.

## Frontmatter

```markdown
---
id: my-project
title: My Project
type: project
lang: en
updated: 2026-12-03
---
```

| Field | Rule |
|-------|------|
| `id` | Kebab-case slug. Unique across the whole corpus. Must equal the filename without `.md`. |
| `title` | Human-readable, not empty. |
| `type` | One of `bio`, `project`, `experience`, `skill`, `faq`. |
| `lang` | Exactly `en`. The corpus is English only; the chat translates at answer time. |
| `updated` | Real calendar date, `YYYY-MM-DD`. |

Any other key is rejected. Subfolders are free-form; only the `id` matters.

## Sanitization rule (read before writing)

Never write these into a corpus file, in any language:

- **Names of banking clients.** Anonymize: write "a top-5 Mexican bank", not the bank's name.
- **Salary, rate or compensation expectations**, including figures such as `80k`, currency amounts, or phrases like "day rate".

This is enforced when you author, not when the bot answers: a chunk that was never indexed cannot be retrieved. The lint scans the whole file, frontmatter included.

## Denylist layers

| Layer | File | In git? | Holds |
|-------|------|---------|-------|
| Committed | `denylist.json` | yes | Structural patterns only (salary vocabulary, currency shapes, `Banco <Name>` shapes). **Never a real client name.** |
| Local | `denylist.local.json` | **no, gitignored** | Specific terms you never want published. |

The local file looks like `{ "terms": ["Some Name"] }`. The lint prints which layers ran, for example `denylist: 10 committed patterns, local list not present`. If you expected your local list and it says "not present", the guard is running at half strength: create the file before you author.

Reports name the rule and the line, never the matched term, so logs stay clean.

## When the lint fails

Each failure is one line: `FAIL <file> [<field>]: <reason>`. All failures are listed in one run.

| Field shown | Meaning | Fix |
|-------------|---------|-----|
| a frontmatter key | Missing, or the value is invalid | Correct that key |
| `id` | Duplicate, or does not match the filename | Rename the file or the `id`, keep them equal |
| `frontmatter` | Block missing, unclosed, or a line is not `key: value` | Fix the `---` block |
| `line N` | Denylist match on that line | Anonymize or delete the text. Do not edit the denylist to make it pass |

## Do not

- Invent or round facts. If you do not have the source, leave the entry out.
- Weaken `denylist.json` to silence a failure.
- Put a client name anywhere in git, including this folder's denylist.
