import { findOption } from "./catalog.js";
import { generateStackFiles, resolveStackPorts } from "./generators.js";
import { BUSINESS_PACKS, generateBusinessPackFiles } from "./packs.js";
import { planStackFromIdea } from "./planner.js";
import { runPreflightChecks } from "./preflight.js";

export const MAX_REFINEMENT_PASSES = 3;

function clampMaxPasses(value) {
  if (value === undefined || value === null) return MAX_REFINEMENT_PASSES;
  const num = Number(value);
  if (!Number.isInteger(num) || num < 1) return MAX_REFINEMENT_PASSES;
  return Math.min(num, MAX_REFINEMENT_PASSES);
}

function buildCategoryPortMeta(selection) {
  const meta = {};
  for (const category of ["frontend", "backend", "database", "ai"]) {
    const id = selection[category] || "none";
    if (id === "none") continue;
    const opt = findOption(category, id);
    if (!opt.port) continue;
    meta[category] = {
      category,
      id: opt.id,
      label: category === "database" || category === "ai" ? opt.id : category,
      envVar: opt.portEnvVar || null,
      defaultPort: opt.port,
    };
  }
  return meta;
}

function findCategoryForPortEntry(entry, categoryMeta, currentPorts) {
  for (const [category, info] of Object.entries(categoryMeta)) {
    if (entry.envVar && info.envVar && entry.envVar === info.envVar) {
      return category;
    }
    if (entry.label && (entry.label === info.label || entry.label === category)) {
      return category;
    }
    if (currentPorts[category] === entry.port) {
      return category;
    }
  }
  return null;
}

function allocateNextPort(startPort, blockedPorts, assignedPorts) {
  for (let candidate = startPort + 1; candidate <= 65535; candidate += 1) {
    if (!blockedPorts.has(candidate) && !assignedPorts.has(candidate)) {
      return candidate;
    }
  }
  for (let candidate = startPort - 1; candidate >= 1024; candidate -= 1) {
    if (!blockedPorts.has(candidate) && !assignedPorts.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

function activePortsObject(resolvedPorts) {
  const out = {};
  for (const category of ["frontend", "backend", "database", "ai"]) {
    if (resolvedPorts[category] !== null && resolvedPorts[category] !== undefined) {
      out[category] = resolvedPorts[category];
    }
  }
  return out;
}

/**
 * Shared bounded refinement coordinator (`plan -> generate -> preflight -> refine`, max 3 passes).
 * Automatically remaps colliding host ports when Docker and Compose are available, and stops early
 * when Docker or Compose is missing on the host.
 */
export async function refineStackWithPreflight(options = {}) {
  const {
    idea = null,
    packId = null,
    pack = null,
    brandName = undefined,
    contact = undefined,
    projectName = undefined,
    frontend = undefined,
    backend = undefined,
    database = undefined,
    ai = undefined,
    ports: initialPorts = undefined,
    maxPasses: rawMaxPasses = MAX_REFINEMENT_PASSES,
    preflightFn = runPreflightChecks,
  } = options;

  const maxPasses = clampMaxPasses(rawMaxPasses);
  const resolvedPackId = packId || pack || null;

  let plan = null;
  let selection;

  if (resolvedPackId) {
    const packMeta = BUSINESS_PACKS[resolvedPackId];
    if (!packMeta) {
      throw new Error(
        `Unknown pack "${resolvedPackId}". Valid packs: ${Object.keys(BUSINESS_PACKS).join(", ")}`
      );
    }
    selection = {
      projectName: projectName || resolvedPackId,
      frontend: packMeta.stack.frontend,
      backend: packMeta.stack.backend,
      database: packMeta.stack.database,
      ai: packMeta.stack.ai,
    };
  } else if (idea) {
    plan = planStackFromIdea(idea, projectName);
    selection = {
      projectName: projectName || plan.projectName,
      frontend: frontend || plan.frontend,
      backend: backend || plan.backend,
      database: database || plan.database,
      ai: ai || plan.ai,
    };
  } else {
    selection = {
      projectName: projectName || "my-devstack",
      frontend: frontend || "none",
      backend: backend || "none",
      database: database || "none",
      ai: ai || "none",
    };
  }

  const stackOptions = {
    frontend: findOption("frontend", selection.frontend),
    backend: findOption("backend", selection.backend),
    database: findOption("database", selection.database),
    ai: findOption("ai", selection.ai),
  };
  const categoryMeta = buildCategoryPortMeta(selection);
  const resolvedInitial = resolveStackPorts(stackOptions, initialPorts || {});
  let currentPorts = activePortsObject(resolvedInitial);

  const blockedPorts = new Set();
  const trace = [];
  let finalFiles = null;
  let lastReport = null;
  let stopReason = "passed";
  let pendingChanges = [];

  for (let pass = 1; pass <= maxPasses; pass += 1) {
    finalFiles = resolvedPackId
      ? generateBusinessPackFiles({
          packId: resolvedPackId,
          projectName: selection.projectName,
          brandName,
          contact,
          ports: currentPorts,
        })
      : generateStackFiles({
          ...selection,
          ports: currentPorts,
        });

    lastReport = await preflightFn({
      selection: {
        frontend: selection.frontend,
        backend: selection.backend,
        database: selection.database,
        ai: selection.ai,
        ports: { ...currentPorts },
      },
    });

    const dockerOk = Boolean(lastReport?.docker?.ok);
    const composeOk = Boolean(lastReport?.compose?.ok);
    const collidingPorts = (lastReport?.ports || [])
      .filter((p) => !p.available)
      .map((p) => ({
        label: p.label,
        port: p.port,
        envVar: p.envVar || null,
        detail: p.detail || null,
      }));

    trace.push({
      pass,
      ports: { ...currentPorts },
      changedPorts: pendingChanges,
      preflightOk: Boolean(lastReport?.ok),
      dockerOk,
      composeOk,
      collidingPorts,
      summary: lastReport?.summary || "",
    });

    if (lastReport?.ok) {
      stopReason = "passed";
      break;
    }

    // Guardrail: stop early when Docker or Compose is missing/unreachable on the host.
    if (!dockerOk || !composeOk) {
      stopReason = "missing_runtime";
      break;
    }

    if (collidingPorts.length === 0) {
      stopReason = "preflight_failed";
      break;
    }

    if (pass >= maxPasses) {
      stopReason = "max_passes";
      break;
    }

    for (const collision of collidingPorts) {
      if (Number.isInteger(collision.port)) {
        blockedPorts.add(collision.port);
      }
    }

    const nextPorts = { ...currentPorts };
    const assignedPorts = new Set(Object.values(nextPorts));
    const nextChanges = [];

    for (const collision of collidingPorts) {
      const category = findCategoryForPortEntry(collision, categoryMeta, nextPorts);
      if (!category) continue;
      const fromPort = nextPorts[category];
      assignedPorts.delete(fromPort);
      const nextPort = allocateNextPort(fromPort, blockedPorts, assignedPorts);
      if (nextPort === null) continue;
      nextPorts[category] = nextPort;
      assignedPorts.add(nextPort);
      nextChanges.push({
        category,
        label: categoryMeta[category]?.label || category,
        envVar: categoryMeta[category]?.envVar || collision.envVar || null,
        from: fromPort,
        to: nextPort,
      });
    }

    if (nextChanges.length === 0) {
      stopReason = "preflight_failed";
      break;
    }

    currentPorts = nextPorts;
    pendingChanges = nextChanges;
  }

  return {
    ok: Boolean(lastReport?.ok),
    stopReason,
    passes: trace.length,
    maxPasses,
    plan,
    selection,
    ports: { ...currentPorts },
    files: finalFiles,
    preflight: lastReport,
    trace,
  };
}
