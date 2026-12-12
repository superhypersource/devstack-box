/**
 * Catalog of modular stack components and curated presets.
 * Each option carries metadata used by the CLI, Docker Compose generator, and DevContainer config.
 */

export const STACK_OPTIONS = {
  frontend: [
    {
      id: "none",
      label: "None",
      description: "No frontend container",
      port: null,
      extensions: [],
    },
    {
      id: "bootstrap",
      label: "Bootstrap 5 (HTML/CSS/JS + Nginx)",
      description: "Ready-to-use responsive UI served via lightweight Nginx",
      port: 3000,
      containerPort: 80,
      portEnvVar: "FRONTEND_PORT",
      extensions: ["ritwickdey.LiveServer", "ecmel.vscode-html-css"],
    },
    {
      id: "tailwind",
      label: "Tailwind CSS (Vite + Vanilla/React)",
      description: "Utility-first custom UI starter with Vite dev server",
      port: 3000,
      containerPort: 5173,
      portEnvVar: "FRONTEND_PORT",
      extensions: ["bradlc.vscode-tailwindcss", "dbaeumer.vscode-eslint"],
    },
    {
      id: "nextjs",
      label: "Next.js (React + Tailwind)",
      description: "Full-featured React framework with App Router",
      port: 3000,
      containerPort: 3000,
      portEnvVar: "FRONTEND_PORT",
      extensions: ["bradlc.vscode-tailwindcss", "dbaeumer.vscode-eslint"],
    },
  ],
  backend: [
    {
      id: "none",
      label: "None",
      description: "No backend container",
      port: null,
      extensions: [],
    },
    {
      id: "express",
      label: "Node.js + Express",
      description: "Fast JavaScript REST API server",
      port: 5000,
      containerPort: 5000,
      portEnvVar: "BACKEND_PORT",
      extensions: ["dbaeumer.vscode-eslint"],
    },
    {
      id: "fastapi",
      label: "Python + FastAPI",
      description: "High-performance Python API ideal for backend & AI services",
      port: 8000,
      containerPort: 8000,
      portEnvVar: "BACKEND_PORT",
      extensions: ["ms-python.python", "charliermarsh.ruff"],
    },
    {
      id: "gin",
      label: "Go + Gin",
      description: "Lightweight compiled microservice backend in Go",
      port: 8080,
      containerPort: 8080,
      portEnvVar: "BACKEND_PORT",
      extensions: ["golang.go"],
    },
  ],
  database: [
    {
      id: "none",
      label: "None",
      description: "No database container",
      port: null,
      extensions: [],
    },
    {
      id: "postgres",
      label: "PostgreSQL 16",
      description: "Relational SQL database with persistent volume",
      port: 5432,
      containerPort: 5432,
      portEnvVar: "POSTGRES_PORT",
      image: "postgres:16-alpine",
      extensions: ["mtxr.sqltools", "mtxr.sqltools-driver-pg"],
    },
    {
      id: "mongodb",
      label: "MongoDB 7",
      description: "Flexible NoSQL document database",
      port: 27017,
      containerPort: 27017,
      portEnvVar: "MONGODB_PORT",
      image: "mongo:7",
      extensions: ["mongodb.mongodb-vscode"],
    },
    {
      id: "redis",
      label: "Redis 7",
      description: "In-memory cache & message broker",
      port: 6379,
      containerPort: 6379,
      portEnvVar: "REDIS_PORT",
      image: "redis:7-alpine",
      extensions: [],
    },
  ],
  ai: [
    {
      id: "none",
      label: "None",
      description: "No AI container",
      port: null,
      extensions: [],
    },
    {
      id: "ollama",
      label: "Ollama (Local LLMs)",
      description: "Run open-source LLMs locally inside a container",
      port: 11434,
      containerPort: 11434,
      portEnvVar: "OLLAMA_PORT",
      image: "ollama/ollama:0.5.7",
      extensions: [],
    },
    {
      id: "chromadb",
      label: "ChromaDB (Vector DB)",
      description: "Vector store for RAG and AI memory",
      port: 8001,
      containerPort: 8000,
      portEnvVar: "CHROMADB_PORT",
      image: "chromadb/chroma:0.6.3",
      extensions: [],
    },
    {
      id: "langchain-api",
      label: "AI Agent Microservice (FastAPI + LangChain)",
      description: "Python AI endpoint ready for Gemini/OpenAI/Ollama",
      port: 8100,
      containerPort: 8100,
      portEnvVar: "AI_SERVICE_PORT",
      extensions: ["ms-python.python"],
    },
  ],
};

export const PRESETS = {
  "web-starter": {
    label: "Web Starter (Bootstrap 5 + Express + PostgreSQL)",
    frontend: "bootstrap",
    backend: "express",
    database: "postgres",
    ai: "none",
  },
  "fullstack-modern": {
    label: "Modern Full-Stack (Next.js + FastAPI + PostgreSQL)",
    frontend: "nextjs",
    backend: "fastapi",
    database: "postgres",
    ai: "none",
  },
  "ai-rag-studio": {
    label: "AI & RAG Studio (Tailwind + FastAPI + ChromaDB)",
    frontend: "tailwind",
    backend: "fastapi",
    database: "none",
    ai: "chromadb",
  },
  "universal-ai": {
    label: "Universal AI Starter Kit (Tailwind Chat UI + FastAPI + Ollama Local LLM)",
    frontend: "tailwind",
    backend: "fastapi",
    database: "none",
    ai: "ollama",
  },
  "api-microservice": {
    label: "High-Speed API (Go Gin + Redis)",
    frontend: "none",
    backend: "gin",
    database: "redis",
    ai: "none",
  },
};

export function findOption(category, id) {
  const list = STACK_OPTIONS[category];
  if (!list) {
    throw new Error(`Unknown stack category: ${category}`);
  }
  const found = list.find((item) => item.id === id);
  if (!found) {
    const valid = list.map((item) => item.id).join(", ");
    throw new Error(`Invalid ${category} "${id}". Valid options: ${valid}`);
  }
  return found;
}
