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
                json={"model": OLLAMA_MODEL, "prompt": ${promptExpr}, "stream": False},
            )
            resp.raise_for_status()
            return {"reply": resp.json().get("response", "")}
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
langchain-core>=0.3.0
`,
    "ai-service/app.py": `import json
import os
import urllib.error
import urllib.request
from typing import Any, Optional

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

try:
    from langchain_core.messages import AIMessage, HumanMessage, SystemMessage
    from langchain_core.runnables import RunnableLambda
except ImportError:  # pragma: no cover - allows bare-stdlib unit tests
    class _BaseMessage:
        def __init__(self, content: str):
            self.content = content

    class HumanMessage(_BaseMessage):
        pass

    class SystemMessage(_BaseMessage):
        pass

    class AIMessage(_BaseMessage):
        pass

    class RunnableLambda:
        def __init__(self, func):
            self._func = func

        def invoke(self, value):
            return self._func(value)


app = FastAPI(title="${projectName} AI Service")

PLACEHOLDER_KEYS = {
    "",
    "your-gemini-api-key",
    "your-openai-api-key",
    "changeme",
    "replace-me",
}

DEFAULT_GEMINI_MODEL = "gemini-2.5-flash-001"
DEFAULT_OPENAI_MODEL = "gpt-4o-mini"
DEFAULT_OLLAMA_BASE_URL = "http://ollama:11434"
DEFAULT_OLLAMA_MODEL = "llama3.2:1b"


class PromptRequest(BaseModel):
    prompt: str
    system_prompt: Optional[str] = None
    temperature: float = 0.7


class ProviderConfigError(RuntimeError):
    """Raised when the selected AI_PROVIDER is missing required credentials or URL."""


def _is_unconfigured(value: Optional[str]) -> bool:
    return (value or "").strip().lower() in PLACEHOLDER_KEYS


def _http_post_json(
    url: str,
    payload: dict[str, Any],
    headers: dict[str, str],
    timeout: float = 45.0,
) -> dict[str, Any]:
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/json", **headers},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw)
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:200]
        raise HTTPException(
            status_code=502,
            detail=f"Upstream AI provider returned HTTP {exc.code}: {detail}",
        ) from exc
    except urllib.error.URLError as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Unable to reach upstream AI provider: {exc.reason}",
        ) from exc


def _call_gemini(messages: list[Any], temperature: float) -> dict[str, str]:
    api_key = (os.getenv("GEMINI_API_KEY") or "").strip()
    if _is_unconfigured(api_key):
        raise ProviderConfigError(
            "GEMINI_API_KEY is not configured. Set GEMINI_API_KEY in .env "
            "or switch AI_PROVIDER to 'openai' or 'ollama'."
        )
    model = (os.getenv("GEMINI_MODEL") or DEFAULT_GEMINI_MODEL).strip()
    base_url = (
        os.getenv("GEMINI_BASE_URL") or "https://generativelanguage.googleapis.com"
    ).rstrip("/")
    system_parts = [m.content for m in messages if isinstance(m, SystemMessage)]
    user_parts = [m.content for m in messages if not isinstance(m, SystemMessage)]
    payload: dict[str, Any] = {
        "contents": [{"role": "user", "parts": [{"text": "\\n".join(user_parts)}]}],
        "generationConfig": {"temperature": temperature},
    }
    if system_parts:
        payload["systemInstruction"] = {
            "parts": [{"text": "\\n\\n".join(system_parts)}]
        }
    data = _http_post_json(
        f"{base_url}/v1beta/models/{model}:generateContent",
        payload,
        headers={"x-goog-api-key": api_key},
    )
    candidates = data.get("candidates") or []
    parts = (candidates[0].get("content") or {}).get("parts") if candidates else []
    reply = ((parts[0].get("text") if parts else "") or "").strip()
    if not reply:
        raise HTTPException(status_code=502, detail="Gemini returned an empty response.")
    return {"reply": reply, "provider": "gemini", "model": model}


def _call_openai(messages: list[Any], temperature: float) -> dict[str, str]:
    api_key = (os.getenv("OPENAI_API_KEY") or "").strip()
    if _is_unconfigured(api_key):
        raise ProviderConfigError(
            "OPENAI_API_KEY is not configured. Set OPENAI_API_KEY in .env "
            "or switch AI_PROVIDER to 'gemini' or 'ollama'."
        )
    model = (os.getenv("OPENAI_MODEL") or DEFAULT_OPENAI_MODEL).strip()
    base_url = (os.getenv("OPENAI_BASE_URL") or "https://api.openai.com/v1").rstrip("/")
    openai_messages = [
        {
            "role": "system" if isinstance(m, SystemMessage) else "user",
            "content": m.content,
        }
        for m in messages
    ]
    data = _http_post_json(
        f"{base_url}/chat/completions",
        {"model": model, "messages": openai_messages, "temperature": temperature},
        headers={"Authorization": f"Bearer {api_key}"},
    )
    choices = data.get("choices") or []
    reply = ((choices[0].get("message") or {}).get("content") if choices else "") or ""
    reply = reply.strip()
    if not reply:
        raise HTTPException(status_code=502, detail="OpenAI returned an empty response.")
    return {"reply": reply, "provider": "openai", "model": data.get("model") or model}


def _call_ollama(messages: list[Any], temperature: float) -> dict[str, str]:
    base_url = (os.getenv("OLLAMA_BASE_URL") or "").strip().rstrip("/")
    if not base_url:
        raise ProviderConfigError(
            "OLLAMA_BASE_URL is not configured. Set OLLAMA_BASE_URL in .env "
            f"(for example {DEFAULT_OLLAMA_BASE_URL}) and ensure Ollama is running."
        )
    model = (os.getenv("OLLAMA_MODEL") or DEFAULT_OLLAMA_MODEL).strip()
    ollama_messages = [
        {
            "role": "system" if isinstance(m, SystemMessage) else "user",
            "content": m.content,
        }
        for m in messages
    ]
    data = _http_post_json(
        f"{base_url}/api/chat",
        {
            "model": model,
            "messages": ollama_messages,
            "stream": False,
            "options": {"temperature": temperature},
        },
        headers={},
    )
    reply = ((data.get("message") or {}).get("content") or data.get("response") or "").strip()
    if not reply:
        raise HTTPException(status_code=502, detail="Ollama returned an empty response.")
    return {"reply": reply, "provider": "ollama", "model": data.get("model") or model}


def _build_chain(provider: str, temperature: float) -> RunnableLambda:
    adapters = {
        "gemini": _call_gemini,
        "openai": _call_openai,
        "ollama": _call_ollama,
    }
    adapter = adapters.get(provider)
    if adapter is None:
        raise ProviderConfigError(
            f"Unsupported AI_PROVIDER '{provider}'. Set AI_PROVIDER in .env to one of: gemini, openai, ollama."
        )
    return RunnableLambda(lambda msgs: adapter(msgs, temperature))


def dispatch_chat(prompt: str, system_prompt: Optional[str] = None, temperature: float = 0.7) -> dict[str, str]:
    provider = (os.getenv("AI_PROVIDER") or "gemini").strip().lower()
    messages: list[Any] = []
    if system_prompt and system_prompt.strip():
        messages.append(SystemMessage(content=system_prompt.strip()))
    messages.append(HumanMessage(content=prompt))

    chain = _build_chain(provider, temperature)
    result = chain.invoke(messages)
    ai_message = AIMessage(content=result["reply"])
    return {
        "reply": ai_message.content,
        "provider": result["provider"],
        "model": result["model"],
    }


@app.get("/health")
def health():
    provider = (os.getenv("AI_PROVIDER") or "gemini").strip().lower()
    configured = (
        not _is_unconfigured(os.getenv("GEMINI_API_KEY"))
        if provider == "gemini"
        else not _is_unconfigured(os.getenv("OPENAI_API_KEY"))
        if provider == "openai"
        else bool((os.getenv("OLLAMA_BASE_URL") or "").strip())
        if provider == "ollama"
        else False
    )
    return {
        "status": "ok",
        "model_provider": provider,
        "configured": configured,
    }


@app.post("/chat")
def chat(body: PromptRequest):
    if not body.prompt or not body.prompt.strip():
        raise HTTPException(status_code=422, detail="Prompt must be a non-empty string.")
    try:
        return dispatch_chat(
            prompt=body.prompt,
            system_prompt=body.system_prompt,
            temperature=body.temperature,
        )
    except ProviderConfigError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
`,
  }),
};
