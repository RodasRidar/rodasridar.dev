---
id: 4castly
title: 4Castly
type: project
lang: en
updated: 2026-12-10
---

4Castly (4castly.ai) is a B2B SaaS for demand and stock forecasting, for businesses that buy and sell physical goods. Richard Rodas started building it in September 2026 and it is currently a non-commercial pilot. The stack is React, FastAPI and PostgreSQL, with TimesFM as the forecasting model. A large language model normalizes the files each company uploads and answers questions about the forecast.

## What it does

- A company uploads a sales or inventory export, confirms how the system understood it, and gets a weekly demand forecast per product with a range (low, expected, high).
- It also turns the forecast into stock decisions: weeks of coverage left, which products are at risk, how much to buy and by when.
- The user can then ask a chat assistant questions about the results in plain language.
- The first client is a chemical and pharma importer that exports a printed "Kardex" Excel report.

## How it works

- Ingestion accepts two kinds of files: the Kardex Excel report and a generic tabular template (date, product code, product name, quantity sold, stock). The format is detected automatically and the proposed column mapping is shown for the user to confirm or edit before anything is computed.
- Cleaning builds weekly demand series per product and imputes weeks censored by stockouts, so a week without stock is never mistaken for low demand.
- Forecasting is weekly, with p10, p50 and p90 ranges. TimesFM is the primary model in the pilot, with statsforecast AutoETS as baseline and fallback. Products with too little history fall back to a simple method and are flagged as low reliability.
- Inventory decisions include projected stock, stockout week, coverage range, risk level (critical, medium, optimal), suggested purchase quantity and buy-before date, ABC classification and a "what if I order this" scenario.
- The chat assistant streams answers over the results. It never writes a number itself: figures come from read-only tools and are substituted by the server, and any digit the model invents is masked.
- The UI and assistant are Spanish first.
- It is multi-tenant: each company only sees its own data, enforced by row-level security in PostgreSQL and verified by tests on every table.

## Architecture

The web app (React 19 and Vite) talks to a FastAPI API, backed by Supabase (Postgres, Auth and Storage). A Python worker deployed on Modal runs ingestion, cleaning (Polars and Pandera), the forecaster and the inventory formulas, then publishes the run. The worker is hexagonal: the domain has no IO, ports are interfaces, and adapters implement them, so the forecasting model can be swapped without touching the rest.

## Limits

- It is not an ERP, a WMS or a purchasing system. It recommends quantities and dates, but does not create purchase orders or write back to a company's systems.
- Data comes in by file upload; Google Sheets and database connectors are planned, not built.
- Forecasting is weekly only; a monthly forecast is not built yet.
- It does not do multi-warehouse optimization, pricing or promotion modelling. Each product is forecast from its own history.
- Access is by invitation; there is no self-service sign-up.
- The assistant reads and explains results. It never makes decisions or edits data.

## Licensing

The TimesFM 3.0 weights are non-commercial, so they are used only in the local, non-commercial pilot. Dev and production use AutoETS. Replacing TimesFM with a commercially licensed model is a release gate before any commercial use.
