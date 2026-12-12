/**
 * Rule-based Software Factory planner: translates a natural-language project idea
 * (English or Hinglish) into a modular container stack selection + rationale.
 */

const FRONTEND_RULES = [
  {
    id: "nextjs",
    keywords: [
      "ecommerce",
      "e-commerce",
      "shop",
      "store",
      "saas",
      "dashboard",
      "admin",
      "portal",
      "auth",
      "upi",
      "payment",
    ],
    reason: "Next.js chosen for full-featured React pages, routing, and dashboard/e-commerce UI.",
  },
  {
    id: "tailwind",
    keywords: [
      "ai",
      "chat",
      "bot",
      "rag",
      "advisor",
      "doctor",
      "farm",
      "tutor",
      "lab",
      "modern",
      "custom",
      "assistant",
    ],
    reason: "Tailwind CSS chosen for a clean, lightweight custom AI/chat interface.",
  },
  {
    id: "bootstrap",
    keywords: ["bootstrap", "simple", "portfolio", "landing", "blog", "form", "static", "website"],
    reason: "Bootstrap 5 chosen for quick pre-built responsive UI components.",
  },
];

const BACKEND_RULES = [
  {
    id: "gin",
    keywords: [
      "microservice",
      "high speed",
      "high-speed",
      "golang",
      "go ",
      "latency",
      "gateway",
      "webhook",
    ],
    reason: "Go + Gin chosen for low-latency compiled API performance.",
  },
  {
    id: "fastapi",
    keywords: [
      "ai",
      "ml",
      "rag",
      "llm",
      "chatbot",
      "python",
      "data",
      "advisor",
      "pdf",
      "agent",
      "tutor",
      "fastapi",
    ],
    reason: "Python + FastAPI chosen for fast async APIs and native AI/LLM ecosystem support.",
  },
  {
    id: "express",
    keywords: [
      "node",
      "express",
      "javascript",
      "mern",
      "realtime",
      "chat",
      "api",
      "backend",
      "ecommerce",
      "e-commerce",
      "app",
    ],
    reason: "Node.js + Express chosen for rapid JavaScript REST API development.",
  },
];

const DATABASE_RULES = [
  {
    id: "redis",
    keywords: ["cache", "caching", "queue", "session", "realtime", "rate limit", "fast"],
    reason: "Redis 7 chosen for in-memory caching and fast state management.",
  },
  {
    id: "mongodb",
    keywords: ["mongo", "nosql", "document", "catalog", "logs", "notes", "flexible"],
    reason: "MongoDB 7 chosen for flexible JSON/document storage.",
  },
  {
    id: "postgres",
    keywords: [
      "sql",
      "postgres",
      "ecommerce",
      "e-commerce",
      "payment",
      "upi",
      "bank",
      "user",
      "order",
      "inventory",
      "saas",
      "database",
      "db",
    ],
    reason: "PostgreSQL 16 chosen for reliable relational data and transactions.",
  },
];

const AI_RULES = [
  {
    id: "chromadb",
    keywords: ["rag", "pdf", "docs", "document", "search", "memory", "knowledge", "vector"],
    reason: "ChromaDB chosen as the vector store for RAG and document memory.",
  },
  {
    id: "ollama",
    keywords: [
      "offline",
      "local",
      "private",
      "privacy",
      "hindi",
      "doctor",
      "farm",
      "llama",
      "gemma",
      "ollama",
      "twin",
    ],
    reason: "Ollama chosen to run open-source LLMs locally and privately inside a container.",
  },
  {
    id: "langchain-api",
    keywords: [
      "agent",
      "langchain",
      "gemini",
      "openai",
      "chatbot",
      "ai",
      "assistant",
      "advisor",
      "tutor",
    ],
    reason: "AI Agent Microservice (FastAPI + LangChain) chosen for LLM orchestration.",
  },
];

function matchRule(text, rules, fallbackId, fallbackReason) {
  for (const rule of rules) {
    if (rule.keywords.some((kw) => text.includes(kw))) {
      return { id: rule.id, reason: rule.reason };
    }
  }
  return { id: fallbackId, reason: fallbackReason };
}

function slugifyIdeaName(idea) {
  const words = idea
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(
      (w) =>
        w.length > 2 &&
        !["mujhe", "chahiye", "jisme", "mein", "for", "with", "and", "the", "app"].includes(w),
    )
    .slice(0, 3);
  return words.length > 0 ? `${words.join("-")}-stack` : "idea-devstack";
}

/**
 * Analyze a natural-language idea and return a stack config + human-readable rationale.
 */
export function planStackFromIdea(idea, explicitName) {
  const normalized = (idea || "").trim().toLowerCase();
  if (!normalized) {
    throw new Error("Please provide a non-empty project idea description.");
  }

  const isApiOnly = /\b(only api|backend only|microservice|rest api|sirf api|sirf backend)\b/.test(
    normalized,
  );
  const frontend = isApiOnly
    ? { id: "none", reason: "No frontend container needed for an API-only service." }
    : matchRule(
        normalized,
        FRONTEND_RULES,
        "tailwind",
        "Tailwind CSS chosen as a flexible default frontend.",
      );

  const backend = matchRule(
    normalized,
    BACKEND_RULES,
    "fastapi",
    "FastAPI chosen as a modern, general-purpose backend API.",
  );

  const database = matchRule(
    normalized,
    DATABASE_RULES,
    "postgres",
    "PostgreSQL 16 chosen as a reliable default database.",
  );

  const needsAi = AI_RULES.some((rule) => rule.keywords.some((kw) => normalized.includes(kw)));
  const ai = needsAi
    ? matchRule(normalized, AI_RULES, "ollama", "Ollama chosen for local AI inference.")
    : { id: "none", reason: "No AI container required for this project." };

  return {
    projectName: explicitName || slugifyIdeaName(idea),
    frontend: frontend.id,
    backend: backend.id,
    database: database.id,
    ai: ai.id,
    rationale: [frontend.reason, backend.reason, database.reason, ai.reason],
  };
}
