import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { parseArgs } from "../src/cli.js";
import { planStackFromIdea } from "../src/planner.js";
import { CLI_PATH } from "./helpers/subprocess.js";

const execFileAsync = promisify(execFile);

test("parseArgs handles flags and rejects unknown positional arguments", () => {
  const parsed = parseArgs(["--preset", "web-starter", "--name", "shop", "--force"]);
  assert.equal(parsed.preset, "web-starter");
  assert.equal(parsed.name, "shop");
  assert.equal(parsed.force, true);

  assert.throws(() => parseArgs(["--preset"]), /Missing value/);
  assert.throws(() => parseArgs(["stray"]), /Unexpected argument/);
});

test("CLI --list and --preset generate runnable project on disk", async () => {
  const listRes = await execFileAsync(process.execPath, [CLI_PATH, "--list"]);
  assert.match(listRes.stdout, /Curated Presets/);
  assert.match(listRes.stdout, /ai-rag-studio/);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-test-"));
  try {
    const genRes = await execFileAsync(process.execPath, [
      CLI_PATH,
      "--preset",
      "fullstack-modern",
      "--name",
      "sample-project",
      "--out",
      tmpDir,
    ]);
    assert.match(genRes.stdout, /Created "sample-project"/);

    const projectDir = path.join(tmpDir, "sample-project");
    const composeContent = await fs.readFile(path.join(projectDir, "docker-compose.yml"), "utf8");
    const nextPage = await fs.readFile(path.join(projectDir, "frontend/app/page.js"), "utf8");
    const fastapiMain = await fs.readFile(path.join(projectDir, "backend/main.py"), "utf8");

    assert.match(composeContent, /frontend:/);
    assert.match(composeContent, /backend:/);
    assert.match(composeContent, /postgres:/);
    assert.match(nextPage, /sample-project/);
    assert.match(fastapiMain, /FastAPI/);

    // Verify overwrite protection unless --force is passed
    await assert.rejects(
      execFileAsync(process.execPath, [
        CLI_PATH,
        "--preset",
        "fullstack-modern",
        "--name",
        "sample-project",
        "--out",
        tmpDir,
      ])
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("planStackFromIdea selects appropriate stacks and works via CLI --idea", async () => {
  const ecom = planStackFromIdea("Mujhe ek e-commerce app chahiye jisme UPI payment ho");
  assert.equal(ecom.frontend, "nextjs");
  assert.equal(ecom.database, "postgres");

  const offlineAi = planStackFromIdea("Offline private Hindi doctor advisor AI");
  assert.equal(offlineAi.frontend, "tailwind");
  assert.equal(offlineAi.backend, "fastapi");
  assert.equal(offlineAi.ai, "ollama");

  const apiOnly = planStackFromIdea("High speed backend only microservice with redis cache");
  assert.equal(apiOnly.frontend, "none");
  assert.equal(apiOnly.backend, "gin");
  assert.equal(apiOnly.database, "redis");

  assert.throws(() => planStackFromIdea("   "), /non-empty project idea/);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-idea-"));
  try {
    const res = await execFileAsync(process.execPath, [
      CLI_PATH,
      "--idea",
      "Offline private Hindi farm advisor AI",
      "--name",
      "kisan-ai",
      "--out",
      tmpDir,
    ]);
    assert.match(res.stdout, /Planned Stack from Idea:/);
    assert.match(res.stdout, /Created "kisan-ai"/);
    const mainPy = await fs.readFile(path.join(tmpDir, "kisan-ai/backend/main.py"), "utf8");
    assert.match(mainPy, /\/api\/chat/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
