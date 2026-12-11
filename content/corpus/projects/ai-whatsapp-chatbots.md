---
id: ai-whatsapp-chatbots
title: AI agents for WhatsApp
type: project
lang: en
updated: 2026-12-10
---

AI agents for WhatsApp is a freelance project Richard Rodas worked on in 2026. He built conversational agents with Node.js, TypeScript, webhooks, Redis and PostgreSQL, running in production.

## What he built

- Conversational agents that receive WhatsApp messages through webhooks, with Redis and PostgreSQL behind them.
- RAG over PostgreSQL, so answers are grounded in the client's own content.
- Tool calling with LLMs through OpenRouter.
- MCP servers.
- Evals to measure the accuracy and safety of the answers.

## WhatsApp assistant for a labor-law firm

One of these agents is a WhatsApp assistant for a labor-law firm in Lima, Peru. It talks to the people who write to the firm's WhatsApp number, answers their general questions, and takes them from the first message to a paid, confirmed consultation (asesoría) booked in Google Calendar. A human advisor validates every payment.

## Related work

Richard also built the WhatsApp assistant for Magrolabs, described in that project's entry.
