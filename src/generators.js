import crypto from "node:crypto";
import { findOption } from "./catalog.js";
import { AI_TEMPLATES, BACKEND_TEMPLATES, FRONTEND_TEMPLATES } from "./templates.js";

function generateSecret() {
  return crypto.randomBytes(16).toString("hex");
}

const NODE_SERVICE_IDS = new Set(["tailwind", "nextjs", "express"]);

const DOCKERIGNORE_CONTENT = [
  "node_modules/",
  ".next/",
  ".venv/",
  "__pycache__/",
  "*.pyc",
  ".git/",
  ".gitignore",
  ".env",
  ".env.*",
  "dist/",
  "",
].join("\n");

function parsePortOverride(value, label) {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  const num =
    typeof value === "number"
      ? value
      : /^\d+$/.test(String(value).trim())
        ? Number(String(value).trim())
        : NaN;
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    throw new Error(`Invalid ${label} port "${value}". Expected an integer between 1 and 65535.`);
  }
  return num;
}

export function resolveStackPorts({ frontend, backend, database, ai }, rawPorts = {}) {
  const overrides = rawPorts && typeof rawPorts === "object" ? rawPorts : {};
  const frontendOverride = parsePortOverride(overrides.frontend, "frontend");
  const backendOverride = parsePortOverride(overrides.backend, "backend");
  const databaseOverride = parsePortOverride(overrides.database ?? overrides.db, "database");
  const aiOverride = parsePortOverride(overrides.ai, "ai");

  return {
    frontend: frontend.id !== "none" ? frontendOverride ?? frontend.port : null,
    backend: backend.id !== "none" ? backendOverride ?? backend.port : null,
    database: database.id !== "none" ? databaseOverride ?? database.port : null,
    ai: ai.id !== "none" ? aiOverride ?? ai.port : null,
  };
}

const DB_COMPOSE_SPECS = {
  postgres: {
    environment: [
      "POSTGRES_USER: ${POSTGRES_USER:-appuser}",
      "POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD in .env}",
      "POSTGRES_DB: ${POSTGRES_DB:-appdb}",
    ],
    volumes: [
      "postgres_data:/var/lib/postgresql/data",
      "./db/migrations:/db/migrations:ro",
      "./db/migrate.sh:/db/migrate.sh:ro",
    ],
    healthcheck: [
      'test: ["CMD-SHELL", "pg_isready -U ${POSTGRES_USER:-appuser} -d ${POSTGRES_DB:-appdb}"]',
      "interval: 10s",
      "timeout: 5s",
      "retries: 5",
    ],
    volume: "  postgres_data:",
    buildEnvLines: (meta) => {
      const password = generateSecret();
      return [
        "POSTGRES_USER=appuser",
        `POSTGRES_PASSWORD=${password}`,
        "POSTGRES_DB=appdb",
        `DATABASE_URL=postgresql://appuser:${password}@postgres:${meta.containerPort}/appdb`,
      ];
    },
  },

  mongodb: {
    environment: [
      "MONGO_INITDB_ROOT_USERNAME: ${MONGO_INITDB_ROOT_USERNAME:-appuser}",
      "MONGO_INITDB_ROOT_PASSWORD: ${MONGO_INITDB_ROOT_PASSWORD:?Set MONGO_INITDB_ROOT_PASSWORD in .env}",
    ],
    volumes: ["mongo_data:/data/db"],
    healthcheck: [
      'test: ["CMD", "mongosh", "--quiet", "--eval", "db.adminCommand(\'ping\').ok"]',
      "interval: 10s",
      "timeout: 5s",
      "retries: 5",
    ],
    volume: "  mongo_data:",
    buildEnvLines: (meta) => {
      const password = generateSecret();
      return [
        "MONGO_INITDB_ROOT_USERNAME=appuser",
        `MONGO_INITDB_ROOT_PASSWORD=${password}`,
        `MONGO_URI=mongodb://appuser:${password}@mongodb:${meta.containerPort}/appdb?authSource=admin`,
      ];
    },
  },

  redis: {
    command:
      '["redis-server", "--appendonly", "yes", "--requirepass", "${REDIS_PASSWORD:?Set REDIS_PASSWORD in .env}"]',
    environment: ["REDIS_PASSWORD: ${REDIS_PASSWORD:?Set REDIS_PASSWORD in .env}"],
    volumes: ["redis_data:/data"],
    healthcheck: [
      'test: ["CMD-SHELL", \'REDISCLI_AUTH="$$REDIS_PASSWORD" redis-cli ping | grep PONG\']',
      "interval: 10s",
      "timeout: 5s",
      "retries: 5",
    ],
    volume: "  redis_data:",
    buildEnvLines: (meta) => {
      const password = generateSecret();
      return [
        `REDIS_PASSWORD=${password}`,
        `REDIS_URL=redis://:${password}@redis:${meta.containerPort}`,
      ];
    },
  },
};

const AI_COMPOSE_SPECS = {
  ollama: {
    volumes: ["ollama_data:/root/.ollama"],
    healthcheck: [
      'test: ["CMD", "ollama", "list"]',
      "interval: 10s",
      "timeout: 5s",
      "retries: 10",
      "start_period: 10s",
    ],
    extraServices: (meta) => [
      "  ollama-init:",
      `    image: ${meta.image}`,
      '    restart: "no"',
      "    environment:",
      `      OLLAMA_HOST: http://ollama:${meta.containerPort}`,
      "      OLLAMA_MODEL: ${OLLAMA_MODEL:-llama3.2:1b}",
      '    entrypoint: ["/bin/sh", "-c"]',
      "    command:",
      '      - \'ollama pull "$$OLLAMA_MODEL"\'',
      "    depends_on:",
      "      ollama:",
      "        condition: service_healthy",
      "    networks:",
      "      - devstack-net",
    ],
    volume: "  ollama_data:",
    buildEnvLines: (meta) => [
      `OLLAMA_BASE_URL=http://ollama:${meta.containerPort}`,
      "OLLAMA_MODEL=llama3.2:1b",
    ],
  },

  chromadb: {
    volumes: ["chroma_data:/chroma/chroma"],
    healthcheck: [
      'test: ["CMD", "python3", "-c", "import urllib.request; urllib.request.urlopen(\'http://127.0.0.1:8000/api/v2/heartbeat\', timeout=3)"]',
      "interval: 10s",
      "timeout: 5s",
      "retries: 5",
    ],
    volume: "  chroma_data:",
    buildEnvLines: (meta) => [`CHROMA_URL=http://chromadb:${meta.containerPort}`],
  },

  "langchain-api": {
    serviceName: "ai-service",
    build: "./ai-service",
    envFile: [".env"],
    volumes: ["./ai-service:/app"],
    healthcheck: [
      'test: ["CMD", "python", "-c", "import urllib.request; urllib.request.urlopen(\'http://127.0.0.1:8100/health\', timeout=3)"]',
      "interval: 10s",
      "timeout: 5s",
      "retries: 5",
    ],
    volume: null,
    buildEnvLines: () => [
      "AI_PROVIDER=gemini",
      "GEMINI_API_KEY=your-gemini-api-key",
      "OPENAI_API_KEY=your-openai-api-key",
    ],
  },
};

function buildCatalogComposeService(meta, spec, hostPort = meta.port) {
  const serviceName = spec.serviceName || meta.id;
  const resolvedHostPort = hostPort ?? meta.port;
  const portMapping = meta.portEnvVar
    ? `127.0.0.1:\${${meta.portEnvVar}:-${resolvedHostPort}}:${meta.containerPort}`
    : `127.0.0.1:${resolvedHostPort}:${meta.containerPort}`;
  const lines = [
    `  ${serviceName}:`,
    spec.build ? `    build: ${spec.build}` : `    image: ${meta.image}`,
    "    restart: unless-stopped",
  ];

  if (spec.command) {
    lines.push(`    command: ${spec.command}`);
  }

  if (spec.environment && spec.environment.length > 0) {
    lines.push("    environment:");
    for (const entry of spec.environment) {
      lines.push(`      ${entry}`);
    }
  }

  lines.push("    ports:", `      - "${portMapping}"`);

  if (spec.envFile && spec.envFile.length > 0) {
    lines.push("    env_file:");
    for (const entry of spec.envFile) {
      lines.push(`      - ${entry}`);
    }
  }

  if (spec.volumes && spec.volumes.length > 0) {
    lines.push("    volumes:");
    for (const entry of spec.volumes) {
      lines.push(`      - ${entry}`);
    }
  }

  if (spec.healthcheck && spec.healthcheck.length > 0) {
    lines.push("    healthcheck:");
    for (const entry of spec.healthcheck) {
      lines.push(`      ${entry}`);
    }
  }

  lines.push("    networks:", "      - devstack-net");

  if (spec.extraServices) {
    lines.push("", ...spec.extraServices(meta));
  }

  const envLines = [
    ...(meta.portEnvVar ? [`${meta.portEnvVar}=${resolvedHostPort}`] : []),
    ...(spec.buildEnvLines ? spec.buildEnvLines(meta) : []),
  ];

  return {
    lines,
    volume: spec.volume ?? null,
    envLines,
  };
}

function buildServiceHealthcheck(name, meta) {
  const probePath = name === "backend" ? "/health" : "/";
  const url = `http://127.0.0.1:${meta.containerPort}${probePath}`;
  if (meta.id === "fastapi") {
    return [
      "    healthcheck:",
      `      test: ["CMD", "python", "-c", "import urllib.request; urllib.request.urlopen('${url}', timeout=3)"]`,
      "      interval: 10s",
      "      timeout: 5s",
      "      retries: 5",
    ];
  }

  const lines = [
    "    healthcheck:",
    `      test: ["CMD-SHELL", "wget -q -O /dev/null ${url} || exit 1"]`,
    "      interval: 10s",
    "      timeout: 5s",
    "      retries: 5",
  ];
  if (meta.id === "nextjs") {
    lines.push("      start_period: 15s");
  }
  return lines;
}

function buildComposeService(name, buildDir, meta, dependsOn, envVars = [], hostPort = meta.port) {
  const portMapping = meta.portEnvVar
    ? `\${${meta.portEnvVar}:-${hostPort}}:${meta.containerPort}`
    : `${hostPort}:${meta.containerPort}`;
  const lines = [
    `  ${name}:`,
    `    build: ./${buildDir}`,
    "    restart: unless-stopped",
    "    ports:",
    `      - "${portMapping}"`,
    "    volumes:",
    `      - ./${buildDir}:/app`,
  ];

  if (meta.id === "bootstrap") {
    // Nginx serves static files instead of /app
    lines[lines.length - 1] = `      - ./${buildDir}:/usr/share/nginx/html:ro`;
  } else if (NODE_SERVICE_IDS.has(meta.id)) {
    // Preserve image-installed node_modules under the host bind mount
    lines.push("      - /app/node_modules");
  }

  if (envVars.length > 0) {
    lines.push("    environment:");
    for (const entry of envVars) {
      lines.push(`      ${entry}`);
    }
  }

  lines.push(...buildServiceHealthcheck(name, meta));

  if (dependsOn.length > 0) {
    lines.push("    depends_on:");
    for (const dep of dependsOn) {
      const depService = typeof dep === "string" ? dep : dep.service;
      const depCondition = typeof dep === "string" ? "service_healthy" : dep.condition || "service_healthy";
      lines.push(`      ${depService}:`, `        condition: ${depCondition}`);
    }
  }

  lines.push("    networks:", "      - devstack-net");
  return lines;
}

function buildDockerCompose({ frontend, backend, database, ai, ports }) {
  const serviceBlocks = [];
  const volumes = [];
  const envLines = [];

  if (database.id !== "none") {
    const dbSpec = buildCatalogComposeService(database, DB_COMPOSE_SPECS[database.id], ports.database);
    serviceBlocks.push(dbSpec.lines.join("\n"));
    if (dbSpec.volume) volumes.push(dbSpec.volume);
    envLines.push(...dbSpec.envLines);
  }

  if (ai.id !== "none") {
    const aiSpec = buildCatalogComposeService(ai, AI_COMPOSE_SPECS[ai.id], ports.ai);
    serviceBlocks.push(aiSpec.lines.join("\n"));
    if (aiSpec.volume) volumes.push(aiSpec.volume);
    envLines.push(...aiSpec.envLines);
  }

  const backendDeps = [];
  if (database.id !== "none") {
    backendDeps.push({ service: database.id, condition: "service_healthy" });
  }
  if (ai.id === "ollama") {
    backendDeps.push(
      { service: "ollama", condition: "service_healthy" },
      { service: "ollama-init", condition: "service_completed_successfully" }
    );
  } else if (ai.id !== "none") {
    backendDeps.push({
      service: ai.id === "langchain-api" ? "ai-service" : ai.id,
      condition: "service_healthy",
    });
  }

  const backendEnv = [];
  if (ai.id === "ollama") {
    backendEnv.push(
      `OLLAMA_BASE_URL: \${OLLAMA_BASE_URL:-http://ollama:${ai.containerPort}}`,
      "OLLAMA_MODEL: ${OLLAMA_MODEL:-llama3.2:1b}"
    );
  } else if (ai.id === "chromadb") {
    backendEnv.push(`CHROMA_URL: \${CHROMA_URL:-http://chromadb:${ai.containerPort}}`);
  }

  if (backend.id !== "none") {
    serviceBlocks.unshift(
      buildComposeService("backend", "backend", backend, backendDeps, backendEnv, ports.backend).join("\n")
    );
    envLines.unshift(`BACKEND_PORT=${ports.backend}`, `PORT=${backend.containerPort}`);
  }

  const frontendDeps = backend.id !== "none" ? [{ service: "backend", condition: "service_healthy" }] : [];
  if (frontend.id !== "none") {
    serviceBlocks.unshift(
      buildComposeService("frontend", "frontend", frontend, frontendDeps, [], ports.frontend).join("\n")
    );
    envLines.unshift(`FRONTEND_PORT=${ports.frontend}`);
  }

  const composeSections = [
    "services:",
    serviceBlocks.length > 0
      ? serviceBlocks.join("\n\n")
      : "  # Add your custom services here\n  workspace:\n    image: alpine:latest\n    command: sleep infinity\n    networks:\n      - devstack-net",
    "",
    "networks:",
    "  devstack-net:",
    "    driver: bridge",
  ];

  if (volumes.length > 0) {
    composeSections.push("", "volumes:", ...volumes);
  }

  return {
    composeYaml: composeSections.join("\n") + "\n",
    envExample: (envLines.length > 0 ? envLines : ["# Add environment variables here"]).join("\n") + "\n",
  };
}

function buildDevContainer({ projectName, frontend, backend, database, ai, ports }) {
  const extensions = new Set([
    ...frontend.extensions,
    ...backend.extensions,
    ...database.extensions,
    ...ai.extensions,
    "ms-azuretools.vscode-docker",
  ]);

  const primaryService =
    backend.id !== "none"
      ? "backend"
      : frontend.id !== "none"
        ? "frontend"
        : ai.id === "langchain-api"
          ? "ai-service"
          : database.id !== "none"
            ? database.id
            : "workspace";

  const forwardPorts = [ports.frontend, ports.backend, ports.database, ports.ai].filter(Boolean);

  const devcontainer = {
    name: `${projectName} DevStack`,
    dockerComposeFile: "../docker-compose.yml",
    service: primaryService,
    workspaceFolder: "/app",
    initializeCommand: "sh -c 'if [ ! -f .env ] && [ -f .env.example ]; then cp .env.example .env; fi'",
    forwardPorts,
    customizations: {
      vscode: {
        extensions: [...extensions],
      },
    },
  };

  return JSON.stringify(devcontainer, null, 2) + "\n";
}

function buildPostgresMigrationRunner() {
  return `#!/bin/sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
MIGRATIONS_DIR="\${MIGRATIONS_DIR:-\$SCRIPT_DIR/migrations}"

if [ ! -d "$MIGRATIONS_DIR" ]; then
  echo "Migrations directory not found: $MIGRATIONS_DIR" >&2
  exit 1
fi

if [ -z "\${DATABASE_URL:-}" ]; then
  PGUSER="\${PGUSER:-\${POSTGRES_USER:-appuser}}"
  PGDATABASE="\${PGDATABASE:-\${POSTGRES_DB:-appdb}}"
  if [ -z "\${PGPASSWORD:-}" ] && [ -n "\${POSTGRES_PASSWORD:-}" ]; then
    PGPASSWORD="$POSTGRES_PASSWORD"
    export PGPASSWORD
  fi
  export PGUSER PGDATABASE
fi

run_psql() {
  if [ -n "\${DATABASE_URL:-}" ]; then
    psql "$DATABASE_URL" -v ON_ERROR_STOP=1 "$@"
  else
    psql -v ON_ERROR_STOP=1 "$@"
  fi
}

run_psql -q <<'SQL'
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
SQL

files="$(find "$MIGRATIONS_DIR" -maxdepth 1 -type f -name '*.sql' | LC_ALL=C sort)"

if [ -z "$files" ]; then
  echo "No SQL migration files found in $MIGRATIONS_DIR."
  exit 0
fi

printf '%s\\n' "$files" | while IFS= read -r file; do
  [ -n "$file" ] || continue
  version="$(basename "$file")"

  applied="$(run_psql -v version="$version" -Atq <<'SQL'
SELECT 1 FROM schema_migrations WHERE version = :'version' LIMIT 1;
SQL
)"

  if [ "$applied" = "1" ]; then
    echo "Skipping already applied migration: $version"
    continue
  fi

  echo "Applying migration: $version"
  {
    printf 'BEGIN;\\n'
    cat "$file"
    printf '\\nINSERT INTO schema_migrations (version) VALUES (:'"'"'version'"'"');\\nCOMMIT;\\n'
  } | run_psql -v version="$version" -q
  echo "Applied migration: $version"
done
`;
}

function buildStarterPostgresMigration() {
  return `-- 001_initial.sql
-- Add your initial PostgreSQL DDL statements below.
-- Apply pending migrations with:
--   docker compose exec postgres sh /db/migrate.sh
`;
}

function buildProjectReadme({ projectName, frontend, backend, database, ai, ports }) {
  const rows = [
    ["Frontend", frontend.label, ports.frontend ? `http://localhost:${ports.frontend}` : "—"],
    ["Backend", backend.label, ports.backend ? `http://localhost:${ports.backend}/health` : "—"],
    ["Database", database.label, ports.database ? `localhost:${ports.database}` : "—"],
    ["AI Layer", ai.label, ports.ai ? `http://localhost:${ports.ai}` : "—"],
  ]
    .map(([layer, label, url]) => `| ${layer} | ${label} | ${url} |`)
    .join("\n");

  const postgresMigrationsSection =
    database.id === "postgres"
      ? `
## Database Migrations

Numbered SQL migrations live in \`db/migrations/\` and are mounted into the \`postgres\` container alongside \`db/migrate.sh\`.

Apply pending migrations against a new or existing \`postgres_data\` volume:

\`\`\`bash
docker compose exec postgres sh /db/migrate.sh
\`\`\`

To evolve the schema later without wiping \`postgres_data\`, add a new numbered file such as \`db/migrations/002_add_column.sql\` and re-run the command above. Applied versions are recorded in \`schema_migrations\`, and each migration runs inside a single transaction.
`
      : "";

  return `# ${projectName}

Generated by **devstack-box** — modular Docker & DevContainer environment.

## Selected Stack

| Layer | Choice | Endpoint |
| --- | --- | --- |
${rows}

## Quick Start

1. Copy environment variables:
   \`\`\`bash
   cp .env.example .env
   \`\`\`
2. Start all containers:
   \`\`\`bash
   docker compose up --build
   \`\`\`
3. Or open in **VS Code Dev Containers / GitHub Codespaces** using \`.devcontainer/devcontainer.json\`.
${postgresMigrationsSection}`;
}

/**
 * Generate a complete, ready-to-run project file map for the chosen stack.
 */
export function generateStackFiles(rawConfig) {
  const projectName = (rawConfig.projectName || "my-devstack").trim();
  if (!/^[a-zA-Z0-9_-]+$/.test(projectName)) {
    throw new Error(
      `Invalid project name "${projectName}". Use only letters, numbers, hyphens, and underscores.`
    );
  }

  const frontend = findOption("frontend", rawConfig.frontend || "none");
  const backend = findOption("backend", rawConfig.backend || "none");
  const database = findOption("database", rawConfig.database || "none");
  const ai = findOption("ai", rawConfig.ai || "none");

  if (
    frontend.id === "none" &&
    backend.id === "none" &&
    database.id === "none" &&
    ai.id === "none"
  ) {
    throw new Error("Select at least one component (frontend, backend, database, or ai).");
  }

  const ports = resolveStackPorts({ frontend, backend, database, ai }, rawConfig.ports);

  const { composeYaml, envExample } = buildDockerCompose({
    frontend,
    backend,
    database,
    ai,
    ports,
  });

  const files = {
    "docker-compose.yml": composeYaml,
    ".devcontainer/devcontainer.json": buildDevContainer({
      projectName,
      frontend,
      backend,
      database,
      ai,
      ports,
    }),
    ".env.example": envExample,
    ".gitignore": "node_modules/\n.venv/\n__pycache__/\n.env\n.next/\ndist/\n",
    "README.md": buildProjectReadme({ projectName, frontend, backend, database, ai, ports }),
  };

  const context = {
    frontend: frontend.id,
    backend: backend.id,
    database: database.id,
    ai: ai.id,
    ports,
  };

  if (frontend.id !== "none" && FRONTEND_TEMPLATES[frontend.id]) {
    Object.assign(files, FRONTEND_TEMPLATES[frontend.id](projectName, context));
    files["frontend/.dockerignore"] = DOCKERIGNORE_CONTENT;
  }
  if (backend.id !== "none" && BACKEND_TEMPLATES[backend.id]) {
    Object.assign(files, BACKEND_TEMPLATES[backend.id](projectName, context));
    files["backend/.dockerignore"] = DOCKERIGNORE_CONTENT;
  }
  if (ai.id !== "none" && AI_TEMPLATES[ai.id]) {
    Object.assign(files, AI_TEMPLATES[ai.id](projectName, context));
    files["ai-service/.dockerignore"] = DOCKERIGNORE_CONTENT;
  }

  if (database.id === "postgres") {
    files["db/migrate.sh"] = buildPostgresMigrationRunner();
    files["db/migrations/001_initial.sql"] = buildStarterPostgresMigration();
  }

  return files;
}
