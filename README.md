# devstack-box

A modular CLI & boilerplate generator that turns Frontend, Backend, Database, and AI frameworks into ready-to-run **Docker Compose** and **VS Code DevContainer** environments.

## Available Stack Modules

- **Frontend:** `bootstrap`, `tailwind`, `nextjs`
- **Backend:** `express`, `fastapi`, `gin`
- **Database / Cache:** `postgres`, `mongodb`, `redis`
- **AI Layer:** `ollama`, `chromadb`, `langchain-api`

## Curated Presets

- `web-starter` — Bootstrap 5 + Express + PostgreSQL
- `fullstack-modern` — Next.js + FastAPI + PostgreSQL
- `ai-rag-studio` — Tailwind + FastAPI + ChromaDB
- `universal-ai` — Wired Tailwind Chat UI + FastAPI `/api/chat` + Ollama Local LLM
- `api-microservice` — Go Gin + Redis

## Usage

Launch the Browser Studio UI:

```bash
node ./bin/devstack.js --ui
```

Scan an existing repository and generate container files:

```bash
node ./bin/devstack.js --scan ./path/to/repo --write
```

Run interactive wizard:

```bash
node ./bin/devstack.js
```

Generate a stack automatically from your idea:

```bash
node ./bin/devstack.js --idea "Offline Hindi farm advisor AI chatbot"
```

List all modules and presets:

```bash
node ./bin/devstack.js --list
```

Generate a preset directly:

```bash
node ./bin/devstack.js --preset fullstack-modern --name my-app
```

Generate a custom combination:

```bash
node ./bin/devstack.js --name ai-app --frontend bootstrap --backend fastapi --db postgres --ai ollama
```

Run tests:

```bash
npm test
```
