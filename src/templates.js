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
  hasPostgres = false,
  useDictRow = false,
  extraGlobals = [],
  extraModels = [],
  extraRoutes = [],
  timeoutSeconds = OLLAMA_HTTP_TIMEOUT_SECONDS,
}) {
  const importLines = ["import os", "import httpx"];
  if (hasPostgres) {
    importLines.push("import psycopg");
    if (useDictRow) {
      importLines.push("from psycopg.rows import dict_row");
    }
  }
  importLines.push(
    "from fastapi import FastAPI, HTTPException",
    "from fastapi.middleware.cors import CORSMiddleware",
    "from pydantic import BaseModel"
  );

  const globalLines = [
    ...(hasPostgres ? ['DATABASE_URL = os.getenv("DATABASE_URL")'] : []),
    ...extraGlobals,
    'OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://ollama:11434")',
    'OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "llama3.2:1b")',
  ];

  const modelBlocks = [
    ...extraModels,
    `class ${requestModelName}(BaseModel):
    prompt: str`,
  ];

  const connectCall = useDictRow
    ? "psycopg.connect(DATABASE_URL, row_factory=dict_row)"
    : "psycopg.connect(DATABASE_URL)";

  const helperBlocks = hasPostgres
    ? [
        `def get_connection():
    if not DATABASE_URL:
        raise HTTPException(status_code=503, detail="Database unavailable: DATABASE_URL is not set")
    try:
        return ${connectCall}
    except psycopg.Error as exc:
        raise HTTPException(status_code=503, detail=f"Database unavailable: {exc}") from exc`,
      ]
    : [];

  const healthRoute = hasPostgres
    ? `@app.get("/health")
def health():
    try:
        with get_connection() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1")
    except HTTPException:
        raise
    except psycopg.Error as exc:
        raise HTTPException(status_code=503, detail=f"Database unavailable: {exc}") from exc
    return ${healthPayloadExpr}`
    : `@app.get("/health")
def health():
    return ${healthPayloadExpr}`;

  const promptSetupBlock =
    promptSetupLines.length > 0
      ? promptSetupLines.map((line) => `    ${line}`).join("\n") + "\n"
      : "";

  const routeBlocks = [
    ...helperBlocks,
    healthRoute,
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

  return `${importLines.join("\n")}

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
  express: (projectName, options = {}) => {
    const hasPostgres = options.database === "postgres";
    const dependencies = { express: "^4.21.0", cors: "^2.8.5" };
    if (hasPostgres) {
      dependencies.pg = "^8.13.0";
    }

    const serverJs = hasPostgres
      ? `import express from "express";
import cors from "cors";
import pg from "pg";

const { Pool } = pg;
const app = express();
const port = Number(process.env.PORT || 5000);
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

app.use(cors());
app.use(express.json());

app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    return res.json({ status: "ok", service: "${projectName}-backend", database: "connected" });
  } catch (err) {
    return res.status(503).json({
      status: "error",
      service: "${projectName}-backend",
      error: "Database unavailable: " + err.message,
    });
  }
});

app.listen(port, "0.0.0.0", () => {
  console.log(\`Express API listening on port \${port}\`);
});
`
      : `import express from "express";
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
`;

    return {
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
          dependencies,
        },
        null,
        2
      ) + "\n",
      "backend/server.js": serverJs,
    };
  },

  fastapi: (projectName, options = {}) => {
    const hasOllama = options.ai === "ollama";
    const hasPostgres = options.database === "postgres";
    const reqLines = ["fastapi>=0.115.0", "uvicorn[standard]>=0.32.0"];
    if (hasOllama) reqLines.push("httpx>=0.27.0");
    if (hasPostgres) reqLines.push("psycopg[binary]>=3.2.0");
    const requirements = reqLines.join("\n") + "\n";

    let mainPy;
    if (hasOllama) {
      const healthPayloadExpr = hasPostgres
        ? `{"status": "ok", "service": ${serializePythonString(`${projectName}-fastapi`)}, "database": "connected", "ollama": OLLAMA_BASE_URL}`
        : `{"status": "ok", "service": ${serializePythonString(`${projectName}-fastapi`)}, "ollama": OLLAMA_BASE_URL}`;
      mainPy = buildFastApiOllamaMainPy({
        appTitle: `${projectName} Universal AI API`,
        healthPayloadExpr,
        hasPostgres,
        routePath: "/api/chat",
        handlerName: "chat",
        requestModelName: "ChatRequest",
        promptExpr: "body.prompt",
        errorPrefix: "Ollama error",
      });
    } else if (hasPostgres) {
      mainPy = `import os
import psycopg
from fastapi import FastAPI, HTTPException

app = FastAPI(title="${projectName} API")
DATABASE_URL = os.getenv("DATABASE_URL")


@app.get("/health")
def health():
    if not DATABASE_URL:
        raise HTTPException(status_code=503, detail="Database unavailable: DATABASE_URL is not set")
    try:
        with psycopg.connect(DATABASE_URL) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1")
    except psycopg.Error as exc:
        raise HTTPException(status_code=503, detail=f"Database unavailable: {exc}") from exc
    return {"status": "ok", "service": "${projectName}-fastapi", "database": "connected"}
`;
    } else {
      mainPy = `from fastapi import FastAPI

app = FastAPI(title="${projectName} API")


@app.get("/health")
def health():
    return {"status": "ok", "service": "${projectName}-fastapi"}
`;
    }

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

  gin: (projectName, options = {}) => {
    const hasPostgres = options.database === "postgres";
    const moduleName = `${projectName.replace(/[^a-zA-Z0-9_-]/g, "")}-backend`;
    const goMod = hasPostgres
      ? `module ${moduleName}

go 1.23

require (
\tgithub.com/gin-gonic/gin v1.10.0
\tgithub.com/jackc/pgx/v5 v5.7.2
)
`
      : `module ${moduleName}

go 1.23

require github.com/gin-gonic/gin v1.10.0
`;

    const mainGo = hasPostgres
      ? `package main

import (
\t"context"
\t"net/http"
\t"os"
\t"time"

\t"github.com/gin-gonic/gin"
\t"github.com/jackc/pgx/v5"
)

func main() {
\tr := gin.Default()
\tr.GET("/health", func(c *gin.Context) {
\t\tdatabaseURL := os.Getenv("DATABASE_URL")
\t\tif databaseURL == "" {
\t\t\tc.JSON(http.StatusServiceUnavailable, gin.H{
\t\t\t\t"status":  "error",
\t\t\t\t"service": "${projectName}-gin",
\t\t\t\t"error":   "Database unavailable: DATABASE_URL is not set",
\t\t\t})
\t\t\treturn
\t\t}
\t\tctx, cancel := context.WithTimeout(c.Request.Context(), 5*time.Second)
\t\tdefer cancel()
\t\tconn, err := pgx.Connect(ctx, databaseURL)
\t\tif err != nil {
\t\t\tc.JSON(http.StatusServiceUnavailable, gin.H{
\t\t\t\t"status":  "error",
\t\t\t\t"service": "${projectName}-gin",
\t\t\t\t"error":   "Database unavailable: " + err.Error(),
\t\t\t})
\t\t\treturn
\t\t}
\t\tdefer conn.Close(ctx)
\t\tif err := conn.Ping(ctx); err != nil {
\t\t\tc.JSON(http.StatusServiceUnavailable, gin.H{
\t\t\t\t"status":  "error",
\t\t\t\t"service": "${projectName}-gin",
\t\t\t\t"error":   "Database unavailable: " + err.Error(),
\t\t\t})
\t\t\treturn
\t\t}
\t\tc.JSON(http.StatusOK, gin.H{
\t\t\t"status":   "ok",
\t\t\t"service":  "${projectName}-gin",
\t\t\t"database": "connected",
\t\t})
\t})
\t_ = r.Run(":8080")
}
`
      : `package main

import (
\t"net/http"

\t"github.com/gin-gonic/gin"
)

func main() {
\tr := gin.Default()
\tr.GET("/health", func(c *gin.Context) {
\t\tc.JSON(http.StatusOK, gin.H{
\t\t\t"status":  "ok",
\t\t\t"service": "${projectName}-gin",
\t\t})
\t})
\t_ = r.Run(":8080")
}
`;

    return {
      "backend/Dockerfile": `FROM golang:1.23-alpine
WORKDIR /app
COPY go.mod ./
RUN go mod download || true
COPY . .
RUN go build -o /usr/local/bin/server .
EXPOSE 8080
CMD ["/usr/local/bin/server"]
`,
      "backend/go.mod": goMod,
      "backend/main.go": mainGo,
    };
  },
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
    "ai-service/app.py": `import os
from fastapi import FastAPI
from pydantic import BaseModel

app = FastAPI(title="${projectName} AI Service")


class PromptRequest(BaseModel):
    prompt: str


@app.get("/health")
def health():
    return {
        "status": "ok",
        "model_provider": os.getenv("AI_PROVIDER", "gemini"),
    }


@app.post("/chat")
def chat(body: PromptRequest):
    return {
        "reply": f"AI service received: {body.prompt}",
        "note": "Wire GEMINI_API_KEY, OPENAI_API_KEY, or Ollama URL in .env",
    }
`,
  }),
};
