# AGENTS.md — `superhypersource/devstack-box`

Modular Docker, DevContainer, Idea-to-Stack, Business Pack, Browser Studio, and MCP server node in the **superhypersource** Neural Mesh.

## Commands

- Install dependencies & run tests: `npm ci && npm test` (`node --test`)
- CLI help: `node ./bin/devstack.js --help`
- Start MCP stdio server: `node ./bin/devstack.js --mcp`
- Start Browser Studio UI: `node ./bin/devstack.js --ui --port 4173`
- Manifesto & secret gates (run in CI): `node ../super-cli/src/cli.ts doctor --path .`, `node ../super-cli/src/cli.ts scan --path .`, `node ../hypergit/dist-cli/cli/hypergit.js secret-check --repo .`

## Guardrails

- Zero external runtime dependencies (pure Node.js built-ins only).
- Keep CLI flags and MCP tools (`src/mcp.js`) backed by the exact same pure generators (`src/generators.js`, `src/planner.js`, `src/scanner.js`, `src/packs.js`).
- Never commit `.env` files, secrets, or generated test directories.
