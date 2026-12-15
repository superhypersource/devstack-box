import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { runPreflightChecks } from "../src/preflight.js";
import { createStudioServer } from "../src/studio.js";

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
