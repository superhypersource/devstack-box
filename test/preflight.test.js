import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { parseArgs } from "../src/cli.js";
import { generateStackFiles } from "../src/generators.js";
import {
  checkComposeConfig,
  checkPortAvailability,
  extractComposePorts,
  formatPreflightReport,
  runPreflightChecks,
} from "../src/preflight.js";
import { CLI_PATH, runCli } from "./helpers/subprocess.js";

const execFileAsync = promisify(execFile);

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
  const doctorRes = await runCli(["--doctor"]);
  assert.equal(doctorRes.signal, null, doctorRes.formatDiagnostics());
  assert.ok(
    doctorRes.code === 0 || doctorRes.code === 1,
    `Expected --doctor exit code 0 or 1, got ${doctorRes.code}\n${doctorRes.formatDiagnostics()}`
  );
  assert.match(doctorRes.stdout, /DevStack Preflight Doctor/, doctorRes.formatDiagnostics());
  assert.match(doctorRes.stdout, /Docker daemon:/, doctorRes.formatDiagnostics());
  assert.match(doctorRes.stdout, /Docker Compose CLI:/, doctorRes.formatDiagnostics());
  assert.match(doctorRes.stdout, /Port Availability:/, doctorRes.formatDiagnostics());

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
