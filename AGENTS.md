# AGENTS.md — `superhypersource/devstack-box`

Modular Docker, DevContainer, Idea-to-Stack, Business Pack, Browser Studio, and MCP server node in the **superhypersource** Neural Mesh.

## Commands

- Run tests: `node --test`
- CLI help: `node ./bin/devstack.js --help`
- Run preflight checks: `node ./bin/devstack.js --doctor [--json]`
- List catalog as JSON: `node ./bin/devstack.js --list --json`
- Start MCP stdio server: `node ./bin/devstack.js --mcp`
- Start Browser Studio UI: `node ./bin/devstack.js --ui --port 4173`

## Guardrails

- `@modelcontextprotocol/sdk` is the sole external runtime dependency (do not add new external npm runtime dependencies; all other modules use Node.js built-ins only).
- Keep CLI flags (including `--doctor` and `--json`) and MCP tools (`src/mcp.js`) backed by the exact same shared modules (`src/generators.js`, `src/planner.js`, `src/scanner.js`, `src/packs.js`, `src/preflight.js`, `src/catalog.js`).
- Never commit `.env` files, secrets, or generated test directories.
