<p align="center">
  <img src="docs/brand/banner.svg" alt="CircuitBin — Self-hosted electronics component inventory by AMSTech" width="920">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-24%2B-2B36D9?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 24+">
  <img src="https://img.shields.io/badge/SQLite-node%3Asqlite-1E1B2E?style=flat-square&logo=sqlite&logoColor=white" alt="SQLite native">
  <img src="https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square&logo=docker&logoColor=white" alt="Docker Compose">
  <img src="https://img.shields.io/badge/PWA-Offline-1E1B2E?style=flat-square" alt="Offline PWA">
  <img src="https://img.shields.io/badge/Language-EN%20%7C%20ES-2B36D9?style=flat-square" alt="Bilingual EN and ES">
  <img src="https://img.shields.io/badge/License-GPLv3-FFE27A?style=flat-square&labelColor=1E1B2E" alt="GPLv3 License">
</p>

<p align="center">
  <strong>English</strong> · <a href="README.es.md">Español</a>
</p>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#ai-part-identification">AI Identification</a> ·
  <a href="#backups--offline-pwa">Backups &amp; Offline</a> ·
  <a href="#architecture">Architecture</a>
</p>

<p align="center">
  <img src="docs/capturas/inventario-claro.png" alt="CircuitBin main inventory grid with real component photos, category sidebar, and AI quick-add bar" width="880">
  <br>
  <em>Grid inventory view with real component photos, color-coded category filters, and optional AI photo identification.</em>
</p>

---

## Why CircuitBin?

**CircuitBin** (by **AMSTech**) is a lightweight, self-hosted digital parts organizer for makers, electronics hobbyists, Arduino/ESP32 builders, and homelabs.

Full BOM/ERP platforms such as InvenTree or Part-DB are built for manufacturing procurement and warehouse teams. CircuitBin focuses on what matters on a soldering bench: **remembering which modules are sitting in your organizer bins, checking pinouts without digging through PDF datasheets, and discovering which projects you can build right now from parts already in stock.**

- **Zero frontend frameworks**: vanilla ES modules, single CSS stylesheet, and native `node:http` + `node:sqlite`.
- **Single-file SQLite database**: backups and migrations fit cleanly in one file alongside your part photos.
- **Built for phone & desktop**: snap a photo directly on the bench with square cropping and offline PWA caching.
- **Bilingual UI & AI (`EN / ES`)**: defaults to English and switches between **English** and **Español** at any time in **Settings → Appearance → Language**.

---

## Features

- **Visual Part Inventory** — Grid or list view, real component photos, storage bin locations (`Location`), custom quantities (or `many` for bulk resistors/jumpers), `Flagged` reminders, bulk multi-select actions, and instant keyboard search (`/` across part names, pins, specs, and notes).
- **Color-Coded Interactive Pinouts** — Dedicated datasheet per component type grouped by function (**Power**, **Ground**, **Bus**, **Digital**, **Analog**, **Other**, **Do not use** — struck through for strapping/flash pins) plus prominent **Heads up** electrical warnings (e.g., 3.3 V logic tolerance, ADC2/Wi-Fi conflicts).
- **Stock-Matched Projects** — Pre-seeded starter builds and custom projects automatically cross-checked against your live inventory (`Ready to build` vs `Almost ready`), complete with wiring tables, step-by-step instructions, status tracking (`Idea` → `Building` → `Done`), Kanban task board, build log, and schematic attachments.
- **Optional AI Vision Identification** — Snap one board or photograph up to 40 loose parts on your bench; AI proposes names, types, specs, pinouts, and clarifying questions before saving a single byte, or audits existing datasheets with a live diff preview.
- **Data Hygiene & Normalization** — Inline renaming, category ordering, safe type merging, unused-type archiving, and one-click formatting standardization (`3.3 V`, `20 mA`, `I2C`) at zero AI cost.
- **Day & Graphite Themes** — Warm cream light mode (`#FFF6E9`) and soft graphite dark mode (`#18181D`), synced to system preference or toggled in the header.
- **Offline PWA & 1-Click Backups** — Installable progressive web app with offline browse cache, scheduled daily SQLite snapshots, full `.tar.gz` archive export/restore (DB + photos), pre-restore safety snapshots, and read-only JSON export.

---

## Screenshots

### Desktop Light & Dark Modes

| Light mode (Inventory Grid) | Dark mode (Graphite) |
| --- | --- |
| ![Inventory Light Mode](docs/capturas/inventario-claro.png) | ![Inventory Dark Mode](docs/capturas/inventario-noche.png) |

### Component Datasheet & Color-Coded Pinout

![ESP32-WROOM-32 Component Datasheet and Pinout](docs/capturas/ficha-esp32.png)

### Stock-Matched Projects & Build Guide

| Projects List (`Ready to build`) | Project Details (BOM, Wiring & Steps) |
| --- | --- |
| ![Projects List](docs/capturas/proyectos.png) | ![Air Quality Monitor Project](docs/capturas/proyecto-detalle.png) |

### Mobile Workbench View

| Mobile Inventory | Mobile Datasheet |
| --- | --- |
| <img src="docs/capturas/movil-inventario.png" alt="Mobile inventory view" width="320"> | <img src="docs/capturas/movil-ficha.png" alt="Mobile component datasheet" width="320"> |

---

## Quick Start

### Docker Compose (Recommended)

```bash
git clone https://github.com/msalexms/circuitbin.git
cd circuitbin
docker compose up -d
```

Open **`http://localhost:4321`** (database and photos persist under `./data`).

### Prebuilt Image (amd64 & arm64)

No clone needed — works on x86 servers and on a Raspberry Pi 4/5 (64-bit OS):

```bash
docker run -d --name circuitbin --restart unless-stopped \
  -p 4321:4321 -v "$PWD/data:/data" -e TZ=Europe/Madrid \
  ghcr.io/msalexms/circuitbin:latest
```

Tags: `latest` (newest build of `main`), a fixed version such as `0.1.0-beta.1` (see [Releases](https://github.com/msalexms/circuitbin/releases) and the [changelog](CHANGELOG.md)), and `beta` (newest beta).

### Local Node.js 24+

CircuitBin uses Node 24's built-in `node:sqlite` module — no native compilation needed:

```bash
git clone https://github.com/msalexms/circuitbin.git
cd circuitbin
npm install
npm start
```

> [!IMPORTANT]
> **Security & Network Exposure:** CircuitBin has no user accounts or built-in authentication. Run it inside your private LAN, over WireGuard/Tailscale, or behind an authenticated reverse proxy — never expose port `4321` directly to the public internet.

### Environment Variables

| Variable | Legacy Alias | Default | Description |
| --- | --- | --- | --- |
| `PORT` | — | `4321` | HTTP server port |
| `CIRCUITBIN_DATA` | `AMS_LAB_DATA` | `./data` (`/data` in Docker) | Directory for `lab.db` and `fotos/` |
| `CIRCUITBIN_COPIAS` | `AMS_LAB_COPIAS` | `<DATA>/copias` | Directory for automatic daily SQLite backups |
| `CIRCUITBIN_COPIAS_MAX` | `AMS_LAB_COPIAS_MAX` | `14` | Daily backups to retain (`0` disables auto-backups) |
| `IA_PROVEEDOR` | — | `opencode` | Initial AI provider (`opencode`, `openai`, `anthropic`, `google`, `openrouter`, `compatible`, `codex-cli`, `claude-cli`, `gemini-cli`) |
| `IA_CLAVE` | — | *(optional)* | Pre-configure API key at startup (not needed for `compatible` or local CLIs) |
| `IA_MODELO` | — | *(auto)* | Initial AI model identifier |
| `IA_URL` | — | *(optional)* | Base `/v1` URL for `IA_PROVEEDOR=compatible` (Ollama, LM Studio, etc.) |

*The image is published as `ghcr.io/msalexms/circuitbin` (formerly `ghcr.io/msalexms/ams-lab`, which no longer receives updates). Legacy `AMS_LAB_*` environment variables remain 100% compatible.*

---

## AI Part Identification

AI assistance is **100% optional** — CircuitBin works completely offline without any API key. Configure any supported provider in **Settings → AI (Provider & model)** — **OpenCode Go**, **OpenAI**, **Anthropic**, **Google Gemini**, **OpenRouter**, any **local / OpenAI-compatible server** (Ollama, LM Studio, vLLM, or custom `/v1` endpoint), or your **local subscription CLI** (**Codex CLI**, **Claude Code CLI**, or **Gemini CLI** installed and signed in on the same machine). Settings are stored per provider so you can switch between them without losing saved keys:

1. **Photo with AI** — Snap a component from phone or desktop. CircuitBin crops to a square locally and extracts part name, category, voltage specs, interfaces, pinout functions, electrical warnings, and follow-up questions if board silkscreen is ambiguous.
2. **Batch Detection (`Multiple parts`)** — Place up to 40 loose boards or sensors on a clean background and upload one overview photo. CircuitBin locates bounding boxes, lets you check what to keep, crops each item locally, and identifies them in parallel.
3. **Audit Existing Datasheets (`Fix with AI`)** — Review or fix an existing component or datasheet using new photos or a short text prompt; inspect every proposed change side by side with a live **Preview** tab before applying anything.
4. **Matched Language** — AI prompts automatically respond in your selected CircuitBin language (**English** or **Español**).

---

## Backups & Offline PWA

- **Full `.tar.gz` Export & Restore** — Download a single archive with `lab.db` and all part photos from **Settings → Data & backups**. Uploading an archive or `.db` inspects counts and schema version before applying, and automatically takes a `pre-restore` snapshot first.
- **Automated Daily Snapshots** — Once per day, CircuitBin writes an atomic `VACUUM INTO` copy of SQLite plus incremental backups of new photos.
- **Offline Read Mode** — A lightweight Service Worker (`sw.js`) caches the app shell and latest `/api/datos` snapshot so you can still look up pinouts and parts while standing at a workshop bench with poor Wi-Fi.

---

## Architecture

| Layer | Implementation |
| --- | --- |
| **Runtime & DB** | Node.js 24+ (`node:http`, `node:sqlite`, `node:crypto`, `node:zlib`) — zero Express or ORM dependencies |
| **Frontend** | Vanilla JS ES modules, no build step (`public/js/*.js`, `public/i18n.js`, `public/style.css`, Service Worker `public/sw.js`) |
| **AI Integration** | Vercel AI SDK (`ai`, `@ai-sdk/openai-compatible`, `@ai-sdk/openai`, `@ai-sdk/anthropic`, `@ai-sdk/google`, `zod`) behind an explicit user confirmation workflow |
| **Schema** | Versioned SQLite (`v11`) documented in [docs/modelo-datos.md](docs/modelo-datos.md) |
| **Brand Assets** | Custom Thor Chip-Bin sticker in [docs/logo/circuitbin.svg](docs/logo/circuitbin.svg) & banner in [docs/brand/banner.svg](docs/brand/banner.svg) |

---

## License

Copyright (C) 2026 Alejandro Martín (AMSTech). Released under the [GNU General Public License v3.0](LICENSE): you can use, study, share and modify it, and any version you distribute must stay under the GPLv3 with its source code available.

<p align="center">
  <img src="public/amstech-ui/logo/sello-en.svg" alt="Built by AMSTech" width="210">
</p>
