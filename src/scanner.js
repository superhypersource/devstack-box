import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { generateStackFiles } from "./generators.js";

const execFileAsync = promisify(execFile);

const DEFAULT_GIT_HOST = "github.com";

const SAFE_HOST_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?(?::\d{1,5})?$/;
const SAFE_REPO_SEGMENT_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const SCP_SSH_RE = /^([a-zA-Z0-9._-]+)@([a-zA-Z0-9.-]+):\/?([a-zA-Z0-9_./-]+)$/;

function isValidRepoPath(rawPath) {
  const cleaned = rawPath.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  const segments = cleaned.split("/").filter(Boolean);
  if (segments.length < 2) return false;
  return segments.every(
    (seg) => seg !== "." && seg !== ".." && SAFE_REPO_SEGMENT_RE.test(seg)
  );
}

function normalizeDefaultHost(defaultHost) {
  const candidate = (defaultHost || process.env.DEVSTACK_DEFAULT_GIT_HOST || DEFAULT_GIT_HOST)
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
  return SAFE_HOST_RE.test(candidate) ? candidate : DEFAULT_GIT_HOST;
}

/**
 * Resolve any supported Git remote URL (HTTPS, HTTP, ssh://, git@host:path, or owner/repo shorthand)
 * into a cloneable URL. Returns null for local filesystem paths or invalid inputs.
 */
export function resolveGitCloneUrl(target, options = {}) {
  const trimmed = (target || "").trim();
  if (!trimmed || /\s/.test(trimmed)) return null;

  // Reject obvious local filesystem paths
  if (
    trimmed.startsWith("./") ||
    trimmed.startsWith("../") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("~") ||
    /^[a-zA-Z]:[\\/]/.test(trimmed)
  ) {
    return null;
  }

  // SCP-style SSH URL: git@host:owner/repo(.git) or git@gitlab.example.com:group/sub/repo.git
  const scpMatch = SCP_SSH_RE.exec(trimmed);
  if (scpMatch) {
    const [, user, host, repoPath] = scpMatch;
    if (SAFE_HOST_RE.test(host) && isValidRepoPath(repoPath)) {
      return `${user}@${host}:${repoPath.replace(/\/+$/, "")}`;
    }
    return null;
  }

  // Explicit URL schemes: https://, http://, ssh://
  if (/^(https?|ssh):\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (!["https:", "http:", "ssh:"].includes(parsed.protocol)) {
        return null;
      }
      if (!parsed.hostname || !SAFE_HOST_RE.test(parsed.host)) {
        return null;
      }
      if (!isValidRepoPath(parsed.pathname)) {
        return null;
      }
      return trimmed.replace(/\/+$/, "");
    } catch {
      return null;
    }
  }

  // Shorthand owner/repo (expands using configurable defaultHost, defaulting to github.com)
  if (/^[a-zA-Z0-9][a-zA-Z0-9_.-]*\/[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(trimmed)) {
    const host = normalizeDefaultHost(options.defaultHost);
    const cleaned = trimmed.replace(/\.git$/i, "");
    return `https://${host}/${cleaned}.git`;
  }

  return null;
}

export function extractGitHost(cloneUrl) {
  if (!cloneUrl) return null;
  const scpMatch = SCP_SSH_RE.exec(cloneUrl.trim());
  if (scpMatch) return scpMatch[2].toLowerCase();
  try {
    return new URL(cloneUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Backwards-compatible alias for resolveGitCloneUrl.
 */
export function resolveGitHubCloneUrl(target, options = {}) {
  return resolveGitCloneUrl(target, options);
}

async function defaultCloneRepo(cloneUrl, destDir) {
  await execFileAsync("git", ["clone", "--depth", "1", cloneUrl, destDir]);
}

async function readIfExists(filePath) {
  try {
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
 * Scan a local folder or remote Git repository (HTTPS, SSH, git@, or owner/repo),
 * detect its stack, suggest missing capabilities, and generate container files.
 */
export async function scanRepository(targetPath, options = {}) {
  const cloneUrl = resolveGitCloneUrl(targetPath, { defaultHost: options.defaultHost });
  if (cloneUrl) {
    const tmpCloneDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-git-"));
    const cloneFn = options.cloneFn || defaultCloneRepo;
    try {
      await cloneFn(cloneUrl, tmpCloneDir);
      const localResult = await scanLocalDirectory(tmpCloneDir);
      const cleanTail = cloneUrl.split(/[/:]/).filter(Boolean).pop() || "git-app";
      const repoBaseName = cleanTail.replace(/\.git$/i, "").replace(/[^a-zA-Z0-9_-]/g, "-") || "git-app";
      const gitHost = extractGitHost(cloneUrl);
      const detected = { ...localResult.detected, projectName: repoBaseName };
      return {
        ...localResult,
        sourceType: gitHost === "github.com" ? "github" : "git",
        gitHost,
        repoUrl: cloneUrl,
        path: cloneUrl,
        detected,
        generatedFiles: generateStackFiles(detected),
      };
    } finally {
      await fs.rm(tmpCloneDir, { recursive: true, force: true });
    }
  }

  return scanLocalDirectory(targetPath);
}

async function scanLocalDirectory(targetPath) {
  const resolved = path.resolve(targetPath);
  const stat = await fs.stat(resolved).catch(() => null);
  if (!stat || !stat.isDirectory()) {
    throw new Error(`Directory not found: "${resolved}"`);
  }

  const rootPkg = await readIfExists(path.join(resolved, "package.json"));
  const frontendPkg = await readIfExists(path.join(resolved, "frontend/package.json"));
  const backendPkg = await readIfExists(path.join(resolved, "backend/package.json"));
  const rootReq = await readIfExists(path.join(resolved, "requirements.txt"));
  const backendReq = await readIfExists(path.join(resolved, "backend/requirements.txt"));
  const goMod = (await readIfExists(path.join(resolved, "go.mod"))) || (await readIfExists(path.join(resolved, "backend/go.mod")));
  const indexHtml = (await readIfExists(path.join(resolved, "index.html"))) || (await readIfExists(path.join(resolved, "frontend/index.html")));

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
    existing: { hasDockerCompose, hasDevContainer },
    possibilities,
    generatedFiles,
  };
}
