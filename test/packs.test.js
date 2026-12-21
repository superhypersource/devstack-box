import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { PRESETS } from "../src/catalog.js";
import { generateStackFiles } from "../src/generators.js";
import { generateBusinessPackFiles } from "../src/packs.js";
import { createStudioServer } from "../src/studio.js";
import { OLLAMA_HTTP_TIMEOUT_SECONDS } from "../src/templates.js";
import { CLI_PATH } from "./helpers/subprocess.js";

const execFileAsync = promisify(execFile);

test("Business-in-a-Box packs support white-label branding and CLI --pack", async () => {
  const clinic = generateBusinessPackFiles({
    packId: "clinic-box",
    projectName: "sharma-clinic",
    brandName: "Sharma Health Clinic",
    contact: "+91-99999-11111",
  });
  assert.match(clinic["frontend/index.html"], /Sharma Health Clinic/);
  assert.match(clinic["frontend/index.html"], /\+91-99999-11111/);
  assert.match(clinic["backend/main.py"], /\/api\/receptionist/);
  assert.equal(clinic["db/init.sql"], undefined);
  assert.match(clinic["db/migrations/001_initial.sql"], /CREATE TABLE IF NOT EXISTS appointments/);
  assert.ok(clinic["db/migrate.sh"]);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-pack-"));
  try {
    const res = await execFileAsync(process.execPath, [
      CLI_PATH,
      "--pack",
      "dukaan-box",
      "--brand",
      "Gupta Kirana",
      "--name",
      "gupta-store",
      "--out",
      tmpDir,
    ]);
    assert.match(res.stdout, /Created Business Pack "dukaan-box"/);
    const html = await fs.readFile(path.join(tmpDir, "gupta-store/frontend/index.html"), "utf8");
    assert.match(html, /Gupta Kirana/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("business packs safely serialize adversarial brand and contact strings", async () => {
  const adversarialBrand = 'Acme "Care" \\\nimport subprocess; subprocess.run(["id"])\r\n';
  const adversarialContact = '+91-98000"\\\nraise RuntimeError("injected")';

  const clinic = generateBusinessPackFiles({
    packId: "clinic-box",
    projectName: "safe-clinic",
    brandName: adversarialBrand,
    contact: adversarialContact,
  });
  const coaching = generateBusinessPackFiles({
    packId: "coaching-box",
    projectName: "safe-coaching",
    brandName: adversarialBrand,
    contact: adversarialContact,
  });
  const dukaan = generateBusinessPackFiles({
    packId: "dukaan-box",
    projectName: "safe-dukaan",
    brandName: adversarialBrand,
    contact: adversarialContact,
  });

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-safe-ser-"));
  try {
    const clinicPy = path.join(tmpDir, "clinic_main.py");
    const coachingPy = path.join(tmpDir, "coaching_main.py");
    const dukaanJs = path.join(tmpDir, "dukaan_server.mjs");

    await fs.writeFile(clinicPy, clinic["backend/main.py"], "utf8");
    await fs.writeFile(coachingPy, coaching["backend/main.py"], "utf8");
    await fs.writeFile(dukaanJs, dukaan["backend/server.js"], "utf8");

    // Verify generated JavaScript parses cleanly with no syntax errors
    await execFileAsync(process.execPath, ["--check", dukaanJs]);

    // Verify generated Python files parse cleanly and contain no injected statements
    const pyCheck = `
import ast, sys
for path in sys.argv[1:]:
    with open(path, "r", encoding="utf-8") as f:
        tree = ast.parse(f.read(), filename=path)
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                assert alias.name != "subprocess", f"Injected import in {path}"
        if isinstance(node, ast.Raise) and isinstance(node.exc, ast.Call):
            if getattr(node.exc.func, "id", None) == "RuntimeError":
                raise AssertionError(f"Injected raise in {path}")
`;
    await execFileAsync("python3", ["-c", pyCheck, clinicPy, coachingPy]);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("business packs handle trailing backslashes, Unicode line separators, non-string inputs, and POST /api/generate markers", async () => {
  const edgeBrand = 'Clinic "One"\r\n\u2028Line2\u2029Line3\\';
  const edgeContact = "+1-555-0100\r\n\u2028# INJECTED_UNICODE_MARKER\\";

  const clinicEdge = generateBusinessPackFiles({
    packId: "clinic-box",
    projectName: "edge-clinic",
    brandName: edgeBrand,
    contact: edgeContact,
  });
  const coachingEdge = generateBusinessPackFiles({
    packId: "coaching-box",
    projectName: "edge-coaching",
    brandName: edgeBrand,
    contact: edgeContact,
  });
  const dukaanEdge = generateBusinessPackFiles({
    packId: "dukaan-box",
    projectName: "edge-dukaan",
    brandName: edgeBrand,
    contact: edgeContact,
  });

  for (const [label, src] of [
    ["clinic-box", clinicEdge["backend/main.py"]],
    ["coaching-box", coachingEdge["backend/main.py"]],
    ["dukaan-box", dukaanEdge["backend/server.js"]],
  ]) {
    assert.equal(src.includes("\u2028"), false, `${label} must escape U+2028`);
    assert.equal(src.includes("\u2029"), false, `${label} must escape U+2029`);
    assert.equal(/^# INJECTED_UNICODE_MARKER/m.test(src), false, `${label} must keep marker inside string`);
  }

  // Non-string inputs should be coerced safely via String(...)
  const numericPack = generateBusinessPackFiles({
    packId: "clinic-box",
    projectName: "numeric-clinic",
    brandName: 12345,
    contact: 5550100,
  });
  assert.match(numericPack["backend/main.py"], /"brand": "12345"/);
  assert.match(numericPack["backend/main.py"], /Contact: 5550100\./);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-pack-edge-"));
  const server = createStudioServer(tmpDir);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const html = await (await fetch(`${baseUrl}/`)).text();
    const csrfToken = html.match(/<meta name="csrf-token" content="([0-9a-f]{64})"/)[1];
    const postGenerate = async (body) => {
      const res = await fetch(`${baseUrl}/api/generate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: baseUrl,
          "X-DevStack-CSRF": csrfToken,
        },
        body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    };

    const clinicResp = await postGenerate({
      pack: "clinic-box",
      projectName: "test-clinic",
      brandName: "CarePlus\n# INJECTED_BRAND_MARKER",
      contact: "+1-555-0100\n# INJECTED_CONTACT_MARKER",
      writeToDisk: false,
    });
    assert.equal(clinicResp.status, 200);
    const pySrc = clinicResp.data.files["backend/main.py"];
    assert.equal(/^# INJECTED_BRAND_MARKER/m.test(pySrc), false);
    assert.equal(/^# INJECTED_CONTACT_MARKER/m.test(pySrc), false);

    const dukaanResp = await postGenerate({
      pack: "dukaan-box",
      projectName: "test-dukaan",
      brandName: "ApnaDukaan\n// INJECTED_JS_MARKER",
      contact: "+1-555-0100",
      writeToDisk: false,
    });
    assert.equal(dukaanResp.status, 200);
    const jsSrc = dukaanResp.data.files["backend/server.js"];
    assert.equal(/^\/\/ INJECTED_JS_MARKER/m.test(jsSrc), false);

    const nonStringResp = await postGenerate({
      pack: "coaching-box",
      projectName: "test-coaching",
      brandName: 9001,
      contact: 5550199,
      writeToDisk: false,
    });
    assert.equal(nonStringResp.status, 200);
    const coachingPySrc = nonStringResp.data.files["backend/main.py"];

    const filesToCheck = {
      clinicPy: path.join(tmpDir, "clinic_main.py"),
      clinicEdgePy: path.join(tmpDir, "clinic_edge_main.py"),
      coachingEdgePy: path.join(tmpDir, "coaching_edge_main.py"),
      coachingNumPy: path.join(tmpDir, "coaching_num_main.py"),
      dukaanJs: path.join(tmpDir, "dukaan_server.mjs"),
      dukaanEdgeJs: path.join(tmpDir, "dukaan_edge_server.mjs"),
    };
    await fs.writeFile(filesToCheck.clinicPy, pySrc, "utf8");
    await fs.writeFile(filesToCheck.clinicEdgePy, clinicEdge["backend/main.py"], "utf8");
    await fs.writeFile(filesToCheck.coachingEdgePy, coachingEdge["backend/main.py"], "utf8");
    await fs.writeFile(filesToCheck.coachingNumPy, coachingPySrc, "utf8");
    await fs.writeFile(filesToCheck.dukaanJs, jsSrc, "utf8");
    await fs.writeFile(filesToCheck.dukaanEdgeJs, dukaanEdge["backend/server.js"], "utf8");

    await execFileAsync(process.execPath, ["--check", filesToCheck.dukaanJs]);
    await execFileAsync(process.execPath, ["--check", filesToCheck.dukaanEdgeJs]);
    await execFileAsync("python3", [
      "-c",
      "import ast, sys\nfor p in sys.argv[1:]:\n    ast.parse(open(p, encoding='utf-8').read(), filename=p)\n",
      filesToCheck.clinicPy,
      filesToCheck.clinicEdgePy,
      filesToCheck.coachingEdgePy,
      filesToCheck.coachingNumPy,
    ]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("universal-ai and dukaan-box frontends use createElement and textContent without innerHTML", () => {
  const aiFiles = generateStackFiles({
    projectName: "safe-ai-chat",
    ...PRESETS["universal-ai"],
  });
  const dukaanFiles = generateBusinessPackFiles({
    packId: "dukaan-box",
    projectName: "safe-store",
  });

  for (const [label, html] of [
    ["universal-ai", aiFiles["frontend/index.html"]],
    ["dukaan-box", dukaanFiles["frontend/index.html"]],
  ]) {
    assert.equal(html.includes("innerHTML"), false, `${label} must not use innerHTML`);
    assert.ok(html.includes("document.createElement"), `${label} should use document.createElement`);
    assert.ok(html.includes("textContent"), `${label} should use textContent`);
  }
});

test("dukaan-box backend enforces explicit CORS allowlist and strict product validation", async () => {
  const dukaan = generateBusinessPackFiles({
    packId: "dukaan-box",
    projectName: "validated-store",
    brandName: "Safe Store",
  });
  const serverCode = dukaan["backend/server.js"];

  assert.equal(serverCode.includes("app.use(cors())"), false);
  assert.equal(serverCode.includes("...req.body"), false);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-dukaan-test-"));
  try {
    await fs.writeFile(
      path.join(tmpDir, "package.json"),
      JSON.stringify({ type: "module" }),
      "utf8"
    );
    await fs.mkdir(path.join(tmpDir, "node_modules/express"), { recursive: true });
    await fs.mkdir(path.join(tmpDir, "node_modules/cors"), { recursive: true });

    await fs.writeFile(
      path.join(tmpDir, "node_modules/express/package.json"),
      JSON.stringify({ name: "express", type: "module", main: "index.js" }),
      "utf8"
    );
    await fs.writeFile(
      path.join(tmpDir, "node_modules/express/index.js"),
      `export const state = { routes: {}, middlewares: [] };
export default function express() {
  return {
    use(mw) { state.middlewares.push(mw); },
    get(p, fn) { state.routes["GET " + p] = fn; },
    post(p, fn) { state.routes["POST " + p] = fn; },
    listen() {},
  };
}
express.json = () => "json-mw";
`,
      "utf8"
    );

    await fs.writeFile(
      path.join(tmpDir, "node_modules/cors/package.json"),
      JSON.stringify({ name: "cors", type: "module", main: "index.js" }),
      "utf8"
    );
    await fs.writeFile(
      path.join(tmpDir, "node_modules/cors/index.js"),
      `export let lastOptions = null;
export default function cors(opts) {
  lastOptions = opts;
  return { type: "cors", opts };
}
`,
      "utf8"
    );

    await fs.writeFile(path.join(tmpDir, "server.js"), serverCode, "utf8");

    const runner = `
import assert from "node:assert/strict";
import "./server.js";
import { state } from "express";
import { lastOptions } from "cors";

assert.ok(lastOptions && typeof lastOptions.origin === "function", "CORS must use an origin allowlist");

const checkOrigin = (origin) => new Promise((resolve, reject) => {
  lastOptions.origin(origin, (err, allowed) => (err ? reject(err) : resolve(allowed)));
});

assert.equal(await checkOrigin("http://localhost:3000"), true);
assert.equal(await checkOrigin("https://evil.example"), false);

function callPost(body) {
  let statusCode = 200;
  let payload = null;
  const res = {
    status(code) { statusCode = code; return this; },
    json(data) { payload = data; return this; },
  };
  state.routes["POST /api/products"]({ body }, res);
  return { statusCode, payload };
}

const unexpected = callPost({ name: "Tea", sku: "TEA-1", stock: 5, price: 99, role: "admin" });
assert.equal(unexpected.statusCode, 400);
assert.match(unexpected.payload.error, /Unexpected fields/);

const badTypes = callPost({ name: "", sku: "TEA-1", stock: -2, price: 99 });
assert.equal(badTypes.statusCode, 400);

const valid = callPost({ name: "Assam Tea", sku: "TEA-1", stock: 12, price: 240 });
assert.equal(valid.statusCode, 201);
assert.equal(valid.payload.name, "Assam Tea");
assert.equal(valid.payload.sku, "TEA-1");
assert.equal(valid.payload.stock, 12);
assert.equal(valid.payload.price, 240);
`;
    const runnerPath = path.join(tmpDir, "verify.mjs");
    await fs.writeFile(runnerPath, runner, "utf8");
    await execFileAsync(process.execPath, [runnerPath]);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("universal-ai, clinic-box, and coaching-box share canonical FastAPI Ollama proxy settings and valid Python syntax", async () => {
  const universalAi = generateStackFiles({
    projectName: "local-ai-box",
    ...PRESETS["universal-ai"],
  });
  const clinicBox = generateBusinessPackFiles({
    packId: "clinic-box",
    projectName: "careplus-clinic",
  });
  const coachingBox = generateBusinessPackFiles({
    packId: "coaching-box",
    projectName: "apex-coaching",
  });

  const expectedTimeout = Number.isInteger(OLLAMA_HTTP_TIMEOUT_SECONDS)
    ? `${OLLAMA_HTTP_TIMEOUT_SECONDS}.0`
    : String(OLLAMA_HTTP_TIMEOUT_SECONDS);
  const expectedTimeoutSnippet = `httpx.AsyncClient(timeout=${expectedTimeout})`;

  const samples = [
    ["universal-ai", universalAi["backend/main.py"]],
    ["clinic-box", clinicBox["backend/main.py"]],
    ["coaching-box", coachingBox["backend/main.py"]],
  ];

  for (const [label, mainPy] of samples) {
    assert.ok(mainPy.includes("CORSMiddleware"), `${label} should configure CORSMiddleware`);
    assert.ok(
      mainPy.includes('OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://ollama:11434")'),
      `${label} should define OLLAMA_BASE_URL default`
    );
    assert.ok(
      mainPy.includes('OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "llama3.2:1b")'),
      `${label} should define OLLAMA_MODEL default`
    );
    assert.ok(mainPy.includes('f"{OLLAMA_BASE_URL}/api/generate"'), `${label} should proxy /api/generate`);
    assert.ok(
      mainPy.includes(expectedTimeoutSnippet),
      `${label} should use canonical timeout ${expectedTimeoutSnippet}`
    );
    assert.equal(mainPy.includes("timeout=45.0"), false, `${label} must not use drifted 45.0s timeout`);
  }

  // Distinct domain endpoints remain intact
  assert.ok(universalAi["backend/main.py"].includes('@app.post("/api/chat")'));
  assert.ok(clinicBox["backend/main.py"].includes('@app.get("/api/appointments")'));
  assert.ok(clinicBox["backend/main.py"].includes('@app.post("/api/appointments")'));
  assert.ok(clinicBox["backend/main.py"].includes('@app.post("/api/receptionist")'));
  assert.ok(coachingBox["backend/main.py"].includes('@app.post("/api/doubt-solver")'));

  // All generated FastAPI files parse cleanly with Python AST
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-fastapi-ast-"));
  try {
    const paths = [];
    for (const [label, mainPy] of samples) {
      const filePath = path.join(tmpDir, `${label}.py`);
      await fs.writeFile(filePath, mainPy, "utf8");
      paths.push(filePath);
    }
    await execFileAsync("python3", [
      "-c",
      'import ast, sys\nfor p in sys.argv[1:]:\n    ast.parse(open(p, encoding="utf-8").read(), filename=p)\n',
      ...paths,
    ]);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("Business Packs emit hardened PostgreSQL DDL with DATE, TIMESTAMPTZ, CHECK constraints, indexes, and versioned migrations", () => {
  const clinic = generateBusinessPackFiles({ packId: "clinic-box", projectName: "clinic-test" });
  const dukaan = generateBusinessPackFiles({ packId: "dukaan-box", projectName: "dukaan-test" });
  const coaching = generateBusinessPackFiles({ packId: "coaching-box", projectName: "coaching-test" });

  for (const [packId, files] of [
    ["clinic-box", clinic],
    ["dukaan-box", dukaan],
    ["coaching-box", coaching],
  ]) {
    assert.equal(files["db/init.sql"], undefined, `${packId} should not emit unversioned db/init.sql`);
    assert.ok(files["db/migrations/001_initial.sql"], `${packId} must emit db/migrations/001_initial.sql`);
    assert.ok(files["db/migrate.sh"], `${packId} must emit db/migrate.sh`);
    assert.match(
      files["db/migrations/001_initial.sql"],
      /TIMESTAMPTZ NOT NULL DEFAULT NOW\(\)/,
      `${packId} must use TIMESTAMPTZ NOT NULL DEFAULT NOW()`
    );
    assert.match(
      files["db/migrations/001_initial.sql"],
      /CHECK\s*\(/,
      `${packId} must include CHECK constraints`
    );
    assert.match(
      files["db/migrations/001_initial.sql"],
      /CREATE INDEX IF NOT EXISTS/,
      `${packId} must include CREATE INDEX statements`
    );
  }

  // clinic-box specifics
  const clinicSql = clinic["db/migrations/001_initial.sql"];
  assert.match(clinicSql, /visit_date\s+DATE\s+NOT NULL/);
  assert.match(clinicSql, /patient_name\s+TEXT\s+NOT NULL\s+CHECK\s*\(/);
  assert.match(clinicSql, /phone\s+TEXT\s+NOT NULL\s+CHECK\s*\(/);
  assert.match(clinicSql, /ON appointments\s*\(visit_date\)/);
  assert.match(clinicSql, /ON appointments\s*\(phone\)/);

  // dukaan-box specifics
  const dukaanSql = dukaan["db/migrations/001_initial.sql"];
  assert.match(dukaanSql, /name\s+TEXT\s+NOT NULL\s+CHECK\s*\(/);
  assert.match(dukaanSql, /sku\s+TEXT\s+UNIQUE\s+NOT NULL\s+CHECK\s*\(/);
  assert.match(dukaanSql, /stock\s+INTEGER\s+NOT NULL\s+DEFAULT 0\s+CHECK\s*\(stock >= 0\)/);
  assert.match(dukaanSql, /price\s+NUMERIC\(10,\s*2\)\s+NOT NULL\s+DEFAULT 0\s+CHECK\s*\(price >= 0\)/);
  assert.match(dukaanSql, /ON products\s*\(stock\)\s+WHERE stock <= 5/);

  // coaching-box specifics
  const coachingSql = coaching["db/migrations/001_initial.sql"];
  assert.match(coachingSql, /subject\s+TEXT\s+NOT NULL\s+CHECK\s*\(/);
  assert.match(coachingSql, /title\s+TEXT\s+NOT NULL\s+CHECK\s*\(/);
  assert.match(coachingSql, /content\s+TEXT\s+NOT NULL\s+CHECK\s*\(/);
  assert.match(coachingSql, /ON study_notes\s*\(subject,\s*created_at DESC\)/);
});
