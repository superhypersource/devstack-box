import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

import { PRESETS, STACK_OPTIONS } from "../src/catalog.js";
import { handleMcpMessage } from "../src/mcp.js";
import { CLI_PATH } from "./helpers/subprocess.js";

test("devstack-box MCP server handles initialize, ping, notifications, errors, tools/list, and tools/call", async () => {
  const initRes = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize" });
  assert.equal(initRes.result.protocolVersion, "2025-03-26");
  assert.equal(initRes.result.serverInfo.name, "devstack-box");
  assert.ok(initRes.result.capabilities.logging, "initialize advertises logging capability");

  const setLevelRes = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 11,
    method: "logging/setLevel",
    params: { level: "info" },
  });
  assert.deepEqual(setLevelRes, { jsonrpc: "2.0", id: 11, result: {} });
  const badLevelRes = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 12,
    method: "logging/setLevel",
    params: { level: "loud" },
  });
  assert.equal(badLevelRes.error.code, -32602);

  const progressEvents = [];
  const progressCallRes = await handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 13,
      method: "tools/call",
      params: {
        name: "devstack_plan_idea",
        arguments: { idea: "Offline Hindi clinic doctor AI" },
        _meta: { progressToken: "tok-1" },
      },
    },
    { emitProgress: (p) => progressEvents.push(p) }
  );
  assert.equal(progressCallRes.result.isError, false);
  assert.equal(progressEvents.length, 2);
  assert.equal(progressEvents[0].progressToken, "tok-1");
  assert.equal(progressEvents[1].progress, 2);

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
