import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { PRESETS, STACK_OPTIONS } from "./catalog.js";
import { generateStackFiles } from "./generators.js";
import { BUSINESS_PACKS, generateBusinessPackFiles, getBusinessPacksMetadata } from "./packs.js";
import { startMcpStdioServer } from "./mcp.js";
import { planStackFromIdea } from "./planner.js";
import { formatPreflightReport, runPreflightChecks } from "./preflight.js";
import { formatDryRunPlan, safeWriteFiles } from "./safe-writer.js";
import { scanRepository } from "./scanner.js";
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
  --json                Output machine-readable JSON to stdout (and stderr on errors)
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
    json: false,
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
    } else if (token === "--json") {
      args.json = true;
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

async function promptChoice(rl, title, options) {
  console.log(`\n${title}`);
  options.forEach((opt, idx) => {
    console.log(`  ${idx + 1}. ${opt.label} — ${opt.description}`);
  });

  while (true) {
    const answer = (await rl.question(`Choose [1-${options.length}] (default 1): `)).trim();
    if (answer === "") return options[0].id;
    const num = Number(answer);
    if (Number.isInteger(num) && num >= 1 && num <= options.length) {
      return options[num - 1].id;
    }
    console.log(`Please enter a number between 1 and ${options.length}.`);
  }
}

async function runInteractiveWizard(baseArgs) {
  const rl = readline.createInterface({ input, output });
  try {
    console.log("\nDevStack Box — Apna Container Environment Chunein\n");

    const nameInput = (
      await rl.question(`Project name (${baseArgs.name || "my-devstack"}): `)
    ).trim();
    const projectName = nameInput || baseArgs.name || "my-devstack";

    const presetKeys = Object.keys(PRESETS);
    console.log("\nSetup Mode:");
    console.log("  1. Custom Stack (Frontend + Backend + DB + AI khud chunein)");
    console.log("  2. Idea Mode (Apna idea likhein, tool khud stack chunega)");
    presetKeys.forEach((key, idx) => {
      console.log(`  ${idx + 3}. Preset: ${PRESETS[key].label}`);
    });

    const modeRaw = (await rl.question(`Choose [1-${presetKeys.length + 2}] (default 1): `)).trim();
    const modeIdx = modeRaw === "" ? 1 : Number(modeRaw);

    if (modeIdx === 2) {
      const ideaText = (await rl.question("Describe your app idea: ")).trim();
      const plan = planStackFromIdea(ideaText, nameInput || baseArgs.name);
      console.log("\nPlanned Stack:");
      plan.rationale.forEach((r) => console.log(`  * ${r}`));
      return plan;
    }

    if (Number.isInteger(modeIdx) && modeIdx >= 3 && modeIdx <= presetKeys.length + 2) {
      const preset = PRESETS[presetKeys[modeIdx - 3]];
      return {
        projectName,
        frontend: preset.frontend,
        backend: preset.backend,
        database: preset.database,
        ai: preset.ai,
      };
    }

    const frontend = await promptChoice(rl, "1) Frontend Framework:", STACK_OPTIONS.frontend);
    const backend = await promptChoice(rl, "2) Backend Framework:", STACK_OPTIONS.backend);
    const database = await promptChoice(rl, "3) Database / Cache:", STACK_OPTIONS.database);
    const ai = await promptChoice(rl, "4) AI / Vector Layer:", STACK_OPTIONS.ai);

    return { projectName, frontend, backend, database, ai };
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
    if (args.json) {
      console.log(
        JSON.stringify(
          {
            presets: PRESETS,
            packs: getBusinessPacksMetadata(),
            options: STACK_OPTIONS,
          },
          null,
          2
        )
      );
    } else {
      console.log(formatCatalog());
    }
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
      selection = {
        frontend: args.frontend || preset.frontend,
        backend: args.backend || preset.backend,
        database: args.db || preset.database,
        ai: args.ai || preset.ai,
        ports,
      };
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
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatPreflightReport(report));
    }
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
    let writtenFiles = [];
    let writtenTo = null;

    if (!args.json) {
      console.log(`\nScanned: ${result.path}`);
      console.log("Detected Stack:", JSON.stringify(result.detected));
      if (result.signals.length > 0) {
        console.log("Signals:");
        result.signals.forEach((s) => console.log(`  - ${s}`));
      }
      console.log("\nPossibility Engine Suggestions:");
      result.possibilities.forEach((p) => console.log(`  * ${p}`));
    }

    const existingContainerFiles = [];
    if (result.existing?.hasDockerCompose) existingContainerFiles.push("docker-compose.yml");
    if (result.existing?.hasDevContainer) existingContainerFiles.push(".devcontainer/devcontainer.json");
    if (result.existing?.hasEnvExample) existingContainerFiles.push(".env.example");
    if (existingContainerFiles.length > 0 && !args.json) {
      console.log("\nWarning: Existing container files detected:");
      existingContainerFiles.forEach((file) =>
        console.log(`  ! ${file} (will block --write unless --force is passed)`)
      );
    }

    let dryRunPlan = null;
    if (args.write || args.dryRun) {
      if (result.sourceType === "github") {
        const dest = path.join(path.resolve(args.out || process.cwd()), result.detected.projectName);
        const outcome = await writeGeneratedFiles(dest, result.generatedFiles, {
          force: args.force,
          dryRun: args.dryRun,
        });
        writtenTo = dest;
        writtenFiles = outcome.written;
        if (outcome.dryRun) {
          dryRunPlan = outcome.plan;
          if (!args.json) {
            printDryRun("scan", dest, outcome.plan);
          }
        } else if (!args.json) {
          console.log(`\nWrote ${outcome.written.length} container files to ${dest}`);
        }
      } else {
        const targetFiles = [
          "docker-compose.yml",
          ".devcontainer/devcontainer.json",
          ".env.example",
          "db/migrate.sh",
          "db/migrations/001_initial.sql",
        ];
        const filesToWrite = {};
        for (const rel of targetFiles) {
          if (result.generatedFiles[rel]) {
            filesToWrite[rel] = result.generatedFiles[rel];
          }
        }
        const outcome = await writeGeneratedFiles(result.path, filesToWrite, {
          force: args.force,
          dryRun: args.dryRun,
        });
        writtenTo = result.path;
        writtenFiles = outcome.written;
        if (outcome.dryRun) {
          dryRunPlan = outcome.plan;
          if (!args.json) {
            printDryRun("scan", result.path, outcome.plan);
          }
        } else if (!args.json) {
          for (const rel of outcome.written) {
            console.log(`  Wrote: ${rel}`);
          }
        }
      }
    } else if (!args.json) {
      console.log("\nRun with --write to write docker-compose.yml and .devcontainer (or --dry-run to preview).");
    }

    if (args.json) {
      console.log(
        JSON.stringify(
          {
            sourceType: result.sourceType,
            path: result.path,
            detected: result.detected,
            signals: result.signals,
            possibilities: result.possibilities,
            fileCount: Object.keys(result.generatedFiles).length,
            files: Object.keys(result.generatedFiles),
            written: Boolean(args.write && !args.dryRun),
            ...(dryRunPlan ? { dryRun: true, plan: dryRunPlan } : {}),
            writtenFiles,
            writtenTo,
          },
          null,
          2
        )
      );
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
    if (args.json) {
      console.log(
        JSON.stringify(
          {
            packId: args.pack,
            projectName,
            targetDir,
            ...(outcome.dryRun ? { dryRun: true, plan: outcome.plan } : {}),
            fileCount: outcome.written.length,
            files: outcome.written,
          },
          null,
          2
        )
      );
      return;
    }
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
  let plan = null;
  const hasStackFlags = Boolean(
    args.idea || args.preset || args.frontend || args.backend || args.db || args.ai
  );

  if (args.idea) {
    plan = planStackFromIdea(args.idea, args.name);
    if (!args.json) {
      console.log("\nPlanned Stack from Idea:");
      for (const reason of plan.rationale) {
        console.log(`  * ${reason}`);
      }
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
    if (args.json) {
      throw new Error(
        "Interactive wizard mode does not support --json. Specify a command flag such as --doctor, --list, --scan, --pack, --idea, --preset, or stack flags."
      );
    }
    selection = await runInteractiveWizard(args);
  }

  const outBase = path.resolve(args.out || process.cwd());
  const targetDir = path.join(outBase, selection.projectName);
  const files = generateStackFiles({ ...selection, ports: portOverrides });
  const outcome = await writeGeneratedFiles(targetDir, files, {
    force: args.force,
    dryRun: args.dryRun,
  });

  if (args.json) {
    console.log(
      JSON.stringify(
        {
          projectName: selection.projectName,
          targetDir,
          preset: args.preset || null,
          stack: {
            frontend: selection.frontend,
            backend: selection.backend,
            database: selection.database,
            ai: selection.ai,
          },
          ...(plan ? { rationale: plan.rationale } : {}),
          ...(outcome.dryRun ? { dryRun: true, plan: outcome.plan } : {}),
          fileCount: outcome.written.length,
          files: outcome.written,
        },
        null,
        2
      )
    );
    return;
  }

  if (outcome.dryRun) {
    printDryRun(selection.projectName, targetDir, outcome.plan);
    return;
  }

  console.log(`\nCreated "${selection.projectName}" at ${targetDir}`);
  console.log(`Generated ${outcome.written.length} files:`);
  for (const file of outcome.written) {
    console.log(`  - ${file}`);
  }
  console.log("\nNext steps:");
  console.log(`  cd ${selection.projectName}`);
  console.log("  cp .env.example .env");
  console.log("  docker compose up --build\n");
}
