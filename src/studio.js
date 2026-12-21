import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PRESETS, STACK_OPTIONS } from "./catalog.js";
import { generateStackFiles } from "./generators.js";
import { createHttpLifecycle, formatServerBindError } from "./lifecycle.js";
import { BUSINESS_PACKS, generateBusinessPackFiles } from "./packs.js";
import {
  assertNoSymlinkEscape,
  isPathInside,
  resolveAllowedRoots,
  resolveRealPathWithFallback,
} from "./path-guard.js";
import { planStackFromIdea } from "./planner.js";
import { MAX_PREFLIGHT_PORTS, runPreflightChecks, validatePreflightPorts } from "./preflight.js";
import { FileConflictError, planFileWrites, safeWriteFiles } from "./safe-writer.js";
import { resolveGitHubCloneUrl, scanRepository } from "./scanner.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_HTML_PATH = path.join(__dirname, "studio-ui.html");
const CSRF_TOKEN_PLACEHOLDER = "__DEVSTACK_CSRF_TOKEN__";
const CSRF_HEADER_NAME = "x-devstack-csrf";
const DEFAULT_MAX_BODY_BYTES = 256 * 1024;
const DEFAULT_CONFIRM_TOKEN_TTL_MS = 5 * 60 * 1000;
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

function computeConflictDigest(conflicts) {
  const normalized = [...conflicts].sort();
  return crypto.createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

function issueConfirmToken(secret, realTargetDir, conflicts, nowMs, ttlMs) {
  const payload = {
    dir: realTargetDir,
    digest: computeConflictDigest(conflicts),
    exp: nowMs + ttlMs,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sigB64 = crypto.createHmac("sha256", secret).update(payloadB64).digest("base64url");
  return `${payloadB64}.${sigB64}`;
}

function verifyConfirmToken(secret, token, realTargetDir, conflicts, nowMs) {
  if (typeof token !== "string" || !token.includes(".")) {
    return { ok: false, reason: "missing or malformed confirmation token" };
  }
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, reason: "malformed confirmation token" };
  }
  const [payloadB64, providedSig] = parts;
  const expectedSig = crypto.createHmac("sha256", secret).update(payloadB64).digest("base64url");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  const providedBuf = Buffer.from(providedSig, "utf8");
  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    return { ok: false, reason: "invalid confirmation token signature" };
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "unreadable confirmation token payload" };
  }

  if (typeof payload?.exp !== "number" || !Number.isFinite(payload.exp) || nowMs > payload.exp) {
    return { ok: false, reason: "confirmation token has expired" };
  }
  if (payload.dir !== realTargetDir) {
    return { ok: false, reason: "confirmation token does not match target directory" };
  }
  if (payload.digest !== computeConflictDigest(conflicts)) {
    return { ok: false, reason: "confirmation token does not match current conflicting files" };
  }
  return { ok: true };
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

async function writeBundle(
  defaultOutDir,
  requestedOutDir,
  rawProjectName,
  files,
  {
    force = false,
    confirmToken = null,
    confirmSecret,
    confirmTokenTtlMs = DEFAULT_CONFIRM_TOKEN_TTL_MS,
    nowFn = () => Date.now(),
  } = {}
) {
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

  for (const relPath of Object.keys(files)) {
    try {
      await assertNoSymlinkEscape(realTargetDir, relPath, {
        allowEqual: false,
        rejectTargetSymlink: true,
        label: relPath,
      });
    } catch (err) {
      throw new HttpError(400, err.message);
    }
  }

  const { conflicts } = await planFileWrites(realTargetDir, files);
  if (conflicts.length > 0) {
    const nowMs = nowFn();
    if (force !== true) {
      const token = issueConfirmToken(confirmSecret, realTargetDir, conflicts, nowMs, confirmTokenTtlMs);
      throw new HttpError(
        409,
        `Target directory "${projectName}" has existing files (${conflicts.join(", ")}). Confirm overwrite to replace them.`,
        { code: "DIR_NOT_EMPTY", conflicts, confirmToken: token }
      );
    }
    const verified = verifyConfirmToken(confirmSecret, confirmToken, realTargetDir, conflicts, nowMs);
    if (!verified.ok) {
      const freshToken = issueConfirmToken(confirmSecret, realTargetDir, conflicts, nowMs, confirmTokenTtlMs);
      throw new HttpError(
        403,
        `Overwrite confirmation failed: ${verified.reason}.`,
        { code: "INVALID_CONFIRM_TOKEN", conflicts, confirmToken: freshToken }
      );
    }
  }

  try {
    await safeWriteFiles(realTargetDir, files, { force: force === true });
  } catch (err) {
    if (err instanceof FileConflictError) {
      const token = issueConfirmToken(
        confirmSecret,
        realTargetDir,
        err.conflicts,
        nowFn(),
        confirmTokenTtlMs
      );
      throw new HttpError(
        409,
        `Target directory "${projectName}" has existing files (${err.conflicts.join(", ")}). Confirm overwrite to replace them.`,
        { code: "DIR_NOT_EMPTY", conflicts: err.conflicts, confirmToken: token }
      );
    }
    throw err;
  }

  return realTargetDir;
}

function validateOptionalPortOverride(value, label) {
  if (value === undefined || value === null || value === "") return undefined;
  const num = Number(value);
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    throw new HttpError(400, `Invalid ${label} port "${value}". Expected an integer between 1 and 65535.`);
  }
  return num;
}

function buildPreflightInputFromQuery(searchParams) {
  const portsParam = searchParams.get("ports");
  if (portsParam) {
    const rawPorts = portsParam
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item) => Number(item));
    try {
      const validated = validatePreflightPorts(rawPorts, {
        maxPorts: MAX_PREFLIGHT_PORTS,
        strict: true,
      });
      return { ports: validated.map((entry) => entry.port) };
    } catch (err) {
      throw new HttpError(400, err.message, { code: err.code || "INVALID_PORTS" });
    }
  }

  const frontend = searchParams.get("frontend");
  const backend = searchParams.get("backend");
  const database = searchParams.get("database");
  const ai = searchParams.get("ai");
  if (frontend || backend || database || ai) {
    const ports = {};
    const fePort = validateOptionalPortOverride(searchParams.get("frontendPort"), "frontend");
    const bePort = validateOptionalPortOverride(searchParams.get("backendPort"), "backend");
    const dbPort = validateOptionalPortOverride(
      searchParams.get("databasePort") || searchParams.get("dbPort"),
      "database"
    );
    const aiPort = validateOptionalPortOverride(searchParams.get("aiPort"), "ai");
    if (fePort !== undefined) ports.frontend = fePort;
    if (bePort !== undefined) ports.backend = bePort;
    if (dbPort !== undefined) ports.database = dbPort;
    if (aiPort !== undefined) ports.ai = aiPort;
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
    try {
      const validated = validatePreflightPorts(body.ports, {
        maxPorts: MAX_PREFLIGHT_PORTS,
        strict: true,
      });
      return { ports: validated.map((entry) => entry.port) };
    } catch (err) {
      throw new HttpError(400, err.message, { code: err.code || "INVALID_PORTS" });
    }
  }
  if (body.frontend || body.backend || body.database || body.ai) {
    let ports;
    if (body.ports && typeof body.ports === "object") {
      ports = {};
      const fePort = validateOptionalPortOverride(body.ports.frontend, "frontend");
      const bePort = validateOptionalPortOverride(body.ports.backend, "backend");
      const dbPort = validateOptionalPortOverride(body.ports.database ?? body.ports.db, "database");
      const aiPort = validateOptionalPortOverride(body.ports.ai, "ai");
      if (fePort !== undefined) ports.frontend = fePort;
      if (bePort !== undefined) ports.backend = bePort;
      if (dbPort !== undefined) ports.database = dbPort;
      if (aiPort !== undefined) ports.ai = aiPort;
    }
    return {
      selection: {
        frontend: body.frontend || "none",
        backend: body.backend || "none",
        database: body.database || "none",
        ai: body.ai || "none",
        ports,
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
  const confirmSecret = crypto.randomBytes(32);
  const confirmTokenTtlMs =
    Number.isInteger(options.confirmTokenTtlMs) && options.confirmTokenTtlMs > 0
      ? options.confirmTokenTtlMs
      : DEFAULT_CONFIRM_TOKEN_TTL_MS;
  const nowFn = typeof options.nowFn === "function" ? options.nowFn : () => Date.now();
  const maxBodyBytes =
    Number.isInteger(options.maxBodyBytes) && options.maxBodyBytes > 0
      ? options.maxBodyBytes
      : DEFAULT_MAX_BODY_BYTES;
  const preflightFn = typeof options.preflightFn === "function" ? options.preflightFn : runPreflightChecks;
  const scanFn = typeof options.scanFn === "function" ? options.scanFn : scanRepository;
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
        if (typeof body.path !== "string" || !body.path.trim()) {
          throw new HttpError(400, "Missing or invalid scan path");
        }
        const allowRemoteClone = body.allowRemoteClone === true;
        if (resolveGitHubCloneUrl(body.path) && !allowRemoteClone) {
          throw new HttpError(
            403,
            "Remote GitHub scanning/cloning requires explicit opt-in (allowRemoteClone: true).",
            { code: "REMOTE_CLONE_DENIED" }
          );
        }
        const allowedRoots = await resolveAllowedRoots(
          options.allowedScanRoots ?? process.env.DEVSTACK_SCAN_ROOTS,
          defaultOutDir
        );
        try {
          const result = await scanFn(body.path, {
            allowedRoots,
            requireRemoteOptIn: true,
            allowRemoteClone,
          });
          sendJson(res, 200, result);
          return;
        } catch (scanErr) {
          if (scanErr?.code === "SCAN_ROOT_DENIED" || scanErr?.code === "REMOTE_CLONE_DENIED") {
            throw new HttpError(403, scanErr.message, { code: scanErr.code });
          }
          throw scanErr;
        }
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
            {
              force: body.force === true || body.overwrite === true,
              confirmToken: body.confirmToken,
              confirmSecret,
              confirmTokenTtlMs,
              nowFn,
            }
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
