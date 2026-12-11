---
name: devstack-box
description: >-
  Generate modular Docker Compose and VS Code DevContainer environments, plan tech stacks
  from natural-language ideas, scan local folders or GitHub repos into containers, launch
  the DevStack Browser Studio UI, or create white-labeled Business-in-a-Box stacks
  (clinic-box, dukaan-box, coaching-box). Use whenever the user asks to containerize a repo,
  scaffold a full-stack/AI dev environment, or create a turnkey business stack.
---

# DevStack Box Workflow

Use `devstack` (or `node ./bin/devstack.js`) to scaffold modular Docker, DevContainer, and AI starter environments.

## Core Commands

- `devstack --list` — show all presets, business packs, and modules
- `devstack --idea "<description>" --name <app>` — auto-plan stack from idea
- `devstack --preset <name> --name <app>` — generate preset (`universal-ai`, `fullstack-modern`, `web-starter`, `ai-rag-studio`, `api-microservice`)
- `devstack --pack <clinic-box|dukaan-box|coaching-box> --brand "<Name>" --phone "<Phone>"` — white-label business pack
- `devstack --scan <path|owner/repo|github-url> --write` — detect stack and write Docker/DevContainer files
- `devstack --ui --port 4173` — open Browser Studio split-screen UI

## Verification

```powershell
node --test
```
