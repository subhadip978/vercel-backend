# Vercel Clone — Backend & AI Orchestration Engine

**Automated Git deployments, isolated Docker/ECS builds, wildcard S3 reverse proxying, and AI website generation in one unified backend.**

---

## Core Architecture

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
        Kafka[Kafka / Redis Logs]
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
    Builder -- "5. Stream Live Logs" --> Kafka
    Builder -- "6. Upload Static Output" --> S3
    User -- "7. Visit subDomain.localhost:8000" --> Proxy
    Proxy -- "8. Proxy to S3" --> S3
```

---

## Key Capabilities

| Capability | Description |
| :--- | :--- |
| **Containerized Git Builds** | Launches isolated Docker / AWS ECS Fargate tasks to build repositories on demand. |
| **Real-Time Log Streaming** | Streams live build and AI agent activity via Redis Pub/Sub, Kafka, and Socket.IO. |
| **Wildcard S3 Reverse Proxy** | Resolves `<subDomain>.localhost:8000` dynamically to S3 static assets. |
| **AI Website Builder** | Multi-provider LLM pipeline (`DeepSeek`, `Gemini`, `Nemotron`) with Zod validation and Design Intelligence retrieval. |
| **JWT Auth & Rate Limiting** | Scopes projects and deployments per user with `scrypt` password hashing and per-user rate limits. |

---

## Tech Stack

- **Runtime & Framework:** Node.js (v18+), TypeScript, Express.js
- **Database & ORM:** PostgreSQL, Prisma
- **Cloud & Storage:** AWS S3, AWS ECS (Fargate)
- **Messaging & Realtime:** Redis, Apache Kafka, Socket.IO
- **Validation & Containers:** Zod, Docker, Docker Compose

---

## Project Structure

```text
vercelserver/
├── api-server/         # Express API, Prisma models, AI generation, Auth, Design Intelligence
├── build-server/       # Dockerized build environment (clone, build, S3 upload, log streaming)
├── s3-reverse-proxy/   # Wildcard subdomain reverse proxy for S3 static assets
├── docker-compose.yml  # Local orchestration for api-server, redis, proxy, and ingress
└── main.sh             # Entrypoint script for the build container
```

---

## Quick Start

### 1. Install Dependencies
```bash
cd api-server && npm install
cd ../build-server && npm install
cd ../s3-reverse-proxy && npm install
```

### 2. Sync Database Schema
```bash
cd api-server
npx prisma generate
npx prisma db push
```

### 3. Run Locally
```bash
# Start all services with Docker Compose
docker compose up -d --build

# Or run api-server directly
cd api-server && npm run dev
```

*(Note: `build-server` is designed to run inside Docker / AWS ECS Fargate rather than directly on the host.)*
