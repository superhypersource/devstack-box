import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { PRESETS } from "../src/catalog.js";
import { generateStackFiles } from "../src/generators.js";
import { parseArgs } from "../src/cli.js";
import { planStackFromIdea } from "../src/planner.js";
import { parseGitHubRepo, resolveGitHubCloneUrl, scanRepository } from "../src/scanner.js";
import { createStudioServer } from "../src/studio.js";
import { generateBusinessPackFiles } from "../src/packs.js";
import { handleMcpMessage } from "../src/mcp.js";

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
  assert.ok(files["frontend/index.html"].includes("bootstrap@5.3.3"));
  assert.ok(files["backend/Dockerfile"]);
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
  assert.match(compose, /depends_on:\s*\n\s*- postgres\s*\n\s*- ollama/);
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
    const html = await htmlRes.text();
    assert.match(html, /DevStack Studio/);

    const catalogRes = await fetch(`${baseUrl}/api/catalog`);
    const catalog = await catalogRes.json();
    assert.ok(catalog.presets["universal-ai"]);

    const planRes = await fetch(`${baseUrl}/api/plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idea: "Offline Hindi doctor advisor AI" }),
    });
    const plan = await planRes.json();
    assert.equal(plan.ai, "ollama");

    const genRes = await fetch(`${baseUrl}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectName: "studio-app",
        frontend: "bootstrap",
        backend: "express",
        database: "postgres",
        ai: "none",
        writeToDisk: true,
      }),
    });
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
  assert.match(clinic["db/init.sql"], /CREATE TABLE IF NOT EXISTS appointments/);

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

test("devstack-box MCP server handles initialize, tools/list, and tools/call", async () => {
  const initRes = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize" });
  assert.equal(initRes.result.serverInfo.name, "devstack-box");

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

test("scanRepository fetches GitHub metadata and 11 manifests over HTTP without cloning or creating temp dirs", async () => {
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
    assert.equal(requests.length, 12, "expected 1 metadata request + 9 GET + 2 HEAD manifest requests");

    const metaReq = requests[0];
    assert.equal(metaReq.url, "https://api.github.com/repos/acme/web-stack");
    assert.equal(metaReq.method, "GET");
    assert.equal(metaReq.headers.Authorization, "Bearer test-token-123");
    assert.ok(metaReq.signal instanceof AbortSignal);

    const getReqs = requests.slice(1).filter((r) => r.method === "GET");
    const headReqs = requests.slice(1).filter((r) => r.method === "HEAD");
    assert.equal(getReqs.length, 9);
    assert.equal(headReqs.length, 2);
    assert.deepEqual(
      headReqs.map((r) => r.url).sort(),
      [
        "https://raw.githubusercontent.com/acme/web-stack/main/.devcontainer/devcontainer.json",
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
    assert.deepEqual(result.existing, { hasDockerCompose: true, hasDevContainer: false });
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
