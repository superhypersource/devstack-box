import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PRESETS, STACK_OPTIONS } from "./catalog.js";
import { generateStackFiles } from "./generators.js";
import { createHttpLifecycle, formatServerBindError } from "./lifecycle.js";
import { BUSINESS_PACKS, generateBusinessPackFiles } from "./packs.js";
import { planStackFromIdea } from "./planner.js";
import { runPreflightChecks } from "./preflight.js";
import { FileConflictError, safeWriteFiles } from "./safe-writer.js";
import { scanRepository, selectLocalScanContainerFiles } from "./scanner.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_HTML_PATH = path.join(__dirname, "studio-ui.html");
const UI_CSS_PATH = path.join(__dirname, "studio-ui.css");
const CSRF_TOKEN_PLACEHOLDER = "__DEVSTACK_CSRF_TOKEN__";
const CSRF_HEADER_NAME = "x-devstack-csrf";
const DEFAULT_MAX_BODY_BYTES = 256 * 1024;
const SAFE_PROJECT_NAME_RE = /^[a-zA-Z0-9_-]+$/;

class HttpError extends Error {
  constructor(statusCode, message, extra = {}) {
    super(message);
    this.statusCode = statusCode;
    this.extra = extra;
  }
}

function getAllowedHosts(server) {
  const addr = server.address();
  if (!addr || typeof addr !== "object" || !addr.port) {
    return new Set();
  }
  return new Set([`127.0.0.1:${addr.port}`, `localhost:${addr.port}`]);
}

function validateHostHeader(req, server) {
  const host = typeof req.headers.host === "string" ? req.headers.host.trim().toLowerCase() : "";
  const allowedHosts = getAllowedHosts(server);
  if (!host || !allowedHosts.has(host)) {
    throw new HttpError(403, "Forbidden: invalid Host header");
  }
  return host;
}

function validatePostRequest(req, host, csrfToken) {
  const origin =
    typeof req.headers.origin === "string" ? req.headers.origin.trim().toLowerCase() : "";
  const expectedOrigin = `http://${host}`;
  if (!origin || origin !== expectedOrigin) {
    throw new HttpError(403, "Forbidden: invalid or missing Origin header");
  }

  const contentType = typeof req.headers["content-type"] === "string" ? req.headers["content-type"] : "";
  const mediaType = contentType.split(";")[0].trim().toLowerCase();
  if (mediaType !== "application/json") {
    throw new HttpError(415, "Unsupported Media Type: Content-Type must be application/json");
  }

  const providedToken =
    typeof req.headers[CSRF_HEADER_NAME] === "string" ? req.headers[CSRF_HEADER_NAME].trim() : "";
  const expectedBuf = Buffer.from(csrfToken, "utf8");
  const providedBuf = Buffer.from(providedToken, "utf8");
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    throw new HttpError(403, "Forbidden: invalid or missing CSRF token");
  }
}

async function readJsonBody(req, maxBytes = DEFAULT_MAX_BODY_BYTES) {
  const contentLengthHeader = req.headers["content-length"];
  if (contentLengthHeader !== undefined) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      throw new HttpError(413, `Payload too large (limit: ${maxBytes} bytes)`);
    }
  }

  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    totalBytes += chunk.length;
    if (totalBytes > maxBytes) {
      throw new HttpError(413, `Payload too large (limit: ${maxBytes} bytes)`);
    }
    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Invalid JSON body");
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(400, "Request body must be a JSON object");
  }
  return parsed;
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function validateProjectName(rawName) {
  if (typeof rawName !== "string") {
    throw new HttpError(400, "Invalid project name: must be a string");
  }
  const projectName = rawName.trim();
  if (
    !projectName ||
    projectName === "." ||
    projectName === ".." ||
    projectName.includes("..") ||
    projectName.includes("/") ||
    projectName.includes("\\") ||
    projectName.includes("\0") ||
    !SAFE_PROJECT_NAME_RE.test(projectName)
  ) {
    throw new HttpError(
      400,
      `Invalid project name "${projectName}". Use a single directory name with only letters, numbers, hyphens, and underscores.`
    );
  }
  return projectName;
}

function isPathInside(parentDir, candidatePath, { allowEqual = false } = {}) {
  const rel = path.relative(parentDir, candidatePath);
  if (rel === "") return allowEqual;
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

async function resolveRealPathWithFallback(targetPath) {
  const resolved = path.resolve(targetPath);
  const trailingSegments = [];
  let current = resolved;

  while (true) {
    try {
      const realCurrent = await fs.realpath(current);
      return trailingSegments.length > 0
        ? path.join(realCurrent, ...trailingSegments.reverse())
        : realCurrent;
    } catch (err) {
      if (err.code !== "ENOENT") {
        throw err;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return resolved;
      }
      trailingSegments.push(path.basename(current));
      current = parent;
    }
  }
}

async function resolveSandboxedBaseDir(defaultOutDir, requestedOutDir) {
  const realRootDir = await resolveRealPathWithFallback(defaultOutDir);

  if (requestedOutDir === undefined || requestedOutDir === null || requestedOutDir === "") {
    return { realRootDir, baseDir: realRootDir };
  }

  if (typeof requestedOutDir !== "string" || requestedOutDir.includes("\0")) {
    throw new HttpError(400, "Invalid outDir: must be a valid path string");
  }

  const candidateLexical = path.resolve(realRootDir, requestedOutDir);
  if (!isPathInside(realRootDir, candidateLexical, { allowEqual: true })) {
    throw new HttpError(
      400,
      "Invalid outDir: output directory must stay inside the configured Studio output directory"
    );
  }

  const candidateReal = await resolveRealPathWithFallback(candidateLexical);
  if (!isPathInside(realRootDir, candidateReal, { allowEqual: true })) {
    throw new HttpError(
      400,
      "Invalid outDir: resolved output directory escapes the configured Studio output directory"
    );
  }

  return { realRootDir, baseDir: candidateReal };
}

async function validateFilesInsideTargetDir(realTargetDir, files) {
  for (const relPath of Object.keys(files)) {
    const fullPath = path.resolve(realTargetDir, relPath);
    if (!isPathInside(realTargetDir, fullPath, { allowEqual: false })) {
      throw new HttpError(400, `Invalid generated file path "${relPath}"`);
    }
    const realFileParent = await resolveRealPathWithFallback(path.dirname(fullPath));
    if (!isPathInside(realTargetDir, realFileParent, { allowEqual: true })) {
      throw new HttpError(400, `Resolved file path "${relPath}" escapes target directory`);
    }
    try {
      const fileStat = await fs.lstat(fullPath);
      if (fileStat.isSymbolicLink()) {
        throw new HttpError(400, `Target file path "${relPath}" cannot be a symbolic link`);
      }
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (err.code !== "ENOENT") throw err;
    }
    const realFilePath = await resolveRealPathWithFallback(fullPath);
    if (!isPathInside(realTargetDir, realFilePath, { allowEqual: false })) {
      throw new HttpError(400, `Resolved file path "${relPath}" escapes target directory`);
    }
  }
}

async function writeBundle(defaultOutDir, requestedOutDir, rawProjectName, files, { force = false } = {}) {
  const projectName = validateProjectName(rawProjectName);
  const { realRootDir, baseDir } = await resolveSandboxedBaseDir(defaultOutDir, requestedOutDir);

  const targetDir = path.join(baseDir, projectName);
  if (!isPathInside(realRootDir, targetDir, { allowEqual: false })) {
    throw new HttpError(400, "Target directory escapes the configured Studio output directory");
  }

  const realTargetDir = await resolveRealPathWithFallback(targetDir);
  if (!isPathInside(realRootDir, realTargetDir, { allowEqual: false })) {
    throw new HttpError(400, "Resolved target directory escapes the configured Studio output directory");
  }

  try {
    const stat = await fs.lstat(targetDir);
    if (stat.isSymbolicLink()) {
      throw new HttpError(400, "Target directory cannot be a symbolic link");
    }
    if (!stat.isDirectory()) {
      throw new HttpError(400, `Target path "${projectName}" already exists and is not a directory`);
    }
  } catch (err) {
    if (err instanceof HttpError) throw err;
    if (err.code !== "ENOENT") throw err;
  }

  await validateFilesInsideTargetDir(realTargetDir, files);

  try {
    await safeWriteFiles(realTargetDir, files, { force: force === true });
  } catch (err) {
    if (err instanceof FileConflictError) {
      throw new HttpError(
        409,
        `Target directory "${projectName}" has existing files (${err.conflicts.join(", ")}). Confirm overwrite to replace them.`,
        { code: "DIR_NOT_EMPTY", conflicts: err.conflicts }
      );
    }
    throw err;
  }

  return realTargetDir;
}

async function writeLocalScanBundle(targetPath, files, { force = false } = {}) {
  const resolvedTarget = path.resolve(targetPath);

  let stat;
  try {
    stat = await fs.lstat(resolvedTarget);
  } catch (err) {
    if (err.code === "ENOENT") {
      throw new HttpError(400, `Target repository directory not found: "${resolvedTarget}"`);
    }
    throw err;
  }

  if (stat.isSymbolicLink()) {
    throw new HttpError(400, "Target repository directory cannot be a symbolic link");
  }
  if (!stat.isDirectory()) {
    throw new HttpError(400, `Target repository path "${resolvedTarget}" is not a directory`);
  }

  const realTargetDir = await resolveRealPathWithFallback(resolvedTarget);
  await validateFilesInsideTargetDir(realTargetDir, files);

  try {
    await safeWriteFiles(realTargetDir, files, { force: force === true });
  } catch (err) {
    if (err instanceof FileConflictError) {
      throw new HttpError(
        409,
        `Target repository "${realTargetDir}" has existing files (${err.conflicts.join(", ")}). Confirm overwrite to replace them.`,
        { code: "DIR_NOT_EMPTY", conflicts: err.conflicts }
      );
    }
    throw err;
  }

  return realTargetDir;
}

function buildPreflightInputFromQuery(searchParams) {
  const portsParam = searchParams.get("ports");
  if (portsParam) {
    const ports = portsParam
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item) => Number(item));
    return { ports };
  }

  const frontend = searchParams.get("frontend");
  const backend = searchParams.get("backend");
  const database = searchParams.get("database");
  const ai = searchParams.get("ai");
  if (frontend || backend || database || ai) {
    const ports = {};
    if (searchParams.get("frontendPort")) ports.frontend = searchParams.get("frontendPort");
    if (searchParams.get("backendPort")) ports.backend = searchParams.get("backendPort");
    if (searchParams.get("databasePort") || searchParams.get("dbPort")) {
      ports.database = searchParams.get("databasePort") || searchParams.get("dbPort");
    }
    if (searchParams.get("aiPort")) ports.ai = searchParams.get("aiPort");
    return {
      selection: {
        frontend: frontend || "none",
        backend: backend || "none",
        database: database || "none",
        ai: ai || "none",
        ports,
      },
    };
  }
  return {};
}

function buildPreflightInputFromBody(body) {
  if (Array.isArray(body.ports)) {
    return { ports: body.ports };
  }
  if (body.frontend || body.backend || body.database || body.ai) {
    return {
      selection: {
        frontend: body.frontend || "none",
        backend: body.backend || "none",
        database: body.database || "none",
        ai: body.ai || "none",
        ports: body.ports && typeof body.ports === "object" ? body.ports : undefined,
      },
    };
  }
  return {};
}

/**
 * Create the DevStack Browser Studio HTTP server.
 */
export function createStudioServer(defaultOutDir = process.cwd(), options = {}) {
  const csrfToken = crypto.randomBytes(32).toString("hex");
  const maxBodyBytes =
    Number.isInteger(options.maxBodyBytes) && options.maxBodyBytes > 0
      ? options.maxBodyBytes
      : DEFAULT_MAX_BODY_BYTES;
  const preflightFn = typeof options.preflightFn === "function" ? options.preflightFn : runPreflightChecks;
  const scanRepositoryFn =
    typeof options.scanRepositoryFn === "function" ? options.scanRepositoryFn : scanRepository;
  const isDraining = typeof options.isDraining === "function" ? options.isDraining : () => false;

  const server = http.createServer(async (req, res) => {
    try {
      const host = validateHostHeader(req, server);
      const url = new URL(req.url || "/", `http://${host}`);

      if (req.method === "GET" && url.pathname === "/health") {
        const draining = Boolean(isDraining());
        sendJson(
          res,
          draining ? 503 : 200,
          {
            status: draining ? "draining" : "ok",
            ready: !draining,
            draining,
            service: "devstack-studio",
          },
          draining ? { Connection: "close" } : {}
        );
        return;
      }

      if (req.method === "GET" && url.pathname === "/") {
        const htmlTemplate = await fs.readFile(UI_HTML_PATH, "utf8");
        const html = htmlTemplate.replace(CSRF_TOKEN_PLACEHOLDER, csrfToken);
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(html);
        return;
      }

      if (req.method === "GET" && url.pathname === "/studio.css") {
        const css = await fs.readFile(UI_CSS_PATH, "utf8");
        res.writeHead(200, {
          "Content-Type": "text/css; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(css);
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/catalog") {
        const packs = Object.fromEntries(
          Object.entries(BUSINESS_PACKS).map(([id, p]) => [
            id,
            {
              label: p.label,
              defaultBrand: p.defaultBrand,
              defaultContact: p.defaultContact,
              stack: p.stack,
            },
          ])
        );
        sendJson(res, 200, { options: STACK_OPTIONS, presets: PRESETS, packs });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/preflight") {
        const input = buildPreflightInputFromQuery(url.searchParams);
        const report = await preflightFn(input);
        sendJson(res, 200, report);
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/preflight") {
        validatePostRequest(req, host, csrfToken);
        const body = await readJsonBody(req, maxBodyBytes);
        const input = buildPreflightInputFromBody(body);
        const report = await preflightFn(input);
        sendJson(res, 200, report);
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/plan") {
        validatePostRequest(req, host, csrfToken);
        const body = await readJsonBody(req, maxBodyBytes);
        const plan = planStackFromIdea(body.idea, body.projectName);
        sendJson(res, 200, plan);
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/scan") {
        validatePostRequest(req, host, csrfToken);
        const body = await readJsonBody(req, maxBodyBytes);
        const result = await scanRepositoryFn(body.path);
        sendJson(res, 200, result);
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/scan/write") {
        validatePostRequest(req, host, csrfToken);
        const body = await readJsonBody(req, maxBodyBytes);
        if (typeof body.path !== "string" || !body.path.trim() || body.path.includes("\0")) {
          throw new HttpError(400, "Missing or invalid scan path");
        }
        const scanTarget = body.path.trim();
        const result = await scanRepositoryFn(scanTarget);
        const force = body.force === true || body.overwrite === true;

        if (result.sourceType === "github") {
          const rawProjectName =
            body.projectName !== undefined && String(body.projectName).trim() !== ""
              ? body.projectName
              : result.detected.projectName;
          const projectName = validateProjectName(rawProjectName);
          const writtenTo = await writeBundle(
            defaultOutDir,
            body.outDir,
            projectName,
            result.generatedFiles,
            { force }
          );
          sendJson(res, 200, {
            files: result.generatedFiles,
            writtenTo,
            sourceType: "github",
            detected: result.detected,
          });
          return;
        }

        const filesToWrite = selectLocalScanContainerFiles(result.generatedFiles);
        const writtenTo = await writeLocalScanBundle(result.path, filesToWrite, { force });
        sendJson(res, 200, {
          files: filesToWrite,
          writtenTo,
          sourceType: "local",
          detected: result.detected,
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/generate") {
        validatePostRequest(req, host, csrfToken);
        const body = await readJsonBody(req, maxBodyBytes);
        if (body.mode !== undefined && body.mode !== "pack" && body.mode !== "stack") {
          throw new HttpError(400, 'Invalid mode: expected "pack" or "stack"');
        }
        const usePack =
          body.mode === "pack" || (body.mode === undefined && Boolean(body.pack));
        if (usePack && (typeof body.pack !== "string" || !body.pack.trim())) {
          throw new HttpError(400, "Missing or invalid business pack ID");
        }
        const rawProjectName =
          body.projectName !== undefined
            ? body.projectName
            : usePack
              ? body.pack || "my-devstack"
              : "my-devstack";
        const projectName = validateProjectName(rawProjectName);
        const files = usePack
          ? generateBusinessPackFiles({
              packId: body.pack,
              projectName,
              brandName: body.brandName,
              contact: body.contact,
              ports: body.ports,
            })
          : generateStackFiles({ ...body, projectName, ports: body.ports });
        let writtenTo = null;
        if (body.writeToDisk) {
          writtenTo = await writeBundle(
            defaultOutDir,
            body.outDir,
            projectName,
            files,
            { force: body.force === true || body.overwrite === true }
          );
        }
        sendJson(res, 200, { files, writtenTo });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      const statusCode = err instanceof HttpError ? err.statusCode : 400;
      const extraHeaders = statusCode === 413 ? { Connection: "close" } : {};
      const payload =
        err instanceof HttpError && err.extra
          ? { error: err.message, ...err.extra }
          : { error: err.message };
      sendJson(res, statusCode, payload, extraHeaders);
    }
  });

  return server;
}

export async function startStudioServer({
  port = 4173,
  outDir = process.cwd(),
  shutdownTimeoutMs,
  registerSignals = true,
} = {}) {
  let lifecycle = null;
  const server = createStudioServer(outDir, {
    isDraining: () => Boolean(lifecycle?.isDraining()),
  });
  lifecycle = createHttpLifecycle(server, {
    serviceName: "devstack-studio",
    shutdownTimeoutMs,
  });

  try {
    await new Promise((resolve, reject) => {
      const onError = (err) => {
        server.off("listening", onListening);
        reject(new Error(formatServerBindError(err, { host: "127.0.0.1", port, serviceName: "devstack-studio" })));
      };
      const onListening = () => {
        server.off("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, "127.0.0.1");
    });
  } catch (err) {
    lifecycle.detachSignals();
    throw err;
  }

  if (registerSignals) {
    lifecycle.attachSignals();
  }
  server.lifecycle = lifecycle;

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  console.log(`\nDevStack Studio running at http://127.0.0.1:${actualPort}`);
  console.log("Press Ctrl+C to stop.\n");
  return server;
}
