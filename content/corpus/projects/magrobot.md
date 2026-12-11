---
id: magrobot
title: Magrobot
type: project
lang: en
updated: 2026-12-10
---

Magrobot is a voice agent that drives Claude Code from Telegram. Richard Rodas sends a voice note in Spanish; the bot transcribes it, runs the task in the repository he chose, and answers with another voice note telling him what happened. It uses Whisper (whisper.cpp) for speech-to-text and a macOS voice for text-to-speech. It is a personal project at version 1.0.0 that runs only on his own Mac (macOS, Apple Silicon).

## Why it exists

Claude Code can do real work in a repository, but its interface assumes a terminal and a person looking at it. Magrobot lets him direct Claude Code with no hands and no screen, for example while driving, walking or cooking. Everything runs locally at no recurring cost: transcription with whisper.cpp, voice with the macOS `say` command, and Claude Code through his already-installed `claude` CLI. Telegram is only the transport.

## What it does

- Receives Spanish voice notes from a single authorized Telegram chat and transcribes them locally (ffmpeg and whisper.cpp).
- Reads back what it understood and waits for confirmation before touching anything.
- Runs the task with `claude -p` in headless mode inside the active repository, with named sessions per repository that resume between tasks.
- Replies with a short voice summary plus the detail as text.
- Blocks dangerous actions by default (such as `git push`, deploys, `rm -rf` and destructive migrations) and asks for explicit confirmation before allowing only that one action.
- Relays Claude's questions when it needs a decision, and warns if the repository has uncommitted changes before starting.
- Manages several repositories and sessions by voice or command, and survives restarts by persisting state and detecting pending tasks on startup.
- Has a driving mode that plays pending prompts aloud.

## Speech: Whisper for voice input, a macOS voice for output

Magrobot is the project where Richard uses Whisper for speech recognition. Incoming Telegram voice notes are converted with ffmpeg to 16 kHz mono audio and transcribed locally by whisper.cpp, the C++ port of OpenAI's Whisper, with the multilingual `ggml-small` model forced to Spanish. Nothing is sent to a cloud speech service.

For the reply, the macOS `say` command speaks a short summary in the Paulina voice (Mexican Spanish), and ffmpeg encodes it as OGG/Opus so Telegram plays it as a voice note.

## Security model

- Only one authorized chat ID is served; any other chat gets total silence.
- Every voice note is read back and needs an explicit yes before it runs.
- A tool blocklist denies risky commands, and a critical action that is confirmed runs with a strict allowlist for just that action. Each tool invoked in the resumed run is audited, and an alert is sent if it exceeds what was confirmed.
- The blocklist is a pattern-based safety net, not a sandbox.

## Architecture

The code is hexagonal: the core (a state machine for pending decisions, keywords and parsing) does not depend on Telegram, `claude` or macOS. Adapters handle Telegram (grammY with long polling), the Claude runner and stream parser, speech to text, text to speech, and persistence. The pipeline is Telegram voice note, ffmpeg conversion, whisper.cpp transcription, confirmation gate, `claude -p`, `say` voice reply, then back to Telegram. It is written in TypeScript on Node.js 22 or later.

## What it does not do

- It is not a general conversational assistant; each note is a coding task for a configured repository.
- It runs one Claude process at a time, with other tasks waiting in a FIFO queue.
- It has no real-time voice calls or wake phrase, and it is not multi-user.
- It is not hosted in the cloud and does not work on Linux or Windows.
- It uses no paid services: no cloud speech services and no model APIs of its own.
- It does not replace reviewing the code that Claude writes.
