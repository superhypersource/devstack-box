import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { generateStackFiles } from "./generators.js";
import { resolveTimeoutMs, runBoundedCommand } from "./subprocess.js";

const DEFAULT_CLONE_TIMEOUT_MS = 60_000;

function createScanError(statusCode, message, code) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
}

function isPathInside(parentDir, candidatePath, { allowEqual = true } = {}) {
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

export function resolveGitHubCloneUrl(target) {
  const trimmed = (target || "").trim();
  if (/^https:\/\/github\.com\/[a-zA-Z0-9][a-zA-Z0-9-]*\/[a-zA-Z0-9][a-zA-Z0-9_.-]*(\.git)?\/?$/.test(trimmed)) {
    return trimmed.replace(/\/$/, "");
  }
  if (/^[a-zA-Z0-9][a-zA-Z0-9-]*\/[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(trimmed)) {
    return `https://github.com/${trimmed}.git`;
  }
  return null;
}

export async function defaultCloneRepo(cloneUrl, destDir, options = {}) {
  const timeoutMs = resolveTimeoutMs(
    options.cloneTimeoutMs ?? options.timeoutMs,
    "DEVSTACK_CLONE_TIMEOUT_MS",
    DEFAULT_CLONE_TIMEOUT_MS,
  );
  await runBoundedCommand("git", ["clone", "--depth", "1", cloneUrl, destDir], {
    timeoutMs,
    killGraceMs: options.killGraceMs,
    env: {
      GIT_TERMINAL_PROMPT: "0",
      ...(options.env || {}),
    },
  });
}

async function readIfExists(filePath, allowedRoot = null) {
  try {
    if (allowedRoot) {
      const realFile = await fs.realpath(filePath);
      if (!isPathInside(allowedRoot, realFile, { allowEqual: false })) {
        return null;
      }
    }
    return await fs.readFile(filePath, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function detectFromPackageJson(pkgText) {
  const detected = { frontend: null, backend: null, database: null, ai: null, signals: [] };
  if (!pkgText) return detected;

  try {
    const pkg = JSON.parse(pkgText);
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    const names = Object.keys(deps);

    if (names.includes("next")) {
      detected.frontend = "nextjs";
      detected.signals.push("package.json: next");
    } else if (names.some((d) => d.includes("tailwind"))) {
      detected.frontend = "tailwind";
      detected.signals.push("package.json: tailwindcss");
    } else if (names.includes("bootstrap")) {
      detected.frontend = "bootstrap";
      detected.signals.push("package.json: bootstrap");
    }

    if (names.includes("express") || names.includes("fastify") || names.includes("hono")) {
      detected.backend = "express";
      detected.signals.push("package.json: Node HTTP framework");
    }

    if (names.includes("pg") || names.includes("prisma")) {
      detected.database = "postgres";
      detected.signals.push("package.json: PostgreSQL driver");
    } else if (names.includes("mongoose") || names.includes("mongodb")) {
      detected.database = "mongodb";
      detected.signals.push("package.json: MongoDB driver");
    } else if (names.includes("redis") || names.includes("ioredis")) {
      detected.database = "redis";
      detected.signals.push("package.json: Redis client");
    }

    if (names.some((d) => d.includes("langchain") || d.includes("openai") || d.includes("google/genai"))) {
      detected.ai = "langchain-api";
      detected.signals.push("package.json: AI/LLM SDK");
    }
  } catch {
    detected.signals.push("package.json: unreadable JSON");
  }
  return detected;
}

function detectFromPython(reqText) {
  const detected = { backend: null, database: null, ai: null, signals: [] };
  if (!reqText) return detected;

  const lower = reqText.toLowerCase();
  if (lower.includes("fastapi") || lower.includes("uvicorn") || lower.includes("django") || lower.includes("flask")) {
    detected.backend = "fastapi";
    detected.signals.push("requirements.txt: Python web framework");
  }
  if (lower.includes("psycopg") || lower.includes("sqlalchemy")) {
    detected.database = "postgres";
    detected.signals.push("requirements.txt: SQL/Postgres");
  } else if (lower.includes("pymongo")) {
    detected.database = "mongodb";
    detected.signals.push("requirements.txt: MongoDB");
  } else if (lower.includes("redis")) {
    detected.database = "redis";
    detected.signals.push("requirements.txt: Redis");
  }

  if (lower.includes("chromadb")) {
    detected.ai = "chromadb";
    detected.signals.push("requirements.txt: ChromaDB");
  } else if (lower.includes("ollama")) {
    detected.ai = "ollama";
    detected.signals.push("requirements.txt: Ollama");
  } else if (lower.includes("langchain") || lower.includes("openai") || lower.includes("google-genai")) {
    detected.ai = "langchain-api";
    detected.signals.push("requirements.txt: AI SDK");
  }
  return detected;
}

function buildPossibilities({ frontend, backend, database, ai, hasDockerCompose, hasDevContainer }) {
  const suggestions = [];

  if (!hasDockerCompose) {
    suggestions.push("Add docker-compose.yml to run all detected services with one command.");
  }
  if (!hasDevContainer) {
    suggestions.push("Add .devcontainer/devcontainer.json for instant VS Code / Codespaces setup.");
  }
  if (backend !== "none" && frontend === "none") {
    suggestions.push("Add a Tailwind or Next.js Admin Dashboard to manage your backend API visually.");
  }
  if (frontend !== "none" && backend === "none") {
    suggestions.push("Attach a FastAPI or Express backend to persist data and serve APIs.");
  }
  if (database === "none" && backend !== "none") {
    suggestions.push("Attach PostgreSQL or Redis for persistent storage or caching.");
  }
  if (ai === "none") {
    suggestions.push("Attach Ollama (Local LLM) or ChromaDB to add private AI chat / RAG capabilities.");
  }

  return suggestions;
}

/**
 * Scan a local folder or public GitHub repository (URL or owner/repo),
 * detect its stack, suggest missing capabilities, and generate container files.
 */
export async function scanRepository(targetPath, options = {}) {
  if (typeof targetPath !== "string" || !targetPath.trim() || targetPath.includes("\0")) {
    throw createScanError(400, "Invalid scan target: path must be a non-empty string", "SCAN_INVALID_TARGET");
  }

  const allowedRoot = options.allowedRoot ?? null;
  const allowRemoteClone =
    options.allowRemoteClone !== undefined ? Boolean(options.allowRemoteClone) : allowedRoot === null;

  const cloneUrl = resolveGitHubCloneUrl(targetPath);
  if (cloneUrl) {
    if (!allowRemoteClone) {
      throw createScanError(
        403,
        "Remote GitHub repository cloning is disabled for this endpoint",
        "SCAN_REMOTE_CLONE_DISABLED"
      );
    }

    const tmpCloneDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-gh-"));
    const cloneFn = options.cloneFn || ((url, dest) => defaultCloneRepo(url, dest, options));
    try {
      await cloneFn(cloneUrl, tmpCloneDir);
      const localResult = await scanLocalDirectory(tmpCloneDir, { allowedRoot: tmpCloneDir });
      const repoBaseName = path.basename(cloneUrl, ".git").replace(/[^a-zA-Z0-9_-]/g, "-") || "github-app";
      const detected = { ...localResult.detected, projectName: repoBaseName };
      return {
        ...localResult,
        sourceType: "github",
        repoUrl: cloneUrl,
        path: cloneUrl,
        detected,
        generatedFiles: generateStackFiles(detected),
      };
    } finally {
      await fs.rm(tmpCloneDir, { recursive: true, force: true });
    }
  }

  return scanLocalDirectory(targetPath, { allowedRoot });
}

async function resolveContainedDirectory(targetPath, allowedRoot) {
  const realRoot = await resolveRealPathWithFallback(allowedRoot);
  const candidateLexical = path.resolve(realRoot, targetPath);

  if (!isPathInside(realRoot, candidateLexical, { allowEqual: true })) {
    throw createScanError(
      403,
      "Scan target must be inside the allowed workspace directory",
      "SCAN_OUTSIDE_ROOT"
    );
  }

  let realTarget;
  try {
    realTarget = await fs.realpath(candidateLexical);
  } catch (err) {
    if (err.code === "ENOENT") {
      const lstatInfo = await fs.lstat(candidateLexical).catch(() => null);
      if (lstatInfo?.isSymbolicLink()) {
        throw createScanError(
          403,
          "Scan target must be inside the allowed workspace directory",
          "SCAN_OUTSIDE_ROOT"
        );
      }
      const fallbackReal = await resolveRealPathWithFallback(candidateLexical);
      if (!isPathInside(realRoot, fallbackReal, { allowEqual: true })) {
        throw createScanError(
          403,
          "Scan target must be inside the allowed workspace directory",
          "SCAN_OUTSIDE_ROOT"
        );
      }
      throw createScanError(
        400,
        "Directory not found inside the allowed workspace directory",
        "SCAN_NOT_FOUND"
      );
    }
    throw err;
  }

  if (!isPathInside(realRoot, realTarget, { allowEqual: true })) {
    throw createScanError(
      403,
      "Scan target must be inside the allowed workspace directory",
      "SCAN_OUTSIDE_ROOT"
    );
  }

  return { resolved: realTarget, realRoot };
}

async function scanLocalDirectory(targetPath, { allowedRoot = null } = {}) {
  let resolved;
  let realRoot = null;

  if (allowedRoot !== null && allowedRoot !== undefined) {
    ({ resolved, realRoot } = await resolveContainedDirectory(targetPath, allowedRoot));
  } else {
    resolved = path.resolve(targetPath);
  }

  const stat = await fs.stat(resolved).catch(() => null);
  if (!stat || !stat.isDirectory()) {
    if (realRoot) {
      throw createScanError(
        400,
        "Directory not found inside the allowed workspace directory",
        "SCAN_NOT_FOUND"
      );
    }
    throw createScanError(400, `Directory not found: "${resolved}"`, "SCAN_NOT_FOUND");
  }

  const rootPkg = await readIfExists(path.join(resolved, "package.json"), realRoot);
  const frontendPkg = await readIfExists(path.join(resolved, "frontend/package.json"), realRoot);
  const backendPkg = await readIfExists(path.join(resolved, "backend/package.json"), realRoot);
  const rootReq = await readIfExists(path.join(resolved, "requirements.txt"), realRoot);
  const backendReq = await readIfExists(path.join(resolved, "backend/requirements.txt"), realRoot);
  const goMod =
    (await readIfExists(path.join(resolved, "go.mod"), realRoot)) ||
    (await readIfExists(path.join(resolved, "backend/go.mod"), realRoot));
  const indexHtml =
    (await readIfExists(path.join(resolved, "index.html"), realRoot)) ||
    (await readIfExists(path.join(resolved, "frontend/index.html"), realRoot));

  const pkgSignals = [rootPkg, frontendPkg, backendPkg].map(detectFromPackageJson);
  const pySignals = [rootReq, backendReq].map(detectFromPython);

  let frontend = pkgSignals.find((s) => s.frontend)?.frontend || "none";
  if (frontend === "none" && indexHtml) {
    frontend = indexHtml.includes("bootstrap") ? "bootstrap" : indexHtml.includes("tailwind") ? "tailwind" : "bootstrap";
  }

  let backend =
    pkgSignals.find((s) => s.backend)?.backend ||
    pySignals.find((s) => s.backend)?.backend ||
    "none";
  if (backend === "none" && goMod) {
    backend = "gin";
  }

  const database =
    pkgSignals.find((s) => s.database)?.database ||
    pySignals.find((s) => s.database)?.database ||
    "none";

  const ai =
    pkgSignals.find((s) => s.ai)?.ai ||
    pySignals.find((s) => s.ai)?.ai ||
    "none";

  const signals = [
    ...pkgSignals.flatMap((s) => s.signals),
    ...pySignals.flatMap((s) => s.signals),
  ];
  if (goMod) signals.push("go.mod: Go backend detected");
  if (indexHtml && signals.length === 0) signals.push("index.html: Static web frontend detected");

  const hasDockerCompose = await exists(path.join(resolved, "docker-compose.yml"));
  const hasDevContainer = await exists(path.join(resolved, ".devcontainer/devcontainer.json"));
  const hasEnvExample = await exists(path.join(resolved, ".env.example"));

  const projectName = path.basename(resolved).replace(/[^a-zA-Z0-9_-]/g, "-") || "scanned-app";

  const effectiveStack = {
    projectName,
    frontend: frontend === "none" && backend === "none" && database === "none" && ai === "none" ? "bootstrap" : frontend,
    backend,
    database,
    ai,
  };

  const generatedFiles = generateStackFiles(effectiveStack);
  const possibilities = buildPossibilities({
    ...effectiveStack,
    hasDockerCompose,
    hasDevContainer,
  });

  return {
    sourceType: "local",
    path: resolved,
    detected: effectiveStack,
    signals,
    existing: { hasDockerCompose, hasDevContainer, hasEnvExample },
    possibilities,
    generatedFiles,
  };
}
