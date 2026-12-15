import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { findOption, PRESETS, STACK_OPTIONS } from "./catalog.js";
import { generateStackFiles } from "./generators.js";
import { BUSINESS_PACKS, generateBusinessPackFiles } from "./packs.js";
import { startMcpStdioServer } from "./mcp.js";
import { planStackFromIdea } from "./planner.js";
import { formatPreflightReport, runPreflightChecks } from "./preflight.js";
import { formatDryRunPlan, safeWriteFiles } from "./safe-writer.js";
import { scanRepository, selectLocalScanContainerFiles } from "./scanner.js";
import { startStudioServer } from "./studio.js";

const HELP_TEXT = `
devstack-box — Modular Docker & DevContainer Stack Generator

Usage:
  devstack                                  Run interactive setup wizard
  devstack --doctor [dir]                   Run Docker, Compose, and port preflight checks
  devstack --mcp                            Start JSON-RPC 2.0 MCP stdio server
  devstack --ui [--port 4173]               Launch Browser Studio UI
  devstack --scan <dir|github-url> [--write] Scan local folder or GitHub repo
  devstack --pack <name> [--brand "<Name>"] Generate white-label Business-in-a-Box
  devstack --idea "<description>"           Auto-pick stack from your app idea
  devstack --preset <name> [--name <app>]   Generate from a curated preset
  devstack --frontend <id> --backend <id>   Build a custom container stack
  devstack --list                           Show all presets, packs & stack options
  devstack --help                           Show this help message

Options:
  --doctor [dir]        Verify Docker daemon, Compose CLI, ports, and optional project Compose file
  --mcp                 Run as an MCP stdio server for AI agents
  --ui                  Start local Browser Studio web interface
  --port <num>          Port for Browser Studio UI (default: 4173)
  --scan <target>       Local folder path, owner/repo, or GitHub URL
  --write               Write container files to repo (or --out folder for GitHub URL)
  --pack <name>         Business pack (${Object.keys(BUSINESS_PACKS).join(", ")})
  --brand "<Name>"      Business name for white-label packs
  --phone "<Phone>"     Contact / WhatsApp number for white-label packs
  --idea "<text>"       Describe your project (English/Hinglish) to auto-select stack
  --name <project>      Project folder & name (default: my-devstack)
  --out <dir>           Parent output directory (default: current directory)
  --preset <name>       Use preset (${Object.keys(PRESETS).join(", ")})
  --frontend <id>       ${STACK_OPTIONS.frontend.map((o) => o.id).join(" | ")}
  --backend <id>        ${STACK_OPTIONS.backend.map((o) => o.id).join(" | ")}
  --db <id>             ${STACK_OPTIONS.database.map((o) => o.id).join(" | ")}
  --ai <id>             ${STACK_OPTIONS.ai.map((o) => o.id).join(" | ")}
  --frontend-port <num> Override host port for frontend service
  --backend-port <num>  Override host port for backend service
  --db-port <num>       Override host port for database service
  --ai-port <num>       Override host port for AI service
  --dry-run             Preview planned file actions (create, overwrite, unchanged) without writing
  --force               Overwrite existing target files without blocking
`;

export function parseArgs(argv) {
  const args = {
    force: false,
    dryRun: false,
    list: false,
    help: false,
    ui: false,
    write: false,
    mcp: false,
    doctor: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--help" || token === "-h") {
      args.help = true;
    } else if (token === "--list" || token === "-l") {
      args.list = true;
    } else if (token === "--force" || token === "-f") {
      args.force = true;
    } else if (token === "--dry-run") {
      args.dryRun = true;
    } else if (token === "--ui") {
      args.ui = true;
    } else if (token === "--mcp") {
      args.mcp = true;
    } else if (token === "--write") {
      args.write = true;
    } else if (token === "--doctor") {
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        args.doctor = next;
        i += 1;
      } else {
        args.doctor = true;
      }
    } else if (token.startsWith("--")) {
      const key = token.slice(2);
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) {
        throw new Error(`Missing value for flag ${token}`);
      }
      args[key] = value;
      i += 1;
    } else {
      throw new Error(`Unexpected argument: ${token}`);
    }
  }
  return args;
}

function extractPortOverrides(args) {
  const ports = {};
  if (args["frontend-port"] !== undefined) ports.frontend = args["frontend-port"];
  if (args["backend-port"] !== undefined) ports.backend = args["backend-port"];
  if (args["db-port"] !== undefined) ports.database = args["db-port"];
  if (args["database-port"] !== undefined) ports.database = args["database-port"];
  if (args["ai-port"] !== undefined) ports.ai = args["ai-port"];
  return Object.keys(ports).length > 0 ? ports : undefined;
}

function formatCatalog() {
  const lines = ["\n=== Curated Presets ==="];
  for (const [key, preset] of Object.entries(PRESETS)) {
    lines.push(`  - ${key.padEnd(18)} ${preset.label}`);
  }
  lines.push("\n=== Business-in-a-Box Packs ===");
  for (const [key, pack] of Object.entries(BUSINESS_PACKS)) {
    lines.push(`  - ${key.padEnd(18)} ${pack.label}`);
  }
  for (const [category, options] of Object.entries(STACK_OPTIONS)) {
    lines.push(`\n=== ${category.toUpperCase()} ===`);
    for (const opt of options) {
      lines.push(`  - ${opt.id.padEnd(16)} ${opt.label} (${opt.description})`);
    }
  }
  return lines.join("\n") + "\n";
}

async function promptChoice(rl, title, options, log = console.log) {
  log(`\n${title}`);
  options.forEach((opt, idx) => {
    const desc = opt.description ? ` — ${opt.description}` : "";
    log(`  ${idx + 1}. ${opt.label}${desc}`);
  });

  while (true) {
    const answer = (await rl.question(`Choose [1-${options.length}] (default 1): `)).trim();
    if (answer === "") return options[0].id;
    const num = Number(answer);
    if (Number.isInteger(num) && num >= 1 && num <= options.length) {
      return options[num - 1].id;
    }
    log(`Please enter a number between 1 and ${options.length}.`);
  }
}

const PORT_SERVICE_LABELS = {
  frontend: "Frontend",
  backend: "Backend",
  database: "Database",
  ai: "AI",
};

async function promptPortOverrides(rl, stack, log = console.log) {
  const activeServices = [];
  for (const category of ["frontend", "backend", "database", "ai"]) {
    const selectedId = stack[category] || "none";
    const opt = findOption(category, selectedId);
    if (opt && opt.port) {
      activeServices.push({ category, label: PORT_SERVICE_LABELS[category], defaultPort: opt.port });
    }
  }

  if (activeServices.length === 0) {
    return undefined;
  }

  const customizeRaw = (await rl.question("\nOverride default host ports? (y/N): ")).trim().toLowerCase();
  if (customizeRaw !== "y" && customizeRaw !== "yes") {
    return undefined;
  }

  const overrides = {};
  for (const svc of activeServices) {
    while (true) {
      const answer = (
        await rl.question(`  ${svc.label} host port (default ${svc.defaultPort}): `)
      ).trim();
      if (answer === "") break;
      const parsed = Number(answer);
      if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
        overrides[svc.category] = parsed;
        break;
      }
      log("  Please enter a valid port number between 1 and 65535, or press Enter for default.");
    }
  }

  return Object.keys(overrides).length > 0 ? overrides : undefined;
}

function createPromptSession(rlInput, rlOutput) {
  const rl = readline.createInterface({ input: rlInput, output: rlOutput });
  const bufferedLines = [];
  const waiters = [];
  let closed = false;

  rl.on("line", (line) => {
    if (waiters.length > 0) {
      const { resolve } = waiters.shift();
      resolve(line);
    } else {
      bufferedLines.push(line);
    }
  });

  rl.on("close", () => {
    closed = true;
    while (waiters.length > 0) {
      const { resolve } = waiters.shift();
      resolve("");
    }
  });

  return {
    question(promptText) {
      rlOutput.write(promptText);
      if (bufferedLines.length > 0) {
        return Promise.resolve(bufferedLines.shift());
      }
      if (closed) {
        return Promise.resolve("");
      }
      return new Promise((resolve) => {
        waiters.push({ resolve });
      });
    },
    close() {
      rl.close();
    },
  };
}

export async function runInteractiveWizard(baseArgs = {}, io = {}) {
  const rlInput = io.input || input;
  const rlOutput = io.output || output;
  const log = io.output
    ? (msg = "") => {
        rlOutput.write(`${msg}\n`);
      }
    : console.log;

  const rl = createPromptSession(rlInput, rlOutput);
  try {
    log("\nDevStack Box — Interactive Container Environment Setup\n");

    const nameInput = (
      await rl.question(`Project name (${baseArgs.name || "my-devstack"}): `)
    ).trim();
    const projectName = nameInput || baseArgs.name || "my-devstack";

    const presetKeys = Object.keys(PRESETS);
    const totalModes = presetKeys.length + 3;
    log("\nSetup Mode:");
    log("  1. Custom Stack (Choose Frontend, Backend, Database, and AI)");
    log("  2. Idea Mode (Describe your app idea to auto-select a stack)");
    log("  3. Business Pack (Choose a white-label Business-in-a-Box pack)");
    presetKeys.forEach((key, idx) => {
      log(`  ${idx + 4}. Preset: ${PRESETS[key].label}`);
    });

    let modeIdx;
    while (true) {
      const modeRaw = (await rl.question(`Choose [1-${totalModes}] (default 1): `)).trim();
      if (modeRaw === "") {
        modeIdx = 1;
        break;
      }
      const parsed = Number(modeRaw);
      if (Number.isInteger(parsed) && parsed >= 1 && parsed <= totalModes) {
        modeIdx = parsed;
        break;
      }
      log(`Please enter a number between 1 and ${totalModes}.`);
    }

    if (modeIdx === 2) {
      const ideaText = (await rl.question("Describe your app idea: ")).trim();
      const plan = planStackFromIdea(ideaText, nameInput || baseArgs.name);
      log("\nPlanned Stack:");
      plan.rationale.forEach((r) => log(`  * ${r}`));
      const ports = await promptPortOverrides(rl, plan, log);
      return {
        mode: "stack",
        projectName: plan.projectName,
        frontend: plan.frontend,
        backend: plan.backend,
        database: plan.database,
        ai: plan.ai,
        rationale: plan.rationale,
        ports,
      };
    }

    if (modeIdx === 3) {
      const packOptions = Object.entries(BUSINESS_PACKS).map(([id, pack]) => ({
        id,
        label: `${id} — ${pack.label}`,
        description: "",
      }));
      const packId = await promptChoice(rl, "Choose Business Pack:", packOptions, log);
      const pack = BUSINESS_PACKS[packId];
      const brandInput = (await rl.question(`Brand name (${pack.defaultBrand}): `)).trim();
      const contactInput = (await rl.question(`Contact number (${pack.defaultContact}): `)).trim();
      const ports = await promptPortOverrides(rl, pack.stack, log);
      return {
        mode: "pack",
        packId,
        projectName: nameInput || baseArgs.name || packId,
        brandName: brandInput || pack.defaultBrand,
        contact: contactInput || pack.defaultContact,
        ports,
      };
    }

    if (modeIdx >= 4 && modeIdx <= totalModes) {
      const preset = PRESETS[presetKeys[modeIdx - 4]];
      const ports = await promptPortOverrides(rl, preset, log);
      return {
        mode: "stack",
        projectName,
        frontend: preset.frontend,
        backend: preset.backend,
        database: preset.database,
        ai: preset.ai,
        ports,
      };
    }

    const frontend = await promptChoice(rl, "1) Frontend Framework:", STACK_OPTIONS.frontend, log);
    const backend = await promptChoice(rl, "2) Backend Framework:", STACK_OPTIONS.backend, log);
    const database = await promptChoice(rl, "3) Database / Cache:", STACK_OPTIONS.database, log);
    const ai = await promptChoice(rl, "4) AI / Vector Layer:", STACK_OPTIONS.ai, log);
    const stack = { projectName, frontend, backend, database, ai };
    const ports = await promptPortOverrides(rl, stack, log);

    return { mode: "stack", ...stack, ports };
  } finally {
    rl.close();
  }
}

function printDryRun(label, targetDir, plan) {
  console.log(`\nDry run (${label}) for ${targetDir} — no files written:`);
  for (const line of formatDryRunPlan(plan)) {
    console.log(line);
  }
}

async function writeGeneratedFiles(targetDir, files, { force = false, dryRun = false } = {}) {
  return safeWriteFiles(targetDir, files, { force, dryRun });
}

export async function runCli(argv) {
  const args = parseArgs(argv);

  if (args.help) {
    console.log(HELP_TEXT);
    return;
  }

  if (args.list) {
    console.log(formatCatalog());
    return;
  }

  if (args.doctor) {
    const ports = extractPortOverrides(args);
    let selection = null;
    if (args.preset) {
      const preset = PRESETS[args.preset];
      if (!preset) {
        throw new Error(
          `Unknown preset "${args.preset}". Valid presets: ${Object.keys(PRESETS).join(", ")}`
        );
      }
      selection = { ...preset, ports };
    } else if (args.frontend || args.backend || args.db || args.ai) {
      selection = {
        frontend: args.frontend || "none",
        backend: args.backend || "none",
        database: args.db || "none",
        ai: args.ai || "none",
        ports,
      };
    }

    const report = await runPreflightChecks({
      projectDir: typeof args.doctor === "string" ? args.doctor : null,
      selection,
    });
    console.log(formatPreflightReport(report));
    if (!report.ok) {
      process.exitCode = 1;
    }
    return;
  }

  if (args.mcp) {
    await startMcpStdioServer();
    return;
  }

  if (args.ui) {
    const port = args.port ? Number(args.port) : 4173;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Invalid port "${args.port}"`);
    }
    await startStudioServer({ port, outDir: args.out || process.cwd() });
    return;
  }

  if (args.scan) {
    const result = await scanRepository(args.scan);
    console.log(`\nScanned: ${result.path}`);
    console.log("Detected Stack:", JSON.stringify(result.detected));
    if (result.signals.length > 0) {
      console.log("Signals:");
      result.signals.forEach((s) => console.log(`  - ${s}`));
    }
    console.log("\nPossibility Engine Suggestions:");
    result.possibilities.forEach((p) => console.log(`  * ${p}`));

    const existingContainerFiles = [];
    if (result.existing?.hasDockerCompose) existingContainerFiles.push("docker-compose.yml");
    if (result.existing?.hasDevContainer) existingContainerFiles.push(".devcontainer/devcontainer.json");
    if (result.existing?.hasEnvExample) existingContainerFiles.push(".env.example");
    if (existingContainerFiles.length > 0) {
      console.log("\nWarning: Existing container files detected:");
      existingContainerFiles.forEach((file) =>
        console.log(`  ! ${file} (will block --write unless --force is passed)`)
      );
    }

    if (args.write || args.dryRun) {
      if (result.sourceType === "github") {
        const dest = path.join(path.resolve(args.out || process.cwd()), result.detected.projectName);
        const outcome = await writeGeneratedFiles(dest, result.generatedFiles, {
          force: args.force,
          dryRun: args.dryRun,
        });
        if (outcome.dryRun) {
          printDryRun("scan", dest, outcome.plan);
        } else {
          console.log(`\nWrote ${outcome.written.length} container files to ${dest}`);
        }
      } else {
        const filesToWrite = selectLocalScanContainerFiles(result.generatedFiles);
        const outcome = await writeGeneratedFiles(result.path, filesToWrite, {
          force: args.force,
          dryRun: args.dryRun,
        });
        if (outcome.dryRun) {
          printDryRun("scan", result.path, outcome.plan);
        } else {
          for (const rel of outcome.written) {
            console.log(`  Wrote: ${rel}`);
          }
        }
      }
    } else {
      console.log("\nRun with --write to write docker-compose.yml and .devcontainer (or --dry-run to preview).");
    }
    return;
  }

  const portOverrides = extractPortOverrides(args);

  if (args.pack) {
    const projectName = args.name || args.pack;
    const files = generateBusinessPackFiles({
      packId: args.pack,
      projectName,
      brandName: args.brand,
      contact: args.phone,
      ports: portOverrides,
    });
    const outBase = path.resolve(args.out || process.cwd());
    const targetDir = path.join(outBase, projectName);
    const outcome = await writeGeneratedFiles(targetDir, files, {
      force: args.force,
      dryRun: args.dryRun,
    });
    if (outcome.dryRun) {
      printDryRun(`pack "${args.pack}"`, targetDir, outcome.plan);
      return;
    }
    console.log(`\nCreated Business Pack "${args.pack}" at ${targetDir} (${outcome.written.length} files)`);
    console.log("\nNext steps:");
    console.log(`  cd ${projectName}`);
    console.log("  cp .env.example .env");
    console.log("  docker compose up --build\n");
    return;
  }

  let selection;
  const hasStackFlags = Boolean(
    args.idea || args.preset || args.frontend || args.backend || args.db || args.ai
  );

  if (args.idea) {
    const plan = planStackFromIdea(args.idea, args.name);
    console.log("\nPlanned Stack from Idea:");
    for (const reason of plan.rationale) {
      console.log(`  * ${reason}`);
    }
    selection = {
      projectName: plan.projectName,
      frontend: args.frontend || plan.frontend,
      backend: args.backend || plan.backend,
      database: args.db || plan.database,
      ai: args.ai || plan.ai,
    };
  } else if (args.preset) {
    const preset = PRESETS[args.preset];
    if (!preset) {
      throw new Error(
        `Unknown preset "${args.preset}". Valid presets: ${Object.keys(PRESETS).join(", ")}`
      );
    }
    selection = {
      projectName: args.name || args.preset,
      frontend: args.frontend || preset.frontend,
      backend: args.backend || preset.backend,
      database: args.db || preset.database,
      ai: args.ai || preset.ai,
    };
  } else if (hasStackFlags) {
    selection = {
      projectName: args.name || "my-devstack",
      frontend: args.frontend || "none",
      backend: args.backend || "none",
      database: args.db || "none",
      ai: args.ai || "none",
    };
  } else {
    selection = await runInteractiveWizard(args);
  }

  const outBase = path.resolve(args.out || process.cwd());
  const targetDir = path.join(outBase, selection.projectName);
  const mergedPorts =
    selection.ports || portOverrides
      ? { ...(selection.ports || {}), ...(portOverrides || {}) }
      : undefined;
  const files =
    selection.mode === "pack"
      ? generateBusinessPackFiles({
          packId: selection.packId,
          projectName: selection.projectName,
          brandName: selection.brandName,
          contact: selection.contact,
          ports: mergedPorts,
        })
      : generateStackFiles({ ...selection, ports: mergedPorts });
  const outcome = await writeGeneratedFiles(targetDir, files, {
    force: args.force,
    dryRun: args.dryRun,
  });

  if (outcome.dryRun) {
    printDryRun(
      selection.mode === "pack" ? `pack "${selection.packId}"` : selection.projectName,
      targetDir,
      outcome.plan
    );
    return;
  }

  if (selection.mode === "pack") {
    console.log(
      `\nCreated Business Pack "${selection.packId}" at ${targetDir} (${outcome.written.length} files)`
    );
  } else {
    console.log(`\nCreated "${selection.projectName}" at ${targetDir}`);
    console.log(`Generated ${outcome.written.length} files:`);
    for (const file of outcome.written) {
      console.log(`  - ${file}`);
    }
  }
  console.log("\nNext steps:");
  console.log(`  cd ${selection.projectName}`);
  console.log("  cp .env.example .env");
  console.log("  docker compose up --build\n");
}
