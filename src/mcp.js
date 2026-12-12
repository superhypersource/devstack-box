import { createInterface } from "node:readline";
import { STACK_OPTIONS } from "./catalog.js";
import { generateStackFiles } from "./generators.js";
import {
  DEFAULT_MCP_REQUEST_TIMEOUT_MS,
  createMcpLifecycle,
  resolvePositiveTimeoutMs,
} from "./lifecycle.js";
import { BUSINESS_PACKS, generateBusinessPackFiles } from "./packs.js";
import { planStackFromIdea } from "./planner.js";
import { runPreflightChecks } from "./preflight.js";
import { MAX_REFINEMENT_PASSES, refineStackWithPreflight } from "./refiner.js";
import { scanRepository } from "./scanner.js";

export const MCP_PROTOCOL_VERSION = "2025-03-26";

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
  {
    name: "devstack_preflight",
    description:
      "Run Docker daemon, Docker Compose CLI, TCP port availability, and optional Compose config preflight checks.",
    inputSchema: {
      type: "object",
      properties: {
        projectDir: {
          type: "string",
          description: "Optional project directory containing docker-compose.yml to validate.",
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
      additionalProperties: false,
    },
  },
  {
    name: "devstack_refine_stack",
    description:
      "Run bounded plan -> generate -> preflight -> refine loop (max 3 passes) that automatically remaps colliding host ports and returns structured iteration traces.",
    inputSchema: {
      type: "object",
      properties: {
        idea: { type: "string", description: "Optional natural-language app idea to plan from." },
        packId: {
          type: "string",
          enum: Object.keys(BUSINESS_PACKS),
          description: "Optional business pack id.",
        },
        projectName: { type: "string" },
        brandName: { type: "string" },
        contact: { type: "string" },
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
        maxPasses: {
          type: "integer",
          minimum: 1,
          maximum: MAX_REFINEMENT_PASSES,
        },
      },
      additionalProperties: false,
    },
  },
];

const TOOL_MAP = new Map(DEVSTACK_MCP_TOOLS.map((tool) => [tool.name, tool]));

function ok(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function err(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function isValidRequestId(value) {
  return (
    value === null ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function validateToolArguments(tool, args) {
  const schema = tool.inputSchema;
  const properties = schema.properties ?? {};
  const required = schema.required ?? [];

  for (const field of required) {
    if (!Object.prototype.hasOwnProperty.call(args, field) || args[field] === undefined) {
      return `Missing required argument "${field}"`;
    }
  }

  for (const [key, value] of Object.entries(args)) {
    const propSchema = properties[key];
    if (!propSchema) {
      if (schema.additionalProperties === false) {
        return `Unexpected argument "${key}"`;
      }
      continue;
    }

    if (value === undefined) continue;

    if (propSchema.type === "string" && typeof value !== "string") {
      return `Argument "${key}" must be a string`;
    }
    if (propSchema.type === "number" && (typeof value !== "number" || !Number.isFinite(value))) {
      return `Argument "${key}" must be a number`;
    }
    if (propSchema.type === "integer" && !Number.isInteger(value)) {
      return `Argument "${key}" must be an integer`;
    }
    if (
      (propSchema.type === "integer" || propSchema.type === "number") &&
      typeof value === "number"
    ) {
      if (propSchema.minimum !== undefined && value < propSchema.minimum) {
        return `Argument "${key}" must be >= ${propSchema.minimum}`;
      }
      if (propSchema.maximum !== undefined && value > propSchema.maximum) {
        return `Argument "${key}" must be <= ${propSchema.maximum}`;
      }
    }
    if (propSchema.type === "boolean" && typeof value !== "boolean") {
      return `Argument "${key}" must be a boolean`;
    }
    if (
      propSchema.type === "object" &&
      (typeof value !== "object" || value === null || Array.isArray(value))
    ) {
      return `Argument "${key}" must be an object`;
    }
    if (Array.isArray(propSchema.enum) && !propSchema.enum.includes(value)) {
      return `Argument "${key}" must be one of: ${propSchema.enum.join(", ")}`;
    }
  }

  return null;
}

async function executeMcpTool(name, args, { preflightFn = runPreflightChecks } = {}) {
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
    case "devstack_preflight": {
      const hasSelection = Boolean(args.frontend || args.backend || args.database || args.ai);
      const selection = hasSelection
        ? {
            frontend: args.frontend || "none",
            backend: args.backend || "none",
            database: args.database || "none",
            ai: args.ai || "none",
            ports: args.ports,
          }
        : null;
      return preflightFn({
        projectDir: args.projectDir || null,
        selection,
      });
    }
    case "devstack_refine_stack": {
      const result = await refineStackWithPreflight({
        idea: args.idea || null,
        packId: args.packId || null,
        projectName: args.projectName,
        brandName: args.brandName,
        contact: args.contact,
        frontend: args.frontend,
        backend: args.backend,
        database: args.database,
        ai: args.ai,
        ports: args.ports,
        maxPasses: args.maxPasses,
        preflightFn,
      });
      return {
        ok: result.ok,
        stopReason: result.stopReason,
        passes: result.passes,
        maxPasses: result.maxPasses,
        plan: result.plan,
        selection: result.selection,
        ports: result.ports,
        files: Object.keys(result.files),
        generatedFiles: result.files,
        preflight: result.preflight,
        trace: result.trace,
      };
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

/**
 * Pure JSON-RPC 2.0 MCP message handler for devstack-box.
 */
export async function handleMcpMessage(raw, options = {}) {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return err(null, -32600, "Invalid Request");
  }

  const hasId = Object.prototype.hasOwnProperty.call(raw, "id");
  if (raw.jsonrpc !== "2.0" || typeof raw.method !== "string") {
    const id = hasId && isValidRequestId(raw.id) ? raw.id : null;
    return err(id, -32600, "Invalid JSON-RPC 2.0 request");
  }

  if (hasId && !isValidRequestId(raw.id)) {
    return err(null, -32600, "Invalid JSON-RPC 2.0 request id");
  }

  // Notifications carry no id and expect no reply.
  if (!hasId) {
    return null;
  }

  const id = raw.id;
  const params =
    typeof raw.params === "object" && raw.params !== null && !Array.isArray(raw.params)
      ? raw.params
      : {};

  switch (raw.method) {
    case "initialize":
      return ok(id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "devstack-box", version: "1.0.0" },
      });

    case "ping":
      return ok(id, {});

    case "tools/list":
      return ok(id, { tools: DEVSTACK_MCP_TOOLS });

    case "tools/call": {
      const toolName = params.name;
      const tool = typeof toolName === "string" ? TOOL_MAP.get(toolName) : undefined;
      if (!tool) {
        return err(id, -32602, `Unknown tool: ${String(toolName)}`);
      }

      const rawArgs = params.arguments;
      if (
        rawArgs !== undefined &&
        (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs))
      ) {
        return err(id, -32602, `Invalid arguments for ${toolName}: expected an object`);
      }

      const toolArgs = rawArgs ?? {};
      const validationError = validateToolArguments(tool, toolArgs);
      if (validationError) {
        return err(id, -32602, `Invalid arguments for ${toolName}: ${validationError}`);
      }

      try {
        const result = await executeMcpTool(toolName, toolArgs, options);
        return ok(id, {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          isError: false,
        });
      } catch (e) {
        return ok(id, {
          content: [
            {
              type: "text",
              text: JSON.stringify({ error: e instanceof Error ? e.message : String(e) }),
            },
          ],
          isError: true,
        });
      }
    }

    default:
      return err(id, -32601, `Method not found: ${raw.method}`);
  }
}

/**
 * Creates a reusable MCP server instance with optional dependency injection (e.g. preflightFn).
 */
export function createMcpServer(options = {}) {
  return {
    tools: DEVSTACK_MCP_TOOLS,
    handleMessage: (raw) => handleMcpMessage(raw, options),
  };
}

/**
 * Starts the newline-delimited JSON-RPC 2.0 MCP stdio server.
 * Diagnostics must go to stderr so stdout carries strictly JSON-RPC frames.
 */
export async function startMcpStdioServer(options = {}) {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const registerSignals = options.registerSignals ?? true;
  const requestTimeoutMs = resolvePositiveTimeoutMs(
    options.requestTimeoutMs ?? process.env.DEVSTACK_MCP_REQUEST_TIMEOUT_MS,
    DEFAULT_MCP_REQUEST_TIMEOUT_MS
  );
  const handleMessage =
    typeof options.handleMessage === "function"
      ? options.handleMessage
      : (msg) => handleMcpMessage(msg, options);

  const rl = createInterface({ input, crlfDelay: Infinity });
  let activeRequestPromise = Promise.resolve();

  const lifecycle = createMcpLifecycle({
    serviceName: "devstack-mcp",
    rl,
    stderr,
    shutdownTimeoutMs: options.shutdownTimeoutMs,
    processRef: options.processRef,
    waitForDrain: () => activeRequestPromise.catch(() => {}),
  });

  if (registerSignals) {
    lifecycle.attachSignals();
  }

  try {
    for await (const line of rl) {
      if (lifecycle.isShuttingDown()) {
        break;
      }

      const trimmed = line.trim();
      if (!trimmed) continue;

      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        output.write(`${JSON.stringify(err(null, -32700, "Parse error"))}\n`);
        continue;
      }

      const hasId =
        typeof parsed === "object" &&
        parsed !== null &&
        !Array.isArray(parsed) &&
        Object.prototype.hasOwnProperty.call(parsed, "id");
      const requestId = hasId && isValidRequestId(parsed.id) ? parsed.id : null;

      let reply;
      let timer;
      const requestPromise = Promise.race([
        Promise.resolve().then(() => handleMessage(parsed)),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            const timeoutErr = new Error(
              `MCP request ${String(requestId ?? "unknown")} timed out after ${requestTimeoutMs}ms`
            );
            timeoutErr.code = "MCP_REQUEST_TIMEOUT";
            reject(timeoutErr);
          }, requestTimeoutMs);
        }),
      ]).finally(() => {
        clearTimeout(timer);
      });

      activeRequestPromise = requestPromise;

      try {
        reply = await requestPromise;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        stderr.write(`[devstack-mcp] Request ${String(requestId ?? "unknown")} failed: ${message}\n`);
        reply = err(requestId, -32603, message);
      }

      if (reply !== null) {
        output.write(`${JSON.stringify(reply)}\n`);
      }
    }
  } finally {
    lifecycle.detachSignals();
    rl.close();
  }
}
