import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { generateStackFiles } from "../src/generators.js";
import { evaluatePlannerGoldenDataset } from "../scripts/run-ai-evals.mjs";

test("langchain-api template dispatches to gemini, openai, and ollama and returns HTTP 503 when unconfigured", () => {
  const files = generateStackFiles({
    projectName: "agent-demo",
    frontend: "none",
    backend: "none",
    database: "none",
    ai: "langchain-api",
  });

  const appPy = files["ai-service/app.py"];
  assert.ok(appPy, "ai-service/app.py should be generated");
  assert.ok(!appPy.includes("AI service received:"), "echo stub must be removed");
  assert.ok(appPy.includes("x-goog-api-key"), "Gemini adapter must send API key via x-goog-api-key header");
  assert.ok(!appPy.includes("?key="), "Gemini adapter must not pass API key in URL query string");

  const envExample = files[".env.example"];
  assert.ok(envExample.includes("AI_PROVIDER=gemini"));
  assert.ok(envExample.includes("GEMINI_API_KEY="));
  assert.ok(envExample.includes("OPENAI_API_KEY="));
  assert.ok(envExample.includes("OLLAMA_BASE_URL="));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "devstack-langchain-test-"));
  try {
    const appPath = path.join(tmpDir, "app.py");
    fs.writeFileSync(appPath, appPy, "utf8");

    // 1. Validate Python syntax
    execFileSync("python3", ["-m", "py_compile", appPath], { stdio: "pipe" });

    // 2. Execute real provider dispatch & HTTP 503 error checks using local stub HTTP server
    const runnerPy = `
import http.server
import importlib.util
import json
import os
import sys
import threading
import types

# Provide lightweight FastAPI / Pydantic shims if not installed in bare Python
if importlib.util.find_spec("fastapi") is None:
    fastapi_mod = types.ModuleType("fastapi")

    class HTTPException(Exception):
        def __init__(self, status_code: int, detail: str):
            super().__init__(detail)
            self.status_code = status_code
            self.detail = detail

    class FastAPI:
        def __init__(self, *args, **kwargs):
            pass
        def get(self, *args, **kwargs):
            return lambda fn: fn
        def post(self, *args, **kwargs):
            return lambda fn: fn

    fastapi_mod.FastAPI = FastAPI
    fastapi_mod.HTTPException = HTTPException
    sys.modules["fastapi"] = fastapi_mod

if importlib.util.find_spec("pydantic") is None:
    pydantic_mod = types.ModuleType("pydantic")

    class BaseModel:
        def __init__(self, **kwargs):
            for k, v in kwargs.items():
                setattr(self, k, v)
            if not hasattr(self, "system_prompt"):
                self.system_prompt = None
            if not hasattr(self, "temperature"):
                self.temperature = 0.7

    pydantic_mod.BaseModel = BaseModel
    sys.modules["pydantic"] = pydantic_mod

from fastapi import HTTPException

spec = importlib.util.spec_from_file_location("ai_app", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

received = []

class StubHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass
    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = json.loads(self.rfile.read(length).decode("utf-8"))
        received.append({
            "path": self.path,
            "headers": {k.lower(): v for k, v in self.headers.items()},
            "body": body,
        })
        if "/v1beta/models/" in self.path:
            resp = {"candidates": [{"content": {"parts": [{"text": "gemini-live-reply"}]}}]}
        elif self.path.endswith("/chat/completions"):
            resp = {"model": "gpt-4o-mini", "choices": [{"message": {"content": "openai-live-reply"}}]}
        elif self.path.endswith("/api/chat"):
            resp = {"model": "llama3.2:1b", "message": {"content": "ollama-live-reply"}}
        else:
            self.send_response(404)
            self.end_headers()
            return
        payload = json.dumps(resp).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

server = http.server.HTTPServer(("127.0.0.1", 0), StubHandler)
port = server.server_address[1]
thread = threading.Thread(target=server.serve_forever, daemon=True)
thread.start()

base = f"http://127.0.0.1:{port}"
try:
    # Unconfigured Gemini placeholder key -> HTTP 503 with guidance
    os.environ["AI_PROVIDER"] = "gemini"
    os.environ["GEMINI_API_KEY"] = "your-gemini-api-key"
    os.environ["GEMINI_BASE_URL"] = base
    try:
        mod.chat(mod.PromptRequest(prompt="Hello"))
        raise AssertionError("Expected HTTPException 503 for placeholder GEMINI_API_KEY")
    except HTTPException as exc:
        assert exc.status_code == 503, f"Expected 503, got {exc.status_code}"
        assert "GEMINI_API_KEY" in exc.detail and ".env" in exc.detail

    # Configured Gemini -> dispatches with x-goog-api-key header (not ?key=)
    os.environ["GEMINI_API_KEY"] = "real-gemini-test-key"
    gem_res = mod.chat(mod.PromptRequest(prompt="Summarize architecture"))
    assert gem_res == {"reply": "gemini-live-reply", "provider": "gemini", "model": "gemini-2.5-flash-001"}
    assert received[-1]["headers"].get("x-goog-api-key") == "real-gemini-test-key"
    assert "?key=" not in received[-1]["path"]

    # Unconfigured OpenAI -> HTTP 503 with guidance
    os.environ["AI_PROVIDER"] = "openai"
    os.environ["OPENAI_API_KEY"] = ""
    os.environ["OPENAI_BASE_URL"] = f"{base}/v1"
    try:
        mod.chat(mod.PromptRequest(prompt="Hello"))
        raise AssertionError("Expected HTTPException 503 for missing OPENAI_API_KEY")
    except HTTPException as exc:
        assert exc.status_code == 503
        assert "OPENAI_API_KEY" in exc.detail and ".env" in exc.detail

    # Configured OpenAI -> dispatches with Authorization: Bearer
    os.environ["OPENAI_API_KEY"] = "real-openai-test-key"
    oai_res = mod.chat(mod.PromptRequest(prompt="Explain containers"))
    assert oai_res == {"reply": "openai-live-reply", "provider": "openai", "model": "gpt-4o-mini"}
    assert received[-1]["headers"].get("authorization") == "Bearer real-openai-test-key"

    # Unconfigured Ollama -> HTTP 503 with guidance
    os.environ["AI_PROVIDER"] = "ollama"
    os.environ["OLLAMA_BASE_URL"] = ""
    try:
        mod.chat(mod.PromptRequest(prompt="Hello"))
        raise AssertionError("Expected HTTPException 503 for missing OLLAMA_BASE_URL")
    except HTTPException as exc:
        assert exc.status_code == 503
        assert "OLLAMA_BASE_URL" in exc.detail and ".env" in exc.detail

    # Configured Ollama -> dispatches to /api/chat
    os.environ["OLLAMA_BASE_URL"] = base
    oll_res = mod.chat(mod.PromptRequest(prompt="Local inference"))
    assert oll_res == {"reply": "ollama-live-reply", "provider": "ollama", "model": "llama3.2:1b"}
    assert received[-1]["path"] == "/api/chat"

    # Unsupported provider -> HTTP 503 with supported providers guidance
    os.environ["AI_PROVIDER"] = "unknown-provider"
    try:
        mod.chat(mod.PromptRequest(prompt="Hello"))
        raise AssertionError("Expected HTTPException 503 for unsupported AI_PROVIDER")
    except HTTPException as exc:
        assert exc.status_code == 503
        assert "gemini" in exc.detail and "openai" in exc.detail and "ollama" in exc.detail

    print("PYTHON_PROVIDER_TESTS_OK")
finally:
    server.shutdown()
`;

    const out = execFileSync("python3", ["-c", runnerPy, appPath], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.ok(out.includes("PYTHON_PROVIDER_TESTS_OK"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("planner golden dataset eval runner passes on baseline fixtures and fails when accuracy drops below threshold", () => {
  const scorecard = evaluatePlannerGoldenDataset();
  assert.equal(scorecard.passed, true);
  assert.equal(scorecard.suite, "devstack-box-planner");
  assert.ok(scorecard.metrics.totalCases >= 10);
  assert.ok(scorecard.metrics.exactMatchRate >= scorecard.thresholds.minExactMatchRate);
  assert.ok(scorecard.metrics.fieldAccuracy >= scorecard.thresholds.minFieldAccuracy);

  // Verify regression gate fails when a dataset contains mismatched expectations
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "devstack-eval-fail-"));
  try {
    const brokenDatasetPath = path.join(tmpDir, "broken.json");
    const outPath = path.join(tmpDir, "scorecard.json");
    fs.writeFileSync(
      brokenDatasetPath,
      JSON.stringify({
        version: "1.0.0",
        suite: "devstack-box-planner",
        thresholds: { minExactMatchRate: 0.9, minFieldAccuracy: 0.95 },
        cases: [
          {
            id: "forced-regression",
            idea: "High speed backend only microservice with redis cache",
            expected: {
              frontend: "bootstrap",
              backend: "express",
              database: "mongodb",
              ai: "chromadb",
            },
          },
        ],
      }),
      "utf8"
    );

    let failed = false;
    try {
      execFileSync(
        process.execPath,
        ["scripts/run-ai-evals.mjs", "--dataset", brokenDatasetPath, "--output", outPath],
        { cwd: path.resolve(import.meta.dirname, ".."), stdio: "pipe" }
      );
    } catch (err) {
      failed = err.status === 1;
    }
    assert.equal(failed, true, "eval runner must exit 1 when accuracy drops below threshold");
    const written = JSON.parse(fs.readFileSync(outPath, "utf8"));
    assert.equal(written.passed, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
