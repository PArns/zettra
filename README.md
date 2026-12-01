# Zettra

A self-hosted, AI-first **personal document graph**: drop in PDFs, scans, photos, handwriting,
audio, e-mails and calendar events — Zettra extracts the text (OCR, handwriting, transcription),
enriches it with tags and metadata, links related objects into a graph, makes everything
instantly searchable, and exposes it via MCP. Every machine decision is reviewable in a
debug UI.

> **Status:** fresh start. The repository was reset on 2026-12-01 for a new concept.
> The previous "second brain / supertag" implementation lives in git history on `main`.

- Design document: [`docs/design.md`](docs/design.md)
- Contributor orientation: [`CLAUDE.md`](CLAUDE.md)

Build order: backend + debug UI first (phases 0–4), then connectors, audio, handwriting,
canvas and the product UI — see design doc §15.
