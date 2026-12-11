import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PRESETS, STACK_OPTIONS } from "./catalog.js";
import { generateStackFiles } from "./generators.js";
import { BUSINESS_PACKS, generateBusinessPackFiles } from "./packs.js";
import { planStackFromIdea } from "./planner.js";
import { scanRepository } from "./scanner.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_HTML_PATH = path.join(__dirname, "studio-ui.html");

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? JSON.parse(raw) : {};
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

async function writeBundle(baseDir, projectName, files) {
  const targetDir = path.join(path.resolve(baseDir), projectName);
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(targetDir, relPath);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, content, "utf8");
  }
  return targetDir;
}

/**
 * Create the DevStack Browser Studio HTTP server.
 */
export function createStudioServer(defaultOutDir = process.cwd()) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://localhost");

      if (req.method === "GET" && url.pathname === "/") {
        const html = await fs.readFile(UI_HTML_PATH, "utf8");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/catalog") {
        const packs = Object.fromEntries(
          Object.entries(BUSINESS_PACKS).map(([id, p]) => [
            id,
            { label: p.label, defaultBrand: p.defaultBrand, stack: p.stack },
          ])
        );
        sendJson(res, 200, { options: STACK_OPTIONS, presets: PRESETS, packs });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/plan") {
        const body = await readJsonBody(req);
        const plan = planStackFromIdea(body.idea, body.projectName);
        sendJson(res, 200, plan);
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/scan") {
        const body = await readJsonBody(req);
        const result = await scanRepository(body.path);
        sendJson(res, 200, result);
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/generate") {
        const body = await readJsonBody(req);
        const files = body.pack
          ? generateBusinessPackFiles({
              packId: body.pack,
              projectName: body.projectName || body.pack,
              brandName: body.brandName,
              contact: body.contact,
            })
          : generateStackFiles(body);
        let writtenTo = null;
        if (body.writeToDisk) {
          writtenTo = await writeBundle(
            body.outDir || defaultOutDir,
            body.projectName || "my-devstack",
            files
          );
        }
        sendJson(res, 200, { files, writtenTo });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
  });
}

export async function startStudioServer({ port = 4173, outDir = process.cwd() } = {}) {
  const server = createStudioServer(outDir);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  console.log(`\nDevStack Studio running at http://127.0.0.1:${actualPort}`);
  console.log("Press Ctrl+C to stop.\n");
  return server;
}
