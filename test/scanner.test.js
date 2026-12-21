import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { generateStackFiles } from "../src/generators.js";
import { parseGitHubRepo, resolveGitHubCloneUrl, scanRepository } from "../src/scanner.js";
import { CLI_PATH } from "./helpers/subprocess.js";

const execFileAsync = promisify(execFile);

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

  const result = await scanRepository("acme/web-stack", {
    fetchFn: mockFetch,
    githubToken: "test-token-123",
    mkdtempFn: async (...args) => {
      mkdtempCalled = true;
      return fs.mkdtemp(...args);
    },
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
