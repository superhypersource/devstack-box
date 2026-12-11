import { createInterface } from "node:readline";
import { generateStackFiles } from "./generators.js";
import { generateBusinessPackFiles } from "./packs.js";
import { planStackFromIdea } from "./planner.js";
import { scanRepository } from "./scanner.js";

const MCP_PROTOCOL_VERSION = "2024-11-05";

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
        frontend: { type: "string" },
        backend: { type: "string" },
        database: { type: "string" },
        ai: { type: "string" },
      },
      required: ["projectName"],
    },
  },
  {
    name: "devstack_generate_pack",
    description:
      "Generate a white-labeled Business-in-a-Box container stack (clinic-box, dukaan-box, coaching-box).",
    inputSchema: {
      type: "object",
      properties: {
        packId: { type: "string", description: "clinic-box | dukaan-box | coaching-box" },
        projectName: { type: "string" },
        brandName: { type: "string" },
        contact: { type: "string" },
      },
      required: ["packId"],
    },
  },
];

function ok(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function err(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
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
      throw new Error(`Unknown tool: ${name}`);
  }
}

/**
 * Pure JSON-RPC 2.0 MCP message handler for devstack-box.
 */
export async function handleMcpMessage(raw) {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return err(null, -32600, "Invalid Request");
  }
  const hasId = Object.prototype.hasOwnProperty.call(raw, "id");
  const id = raw.id ?? null;

  if (raw.jsonrpc !== "2.0" || typeof raw.method !== "string") {
    return err(id, -32600, "Invalid JSON-RPC 2.0 request");
  }
  if (!hasId) {
    return null;
  }

  const params = raw.params ?? {};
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
      const toolArgs =
        typeof params.arguments === "object" && params.arguments !== null
          ? params.arguments
          : {};
      try {
        const result = await executeMcpTool(toolName, toolArgs);
        return ok(id, {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          isError: false,
        });
      } catch (e) {
        return ok(id, {
          content: [{ type: "text", text: JSON.stringify({ error: e.message }) }],
          isError: true,
        });
      }
    }
    default:
      return err(id, -32601, `Method not found: ${raw.method}`);
  }
}

export function startMcpStdioServer() {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let reply;
    try {
      reply = await handleMcpMessage(JSON.parse(trimmed));
    } catch {
      reply = err(null, -32700, "Parse error");
    }
    if (reply) {
      process.stdout.write(`${JSON.stringify(reply)}\n`);
    }
  });
}
