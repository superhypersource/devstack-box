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
import { PRESETS, STACK_OPTIONS } from "./catalog.js";
import { generateStackFiles } from "./generators.js";
import { BUSINESS_PACKS, generateBusinessPackFiles, getBusinessPacksMetadata } from "./packs.js";
import { planStackFromIdea } from "./planner.js";
import { runPreflightChecks } from "./preflight.js";
import { scanRepository } from "./scanner.js";

const DEFAULT_PROTOCOL_VERSION = "2024-11-05";

const PORTS_OBJECT_SCHEMA = {
  type: "object",
  properties: {
    frontend: { type: "integer", minimum: 1, maximum: 65535 },
    backend: { type: "integer", minimum: 1, maximum: 65535 },
    database: { type: "integer", minimum: 1, maximum: 65535 },
    ai: { type: "integer", minimum: 1, maximum: 65535 },
  },
  additionalProperties: false,
};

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
    name: "devstack_doctor",
    description:
      "Run Docker daemon, Docker Compose CLI, Compose config, and host TCP port preflight checks without mutating host state.",
    inputSchema: {
      type: "object",
      properties: {
        projectDir: {
          type: "string",
          description: "Optional project directory containing docker-compose.yml to validate.",
        },
        preset: {
          type: "string",
          enum: Object.keys(PRESETS),
          description: `Optional curated preset (${Object.keys(PRESETS).join(", ")}) to check host ports for.`,
        },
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
          oneOf: [
            PORTS_OBJECT_SCHEMA,
            {
              type: "array",
              items: { type: "integer", minimum: 1, maximum: 65535 },
            },
          ],
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "devstack_list_catalog",
    description:
      "List all available curated presets, Business-in-a-Box packs, and modular stack options (frontend, backend, database, ai).",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "devstack_generate_stack",
    description:
      "Generate Dockerfile, docker-compose.yml, .devcontainer/devcontainer.json, and starter code for a curated preset or custom stack.",
    inputSchema: {
      type: "object",
      properties: {
        projectName: { type: "string" },
        preset: {
          type: "string",
          enum: Object.keys(PRESETS),
          description: `Optional curated preset (${Object.keys(PRESETS).join(", ")}) resolved before applying explicit overrides.`,
        },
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
        ports: PORTS_OBJECT_SCHEMA,
      },
      anyOf: [{ required: ["projectName"] }, { required: ["preset"] }],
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
        ports: PORTS_OBJECT_SCHEMA,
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

async function executeMcpTool(name, args, options = {}) {
  const preflightFn = typeof options.preflightFn === "function" ? options.preflightFn : runPreflightChecks;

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
    case "devstack_doctor": {
      const portsArray = Array.isArray(args.ports) ? args.ports : null;
      const portsObject =
        args.ports && typeof args.ports === "object" && !Array.isArray(args.ports)
          ? args.ports
          : undefined;

      let selection = null;
      if (args.preset) {
        const preset = PRESETS[args.preset];
        selection = {
          frontend: args.frontend ?? preset.frontend,
          backend: args.backend ?? preset.backend,
          database: args.database ?? preset.database,
          ai: args.ai ?? preset.ai,
          ports: portsObject,
        };
      } else if (args.frontend || args.backend || args.database || args.ai) {
        selection = {
          frontend: args.frontend || "none",
          backend: args.backend || "none",
          database: args.database || "none",
          ai: args.ai || "none",
          ports: portsObject,
        };
      }

      const explicitPorts =
        portsArray ??
        (!selection && portsObject
          ? Object.entries(portsObject).map(([label, port]) => ({ port, label }))
          : null);

      return preflightFn({
        projectDir: args.projectDir || null,
        ports: explicitPorts,
        selection,
      });
    }
    case "devstack_list_catalog":
      return {
        presets: PRESETS,
        packs: getBusinessPacksMetadata(),
        options: STACK_OPTIONS,
      };
    case "devstack_generate_stack": {
      const preset = args.preset ? PRESETS[args.preset] : null;
      const stackInput = preset
        ? {
            projectName: args.projectName || args.preset,
            frontend: args.frontend ?? preset.frontend,
            backend: args.backend ?? preset.backend,
            database: args.database ?? preset.database,
            ai: args.ai ?? preset.ai,
            ports: args.ports,
          }
        : args;
      const files = generateStackFiles(stackInput);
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

export function createMcpServer(options = {}) {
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
      const result = await executeMcpTool(toolName, toolArgs, options);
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
export async function handleMcpMessage(raw, options = {}) {
  const frame = normalizeFrame(raw);
  if (frame.kind === "error") {
    return frame.response;
  }

  const server = createMcpServer(options);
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

export async function startMcpStdioServer() {
  const server = createMcpServer();
  const sdkInput = new PassThrough();
  const transport = new StdioServerTransport(sdkInput, process.stdout);

  const pendingResponses = new Map();
  const rawSend = transport.send.bind(transport);
  transport.send = async (message) => {
    await rawSend(message);
    if (message && typeof message === "object" && "id" in message && isValidRequestId(message.id)) {
      const done = pendingResponses.get(message.id);
      if (done) {
        pendingResponses.delete(message.id);
        done();
      }
    }
  };

  await server.connect(transport);

  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

  try {
    for await (const line of rl) {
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

      const donePromise = new Promise((resolveDone) => {
        pendingResponses.set(frame.id, resolveDone);
      });
      sdkInput.write(`${JSON.stringify(frame.message)}\n`);
      await donePromise;
    }
  } finally {
    sdkInput.end();
    await server.close();
  }
}
