/**
 * Starter code and Dockerfile templates for selectable stack components.
 * Each template returns a map of { relativePath: content }.
 */

export const FRONTEND_TEMPLATES = {
  bootstrap: (projectName) => ({
    "frontend/Dockerfile": `FROM nginx:1.27-alpine
COPY . /usr/share/nginx/html
EXPOSE 80
`,
    "frontend/index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${projectName} — Bootstrap Stack</title>
    <link
      href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css"
      rel="stylesheet"
    />
  </head>
  <body class="bg-light">
    <nav class="navbar navbar-dark bg-dark mb-4">
      <div class="container">
        <span class="navbar-brand fw-bold">${projectName}</span>
      </div>
    </nav>
    <main class="container">
      <div class="p-5 bg-white rounded-3 shadow-sm">
        <h1 class="display-6 fw-bold">DevStack Ready</h1>
        <p class="lead text-secondary">
          Running Bootstrap 5 inside a containerized Nginx server.
        </p>
      </div>
    </main>
    <script src="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js"></script>
  </body>
</html>
`,
  }),

  tailwind: (projectName, options = {}) => {
    const isAiWired = options.ai === "ollama" && options.backend === "fastapi";
    const backendPort = options.ports?.backend ?? 8000;
    const aiPort = options.ports?.ai ?? 11434;
    const bodyHtml = isAiWired
      ? `    <div class="w-full max-w-2xl rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-xl">
      <h1 class="text-2xl font-bold text-sky-400">${projectName} — Universal Local AI</h1>
      <p class="mt-1 text-sm text-slate-400">Connected to FastAPI (:${backendPort}) + Ollama (:${aiPort})</p>
      <div id="messages" class="mt-4 h-64 overflow-y-auto space-y-2 rounded-lg bg-slate-950 p-4 text-sm"></div>
      <form id="chat-form" class="mt-4 flex gap-2">
        <input id="prompt" type="text" placeholder="Ask anything (offline local LLM)..." class="flex-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-white focus:outline-none focus:border-sky-500" required />
        <button type="submit" class="rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-sky-400">Send</button>
      </form>
    </div>
    <script>
      const form = document.getElementById("chat-form");
      const messages = document.getElementById("messages");
      function appendMessage(label, labelClass, text) {
        const row = document.createElement("div");
        const prefix = document.createElement("span");
        prefix.className = labelClass;
        prefix.textContent = label;
        const body = document.createElement("span");
        body.textContent = " " + String(text ?? "");
        row.append(prefix, body);
        messages.appendChild(row);
      }
      function appendError(text) {
        const row = document.createElement("div");
        row.className = "text-rose-400";
        row.textContent = String(text ?? "");
        messages.appendChild(row);
      }
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const input = document.getElementById("prompt");
        const prompt = input.value.trim();
        if (!prompt) return;
        appendMessage("You:", "text-sky-400 font-semibold", prompt);
        input.value = "";
        try {
          const res = await fetch("http://localhost:${backendPort}/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ prompt }),
          });
          const data = await res.json();
          appendMessage("AI:", "text-emerald-400 font-semibold", data.reply || data.detail || "");
        } catch (err) {
          appendError("Backend unreachable: " + (err && err.message ? err.message : String(err)));
        }
        messages.scrollTop = messages.scrollHeight;
      });
    </script>`
      : `    <div class="max-w-xl rounded-2xl border border-slate-800 bg-slate-900 p-8 shadow-xl">
      <h1 class="text-3xl font-bold text-sky-400">${projectName}</h1>
      <p class="mt-3 text-slate-300">
        Tailwind CSS + Vite container is up and running.
      </p>
    </div>`;

    return {
      "frontend/Dockerfile": `FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install
COPY . .
EXPOSE 5173
CMD ["npm", "run", "dev", "--", "--host", "0.0.0.0"]
`,
      "frontend/package.json": JSON.stringify(
        {
          name: `${projectName}-frontend`,
          private: true,
          version: "0.1.0",
          type: "module",
          scripts: { dev: "vite", build: "vite build" },
          dependencies: {},
          devDependencies: { vite: "^6.0.0" },
        },
        null,
        2
      ) + "\n",
      "frontend/index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${projectName} — Tailwind Stack</title>
    <script src="https://cdn.tailwindcss.com"></script>
  </head>
  <body class="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6">
${bodyHtml}
  </body>
</html>
`,
    };
  },

  nextjs: (projectName) => ({
    "frontend/Dockerfile": `FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install
COPY . .
EXPOSE 3000
CMD ["npm", "run", "dev", "--", "-H", "0.0.0.0"]
`,
    "frontend/package.json": JSON.stringify(
      {
        name: `${projectName}-frontend`,
        private: true,
        version: "0.1.0",
        scripts: { dev: "next dev", build: "next build", start: "next start" },
        dependencies: { next: "^15.0.0", react: "^19.0.0", "react-dom": "^19.0.0" },
      },
      null,
      2
    ) + "\n",
    "frontend/app/layout.js": `export const metadata = {
  title: "${projectName}",
  description: "Generated by devstack-box",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", margin: 0, padding: "2rem" }}>
        {children}
      </body>
    </html>
  );
}
`,
    "frontend/app/page.js": `export default function HomePage() {
  return (
    <main>
      <h1>${projectName}</h1>
      <p>Next.js container is running.</p>
    </main>
  );
}
`,
  }),
};

export const OLLAMA_HTTP_TIMEOUT_SECONDS = 60.0;

function serializePythonString(value) {
  return JSON.stringify(String(value))
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function formatPythonTimeout(seconds) {
  return Number.isInteger(seconds) ? `${seconds}.0` : String(seconds);
}

/**
 * Shared builder for FastAPI backends that proxy prompts to a local Ollama container.
 */
export function buildFastApiOllamaMainPy({
  appTitle,
  healthPayloadExpr,
  routePath,
  handlerName,
  requestModelName,
  promptExpr = "body.prompt",
  promptSetupLines = [],
  errorPrefix = "Ollama error",
  extraGlobals = [],
  extraModels = [],
  extraRoutes = [],
  timeoutSeconds = OLLAMA_HTTP_TIMEOUT_SECONDS,
}) {
  const globalLines = [
    ...extraGlobals,
    'OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://ollama:11434")',
    'OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "llama3.2:1b")',
    'OLLAMA_NUM_PREDICT = max(1, int(os.getenv("OLLAMA_NUM_PREDICT", "512")))',
    'OLLAMA_MAX_RESPONSE_CHARS = max(64, int(os.getenv("OLLAMA_MAX_RESPONSE_CHARS", "8000")))',
  ];

  const modelBlocks = [
    ...extraModels,
    `class ${requestModelName}(BaseModel):
    prompt: str`,
  ];

  const promptSetupBlock =
    promptSetupLines.length > 0
      ? promptSetupLines.map((line) => `    ${line}`).join("\n") + "\n"
      : "";

  const routeBlocks = [
    `@app.get("/health")
def health():
    return ${healthPayloadExpr}`,
    ...extraRoutes,
    `@app.post(${serializePythonString(routePath)})
async def ${handlerName}(body: ${requestModelName}):
${promptSetupBlock}    try:
        async with httpx.AsyncClient(timeout=${formatPythonTimeout(timeoutSeconds)}) as client:
            resp = await client.post(
                f"{OLLAMA_BASE_URL}/api/generate",
                json={
                    "model": OLLAMA_MODEL,
                    "prompt": ${promptExpr},
                    "stream": False,
                    "options": {"num_predict": OLLAMA_NUM_PREDICT},
                },
            )
            resp.raise_for_status()
            payload = resp.json()
            reply = str(payload.get("response", ""))
            truncated = False
            if len(reply) > OLLAMA_MAX_RESPONSE_CHARS:
                reply = reply[:OLLAMA_MAX_RESPONSE_CHARS]
                truncated = True
            return {"reply": reply, "truncated": truncated}
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"${errorPrefix}: {exc}") from exc`,
  ];

  return `import os
import httpx
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

app = FastAPI(title=${serializePythonString(appTitle)})
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

${globalLines.join("\n")}


${modelBlocks.join("\n\n\n")}


${routeBlocks.join("\n\n\n")}
`;
}

export const BACKEND_TEMPLATES = {
  express: (projectName) => ({
    "backend/Dockerfile": `FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install
COPY . .
EXPOSE 5000
CMD ["npm", "start"]
`,
    "backend/package.json": JSON.stringify(
      {
        name: `${projectName}-backend`,
        version: "0.1.0",
        type: "module",
        scripts: { start: "node server.js" },
        dependencies: { express: "^4.21.0", cors: "^2.8.5" },
      },
      null,
      2
    ) + "\n",
    "backend/server.js": `import express from "express";
import cors from "cors";

const app = express();
const port = Number(process.env.PORT || 5000);

app.use(cors());
app.use(express.json());

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "${projectName}-backend" });
});

app.listen(port, "0.0.0.0", () => {
  console.log(\`Express API listening on port \${port}\`);
});
`,
  }),

  fastapi: (projectName, options = {}) => {
    const hasOllama = options.ai === "ollama";
    const requirements = hasOllama
      ? `fastapi>=0.115.0
uvicorn[standard]>=0.32.0
httpx>=0.27.0
`
      : `fastapi>=0.115.0
uvicorn[standard]>=0.32.0
`;

    const mainPy = hasOllama
      ? buildFastApiOllamaMainPy({
          appTitle: `${projectName} Universal AI API`,
          healthPayloadExpr: `{"status": "ok", "service": ${serializePythonString(`${projectName}-fastapi`)}, "ollama": OLLAMA_BASE_URL}`,
          routePath: "/api/chat",
          handlerName: "chat",
          requestModelName: "ChatRequest",
          promptExpr: "body.prompt",
          errorPrefix: "Ollama error",
        })
      : `from fastapi import FastAPI

app = FastAPI(title="${projectName} API")


@app.get("/health")
def health():
    return {"status": "ok", "service": "${projectName}-fastapi"}
`;

    return {
      "backend/Dockerfile": `FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
EXPOSE 8000
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000", "--reload"]
`,
      "backend/requirements.txt": requirements,
      "backend/main.py": mainPy,
    };
  },

  gin: (projectName) => ({
    "backend/Dockerfile": `FROM golang:1.23-alpine
WORKDIR /app
COPY go.mod ./
RUN go mod download || true
COPY . .
RUN go build -o /usr/local/bin/server .
EXPOSE 8080
CMD ["/usr/local/bin/server"]
`,
    "backend/go.mod": `module ${projectName.replace(/[^a-zA-Z0-9_-]/g, "")}-backend

go 1.23

require github.com/gin-gonic/gin v1.10.0
`,
    "backend/main.go": `package main

import (
	"net/http"

	"github.com/gin-gonic/gin"
)

func main() {
	r := gin.Default()
	r.GET("/health", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{
			"status":  "ok",
			"service": "${projectName}-gin",
		})
	})
	_ = r.Run(":8080")
}
`,
  }),
};

export const AI_TEMPLATES = {
  "langchain-api": (projectName) => ({
    "ai-service/Dockerfile": `FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
EXPOSE 8100
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8100"]
`,
    "ai-service/requirements.txt": `fastapi>=0.115.0
uvicorn[standard]>=0.32.0
httpx>=0.27.0
langchain-core>=0.3.0
`,
    "ai-service/app.py": `import ast
import json
import operator
import os
import time
from datetime import datetime, timezone
from typing import Any, Callable

import httpx
from fastapi import FastAPI, HTTPException
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage
from pydantic import BaseModel

app = FastAPI(title=${JSON.stringify(`${projectName} AI Service`)})

AI_PROVIDER = os.getenv("AI_PROVIDER", "gemini").strip().lower()
OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://ollama:11434").rstrip("/")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "llama3.2:1b")
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-2.0-flash")
OPENAI_MODEL = os.getenv("OPENAI_MODEL", "gpt-4o-mini")
OPENAI_BASE_URL = os.getenv("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/")

AGENT_MAX_STEPS = max(1, int(os.getenv("AGENT_MAX_STEPS", "4")))
AGENT_MAX_TOKENS = max(1, int(os.getenv("AGENT_MAX_TOKENS", "512")))
AGENT_TIMEOUT_SECONDS = max(1.0, float(os.getenv("AGENT_TIMEOUT_SECONDS", "45")))
MAX_RESPONSE_CHARS = max(64, AGENT_MAX_TOKENS * 8)

_SAFE_BIN_OPS: dict[type[ast.operator], Callable[[float, float], float]] = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod,
    ast.Pow: operator.pow,
}
_SAFE_UNARY_OPS: dict[type[ast.unaryop], Callable[[float], float]] = {
    ast.UAdd: operator.pos,
    ast.USub: operator.neg,
}


def _eval_math_node(node: ast.AST) -> float:
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
        return float(node.value)
    if isinstance(node, ast.BinOp) and type(node.op) in _SAFE_BIN_OPS:
        left = _eval_math_node(node.left)
        right = _eval_math_node(node.right)
        if isinstance(node.op, ast.Pow) and abs(right) > 100:
            raise ValueError("Exponent too large")
        return _SAFE_BIN_OPS[type(node.op)](left, right)
    if isinstance(node, ast.UnaryOp) and type(node.op) in _SAFE_UNARY_OPS:
        return _SAFE_UNARY_OPS[type(node.op)](_eval_math_node(node.operand))
    raise ValueError("Unsupported arithmetic expression")


def tool_get_utc_time(_arg: str = "") -> str:
    return datetime.now(timezone.utc).isoformat()


def tool_safe_math(expression: str) -> str:
    expr = str(expression or "").strip()
    if not expr or len(expr) > 120:
        return "Invalid arithmetic expression"
    tree = ast.parse(expr, mode="eval")
    result = _eval_math_node(tree.body)
    return str(int(result) if result.is_integer() else round(result, 6))


def tool_service_info(_arg: str = "") -> str:
    return json.dumps(
        {
            "service": ${JSON.stringify(`${projectName}-ai-service`)},
            "provider": AI_PROVIDER,
            "max_steps": AGENT_MAX_STEPS,
            "max_tokens": AGENT_MAX_TOKENS,
            "timeout_seconds": AGENT_TIMEOUT_SECONDS,
            "tools": sorted(READ_ONLY_TOOLS.keys()),
        }
    )


# Explicit read-only tool registry. Shell execution and filesystem writes are strictly disallowed.
READ_ONLY_TOOLS: dict[str, Callable[[str], str]] = {
    "get_utc_time": tool_get_utc_time,
    "safe_math": tool_safe_math,
    "service_info": tool_service_info,
}


class PromptRequest(BaseModel):
    prompt: str


def _messages_to_prompt(messages: list[Any]) -> str:
    lines = []
    for msg in messages:
        role = getattr(msg, "type", "user").upper()
        lines.append(f"{role}: {msg.content}")
    return "\\n".join(lines)


def _messages_to_openai(messages: list[Any]) -> list[dict[str, str]]:
    role_map = {"system": "system", "human": "user", "ai": "assistant"}
    return [
        {"role": role_map.get(getattr(m, "type", "human"), "user"), "content": str(m.content)}
        for m in messages
    ]


async def call_llm(
    messages: list[Any],
    *,
    max_tokens: int,
    timeout_seconds: float,
) -> dict[str, Any]:
    provider = os.getenv("AI_PROVIDER", AI_PROVIDER).strip().lower()
    if timeout_seconds <= 0:
        raise TimeoutError("Agent wall-clock timeout reached")

    async with httpx.AsyncClient(timeout=timeout_seconds) as client:
        if provider == "ollama":
            resp = await client.post(
                f"{OLLAMA_BASE_URL}/api/generate",
                json={
                    "model": OLLAMA_MODEL,
                    "prompt": _messages_to_prompt(messages),
                    "stream": False,
                    "options": {"num_predict": max_tokens},
                },
            )
            resp.raise_for_status()
            data = resp.json()
            return {
                "text": str(data.get("response", "")),
                "hit_token_limit": data.get("done_reason") == "length",
            }

        if provider == "gemini":
            api_key = os.getenv("GEMINI_API_KEY", "").strip()
            if not api_key or api_key == "your-gemini-api-key":
                raise RuntimeError("GEMINI_API_KEY is not configured")
            url = (
                f"https://generativelanguage.googleapis.com/v1beta/models/"
                f"{GEMINI_MODEL}:generateContent?key={api_key}"
            )
            resp = await client.post(
                url,
                json={
                    "contents": [{"parts": [{"text": _messages_to_prompt(messages)}]}],
                    "generationConfig": {"maxOutputTokens": max_tokens},
                },
            )
            resp.raise_for_status()
            data = resp.json()
            candidate = (data.get("candidates") or [{}])[0]
            parts = (candidate.get("content") or {}).get("parts") or []
            text = "".join(str(p.get("text", "")) for p in parts)
            return {
                "text": text,
                "hit_token_limit": candidate.get("finishReason") == "MAX_TOKENS",
            }

        if provider == "openai":
            api_key = os.getenv("OPENAI_API_KEY", "").strip()
            if not api_key or api_key == "your-openai-api-key":
                raise RuntimeError("OPENAI_API_KEY is not configured")
            resp = await client.post(
                f"{OPENAI_BASE_URL}/chat/completions",
                headers={"Authorization": f"Bearer {api_key}"},
                json={
                    "model": OPENAI_MODEL,
                    "messages": _messages_to_openai(messages),
                    "max_tokens": max_tokens,
                },
            )
            resp.raise_for_status()
            data = resp.json()
            choice = (data.get("choices") or [{}])[0]
            text = str((choice.get("message") or {}).get("content", ""))
            return {
                "text": text,
                "hit_token_limit": choice.get("finish_reason") == "length",
            }

        raise RuntimeError(f"Unsupported AI_PROVIDER: {provider}")


def _parse_tool_call(text: str) -> dict[str, str] | None:
    stripped = text.strip()
    if not stripped.startswith("{") or not stripped.endswith("}"):
        return None
    try:
        parsed = json.loads(stripped)
    except json.JSONDecodeError:
        return None
    if isinstance(parsed, dict) and isinstance(parsed.get("tool"), str):
        return {"tool": parsed["tool"].strip(), "input": str(parsed.get("input", ""))}
    return None


async def run_bounded_agent(
    prompt: str,
    *,
    max_steps: int = AGENT_MAX_STEPS,
    max_tokens: int = AGENT_MAX_TOKENS,
    timeout_seconds: float = AGENT_TIMEOUT_SECONDS,
) -> dict[str, Any]:
    start = time.monotonic()
    steps: list[dict[str, Any]] = []
    tool_names = ", ".join(sorted(READ_ONLY_TOOLS.keys()))
    messages: list[Any] = [
        SystemMessage(
            content=(
                "You are a bounded read-only AI assistant. "
                f"Available read-only tools: {tool_names}. "
                'To call a tool, respond ONLY with JSON: {"tool": "<name>", "input": "<arg>"}. '
                "Otherwise, respond directly with your concise final answer."
            )
        ),
        HumanMessage(content=prompt),
    ]

    reply = ""
    stop_reason = "completed"

    for step_num in range(1, max_steps + 1):
        remaining = timeout_seconds - (time.monotonic() - start)
        if remaining <= 0:
            stop_reason = "timeout"
            break

        try:
            llm_result = await call_llm(
                messages,
                max_tokens=max_tokens,
                timeout_seconds=remaining,
            )
        except (TimeoutError, httpx.TimeoutException):
            stop_reason = "timeout"
            break

        raw_text = str(llm_result.get("text", ""))
        hit_token_limit = bool(llm_result.get("hit_token_limit", False))
        max_chars = max(64, max_tokens * 8)
        if len(raw_text) > max_chars:
            raw_text = raw_text[:max_chars]
            hit_token_limit = True

        if hit_token_limit:
            reply = raw_text
            steps.append({"step": step_num, "action": "answer", "output": reply})
            stop_reason = "max_tokens"
            break

        tool_call = _parse_tool_call(raw_text)
        if tool_call is None:
            reply = raw_text
            steps.append({"step": step_num, "action": "answer", "output": reply})
            stop_reason = "completed"
            break

        tool_name = tool_call["tool"]
        tool_input = tool_call["input"]
        tool_fn = READ_ONLY_TOOLS.get(tool_name)
        if tool_fn is None:
            observation = f"Blocked tool '{tool_name}': only read-only tools ({tool_names}) are permitted."
            steps.append(
                {
                    "step": step_num,
                    "action": "tool_blocked",
                    "tool": tool_name,
                    "input": tool_input,
                    "output": observation,
                }
            )
            messages.append(AIMessage(content=raw_text))
            messages.append(HumanMessage(content=f"Tool observation: {observation}"))
        else:
            try:
                observation = str(tool_fn(tool_input))
            except Exception as exc:
                observation = f"Tool error: {exc}"
            steps.append(
                {
                    "step": step_num,
                    "action": "tool",
                    "tool": tool_name,
                    "input": tool_input,
                    "output": observation,
                }
            )
            messages.append(AIMessage(content=raw_text))
            messages.append(HumanMessage(content=f"Tool observation ({tool_name}): {observation}"))

        if step_num == max_steps:
            stop_reason = "max_steps"
            reply = observation

    elapsed_ms = int((time.monotonic() - start) * 1000)
    return {
        "reply": reply,
        "steps": steps,
        "stop_reason": stop_reason,
        "elapsed_ms": elapsed_ms,
    }


@app.get("/health")
def health():
    return {
        "status": "ok",
        "model_provider": os.getenv("AI_PROVIDER", AI_PROVIDER),
        "limits": {
            "max_steps": AGENT_MAX_STEPS,
            "max_tokens": AGENT_MAX_TOKENS,
            "timeout_seconds": AGENT_TIMEOUT_SECONDS,
        },
        "tools": sorted(READ_ONLY_TOOLS.keys()),
    }


@app.post("/chat")
async def chat(body: PromptRequest):
    try:
        return await run_bounded_agent(body.prompt)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"AI provider error: {exc}") from exc
`,
  }),
};
