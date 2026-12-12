import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

import { PRESETS, STACK_OPTIONS, findOption } from "../src/catalog.js";
import { generateStackFiles } from "../src/generators.js";
import { OLLAMA_HTTP_TIMEOUT_SECONDS } from "../src/templates.js";
import { parseArgs, runCli } from "../src/cli.js";
import { planStackFromIdea } from "../src/planner.js";
import {
  checkComposeConfig,
  checkPortAvailability,
  extractComposePorts,
  formatPreflightReport,
  runPreflightChecks,
} from "../src/preflight.js";
import { MAX_REFINEMENT_PASSES, refineStackWithPreflight } from "../src/refiner.js";
import { parseGitHubRepo, resolveGitHubCloneUrl, scanRepository } from "../src/scanner.js";
import { createStudioServer } from "../src/studio.js";
import { generateBusinessPackFiles } from "../src/packs.js";
import { createMcpServer, handleMcpMessage } from "../src/mcp.js";
import { FileConflictError, planFileWrites, safeWriteFiles } from "../src/safe-writer.js";

const execFileAsync = promisify(execFile);
const CLI_PATH = path.resolve("bin/devstack.js");

test("generateStackFiles builds Bootstrap + Express + Postgres + Ollama stack", () => {
  const files = generateStackFiles({
    projectName: "demo-app",
    frontend: "bootstrap",
    backend: "express",
    database: "postgres",
    ai: "ollama",
  });

  assert.ok(files["docker-compose.yml"]);
  assert.ok(files["frontend/Dockerfile"]);
  assert.ok(files["frontend/.dockerignore"]);
  assert.ok(files["frontend/index.html"].includes("bootstrap@5.3.3"));
  assert.ok(files["backend/Dockerfile"]);
  assert.ok(files["backend/.dockerignore"]);
  assert.ok(files["backend/server.js"].includes("/health"));
  assert.ok(files[".env.example"].includes("DATABASE_URL="));
  assert.ok(files[".env.example"].includes("OLLAMA_BASE_URL="));

  const devcontainer = JSON.parse(files[".devcontainer/devcontainer.json"]);
  assert.equal(devcontainer.service, "backend");
  assert.deepEqual(devcontainer.forwardPorts, [3000, 5000, 5432, 11434]);
  assert.ok(devcontainer.customizations.vscode.extensions.includes("ms-azuretools.vscode-docker"));

  const compose = files["docker-compose.yml"];
  assert.match(compose, /postgres_data:/);
  assert.match(compose, /ollama_data:/);
  assert.match(
    compose,
    /depends_on:\s*\n\s+postgres:\s*\n\s+condition: service_healthy\s*\n\s+ollama:\s*\n\s+condition: service_healthy/
  );
  assert.match(
    compose,
    /depends_on:\s*\n\s+backend:\s*\n\s+condition: service_started/
  );
  assert.ok(
    compose.includes(
      'test: ["CMD-SHELL", "pg_isready -U ${POSTGRES_USER:-appuser} -d ${POSTGRES_DB:-appdb}"]'
    )
  );
});

test("generateStackFiles emits database healthchecks, Redis AOF persistence, and gated startup", () => {
  const pgStack = generateStackFiles({
    projectName: "pg-app",
    frontend: "none",
    backend: "express",
    database: "postgres",
    ai: "chromadb",
  });
  const pgCompose = pgStack["docker-compose.yml"];
  assert.ok(
    pgCompose.includes(
      'test: ["CMD-SHELL", "pg_isready -U ${POSTGRES_USER:-appuser} -d ${POSTGRES_DB:-appdb}"]'
    )
  );
  assert.match(
    pgCompose,
    /depends_on:\s*\n\s+postgres:\s*\n\s+condition: service_healthy\s*\n\s+chromadb:\s*\n\s+condition: service_healthy/
  );

  const mongoStack = generateStackFiles({
    projectName: "mongo-app",
    frontend: "bootstrap",
    backend: "fastapi",
    database: "mongodb",
    ai: "langchain-api",
  });
  const mongoCompose = mongoStack["docker-compose.yml"];
  assert.match(mongoCompose, /mongodb:[\s\S]*?healthcheck:\s*\n\s+test: \["CMD", "mongosh", "--quiet", "--eval", "db\.adminCommand\('ping'\)\.ok"\]/);
  assert.match(
    mongoCompose,
    /depends_on:\s*\n\s+mongodb:\s*\n\s+condition: service_healthy\s*\n\s+ai-service:\s*\n\s+condition: service_started/
  );
  assert.match(
    mongoCompose,
    /depends_on:\s*\n\s+backend:\s*\n\s+condition: service_started/
  );

  const redisStack = generateStackFiles({
    projectName: "redis-app",
    frontend: "none",
    backend: "gin",
    database: "redis",
    ai: "none",
  });
  const redisCompose = redisStack["docker-compose.yml"];
  assert.ok(
    redisCompose.includes(
      'command: ["redis-server", "--appendonly", "yes", "--requirepass", "${REDIS_PASSWORD:?Set REDIS_PASSWORD in .env}"]'
    )
  );
  assert.match(redisCompose, /redis:[\s\S]*?healthcheck:\s*\n\s+test: \["CMD-SHELL", 'REDISCLI_AUTH="\$\$REDIS_PASSWORD" redis-cli ping \| grep PONG'\]/);
  assert.match(
    redisCompose,
    /depends_on:\s*\n\s+redis:\s*\n\s+condition: service_healthy/
  );
});

test("generateStackFiles builds AI LangChain microservice when selected", () => {
  const files = generateStackFiles({
    projectName: "agent-box",
    frontend: "tailwind",
    backend: "none",
    database: "redis",
    ai: "langchain-api",
  });

  assert.ok(files["ai-service/Dockerfile"]);
  assert.ok(files["ai-service/app.py"].includes("/chat"));
  assert.ok(files["docker-compose.yml"].includes("ai-service:"));
  assert.ok(files[".env.example"].includes("GEMINI_API_KEY="));
});

test("generateStackFiles rejects empty selection and invalid project names", () => {
  assert.throws(
    () =>
      generateStackFiles({
        projectName: "empty-stack",
        frontend: "none",
        backend: "none",
        database: "none",
        ai: "none",
      }),
    /Select at least one component/
  );

  assert.throws(
    () =>
      generateStackFiles({
        projectName: "bad name!",
        frontend: "bootstrap",
      }),
    /Invalid project name/
  );
});

test("all presets generate valid DevContainer JSON and docker-compose.yml", () => {
  for (const [presetName, preset] of Object.entries(PRESETS)) {
    const files = generateStackFiles({ projectName: presetName, ...preset });
    assert.ok(files["docker-compose.yml"].includes("devstack-net"), presetName);
    const devcontainer = JSON.parse(files[".devcontainer/devcontainer.json"]);
    assert.ok(devcontainer.name.includes(presetName));
  }
});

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

test("universal-ai preset wires Tailwind chat UI, FastAPI /api/chat, and Ollama", () => {
  const files = generateStackFiles({
    projectName: "local-ai-box",
    ...PRESETS["universal-ai"],
  });

  assert.match(files["frontend/index.html"], /\/api\/chat/);
  assert.match(files["backend/main.py"], /OLLAMA_BASE_URL/);
  assert.match(files["backend/requirements.txt"], /httpx/);
  assert.match(files["docker-compose.yml"], /OLLAMA_BASE_URL:/);
  assert.match(files[".env.example"], /OLLAMA_MODEL=/);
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

test("scanRepository detects project stack, suggests possibilities, and works via CLI --scan", async () => {
  const tmpRepo = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-scan-"));
  try {
    await fs.writeFile(
      path.join(tmpRepo, "package.json"),
      JSON.stringify({
        name: "store-api",
        dependencies: { express: "^4.21.0", pg: "^8.12.0" },
      }),
      "utf8"
    );

    const scan = await scanRepository(tmpRepo);
    assert.equal(scan.detected.backend, "express");
    assert.equal(scan.detected.database, "postgres");
    assert.ok(scan.possibilities.some((p) => p.includes("Admin Dashboard")));
    assert.ok(scan.generatedFiles["docker-compose.yml"].includes("postgres:"));

    const cliRes = await execFileAsync(process.execPath, [
      CLI_PATH,
      "--scan",
      tmpRepo,
      "--write",
    ]);
    assert.match(cliRes.stdout, /Possibility Engine Suggestions:/);
    assert.match(cliRes.stdout, /Wrote: docker-compose\.yml/);

    const writtenCompose = await fs.readFile(path.join(tmpRepo, "docker-compose.yml"), "utf8");
    assert.match(writtenCompose, /backend:/);
  } finally {
    await fs.rm(tmpRepo, { recursive: true, force: true });
  }
});

test("Browser Studio HTTP server serves UI and JSON APIs", async () => {
  const tmpOut = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-studio-"));
  const server = createStudioServer(tmpOut);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers.get("access-control-allow-origin"), null);
    assert.equal(htmlRes.headers.get("cache-control"), "no-store");
    const html = await htmlRes.text();
    assert.match(html, /DevStack Studio/);
    const tokenMatch = html.match(/<meta name="csrf-token" content="([0-9a-f]{64})"/);
    assert.ok(tokenMatch, "Expected 64-char hex CSRF token in served HTML");
    const csrfToken = tokenMatch[1];

    const catalogRes = await fetch(`${baseUrl}/api/catalog`);
    assert.equal(catalogRes.status, 200);
    assert.equal(catalogRes.headers.get("access-control-allow-origin"), null);
    const catalog = await catalogRes.json();
    assert.ok(catalog.presets["universal-ai"]);

    const authHeaders = {
      "Content-Type": "application/json",
      Origin: baseUrl,
      "X-DevStack-CSRF": csrfToken,
    };

    const planRes = await fetch(`${baseUrl}/api/plan`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ idea: "Offline Hindi doctor advisor AI" }),
    });
    assert.equal(planRes.status, 200);
    const plan = await planRes.json();
    assert.equal(plan.ai, "ollama");

    const genRes = await fetch(`${baseUrl}/api/generate`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        projectName: "studio-app",
        frontend: "bootstrap",
        backend: "express",
        database: "postgres",
        ai: "none",
        writeToDisk: true,
      }),
    });
    assert.equal(genRes.status, 200);
    const generated = await genRes.json();
    assert.ok(generated.writtenTo.endsWith("studio-app"));
    const composeOnDisk = await fs.readFile(
      path.join(tmpOut, "studio-app", "docker-compose.yml"),
      "utf8"
    );
    assert.match(composeOnDisk, /postgres:/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpOut, { recursive: true, force: true });
  }
});

test("Browser Studio enforces Host, Origin, Content-Type, CSRF token, and body size limits", async () => {
  const tmpOut = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-studio-sec-"));
  const server = createStudioServer(tmpOut, { maxBodyBytes: 1024 });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const htmlRes = await fetch(`${baseUrl}/`);
    const html = await htmlRes.text();
    const csrfToken = html.match(/<meta name="csrf-token" content="([0-9a-f]{64})"/)[1];

    // 1. Cross-origin text/plain POST to /api/generate (preflight-free browser attack)
    const crossTextGen = await fetch(`${baseUrl}/api/generate`, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain",
        Origin: "https://evil.example",
      },
      body: JSON.stringify({
        projectName: "pwned",
        frontend: "bootstrap",
        writeToDisk: true,
      }),
    });
    assert.ok([403, 415].includes(crossTextGen.status));
    await assert.rejects(fs.access(path.join(tmpOut, "pwned")));

    // 2. Cross-origin text/plain POST to /api/scan
    const crossTextScan = await fetch(`${baseUrl}/api/scan`, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain",
        Origin: "https://evil.example",
      },
      body: JSON.stringify({ path: tmpOut }),
    });
    assert.ok([403, 415].includes(crossTextScan.status));

    // 3. Cross-origin application/json POST with foreign Origin
    const crossJsonGen = await fetch(`${baseUrl}/api/generate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example",
        "X-DevStack-CSRF": csrfToken,
      },
      body: JSON.stringify({
        projectName: "pwned-json",
        frontend: "bootstrap",
        writeToDisk: true,
      }),
    });
    assert.equal(crossJsonGen.status, 403);
    await assert.rejects(fs.access(path.join(tmpOut, "pwned-json")));

    // 4. Same-origin POST with text/plain Content-Type returns 415
    const wrongContentType = await fetch(`${baseUrl}/api/plan`, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain",
        Origin: baseUrl,
        "X-DevStack-CSRF": csrfToken,
      },
      body: JSON.stringify({ idea: "Offline AI" }),
    });
    assert.equal(wrongContentType.status, 415);

    // 5. Missing or invalid CSRF token returns 403
    const badCsrf = await fetch(`${baseUrl}/api/generate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: baseUrl,
        "X-DevStack-CSRF": "0".repeat(64),
      },
      body: JSON.stringify({
        projectName: "bad-csrf",
        frontend: "bootstrap",
        writeToDisk: true,
      }),
    });
    assert.equal(badCsrf.status, 403);
    await assert.rejects(fs.access(path.join(tmpOut, "bad-csrf")));

    // 6. DNS rebinding / invalid Host header returns 403
    const badHostStatus = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port,
          path: "/",
          method: "GET",
          headers: { Host: `evil.example:${port}` },
        },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode));
        }
      );
      req.on("error", reject);
      req.end();
    });
    assert.equal(badHostStatus, 403);

    // 7. Oversized POST body returns 413
    const oversized = await fetch(`${baseUrl}/api/plan`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: baseUrl,
        "X-DevStack-CSRF": csrfToken,
      },
      body: JSON.stringify({ idea: "a".repeat(2048) }),
    });
    assert.equal(oversized.status, 413);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpOut, { recursive: true, force: true });
  }
});

test("Browser Studio sandboxes disk writes under defaultOutDir and protects non-empty folders", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-studio-sandbox-"));
  const defaultOutDir = path.join(tmpRoot, "studio-out");
  const outsideDir = path.join(tmpRoot, "outside");
  await fs.mkdir(defaultOutDir, { recursive: true });
  await fs.mkdir(outsideDir, { recursive: true });
  await fs.symlink(outsideDir, path.join(defaultOutDir, "escape-link"));

  const server = createStudioServer(defaultOutDir);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const html = await (await fetch(`${baseUrl}/`)).text();
    const csrfToken = html.match(/<meta name="csrf-token" content="([0-9a-f]{64})"/)[1];
    const authHeaders = {
      "Content-Type": "application/json",
      Origin: baseUrl,
      "X-DevStack-CSRF": csrfToken,
    };

    // 1. projectName containing .. returns 400 and does not write
    const traversalName = await fetch(`${baseUrl}/api/generate`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        projectName: "../escaped",
        frontend: "bootstrap",
        writeToDisk: true,
      }),
    });
    assert.equal(traversalName.status, 400);
    await assert.rejects(fs.access(path.join(tmpRoot, "escaped")));

    // 2. Absolute external outDir returns 400 and does not write
    const externalOutDir = await fetch(`${baseUrl}/api/generate`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        projectName: "escape-abs",
        outDir: outsideDir,
        frontend: "bootstrap",
        writeToDisk: true,
      }),
    });
    assert.equal(externalOutDir.status, 400);
    await assert.rejects(fs.access(path.join(outsideDir, "escape-abs")));

    // 3. Relative traversal outDir returns 400
    const relativeOutDir = await fetch(`${baseUrl}/api/generate`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        projectName: "escape-rel",
        outDir: "../outside",
        frontend: "bootstrap",
        writeToDisk: true,
      }),
    });
    assert.equal(relativeOutDir.status, 400);
    await assert.rejects(fs.access(path.join(outsideDir, "escape-rel")));

    // 4. Symlink outDir pointing outside defaultOutDir returns 400
    const symlinkOutDir = await fetch(`${baseUrl}/api/generate`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        projectName: "escape-sym",
        outDir: "escape-link",
        frontend: "bootstrap",
        writeToDisk: true,
      }),
    });
    assert.equal(symlinkOutDir.status, 400);
    await assert.rejects(fs.access(path.join(outsideDir, "escape-sym")));

    // 5. Existing non-empty directory fails safely (409) without overwriting until confirmed
    const existingDir = path.join(defaultOutDir, "existing-app");
    await fs.mkdir(existingDir, { recursive: true });
    const sentinelFile = path.join(existingDir, "docker-compose.yml");
    await fs.writeFile(sentinelFile, "# DO NOT OVERWRITE\n", "utf8");

    const blockedOverwrite = await fetch(`${baseUrl}/api/generate`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        projectName: "existing-app",
        frontend: "bootstrap",
        backend: "express",
        writeToDisk: true,
      }),
    });
    assert.equal(blockedOverwrite.status, 409);
    const blockedBody = await blockedOverwrite.json();
    assert.equal(blockedBody.code, "DIR_NOT_EMPTY");
    assert.equal(await fs.readFile(sentinelFile, "utf8"), "# DO NOT OVERWRITE\n");

    // 6. Explicit overwrite: true succeeds
    const confirmedOverwrite = await fetch(`${baseUrl}/api/generate`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        projectName: "existing-app",
        frontend: "bootstrap",
        backend: "express",
        writeToDisk: true,
        overwrite: true,
      }),
    });
    assert.equal(confirmedOverwrite.status, 200);
    const overwrittenCompose = await fs.readFile(sentinelFile, "utf8");
    assert.match(overwrittenCompose, /devstack-net/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("Business-in-a-Box packs support white-label branding and CLI --pack", async () => {
  const clinic = generateBusinessPackFiles({
    packId: "clinic-box",
    projectName: "sharma-clinic",
    brandName: "Sharma Health Clinic",
    contact: "+91-99999-11111",
  });
  assert.match(clinic["frontend/index.html"], /Sharma Health Clinic/);
  assert.match(clinic["frontend/index.html"], /\+91-99999-11111/);
  assert.match(clinic["backend/main.py"], /\/api\/receptionist/);
  assert.equal(clinic["db/init.sql"], undefined);
  assert.match(clinic["db/migrations/001_initial.sql"], /CREATE TABLE IF NOT EXISTS appointments/);
  assert.ok(clinic["db/migrate.sh"]);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-pack-"));
  try {
    const res = await execFileAsync(process.execPath, [
      CLI_PATH,
      "--pack",
      "dukaan-box",
      "--brand",
      "Gupta Kirana",
      "--name",
      "gupta-store",
      "--out",
      tmpDir,
    ]);
    assert.match(res.stdout, /Created Business Pack "dukaan-box"/);
    const html = await fs.readFile(path.join(tmpDir, "gupta-store/frontend/index.html"), "utf8");
    assert.match(html, /Gupta Kirana/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("resolveGitHubCloneUrl and scanRepository support GitHub repos", async () => {
  assert.equal(
    resolveGitHubCloneUrl("superhypersource/repostitch"),
    "https://github.com/superhypersource/repostitch.git"
  );
  assert.equal(
    resolveGitHubCloneUrl("https://github.com/superhypersource/devstack-box"),
    "https://github.com/superhypersource/devstack-box"
  );
  assert.equal(resolveGitHubCloneUrl("./local-folder"), null);

  const scanned = await scanRepository("superhypersource/demo-fastapi", {
    cloneFn: async (_url, destDir) => {
      await fs.writeFile(
        path.join(destDir, "requirements.txt"),
        "fastapi\nuvicorn\nchromadb\n",
        "utf8"
      );
    },
  });
  assert.equal(scanned.sourceType, "github");
  assert.equal(scanned.detected.projectName, "demo-fastapi");
  assert.equal(scanned.detected.backend, "fastapi");
  assert.equal(scanned.detected.ai, "chromadb");
});

test("devstack-box MCP server handles initialize, ping, notifications, errors, tools/list, and tools/call", async () => {
  const initRes = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize" });
  assert.equal(initRes.result.protocolVersion, "2025-03-26");
  assert.equal(initRes.result.serverInfo.name, "devstack-box");

  const pingRes = await handleMcpMessage({ jsonrpc: "2.0", id: "ping-1", method: "ping" });
  assert.deepEqual(pingRes, { jsonrpc: "2.0", id: "ping-1", result: {} });

  assert.equal(
    await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/initialized" }),
    null
  );
  assert.equal(
    await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/custom" }),
    null
  );

  const nonObjectRes = await handleMcpMessage(null);
  assert.equal(nonObjectRes.error.code, -32600);
  const arrayRes = await handleMcpMessage([]);
  assert.equal(arrayRes.error.code, -32600);
  const badVersionRes = await handleMcpMessage({ jsonrpc: "1.0", id: 9, method: "ping" });
  assert.equal(badVersionRes.id, 9);
  assert.equal(badVersionRes.error.code, -32600);

  const unknownMethodRes = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 10,
    method: "unknown/method",
  });
  assert.equal(unknownMethodRes.id, 10);
  assert.equal(unknownMethodRes.error.code, -32601);

  const listRes = await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.ok(listRes.result.tools.some((t) => t.name === "devstack_plan_idea"));
  assert.ok(listRes.result.tools.some((t) => t.name === "devstack_generate_pack"));

  const callRes = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: {
      name: "devstack_plan_idea",
      arguments: { idea: "Offline Hindi clinic doctor AI", projectName: "clinic-ai" },
    },
  });
  assert.equal(callRes.result.isError, false);
  const parsed = JSON.parse(callRes.result.content[0].text);
  assert.equal(parsed.ai, "ollama");
});

test("parseGitHubRepo parses owner and repo from resolved GitHub clone URLs", () => {
  assert.deepEqual(
    parseGitHubRepo("https://github.com/superhypersource/devstack-box.git"),
    { owner: "superhypersource", repo: "devstack-box" }
  );
  assert.deepEqual(
    parseGitHubRepo("https://github.com/superhypersource/devstack-box"),
    { owner: "superhypersource", repo: "devstack-box" }
  );
  assert.equal(parseGitHubRepo("./local-folder"), null);
});

test("scanRepository fetches GitHub metadata and 12 manifests over HTTP without cloning or creating temp dirs", async () => {
  const requests = [];
  let cloneCalled = false;
  let mkdtempCalled = false;
  const origMkdtemp = fs.mkdtemp;
  fs.mkdtemp = async (...args) => {
    mkdtempCalled = true;
    return origMkdtemp(...args);
  };

  const mockFetch = async (url, init = {}) => {
    requests.push({ url, method: init.method || "GET", headers: init.headers || {}, signal: init.signal });

    if (url === "https://api.github.com/repos/acme/web-stack") {
      return {
        status: 200,
        ok: true,
        json: async () => ({ default_branch: "main" }),
      };
    }

    if (url === "https://raw.githubusercontent.com/acme/web-stack/main/package.json") {
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify({
            name: "web-stack",
            dependencies: { next: "^15.0.0", express: "^4.21.0", pg: "^8.12.0" },
          }),
      };
    }

    if (url === "https://raw.githubusercontent.com/acme/web-stack/main/docker-compose.yml") {
      return { status: 200, ok: true };
    }

    return { status: 404, ok: false, text: async () => "" };
  };

  try {
    const result = await scanRepository("acme/web-stack", {
      fetchFn: mockFetch,
      githubToken: "test-token-123",
      cloneFn: async () => {
        cloneCalled = true;
      },
    });

    assert.equal(cloneCalled, false, "cloneFn must not be called when HTTP fetch succeeds");
    assert.equal(mkdtempCalled, false, "no temp clone directory should be created on HTTP success");
    assert.equal(requests.length, 13, "expected 1 metadata request + 9 GET + 3 HEAD manifest requests");

    const metaReq = requests[0];
    assert.equal(metaReq.url, "https://api.github.com/repos/acme/web-stack");
    assert.equal(metaReq.method, "GET");
    assert.equal(metaReq.headers.Authorization, "Bearer test-token-123");
    assert.ok(metaReq.signal instanceof AbortSignal);

    const getReqs = requests.slice(1).filter((r) => r.method === "GET");
    const headReqs = requests.slice(1).filter((r) => r.method === "HEAD");
    assert.equal(getReqs.length, 9);
    assert.equal(headReqs.length, 3);
    assert.deepEqual(
      headReqs.map((r) => r.url).sort(),
      [
        "https://raw.githubusercontent.com/acme/web-stack/main/.devcontainer/devcontainer.json",
        "https://raw.githubusercontent.com/acme/web-stack/main/.env.example",
        "https://raw.githubusercontent.com/acme/web-stack/main/docker-compose.yml",
      ]
    );
    for (const req of requests) {
      assert.ok(req.signal instanceof AbortSignal);
    }

    assert.equal(result.sourceType, "github");
    assert.equal(result.repoUrl, "https://github.com/acme/web-stack.git");
    assert.equal(result.path, "https://github.com/acme/web-stack.git");
    assert.deepEqual(result.detected, {
      projectName: "web-stack",
      frontend: "nextjs",
      backend: "express",
      database: "postgres",
      ai: "none",
    });
    assert.deepEqual(result.existing, {
      hasDockerCompose: true,
      hasDevContainer: false,
      hasEnvExample: false,
    });
    assert.ok(result.signals.includes("package.json: next"));
    assert.ok(result.possibilities.some((p) => p.includes(".devcontainer/devcontainer.json")));
    assert.ok(result.generatedFiles["docker-compose.yml"].includes("postgres:"));
  } finally {
    fs.mkdtemp = origMkdtemp;
  }
});

test("scanRepository falls back to shallow clone on HTTP 401, 403, 429, 5xx, and network errors", async () => {
  const failureCases = [
    { name: "HTTP 401", fetchFn: async () => ({ status: 401, ok: false }) },
    { name: "HTTP 403", fetchFn: async () => ({ status: 403, ok: false }) },
    { name: "HTTP 429", fetchFn: async () => ({ status: 429, ok: false }) },
    { name: "HTTP 503", fetchFn: async () => ({ status: 503, ok: false }) },
    {
      name: "network error",
      fetchFn: async () => {
        throw new TypeError("fetch failed");
      },
    },
  ];

  for (const tc of failureCases) {
    let cloneCalls = 0;
    const result = await scanRepository("https://github.com/acme/private-api", {
      fetchFn: tc.fetchFn,
      cloneFn: async (_url, destDir) => {
        cloneCalls += 1;
        await fs.writeFile(path.join(destDir, "requirements.txt"), "fastapi\nredis\n", "utf8");
      },
    });

    assert.equal(cloneCalls, 1, `expected fallback clone for ${tc.name}`);
    assert.equal(result.sourceType, "github", tc.name);
    assert.equal(result.repoUrl, "https://github.com/acme/private-api", tc.name);
    assert.equal(result.detected.projectName, "private-api", tc.name);
    assert.equal(result.detected.backend, "fastapi", tc.name);
    assert.equal(result.detected.database, "redis", tc.name);
    assert.ok(result.generatedFiles["docker-compose.yml"], tc.name);
  }
});

test("regression: generateStackFiles runs only once per GitHub scan on HTTP and fallback paths", async () => {
  let httpGenCalls = 0;
  let httpCloneCalls = 0;

  const httpScan = await scanRepository("acme/single-gen", {
    fetchFn: async (url) => {
      if (url === "https://api.github.com/repos/acme/single-gen") {
        return { status: 200, ok: true, json: async () => ({ default_branch: "main" }) };
      }
      if (url === "https://raw.githubusercontent.com/acme/single-gen/main/go.mod") {
        return { status: 200, ok: true, text: async () => "module example.com/single-gen\n" };
      }
      return { status: 404, ok: false, text: async () => "" };
    },
    cloneFn: async () => {
      httpCloneCalls += 1;
    },
    generateStackFilesFn: (stack) => {
      httpGenCalls += 1;
      return generateStackFiles(stack);
    },
  });

  assert.equal(httpCloneCalls, 0, "HTTP scan must not fall back to cloning");
  assert.equal(httpGenCalls, 1, "generateStackFiles must execute exactly once on HTTP GitHub scan");
  assert.equal(httpScan.detected.projectName, "single-gen");
  assert.equal(httpScan.detected.backend, "gin");

  let fallbackGenCalls = 0;
  let fallbackCloneCalls = 0;

  const fallbackScan = await scanRepository("acme/fallback-gen", {
    fetchFn: async () => ({ status: 429, ok: false }),
    cloneFn: async (_url, destDir) => {
      fallbackCloneCalls += 1;
      await fs.writeFile(path.join(destDir, "go.mod"), "module example.com/fallback-gen\n", "utf8");
    },
    generateStackFilesFn: (stack) => {
      fallbackGenCalls += 1;
      return generateStackFiles(stack);
    },
  });

  assert.equal(fallbackCloneCalls, 1);
  assert.equal(fallbackGenCalls, 1, "generateStackFiles must execute exactly once on clone fallback scan");
  assert.equal(fallbackScan.detected.projectName, "fallback-gen");
  assert.equal(fallbackScan.detected.backend, "gin");
});

test("business packs safely serialize adversarial brand and contact strings", async () => {
  const adversarialBrand = 'Acme "Care" \\\nimport subprocess; subprocess.run(["id"])\r\n';
  const adversarialContact = '+91-98000"\\\nraise RuntimeError("injected")';

  const clinic = generateBusinessPackFiles({
    packId: "clinic-box",
    projectName: "safe-clinic",
    brandName: adversarialBrand,
    contact: adversarialContact,
  });
  const coaching = generateBusinessPackFiles({
    packId: "coaching-box",
    projectName: "safe-coaching",
    brandName: adversarialBrand,
    contact: adversarialContact,
  });
  const dukaan = generateBusinessPackFiles({
    packId: "dukaan-box",
    projectName: "safe-dukaan",
    brandName: adversarialBrand,
    contact: adversarialContact,
  });

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-safe-ser-"));
  try {
    const clinicPy = path.join(tmpDir, "clinic_main.py");
    const coachingPy = path.join(tmpDir, "coaching_main.py");
    const dukaanJs = path.join(tmpDir, "dukaan_server.mjs");

    await fs.writeFile(clinicPy, clinic["backend/main.py"], "utf8");
    await fs.writeFile(coachingPy, coaching["backend/main.py"], "utf8");
    await fs.writeFile(dukaanJs, dukaan["backend/server.js"], "utf8");

    // Verify generated JavaScript parses cleanly with no syntax errors
    await execFileAsync(process.execPath, ["--check", dukaanJs]);

    // Verify generated Python files parse cleanly and contain no injected statements
    const pyCheck = `
import ast, sys
for path in sys.argv[1:]:
    with open(path, "r", encoding="utf-8") as f:
        tree = ast.parse(f.read(), filename=path)
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                assert alias.name != "subprocess", f"Injected import in {path}"
        if isinstance(node, ast.Raise) and isinstance(node.exc, ast.Call):
            if getattr(node.exc.func, "id", None) == "RuntimeError":
                raise AssertionError(f"Injected raise in {path}")
`;
    await execFileAsync("python3", ["-c", pyCheck, clinicPy, coachingPy]);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("business packs handle trailing backslashes, Unicode line separators, non-string inputs, and POST /api/generate markers", async () => {
  const edgeBrand = 'Clinic "One"\r\n\u2028Line2\u2029Line3\\';
  const edgeContact = "+1-555-0100\r\n\u2028# INJECTED_UNICODE_MARKER\\";

  const clinicEdge = generateBusinessPackFiles({
    packId: "clinic-box",
    projectName: "edge-clinic",
    brandName: edgeBrand,
    contact: edgeContact,
  });
  const coachingEdge = generateBusinessPackFiles({
    packId: "coaching-box",
    projectName: "edge-coaching",
    brandName: edgeBrand,
    contact: edgeContact,
  });
  const dukaanEdge = generateBusinessPackFiles({
    packId: "dukaan-box",
    projectName: "edge-dukaan",
    brandName: edgeBrand,
    contact: edgeContact,
  });

  for (const [label, src] of [
    ["clinic-box", clinicEdge["backend/main.py"]],
    ["coaching-box", coachingEdge["backend/main.py"]],
    ["dukaan-box", dukaanEdge["backend/server.js"]],
  ]) {
    assert.equal(src.includes("\u2028"), false, `${label} must escape U+2028`);
    assert.equal(src.includes("\u2029"), false, `${label} must escape U+2029`);
    assert.equal(/^# INJECTED_UNICODE_MARKER/m.test(src), false, `${label} must keep marker inside string`);
  }

  // Non-string inputs should be coerced safely via String(...)
  const numericPack = generateBusinessPackFiles({
    packId: "clinic-box",
    projectName: "numeric-clinic",
    brandName: 12345,
    contact: 5550100,
  });
  assert.match(numericPack["backend/main.py"], /"brand": "12345"/);
  assert.match(numericPack["backend/main.py"], /Contact: 5550100\./);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-pack-edge-"));
  const server = createStudioServer(tmpDir);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const html = await (await fetch(`${baseUrl}/`)).text();
    const csrfToken = html.match(/<meta name="csrf-token" content="([0-9a-f]{64})"/)[1];
    const postGenerate = async (body) => {
      const res = await fetch(`${baseUrl}/api/generate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: baseUrl,
          "X-DevStack-CSRF": csrfToken,
        },
        body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    };

    const clinicResp = await postGenerate({
      pack: "clinic-box",
      projectName: "test-clinic",
      brandName: "CarePlus\n# INJECTED_BRAND_MARKER",
      contact: "+1-555-0100\n# INJECTED_CONTACT_MARKER",
      writeToDisk: false,
    });
    assert.equal(clinicResp.status, 200);
    const pySrc = clinicResp.data.files["backend/main.py"];
    assert.equal(/^# INJECTED_BRAND_MARKER/m.test(pySrc), false);
    assert.equal(/^# INJECTED_CONTACT_MARKER/m.test(pySrc), false);

    const dukaanResp = await postGenerate({
      pack: "dukaan-box",
      projectName: "test-dukaan",
      brandName: "ApnaDukaan\n// INJECTED_JS_MARKER",
      contact: "+1-555-0100",
      writeToDisk: false,
    });
    assert.equal(dukaanResp.status, 200);
    const jsSrc = dukaanResp.data.files["backend/server.js"];
    assert.equal(/^\/\/ INJECTED_JS_MARKER/m.test(jsSrc), false);

    const nonStringResp = await postGenerate({
      pack: "coaching-box",
      projectName: "test-coaching",
      brandName: 9001,
      contact: 5550199,
      writeToDisk: false,
    });
    assert.equal(nonStringResp.status, 200);
    const coachingPySrc = nonStringResp.data.files["backend/main.py"];

    const filesToCheck = {
      clinicPy: path.join(tmpDir, "clinic_main.py"),
      clinicEdgePy: path.join(tmpDir, "clinic_edge_main.py"),
      coachingEdgePy: path.join(tmpDir, "coaching_edge_main.py"),
      coachingNumPy: path.join(tmpDir, "coaching_num_main.py"),
      dukaanJs: path.join(tmpDir, "dukaan_server.mjs"),
      dukaanEdgeJs: path.join(tmpDir, "dukaan_edge_server.mjs"),
    };
    await fs.writeFile(filesToCheck.clinicPy, pySrc, "utf8");
    await fs.writeFile(filesToCheck.clinicEdgePy, clinicEdge["backend/main.py"], "utf8");
    await fs.writeFile(filesToCheck.coachingEdgePy, coachingEdge["backend/main.py"], "utf8");
    await fs.writeFile(filesToCheck.coachingNumPy, coachingPySrc, "utf8");
    await fs.writeFile(filesToCheck.dukaanJs, jsSrc, "utf8");
    await fs.writeFile(filesToCheck.dukaanEdgeJs, dukaanEdge["backend/server.js"], "utf8");

    await execFileAsync(process.execPath, ["--check", filesToCheck.dukaanJs]);
    await execFileAsync(process.execPath, ["--check", filesToCheck.dukaanEdgeJs]);
    await execFileAsync("python3", [
      "-c",
      "import ast, sys\nfor p in sys.argv[1:]:\n    ast.parse(open(p, encoding='utf-8').read(), filename=p)\n",
      filesToCheck.clinicPy,
      filesToCheck.clinicEdgePy,
      filesToCheck.coachingEdgePy,
      filesToCheck.coachingNumPy,
    ]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("universal-ai and dukaan-box frontends use createElement and textContent without innerHTML", () => {
  const aiFiles = generateStackFiles({
    projectName: "safe-ai-chat",
    ...PRESETS["universal-ai"],
  });
  const dukaanFiles = generateBusinessPackFiles({
    packId: "dukaan-box",
    projectName: "safe-store",
  });

  for (const [label, html] of [
    ["universal-ai", aiFiles["frontend/index.html"]],
    ["dukaan-box", dukaanFiles["frontend/index.html"]],
  ]) {
    assert.equal(html.includes("innerHTML"), false, `${label} must not use innerHTML`);
    assert.ok(html.includes("document.createElement"), `${label} should use document.createElement`);
    assert.ok(html.includes("textContent"), `${label} should use textContent`);
  }
});

test("dukaan-box backend enforces explicit CORS allowlist and strict product validation", async () => {
  const dukaan = generateBusinessPackFiles({
    packId: "dukaan-box",
    projectName: "validated-store",
    brandName: "Safe Store",
  });
  const serverCode = dukaan["backend/server.js"];

  assert.equal(serverCode.includes("app.use(cors())"), false);
  assert.equal(serverCode.includes("...req.body"), false);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-dukaan-test-"));
  try {
    await fs.writeFile(
      path.join(tmpDir, "package.json"),
      JSON.stringify({ type: "module" }),
      "utf8"
    );
    await fs.mkdir(path.join(tmpDir, "node_modules/express"), { recursive: true });
    await fs.mkdir(path.join(tmpDir, "node_modules/cors"), { recursive: true });

    await fs.writeFile(
      path.join(tmpDir, "node_modules/express/package.json"),
      JSON.stringify({ name: "express", type: "module", main: "index.js" }),
      "utf8"
    );
    await fs.writeFile(
      path.join(tmpDir, "node_modules/express/index.js"),
      `export const state = { routes: {}, middlewares: [] };
export default function express() {
  return {
    use(mw) { state.middlewares.push(mw); },
    get(p, fn) { state.routes["GET " + p] = fn; },
    post(p, fn) { state.routes["POST " + p] = fn; },
    listen() {},
  };
}
express.json = () => "json-mw";
`,
      "utf8"
    );

    await fs.writeFile(
      path.join(tmpDir, "node_modules/cors/package.json"),
      JSON.stringify({ name: "cors", type: "module", main: "index.js" }),
      "utf8"
    );
    await fs.writeFile(
      path.join(tmpDir, "node_modules/cors/index.js"),
      `export let lastOptions = null;
export default function cors(opts) {
  lastOptions = opts;
  return { type: "cors", opts };
}
`,
      "utf8"
    );

    await fs.writeFile(path.join(tmpDir, "server.js"), serverCode, "utf8");

    const runner = `
import assert from "node:assert/strict";
import "./server.js";
import { state } from "express";
import { lastOptions } from "cors";

assert.ok(lastOptions && typeof lastOptions.origin === "function", "CORS must use an origin allowlist");

const checkOrigin = (origin) => new Promise((resolve, reject) => {
  lastOptions.origin(origin, (err, allowed) => (err ? reject(err) : resolve(allowed)));
});

assert.equal(await checkOrigin("http://localhost:3000"), true);
assert.equal(await checkOrigin("https://evil.example"), false);

function callPost(body) {
  let statusCode = 200;
  let payload = null;
  const res = {
    status(code) { statusCode = code; return this; },
    json(data) { payload = data; return this; },
  };
  state.routes["POST /api/products"]({ body }, res);
  return { statusCode, payload };
}

const unexpected = callPost({ name: "Tea", sku: "TEA-1", stock: 5, price: 99, role: "admin" });
assert.equal(unexpected.statusCode, 400);
assert.match(unexpected.payload.error, /Unexpected fields/);

const badTypes = callPost({ name: "", sku: "TEA-1", stock: -2, price: 99 });
assert.equal(badTypes.statusCode, 400);

const valid = callPost({ name: "Assam Tea", sku: "TEA-1", stock: 12, price: 240 });
assert.equal(valid.statusCode, 201);
assert.equal(valid.payload.name, "Assam Tea");
assert.equal(valid.payload.sku, "TEA-1");
assert.equal(valid.payload.stock, 12);
assert.equal(valid.payload.price, 240);
`;
    const runnerPath = path.join(tmpDir, "verify.mjs");
    await fs.writeFile(runnerPath, runner, "utf8");
    await execFileAsync(process.execPath, [runnerPath]);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("docker-compose.yml binds DB and AI ports to 127.0.0.1, requires credentials, and pins AI tags", () => {
  const pgOllama = generateStackFiles({
    projectName: "pg-ollama",
    frontend: "none",
    backend: "none",
    database: "postgres",
    ai: "ollama",
  });
  const pgOllamaSecond = generateStackFiles({
    projectName: "pg-ollama",
    frontend: "none",
    backend: "none",
    database: "postgres",
    ai: "ollama",
  });
  const mongoChroma = generateStackFiles({
    projectName: "mongo-chroma",
    frontend: "none",
    backend: "none",
    database: "mongodb",
    ai: "chromadb",
  });
  const redisLangchain = generateStackFiles({
    projectName: "redis-ai",
    frontend: "none",
    backend: "none",
    database: "redis",
    ai: "langchain-api",
  });

  // Loopback port bindings with ${VAR:-default} interpolation
  assert.ok(pgOllama["docker-compose.yml"].includes('"127.0.0.1:${POSTGRES_PORT:-5432}:5432"'));
  assert.ok(pgOllama["docker-compose.yml"].includes('"127.0.0.1:${OLLAMA_PORT:-11434}:11434"'));
  assert.ok(mongoChroma["docker-compose.yml"].includes('"127.0.0.1:${MONGODB_PORT:-27017}:27017"'));
  assert.ok(mongoChroma["docker-compose.yml"].includes('"127.0.0.1:${CHROMADB_PORT:-8001}:8000"'));
  assert.ok(redisLangchain["docker-compose.yml"].includes('"127.0.0.1:${REDIS_PORT:-6379}:6379"'));
  assert.ok(redisLangchain["docker-compose.yml"].includes('"127.0.0.1:${AI_SERVICE_PORT:-8100}:8100"'));

  // No hardcoded devpass defaults
  assert.equal(pgOllama["docker-compose.yml"].includes("devpass"), false);
  assert.equal(pgOllama[".env.example"].includes("devpass"), false);

  // Required environment credentials for Postgres, MongoDB, and Redis
  assert.match(pgOllama["docker-compose.yml"], /\$\{POSTGRES_PASSWORD:\?/);
  assert.match(mongoChroma["docker-compose.yml"], /MONGO_INITDB_ROOT_USERNAME:/);
  assert.match(mongoChroma["docker-compose.yml"], /\$\{MONGO_INITDB_ROOT_PASSWORD:\?/);
  assert.match(redisLangchain["docker-compose.yml"], /--requirepass/);
  assert.match(redisLangchain["docker-compose.yml"], /\$\{REDIS_PASSWORD:\?/);

  // Randomly generated distinct passwords in .env.example
  assert.notEqual(pgOllama[".env.example"], pgOllamaSecond[".env.example"]);
  assert.match(mongoChroma[".env.example"], /MONGO_INITDB_ROOT_PASSWORD=[a-f0-9]{32}/);
  assert.match(redisLangchain[".env.example"], /REDIS_PASSWORD=[a-f0-9]{32}/);

  // Pinned AI image versions (no :latest)
  assert.equal(pgOllama["docker-compose.yml"].includes(":latest"), false);
  assert.equal(mongoChroma["docker-compose.yml"].includes(":latest"), false);
  assert.match(pgOllama["docker-compose.yml"], /image: ollama\/ollama:\d+\.\d+\.\d+/);
  assert.match(mongoChroma["docker-compose.yml"], /image: chromadb\/chroma:\d+\.\d+\.\d+/);
});

test("devstack-box MCP stdio conformance: generatedFiles, strict enum schemas, -32602 unknown tool, malformed frames, and ordered execution", async () => {
  const scanDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-mcp-scan-"));
  try {
    await fs.writeFile(
      path.join(scanDir, "package.json"),
      JSON.stringify({ name: "sample-api", dependencies: { express: "^4.19.0", pg: "^8.11.0" } }),
      "utf8"
    );

    const child = spawn(process.execPath, [CLI_PATH, "--mcp"], {
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    const lines = [
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "conformance-client", version: "1.0.0" },
        },
      }),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
      JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
      "{broken-json",
      "null",
      JSON.stringify({
        jsonrpc: "2.0",
        id: "unknown-tool",
        method: "tools/call",
        params: { name: "devstack_does_not_exist", arguments: {} },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: "bad-enum-stack",
        method: "tools/call",
        params: {
          name: "devstack_generate_stack",
          arguments: { projectName: "demo", frontend: "invalid-framework" },
        },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: "bad-enum-pack",
        method: "tools/call",
        params: {
          name: "devstack_generate_pack",
          arguments: { packId: "unknown-pack" },
        },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: "extra-prop",
        method: "tools/call",
        params: {
          name: "devstack_plan_idea",
          arguments: { idea: "clinic app", unknownField: true },
        },
      }),
      // Two concurrent async/sync lines sent back-to-back must execute and reply in order
      JSON.stringify({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: "devstack_scan_repo", arguments: { target: scanDir } },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: { name: "devstack_plan_idea", arguments: { idea: "Simple blog" } },
      }),
    ];

    for (const line of lines) {
      child.stdin.write(`${line}\n`);
    }
    child.stdin.end();

    const exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject);
      child.once("close", (code) => resolveExit(code));
    });

    assert.equal(exitCode, 0, `stderr: ${stderr}`);
    const responses = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line));

    assert.equal(responses.length, 11);

    // 1. initialize
    assert.equal(responses[0].id, 1);
    assert.equal(responses[0].result.protocolVersion, "2025-03-26");
    assert.equal(responses[0].result.serverInfo.name, "devstack-box");

    // 2. ping
    assert.equal(responses[1].id, 2);
    assert.deepEqual(responses[1].result, {});

    // 3. tools/list strict schemas
    assert.equal(responses[2].id, 3);
    const tools = responses[2].result.tools;
    for (const tool of tools) {
      assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} must forbid additionalProperties`);
    }
    const genStackTool = tools.find((t) => t.name === "devstack_generate_stack");
    assert.ok(Array.isArray(genStackTool.inputSchema.properties.frontend.enum));
    assert.ok(Array.isArray(genStackTool.inputSchema.properties.backend.enum));
    assert.ok(Array.isArray(genStackTool.inputSchema.properties.database.enum));
    assert.ok(Array.isArray(genStackTool.inputSchema.properties.ai.enum));
    const genPackTool = tools.find((t) => t.name === "devstack_generate_pack");
    assert.deepEqual(genPackTool.inputSchema.properties.packId.enum, [
      "clinic-box",
      "dukaan-box",
      "coaching-box",
    ]);

    // 4. malformed JSON -> -32700
    assert.equal(responses[3].id, null);
    assert.equal(responses[3].error.code, -32700);

    // 5. null JSON -> -32600
    assert.equal(responses[4].id, null);
    assert.equal(responses[4].error.code, -32600);

    // 6. unknown tool -> -32602 with preserved id
    assert.equal(responses[5].id, "unknown-tool");
    assert.equal(responses[5].error.code, -32602);

    // 7. invalid enum in devstack_generate_stack -> -32602
    assert.equal(responses[6].id, "bad-enum-stack");
    assert.equal(responses[6].error.code, -32602);

    // 8. invalid enum in devstack_generate_pack -> -32602
    assert.equal(responses[7].id, "bad-enum-pack");
    assert.equal(responses[7].error.code, -32602);

    // 9. additionalProperties violation -> -32602
    assert.equal(responses[8].id, "extra-prop");
    assert.equal(responses[8].error.code, -32602);

    // 10. devstack_scan_repo returns generatedFiles and executes BEFORE request 11
    assert.equal(responses[9].id, 10);
    assert.equal(responses[9].result.isError, false);
    const scanPayload = JSON.parse(responses[9].result.content[0].text);
    assert.ok(scanPayload.generatedFiles && typeof scanPayload.generatedFiles === "object");
    assert.ok(scanPayload.generatedFiles["docker-compose.yml"]);
    assert.equal(scanPayload.fileCount, Object.keys(scanPayload.generatedFiles).length);

    // 11. second concurrent line replies strictly after request 10
    assert.equal(responses[10].id, 11);
    assert.equal(responses[10].result.isError, false);
  } finally {
    await fs.rm(scanDir, { recursive: true, force: true });
  }
});

test("Browser Studio UI includes active highlight, truncation, copy button, loading helper, and mobile layout polish", async () => {
  const html = await fs.readFile(path.resolve("src/studio-ui.html"), "utf8");

  // Header mobile wrapping and non-wrapping buttons
  assert.match(html, /<header[^>]*flex-wrap[^>]*gap-3/);
  assert.match(html, /id="download-btn"[^>]*whitespace-nowrap/);
  assert.match(html, /id="write-btn"[^>]*whitespace-nowrap/);

  // Neutral scan-path placeholder without personal or OS-specific paths
  assert.match(html, /id="scan-path"[^>]*placeholder="\.\/my-project or owner\/repo"/);
  assert.equal(/[A-Z]:\\/.test(html), false);

  // Preview pane: unwrapped horizontal-scrolling code + Copy button
  assert.match(html, /id="copy-btn"/);
  assert.match(html, /id="file-content"[^>]*overflow-x-auto[^>]*whitespace-pre(?!-wrap)/);
  assert.equal(html.includes("whitespace-pre-wrap"), false);

  // File list truncation, tooltips, and active highlight with aria-current
  assert.match(html, /truncate overflow-hidden/);
  assert.match(html, /btn\.title = name/);
  assert.match(html, /aria-current/);
  assert.match(html, /scrollIntoView/);

  // Shared async loading helper with active labels
  assert.match(html, /async function withLoading/);
  assert.match(html, /Planning\.\.\./);
  assert.match(html, /Generating\.\.\./);
  assert.match(html, /Scanning\.\.\./);
  assert.match(html, /Writing\.\.\./);
});

test("docker-compose.yml propagates image and port metadata from STACK_OPTIONS without hardcoded images", async () => {
  const generatorsSource = await fs.readFile(path.resolve("src/generators.js"), "utf8");
  for (const hardcodedImage of [
    "postgres:16-alpine",
    "mongo:7",
    "redis:7-alpine",
    "ollama/ollama:",
    "chromadb/chroma:",
  ]) {
    assert.equal(
      generatorsSource.includes(hardcodedImage),
      false,
      `src/generators.js must not hardcode ${hardcodedImage}`
    );
  }

  for (const db of STACK_OPTIONS.database.filter((opt) => opt.image)) {
    const files = generateStackFiles({
      projectName: `db-${db.id}`,
      frontend: "none",
      backend: "none",
      database: db.id,
      ai: "none",
    });
    const compose = files["docker-compose.yml"];
    const expectedPortMapping = db.portEnvVar
      ? `"127.0.0.1:\${${db.portEnvVar}:-${db.port}}:${db.containerPort}"`
      : `"127.0.0.1:${db.port}:${db.containerPort}"`;
    assert.ok(compose.includes(`image: ${db.image}`), `Expected image ${db.image} for ${db.id}`);
    assert.ok(
      compose.includes(expectedPortMapping),
      `Expected port mapping ${expectedPortMapping} for ${db.id}`
    );
  }

  for (const ai of STACK_OPTIONS.ai.filter((opt) => opt.image)) {
    const files = generateStackFiles({
      projectName: `ai-${ai.id}`,
      frontend: "none",
      backend: "none",
      database: "none",
      ai: ai.id,
    });
    const compose = files["docker-compose.yml"];
    const expectedPortMapping = ai.portEnvVar
      ? `"127.0.0.1:\${${ai.portEnvVar}:-${ai.port}}:${ai.containerPort}"`
      : `"127.0.0.1:${ai.port}:${ai.containerPort}"`;
    assert.ok(compose.includes(`image: ${ai.image}`), `Expected image ${ai.image} for ${ai.id}`);
    assert.ok(
      compose.includes(expectedPortMapping),
      `Expected port mapping ${expectedPortMapping} for ${ai.id}`
    );
  }

  // Verify live propagation when catalog image metadata changes
  const pgOption = findOption("database", "postgres");
  const ollamaOption = findOption("ai", "ollama");
  const originalPgImage = pgOption.image;
  const originalOllamaImage = ollamaOption.image;
  try {
    pgOption.image = "postgres:17-alpine";
    ollamaOption.image = "ollama/ollama:0.6.0";
    const files = generateStackFiles({
      projectName: "catalog-propagation",
      frontend: "none",
      backend: "none",
      database: "postgres",
      ai: "ollama",
    });
    assert.ok(files["docker-compose.yml"].includes("image: postgres:17-alpine"));
    assert.ok(files["docker-compose.yml"].includes("image: ollama/ollama:0.6.0"));
  } finally {
    pgOption.image = originalPgImage;
    ollamaOption.image = originalOllamaImage;
  }
});

test("universal-ai, clinic-box, and coaching-box share canonical FastAPI Ollama proxy settings and valid Python syntax", async () => {
  const universalAi = generateStackFiles({
    projectName: "local-ai-box",
    ...PRESETS["universal-ai"],
  });
  const clinicBox = generateBusinessPackFiles({
    packId: "clinic-box",
    projectName: "careplus-clinic",
  });
  const coachingBox = generateBusinessPackFiles({
    packId: "coaching-box",
    projectName: "apex-coaching",
  });

  const expectedTimeout = Number.isInteger(OLLAMA_HTTP_TIMEOUT_SECONDS)
    ? `${OLLAMA_HTTP_TIMEOUT_SECONDS}.0`
    : String(OLLAMA_HTTP_TIMEOUT_SECONDS);
  const expectedTimeoutSnippet = `httpx.AsyncClient(timeout=${expectedTimeout})`;

  const samples = [
    ["universal-ai", universalAi["backend/main.py"]],
    ["clinic-box", clinicBox["backend/main.py"]],
    ["coaching-box", coachingBox["backend/main.py"]],
  ];

  for (const [label, mainPy] of samples) {
    assert.ok(mainPy.includes("CORSMiddleware"), `${label} should configure CORSMiddleware`);
    assert.ok(
      mainPy.includes('OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://ollama:11434")'),
      `${label} should define OLLAMA_BASE_URL default`
    );
    assert.ok(
      mainPy.includes('OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "llama3.2:1b")'),
      `${label} should define OLLAMA_MODEL default`
    );
    assert.ok(mainPy.includes('f"{OLLAMA_BASE_URL}/api/generate"'), `${label} should proxy /api/generate`);
    assert.ok(
      mainPy.includes(expectedTimeoutSnippet),
      `${label} should use canonical timeout ${expectedTimeoutSnippet}`
    );
    assert.equal(mainPy.includes("timeout=45.0"), false, `${label} must not use drifted 45.0s timeout`);
  }

  // Distinct domain endpoints remain intact
  assert.ok(universalAi["backend/main.py"].includes('@app.post("/api/chat")'));
  assert.ok(clinicBox["backend/main.py"].includes('@app.get("/api/appointments")'));
  assert.ok(clinicBox["backend/main.py"].includes('@app.post("/api/appointments")'));
  assert.ok(clinicBox["backend/main.py"].includes('@app.post("/api/receptionist")'));
  assert.ok(coachingBox["backend/main.py"].includes('@app.post("/api/doubt-solver")'));

  // All generated FastAPI files parse cleanly with Python AST
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-fastapi-ast-"));
  try {
    const paths = [];
    for (const [label, mainPy] of samples) {
      const filePath = path.join(tmpDir, `${label}.py`);
      await fs.writeFile(filePath, mainPy, "utf8");
      paths.push(filePath);
    }
    await execFileAsync("python3", [
      "-c",
      'import ast, sys\nfor p in sys.argv[1:]:\n    ast.parse(open(p, encoding="utf-8").read(), filename=p)\n',
      ...paths,
    ]);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("Business Packs emit hardened PostgreSQL DDL with DATE, TIMESTAMPTZ, CHECK constraints, indexes, and versioned migrations", () => {
  const clinic = generateBusinessPackFiles({ packId: "clinic-box", projectName: "clinic-test" });
  const dukaan = generateBusinessPackFiles({ packId: "dukaan-box", projectName: "dukaan-test" });
  const coaching = generateBusinessPackFiles({ packId: "coaching-box", projectName: "coaching-test" });

  for (const [packId, files] of [
    ["clinic-box", clinic],
    ["dukaan-box", dukaan],
    ["coaching-box", coaching],
  ]) {
    assert.equal(files["db/init.sql"], undefined, `${packId} should not emit unversioned db/init.sql`);
    assert.ok(files["db/migrations/001_initial.sql"], `${packId} must emit db/migrations/001_initial.sql`);
    assert.ok(files["db/migrate.sh"], `${packId} must emit db/migrate.sh`);
    assert.match(
      files["db/migrations/001_initial.sql"],
      /TIMESTAMPTZ NOT NULL DEFAULT NOW\(\)/,
      `${packId} must use TIMESTAMPTZ NOT NULL DEFAULT NOW()`
    );
    assert.match(
      files["db/migrations/001_initial.sql"],
      /CHECK\s*\(/,
      `${packId} must include CHECK constraints`
    );
    assert.match(
      files["db/migrations/001_initial.sql"],
      /CREATE INDEX IF NOT EXISTS/,
      `${packId} must include CREATE INDEX statements`
    );
  }

  // clinic-box specifics
  const clinicSql = clinic["db/migrations/001_initial.sql"];
  assert.match(clinicSql, /visit_date\s+DATE\s+NOT NULL/);
  assert.match(clinicSql, /patient_name\s+TEXT\s+NOT NULL\s+CHECK\s*\(/);
  assert.match(clinicSql, /phone\s+TEXT\s+NOT NULL\s+CHECK\s*\(/);
  assert.match(clinicSql, /ON appointments\s*\(visit_date\)/);
  assert.match(clinicSql, /ON appointments\s*\(phone\)/);

  // dukaan-box specifics
  const dukaanSql = dukaan["db/migrations/001_initial.sql"];
  assert.match(dukaanSql, /name\s+TEXT\s+NOT NULL\s+CHECK\s*\(/);
  assert.match(dukaanSql, /sku\s+TEXT\s+UNIQUE\s+NOT NULL\s+CHECK\s*\(/);
  assert.match(dukaanSql, /stock\s+INTEGER\s+NOT NULL\s+DEFAULT 0\s+CHECK\s*\(stock >= 0\)/);
  assert.match(dukaanSql, /price\s+NUMERIC\(10,\s*2\)\s+NOT NULL\s+DEFAULT 0\s+CHECK\s*\(price >= 0\)/);
  assert.match(dukaanSql, /ON products\s*\(stock\)\s+WHERE stock <= 5/);

  // coaching-box specifics
  const coachingSql = coaching["db/migrations/001_initial.sql"];
  assert.match(coachingSql, /subject\s+TEXT\s+NOT NULL\s+CHECK\s*\(/);
  assert.match(coachingSql, /title\s+TEXT\s+NOT NULL\s+CHECK\s*\(/);
  assert.match(coachingSql, /content\s+TEXT\s+NOT NULL\s+CHECK\s*\(/);
  assert.match(coachingSql, /ON study_notes\s*\(subject,\s*created_at DESC\)/);
});

test("generateStackFiles emits db/migrate.sh, db/migrations/, Compose mounts, and README docs for all PostgreSQL stacks", async () => {
  for (const backend of ["fastapi", "express", "gin", "none"]) {
    const files = generateStackFiles({
      projectName: `pg-${backend}`,
      frontend: "none",
      backend,
      database: "postgres",
      ai: "none",
    });

    assert.ok(files["db/migrate.sh"], `postgres + ${backend} must emit db/migrate.sh`);
    assert.ok(
      files["db/migrations/001_initial.sql"],
      `postgres + ${backend} must emit starter db/migrations/001_initial.sql`
    );

    const runner = files["db/migrate.sh"];
    assert.match(runner, /^#!\/bin\/sh/);
    assert.match(runner, /set -eu/);
    assert.match(runner, /CREATE TABLE IF NOT EXISTS schema_migrations/);
    assert.match(runner, /ON_ERROR_STOP=1/);
    assert.match(runner, /LC_ALL=C sort/);
    assert.match(runner, /BEGIN;/);
    assert.match(runner, /COMMIT;/);

    const compose = files["docker-compose.yml"];
    assert.match(compose, /\.\/db\/migrations:\/db\/migrations:ro/);
    assert.match(compose, /\.\/db\/migrate\.sh:\/db\/migrate\.sh:ro/);

    const readme = files["README.md"];
    assert.match(readme, /docker compose exec postgres sh \/db\/migrate\.sh/);
    assert.match(readme, /postgres_data/);
  }

  // Non-postgres stacks should not emit Postgres migration files or Compose mounts
  for (const database of ["mongodb", "redis", "none"]) {
    const files = generateStackFiles({
      projectName: `non-pg-${database}`,
      frontend: "bootstrap",
      backend: "none",
      database,
      ai: "none",
    });
    assert.equal(files["db/migrate.sh"], undefined);
    assert.equal(files["db/migrations/001_initial.sql"], undefined);
    assert.equal(files["docker-compose.yml"].includes("/db/migrate.sh"), false);
  }

  // Verify generated db/migrate.sh passes POSIX sh syntax check
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-migrate-sh-"));
  try {
    const pgFiles = generateStackFiles({
      projectName: "syntax-check",
      database: "postgres",
    });
    const scriptPath = path.join(tmpDir, "migrate.sh");
    await fs.writeFile(scriptPath, pgFiles["db/migrate.sh"], "utf8");
    await execFileAsync("sh", ["-n", scriptPath]);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("Node.js services isolate /app/node_modules with anonymous volumes while bootstrap stays read-only", () => {
  const tailwindExpress = generateStackFiles({
    projectName: "node-stack",
    frontend: "tailwind",
    backend: "express",
    database: "none",
    ai: "none",
  });
  const nextFastapi = generateStackFiles({
    projectName: "next-py",
    frontend: "nextjs",
    backend: "fastapi",
    database: "none",
    ai: "none",
  });
  const bootstrapGin = generateStackFiles({
    projectName: "static-go",
    frontend: "bootstrap",
    backend: "gin",
    database: "none",
    ai: "none",
  });

  // tailwind + express both get anonymous /app/node_modules alongside host bind mounts
  assert.match(
    tailwindExpress["docker-compose.yml"],
    /frontend:[\s\S]*?volumes:\s*\n\s+- \.\/frontend:\/app\s*\n\s+- \/app\/node_modules/
  );
  assert.match(
    tailwindExpress["docker-compose.yml"],
    /backend:[\s\S]*?volumes:\s*\n\s+- \.\/backend:\/app\s*\n\s+- \/app\/node_modules/
  );

  // nextjs gets anonymous /app/node_modules; fastapi does not
  assert.match(
    nextFastapi["docker-compose.yml"],
    /frontend:[\s\S]*?volumes:\s*\n\s+- \.\/frontend:\/app\s*\n\s+- \/app\/node_modules/
  );
  assert.doesNotMatch(
    nextFastapi["docker-compose.yml"],
    /backend:[\s\S]*?- \/app\/node_modules/
  );

  // bootstrap keeps read-only nginx mount; neither bootstrap nor gin gets /app/node_modules
  assert.match(
    bootstrapGin["docker-compose.yml"],
    /frontend:[\s\S]*?volumes:\s*\n\s+- \.\/frontend:\/usr\/share\/nginx\/html:ro/
  );
  assert.equal(bootstrapGin["docker-compose.yml"].includes("/app/node_modules"), false);
});

test("gin Dockerfile compiles and executes server binary at /usr/local/bin/server", () => {
  const files = generateStackFiles({
    projectName: "go-api",
    frontend: "none",
    backend: "gin",
    database: "redis",
    ai: "none",
  });

  const dockerfile = files["backend/Dockerfile"];
  assert.match(dockerfile, /WORKDIR \/app/);
  assert.match(dockerfile, /RUN go build -o \/usr\/local\/bin\/server \./);
  assert.match(dockerfile, /CMD \["\/usr\/local\/bin\/server"\]/);
  assert.equal(dockerfile.includes('CMD ["./server"]'), false);
});

test("generateStackFiles creates .dockerignore in every active buildable service directory", () => {
  const fullWithLangchain = generateStackFiles({
    projectName: "all-buildable",
    frontend: "nextjs",
    backend: "express",
    database: "postgres",
    ai: "langchain-api",
  });

  for (const serviceDir of ["frontend", "backend", "ai-service"]) {
    const content = fullWithLangchain[`${serviceDir}/.dockerignore`];
    assert.ok(content, `Expected ${serviceDir}/.dockerignore to be generated`);
    for (const pattern of ["node_modules", ".next", ".venv", "__pycache__", ".git", ".env"]) {
      assert.ok(
        content.includes(pattern),
        `Expected ${serviceDir}/.dockerignore to exclude ${pattern}`
      );
    }
  }

  // Image-only AI services and unselected services should not get .dockerignore files
  const imageOnlyAi = generateStackFiles({
    projectName: "image-only-ai",
    frontend: "none",
    backend: "fastapi",
    database: "mongodb",
    ai: "ollama",
  });
  assert.equal(imageOnlyAi["frontend/.dockerignore"], undefined);
  assert.ok(imageOnlyAi["backend/.dockerignore"]);
  assert.equal(imageOnlyAi["ai-service/.dockerignore"], undefined);
});

test("database and AI dependency services define healthchecks and gate depends_on with service_healthy", () => {
  const mongoChroma = generateStackFiles({
    projectName: "mongo-chroma-app",
    frontend: "tailwind",
    backend: "express",
    database: "mongodb",
    ai: "chromadb",
  });
  const redisOllama = generateStackFiles({
    projectName: "redis-ollama-app",
    frontend: "nextjs",
    backend: "fastapi",
    database: "redis",
    ai: "ollama",
  });
  const pgLangchain = generateStackFiles({
    projectName: "pg-langchain-app",
    frontend: "tailwind",
    backend: "express",
    database: "postgres",
    ai: "langchain-api",
  });

  // Healthcheck blocks on all 5 database/AI services
  assert.match(mongoChroma["docker-compose.yml"], /mongodb:[\s\S]*?healthcheck:\s*\n\s+test:/);
  assert.match(mongoChroma["docker-compose.yml"], /chromadb:[\s\S]*?healthcheck:\s*\n\s+test:/);
  assert.match(redisOllama["docker-compose.yml"], /redis:[\s\S]*?healthcheck:\s*\n\s+test:/);
  assert.match(redisOllama["docker-compose.yml"], /ollama:[\s\S]*?healthcheck:\s*\n\s+test:/);
  assert.match(pgLangchain["docker-compose.yml"], /postgres:[\s\S]*?healthcheck:\s*\n\s+test:/);

  // Healthchecked dependencies use condition: service_healthy
  assert.match(
    mongoChroma["docker-compose.yml"],
    /depends_on:\s*\n\s+mongodb:\s*\n\s+condition: service_healthy\s*\n\s+chromadb:\s*\n\s+condition: service_healthy/
  );
  assert.match(
    redisOllama["docker-compose.yml"],
    /depends_on:\s*\n\s+redis:\s*\n\s+condition: service_healthy\s*\n\s+ollama:\s*\n\s+condition: service_healthy/
  );

  // Mixed healthchecked (postgres) + non-healthchecked (ai-service) dependencies
  assert.match(
    pgLangchain["docker-compose.yml"],
    /depends_on:\s*\n\s+postgres:\s*\n\s+condition: service_healthy\s*\n\s+ai-service:\s*\n\s+condition: service_started/
  );

  // Frontend depending on non-healthchecked backend uses condition: service_started
  assert.match(
    pgLangchain["docker-compose.yml"],
    /frontend:[\s\S]*?depends_on:\s*\n\s+backend:\s*\n\s+condition: service_started/
  );
});

test("preflight checks Docker, Compose, TCP port conflicts, and Compose config validation", async () => {
  // 1. Live TCP port availability check against a real bound port
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  const occupiedPort = blocker.address().port;

  try {
    const busy = await checkPortAvailability({
      port: occupiedPort,
      label: "backend",
      envVar: "BACKEND_PORT",
    });
    assert.equal(busy.available, false);
    assert.equal(busy.status, "in-use");
    assert.match(busy.remediation, /BACKEND_PORT=/);
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }

  const freed = await checkPortAvailability({
    port: occupiedPort,
    label: "backend",
    envVar: "BACKEND_PORT",
  });
  assert.equal(freed.available, true);
  assert.equal(freed.status, "available");

  // 2. Passing preflight with injected execFn + checkPortFn
  const passReport = await runPreflightChecks({
    ports: [{ port: 3000, label: "frontend", envVar: "FRONTEND_PORT" }],
    execFn: async (_cmd, args) => {
      if (args[0] === "info") return { stdout: "27.3.1\n", stderr: "" };
      if (args[0] === "compose" && args[1] === "version") return { stdout: "2.30.0\n", stderr: "" };
      return { stdout: "", stderr: "" };
    },
    checkPortFn: async (port) => ({ available: true, code: null, detail: `Port ${port} is available.` }),
  });
  assert.equal(passReport.ok, true);
  assert.equal(passReport.docker.ok, true);
  assert.equal(passReport.compose.ok, true);
  assert.match(formatPreflightReport(passReport), /\[PASS\] Docker daemon/);
  assert.match(formatPreflightReport(passReport), /\[PASS\] Docker Compose CLI/);

  // 3. Failing Docker daemon & Compose CLI return actionable remediation
  const failReport = await runPreflightChecks({
    ports: [{ port: 8000, label: "backend", envVar: "BACKEND_PORT" }],
    execFn: async () => {
      const err = new Error("Cannot connect to the Docker daemon");
      err.stderr = "Cannot connect to the Docker daemon at unix:///var/run/docker.sock";
      throw err;
    },
    checkPortFn: async (port) => ({ available: false, code: "EADDRINUSE", detail: `Port ${port} is already in use.` }),
  });
  assert.equal(failReport.ok, false);
  assert.equal(failReport.docker.ok, false);
  assert.match(failReport.docker.remediation, /Start Docker/);
  assert.equal(failReport.compose.ok, false);
  assert.equal(failReport.ports[0].available, false);
  const formattedFail = formatPreflightReport(failReport);
  assert.match(formattedFail, /\[FAIL\] Docker daemon/);
  assert.match(formattedFail, /Fix:/);

  // 4. Compose config validation + missing .env hint + port extraction
  const tmpProject = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-preflight-"));
  try {
    const files = generateStackFiles({
      projectName: "doctor-app",
      frontend: "tailwind",
      backend: "fastapi",
      database: "postgres",
      ai: "ollama",
      ports: { frontend: 3100, backend: 8101, database: 5532, ai: 11534 },
    });
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(tmpProject, rel);
      await fs.mkdir(path.dirname(full), { recursive: true });
      await fs.writeFile(full, content, "utf8");
    }

    const extracted = extractComposePorts(files["docker-compose.yml"], { BACKEND_PORT: "8202" });
    assert.deepEqual(
      extracted.map((e) => [e.label, e.port, e.envVar]),
      [
        ["frontend", 3100, "FRONTEND_PORT"],
        ["backend", 8202, "BACKEND_PORT"],
        ["postgres", 5532, "POSTGRES_PORT"],
        ["ollama", 11534, "OLLAMA_PORT"],
      ]
    );

    const missingEnvCheck = await checkComposeConfig(tmpProject, {
      execFn: async () => {
        const err = new Error("missing env");
        err.stderr = "required variable POSTGRES_PASSWORD is missing a value: Set POSTGRES_PASSWORD in .env";
        throw err;
      },
    });
    assert.equal(missingEnvCheck.ok, false);
    assert.match(missingEnvCheck.remediation, /cp \.env\.example \.env/);

    const okConfigCheck = await checkComposeConfig(tmpProject, {
      execFn: async () => ({ stdout: "", stderr: "" }),
    });
    assert.equal(okConfigCheck.ok, true);
    assert.equal(okConfigCheck.file, "docker-compose.yml");
  } finally {
    await fs.rm(tmpProject, { recursive: true, force: true });
  }
});

test("docker-compose.yml emits ${VAR:-default} host ports and propagates port overrides everywhere", async () => {
  // 1. Default generation emits ${VAR:-default} and matching .env.example entries
  const defaultStack = generateStackFiles({
    projectName: "default-ports",
    frontend: "nextjs",
    backend: "gin",
    database: "postgres",
    ai: "chromadb",
  });
  assert.match(defaultStack["docker-compose.yml"], /"\$\{FRONTEND_PORT:-3000\}:3000"/);
  assert.match(defaultStack["docker-compose.yml"], /"\$\{BACKEND_PORT:-8080\}:8080"/);
  assert.match(defaultStack["docker-compose.yml"], /"127\.0\.0\.1:\$\{POSTGRES_PORT:-5432\}:5432"/);
  assert.match(defaultStack["docker-compose.yml"], /"127\.0\.0\.1:\$\{CHROMADB_PORT:-8001\}:8000"/);
  assert.match(defaultStack[".env.example"], /^FRONTEND_PORT=3000$/m);
  assert.match(defaultStack[".env.example"], /^BACKEND_PORT=8080$/m);
  assert.match(defaultStack[".env.example"], /^POSTGRES_PORT=5432$/m);
  assert.match(defaultStack[".env.example"], /^CHROMADB_PORT=8001$/m);

  // 2. Overriding ports updates Compose, .env.example, devcontainer, README, and universal-ai frontend fetch URL
  const overridden = generateStackFiles({
    projectName: "parallel-ai",
    ...PRESETS["universal-ai"],
    ports: { frontend: 3001, backend: 8010, ai: 11435 },
  });
  assert.match(overridden["docker-compose.yml"], /"\$\{FRONTEND_PORT:-3001\}:5173"/);
  assert.match(overridden["docker-compose.yml"], /"\$\{BACKEND_PORT:-8010\}:8000"/);
  assert.match(overridden["docker-compose.yml"], /"127\.0\.0\.1:\$\{OLLAMA_PORT:-11435\}:11434"/);
  assert.match(overridden[".env.example"], /^FRONTEND_PORT=3001$/m);
  assert.match(overridden[".env.example"], /^BACKEND_PORT=8010$/m);
  assert.match(overridden[".env.example"], /^OLLAMA_PORT=11435$/m);
  assert.deepEqual(
    JSON.parse(overridden[".devcontainer/devcontainer.json"]).forwardPorts,
    [3001, 8010, 11435]
  );
  assert.match(overridden["README.md"], /http:\/\/localhost:3001/);
  assert.match(overridden["README.md"], /http:\/\/localhost:8010\/health/);
  assert.match(overridden["README.md"], /http:\/\/localhost:11435/);
  assert.match(overridden["frontend/index.html"], /http:\/\/localhost:8010\/api\/chat/);
  assert.equal(overridden["frontend/index.html"].includes("http://localhost:8000"), false);

  // 3. Overriding ports in business packs updates frontend fetch URLs and CORS allowlist
  const clinic = generateBusinessPackFiles({
    packId: "clinic-box",
    projectName: "clinic-2",
    ports: { frontend: 3010, backend: 8020, database: 5433, ai: 11436 },
  });
  assert.match(clinic["frontend/index.html"], /http:\/\/localhost:8020\/api\/appointments/);
  assert.match(clinic["frontend/index.html"], /http:\/\/localhost:8020\/api\/receptionist/);
  assert.equal(clinic["frontend/index.html"].includes("http://localhost:8000"), false);
  assert.match(clinic["docker-compose.yml"], /"\$\{BACKEND_PORT:-8020\}:8000"/);
  assert.deepEqual(
    JSON.parse(clinic[".devcontainer/devcontainer.json"]).forwardPorts,
    [3010, 8020, 5433, 11436]
  );

  const dukaan = generateBusinessPackFiles({
    packId: "dukaan-box",
    projectName: "dukaan-2",
    ports: { frontend: 3020, backend: 5050, database: 5434 },
  });
  assert.match(dukaan["frontend/index.html"], /http:\/\/localhost:5050\/api\/products/);
  assert.equal(dukaan["frontend/index.html"].includes("http://localhost:5000"), false);
  assert.match(dukaan["backend/server.js"], /http:\/\/localhost:3020,http:\/\/localhost:5173/);

  const coaching = generateBusinessPackFiles({
    packId: "coaching-box",
    projectName: "coaching-2",
    ports: { backend: 8030 },
  });
  assert.match(coaching["frontend/index.html"], /http:\/\/localhost:8030\/api\/doubt-solver/);
  assert.equal(coaching["frontend/index.html"].includes("http://localhost:8000"), false);

  // 4. Reject invalid port overrides
  assert.throws(
    () =>
      generateStackFiles({
        projectName: "bad-port",
        frontend: "bootstrap",
        ports: { frontend: 70000 },
      }),
    /Invalid frontend port/
  );
});

test("CLI --doctor, port override flags, and --pack quick-start cp .env.example .env", async () => {
  // parseArgs for --doctor and port flags
  assert.equal(parseArgs(["--doctor"]).doctor, true);
  assert.equal(parseArgs(["--doctor", "./my-app"]).doctor, "./my-app");
  const parsedPorts = parseArgs([
    "--doctor",
    "--frontend-port",
    "3001",
    "--backend-port",
    "8010",
    "--db-port",
    "5433",
    "--ai-port",
    "11435",
  ]);
  assert.equal(parsedPorts.doctor, true);
  assert.equal(parsedPorts["frontend-port"], "3001");
  assert.equal(parsedPorts["backend-port"], "8010");
  assert.equal(parsedPorts["db-port"], "5433");
  assert.equal(parsedPorts["ai-port"], "11435");

  // Running CLI --doctor prints structured report regardless of whether Docker daemon is running
  let doctorStdout = "";
  try {
    const res = await execFileAsync(process.execPath, [CLI_PATH, "--doctor"]);
    doctorStdout = res.stdout;
  } catch (err) {
    doctorStdout = err.stdout || "";
  }
  assert.match(doctorStdout, /DevStack Preflight Doctor/);
  assert.match(doctorStdout, /Docker daemon:/);
  assert.match(doctorStdout, /Docker Compose CLI:/);
  assert.match(doctorStdout, /Port Availability:/);

  // Running CLI --pack clinic-box prints cp .env.example .env and supports port override flags
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-pack-env-"));
  try {
    const packRes = await execFileAsync(process.execPath, [
      CLI_PATH,
      "--pack",
      "clinic-box",
      "--backend-port",
      "8099",
      "--out",
      tmpDir,
    ]);
    assert.match(packRes.stdout, /cp \.env\.example \.env/);
    assert.match(packRes.stdout, /docker compose up --build/);

    const html = await fs.readFile(path.join(tmpDir, "clinic-box/frontend/index.html"), "utf8");
    assert.match(html, /http:\/\/localhost:8099\/api\/appointments/);
    const envExample = await fs.readFile(path.join(tmpDir, "clinic-box/.env.example"), "utf8");
    assert.match(envExample, /^BACKEND_PORT=8099$/m);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("Browser Studio /api/preflight returns structured status and /api/generate propagates port overrides", async () => {
  const tmpOut = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-studio-preflight-"));
  let lastPreflightInput = null;
  const server = createStudioServer(tmpOut, {
    preflightFn: async (input) => {
      lastPreflightInput = input;
      return runPreflightChecks({
        ...input,
        execFn: async (_cmd, args) => {
          if (args[0] === "info") return { stdout: "27.4.0\n", stderr: "" };
          return { stdout: "2.31.0\n", stderr: "" };
        },
        checkPortFn: async (port) => ({
          available: port !== 8000,
          code: port === 8000 ? "EADDRINUSE" : null,
          detail: port === 8000 ? "Port 8000 is already in use." : `Port ${port} is available.`,
        }),
      });
    },
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const html = await (await fetch(`${baseUrl}/`)).text();
    assert.match(html, /Environment Preflight/);
    assert.match(html, /Host Port Overrides/);
    const csrfToken = html.match(/<meta name="csrf-token" content="([0-9a-f]{64})"/)[1];
    const authHeaders = {
      "Content-Type": "application/json",
      Origin: baseUrl,
      "X-DevStack-CSRF": csrfToken,
    };

    // GET /api/preflight with explicit ports
    const getRes = await fetch(`${baseUrl}/api/preflight?ports=3000,8000`);
    assert.equal(getRes.status, 200);
    const getReport = await getRes.json();
    assert.equal(getReport.ok, false);
    assert.equal(getReport.docker.ok, true);
    assert.equal(getReport.compose.ok, true);
    assert.equal(getReport.ports.length, 2);
    assert.equal(getReport.ports[0].available, true);
    assert.equal(getReport.ports[1].available, false);

    // POST /api/preflight requires CSRF token
    const unauthPost = await fetch(`${baseUrl}/api/preflight`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: baseUrl },
      body: JSON.stringify({ ports: [3000] }),
    });
    assert.equal(unauthPost.status, 403);

    // POST /api/preflight with stack + port overrides
    const postRes = await fetch(`${baseUrl}/api/preflight`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        frontend: "tailwind",
        backend: "fastapi",
        database: "none",
        ai: "ollama",
        ports: { frontend: 3001, backend: 8010, ai: 11435 },
      }),
    });
    assert.equal(postRes.status, 200);
    const postReport = await postRes.json();
    assert.equal(postReport.ok, true);
    assert.deepEqual(
      postReport.ports.map((p) => p.port),
      [3001, 8010, 11435]
    );
    assert.equal(lastPreflightInput.selection.ports.backend, 8010);

    // POST /api/generate with port overrides
    const genRes = await fetch(`${baseUrl}/api/generate`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        projectName: "studio-ports",
        frontend: "tailwind",
        backend: "fastapi",
        database: "none",
        ai: "ollama",
        ports: { frontend: 3005, backend: 8015, ai: 11439 },
      }),
    });
    assert.equal(genRes.status, 200);
    const genData = await genRes.json();
    assert.match(genData.files["docker-compose.yml"], /"\$\{BACKEND_PORT:-8015\}:8000"/);
    assert.match(genData.files["frontend/index.html"], /http:\/\/localhost:8015\/api\/chat/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpOut, { recursive: true, force: true });
  }
});

test("safe-writer classifies create, overwrite, and unchanged and blocks partial writes", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-safe-writer-"));
  try {
    await fs.writeFile(path.join(tmpDir, "same.txt"), "hello\n", "utf8");
    await fs.writeFile(path.join(tmpDir, "custom.yml"), "custom: true\n", "utf8");

    const files = {
      "same.txt": "hello\n",
      "custom.yml": "generated: true\n",
      "nested/new.txt": "fresh\n",
    };

    const planned = await planFileWrites(tmpDir, files);
    assert.deepEqual(planned.plan, [
      { path: "same.txt", action: "unchanged" },
      { path: "custom.yml", action: "overwrite" },
      { path: "nested/new.txt", action: "create" },
    ]);
    assert.deepEqual(planned.conflicts, ["same.txt", "custom.yml"]);

    // Dry-run writes nothing
    const dryRes = await safeWriteFiles(tmpDir, files, { dryRun: true });
    assert.equal(dryRes.dryRun, true);
    assert.deepEqual(dryRes.written, []);
    await assert.rejects(fs.access(path.join(tmpDir, "nested/new.txt")));

    // Default write throws FileConflictError before writing any new file
    await assert.rejects(
      safeWriteFiles(tmpDir, files),
      (err) => err instanceof FileConflictError && err.conflicts.includes("custom.yml")
    );
    assert.equal(await fs.readFile(path.join(tmpDir, "custom.yml"), "utf8"), "custom: true\n");
    await assert.rejects(fs.access(path.join(tmpDir, "nested/new.txt")));

    // Force write succeeds and writes all target files
    const forced = await safeWriteFiles(tmpDir, files, { force: true });
    assert.equal(forced.dryRun, false);
    assert.deepEqual(forced.written, ["same.txt", "custom.yml", "nested/new.txt"]);
    assert.equal(await fs.readFile(path.join(tmpDir, "custom.yml"), "utf8"), "generated: true\n");
    assert.equal(await fs.readFile(path.join(tmpDir, "nested/new.txt"), "utf8"), "fresh\n");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("CLI --scan warns on existing container files, blocks --write without --force, and succeeds with --force", async () => {
  const parsed = parseArgs(["--scan", ".", "--write", "--dry-run"]);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.write, true);

  const tmpRepo = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-scan-conflict-"));
  try {
    await fs.writeFile(
      path.join(tmpRepo, "package.json"),
      JSON.stringify({ name: "my-api", dependencies: { express: "^4.21.0" } }),
      "utf8"
    );
    const sentinel = "# hand-tuned compose\nversion: '3.9'\n";
    await fs.writeFile(path.join(tmpRepo, "docker-compose.yml"), sentinel, "utf8");

    // 1. Scan without --write surfaces existing container file warning
    const scanOnly = await execFileAsync(process.execPath, [CLI_PATH, "--scan", tmpRepo]);
    assert.match(scanOnly.stdout, /Warning: Existing container files detected:/);
    assert.match(scanOnly.stdout, /docker-compose\.yml/);

    // 2. --scan --write without --force fails non-zero, lists docker-compose.yml, leaves disk untouched
    await assert.rejects(
      execFileAsync(process.execPath, [CLI_PATH, "--scan", tmpRepo, "--write"]),
      (err) => {
        assert.notEqual(err.code, 0);
        assert.match(err.stderr, /docker-compose\.yml/);
        return true;
      }
    );
    assert.equal(await fs.readFile(path.join(tmpRepo, "docker-compose.yml"), "utf8"), sentinel);
    await assert.rejects(fs.access(path.join(tmpRepo, ".devcontainer/devcontainer.json")));
    await assert.rejects(fs.access(path.join(tmpRepo, ".env.example")));

    // 3. --scan --write --force overwrites existing container files and reports each written path
    const forced = await execFileAsync(process.execPath, [
      CLI_PATH,
      "--scan",
      tmpRepo,
      "--write",
      "--force",
    ]);
    assert.match(forced.stdout, /Wrote: docker-compose\.yml/);
    assert.match(forced.stdout, /Wrote: \.devcontainer\/devcontainer\.json/);
    assert.match(forced.stdout, /Wrote: \.env\.example/);
    const updatedCompose = await fs.readFile(path.join(tmpRepo, "docker-compose.yml"), "utf8");
    assert.match(updatedCompose, /devstack-net/);
  } finally {
    await fs.rm(tmpRepo, { recursive: true, force: true });
  }
});

test("CLI --dry-run previews create and overwrite actions without modifying disk across scan, pack, preset, and idea", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-dry-run-"));
  const scanRepo = path.join(tmpRoot, "existing-repo");
  await fs.mkdir(scanRepo, { recursive: true });

  try {
    await fs.writeFile(
      path.join(scanRepo, "package.json"),
      JSON.stringify({ name: "dry-api", dependencies: { express: "^4.21.0" } }),
      "utf8"
    );
    await fs.writeFile(path.join(scanRepo, "docker-compose.yml"), "# custom\n", "utf8");

    // 1. --scan --write --dry-run
    const scanDry = await execFileAsync(process.execPath, [
      CLI_PATH,
      "--scan",
      scanRepo,
      "--write",
      "--dry-run",
    ]);
    assert.match(scanDry.stdout, /\[overwrite\] docker-compose\.yml/);
    assert.match(scanDry.stdout, /\[create\] \.devcontainer\/devcontainer\.json/);
    assert.equal(await fs.readFile(path.join(scanRepo, "docker-compose.yml"), "utf8"), "# custom\n");
    await assert.rejects(fs.access(path.join(scanRepo, ".devcontainer/devcontainer.json")));

    // 2. --pack --dry-run
    const packDry = await execFileAsync(process.execPath, [
      CLI_PATH,
      "--pack",
      "clinic-box",
      "--name",
      "dry-clinic",
      "--out",
      tmpRoot,
      "--dry-run",
    ]);
    assert.match(packDry.stdout, /\[create\] docker-compose\.yml/);
    await assert.rejects(fs.access(path.join(tmpRoot, "dry-clinic")));

    // 3. --preset --dry-run
    const presetDry = await execFileAsync(process.execPath, [
      CLI_PATH,
      "--preset",
      "fullstack-modern",
      "--name",
      "dry-preset",
      "--out",
      tmpRoot,
      "--dry-run",
    ]);
    assert.match(presetDry.stdout, /\[create\] docker-compose\.yml/);
    await assert.rejects(fs.access(path.join(tmpRoot, "dry-preset")));

    // 4. --idea --dry-run
    const ideaDry = await execFileAsync(process.execPath, [
      CLI_PATH,
      "--idea",
      "Offline Hindi clinic AI",
      "--name",
      "dry-idea",
      "--out",
      tmpRoot,
      "--dry-run",
    ]);
    assert.match(ideaDry.stdout, /\[create\] docker-compose\.yml/);
    await assert.rejects(fs.access(path.join(tmpRoot, "dry-idea")));
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("Browser Studio POST /api/generate returns 409 with conflicts array until force: true is sent", async () => {
  const tmpOut = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-studio-conflicts-"));
  const server = createStudioServer(tmpOut);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const html = await (await fetch(`${baseUrl}/`)).text();
    assert.match(html, /id="conflict-bar"/);
    assert.match(html, /id="conflict-list"/);
    assert.match(html, /id="conflict-confirm-btn"/);
    assert.equal(html.includes("window.confirm"), false);

    const csrfToken = html.match(/<meta name="csrf-token" content="([0-9a-f]{64})"/)[1];
    const authHeaders = {
      "Content-Type": "application/json",
      Origin: baseUrl,
      "X-DevStack-CSRF": csrfToken,
    };

    const existingDir = path.join(tmpOut, "conflict-app");
    await fs.mkdir(existingDir, { recursive: true });
    const sentinel = "# keep me\n";
    await fs.writeFile(path.join(existingDir, "docker-compose.yml"), sentinel, "utf8");

    // 1. Without force: true -> HTTP 409 with conflicts array and zero partial writes
    const conflictRes = await fetch(`${baseUrl}/api/generate`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        projectName: "conflict-app",
        frontend: "bootstrap",
        backend: "express",
        database: "none",
        ai: "none",
        writeToDisk: true,
      }),
    });
    assert.equal(conflictRes.status, 409);
    const conflictBody = await conflictRes.json();
    assert.ok(Array.isArray(conflictBody.conflicts));
    assert.ok(conflictBody.conflicts.includes("docker-compose.yml"));
    assert.equal(await fs.readFile(path.join(existingDir, "docker-compose.yml"), "utf8"), sentinel);
    await assert.rejects(fs.access(path.join(existingDir, ".devcontainer/devcontainer.json")));

    // 2. With force: true -> HTTP 200 and files written
    const forceRes = await fetch(`${baseUrl}/api/generate`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        projectName: "conflict-app",
        frontend: "bootstrap",
        backend: "express",
        database: "none",
        ai: "none",
        writeToDisk: true,
        force: true,
      }),
    });
    assert.equal(forceRes.status, 200);
    const updatedCompose = await fs.readFile(path.join(existingDir, "docker-compose.yml"), "utf8");
    assert.match(updatedCompose, /devstack-net/);
    const devcontainer = await fs.readFile(
      path.join(existingDir, ".devcontainer/devcontainer.json"),
      "utf8"
    );
    assert.match(devcontainer, /conflict-app/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpOut, { recursive: true, force: true });
  }
});

test("langchain-api generates bounded multi-step agent loop with langchain-core, read-only tools, and runtime guardrails", async () => {
  const files = generateStackFiles({
    projectName: "bounded-agent",
    frontend: "tailwind",
    backend: "none",
    database: "none",
    ai: "langchain-api",
  });

  const appPy = files["ai-service/app.py"];
  const reqTxt = files["ai-service/requirements.txt"];
  const envExample = files[".env.example"];

  assert.match(reqTxt, /langchain-core>=0\.3\.0/);
  assert.match(reqTxt, /httpx>=0\.27\.0/);
  assert.match(appPy, /from langchain_core\.messages import AIMessage, HumanMessage, SystemMessage/);
  assert.match(appPy, /AGENT_MAX_STEPS/);
  assert.match(appPy, /AGENT_MAX_TOKENS/);
  assert.match(appPy, /AGENT_TIMEOUT_SECONDS/);
  assert.match(appPy, /READ_ONLY_TOOLS/);
  assert.match(appPy, /"num_predict": max_tokens/);
  assert.match(appPy, /"maxOutputTokens": max_tokens/);
  assert.match(appPy, /"max_tokens": max_tokens/);
  assert.doesNotMatch(appPy, /AI service received:/);
  assert.match(envExample, /AGENT_MAX_STEPS=4/);
  assert.match(envExample, /AGENT_MAX_TOKENS=512/);
  assert.match(envExample, /AGENT_TIMEOUT_SECONDS=45/);

  // Verify valid Python syntax and exercise the bounded agent loop runtime behavior
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-agent-py-"));
  try {
    const appPath = path.join(tmpDir, "app.py");
    await fs.writeFile(appPath, appPy, "utf8");

    const harness = `
import asyncio, importlib.util, json, sys, types

# Provide lightweight stubs if third-party runtime packages are not installed in test sandbox
class _Msg:
    def __init__(self, content):
        self.content = content
class SystemMessage(_Msg):
    type = "system"
class HumanMessage(_Msg):
    type = "human"
class AIMessage(_Msg):
    type = "ai"

lc_mod = types.ModuleType("langchain_core")
lc_msgs = types.ModuleType("langchain_core.messages")
lc_msgs.SystemMessage = SystemMessage
lc_msgs.HumanMessage = HumanMessage
lc_msgs.AIMessage = AIMessage
sys.modules.setdefault("langchain_core", lc_mod)
sys.modules.setdefault("langchain_core.messages", lc_msgs)

class _TimeoutException(Exception):
    pass
httpx_mod = types.ModuleType("httpx")
httpx_mod.TimeoutException = _TimeoutException
httpx_mod.AsyncClient = object
sys.modules.setdefault("httpx", httpx_mod)

class _FastAPI:
    def __init__(self, **kwargs):
        self.kwargs = kwargs
    def get(self, _path):
        return lambda fn: fn
    def post(self, _path):
        return lambda fn: fn
class _HTTPException(Exception):
    def __init__(self, status_code, detail):
        self.status_code = status_code
        self.detail = detail
fastapi_mod = types.ModuleType("fastapi")
fastapi_mod.FastAPI = _FastAPI
fastapi_mod.HTTPException = _HTTPException
sys.modules.setdefault("fastapi", fastapi_mod)

class _BaseModel:
    def __init__(self, **kwargs):
        for k, v in kwargs.items():
            setattr(self, k, v)
pydantic_mod = types.ModuleType("pydantic")
pydantic_mod.BaseModel = _BaseModel
sys.modules.setdefault("pydantic", pydantic_mod)

spec = importlib.util.spec_from_file_location("agent_app", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

async def main():
    # 1. Multi-step tool call -> final answer
    calls = iter([
        {"text": json.dumps({"tool": "safe_math", "input": "(12 + 8) * 3"}), "hit_token_limit": False},
        {"text": "The answer is 60.", "hit_token_limit": False},
    ])
    async def mock_llm_1(_msgs, *, max_tokens, timeout_seconds):
        return next(calls)
    mod.call_llm = mock_llm_1
    res1 = await mod.chat(mod.PromptRequest(prompt="compute (12+8)*3"))
    assert res1["stop_reason"] == "completed", res1
    assert res1["reply"] == "The answer is 60.", res1
    assert len(res1["steps"]) == 2 and res1["steps"][0]["tool"] == "safe_math" and res1["steps"][0]["output"] == "60"
    assert isinstance(res1["elapsed_ms"], int)

    # 2. Disallowed tool is blocked and max_steps stops loop
    async def mock_llm_blocked(_msgs, *, max_tokens, timeout_seconds):
        return {"text": json.dumps({"tool": "shell_exec", "input": "rm -rf /"}), "hit_token_limit": False}
    mod.call_llm = mock_llm_blocked
    res2 = await mod.run_bounded_agent("run shell", max_steps=2)
    assert res2["stop_reason"] == "max_steps", res2
    assert len(res2["steps"]) == 2
    assert all(s["action"] == "tool_blocked" for s in res2["steps"])

    # 3. Token limit stops immediately
    async def mock_llm_tokens(_msgs, *, max_tokens, timeout_seconds):
        return {"text": "partial output", "hit_token_limit": True}
    mod.call_llm = mock_llm_tokens
    res3 = await mod.run_bounded_agent("long answer", max_tokens=64)
    assert res3["stop_reason"] == "max_tokens", res3

    # 4. Timeout stops immediately
    async def mock_llm_timeout(_msgs, *, max_tokens, timeout_seconds):
        raise TimeoutError("timed out")
    mod.call_llm = mock_llm_timeout
    res4 = await mod.run_bounded_agent("slow prompt", timeout_seconds=1.0)
    assert res4["stop_reason"] == "timeout", res4

    print("AGENT_LOOP_OK")

asyncio.run(main())
`;
    const harnessPath = path.join(tmpDir, "test_agent.py");
    await fs.writeFile(harnessPath, harness, "utf8");
    const { stdout } = await execFileAsync("python3", [harnessPath, appPath]);
    assert.match(stdout, /AGENT_LOOP_OK/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("universal-ai, clinic-box, and coaching-box enforce options.num_predict and AI containers declare CPU and memory limits", async () => {
  const universalFiles = generateStackFiles({
    projectName: "u-ai",
    ...PRESETS["universal-ai"],
  });
  const clinicFiles = generateBusinessPackFiles({ packId: "clinic-box", projectName: "clinic-ai" });
  const coachingFiles = generateBusinessPackFiles({
    packId: "coaching-box",
    projectName: "coaching-ai",
  });

  for (const [label, pyCode] of [
    ["universal-ai", universalFiles["backend/main.py"]],
    ["clinic-box", clinicFiles["backend/main.py"]],
    ["coaching-box", coachingFiles["backend/main.py"]],
  ]) {
    assert.match(pyCode, /"options":\s*\{"num_predict":\s*OLLAMA_NUM_PREDICT\}/, label);
    assert.match(pyCode, /OLLAMA_MAX_RESPONSE_CHARS/, label);
  }

  // Verify Python syntax compiles cleanly for all three Ollama backends
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-ollama-py-"));
  try {
    for (const [name, content] of [
      ["universal.py", universalFiles["backend/main.py"]],
      ["clinic.py", clinicFiles["backend/main.py"]],
      ["coaching.py", coachingFiles["backend/main.py"]],
    ]) {
      const filePath = path.join(tmpDir, name);
      await fs.writeFile(filePath, content, "utf8");
      await execFileAsync("python3", ["-m", "py_compile", filePath]);
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }

  // Verify CPU and memory caps for ollama, chromadb, and ai-service
  const ollamaCompose = universalFiles["docker-compose.yml"];
  assert.match(ollamaCompose, /ollama:[\s\S]*?mem_limit:\s*4g[\s\S]*?cpus:\s*2\.0/);

  const chromaFiles = generateStackFiles({
    projectName: "rag-app",
    ...PRESETS["ai-rag-studio"],
  });
  assert.match(chromaFiles["docker-compose.yml"], /chromadb:[\s\S]*?mem_limit:\s*1g[\s\S]*?cpus:\s*1\.0/);

  const agentFiles = generateStackFiles({
    projectName: "agent-app",
    frontend: "tailwind",
    backend: "none",
    database: "none",
    ai: "langchain-api",
  });
  assert.match(agentFiles["docker-compose.yml"], /ai-service:[\s\S]*?mem_limit:\s*1g[\s\S]*?cpus:\s*1\.0/);
});

test("createMcpServer exposes devstack_preflight and devstack_refine_stack with structured reports and port remapping", async () => {
  const occupiedPorts = new Set([8000, 11434]);
  const mcpServer = createMcpServer({
    preflightFn: (input) =>
      runPreflightChecks({
        ...input,
        execFn: async (_cmd, args) => {
          if (args[0] === "info") return { stdout: "27.4.0\n", stderr: "" };
          return { stdout: "2.31.0\n", stderr: "" };
        },
        checkPortFn: async (port) => ({
          available: !occupiedPorts.has(port),
          code: occupiedPorts.has(port) ? "EADDRINUSE" : null,
          detail: occupiedPorts.has(port)
            ? `Port ${port} is already in use.`
            : `Port ${port} is available.`,
        }),
      }),
  });

  const listRes = await mcpServer.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const toolNames = listRes.result.tools.map((t) => t.name);
  assert.ok(toolNames.includes("devstack_preflight"));
  assert.ok(toolNames.includes("devstack_refine_stack"));

  // tools/call devstack_preflight
  const preflightRes = await mcpServer.handleMessage({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: {
      name: "devstack_preflight",
      arguments: { frontend: "tailwind", backend: "fastapi", database: "none", ai: "ollama" },
    },
  });
  assert.equal(preflightRes.result.isError, false);
  const report = JSON.parse(preflightRes.result.content[0].text);
  assert.equal(report.ok, false);
  assert.equal(report.docker.ok, true);
  assert.equal(report.compose.ok, true);
  assert.equal(report.ports.find((p) => p.port === 8000).available, false);
  assert.equal(report.ports.find((p) => p.port === 11434).available, false);

  // tools/call devstack_refine_stack remaps occupied ports within 3 passes
  const refineRes = await mcpServer.handleMessage({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: {
      name: "devstack_refine_stack",
      arguments: {
        idea: "Offline Hindi doctor advisor AI",
        projectName: "mcp-refined",
      },
    },
  });
  assert.equal(refineRes.result.isError, false);
  const refined = JSON.parse(refineRes.result.content[0].text);
  assert.equal(refined.ok, true);
  assert.equal(refined.stopReason, "passed");
  assert.equal(refined.passes, 2);
  assert.equal(refined.ports.backend, 8001);
  assert.equal(refined.ports.ai, 11435);
  assert.equal(refined.trace.length, 2);
  assert.equal(refined.trace[1].changedPorts.length, 2);
  assert.match(refined.generatedFiles["docker-compose.yml"], /BACKEND_PORT:-8001/);
  assert.match(refined.generatedFiles["docker-compose.yml"], /OLLAMA_PORT:-11435/);
});

test("refineStackWithPreflight caps retries at 3 passes and stops early when Docker or Compose is missing", async () => {
  // 1. Early stop when Docker is missing
  let calls = 0;
  const missingDocker = await refineStackWithPreflight({
    projectName: "no-docker",
    frontend: "tailwind",
    backend: "fastapi",
    database: "none",
    ai: "none",
    preflightFn: async (input) => {
      calls += 1;
      return runPreflightChecks({
        ...input,
        execFn: async () => {
          const err = new Error("spawn docker ENOENT");
          err.code = "ENOENT";
          throw err;
        },
        checkPortFn: async () => ({ available: false, code: "EADDRINUSE", detail: "in use" }),
      });
    },
  });
  assert.equal(calls, 1);
  assert.equal(missingDocker.ok, false);
  assert.equal(missingDocker.stopReason, "missing_runtime");
  assert.equal(missingDocker.passes, 1);

  // 2. Cap at MAX_REFINEMENT_PASSES (3) even when ports keep colliding
  const alwaysBusy = await refineStackWithPreflight({
    projectName: "busy-ports",
    frontend: "tailwind",
    backend: "fastapi",
    database: "none",
    ai: "none",
    maxPasses: 10,
    preflightFn: async (input) =>
      runPreflightChecks({
        ...input,
        execFn: async (_cmd, args) => {
          if (args[0] === "info") return { stdout: "27.4.0\n", stderr: "" };
          return { stdout: "2.31.0\n", stderr: "" };
        },
        checkPortFn: async (port) => ({
          available: false,
          code: "EADDRINUSE",
          detail: `Port ${port} is already in use.`,
        }),
      }),
  });
  assert.equal(alwaysBusy.maxPasses, MAX_REFINEMENT_PASSES);
  assert.equal(alwaysBusy.passes, 3);
  assert.equal(alwaysBusy.stopReason, "max_passes");
  assert.equal(alwaysBusy.trace.length, 3);
});

test("CLI and Browser Studio resolve port conflicts automatically via bounded refinement and expose traces", async () => {
  const occupied = new Set([3000, 8000]);
  const mockPreflight = (input) =>
    runPreflightChecks({
      ...input,
      execFn: async (_cmd, args) => {
        if (args[0] === "info") return { stdout: "27.4.0\n", stderr: "" };
        return { stdout: "2.31.0\n", stderr: "" };
      },
      checkPortFn: async (port) => ({
        available: !occupied.has(port),
        code: occupied.has(port) ? "EADDRINUSE" : null,
        detail: occupied.has(port) ? `Port ${port} is in use.` : `Port ${port} is available.`,
      }),
    });

  // 1. CLI automatic port remapping
  const cliOut = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-cli-refine-"));
  try {
    await runCli(["--preset", "universal-ai", "--name", "cli-refined", "--out", cliOut], {
      preflightFn: mockPreflight,
    });
    const compose = await fs.readFile(path.join(cliOut, "cli-refined", "docker-compose.yml"), "utf8");
    assert.match(compose, /FRONTEND_PORT:-3001/);
    assert.match(compose, /BACKEND_PORT:-8001/);
  } finally {
    await fs.rm(cliOut, { recursive: true, force: true });
  }

  // 2. Browser Studio POST /api/generate and POST /api/refine
  const studioOut = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-studio-refine-"));
  const server = createStudioServer(studioOut, { preflightFn: mockPreflight });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const html = await (await fetch(`${baseUrl}/`)).text();
    const csrfToken = html.match(/<meta name="csrf-token" content="([0-9a-f]{64})"/)[1];
    const authHeaders = {
      "Content-Type": "application/json",
      Origin: baseUrl,
      "X-DevStack-CSRF": csrfToken,
    };

    const genRes = await fetch(`${baseUrl}/api/generate`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        projectName: "studio-refined",
        frontend: "tailwind",
        backend: "fastapi",
        database: "none",
        ai: "ollama",
      }),
    });
    assert.equal(genRes.status, 200);
    const genData = await genRes.json();
    assert.equal(genData.refinement.ok, true);
    assert.equal(genData.refinement.passes, 2);
    assert.equal(genData.ports.frontend, 3001);
    assert.equal(genData.ports.backend, 8001);
    assert.equal(genData.trace.length, 2);
    assert.match(genData.files["docker-compose.yml"], /FRONTEND_PORT:-3001/);
    assert.match(genData.files["docker-compose.yml"], /BACKEND_PORT:-8001/);

    const refineRes = await fetch(`${baseUrl}/api/refine`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        idea: "Build an AI agent assistant with LangChain",
        projectName: "idea-refined",
      }),
    });
    assert.equal(refineRes.status, 200);
    const refineData = await refineRes.json();
    assert.equal(refineData.ok, true);
    assert.equal(refineData.selection.ai, "langchain-api");
    assert.ok(Array.isArray(refineData.trace) && refineData.trace.length >= 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(studioOut, { recursive: true, force: true });
  }
});

test("Browser Studio studio-ui.html has zero innerHTML writes and includes Iteration History and Refinement Trace views", async () => {
  const studioHtml = await fs.readFile(path.resolve("src/studio-ui.html"), "utf8");
  assert.doesNotMatch(studioHtml, /\.innerHTML\s*[+]?=/);
  assert.match(studioHtml, /id="iteration-list"/);
  assert.match(studioHtml, /id="trace-panel"/);
  assert.match(studioHtml, /id="trace-list"/);
  assert.match(studioHtml, /function renderRationaleList\(/);
  assert.match(studioHtml, /function renderScanResults\(/);
  assert.match(studioHtml, /function renderTrace\(/);
  assert.match(studioHtml, /function renderIterationHistory\(/);
});

test("Browser Studio /api/catalog exposes defaultContact and /api/generate branches on explicit mode", async () => {
  const tmpOut = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-studio-mode-"));
  const server = createStudioServer(tmpOut);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const html = await (await fetch(`${baseUrl}/`)).text();
    const csrfToken = html.match(/<meta name="csrf-token" content="([0-9a-f]{64})"/)[1];
    const authHeaders = {
      "Content-Type": "application/json",
      Origin: baseUrl,
      "X-DevStack-CSRF": csrfToken,
    };

    // 1. /api/catalog includes defaultContact for every Business Pack
    const catalog = await (await fetch(`${baseUrl}/api/catalog`)).json();
    assert.equal(catalog.packs["clinic-box"].defaultContact, "+91-98000-00001");
    assert.equal(catalog.packs["dukaan-box"].defaultContact, "+91-98000-00002");
    assert.equal(catalog.packs["coaching-box"].defaultContact, "+91-98000-00003");

    // 2. mode: "stack" ignores a stale pack field and generates custom stack files
    const stackRes = await fetch(`${baseUrl}/api/generate`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        mode: "stack",
        projectName: "custom-next-gin",
        pack: "clinic-box",
        frontend: "nextjs",
        backend: "gin",
        database: "redis",
        ai: "none",
      }),
    });
    assert.equal(stackRes.status, 200);
    const stackData = await stackRes.json();
    assert.ok(stackData.files["backend/main.go"], "Expected Go Gin backend, not clinic-box FastAPI");
    assert.equal(stackData.files["db/init.sql"], undefined, "Must not include clinic-box SQL overlay");
    assert.match(stackData.files["docker-compose.yml"], /redis:/);

    // 3. mode: "pack" applies brandName and contact to generated pack files
    const packRes = await fetch(`${baseUrl}/api/generate`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        mode: "pack",
        projectName: "sharma-clinic",
        pack: "clinic-box",
        brandName: "Sharma Care Hospital",
        contact: "+91-99112-23344",
      }),
    });
    assert.equal(packRes.status, 200);
    const packData = await packRes.json();
    assert.match(packData.files["frontend/index.html"], /Sharma Care Hospital/);
    assert.match(packData.files["frontend/index.html"], /\+91-99112-23344/);
    assert.match(packData.files["backend/main.py"], /Sharma Care Hospital/);
    assert.match(packData.files["backend/main.py"], /\+91-99112-23344/);

    // 4. Backward compatibility: pack without mode still generates the Business Pack
    const legacyPackRes = await fetch(`${baseUrl}/api/generate`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        pack: "clinic-box",
        brandName: "Legacy Clinic",
        contact: "+91-90000-12345",
      }),
    });
    assert.equal(legacyPackRes.status, 200);
    const legacyPackData = await legacyPackRes.json();
    assert.match(legacyPackData.files["frontend/index.html"], /Legacy Clinic/);
    assert.match(legacyPackData.files["frontend/index.html"], /\+91-90000-12345/);

    // 5. Invalid mode returns 400
    const invalidModeRes = await fetch(`${baseUrl}/api/generate`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        mode: "invalid-mode",
        frontend: "bootstrap",
      }),
    });
    assert.equal(invalidModeRes.status, 400);

    // 6. mode: "pack" without pack ID returns 400
    const missingPackRes = await fetch(`${baseUrl}/api/generate`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        mode: "pack",
        projectName: "no-pack",
      }),
    });
    assert.equal(missingPackRes.status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpOut, { recursive: true, force: true });
  }
});
