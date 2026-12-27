<div align="center">

# Vercel Clone — Backend & AI Orchestration Engine

**Automated Git deployments, isolated Docker/ECS builds, wildcard S3 reverse proxying, and AI website generation in one unified backend.**

<p>
  <img src="https://img.shields.io/badge/Node.js-18%2B-339933?style=flat&logo=node.js&logoColor=white" alt="Node.js 18+" />
  <img src="https://img.shields.io/badge/TypeScript-5.0-3178C6?style=flat&logo=typescript&logoColor=white" alt="TypeScript 5" />
  <img src="https://img.shields.io/badge/Express-4.18-000000?style=flat&logo=express&logoColor=white" alt="Express 4" />
  <img src="https://img.shields.io/badge/PostgreSQL-Prisma-2D3748?style=flat&logo=postgresql&logoColor=white" alt="PostgreSQL + Prisma" />
  <img src="https://img.shields.io/badge/Docker-Compose-2496ED?style=flat&logo=docker&logoColor=white" alt="Docker Compose" />
</p>

</div>

`vercelserver` is the backend for a Vercel-style deployment platform. It separates **control** (API + auth + AI orchestration), **build execution** (isolated containers), and **static delivery** (wildcard subdomain proxy to S3) into three discrete services, plus an ingress service for deployed apps.

> [!TIP]
> **Fastest path:** Docker Compose brings up Redis, the API server, the S3 reverse proxy, and the ingress service from the repo root — no per-service installs needed. See [Get started](#get-started).

---

## Get started

**Prerequisites:** Docker with Compose, and a PostgreSQL `DATABASE_URL` (see [Prerequisites](#prerequisites) and [Configuration](#configuration)).

```bash
# 1. Configure environment (root .env — see Configuration below)
#    DATABASE_URL, REDIS_URL, AWS keys, BUCKET_NAME, AI provider keys

# 2. Start everything
docker compose up -d --build

# 3. Verify the API is responding
curl http://localhost:8001/projects
```

That's it. Compose starts:

| Service | Container | Host port | What it does |
| --- | --- | --- | --- |
| `redis` | `vercel_clone_redis` | `16379` → `6379` | Build-log and agent-activity Pub/Sub |
| `api-server` | `vercel_clone_api` | `8001` → `8800` | Express API, auth, AI generation, deploy triggers |
| `s3-reverse-proxy` | `vercel_clone_proxy` | `8000` | Wildcard `<subDomain>.localhost:8000` → S3 static assets |
| `ingress-api` | `ingress-api` | `80`, `9080` | Ingress for deployed containers (`deploy-engine`) |

> [!NOTE]
> `build-server` is **not** started by Compose. It is designed to run inside Docker / AWS ECS Fargate as a one-shot build task (see [Project structure](#project-structure)).

---

## See it in action

Deploying a Git project, or generating a site from a prompt, flows through the same control plane:

```text
$ curl -X POST http://localhost:8001/project \
    -H "Content-Type: application/json" \
    -d '{"name":"my-site","gitURL":"https://github.com/you/my-site"}'
# → project stored with a generated subDomain, deployment queued

$ curl http://localhost:8001/projects
# → { "status": "success", "data": { "projects": [ ... ] } }
```

Build logs and AI agent activity stream back to the client in real time over Redis Pub/Sub bridged to Socket.IO — the dashboard and Logs views update live while a build or generation is running.

---

## Core capabilities

What you get out of the box:

| Capability | Description |
| --- | --- |
| **Containerized Git Builds** | Launches isolated Docker / AWS ECS Fargate tasks to build repositories on demand. |
| **Real-Time Log Streaming** | Streams live build and AI agent activity via Redis Pub/Sub and Socket.IO. |
| **Wildcard S3 Reverse Proxy** | Resolves `<subDomain>.localhost:8000` dynamically to S3 static assets (Python/FastAPI service). |
| **AI Website Builder** | Multi-provider LLM pipeline with retries, fallback chain, Zod validation, and Code Intelligence tool steps for edits. |
| **Deterministic Design Palettes** | 13 curated palettes selected by keyword scoring and locked into the generation prompt — the model may not invent or substitute colors. |
| **Visual QA** | The generated site is built in a temp directory, screenshotted with headless Chrome, and scored by a vision model; at most one design fix is applied, and only if it scores higher. |
| **JWT Auth & Rate Limiting** | Scopes projects and deployments per user with `scrypt` password hashing and per-user rate limits (AI generation is additionally rate-limited per client). |

---

## Architecture

`vercelserver` separates control, build execution, and static edge delivery into three discrete services:

1. **Control Plane (`api-server`):** Express + Prisma + PostgreSQL orchestrator handling project creation, JWT authentication, AI site generation, and deployment triggers.
2. **Build Plane (`build-server`):** Isolated Docker / AWS ECS Fargate container that clones repositories, runs `npm install && npm run build`, streams logs, and uploads static assets to S3.
3. **Edge & Proxy Plane (`s3-reverse-proxy`):** Wildcard subdomain reverse proxy mapping `http://<subDomain>.localhost:8000` directly to S3 static artifacts.

```mermaid
flowchart TD
    User([Developer / End User])
    GitHub[(GitHub Repository)]

    subgraph Control_Plane ["Control Plane"]
        direction TB
        API["API Server (Express)"]
        DB[(PostgreSQL)]
    end

    subgraph Build_Plane ["Build Engine (AWS ECS)"]
        direction TB
        Builder[Build Container]
        Logs[Kafka / Redis Logs]
    end

    subgraph Hosting_Proxy ["Data & Edge Plane"]
        direction TB
        Proxy[S3 Reverse Proxy]
        S3[(AWS S3 Bucket)]
    end

    User -- "1. POST /project" --> API
    API -- "2. Store Metadata" --> DB
    API -- "3. Provision Task" --> Builder
    Builder -- "4. Clone Source" --> GitHub
    Builder -- "5. Stream Live Logs" --> Logs
    Builder -- "6. Upload Static Output" --> S3
    User -- "7. Visit subDomain.localhost:8000" --> Proxy
    Proxy -- "8. Proxy to S3" --> S3
```

---

## Advanced Agentic Engineering

The generation system is a **bounded agent**, not a single prompt: deterministic code narrows context and constrains design *before* any model is called, the model then works through a validated tool loop, and build + visual self-checks close the loop before anything is saved. Every stage emits structured activity events, so the whole run is observable live in the client.

```mermaid
flowchart LR
  P["User prompt"] --> PS["Palette selector<br/>deterministic keywords"]
  P --> CI["Code Intelligence<br/>repo map + AST intel"]
  PS --> AG["Agent loop<br/>read · find · related · apply"]
  CI --> AG
  AG --> PC["Provider chain<br/>retry -> fallback"]
  PC --> ZV["Zod validation"]
  ZV --> SB["Sandbox build"]
  SB -->|build error| FX["fixBuildErrorWithAI"]
  FX --> SB
  SB --> QA["Visual QA<br/>screenshot -> critique"]
  QA -->|score below 7, max 1 fix| FD["fixDesignWithAI"]
  FD --> QA
  QA --> DB[("PostgreSQL<br/>ProjectFile + Conversation")]
  AG -.-> EV["Socket.IO activity events"]
  QA -.-> EV
```

**Context graph** — the orchestrator and the subsystems it coordinates:

```mermaid
flowchart TB
  ORCH["AI Orchestrator<br/>aiService.ts"]
  ORCH --> PAL["Palette Library<br/>13 palettes · adherence audit"]
  ORCH --> CI2["Code Intelligence<br/>repo map · symbol search"]
  ORCH --> PROV["Provider Chain<br/>5 providers · retry / fallback"]
  ORCH --> SB2["Sandbox<br/>InstaBox verify + repair"]
  ORCH --> QA2["Visual QA<br/>headless Chrome + vision critique"]
  ORCH --> DB2[("PostgreSQL<br/>files · conversations")]
  ORCH --> RT["Redis Pub/Sub<br/>Socket.IO activity stream"]
```

### Capability status — implemented vs experimental vs not yet

Every row below was verified against the code. "Experimental" means the code path exists but is best-effort or disabled by default; "Not implemented" items are gaps, **not** features of this codebase today (there is no roadmap file in the repo).

| Capability | Status | Evidence |
| --- | --- | --- |
| Multi-provider chain with retry/backoff and fallback | **Implemented** | `aiService.ts` — `gemini -> nemotron -> openrouter -> openai -> anthropic` |
| Tool-calling edit agent (JSON actions, Zod-validated, capped tool steps) | **Implemented** | `aiService.ts` (`MAX_TOOL_STEPS`), `codeIntel.ts` repo map |
| Deterministic palette selection + locked prompt block + adherence audit | **Implemented** | `paletteLibrary.ts` — no LLM call for selection |
| Prompt guardrails (token-only colors with shades, icon whitelist, no external images, CTA/mobile/pricing rules) | **Implemented** | System prompt in `aiService.ts` |
| Visual QA loop — temp build → headless screenshot → vision critique → at most 1 fix, keep-best | **Implemented** | `index.ts` Visual QA loop, `screenshotService.ts` |
| Live agent activity (typed events, Redis Pub/Sub → Socket.IO, history endpoint) | **Implemented** | `agentActivity.ts`, `GET /agent/:projectId/history` |
| Conversation + file memory | **Implemented** | Prisma `Conversation` / `ProjectFile` models |
| Sandbox build verification + build-error self-repair (InstaBox) | **Experimental** | `sandboxService.ts` — runs only when a sandbox slot is available; on the free plan the slot was full during testing and generation degraded gracefully to unverified files |
| Mobile Visual QA screenshots | **Experimental** | `screenshotService.ts` — implemented behind `AI_VISUAL_QA_MOBILE`, off by default |
| Fallback-provider quality variance (e.g. Nemotron reasoning fallback can be slow or empty on some steps) | **Experimental** | Observed in live runs; the chain continues to the next provider |
| Token-streaming generation | **Not implemented** | Provider calls are request/response JSON today; long generations can time out |
| Automatic sandbox slot lifecycle (reuse/purge slots) | **Not implemented** | Slot-full currently degrades gracefully instead of being managed |
| Default-on multi-viewport Visual QA scoring | **Not implemented** | Mobile QA is env-gated only (see above) |

### Design principles

- **Deterministic first** — palette choice, repo context, and palette auditing are plain code, not model judgment.
- **Bounded autonomy** — tool-step caps, max-one visual fix, keep-best scoring, auth + rate limits on generation.
- **Graceful degradation** — sandbox and Visual QA failures never fail the whole generation; unverified files are saved as-is.
- **Observable by default** — palette, model, tool steps, files, build, and QA score are emitted as activity events in real time.

---

## How AI website generation works

`POST /ai/generate` (authenticated, rate-limited) runs a fixed pipeline in `api-server/aiService.ts`:

1. **Palette selection** — `selectPalette()` scores the user prompt against each palette's keywords (deterministic, no LLM call) and injects a locked palette block into the prompt: approved tokens, gradients, recipe, and text/background pairings.
2. **Provider call with fallback** — the selected provider is tried with retries; permanent or repeated failures fall through the provider chain (below). Structured JSON output is validated with Zod.
3. **Edit tool loop (follow-ups)** — for existing projects, the agent receives a compact repo map (`Code Intelligence`) and may `read_files` / `find_symbol` / `related_files` before returning `apply_changes` with only the modified files.
4. **Sandbox verification (optional, graceful)** — when InstaBox is configured, the sandbox builds and checks the site; if the sandbox slot is unavailable, generation continues with a warning instead of failing.
5. **Visual QA** — the project is built in a temp directory (`screenshotService.ts`), screenshotted in headless Chrome (desktop, optionally mobile), and critiqued by a vision model. At most one design fix is attempted, and the higher-scoring version is kept.
6. **Persist + stream** — files are saved as `ProjectFile` rows and every step (palette, model, files, build, QA score) is emitted as structured agent activity over Socket.IO for the inline chat feed.

### Provider chain

Default order (override the first with `AI_PROVIDER`):

```text
gemini -> nemotron -> openrouter -> openai -> anthropic
```

| Provider | Model env var | Default model |
| --- | --- | --- |
| Gemini | `GEMINI_MODEL` | `gemini-4-hydrogen` |
| Nemotron | `NEMOTRON_MODEL` | `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` |
| OpenRouter | `OPENROUTER_MODEL` | `~google/gemini-flash-latest` |
| OpenAI | `OPENAI_MODEL` | `gpt-4o-mini` |
| Anthropic | `ANTHROPIC_MODEL` | `claude-3-5-sonnet-latest` |

> [!NOTE]
> A Gemini `503 UNAVAILABLE` response means that model is temporarily overloaded on Google's side (common on free tiers). The pipeline retries with backoff, then falls back to the next provider automatically.

### Palette library

13 palettes live in `api-server/paletteLibrary.ts`. The first three are JS-Mastery-inspired and win keyword ties; **Midnight SaaS is the default** when no keyword matches.

| Palette | Mood | Trigger keywords (examples) |
| --- | --- | --- |
| **Midnight SaaS** ★ default | Deep-navy premium SaaS with electric glow | saas, dashboard, fintech, payments |
| **Brainwave AI** | Dark violet AI, rainbow conic accents | ai, chatbot, copilot, futuristic |
| **Sky Violet** | Light lavender editorial chapters diving into dark | portfolio, creative agency, award, gaming |
| Aurora Borealis | Dark, futuristic, premium tech | ai, futuristic, portfolio, neon |
| Ocean Depth | Clean, trustworthy light SaaS | saas, dashboard, fintech, payments |
| Royal Navy + Gold | Premium finance and enterprise | bank, wealth, luxury, insurance |
| Botanical Sage | Calm wellness and nature | wellness, yoga, organic, eco |
| Sunset Terracotta | Warm food and creative brands | coffee, food, restaurant, travel |
| Cyber Neon | Electric developer/gaming energy | devtools, gaming, crypto, cli |
| Rose Quartz | Soft beauty and fashion | beauty, fashion, cosmetics, salon |
| Desert Sand | Premium light architecture/real estate | real estate, architecture, interior |
| Mono + Electric | Minimal monochrome, one electric accent | api, minimal, infrastructure, cloud |
| Burgundy Luxe | Rich premium fashion/jewelry | jewelry, luxury, wine, hotel |

New design tokens added for the JS-Mastery palettes (template `tailwind.config.js` in `aiService.ts`):

| Token family | Key shades |
| --- | --- |
| `midnight` | `midnight-900 #080D27` (page), `midnight-300 #3C52D9` (royal primary), `midnight-50/100` (lavender-white text) |
| `electric` | `electric-300 #2EF2FF` (cyan pop) |
| `limepop` | `limepop-300 #C8EA80` (lime accent) |
| `flare` | `flare-300 #FF98E2` (pink accent) |

Gradient tokens: `bg-midnight-glow`, `bg-electric-gradient`, `bg-brainwave-conic` (conic celebration ring), `bg-sky-gradient` — alongside the original `bg-aurora`, `bg-ocean-gradient`, `bg-sunset-gradient`, `bg-mint-gradient`.

---

## Prerequisites

| Requirement | Minimum | Check | Notes |
| --- | --- | --- | --- |
| Node.js | 18+ | `node --version` | For `api-server` / `build-server` local runs |
| Docker + Compose | any recent | `docker compose version` | Recommended way to run the stack |
| PostgreSQL | any | — | Via `DATABASE_URL` (Neon/Aiven/local all work) |
| Python | 3.x | `python --version` | Only for running `s3-reverse-proxy` outside Docker |

---

## Installation & setup

### 1. Install dependencies (local development)

```bash
cd api-server && npm install
cd ../build-server && npm install
cd ../s3-reverse-proxy && python -m venv .venv && pip install -r requirements.txt
```

### 2. Sync database schema

```bash
cd api-server
npx prisma generate
npx prisma db push
```

### 3. Run locally

```bash
# Start all services with Docker Compose (recommended)
docker compose up -d --build

# Or run api-server directly (needs DATABASE_URL + REDIS_URL reachable)
cd api-server && npm run dev
```

<details>
<summary><b>Running services without Docker</b> (click to expand)</summary>

```bash
# API server (TypeScript, auto-restart)
cd api-server && npm run dev          # listens on port 8800

# S3 reverse proxy (Python/FastAPI)
cd s3-reverse-proxy && uvicorn main:app --host 0.0.0.0 --port 8000

# Build server — designed for Docker / AWS ECS Fargate, not the host.
# To build it locally instead:
cd build-server && npm run build && npm start
```

A production variant of the stack is defined in `docker-compose.prod.yml`.

</details>

> [!IMPORTANT]
> **Secrets live in `.env` files only.** The root `.env` provides values that Compose passes into `api-server` (database, Redis, AWS, and AI provider keys). Never commit real keys — the repo `.env` is local configuration, not documentation.

---

## Configuration

Environment variables are read from the root `.env` (Compose interpolation) and/or `api-server/.env` for local runs.

| Variable | Used by | Notes / default |
| --- | --- | --- |
| `DATABASE_URL` | api-server (Prisma) | **Required.** PostgreSQL connection string |
| `REDIS_URL` | api-server, build-server | Compose sets `redis://redis:6379` |
| `ACCESSKEY_ID`, `SECRET_ACCESSKEY` | api-server, build-server | AWS credentials (ECS/S3) |
| `BUCKET_NAME` | build-server, s3-reverse-proxy | S3 bucket for built sites (default set in Compose) |
| `AWS_REGION`, `BASE_DOMAIN` | s3-reverse-proxy | Default `ap-south-1` / `localhost` |
| `AI_PROVIDER` | api-server | First provider; default `gemini` |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | api-server | Default model `gemini-4-hydrogen` |
| `HARNESS_API_KEY`, `NEMOTRON_MODEL` | api-server | Nemotron fallback |
| `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` | api-server | OpenRouter fallback |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | api-server | OpenAI fallback |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | api-server | Anthropic fallback |
| `DEEPSEEK_API_KEY` | api-server | Passed through by Compose when configured |
| `AI_VISUAL_QA` | api-server | `true` by default (Compose) |
| `AI_VISUAL_QA_MIN_SCORE` | api-server | Default `7` |
| `AI_VISUAL_QA_MAX_FIXES` | api-server | Default `1` |
| `INSTABOX_API_KEY`, `INSTABOX_TEMPLATE` | api-server | Sandbox verification; template default `agent-browser` |
| `CLUSTER_ARN`, `TASK_ARN` | api-server / build-server | ECS Fargate cluster/task for remote builds |

<details>
<summary><b>Compose-internal variables</b> (click to expand)</summary>

Set automatically in `docker-compose.yml` — you normally don't need to change these: `DOCKER_NETWORK`, `INGRESS_NETWORK`, `INGRESS_DOMAIN`, and the Compose `REDIS_URL=redis://redis:6379` override.

</details>

---

## API reference

Base URL (Compose): `http://localhost:8001` — the API listens on `8800` inside its container.

| Method & path | Purpose |
| --- | --- |
| `POST /project` | Create a project (Git repo or AI source) |
| `GET /projects` | List projects |
| `GET /project/:id` | Project detail with deployments |
| `POST` `/project/:id/env` | Set a project environment variable (stored encrypted) |
| `POST /deploy` | Trigger a deployment build |
| `POST /webhook/github` | GitHub push webhook (signature-verified) |
| `POST /ai/generate` | Generate a site from a prompt — **auth required**, rate-limited |
| `POST /ai/fix` | Apply an AI fix/edit request to an existing project |
| `GET /ai/projects/:id/files` | Saved generated files for a project |
| `GET /logs/:projectId` | Build logs for a project |
| `GET /agent/:projectId/history` | Replayable agent-activity history |
| `GET /internal/projects/:id/files` | Internal: project files for build/ingress services |
| `GET /internal/projects/:id/secrets` | Internal: decrypted project secrets for builds |
| `PATCH /internal/deployments/:id/status` | Internal: build-server reports deployment status |

Real-time updates (build logs + agent activity) stream over Socket.IO; project-scoped rooms are joined by the client panels.

---

## Database

PostgreSQL via Prisma (`api-server/prisma/schema.prisma`):

| Model | Purpose |
| --- | --- |
| `User` | Accounts (email + scrypt `passwordHash`) |
| `Project` | A site: git URL **or** AI source (`SourceType.GIT/AI`), `subDomain`, optional `customDomain` |
| `Deployment` | One build attempt (`QUEUED → IN_PROGRESS → READY/FAIL`) |
| `EnvironmentVariable` | Per-project secrets, stored encrypted (`iv` + `authTag`) |
| `ProjectFile` | Generated source files (unique per project + path) |
| `Conversation` | AI chat state per project (prompt, status, JSON messages) |

---

## Tech stack

| Area | Choices |
| --- | --- |
| Runtime & Framework | Node.js (v18+), TypeScript, Express.js |
| Database & ORM | PostgreSQL, Prisma |
| Cloud & Storage | AWS S3, AWS ECS (Fargate) |
| Messaging & Realtime | Redis, Socket.IO |
| AI | Gemini, Nemotron, OpenRouter, OpenAI, Anthropic (fallback chain) |
| Validation & Containers | Zod, Docker, Docker Compose |
| Proxy | Python, FastAPI, uvicorn, httpx |

---

## Project structure

```text
vercelserver/
├── api-server/          # Express API, Prisma models, auth
│   ├── index.ts         # Routes, Socket.IO bridge, Redis Pub/Sub
│   ├── aiService.ts     # Provider chain, generation/fix loop, template + design tokens
│   ├── paletteLibrary.ts# 13 locked design palettes + adherence audit
│   ├── codeIntel.ts     # Repo map + read/find/related tool intelligence
│   ├── agentActivity.ts # Structured agent-activity events
│   ├── sandboxService.ts# InstaBox sandbox verification (graceful)
│   ├── screenshotService.ts # Temp build + headless-Chrome Visual QA screenshots
│   └── prisma/          # schema.prisma + migrations
├── build-server/        # Dockerized build environment (clone, build, S3 upload, log streaming)
│   ├── script.ts        # Build pipeline entrypoint
│   ├── main.sh          # Container entrypoint
│   └── Dockerfile
├── s3-reverse-proxy/    # Wildcard subdomain proxy (Python/FastAPI: main.py)
├── deploy-engine/       # Ingress service (ingress-api) for deployed containers
├── docker-compose.yml   # Local orchestration: api-server, redis, proxy, ingress
├── docker-compose.prod.yml
└── README.md
```

> The web frontend (Studio UI, dashboard, preview) lives in a separate client project and talks to this API — it is not part of this repository.

---

## Local development commands

| Service | Install | Dev | Build | Start |
| --- | --- | --- | --- | --- |
| `api-server` | `npm install` | `npm run dev` | `npm run build` (`tsc`) | `npm start` |
| `build-server` | `npm install` | `npm run dev` | `npm run build` (`tsc`) | `npm start` |
| `s3-reverse-proxy` | `pip install -r requirements.txt` | `uvicorn main:app --port 8000` | — (Docker image) | `uvicorn main:app --port 8000` |

Type-check the API before committing:

```bash
cd api-server && npx tsc --noEmit
```

---

## Troubleshooting

- **`gemini attempt … failed — retrying` / `503 UNAVAILABLE`** — the model is overloaded on the provider side (typical on free tiers). The server retries with backoff and then falls back to the next provider; no action needed unless every provider fails.
- **`Sandbox unavailable — continuing without verification`** — the InstaBox free-plan slot is occupied (`1 of 1`). Generation continues without sandbox verification by design.
- **Empty agent-activity history but live events work** — history replay needs Redis (`REDIS_URL`). If Redis is unreachable, live Socket.IO events still stream, but `GET /agent/:projectId/history` cannot replay past events.
- **Prisma errors on startup** — run `npx prisma generate` (and `npx prisma db push` for a fresh database) inside `api-server`, and confirm `DATABASE_URL` points at a reachable PostgreSQL.
- **Port already in use** — Compose publishes API `8001`, Redis `16379`, proxy `8000`, ingress `80/9080`. Stop the conflicting process or remap in `docker-compose.yml`.
- **`build-server` won't run on the host** — expected: it is built to run as a Docker/ECS one-shot task with AWS credentials and Redis access.

---

<div align="center">
<b>Vercel Clone backend</b> — control plane, build plane, and edge proxy for Git deployments and AI-generated sites.
</div>
