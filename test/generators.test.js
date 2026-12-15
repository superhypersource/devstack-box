import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { PRESETS, STACK_OPTIONS, findOption } from "../src/catalog.js";
import { generateStackFiles } from "../src/generators.js";
import { generateBusinessPackFiles } from "../src/packs.js";
import { OLLAMA_HTTP_TIMEOUT_SECONDS } from "../src/templates.js";

const execFileAsync = promisify(execFile);

test("generateStackFiles builds Bootstrap + Express + Postgres + Ollama stack", () => {
  const files = generateStackFiles({
    projectName: "demo-app",
    frontend: "bootstrap",
    backend: "express",
    database: "postgres",
    ai: "ollama",
  });

  assert.ok(files["docker-compose.yml"]);
  assert.ok(files["frontend/Dockerfile"]);
  assert.ok(files["frontend/.dockerignore"]);
  assert.ok(files["frontend/index.html"].includes("bootstrap@5.3.3"));
  assert.ok(files["backend/Dockerfile"]);
  assert.ok(files["backend/.dockerignore"]);
  assert.ok(files["backend/server.js"].includes("/health"));
  assert.ok(files[".env.example"].includes("DATABASE_URL="));
  assert.ok(files[".env.example"].includes("OLLAMA_BASE_URL="));

  const devcontainer = JSON.parse(files[".devcontainer/devcontainer.json"]);
  assert.equal(devcontainer.service, "backend");
  assert.deepEqual(devcontainer.forwardPorts, [3000, 5000, 5432, 11434]);
  assert.ok(devcontainer.customizations.vscode.extensions.includes("ms-azuretools.vscode-docker"));

  const compose = files["docker-compose.yml"];
  assert.match(compose, /postgres_data:/);
  assert.match(compose, /ollama_data:/);
  assert.match(
    compose,
    /depends_on:\s*\n\s+postgres:\s*\n\s+condition: service_healthy\s*\n\s+ollama:\s*\n\s+condition: service_healthy/
  );
  assert.match(
    compose,
    /depends_on:\s*\n\s+backend:\s*\n\s+condition: service_started/
  );
  assert.ok(
    compose.includes(
      'test: ["CMD-SHELL", "pg_isready -U ${POSTGRES_USER:-appuser} -d ${POSTGRES_DB:-appdb}"]'
    )
  );
});

test("generateStackFiles emits database healthchecks, Redis AOF persistence, and gated startup", () => {
  const pgStack = generateStackFiles({
    projectName: "pg-app",
    frontend: "none",
    backend: "express",
    database: "postgres",
    ai: "chromadb",
  });
  const pgCompose = pgStack["docker-compose.yml"];
  assert.ok(
    pgCompose.includes(
      'test: ["CMD-SHELL", "pg_isready -U ${POSTGRES_USER:-appuser} -d ${POSTGRES_DB:-appdb}"]'
    )
  );
  assert.match(
    pgCompose,
    /depends_on:\s*\n\s+postgres:\s*\n\s+condition: service_healthy\s*\n\s+chromadb:\s*\n\s+condition: service_healthy/
  );

  const mongoStack = generateStackFiles({
    projectName: "mongo-app",
    frontend: "bootstrap",
    backend: "fastapi",
    database: "mongodb",
    ai: "langchain-api",
  });
  const mongoCompose = mongoStack["docker-compose.yml"];
  assert.match(mongoCompose, /mongodb:[\s\S]*?healthcheck:\s*\n\s+test: \["CMD", "mongosh", "--quiet", "--eval", "db\.adminCommand\('ping'\)\.ok"\]/);
  assert.match(
    mongoCompose,
    /depends_on:\s*\n\s+mongodb:\s*\n\s+condition: service_healthy\s*\n\s+ai-service:\s*\n\s+condition: service_started/
  );
  assert.match(
    mongoCompose,
    /depends_on:\s*\n\s+backend:\s*\n\s+condition: service_started/
  );

  const redisStack = generateStackFiles({
    projectName: "redis-app",
    frontend: "none",
    backend: "gin",
    database: "redis",
    ai: "none",
  });
  const redisCompose = redisStack["docker-compose.yml"];
  assert.ok(
    redisCompose.includes(
      'command: ["redis-server", "--appendonly", "yes", "--requirepass", "${REDIS_PASSWORD:?Set REDIS_PASSWORD in .env}"]'
    )
  );
  assert.match(redisCompose, /redis:[\s\S]*?healthcheck:\s*\n\s+test: \["CMD-SHELL", 'REDISCLI_AUTH="\$\$REDIS_PASSWORD" redis-cli ping \| grep PONG'\]/);
  assert.match(
    redisCompose,
    /depends_on:\s*\n\s+redis:\s*\n\s+condition: service_healthy/
  );
});

test("generateStackFiles builds AI LangChain microservice when selected", () => {
  const files = generateStackFiles({
    projectName: "agent-box",
    frontend: "tailwind",
    backend: "none",
    database: "redis",
    ai: "langchain-api",
  });

  assert.ok(files["ai-service/Dockerfile"]);
  assert.ok(files["ai-service/app.py"].includes("/chat"));
  assert.ok(files["docker-compose.yml"].includes("ai-service:"));
  assert.ok(files[".env.example"].includes("GEMINI_API_KEY="));
});

test("generateStackFiles rejects empty selection and invalid project names", () => {
  assert.throws(
    () =>
      generateStackFiles({
        projectName: "empty-stack",
        frontend: "none",
        backend: "none",
        database: "none",
        ai: "none",
      }),
    /Select at least one component/
  );

  assert.throws(
    () =>
      generateStackFiles({
        projectName: "bad name!",
        frontend: "bootstrap",
      }),
    /Invalid project name/
  );
});

test("all presets generate valid DevContainer JSON and docker-compose.yml", () => {
  for (const [presetName, preset] of Object.entries(PRESETS)) {
    const files = generateStackFiles({ projectName: presetName, ...preset });
    assert.ok(files["docker-compose.yml"].includes("devstack-net"), presetName);
    const devcontainer = JSON.parse(files[".devcontainer/devcontainer.json"]);
    assert.ok(devcontainer.name.includes(presetName));
  }
});

test("universal-ai preset wires Tailwind chat UI, FastAPI /api/chat, and Ollama", () => {
  const files = generateStackFiles({
    projectName: "local-ai-box",
    ...PRESETS["universal-ai"],
  });

  assert.match(files["frontend/index.html"], /\/api\/chat/);
  assert.match(files["backend/main.py"], /OLLAMA_BASE_URL/);
  assert.match(files["backend/requirements.txt"], /httpx/);
  assert.match(files["docker-compose.yml"], /OLLAMA_BASE_URL:/);
  assert.match(files[".env.example"], /OLLAMA_MODEL=/);
});

test("docker-compose.yml binds DB and AI ports to 127.0.0.1, requires credentials, and pins AI tags", () => {
  const pgOllama = generateStackFiles({
    projectName: "pg-ollama",
    frontend: "none",
    backend: "none",
    database: "postgres",
    ai: "ollama",
  });
  const pgOllamaSecond = generateStackFiles({
    projectName: "pg-ollama",
    frontend: "none",
    backend: "none",
    database: "postgres",
    ai: "ollama",
  });
  const mongoChroma = generateStackFiles({
    projectName: "mongo-chroma",
    frontend: "none",
    backend: "none",
    database: "mongodb",
    ai: "chromadb",
  });
  const redisLangchain = generateStackFiles({
    projectName: "redis-ai",
    frontend: "none",
    backend: "none",
    database: "redis",
    ai: "langchain-api",
  });

  // Loopback port bindings with ${VAR:-default} interpolation
  assert.ok(pgOllama["docker-compose.yml"].includes('"127.0.0.1:${POSTGRES_PORT:-5432}:5432"'));
  assert.ok(pgOllama["docker-compose.yml"].includes('"127.0.0.1:${OLLAMA_PORT:-11434}:11434"'));
  assert.ok(mongoChroma["docker-compose.yml"].includes('"127.0.0.1:${MONGODB_PORT:-27017}:27017"'));
  assert.ok(mongoChroma["docker-compose.yml"].includes('"127.0.0.1:${CHROMADB_PORT:-8001}:8000"'));
  assert.ok(redisLangchain["docker-compose.yml"].includes('"127.0.0.1:${REDIS_PORT:-6379}:6379"'));
  assert.ok(redisLangchain["docker-compose.yml"].includes('"127.0.0.1:${AI_SERVICE_PORT:-8100}:8100"'));

  // No hardcoded devpass defaults
  assert.equal(pgOllama["docker-compose.yml"].includes("devpass"), false);
  assert.equal(pgOllama[".env.example"].includes("devpass"), false);

  // Required environment credentials for Postgres, MongoDB, and Redis
  assert.match(pgOllama["docker-compose.yml"], /\$\{POSTGRES_PASSWORD:\?/);
  assert.match(mongoChroma["docker-compose.yml"], /MONGO_INITDB_ROOT_USERNAME:/);
  assert.match(mongoChroma["docker-compose.yml"], /\$\{MONGO_INITDB_ROOT_PASSWORD:\?/);
  assert.match(redisLangchain["docker-compose.yml"], /--requirepass/);
  assert.match(redisLangchain["docker-compose.yml"], /\$\{REDIS_PASSWORD:\?/);

  // Randomly generated distinct passwords in .env.example
  assert.notEqual(pgOllama[".env.example"], pgOllamaSecond[".env.example"]);
  assert.match(mongoChroma[".env.example"], /MONGO_INITDB_ROOT_PASSWORD=[a-f0-9]{32}/);
  assert.match(redisLangchain[".env.example"], /REDIS_PASSWORD=[a-f0-9]{32}/);

  // Pinned AI image versions (no :latest)
  assert.equal(pgOllama["docker-compose.yml"].includes(":latest"), false);
  assert.equal(mongoChroma["docker-compose.yml"].includes(":latest"), false);
  assert.match(pgOllama["docker-compose.yml"], /image: ollama\/ollama:\d+\.\d+\.\d+/);
  assert.match(mongoChroma["docker-compose.yml"], /image: chromadb\/chroma:\d+\.\d+\.\d+/);
});

test("docker-compose.yml propagates image and port metadata from STACK_OPTIONS without hardcoded images", async () => {
  const generatorsSource = await fs.readFile(path.resolve("src/generators.js"), "utf8");
  for (const hardcodedImage of [
    "postgres:16-alpine",
    "mongo:7",
    "redis:7-alpine",
    "ollama/ollama:",
    "chromadb/chroma:",
  ]) {
    assert.equal(
      generatorsSource.includes(hardcodedImage),
      false,
      `src/generators.js must not hardcode ${hardcodedImage}`
    );
  }

  for (const db of STACK_OPTIONS.database.filter((opt) => opt.image)) {
    const files = generateStackFiles({
      projectName: `db-${db.id}`,
      frontend: "none",
      backend: "none",
      database: db.id,
      ai: "none",
    });
    const compose = files["docker-compose.yml"];
    const expectedPortMapping = db.portEnvVar
      ? `"127.0.0.1:\${${db.portEnvVar}:-${db.port}}:${db.containerPort}"`
      : `"127.0.0.1:${db.port}:${db.containerPort}"`;
    assert.ok(compose.includes(`image: ${db.image}`), `Expected image ${db.image} for ${db.id}`);
    assert.ok(
      compose.includes(expectedPortMapping),
      `Expected port mapping ${expectedPortMapping} for ${db.id}`
    );
  }

  for (const ai of STACK_OPTIONS.ai.filter((opt) => opt.image)) {
    const files = generateStackFiles({
      projectName: `ai-${ai.id}`,
      frontend: "none",
      backend: "none",
      database: "none",
      ai: ai.id,
    });
    const compose = files["docker-compose.yml"];
    const expectedPortMapping = ai.portEnvVar
      ? `"127.0.0.1:\${${ai.portEnvVar}:-${ai.port}}:${ai.containerPort}"`
      : `"127.0.0.1:${ai.port}:${ai.containerPort}"`;
    assert.ok(compose.includes(`image: ${ai.image}`), `Expected image ${ai.image} for ${ai.id}`);
    assert.ok(
      compose.includes(expectedPortMapping),
      `Expected port mapping ${expectedPortMapping} for ${ai.id}`
    );
  }

  // Verify live propagation when catalog image metadata changes
  const pgOption = findOption("database", "postgres");
  const ollamaOption = findOption("ai", "ollama");
  const originalPgImage = pgOption.image;
  const originalOllamaImage = ollamaOption.image;
  try {
    pgOption.image = "postgres:17-alpine";
    ollamaOption.image = "ollama/ollama:0.6.0";
    const files = generateStackFiles({
      projectName: "catalog-propagation",
      frontend: "none",
      backend: "none",
      database: "postgres",
      ai: "ollama",
    });
    assert.ok(files["docker-compose.yml"].includes("image: postgres:17-alpine"));
    assert.ok(files["docker-compose.yml"].includes("image: ollama/ollama:0.6.0"));
  } finally {
    pgOption.image = originalPgImage;
    ollamaOption.image = originalOllamaImage;
  }
});

test("generateStackFiles emits db/migrate.sh, db/migrations/, Compose mounts, and README docs for all PostgreSQL stacks", async () => {
  for (const backend of ["fastapi", "express", "gin", "none"]) {
    const files = generateStackFiles({
      projectName: `pg-${backend}`,
      frontend: "none",
      backend,
      database: "postgres",
      ai: "none",
    });

    assert.ok(files["db/migrate.sh"], `postgres + ${backend} must emit db/migrate.sh`);
    assert.ok(
      files["db/migrations/001_initial.sql"],
      `postgres + ${backend} must emit starter db/migrations/001_initial.sql`
    );

    const runner = files["db/migrate.sh"];
    assert.match(runner, /^#!\/bin\/sh/);
    assert.match(runner, /set -eu/);
    assert.match(runner, /CREATE TABLE IF NOT EXISTS schema_migrations/);
    assert.match(runner, /ON_ERROR_STOP=1/);
    assert.match(runner, /LC_ALL=C sort/);
    assert.match(runner, /BEGIN;/);
    assert.match(runner, /COMMIT;/);

    const compose = files["docker-compose.yml"];
    assert.match(compose, /\.\/db\/migrations:\/db\/migrations:ro/);
    assert.match(compose, /\.\/db\/migrate\.sh:\/db\/migrate\.sh:ro/);

    const readme = files["README.md"];
    assert.match(readme, /docker compose exec postgres sh \/db\/migrate\.sh/);
    assert.match(readme, /postgres_data/);
  }

  // Non-postgres stacks should not emit Postgres migration files or Compose mounts
  for (const database of ["mongodb", "redis", "none"]) {
    const files = generateStackFiles({
      projectName: `non-pg-${database}`,
      frontend: "bootstrap",
      backend: "none",
      database,
      ai: "none",
    });
    assert.equal(files["db/migrate.sh"], undefined);
    assert.equal(files["db/migrations/001_initial.sql"], undefined);
    assert.equal(files["docker-compose.yml"].includes("/db/migrate.sh"), false);
  }

  // Verify generated db/migrate.sh passes POSIX sh syntax check
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-migrate-sh-"));
  try {
    const pgFiles = generateStackFiles({
      projectName: "syntax-check",
      database: "postgres",
    });
    const scriptPath = path.join(tmpDir, "migrate.sh");
    await fs.writeFile(scriptPath, pgFiles["db/migrate.sh"], "utf8");
    await execFileAsync("sh", ["-n", scriptPath]);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("Node.js services isolate /app/node_modules with anonymous volumes while bootstrap stays read-only", () => {
  const tailwindExpress = generateStackFiles({
    projectName: "node-stack",
    frontend: "tailwind",
    backend: "express",
    database: "none",
    ai: "none",
  });
  const nextFastapi = generateStackFiles({
    projectName: "next-py",
    frontend: "nextjs",
    backend: "fastapi",
    database: "none",
    ai: "none",
  });
  const bootstrapGin = generateStackFiles({
    projectName: "static-go",
    frontend: "bootstrap",
    backend: "gin",
    database: "none",
    ai: "none",
  });

  // tailwind + express both get anonymous /app/node_modules alongside host bind mounts
  assert.match(
    tailwindExpress["docker-compose.yml"],
    /frontend:[\s\S]*?volumes:\s*\n\s+- \.\/frontend:\/app\s*\n\s+- \/app\/node_modules/
  );
  assert.match(
    tailwindExpress["docker-compose.yml"],
    /backend:[\s\S]*?volumes:\s*\n\s+- \.\/backend:\/app\s*\n\s+- \/app\/node_modules/
  );

  // nextjs gets anonymous /app/node_modules; fastapi does not
  assert.match(
    nextFastapi["docker-compose.yml"],
    /frontend:[\s\S]*?volumes:\s*\n\s+- \.\/frontend:\/app\s*\n\s+- \/app\/node_modules/
  );
  assert.doesNotMatch(
    nextFastapi["docker-compose.yml"],
    /backend:[\s\S]*?- \/app\/node_modules/
  );

  // bootstrap keeps read-only nginx mount; neither bootstrap nor gin gets /app/node_modules
  assert.match(
    bootstrapGin["docker-compose.yml"],
    /frontend:[\s\S]*?volumes:\s*\n\s+- \.\/frontend:\/usr\/share\/nginx\/html:ro/
  );
  assert.equal(bootstrapGin["docker-compose.yml"].includes("/app/node_modules"), false);
});

test("gin Dockerfile compiles and executes server binary at /usr/local/bin/server", () => {
  const files = generateStackFiles({
    projectName: "go-api",
    frontend: "none",
    backend: "gin",
    database: "redis",
    ai: "none",
  });

  const dockerfile = files["backend/Dockerfile"];
  assert.match(dockerfile, /WORKDIR \/app/);
  assert.match(dockerfile, /RUN go build -o \/usr\/local\/bin\/server \./);
  assert.match(dockerfile, /CMD \["\/usr\/local\/bin\/server"\]/);
  assert.equal(dockerfile.includes('CMD ["./server"]'), false);
});

test("generateStackFiles creates .dockerignore in every active buildable service directory", () => {
  const fullWithLangchain = generateStackFiles({
    projectName: "all-buildable",
    frontend: "nextjs",
    backend: "express",
    database: "postgres",
    ai: "langchain-api",
  });

  for (const serviceDir of ["frontend", "backend", "ai-service"]) {
    const content = fullWithLangchain[`${serviceDir}/.dockerignore`];
    assert.ok(content, `Expected ${serviceDir}/.dockerignore to be generated`);
    for (const pattern of ["node_modules", ".next", ".venv", "__pycache__", ".git", ".env"]) {
      assert.ok(
        content.includes(pattern),
        `Expected ${serviceDir}/.dockerignore to exclude ${pattern}`
      );
    }
  }

  // Image-only AI services and unselected services should not get .dockerignore files
  const imageOnlyAi = generateStackFiles({
    projectName: "image-only-ai",
    frontend: "none",
    backend: "fastapi",
    database: "mongodb",
    ai: "ollama",
  });
  assert.equal(imageOnlyAi["frontend/.dockerignore"], undefined);
  assert.ok(imageOnlyAi["backend/.dockerignore"]);
  assert.equal(imageOnlyAi["ai-service/.dockerignore"], undefined);
});

test("database and AI dependency services define healthchecks and gate depends_on with service_healthy", () => {
  const mongoChroma = generateStackFiles({
    projectName: "mongo-chroma-app",
    frontend: "tailwind",
    backend: "express",
    database: "mongodb",
    ai: "chromadb",
  });
  const redisOllama = generateStackFiles({
    projectName: "redis-ollama-app",
    frontend: "nextjs",
    backend: "fastapi",
    database: "redis",
    ai: "ollama",
  });
  const pgLangchain = generateStackFiles({
    projectName: "pg-langchain-app",
    frontend: "tailwind",
    backend: "express",
    database: "postgres",
    ai: "langchain-api",
  });

  // Healthcheck blocks on all 5 database/AI services
  assert.match(mongoChroma["docker-compose.yml"], /mongodb:[\s\S]*?healthcheck:\s*\n\s+test:/);
  assert.match(mongoChroma["docker-compose.yml"], /chromadb:[\s\S]*?healthcheck:\s*\n\s+test:/);
  assert.match(redisOllama["docker-compose.yml"], /redis:[\s\S]*?healthcheck:\s*\n\s+test:/);
  assert.match(redisOllama["docker-compose.yml"], /ollama:[\s\S]*?healthcheck:\s*\n\s+test:/);
  assert.match(pgLangchain["docker-compose.yml"], /postgres:[\s\S]*?healthcheck:\s*\n\s+test:/);

  // Healthchecked dependencies use condition: service_healthy
  assert.match(
    mongoChroma["docker-compose.yml"],
    /depends_on:\s*\n\s+mongodb:\s*\n\s+condition: service_healthy\s*\n\s+chromadb:\s*\n\s+condition: service_healthy/
  );
  assert.match(
    redisOllama["docker-compose.yml"],
    /depends_on:\s*\n\s+redis:\s*\n\s+condition: service_healthy\s*\n\s+ollama:\s*\n\s+condition: service_healthy/
  );

  // Mixed healthchecked (postgres) + non-healthchecked (ai-service) dependencies
  assert.match(
    pgLangchain["docker-compose.yml"],
    /depends_on:\s*\n\s+postgres:\s*\n\s+condition: service_healthy\s*\n\s+ai-service:\s*\n\s+condition: service_started/
  );

  // Frontend depending on non-healthchecked backend uses condition: service_started
  assert.match(
    pgLangchain["docker-compose.yml"],
    /frontend:[\s\S]*?depends_on:\s*\n\s+backend:\s*\n\s+condition: service_started/
  );
});

test("docker-compose.yml emits ${VAR:-default} host ports and propagates port overrides everywhere", async () => {
  // 1. Default generation emits ${VAR:-default} and matching .env.example entries
  const defaultStack = generateStackFiles({
    projectName: "default-ports",
    frontend: "nextjs",
    backend: "gin",
    database: "postgres",
    ai: "chromadb",
  });
  assert.match(defaultStack["docker-compose.yml"], /"\$\{FRONTEND_PORT:-3000\}:3000"/);
  assert.match(defaultStack["docker-compose.yml"], /"\$\{BACKEND_PORT:-8080\}:8080"/);
  assert.match(defaultStack["docker-compose.yml"], /"127\.0\.0\.1:\$\{POSTGRES_PORT:-5432\}:5432"/);
  assert.match(defaultStack["docker-compose.yml"], /"127\.0\.0\.1:\$\{CHROMADB_PORT:-8001\}:8000"/);
  assert.match(defaultStack[".env.example"], /^FRONTEND_PORT=3000$/m);
  assert.match(defaultStack[".env.example"], /^BACKEND_PORT=8080$/m);
  assert.match(defaultStack[".env.example"], /^POSTGRES_PORT=5432$/m);
  assert.match(defaultStack[".env.example"], /^CHROMADB_PORT=8001$/m);

  // 2. Overriding ports updates Compose, .env.example, devcontainer, README, and universal-ai frontend fetch URL
  const overridden = generateStackFiles({
    projectName: "parallel-ai",
    ...PRESETS["universal-ai"],
    ports: { frontend: 3001, backend: 8010, ai: 11435 },
  });
  assert.match(overridden["docker-compose.yml"], /"\$\{FRONTEND_PORT:-3001\}:5173"/);
  assert.match(overridden["docker-compose.yml"], /"\$\{BACKEND_PORT:-8010\}:8000"/);
  assert.match(overridden["docker-compose.yml"], /"127\.0\.0\.1:\$\{OLLAMA_PORT:-11435\}:11434"/);
  assert.match(overridden[".env.example"], /^FRONTEND_PORT=3001$/m);
  assert.match(overridden[".env.example"], /^BACKEND_PORT=8010$/m);
  assert.match(overridden[".env.example"], /^OLLAMA_PORT=11435$/m);
  assert.deepEqual(
    JSON.parse(overridden[".devcontainer/devcontainer.json"]).forwardPorts,
    [3001, 8010, 11435]
  );
  assert.match(overridden["README.md"], /http:\/\/localhost:3001/);
  assert.match(overridden["README.md"], /http:\/\/localhost:8010\/health/);
  assert.match(overridden["README.md"], /http:\/\/localhost:11435/);
  assert.match(overridden["frontend/index.html"], /http:\/\/localhost:8010\/api\/chat/);
  assert.equal(overridden["frontend/index.html"].includes("http://localhost:8000"), false);

  // 3. Overriding ports in business packs updates frontend fetch URLs and CORS allowlist
  const clinic = generateBusinessPackFiles({
    packId: "clinic-box",
    projectName: "clinic-2",
    ports: { frontend: 3010, backend: 8020, database: 5433, ai: 11436 },
  });
  assert.match(clinic["frontend/index.html"], /http:\/\/localhost:8020\/api\/appointments/);
  assert.match(clinic["frontend/index.html"], /http:\/\/localhost:8020\/api\/receptionist/);
  assert.equal(clinic["frontend/index.html"].includes("http://localhost:8000"), false);
  assert.match(clinic["docker-compose.yml"], /"\$\{BACKEND_PORT:-8020\}:8000"/);
  assert.deepEqual(
    JSON.parse(clinic[".devcontainer/devcontainer.json"]).forwardPorts,
    [3010, 8020, 5433, 11436]
  );

  const dukaan = generateBusinessPackFiles({
    packId: "dukaan-box",
    projectName: "dukaan-2",
    ports: { frontend: 3020, backend: 5050, database: 5434 },
  });
  assert.match(dukaan["frontend/index.html"], /http:\/\/localhost:5050\/api\/products/);
  assert.equal(dukaan["frontend/index.html"].includes("http://localhost:5000"), false);
  assert.match(dukaan["backend/server.js"], /http:\/\/localhost:3020,http:\/\/localhost:5173/);

  const coaching = generateBusinessPackFiles({
    packId: "coaching-box",
    projectName: "coaching-2",
    ports: { backend: 8030 },
  });
  assert.match(coaching["frontend/index.html"], /http:\/\/localhost:8030\/api\/doubt-solver/);
  assert.equal(coaching["frontend/index.html"].includes("http://localhost:8000"), false);

  // 4. Reject invalid port overrides
  assert.throws(
    () =>
      generateStackFiles({
        projectName: "bad-port",
        frontend: "bootstrap",
        ports: { frontend: 70000 },
      }),
    /Invalid frontend port/
  );
});
