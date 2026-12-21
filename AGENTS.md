# AGENTS.md — `superhypersource/devstack-box`

Modular Docker, DevContainer, Idea-to-Stack, Business Pack, Browser Studio, and MCP server node in the **superhypersource** Neural Mesh.

## Commands

### Verification (matches `.github/workflows/ci.yml`)

```bash
npm test
# Preview GitHub Actions annotations and step summary locally:
GITHUB_ACTIONS=true GITHUB_STEP_SUMMARY=/tmp/devstack-box-summary.md npm test
node ./bin/devstack.js --help
```

### Runtime

- Start MCP stdio server: `node ./bin/devstack.js --mcp`
- Start Browser Studio UI: `node ./bin/devstack.js --ui --port 4173`

## Guardrails

- Zero external runtime dependencies (pure Node.js built-ins only).
- Keep CLI flags and MCP tools (`src/mcp.js`) backed by the exact same pure generators (`src/generators.js`, `src/planner.js`, `src/scanner.js`, `src/packs.js`).
- Never commit `.env` files, secrets, or generated test directories.
