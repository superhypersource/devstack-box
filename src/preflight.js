import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { STACK_OPTIONS, findOption } from "./catalog.js";
import { runBoundedCommand } from "./subprocess.js";

const DEFAULT_TIMEOUT_MS = 5000;
export const MAX_PREFLIGHT_PORTS = 16;
export const DEFAULT_PORT_PROBE_CONCURRENCY = 4;

/**
 * Validate and deduplicate a list of port entries, enforcing the maximum port cap.
 */
export function validatePreflightPorts(
  ports,
  { maxPorts = MAX_PREFLIGHT_PORTS, strict = false } = {}
) {
  if (!Array.isArray(ports)) {
    const err = new Error("Expected ports to be an array.");
    err.code = "INVALID_PORTS";
    throw err;
  }

  if (ports.length > maxPorts) {
    const err = new Error(
      `Too many ports requested (${ports.length}). Maximum allowed is ${maxPorts}.`
    );
    err.code = "PORT_LIMIT_EXCEEDED";
    throw err;
  }

  const deduped = [];
  const seenPorts = new Set();
  for (const entry of ports) {
    const normalized = normalizePortEntry(entry);
    if (!Number.isInteger(normalized.port) || normalized.port < 1 || normalized.port > 65535) {
      if (strict) {
        const err = new Error(
          `Invalid port "${entry?.port ?? entry}". Expected an integer between 1 and 65535.`
        );
        err.code = "INVALID_PORTS";
        throw err;
      }
      deduped.push(normalized);
      continue;
    }
    if (seenPorts.has(normalized.port)) {
      continue;
    }
    seenPorts.add(normalized.port);
    deduped.push(normalized);
  }

  if (deduped.length > maxPorts) {
    const err = new Error(
      `Too many unique ports requested (${deduped.length}). Maximum allowed is ${maxPorts}.`
    );
    err.code = "PORT_LIMIT_EXCEEDED";
    throw err;
  }

  return deduped;
}

async function mapWithConcurrency(items, concurrency, worker) {
  const limit = Math.max(1, Math.min(Number(concurrency) || DEFAULT_PORT_PROBE_CONCURRENCY, items.length || 1));
  const results = new Array(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await worker(items[current], current);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

async function defaultExec(cmd, args, options = {}) {
  return runBoundedCommand(cmd, args, {
    timeoutMs: options.timeoutMs || DEFAULT_TIMEOUT_MS,
    cwd: options.cwd,
    env: options.env,
  });
}

function summarizeError(err) {
  const stderr = typeof err?.stderr === "string" ? err.stderr.trim() : "";
  const stdout = typeof err?.stdout === "string" ? err.stdout.trim() : "";
  const detail = stderr || stdout || err?.message || String(err);
  return detail.split(/\r?\n/)[0].trim();
}

/**
 * Check whether the Docker CLI is installed and the Docker daemon is reachable.
 */
export async function checkDockerDaemon({ execFn = defaultExec, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  try {
    const { stdout } = await execFn("docker", ["info", "--format", "{{.ServerVersion}}"], { timeoutMs });
    const version = String(stdout || "").trim() || "reachable";
    return {
      id: "docker",
      name: "Docker daemon",
      ok: true,
      version,
      detail: `Docker daemon is reachable (server ${version}).`,
      remediation: null,
    };
  } catch (err) {
    if (err?.code === "ENOENT") {
      return {
        id: "docker",
        name: "Docker daemon",
        ok: false,
        version: null,
        detail: "Docker CLI was not found on PATH.",
        remediation:
          "Install Docker Desktop or Docker Engine and ensure the `docker` binary is available on your PATH.",
      };
    }
    return {
      id: "docker",
      name: "Docker daemon",
      ok: false,
      version: null,
      detail: `Docker daemon is not reachable: ${summarizeError(err)}`,
      remediation:
        "Start Docker Desktop or the Docker daemon (e.g. `sudo systemctl start docker`) and confirm your user can access the Docker socket.",
    };
  }
}

/**
 * Check whether `docker compose` (Compose v2 plugin) is available.
 */
export async function checkDockerCompose({ execFn = defaultExec, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  try {
    const { stdout } = await execFn("docker", ["compose", "version", "--short"], { timeoutMs });
    const version = String(stdout || "").trim() || "available";
    return {
      id: "compose",
      name: "Docker Compose CLI",
      ok: true,
      version,
      detail: `Docker Compose ${version} is available.`,
      remediation: null,
    };
  } catch (err) {
    if (err?.code === "ENOENT") {
      return {
        id: "compose",
        name: "Docker Compose CLI",
        ok: false,
        version: null,
        detail: "Docker CLI was not found, so `docker compose` cannot run.",
        remediation:
          "Install Docker Desktop or Docker Engine with the Compose v2 plugin (`docker compose`).",
      };
    }
    return {
      id: "compose",
      name: "Docker Compose CLI",
      ok: false,
      version: null,
      detail: `Docker Compose is unavailable: ${summarizeError(err)}`,
      remediation:
        "Install the Docker Compose v2 plugin (`docker compose`) or update Docker Desktop.",
    };
  }
}

/**
 * Probe whether a local TCP port can be bound on loopback without mutating state or stopping processes.
 */
export async function defaultCheckPort(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();

    server.once("error", (err) => {
      if (err.code === "EADDRINUSE") {
        resolve({ available: false, code: "EADDRINUSE", detail: `Port ${port} is already in use.` });
        return;
      }
      if (err.code === "EACCES") {
        resolve({
          available: false,
          code: "EACCES",
          detail: `Permission denied binding port ${port}.`,
        });
        return;
      }
      resolve({
        available: false,
        code: err.code || "ERROR",
        detail: `Could not bind port ${port}: ${err.message}`,
      });
    });

    server.once("listening", () => {
      server.close(() => {
        resolve({ available: true, code: null, detail: `Port ${port} is available.` });
      });
    });

    server.listen({ port, host, exclusive: true });
  });
}

function normalizePortEntry(entry) {
  if (typeof entry === "number" || typeof entry === "string") {
    const port = Number(entry);
    return { port, label: `port ${entry}`, envVar: null };
  }
  return {
    port: Number(entry?.port),
    label: entry?.label || `port ${entry?.port}`,
    envVar: entry?.envVar || null,
  };
}

/**
 * Check TCP availability for a single host port entry.
 */
export async function checkPortAvailability(entry, { host = "127.0.0.1", checkPortFn = defaultCheckPort } = {}) {
  const { port, label, envVar } = normalizePortEntry(entry);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return {
      port,
      label,
      envVar,
      available: false,
      status: "invalid",
      detail: `Invalid port "${entry?.port ?? entry}". Expected an integer between 1 and 65535.`,
      remediation: "Choose a valid TCP port number between 1 and 65535.",
    };
  }

  const probe = await checkPortFn(port, host);
  if (probe.available) {
    return {
      port,
      label,
      envVar,
      available: true,
      status: "available",
      detail: probe.detail || `Port ${port} is available.`,
      remediation: null,
    };
  }

  const suggestedPort = port < 65535 ? port + 1 : port - 1;
  const overrideHint = envVar
    ? `Set ${envVar}=${suggestedPort} in .env or pass a port override flag to avoid the conflict.`
    : `Override the host port in .env (for example ${suggestedPort}) or stop the conflicting process.`;

  return {
    port,
    label,
    envVar,
    available: false,
    status: "in-use",
    detail: probe.detail || `Port ${port} is already in use.`,
    remediation: overrideHint,
  };
}

/**
 * Parse simple KEY=VALUE lines from a .env file without executing anything.
 */
export function parseEnvFile(content) {
  const env = {};
  for (const rawLine of String(content || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}

/**
 * Extract host port mappings (including `${VAR:-default}` expressions) from a docker-compose.yml file.
 */
export function extractComposePorts(composeYaml, envValues = {}) {
  const ports = [];
  const seen = new Set();
  let currentService = "service";
  let inServices = false;
  let inPorts = false;

  for (const line of String(composeYaml || "").split(/\r?\n/)) {
    if (/^services:\s*$/.test(line)) {
      inServices = true;
      inPorts = false;
      continue;
    }
    if (/^[a-zA-Z0-9_-]+:\s*$/.test(line)) {
      inServices = false;
      inPorts = false;
      continue;
    }
    if (!inServices) continue;

    const serviceMatch = line.match(/^  ([a-zA-Z0-9_-]+):\s*$/);
    if (serviceMatch) {
      currentService = serviceMatch[1];
      inPorts = false;
      continue;
    }
    if (/^    ports:\s*$/.test(line)) {
      inPorts = true;
      continue;
    }
    if (/^    [a-zA-Z0-9_-]+:/.test(line)) {
      inPorts = false;
      continue;
    }
    if (!inPorts) continue;

    const mappingMatch = line.match(/^\s*-\s*["']?([^"'\s#]+)["']?/);
    if (!mappingMatch) continue;

    const rawMapping = mappingMatch[1];
    // Handle optional IP prefix like 127.0.0.1:5432:5432 or 127.0.0.1:${POSTGRES_PORT:-5432}:5432
    const parts = rawMapping.replace(/^\d+\.\d+\.\d+\.\d+:/, "").split(":");
    // Rejoin if ${VAR:-default} was split on ':'
    let hostExpr;
    if (parts.length >= 2 && parts[0].includes("${") && !parts[0].includes("}")) {
      hostExpr = `${parts[0]}:${parts[1]}`;
    } else {
      hostExpr = parts[0];
    }

    let envVar = null;
    let resolvedPort = null;

    const varMatch = hostExpr.match(/^\$\{([A-Z0-9_]+)(?::-(\d+))?\}$/);
    if (varMatch) {
      envVar = varMatch[1];
      const overrideVal = envValues[envVar];
      resolvedPort = overrideVal !== undefined && overrideVal !== "" ? Number(overrideVal) : Number(varMatch[2]);
    } else if (/^\d+$/.test(hostExpr)) {
      resolvedPort = Number(hostExpr);
    }

    if (Number.isInteger(resolvedPort) && resolvedPort >= 1 && resolvedPort <= 65535) {
      const dedupeKey = `${currentService}:${resolvedPort}`;
      if (!seen.has(dedupeKey)) {
        seen.add(dedupeKey);
        ports.push({ port: resolvedPort, label: currentService, envVar });
      }
    }
  }

  return ports;
}

/**
 * Validate a project's Compose file with `docker compose config --quiet` without mutating files.
 */
export async function checkComposeConfig(
  projectDir,
  { execFn = defaultExec, timeoutMs = DEFAULT_TIMEOUT_MS } = {}
) {
  const resolvedDir = path.resolve(projectDir);
  const candidates = ["docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml"];
  let composeFile = null;

  for (const file of candidates) {
    try {
      await fs.access(path.join(resolvedDir, file));
      composeFile = file;
      break;
    } catch {
      // Try next filename
    }
  }

  if (!composeFile) {
    return {
      id: "compose-config",
      name: "Compose config validation",
      ok: false,
      file: null,
      detail: `No docker-compose.yml or compose.yml found in ${resolvedDir}.`,
      remediation: "Pass a directory containing a generated docker-compose.yml file.",
    };
  }

  let hasEnv = false;
  let hasEnvExample = false;
  try {
    await fs.access(path.join(resolvedDir, ".env"));
    hasEnv = true;
  } catch {
    hasEnv = false;
  }
  try {
    await fs.access(path.join(resolvedDir, ".env.example"));
    hasEnvExample = true;
  } catch {
    hasEnvExample = false;
  }

  try {
    await execFn("docker", ["compose", "-f", composeFile, "config", "--quiet"], {
      cwd: resolvedDir,
      timeoutMs,
    });
    return {
      id: "compose-config",
      name: "Compose config validation",
      ok: true,
      file: composeFile,
      detail: `${composeFile} passed \`docker compose config --quiet\`.`,
      remediation: null,
    };
  } catch (err) {
    const baseDetail = summarizeError(err);
    const missingEnvHint =
      !hasEnv && hasEnvExample
        ? ` Run \`cp .env.example .env\` in ${resolvedDir} first so required variables are defined.`
        : "";
    return {
      id: "compose-config",
      name: "Compose config validation",
      ok: false,
      file: composeFile,
      detail: `${composeFile} failed validation: ${baseDetail}`,
      remediation: `Fix syntax or missing environment variables in ${composeFile}.${missingEnvHint}`,
    };
  }
}

/**
 * Return the default set of host ports to check when running preflight checks.
 * If stack components or port overrides are provided, returns only the selected stack's ports.
 */
export function getDefaultPreflightPorts(selection = null) {
  if (
    selection &&
    (selection.frontend || selection.backend || selection.database || selection.ai)
  ) {
    const entries = [];
    const overrides = selection.ports || {};
    const pairs = [
      ["frontend", selection.frontend || "none", overrides.frontend],
      ["backend", selection.backend || "none", overrides.backend],
      ["database", selection.database || "none", overrides.database ?? overrides.db],
      ["ai", selection.ai || "none", overrides.ai],
    ];
    for (const [category, id, override] of pairs) {
      if (!id || id === "none") continue;
      const opt = findOption(category, id);
      if (!opt.port) continue;
      const effectivePort =
        override !== undefined && override !== null && override !== ""
          ? Number(override)
          : opt.port;
      entries.push({
        port: effectivePort,
        label: category === "database" || category === "ai" ? opt.id : category,
        envVar: opt.portEnvVar || null,
      });
    }
    return entries;
  }

  const defaults = [];
  const seen = new Set();
  for (const [category, options] of Object.entries(STACK_OPTIONS)) {
    for (const opt of options) {
      if (!opt.port || seen.has(opt.port)) continue;
      seen.add(opt.port);
      defaults.push({
        port: opt.port,
        label: category === "frontend" ? "frontend" : opt.id,
        envVar: opt.portEnvVar || null,
      });
    }
  }
  return defaults;
}

/**
 * Run all environment preflight checks (Docker daemon, Compose CLI, TCP ports, and optional Compose config).
 */
export async function runPreflightChecks(options = {}) {
  const {
    projectDir = null,
    ports = null,
    selection = null,
    execFn = defaultExec,
    checkPortFn = defaultCheckPort,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    concurrency = DEFAULT_PORT_PROBE_CONCURRENCY,
  } = options;

  let targetPorts = null;
  if (ports !== null && ports !== undefined) {
    targetPorts = validatePreflightPorts(ports, { maxPorts: MAX_PREFLIGHT_PORTS });
  }

  const [dockerCheck, composeCheck] = await Promise.all([
    checkDockerDaemon({ execFn, timeoutMs }),
    checkDockerCompose({ execFn, timeoutMs }),
  ]);

  let composeConfig = null;

  if (projectDir) {
    composeConfig = await checkComposeConfig(projectDir, { execFn, timeoutMs });
    if (!targetPorts && composeConfig.file) {
      try {
        const composeContent = await fs.readFile(
          path.join(path.resolve(projectDir), composeConfig.file),
          "utf8"
        );
        let envValues = {};
        try {
          const envContent = await fs.readFile(path.join(path.resolve(projectDir), ".env"), "utf8");
          envValues = parseEnvFile(envContent);
        } catch {
          // Optional .env file
        }
        const extracted = extractComposePorts(composeContent, envValues);
        if (extracted.length > 0) {
          targetPorts = extracted.slice(0, MAX_PREFLIGHT_PORTS);
        }
      } catch {
        // Fallback to default ports below
      }
    }
  }

  if (!targetPorts) {
    targetPorts = getDefaultPreflightPorts(selection).slice(0, MAX_PREFLIGHT_PORTS);
  }

  const portResults = await mapWithConcurrency(
    targetPorts,
    concurrency,
    (entry) => checkPortAvailability(entry, { checkPortFn })
  );

  const checks = [dockerCheck, composeCheck];
  if (composeConfig) {
    checks.push(composeConfig);
  }

  const allChecksPassed = checks.every((c) => c.ok);
  const allPortsAvailable = portResults.every((p) => p.available);
  const ok = allChecksPassed && allPortsAvailable;

  return {
    ok,
    docker: dockerCheck,
    compose: composeCheck,
    composeConfig,
    checks,
    ports: portResults,
    summary: ok
      ? "All preflight checks passed."
      : "One or more preflight checks failed. Review remediation steps below.",
  };
}

/**
 * Format a preflight report into readable CLI text with actionable fix steps.
 */
export function formatPreflightReport(report) {
  const lines = ["\nDevStack Preflight Doctor\n"];

  for (const check of report.checks) {
    const tag = check.ok ? "[PASS]" : "[FAIL]";
    lines.push(`  ${tag} ${check.name}: ${check.detail}`);
    if (!check.ok && check.remediation) {
      lines.push(`         Fix: ${check.remediation}`);
    }
  }

  lines.push("\n  Port Availability:");
  if (report.ports.length === 0) {
    lines.push("    (no host ports to check)");
  } else {
    for (const p of report.ports) {
      const tag = p.available ? "[PASS]" : "[FAIL]";
      const envHint = p.envVar ? ` (${p.envVar})` : "";
      lines.push(`    ${tag} ${p.label}${envHint} :${p.port} — ${p.detail}`);
      if (!p.available && p.remediation) {
        lines.push(`           Fix: ${p.remediation}`);
      }
    }
  }

  lines.push(`\nResult: ${report.summary}\n`);
  return lines.join("\n");
}
