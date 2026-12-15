import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { runInteractiveWizard } from "../src/cli.js";
import { generateStackFiles } from "../src/generators.js";
import { BUSINESS_PACKS } from "../src/packs.js";
import { LOCAL_SCAN_CONTAINER_FILES, selectLocalScanContainerFiles } from "../src/scanner.js";
import { createStudioServer } from "../src/studio.js";

function extractCsrfToken(html) {
  const match = html.match(/<meta\s+name="csrf-token"\s+content="([^"]+)"/i);
  assert.ok(match, "Expected csrf-token meta tag in Studio HTML");
  return match[1];
}

async function startTestStudioServer(defaultOutDir, options = {}) {
  const server = createStudioServer(defaultOutDir, options);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const htmlRes = await fetch(`${baseUrl}/`);
  const html = await htmlRes.text();
  const csrfToken = extractCsrfToken(html);
  return { server, baseUrl, html, csrfToken };
}

test("Browser Studio serves self-hosted /studio.css with zero external script or stylesheet links", async () => {
  const tmpOut = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-css-test-"));
  const { server, baseUrl, html } = await startTestStudioServer(tmpOut);
  try {
    assert.ok(
      html.includes('<link rel="stylesheet" href="/studio.css" />'),
      "Studio HTML should link to local /studio.css"
    );
    assert.equal(
      /<script[^>]+src=["']https?:\/\//i.test(html),
      false,
      "Studio HTML must not load external http/https scripts"
    );
    assert.equal(
      /<link[^>]+href=["']https?:\/\//i.test(html),
      false,
      "Studio HTML must not load external http/https stylesheets"
    );
    assert.equal(html.includes("cdn.tailwindcss.com"), false);

    const cssRes = await fetch(`${baseUrl}/studio.css`);
    assert.equal(cssRes.status, 200);
    assert.match(cssRes.headers.get("content-type") || "", /^text\/css\b/i);
    assert.equal(cssRes.headers.get("x-content-type-options"), "nosniff");
    const css = await cssRes.text();
    assert.equal(/https?:\/\//i.test(css), false, "studio.css must not reference external URLs");
    assert.match(css, /:root\s*\{/, "studio.css should define dark theme CSS variables");
    assert.match(css, /\.hidden\s*\{\s*display:\s*none\s*!important;\s*\}/);
    assert.match(css, /@keyframes\s+spin\b/);
    assert.match(css, /\.animate-spin\b/);

    // Host header validation still applies to /studio.css
    const { port } = server.address();
    const badHostStatus = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port,
          path: "/studio.css",
          method: "GET",
          headers: { Host: "evil.example:9999" },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        }
      );
      req.on("error", reject);
      req.end();
    });
    assert.equal(badHostStatus, 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpOut, { recursive: true, force: true });
  }
});

test("selectLocalScanContainerFiles selects only container and migration files", () => {
  const fullFiles = {
    "docker-compose.yml": "services: {}",
    ".devcontainer/devcontainer.json": "{}",
    ".env.example": "PORT=3000",
    "db/migrate.sh": "#!/bin/sh",
    "db/migrations/001_initial.sql": "CREATE TABLE t (id INT);",
    "frontend/index.html": "<html></html>",
    "backend/main.py": "print('hi')",
    "README.md": "# App",
  };

  const subset = selectLocalScanContainerFiles(fullFiles);
  assert.deepEqual(Object.keys(subset), LOCAL_SCAN_CONTAINER_FILES);
  assert.equal(subset["frontend/index.html"], undefined);
  assert.equal(subset["backend/main.py"], undefined);
  assert.equal(subset["README.md"], undefined);

  const withoutDb = selectLocalScanContainerFiles({
    "docker-compose.yml": "services: {}",
    ".env.example": "PORT=3000",
    "README.md": "# App",
  });
  assert.deepEqual(Object.keys(withoutDb), ["docker-compose.yml", ".env.example"]);
});

test("POST /api/scan/write enforces security checks and writes local scan container subset in place with 409 conflict flow", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-scan-write-"));
  const defaultOutDir = path.join(tmpRoot, "studio-out");
  const localRepoDir = path.join(tmpRoot, "my-existing-repo");
  await fs.mkdir(defaultOutDir, { recursive: true });
  await fs.mkdir(localRepoDir, { recursive: true });
  await fs.writeFile(
    path.join(localRepoDir, "package.json"),
    JSON.stringify({ name: "my-existing-repo", dependencies: { express: "^4.18.0", pg: "^8.11.0" } }),
    "utf8"
  );

  const { server, baseUrl, csrfToken } = await startTestStudioServer(defaultOutDir);
  try {
    // Missing CSRF token rejected
    const noCsrf = await fetch(`${baseUrl}/api/scan/write`, {
      method: "POST",
      headers: {
        Origin: baseUrl,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ path: localRepoDir }),
    });
    assert.equal(noCsrf.status, 403);

    // Bad Content-Type rejected
    const badCt = await fetch(`${baseUrl}/api/scan/write`, {
      method: "POST",
      headers: {
        Origin: baseUrl,
        "Content-Type": "text/plain",
        "X-DevStack-CSRF": csrfToken,
      },
      body: JSON.stringify({ path: localRepoDir }),
    });
    assert.equal(badCt.status, 415);

    // Bad Origin rejected
    const badOrigin = await fetch(`${baseUrl}/api/scan/write`, {
      method: "POST",
      headers: {
        Origin: "http://evil.example",
        "Content-Type": "application/json",
        "X-DevStack-CSRF": csrfToken,
      },
      body: JSON.stringify({ path: localRepoDir }),
    });
    assert.equal(badOrigin.status, 403);

    // First local scan write succeeds and writes only container files directly into localRepoDir
    const writeRes = await fetch(`${baseUrl}/api/scan/write`, {
      method: "POST",
      headers: {
        Origin: baseUrl,
        "Content-Type": "application/json",
        "X-DevStack-CSRF": csrfToken,
      },
      body: JSON.stringify({ path: localRepoDir }),
    });
    assert.equal(writeRes.status, 200);
    const writeBody = await writeRes.json();
    assert.equal(writeBody.sourceType, "local");
    assert.equal(writeBody.writtenTo, await fs.realpath(localRepoDir));
    for (const rel of Object.keys(writeBody.files)) {
      assert.ok(LOCAL_SCAN_CONTAINER_FILES.includes(rel), `Unexpected file in local scan write: ${rel}`);
    }
    assert.ok(writeBody.files["docker-compose.yml"]);
    assert.ok(writeBody.files[".devcontainer/devcontainer.json"]);
    assert.ok(writeBody.files[".env.example"]);

    // Verify files exist in localRepoDir and NO scaffold was created under defaultOutDir
    const composeOnDisk = await fs.readFile(path.join(localRepoDir, "docker-compose.yml"), "utf8");
    assert.ok(composeOnDisk.includes("services:"));
    const outEntries = await fs.readdir(defaultOutDir);
    assert.deepEqual(outEntries, [], "Local scan write must not create a scaffold under defaultOutDir");
    const repoBackendExists = await fs
      .access(path.join(localRepoDir, "backend/server.js"))
      .then(() => true)
      .catch(() => false);
    assert.equal(repoBackendExists, false, "Local scan write must not write app boilerplate files");

    // Modify docker-compose.yml and re-write without force -> 409 with conflicts
    await fs.writeFile(path.join(localRepoDir, "docker-compose.yml"), "# custom compose\n", "utf8");
    const conflictRes = await fetch(`${baseUrl}/api/scan/write`, {
      method: "POST",
      headers: {
        Origin: baseUrl,
        "Content-Type": "application/json",
        "X-DevStack-CSRF": csrfToken,
      },
      body: JSON.stringify({ path: localRepoDir }),
    });
    assert.equal(conflictRes.status, 409);
    const conflictBody = await conflictRes.json();
    assert.equal(conflictBody.code, "DIR_NOT_EMPTY");
    assert.ok(conflictBody.conflicts.includes("docker-compose.yml"));
    assert.equal(
      await fs.readFile(path.join(localRepoDir, "docker-compose.yml"), "utf8"),
      "# custom compose\n"
    );

    // Re-write with force: true -> 200 and overwrites docker-compose.yml
    const forceRes = await fetch(`${baseUrl}/api/scan/write`, {
      method: "POST",
      headers: {
        Origin: baseUrl,
        "Content-Type": "application/json",
        "X-DevStack-CSRF": csrfToken,
      },
      body: JSON.stringify({ path: localRepoDir, force: true }),
    });
    assert.equal(forceRes.status, 200);
    const overwrittenCompose = await fs.readFile(path.join(localRepoDir, "docker-compose.yml"), "utf8");
    assert.ok(overwrittenCompose.includes("services:"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("POST /api/scan/write blocks symlinked target directories and symlinked files, and writes GitHub scans to defaultOutDir", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-scan-sym-"));
  const defaultOutDir = path.join(tmpRoot, "studio-out");
  const realRepo = path.join(tmpRoot, "real-repo");
  const symlinkRepo = path.join(tmpRoot, "symlink-repo");
  const outsideFile = path.join(tmpRoot, "outside.yml");
  await fs.mkdir(defaultOutDir, { recursive: true });
  await fs.mkdir(realRepo, { recursive: true });
  await fs.writeFile(path.join(realRepo, "package.json"), JSON.stringify({ dependencies: { express: "^4.18.0" } }));
  await fs.writeFile(outsideFile, "original-outside\n", "utf8");
  await fs.symlink(realRepo, symlinkRepo);

  const mockGithubFiles = generateStackFiles({
    projectName: "demo-gh-app",
    frontend: "tailwind",
    backend: "express",
    database: "none",
    ai: "none",
  });

  const { server, baseUrl, csrfToken } = await startTestStudioServer(defaultOutDir, {
    scanRepositoryFn: async (target) => {
      if (target === "owner/demo-gh-app") {
        return {
          sourceType: "github",
          repoUrl: "https://github.com/owner/demo-gh-app.git",
          path: "https://github.com/owner/demo-gh-app.git",
          detected: {
            projectName: "demo-gh-app",
            frontend: "tailwind",
            backend: "express",
            database: "none",
            ai: "none",
          },
          signals: ["package.json: Node HTTP framework"],
          existing: { hasDockerCompose: false, hasDevContainer: false, hasEnvExample: false },
          possibilities: [],
          generatedFiles: mockGithubFiles,
        };
      }
      return {
        sourceType: "local",
        path: path.resolve(target),
        detected: {
          projectName: "real-repo",
          frontend: "none",
          backend: "express",
          database: "none",
          ai: "none",
        },
        signals: [],
        existing: { hasDockerCompose: false, hasDevContainer: false, hasEnvExample: false },
        possibilities: [],
        generatedFiles: mockGithubFiles,
      };
    },
  });

  try {
    // 1. Reject symlinked repository directory
    const symDirRes = await fetch(`${baseUrl}/api/scan/write`, {
      method: "POST",
      headers: {
        Origin: baseUrl,
        "Content-Type": "application/json",
        "X-DevStack-CSRF": csrfToken,
      },
      body: JSON.stringify({ path: symlinkRepo }),
    });
    assert.equal(symDirRes.status, 400);

    // 2. Reject symlinked file inside repository pointing outside
    await fs.symlink(outsideFile, path.join(realRepo, "docker-compose.yml"));
    const symFileRes = await fetch(`${baseUrl}/api/scan/write`, {
      method: "POST",
      headers: {
        Origin: baseUrl,
        "Content-Type": "application/json",
        "X-DevStack-CSRF": csrfToken,
      },
      body: JSON.stringify({ path: realRepo, force: true }),
    });
    assert.equal(symFileRes.status, 400);
    assert.equal(await fs.readFile(outsideFile, "utf8"), "original-outside\n");

    // 3. GitHub scan writes full bundle into defaultOutDir/<projectName>
    const ghRes = await fetch(`${baseUrl}/api/scan/write`, {
      method: "POST",
      headers: {
        Origin: baseUrl,
        "Content-Type": "application/json",
        "X-DevStack-CSRF": csrfToken,
      },
      body: JSON.stringify({ path: "owner/demo-gh-app" }),
    });
    assert.equal(ghRes.status, 200);
    const ghBody = await ghRes.json();
    assert.equal(ghBody.sourceType, "github");
    assert.equal(ghBody.writtenTo, path.join(await fs.realpath(defaultOutDir), "demo-gh-app"));
    assert.ok(ghBody.files["README.md"]);
    assert.ok(ghBody.files["docker-compose.yml"]);
    const readmeOnDisk = await fs.readFile(path.join(defaultOutDir, "demo-gh-app", "README.md"), "utf8");
    assert.ok(readmeOnDisk.length > 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("runInteractiveWizard supports Business Packs, host port overrides, and pure English prompts", async () => {
  async function runWizardWithAnswers(answers, baseArgs = {}) {
    const inputStream = new PassThrough();
    const outputStream = new PassThrough();
    let captured = "";
    outputStream.on("data", (chunk) => {
      captured += chunk.toString("utf8");
    });

    const promise = runInteractiveWizard(baseArgs, { input: inputStream, output: outputStream });
    inputStream.end(answers.join("\n") + "\n");
    const result = await promise;
    return { result, output: captured };
  }

  // 1. Business Pack mode with custom brand, contact, and port overrides
  const packKeys = Object.keys(BUSINESS_PACKS);
  const clinicIndex = packKeys.indexOf("clinic-box") + 1;
  const { result: packResult, output: packOutput } = await runWizardWithAnswers([
    "sharma-clinic", // project name
    "3", // Business Pack mode
    String(clinicIndex), // clinic-box
    "Sharma Health Clinic", // brand name
    "+91-99999-12345", // contact
    "y", // override ports
    "3100", // frontend port
    "8100", // backend port
    "5544", // database port
    "11555", // ai port
  ]);

  assert.equal(packResult.mode, "pack");
  assert.equal(packResult.packId, "clinic-box");
  assert.equal(packResult.projectName, "sharma-clinic");
  assert.equal(packResult.brandName, "Sharma Health Clinic");
  assert.equal(packResult.contact, "+91-99999-12345");
  assert.deepEqual(packResult.ports, {
    frontend: 3100,
    backend: 8100,
    database: 5544,
    ai: 11555,
  });

  // Verify all BUSINESS_PACKS are listed in the wizard prompt
  for (const packId of packKeys) {
    assert.ok(packOutput.includes(packId), `Expected wizard output to list Business Pack ${packId}`);
  }

  // Verify no Hinglish strings remain in wizard prompts
  for (const hinglishWord of ["Chunein", "chunein", "Apna", "apna", "likhein", "khud", "chunega"]) {
    assert.equal(
      packOutput.includes(hinglishWord),
      false,
      `Wizard output should not contain Hinglish word "${hinglishWord}"`
    );
  }

  // 2. Custom Stack mode with invalid port retry and partial port override
  const { result: customResult } = await runWizardWithAnswers([
    "custom-demo", // project name
    "1", // Custom Stack
    "3", // tailwind
    "3", // fastapi
    "1", // none database
    "1", // none ai
    "y", // override ports
    "99999", // invalid port (should re-prompt)
    "3200", // valid frontend port
    "", // keep default backend port
  ]);

  assert.equal(customResult.mode, "stack");
  assert.equal(customResult.projectName, "custom-demo");
  assert.equal(customResult.frontend, "tailwind");
  assert.equal(customResult.backend, "fastapi");
  assert.equal(customResult.database, "none");
  assert.equal(customResult.ai, "none");
  assert.deepEqual(customResult.ports, { frontend: 3200 });
});

test("CLI interactive wizard generates Business Pack files with custom brand, contact, and port overrides", async () => {
  const tmpOut = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-wizard-cli-"));
  try {
    const cliPath = path.resolve("bin/devstack.js");
    const child = spawn(process.execPath, [cliPath, "--out", tmpOut], {
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString("utf8");
    });

    // Pick dukaan-box (index 2), custom brand, contact, and custom frontend/backend ports
    const answers = [
      "metro-mart",
      "3", // Business Pack
      "2", // dukaan-box
      "Metro Mart Retail",
      "+1-555-0102",
      "y",
      "3300", // frontend port
      "5300", // backend port
      "", // default db port
    ];
    child.stdin.end(answers.join("\n") + "\n");

    const exitCode = await new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("close", resolve);
    });

    assert.equal(exitCode, 0, `Expected exit 0, got ${exitCode}. stderr: ${stderr}`);
    assert.ok(stdout.includes('Created Business Pack "dukaan-box"'));

    const projectDir = path.join(tmpOut, "metro-mart");
    const compose = await fs.readFile(path.join(projectDir, "docker-compose.yml"), "utf8");
    const envExample = await fs.readFile(path.join(projectDir, ".env.example"), "utf8");
    const indexHtml = await fs.readFile(path.join(projectDir, "frontend/index.html"), "utf8");

    assert.ok(compose.includes("FRONTEND_PORT:-3300"));
    assert.ok(compose.includes("BACKEND_PORT:-5300"));
    assert.ok(envExample.includes("FRONTEND_PORT=3300"));
    assert.ok(envExample.includes("BACKEND_PORT=5300"));
    assert.ok(indexHtml.includes("Metro Mart Retail"));
    assert.ok(indexHtml.includes("+1-555-0102"));
  } finally {
    await fs.rm(tmpOut, { recursive: true, force: true });
  }
});
