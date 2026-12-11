import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { STACK_OPTIONS } from "./catalog.js";
import { generateStackFiles } from "./generators.js";
import {
  DEFAULT_MCP_REQUEST_TIMEOUT_MS,
  createMcpLifecycle,
  resolvePositiveTimeoutMs,
} from "./lifecycle.js";
import { BUSINESS_PACKS, generateBusinessPackFiles } from "./packs.js";
import { planStackFromIdea } from "./planner.js";
import { scanRepository } from "./scanner.js";

const DEFAULT_PROTOCOL_VERSION = "2024-11-05";

export const DEVSTACK_MCP_TOOLS = [
  {
    name: "devstack_plan_idea",
    description:
      "Translate a natural-language app idea (English or Hinglish) into a modular Frontend/Backend/DB/AI container stack.",
    inputSchema: {
      type: "object",
      properties: {
        idea: { type: "string", description: "App or business idea description." },
        projectName: { type: "string", description: "Optional target project folder name." },
      },
      required: ["idea"],
      additionalProperties: false,
    },
  },
  {
    name: "devstack_scan_repo",
    description:
      "Scan a local folder or GitHub repo (owner/repo or URL), detect stack, and return Possibility Engine suggestions + container files.",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", description: "Local folder path, owner/repo, or GitHub URL." },
      },
      required: ["target"],
      additionalProperties: false,
    },
  },
  {
    name: "devstack_generate_stack",
    description:
      "Generate Dockerfile, docker-compose.yml, .devcontainer/devcontainer.json, and starter code for a custom stack.",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string" },
        frontend: {
          type: "string",
          enum: STACK_OPTIONS.frontend.map((o) => o.id),
        },
        backend: {
          type: "string",
          enum: STACK_OPTIONS.backend.map((o) => o.id),
        },
        database: {
          type: "string",
          enum: STACK_OPTIONS.database.map((o) => o.id),
        },
        ai: {
          type: "string",
          enum: STACK_OPTIONS.ai.map((o) => o.id),
        },
        ports: {
          type: "object",
          properties: {
            frontend: { type: "integer", minimum: 1, maximum: 65535 },
            backend: { type: "integer", minimum: 1, maximum: 65535 },
            database: { type: "integer", minimum: 1, maximum: 65535 },
            ai: { type: "integer", minimum: 1, maximum: 65535 },
          },
          additionalProperties: false,
        },
      },
      required: ["projectName"],
      additionalProperties: false,
    },
  },
  {
    name: "devstack_generate_pack",
    description:
      "Generate a white-labeled Business-in-a-Box container stack (clinic-box, dukaan-box, coaching-box).",
    inputSchema: {
      type: "object",
      properties: {
        packId: {
          type: "string",
          enum: Object.keys(BUSINESS_PACKS),
          description: "clinic-box | dukaan-box | coaching-box",
        },
        projectName: { type: "string" },
        brandName: { type: "string" },
        contact: { type: "string" },
        ports: {
          type: "object",
          properties: {
            frontend: { type: "integer", minimum: 1, maximum: 65535 },
            backend: { type: "integer", minimum: 1, maximum: 65535 },
            database: { type: "integer", minimum: 1, maximum: 65535 },
            ai: { type: "integer", minimum: 1, maximum: 65535 },
          },
          additionalProperties: false,
        },
      },
      required: ["packId"],
      additionalProperties: false,
    },
  },
];

const TOOL_MAP = new Map(DEVSTACK_MCP_TOOLS.map((tool) => [tool.name, tool]));
const schemaValidator = new AjvJsonSchemaValidator();
const toolValidators = new Map(
  DEVSTACK_MCP_TOOLS.map((tool) => [tool.name, schemaValidator.getValidator(tool.inputSchema)])
);

function err(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function isValidRequestId(value) {
  return typeof value === "string" || (typeof value === "number" && Number.isInteger(value));
}

function normalizeFrame(raw) {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { kind: "error", response: err(null, ErrorCode.InvalidRequest, "Invalid Request") };
  }

  const hasId = Object.prototype.hasOwnProperty.call(raw, "id");
  if (raw.jsonrpc !== "2.0" || typeof raw.method !== "string") {
    const id = isValidRequestId(raw.id) ? raw.id : null;
    return { kind: "error", response: err(id, ErrorCode.InvalidRequest, "Invalid JSON-RPC 2.0 request") };
  }

  if (hasId && !isValidRequestId(raw.id)) {
    return { kind: "error", response: err(null, ErrorCode.InvalidRequest, "Invalid JSON-RPC 2.0 request id") };
  }

  const normalized = {
    jsonrpc: "2.0",
    method: raw.method,
  };
  if (hasId) {
    normalized.id = raw.id;
  }

  if (raw.method === "initialize" && (raw.params === undefined || raw.params === null)) {
    normalized.params = {
      protocolVersion: DEFAULT_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "mcp-client", version: "0.0.0" },
    };
  } else if (raw.params !== undefined) {
    normalized.params = raw.params;
  }

  if (!hasId) {
    return { kind: "notification", message: normalized };
  }

  return { kind: "request", id: raw.id, message: normalized };
}

async function executeMcpTool(name, args) {
  switch (name) {
    case "devstack_plan_idea":
      return planStackFromIdea(args.idea, args.projectName);
    case "devstack_scan_repo": {
      const scan = await scanRepository(args.target);
      return {
        sourceType: scan.sourceType,
        detected: scan.detected,
        signals: scan.signals,
        possibilities: scan.possibilities,
        fileCount: Object.keys(scan.generatedFiles).length,
        generatedFiles: scan.generatedFiles,
      };
    }
    case "devstack_generate_stack": {
      const files = generateStackFiles(args);
      return { files: Object.keys(files), generatedFiles: files };
    }
    case "devstack_generate_pack": {
      const files = generateBusinessPackFiles(args);
      return { files: Object.keys(files), generatedFiles: files };
    }
    default:
      throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${name}`);
  }
}

export function createMcpServer() {
  const server = new Server(
    { name: "devstack-box", version: "1.0.0" },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: DEVSTACK_MCP_TOOLS,
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const toolName = request.params.name;
    if (!TOOL_MAP.has(toolName)) {
      throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${String(toolName)}`);
    }

    const rawArgs = request.params.arguments;
    if (
      rawArgs !== undefined &&
      (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs))
    ) {
      throw new McpError(ErrorCode.InvalidParams, `Invalid arguments for ${toolName}: expected an object`);
    }

    const toolArgs = rawArgs ?? {};
    const validator = toolValidators.get(toolName);
    if (validator) {
      const validation = validator(toolArgs);
      if (!validation.valid) {
        throw new McpError(
          ErrorCode.InvalidParams,
          `Invalid arguments for ${toolName}: ${validation.errorMessage ?? "schema validation failed"}`
        );
      }
    }

    try {
      const result = await executeMcpTool(toolName, toolArgs);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        isError: false,
      };
    } catch (e) {
      if (e instanceof McpError) {
        throw e;
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ error: e instanceof Error ? e.message : String(e) }) }],
        isError: true,
      };
    }
  });

  return server;
}

/**
 * Pure JSON-RPC 2.0 MCP message handler for devstack-box backed by @modelcontextprotocol/sdk.
 */
export async function handleMcpMessage(raw) {
  const frame = normalizeFrame(raw);
  if (frame.kind === "error") {
    return frame.response;
  }

  const server = createMcpServer();
  let resolveResponse;
  const responsePromise = new Promise((resolve) => {
    resolveResponse = resolve;
  });

  const transport = {
    async start() {},
    async send(message) {
      resolveResponse(message);
    },
    async close() {},
  };

  await server.connect(transport);
  try {
    transport.onmessage?.(frame.message);
    if (frame.kind === "notification") {
      await Promise.resolve();
      return null;
    }
    return await responsePromise;
  } finally {
    await server.close();
  }
}

export async function startMcpStdioServer(options = {}) {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const registerSignals = options.registerSignals ?? true;
  const requestTimeoutMs = resolvePositiveTimeoutMs(
    options.requestTimeoutMs ?? process.env.DEVSTACK_MCP_REQUEST_TIMEOUT_MS,
    DEFAULT_MCP_REQUEST_TIMEOUT_MS
  );

  const server = typeof options.createServerFn === "function" ? options.createServerFn() : createMcpServer();
  const sdkInput = new PassThrough();
  const transport =
    typeof options.createTransportFn === "function"
      ? options.createTransportFn(sdkInput, output)
      : new StdioServerTransport(sdkInput, output);

  const pendingResponses = new Map();
  let transportFailed = false;
  let activeRequestPromise = Promise.resolve();

  function rejectAllPending(reason) {
    for (const [id, entry] of pendingResponses.entries()) {
      clearTimeout(entry.timer);
      pendingResponses.delete(id);
      entry.reject(reason);
    }
  }

  const rawSend = transport.send.bind(transport);
  transport.send = async (message) => {
    await rawSend(message);
    if (message && typeof message === "object" && "id" in message && isValidRequestId(message.id)) {
      const entry = pendingResponses.get(message.id);
      if (entry) {
        clearTimeout(entry.timer);
        pendingResponses.delete(message.id);
        entry.resolve();
      }
    }
  };

  await server.connect(transport);

  const rl = createInterface({ input, crlfDelay: Infinity });

  const prevOnError = transport.onerror;
  transport.onerror = (transportErr) => {
    transportFailed = true;
    const error = transportErr instanceof Error ? transportErr : new Error(String(transportErr));
    stderr.write(`[devstack-mcp] Transport error: ${error.message}\n`);
    rejectAllPending(error);
    rl.close();
    prevOnError?.(transportErr);
  };

  const prevOnClose = transport.onclose;
  transport.onclose = () => {
    if (pendingResponses.size > 0) {
      const closeErr = new Error("MCP transport closed before pending response completed");
      closeErr.code = "MCP_TRANSPORT_CLOSED";
      rejectAllPending(closeErr);
    }
    prevOnClose?.();
  };

  const lifecycle = createMcpLifecycle({
    serviceName: "devstack-mcp",
    rl,
    stderr,
    shutdownTimeoutMs: options.shutdownTimeoutMs,
    processRef: options.processRef,
    waitForDrain: () => activeRequestPromise.catch(() => {}),
    onForceShutdown: () => {
      const shutdownErr = new Error("MCP server shutdown deadline reached");
      shutdownErr.code = "MCP_SHUTDOWN_TIMEOUT";
      rejectAllPending(shutdownErr);
      sdkInput.end();
    },
  });

  if (registerSignals) {
    lifecycle.attachSignals();
  }

  try {
    for await (const line of rl) {
      if (lifecycle.isShuttingDown() || transportFailed) {
        break;
      }

      const trimmed = line.trim();
      if (!trimmed) continue;

      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        await rawSend(err(null, ErrorCode.ParseError, "Parse error"));
        continue;
      }

      const frame = normalizeFrame(parsed);
      if (frame.kind === "error") {
        await rawSend(frame.response);
        continue;
      }

      if (frame.kind === "notification") {
        sdkInput.write(`${JSON.stringify(frame.message)}\n`);
        await Promise.resolve();
        continue;
      }

      const donePromise = new Promise((resolveDone, rejectDone) => {
        const timer = setTimeout(() => {
          pendingResponses.delete(frame.id);
          const timeoutErr = new Error(
            `MCP request ${String(frame.id)} timed out after ${requestTimeoutMs}ms`
          );
          timeoutErr.code = "MCP_REQUEST_TIMEOUT";
          rejectDone(timeoutErr);
        }, requestTimeoutMs);
        pendingResponses.set(frame.id, {
          resolve: resolveDone,
          reject: rejectDone,
          timer,
        });
      });

      activeRequestPromise = donePromise;
      sdkInput.write(`${JSON.stringify(frame.message)}\n`);

      try {
        await donePromise;
      } catch (waitErr) {
        const message = waitErr instanceof Error ? waitErr.message : String(waitErr);
        stderr.write(`[devstack-mcp] Request ${String(frame.id)} failed: ${message}\n`);
        if (waitErr && waitErr.code === "MCP_REQUEST_TIMEOUT" && !transportFailed && !lifecycle.isShuttingDown()) {
          try {
            await rawSend(err(frame.id, ErrorCode.InternalError, message));
          } catch (sendErr) {
            stderr.write(
              `[devstack-mcp] Failed to send timeout error response: ${
                sendErr instanceof Error ? sendErr.message : String(sendErr)
              }\n`
            );
            break;
          }
          continue;
        }
        if (transportFailed || lifecycle.isShuttingDown()) {
          break;
        }
      }
    }
  } finally {
    lifecycle.detachSignals();
    rejectAllPending(new Error("MCP stdio server stopped"));
    rl.close();
    sdkInput.end();
    await server.close();
  }
}
