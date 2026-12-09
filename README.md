This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Environment variables

Names only; never commit values. Set them in a local `.env.local` (not tracked) and in the Vercel project settings.

- `OPENROUTER_API_KEY`: OpenRouter API key used to route chat completions.
- `DATABASE_URL`: Postgres (pgvector) pooled connection string used at runtime.
- `DATABASE_URL_UNPOOLED`: Postgres direct (non-pooled) connection string used by ingestion and migrations.
- `UPSTASH_REDIS_REST_URL`: Upstash Redis REST URL used for per-IP rate limiting.
- `UPSTASH_REDIS_REST_TOKEN`: Upstash Redis REST token used for per-IP rate limiting.
- `LANGFUSE_PUBLIC_KEY`: Langfuse public key for tracing.
- `LANGFUSE_SECRET_KEY`: Langfuse secret key for tracing.
- `LANGFUSE_BASE_URL`: Langfuse API base URL (region host).
- `BOOKING_URL`: `https:` address of the booking page. Server-only (no `NEXT_PUBLIC_` prefix): visitors are sent through `/go/book`, so the provider's address never reaches the browser. When unset or not a valid `https:` URL, `/go/book` is a 404 and the booking button does not render.

## The booking funnel: what each step measures, and what it cannot

No client analytics script is installed, so every step below is read from the platform's request logs.

| Step | Signal | Limit |
|------|--------|-------|
| Visits | CDN requests for `/en` and `/es` | Coarser than pageviews: counts bots and prefetches, and says nothing about a person. |
| Messages sent | `POST /api/chat` requests (log line `step: "message_received"`) | Counts requests the server accepted past parsing, including ones later refused by the bot check or the rate limit. |
| Chip clicks | the `source` field (`"chip"` or `"text"`) on those requests | Only requests that reach the server; a chip clicked while the limit is spent is still a request. |
| Booking-CTA clicks | `GET /go/book` requests (log line `step: "booking_click"`), with `from` naming the slot (`contact` or `limit`) | A click is a request, not a person: a double click or a prefetch counts twice. |

**Retention is the real limit.** These are platform logs, not a durable counter. They are kept for as long as the hosting plan keeps logs, and then they are gone. A funnel that survives needs either an analytics product or a table, and nobody has decided which.

**Separately, and not to be blurred into the above:** this measures *clicks to book*, never *calls booked*. There is no booking webhook, so the site cannot know whether a visitor who clicked then booked.

**Changing `BOOKING_URL` needs a redeploy, and the two halves move at different times.** `/go/book` reads the variable per request, so it starts or stops working immediately. Whether the button RENDERS is decided when `/en` and `/es` are prerendered, which keeps those pages static. So setting the variable without rebuilding gives a working `/go/book` and no button, and unsetting it without rebuilding gives a visible button that 404s — the one thing the button is designed never to do. Redeploy after changing it; Vercel offers to.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
