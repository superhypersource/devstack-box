import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import {
  DEFAULT_PROTOCOL_VERSION,
  DEVSTACK_MCP_TOOLS,
  handleMcpMessage,
  startMcpStdioServer,
} from "../src/mcp.js";

test("devstack-box MCP initialize declares 2025-03-26 with tools and logging capabilities", async () => {
  assert.equal(DEFAULT_PROTOCOL_VERSION, "2025-03-26");
  const initRes = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize" });
  assert.equal(initRes.result.protocolVersion, "2025-03-26");
  assert.ok(initRes.result.capabilities.tools);
  assert.ok(initRes.result.capabilities.logging);

  const logRes = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 2,
    method: "logging/setLevel",
    params: { level: "info" },
  });
  assert.deepEqual(logRes, { jsonrpc: "2.0", id: 2, result: {} });
});

test("devstack-box exposes devstack_preflight and emits notifications/progress", async () => {
  assert.ok(DEVSTACK_MCP_TOOLS.some((tool) => tool.name === "devstack_preflight"));

  const notifications = [];
  const res = await handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: {
        name: "devstack_preflight",
        arguments: { ports: [{ service: "api", port: 5000 }] },
        _meta: { progressToken: "preflight-1" },
      },
    },
    {
      sendNotification: (frame) => notifications.push(frame),
      preflightFn: async (opts) => ({
        ok: true,
        docker: { name: "docker", ok: true, detail: "Docker 27.0" },
        compose: { name: "compose", ok: true, detail: "Compose v2" },
        composeConfig: null,
        checks: [
          { name: "docker", ok: true, detail: "Docker 27.0" },
          { name: "compose", ok: true, detail: "Compose v2" },
        ],
        ports: opts.ports.map((p) => ({ ...p, available: true })),
        summary: "All preflight checks passed.",
      }),
    }
  );

  assert.equal(res.result.isError, false);
  const parsed = JSON.parse(res.result.content[0].text);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.ports[0].port, 5000);
  assert.ok(
    notifications.filter(
      (n) => n.method === "notifications/progress" && n.params.progressToken === "preflight-1"
    ).length >= 2
  );
});

test("devstack-box stdio server processes notifications/cancelled without blocking on in-flight tools/call", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let raw = "";
  output.setEncoding("utf8");
  output.on("data", (chunk) => {
    raw += chunk;
  });

  let aborted = false;
  let markStarted;
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });
  const serverDone = startMcpStdioServer({
    input,
    output,
    preflightFn: ({ signal }) =>
      new Promise((_resolve, reject) => {
        markStarted();
        const onAbort = () => {
          aborted = true;
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        };
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener("abort", onAbort, { once: true });
      }),
  });

  input.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 77,
      method: "tools/call",
      params: { name: "devstack_preflight", arguments: {} },
    })}\n`
  );
  await started;
  // Send cancellation while devstack_preflight is actively in-flight
  input.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 77, reason: "timeout" },
    })}\n`
  );
  input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 78, method: "ping" })}\n`);
  input.end();

  await serverDone;

  const frames = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));

  assert.equal(aborted, true, "Expected in-flight preflight handler to be aborted");
  assert.equal(frames.find((f) => f.id === 77), undefined);
  assert.deepEqual(frames.find((f) => f.id === 78)?.result, {});
});

test("devstack-box parses _meta.mesh and enforces deadlineMs", async () => {
  let invoked = false;
  const expiredRes = await handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 90,
      method: "tools/call",
      params: {
        name: "devstack_preflight",
        arguments: {},
        _meta: {
          mesh: {
            traceId: "trace-expired-1",
            hopCount: 1,
            maxHops: 12,
            depth: 1,
            maxDepth: 4,
            deadlineMs: Date.now() - 1000,
            visitedEdges: ["super-cli:super_mesh_run"],
          },
        },
      },
    },
    {
      preflightFn: async () => {
        invoked = true;
        return { ok: true };
      },
    }
  );
  assert.equal(invoked, false, "Tool should not execute when _meta.mesh.deadlineMs is already expired");
  assert.equal(expiredRes.result.isError, true);
  const expiredPayload = JSON.parse(expiredRes.result.content[0].text);
  assert.equal(expiredPayload.code, "DEADLINE_EXCEEDED");
  assert.equal(expiredPayload.traceId, "trace-expired-1");

  let abortedByDeadline = false;
  const activeRes = await handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 91,
      method: "tools/call",
      params: {
        name: "devstack_preflight",
        arguments: {},
        _meta: {
          mesh: {
            traceId: "trace-active-1",
            hopCount: 1,
            maxHops: 12,
            depth: 1,
            maxDepth: 4,
            deadlineMs: Date.now() + 40,
            visitedEdges: ["super-cli:super_mesh_run"],
          },
        },
      },
    },
    {
      preflightFn: ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () => {
              abortedByDeadline = true;
              const err = new Error("Deadline exceeded");
              err.name = "AbortError";
              reject(err);
            },
            { once: true }
          );
        }),
    }
  );
  assert.equal(abortedByDeadline, true, "Expected in-flight handler to abort when deadlineMs expires");
  assert.equal(activeRes.result.isError, true);
  const activePayload = JSON.parse(activeRes.result.content[0].text);
  assert.equal(activePayload.code, "DEADLINE_EXCEEDED");
  assert.equal(activePayload.traceId, "trace-active-1");
});
