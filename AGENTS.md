# AGENTS.md — `superhypersource/devstack-box`

Modular Docker, DevContainer, Idea-to-Stack, Business Pack, Browser Studio, and MCP server node in the **superhypersource** Neural Mesh.

## Commands

- Install dependencies: `npm ci`
- Run tests (after `npm ci`): `npm test` (runs `node --test`)
- CLI help: `node ./bin/devstack.js --help`
- Start MCP stdio server: `node ./bin/devstack.js --mcp`
- Start Browser Studio UI: `node ./bin/devstack.js --ui --port 4173`

## Guardrails

- Keep runtime dependencies minimal (`@modelcontextprotocol/sdk` for the MCP server) and keep core generators (`src/generators.js`, `src/planner.js`, `src/scanner.js`, `src/packs.js`) pure Node.js built-ins.
- Keep CLI flags and MCP tools (`src/mcp.js`) backed by the exact same pure generators (`src/generators.js`, `src/planner.js`, `src/scanner.js`, `src/packs.js`).
- Never commit `.env` files, secrets, or generated test directories.
