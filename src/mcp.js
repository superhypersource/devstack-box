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
import { scanRepository } from "./scanner.js";

export const DEFAULT_PROTOCOL_VERSION = "2025-03-26";
export const MCP_PROTOCOL_VERSION = DEFAULT_PROTOCOL_VERSION;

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
      "Run environment preflight checks for Docker daemon, Docker Compose CLI, TCP port availability, and optional Compose config validation.",
    inputSchema: {
      type: "object",
      properties: {
        projectDir: {
          type: "string",
          description: "Optional project directory containing docker-compose.yml.",
        },
        ports: {
          type: "array",
          description: "Optional list of port entries ({ service, port }) or TCP port numbers to check.",
        },
        timeoutMs: {
          type: "number",
          description: "Optional per-command timeout in milliseconds.",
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
    if (propSchema.type === "boolean" && typeof value !== "boolean") {
      return `Argument "${key}" must be a boolean`;
    }
    if (propSchema.type === "array" && !Array.isArray(value)) {
      return `Argument "${key}" must be an array`;
    }
    if (propSchema.type === "object" && (typeof value !== "object" || value === null || Array.isArray(value))) {
      return `Argument "${key}" must be an object`;
    }
    if (Array.isArray(propSchema.enum) && !propSchema.enum.includes(value)) {
      return `Argument "${key}" must be one of: ${propSchema.enum.join(", ")}`;
    }
  }

  return null;
}

function parseMeshEnvelope(raw) {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  if (typeof raw.traceId !== "string" || raw.traceId.trim().length === 0) {
    return undefined;
  }
  const hopCount = typeof raw.hopCount === "number" && Number.isFinite(raw.hopCount) ? raw.hopCount : 0;
  const maxHops = typeof raw.maxHops === "number" && Number.isFinite(raw.maxHops) ? raw.maxHops : 12;
  const depth = typeof raw.depth === "number" && Number.isFinite(raw.depth) ? raw.depth : 0;
  const maxDepth = typeof raw.maxDepth === "number" && Number.isFinite(raw.maxDepth) ? raw.maxDepth : 4;
  const deadlineMs =
    typeof raw.deadlineMs === "number" && Number.isFinite(raw.deadlineMs)
      ? raw.deadlineMs
      : undefined;
  const visitedEdges = Array.isArray(raw.visitedEdges)
    ? raw.visitedEdges.filter((edge) => typeof edge === "string")
    : [];

  return {
    traceId: raw.traceId,
    ...(typeof raw.parentSpanId === "string" ? { parentSpanId: raw.parentSpanId } : {}),
    hopCount,
    maxHops,
    depth,
    maxDepth,
    ...(deadlineMs !== undefined ? { deadlineMs } : {}),
    visitedEdges,
  };
}

function combineSignals(...signals) {
  const active = signals.filter((s) => s !== undefined);
  if (active.length === 0) return undefined;
  if (active.length === 1) return active[0];
  return AbortSignal.any(active);
}

function requestKey(id) {
  return JSON.stringify(id);
}

function createAbortError(signal) {
  const reason = signal?.reason;
  const message =
    reason instanceof Error
      ? reason.message
      : typeof reason === "string" && reason.length > 0
        ? reason
        : "Request cancelled";
  const abortErr = new Error(message);
  abortErr.name = "AbortError";
  return abortErr;
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    throw createAbortError(signal);
  }
}

function normalizePreflightPorts(rawPorts) {
  if (!Array.isArray(rawPorts)) return null;
  return rawPorts.map((entry, idx) => {
    if (typeof entry === "number" && Number.isInteger(entry)) {
      return { service: `port-${entry}`, port: entry };
    }
    if (typeof entry === "object" && entry !== null) {
      return {
        service: typeof entry.service === "string" ? entry.service : `service-${idx + 1}`,
        port: Number(entry.port),
      };
    }
    return { service: `service-${idx + 1}`, port: Number(entry) };
  });
}

async function executeMcpTool(name, args, hooks = {}) {
  const { signal, emitProgress, preflightFn = runPreflightChecks, scanFn = scanRepository } = hooks;
  throwIfAborted(signal);
  emitProgress?.(0, 2, `Starting ${name}`);

  let result;
  switch (name) {
    case "devstack_plan_idea":
      result = planStackFromIdea(args.idea, args.projectName);
      break;
    case "devstack_scan_repo": {
      emitProgress?.(1, 2, `Scanning repository ${args.target}`);
      const scan = await scanFn(args.target, { signal });
      throwIfAborted(signal);
      result = {
        sourceType: scan.sourceType,
        detected: scan.detected,
        signals: scan.signals,
        possibilities: scan.possibilities,
        fileCount: Object.keys(scan.generatedFiles).length,
        generatedFiles: scan.generatedFiles,
      };
      break;
    }
    case "devstack_generate_stack": {
      const files = generateStackFiles(args);
      result = { files: Object.keys(files), generatedFiles: files };
      break;
    }
    case "devstack_generate_pack": {
      const files = generateBusinessPackFiles(args);
      result = { files: Object.keys(files), generatedFiles: files };
      break;
    }
    case "devstack_preflight": {
      emitProgress?.(1, 2, "Running DevStack preflight checks");
      result = await preflightFn({
        projectDir: typeof args.projectDir === "string" ? args.projectDir : null,
        ports: normalizePreflightPorts(args.ports),
        timeoutMs: typeof args.timeoutMs === "number" ? args.timeoutMs : undefined,
        signal,
      });
      throwIfAborted(signal);
      break;
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }

  throwIfAborted(signal);
  emitProgress?.(2, 2, `Completed ${name}`);
  return result;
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

  const params =
    typeof raw.params === "object" && raw.params !== null && !Array.isArray(raw.params)
      ? raw.params
      : {};

  // Notifications carry no id and expect no reply.
  if (!hasId) {
    if (raw.method === "notifications/cancelled") {
      options.onCancel?.(params.requestId, params.reason);
    }
    return null;
  }

  const id = raw.id;

  switch (raw.method) {
    case "initialize":
      return ok(id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {}, logging: {} },
        serverInfo: { name: "devstack-box", version: "1.0.0" },
      });

    case "ping":
      return ok(id, {});

    case "logging/setLevel": {
      const validLevels = new Set([
        "debug",
        "info",
        "notice",
        "warning",
        "error",
        "critical",
        "alert",
        "emergency",
      ]);
      if (typeof params.level !== "string" || !validLevels.has(params.level)) {
        return err(id, -32602, `Invalid log level: ${String(params.level)}`);
      }
      return ok(id, {});
    }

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

      const meta =
        typeof params._meta === "object" && params._meta !== null && !Array.isArray(params._meta)
          ? params._meta
          : undefined;
      const rawToken = meta?.progressToken;
      const progressToken =
        typeof rawToken === "string" || (typeof rawToken === "number" && Number.isFinite(rawToken))
          ? rawToken
          : undefined;
      const mesh = parseMeshEnvelope(meta?.mesh);
      const cancelSignal = options.signal;

      let deadlineController;
      let deadlineTimer;
      if (mesh?.deadlineMs !== undefined) {
        const remainingMs = mesh.deadlineMs - Date.now();
        if (remainingMs <= 0) {
          return ok(id, {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  error: "Mesh deadline exceeded",
                  code: "DEADLINE_EXCEEDED",
                  traceId: mesh.traceId,
                }),
              },
            ],
            isError: true,
          });
        }
        deadlineController = new AbortController();
        deadlineTimer = setTimeout(() => {
          const timeoutErr = new Error("Mesh deadline exceeded");
          timeoutErr.name = "TimeoutError";
          deadlineController.abort(timeoutErr);
        }, remainingMs);
      }

      const deadlineSignal = deadlineController?.signal;
      const signal = combineSignals(cancelSignal, deadlineSignal);

      const emitProgress = (progress, total, message) => {
        if (progressToken === undefined || signal?.aborted) return;
        const progressParams = {
          progressToken,
          progress,
          ...(typeof total === "number" ? { total } : {}),
          ...(typeof message === "string" ? { message } : {}),
        };
        if (typeof options.emitProgress === "function") {
          options.emitProgress(progressParams);
        }
        options.sendNotification?.({
          jsonrpc: "2.0",
          method: "notifications/progress",
          params: progressParams,
        });
      };

      try {
        const result = await executeMcpTool(toolName, toolArgs, {
          signal,
          mesh,
          emitProgress,
          preflightFn: options.preflightFn,
          scanFn: options.scanFn,
        });
        if (cancelSignal?.aborted) {
          return null;
        }
        if (deadlineSignal?.aborted) {
          return ok(id, {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  error: "Mesh deadline exceeded",
                  code: "DEADLINE_EXCEEDED",
                  traceId: mesh?.traceId,
                }),
              },
            ],
            isError: true,
          });
        }
        return ok(id, {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          isError: false,
        });
      } catch (e) {
        if (cancelSignal?.aborted) {
          return null;
        }
        if (deadlineSignal?.aborted) {
          return ok(id, {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  error: "Mesh deadline exceeded",
                  code: "DEADLINE_EXCEEDED",
                  traceId: mesh?.traceId,
                }),
              },
            ],
            isError: true,
          });
        }
        if (e && e.name === "AbortError") {
          return null;
        }
        return ok(id, {
          content: [
            {
              type: "text",
              text: JSON.stringify({ error: e instanceof Error ? e.message : String(e) }),
            },
          ],
          isError: true,
        });
      } finally {
        clearTimeout(deadlineTimer);
      }
    }

    default:
      return err(id, -32601, `Method not found: ${raw.method}`);
  }
}

/**
 * Starts the newline-delimited JSON-RPC 2.0 MCP stdio server.
 * Diagnostics must go to stderr so stdout carries strictly JSON-RPC frames.
 * Reads stdin lines without blocking on in-flight tool calls so notifications/cancelled
 * can immediately abort active handlers.
 */
export function startMcpStdioServer(options = {}) {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const registerSignals = options.registerSignals ?? true;
  const requestTimeoutMs = resolvePositiveTimeoutMs(
    options.requestTimeoutMs ?? process.env.DEVSTACK_MCP_REQUEST_TIMEOUT_MS,
    DEFAULT_MCP_REQUEST_TIMEOUT_MS
  );
  const handleMessage =
    typeof options.handleMessage === "function" ? options.handleMessage : handleMcpMessage;

  const rl = createInterface({ input, crlfDelay: Infinity });
  const activeRequests = new Map();
  let requestQueue = Promise.resolve();

  const abortAllActive = (reason) => {
    for (const controller of activeRequests.values()) {
      controller.abort(reason);
    }
    activeRequests.clear();
  };

  const lifecycle = createMcpLifecycle({
    serviceName: "devstack-mcp",
    rl,
    stderr,
    shutdownTimeoutMs: options.shutdownTimeoutMs,
    processRef: options.processRef,
    waitForDrain: () => requestQueue.catch(() => {}),
    onForceShutdown: () => abortAllActive("Shutdown deadline reached"),
  });

  if (registerSignals) {
    lifecycle.attachSignals();
  }

  const writeFrame = (frame) => {
    output.write(`${JSON.stringify(frame)}\n`);
  };

  const handleCancel = (targetId, reason) => {
    if (targetId === undefined) return;
    const key = requestKey(targetId);
    const controller = activeRequests.get(key);
    if (controller) {
      controller.abort(typeof reason === "string" ? reason : "Request cancelled");
      activeRequests.delete(key);
    }
  };

  rl.on("line", (line) => {
    if (lifecycle.isShuttingDown()) {
      return;
    }

    const trimmed = line.trim();
    if (!trimmed) return;

    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      requestQueue = requestQueue.then(() => {
        writeFrame(err(null, -32700, "Parse error"));
      });
      return;
    }

    if (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      parsed.jsonrpc === "2.0" &&
      !Object.prototype.hasOwnProperty.call(parsed, "id") &&
      parsed.method === "notifications/cancelled"
    ) {
      const cancelParams =
        typeof parsed.params === "object" && parsed.params !== null ? parsed.params : {};
      handleCancel(cancelParams.requestId, cancelParams.reason);
      return;
    }

    const hasId =
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      Object.prototype.hasOwnProperty.call(parsed, "id") &&
      isValidRequestId(parsed.id);
    const requestId = hasId ? parsed.id : null;

    const key = hasId ? requestKey(parsed.id) : null;
    const controller = key !== null ? new AbortController() : null;
    if (key !== null && controller !== null) {
      activeRequests.set(key, controller);
    }

    requestQueue = requestQueue.then(async () => {
      let timer;
      let timedOut = false;
      try {
        if (controller?.signal.aborted) {
          return;
        }
        const reply = await Promise.race([
          Promise.resolve().then(() =>
            handleMessage(parsed, {
              ...options,
              signal: controller?.signal,
              sendNotification: writeFrame,
              onCancel: handleCancel,
            })
          ),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              timedOut = true;
              const timeoutErr = new Error(
                `MCP request ${String(requestId ?? "unknown")} timed out after ${requestTimeoutMs}ms`
              );
              timeoutErr.code = "MCP_REQUEST_TIMEOUT";
              controller?.abort(timeoutErr);
              reject(timeoutErr);
            }, requestTimeoutMs);
          }),
        ]);
        if (reply !== null && (!controller?.signal.aborted || timedOut)) {
          writeFrame(reply);
        }
      } catch (e) {
        const wasCancelled = Boolean(controller?.signal.aborted) && !timedOut;
        if (!wasCancelled) {
          const message = e instanceof Error ? e.message : String(e);
          stderr.write(
            `[devstack-mcp] Request ${String(requestId ?? "unknown")} failed: ${message}\n`
          );
          writeFrame(err(requestId, -32603, message));
        }
      } finally {
        clearTimeout(timer);
        if (key !== null) {
          activeRequests.delete(key);
        }
      }
    });
  });

  return new Promise((resolveDone) => {
    rl.once("close", () => {
      void requestQueue.finally(() => {
        abortAllActive("Transport closed");
        lifecycle.detachSignals();
        rl.close();
        resolveDone();
      });
    });
  });
}
