---
id: magrolabs
title: Magrolabs
type: project
lang: en
updated: 2026-12-10
---

Magrolabs (magrolabs.com) is an online store for premium sports supplements in Peru, focused on creatine monohydrate, with prices in Peruvian soles. Richard Rodas worked on it as a full stack developer from May 2025 to July 2026. He built and operated the full stack: a Node.js, Express, Prisma and PostgreSQL API, the storefront, payment webhooks, electronic invoicing with SUNAT (the Peruvian tax authority) and observability in Axiom.

## Storefront

The storefront is the frontend of the platform: an Angular 21 application with prerendering and SSR, Tailwind CSS 3, deployed on Vercel.

- Catalog and product pages for creatine in 100 g, 250 g and 3 kg presentations.
- One-time purchase or monthly subscription, with a bag, checkout and payment through Flow, a payment gateway.
- A configurable welcome campaign ("Mi primera creatina") that can be free or a special price.
- Customer account: login, step-by-step sign-up, profile, orders, credit and subscription management.
- A loyalty program (Magropuntos), coupons and referrals.
- An SEO blog with guides, recipes, news, training, myths and sustainability, served from the backend.
- Customer support and legal pages, tools such as a water calculator and a survey, and real product reviews.
- SEO and analytics: per-view metadata, a blog sitemap, a build-time `llms.txt`, Meta Pixel, TikTok Pixel and Hotjar behind a cookie consent banner.

## AI assistant on WhatsApp

Richard also implemented an AI assistant for WhatsApp with RAG, to answer frequently asked questions, and developed purchases through WhatsApp as well as order management and tracking.

## What the storefront does not do

- It is not the backend. Orders, users, subscriptions, blog and reviews live in the Magrolabs API, which the storefront only consumes.
- It does not process payments: it redirects to Flow and receives the return, and the backend receives the payment confirmation.
- It has no admin panel; blog content is published from outside the repository.
- It does not run a Node server in production: the Vercel deployment is static, with prerendered pages and two small serverless functions that turn Flow's POST return into a redirect.
- It stores no secrets; its environment files hold only public configuration.

## Engineering practices

- Standalone components and signals, with Vitest unit tests and Playwright end-to-end tests.
- ESLint, Prettier and Husky with lint-staged, and a CI pipeline that runs lint, format, typecheck, build and tests on every pull request.
- Semantic Tailwind tokens only, so dark mode works everywhere.
- Two environments: `develop` for development and `main` for production.
