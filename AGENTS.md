# AGENTS.md — `superhypersource/devstack-box`

Modular Docker, DevContainer, Idea-to-Stack, Business Pack, Browser Studio, and MCP server node in the **superhypersource** Neural Mesh.

## Commands

- Install Git hooks: `git config core.hooksPath .githooks` (or `npm run hooks:install`)
- Lint (Biome): `npm run lint`
- Format check (Biome): `npm run format:check`
- Format write (Biome): `npm run format`
- Secret scan: `npm run secret-check` (or `npm run secret-check:staged` for staged diffs)
- Run tests: `node --test`
- CLI help: `node ./bin/devstack.js --help`
- Start MCP stdio server: `node ./bin/devstack.js --mcp`
- Start Browser Studio UI: `node ./bin/devstack.js --ui --port 4173`

## Guardrails

- Zero external runtime dependencies (pure Node.js built-ins only).
- Keep CLI flags and MCP tools (`src/mcp.js`) backed by the exact same pure generators (`src/generators.js`, `src/planner.js`, `src/scanner.js`, `src/packs.js`).
- Never commit `.env` files, secrets, or generated test directories.
