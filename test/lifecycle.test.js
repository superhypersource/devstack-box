import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import { createStudioServer } from "../src/studio.js";
import { startMcpStdioServer } from "../src/mcp.js";
import { runCli, spawnCli } from "./helpers/subprocess.js";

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
  // 1. EADDRINUSE check using an OS-assigned blocker socket (no TOCTOU port probe)
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  const blockedPort = blocker.address().port;
  try {
    const bindFail = await runCli(["--ui", "--port", String(blockedPort)]);
    assert.equal(bindFail.signal, null, bindFail.formatDiagnostics());
    assert.notEqual(bindFail.code, 0, bindFail.formatDiagnostics());
    assert.match(bindFail.stderr, /EADDRINUSE/i, bindFail.formatDiagnostics());
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }

  // 2. Live SIGTERM with keep-alive connection using --port 0
  const studio = spawnCli(["--ui", "--port", "0"], {
    env: {
      ...process.env,
      DEVSTACK_SHUTDOWN_TIMEOUT_MS: "500",
    },
  });

  const keepAliveAgent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  try {
    const match = await studio.waitForStdout(/DevStack Studio running at http:\/\/127\.0\.0\.1:(\d+)/, {
      timeoutMs: 10_000,
      description: "Studio startup banner",
    });
    const boundPort = Number(match[1]);
    assert.ok(Number.isInteger(boundPort) && boundPort > 0, `Expected ephemeral port > 0, got ${boundPort}`);

    const health = await httpGet(boundPort, "/health", {
      agent: keepAliveAgent,
      headers: { Connection: "keep-alive" },
    });
    assert.equal(health.status, 200);

    const started = Date.now();
    studio.kill("SIGTERM");
    const exitResult = await studio.exitPromise;
    const elapsed = Date.now() - started;

    assert.equal(exitResult.signal, null, exitResult.formatDiagnostics());
    assert.equal(exitResult.code, 0, exitResult.formatDiagnostics());
    assert.match(exitResult.stderr, /Received SIGTERM/, exitResult.formatDiagnostics());
    assert.ok(
      elapsed < 10_000,
      `Expected bounded exit under load, took ${elapsed}ms\n${exitResult.formatDiagnostics()}`
    );
  } finally {
    keepAliveAgent.destroy();
    studio.cleanup();
  }
});

test("MCP stdio server responds to ping and exits cleanly on SIGTERM without polluting stdout", async () => {
  const mcp = spawnCli(["--mcp"], {
    env: {
      ...process.env,
      DEVSTACK_SHUTDOWN_TIMEOUT_MS: "500",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  try {
    mcp.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: "ping-1", method: "ping" })}\n`);
    const pingResponse = await mcp.waitForStdout(
      (current) => {
        const lines = current.split(/\r?\n/).filter((l) => l.trim().length > 0);
        return lines.length > 0 ? JSON.parse(lines[0]) : null;
      },
      {
        timeoutMs: 10_000,
        description: "MCP ping response",
      }
    );

    assert.equal(pingResponse.jsonrpc, "2.0");
    assert.equal(pingResponse.id, "ping-1");
    assert.deepEqual(pingResponse.result, {});

    const started = Date.now();
    mcp.kill("SIGTERM");
    const exitResult = await mcp.exitPromise;
    const elapsed = Date.now() - started;

    assert.equal(exitResult.signal, null, exitResult.formatDiagnostics());
    assert.equal(exitResult.code, 0, exitResult.formatDiagnostics());
    assert.match(exitResult.stderr, /Received SIGTERM/, exitResult.formatDiagnostics());
    assert.ok(
      elapsed < 10_000,
      `Expected bounded MCP shutdown under load, took ${elapsed}ms\n${exitResult.formatDiagnostics()}`
    );

    // Every non-empty line on stdout must be valid JSON-RPC.
    for (const line of exitResult.stdout.split(/\r?\n/).filter((l) => l.trim().length > 0)) {
      const parsed = JSON.parse(line);
      assert.equal(parsed.jsonrpc, "2.0");
    }
  } finally {
    mcp.cleanup();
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

  assert.match(stderrChunks1.join(""), /timed out after 80ms/i);
  const reply1 = JSON.parse(stdoutChunks1.join("").trim());
  assert.equal(reply1.jsonrpc, "2.0");
  assert.equal(reply1.id, 42);
  assert.equal(reply1.error.code, -32603);
  assert.match(reply1.error.message, /timed out/i);
  assert.ok(elapsed1 < 10_000, `Expected timeout exit under load, took ${elapsed1}ms`);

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
