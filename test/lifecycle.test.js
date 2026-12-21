import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import { createStudioServer } from "../src/studio.js";
import { startMcpStdioServer } from "../src/mcp.js";

const CLI_PATH = path.resolve("bin/devstack.js");

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function httpGet(port, urlPath, { agent, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: urlPath,
        method: "GET",
        agent,
        headers,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => {
          resolve({ status: res.statusCode, headers: res.headers, body });
        });
      }
    );
    req.on("error", reject);
    req.end();
  });
}

test("Studio GET /health reports 200 when ready, 503 when draining, and preserves Host validation", async () => {
  const tmpOut = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-health-"));
  let draining = false;
  const server = createStudioServer(tmpOut, { isDraining: () => draining });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const okRes = await httpGet(port, "/health");
    assert.equal(okRes.status, 200);
    const okBody = JSON.parse(okRes.body);
    assert.equal(okBody.status, "ok");
    assert.equal(okBody.ready, true);
    assert.equal(okBody.draining, false);

    draining = true;
    const drainRes = await httpGet(port, "/health");
    assert.equal(drainRes.status, 503);
    assert.equal(drainRes.headers.connection, "close");
    const drainBody = JSON.parse(drainRes.body);
    assert.equal(drainBody.status, "draining");
    assert.equal(drainBody.ready, false);
    assert.equal(drainBody.draining, true);

    const badHost = await httpGet(port, "/health", {
      headers: { Host: `evil.example:${port}` },
    });
    assert.equal(badHost.status, 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpOut, { recursive: true, force: true });
  }
});

test("Studio CLI exits cleanly on SIGTERM under keep-alive traffic and reports EADDRINUSE clearly", async () => {
  const port = await getFreePort();

  // 1. EADDRINUSE check
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(port, "127.0.0.1", resolve));
  try {
    const bindFail = await new Promise((resolve) => {
      const child = spawn(process.execPath, [CLI_PATH, "--ui", "--port", String(port)], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stderr = "";
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      child.on("exit", (code) => resolve({ code, stderr }));
    });
    assert.notEqual(bindFail.code, 0);
    assert.match(bindFail.stderr, /EADDRINUSE/i);
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }

  // 2. Live SIGTERM with keep-alive connection
  const child = spawn(process.execPath, [CLI_PATH, "--ui", "--port", String(port)], {
    env: {
      ...process.env,
      DEVSTACK_SHUTDOWN_TIMEOUT_MS: "500",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Studio failed to start")), 5000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.includes("DevStack Studio running at")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Studio exited early with code ${code}`));
    });
  });

  const keepAliveAgent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  try {
    const health = await httpGet(port, "/health", {
      agent: keepAliveAgent,
      headers: { Connection: "keep-alive" },
    });
    assert.equal(health.status, 200);

    const started = Date.now();
    const exitPromise = new Promise((resolve) => {
      child.once("exit", (code, signal) => resolve({ code, signal }));
    });

    child.kill("SIGTERM");
    const { code, signal } = await exitPromise;
    const elapsed = Date.now() - started;

    if (process.platform !== "win32") {
      // Windows lacks POSIX SIGTERM delivery: child.kill("SIGTERM") terminates
      // the process forcefully, so graceful drain is asserted on POSIX only.
      assert.equal(signal, null);
      assert.equal(code, 0);
    }
    assert.ok(elapsed < 2000, `Expected bounded exit, took ${elapsed}ms`);
  } finally {
    keepAliveAgent.destroy();
    if (child.exitCode === null) {
      child.kill("SIGKILL");
    }
  }
});

test("MCP stdio server responds to ping and exits cleanly on SIGTERM without polluting stdout", async () => {
  const child = spawn(process.execPath, [CLI_PATH, "--mcp"], {
    env: {
      ...process.env,
      DEVSTACK_SHUTDOWN_TIMEOUT_MS: "500",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });

  try {
    const pingResponse = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for ping response")), 5000);
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
        const lines = stdout.split(/\r?\n/).filter((l) => l.trim().length > 0);
        if (lines.length > 0) {
          clearTimeout(timer);
          resolve(JSON.parse(lines[0]));
        }
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: "ping-1", method: "ping" })}\n`);
    });

    assert.equal(pingResponse.jsonrpc, "2.0");
    assert.equal(pingResponse.id, "ping-1");
    assert.deepEqual(pingResponse.result, {});

    const started = Date.now();
    const exitPromise = new Promise((resolve) => {
      child.once("exit", (code, signal) => resolve({ code, signal }));
    });

    child.kill("SIGTERM");
    const { code, signal } = await exitPromise;
    const elapsed = Date.now() - started;

    if (process.platform !== "win32") {
      assert.equal(signal, null);
      assert.equal(code, 0);
      assert.match(stderr, /Received SIGTERM/);
    }
    assert.ok(elapsed < 2000, `Expected bounded MCP shutdown, took ${elapsed}ms`);

    // Every non-empty line on stdout must be valid JSON-RPC.
    for (const line of stdout.split(/\r?\n/).filter((l) => l.trim().length > 0)) {
      const parsed = JSON.parse(line);
      assert.equal(parsed.jsonrpc, "2.0");
    }
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGKILL");
    }
  }
});

test("MCP stdio server bounds stalled requests with per-request timeout and handles handler errors cleanly", async () => {
  // 1. Stalled handler hits per-request timeout instead of hanging indefinitely
  const input1 = new PassThrough();
  const stdoutChunks1 = [];
  const stderrChunks1 = [];

  const serverPromise1 = startMcpStdioServer({
    input: input1,
    output: {
      write(chunk) {
        stdoutChunks1.push(String(chunk));
        return true;
      },
    },
    stderr: {
      write(chunk) {
        stderrChunks1.push(String(chunk));
        return true;
      },
    },
    registerSignals: false,
    requestTimeoutMs: 80,
    handleMessage: () => new Promise(() => {}),
  });

  const started1 = Date.now();
  input1.write(`${JSON.stringify({ jsonrpc: "2.0", id: 42, method: "tools/list" })}\n`);
  input1.end();
  await serverPromise1;
  const elapsed1 = Date.now() - started1;

  assert.ok(elapsed1 < 1500, `Expected timeout exit, took ${elapsed1}ms`);
  assert.match(stderrChunks1.join(""), /timed out after 80ms/i);
  const reply1 = JSON.parse(stdoutChunks1.join("").trim());
  assert.equal(reply1.jsonrpc, "2.0");
  assert.equal(reply1.id, 42);
  assert.equal(reply1.error.code, -32603);

  // 2. Handler exception returns JSON-RPC -32603 error and logs to stderr
  const input2 = new PassThrough();
  const stdoutChunks2 = [];
  const stderrChunks2 = [];

  const serverPromise2 = startMcpStdioServer({
    input: input2,
    output: {
      write(chunk) {
        stdoutChunks2.push(String(chunk));
        return true;
      },
    },
    stderr: {
      write(chunk) {
        stderrChunks2.push(String(chunk));
        return true;
      },
    },
    registerSignals: false,
    requestTimeoutMs: 5000,
    handleMessage: async () => {
      throw new Error("simulated handler failure");
    },
  });

  input2.write(`${JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/list" })}\n`);
  input2.end();
  await serverPromise2;

  assert.match(stderrChunks2.join(""), /simulated handler failure/i);
  const reply2 = JSON.parse(stdoutChunks2.join("").trim());
  assert.equal(reply2.jsonrpc, "2.0");
  assert.equal(reply2.id, 99);
  assert.equal(reply2.error.code, -32603);
  assert.match(reply2.error.message, /simulated handler failure/i);
});
