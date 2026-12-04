# Changelog

Each version that lands on `main` is published automatically: the Docker image gets its version tag and a GitHub
release is created from the matching section below. To ship a new version, bump `version` in `package.json`
(`npm version <x.y.z> --no-git-tag-version`), add its section here and merge.

## Unreleased

## 0.1.0-beta.2

- **Multi-provider AI & subscription CLIs** — choose between OpenCode Go, OpenAI, Anthropic, Google Gemini, OpenRouter, any local/OpenAI-compatible endpoint (Ollama, LM Studio, vLLM, custom `/v1` URL), or your local subscription CLI (`Codex CLI`, `Claude Code CLI`, `Gemini CLI`) with updated GPT-6, Gemini 3.8/4, and Claude 5.5 default catalogs. Settings are stored per provider so you can switch freely without losing keys (DB schema `v12`).
- Subscription CLIs are locked down: model ids are restricted to safe characters (no command injection through `cmd.exe`
  on Windows), and Gemini CLI runs with every tool denied by an admin policy, no extensions, and a trusted temp folder
  (current versions refused to run there before).
- AI retries without reasoning or structured output only when the provider's 400 says that is the problem; per-model
  average cost is computed per provider; a pending AI request whose provider was removed now says so instead of
  sending its model to another provider.
- License changed from MIT to the GNU General Public License v3.0 (GPL-3.0-only). Versions up to 0.1.0-beta.1 were
  released under MIT.

## 0.1.0-beta.1

First public beta of CircuitBin.

- **Inventory** — parts with photos (or the drawing of their type), quantity, location and per-part data; list or
  grid view, categories, search across parts, pins and notes, bulk edit and delete with undo.
- **Glossary** — one datasheet per component type with color-coded pinouts (one pin per row, with notes), interfaces,
  extra data and a “Heads up” box; edit by hand or with AI.
- **Projects** — stock-matched recipes (material, wiring, steps) plus your own status, task board, build log and files.
- **Optional AI** (OpenCode Go) — add a part from photos, split a photo with many parts, fix existing datasheets;
  nothing is saved until you confirm it.
- **Data hygiene** — consistent formatting of units and interfaces, archive, merge and delete types and categories,
  full change history.
- **Backups** — daily SQLite snapshots, full `.tar.gz` export and restore with a safety copy first.
- **Offline PWA**, English and Spanish UI, light and dark themes.
- Docker image for `linux/amd64` and `linux/arm64`.

Known limits: no user accounts or authentication (run it on your LAN or behind Tailscale/an authenticated proxy).
