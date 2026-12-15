import { findOption } from "./catalog.js";
import { generateStackFiles, resolveStackPorts } from "./generators.js";
import { buildFastApiOllamaMainPy } from "./templates.js";

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function serializeStringLiteral(value) {
  return JSON.stringify(String(value))
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export const BUSINESS_PACKS = {
  "clinic-box": {
    label: "Clinic / Hospital Pack (Appointments + Postgres + Local AI Receptionist)",
    defaultBrand: "CarePlus Clinic",
    defaultContact: "+91-98000-00001",
    stack: {
      frontend: "bootstrap",
      backend: "fastapi",
      database: "postgres",
      ai: "ollama",
    },
    buildOverlay: ({ brand, contact, ports }) => {
      const safeBrand = escapeHtml(brand);
      const safeContact = escapeHtml(contact);
      const backendPort = ports?.backend ?? 8000;
      return {
        "db/migrations/001_initial.sql": `CREATE TABLE IF NOT EXISTS appointments (
  id SERIAL PRIMARY KEY,
  patient_name TEXT NOT NULL CHECK (length(btrim(patient_name, E' \\t\\r\\n')) > 0),
  phone TEXT NOT NULL CHECK (length(btrim(phone, E' \\t\\r\\n')) > 0),
  visit_date DATE NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_appointments_visit_date ON appointments (visit_date);
CREATE INDEX IF NOT EXISTS idx_appointments_phone ON appointments (phone);
`,
        "backend/main.py": buildFastApiOllamaMainPy({
          appTitle: `${brand} API`,
          healthPayloadExpr: `{"status": "ok", "pack": "clinic-box", "brand": ${serializeStringLiteral(brand)}}`,
          routePath: "/api/receptionist",
          handlerName: "ai_receptionist",
          requestModelName: "QuestionIn",
          promptSetupLines: [
            `system = ${serializeStringLiteral(`You are the polite clinic receptionist for ${brand}. Contact: ${contact}.`)}`,
          ],
          promptExpr: 'f"{system}\\nPatient: {body.prompt}"',
          errorPrefix: "Ollama unavailable",
          extraGlobals: ["APPOINTMENTS = []"],
          extraModels: [
            `class AppointmentIn(BaseModel):
    patient_name: str
    phone: str
    visit_date: str
    notes: str = ""`,
          ],
          extraRoutes: [
            `@app.get("/api/appointments")
def list_appointments():
    return {"items": APPOINTMENTS}`,
            `@app.post("/api/appointments")
def create_appointment(item: AppointmentIn):
    record = {"id": len(APPOINTMENTS) + 1, **item.model_dump()}
    APPOINTMENTS.append(record)
    return record`,
          ],
        }),
        "frontend/index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${safeBrand} — Patient Portal</title>
    <link href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css" rel="stylesheet" />
  </head>
  <body class="bg-light">
    <nav class="navbar navbar-dark bg-primary mb-4">
      <div class="container">
        <span class="navbar-brand fw-bold">${safeBrand}</span>
        <span class="text-white-50 small">Helpline: ${safeContact}</span>
      </div>
    </nav>
    <main class="container">
      <div class="row g-4">
        <div class="col-md-6">
          <div class="card shadow-sm p-4">
            <h2 class="h5 mb-3">Book Appointment</h2>
            <form id="appt-form" class="vstack gap-2">
              <label for="p-name" class="form-label small mb-0">Patient Name</label>
              <input id="p-name" class="form-control" placeholder="Patient Name" required />
              <label for="p-phone" class="form-label small mb-0">Phone / WhatsApp</label>
              <input id="p-phone" class="form-control" placeholder="Phone / WhatsApp" required />
              <label for="p-date" class="form-label small mb-0">Visit Date</label>
              <input id="p-date" type="date" class="form-control" required />
              <button class="btn btn-primary">Confirm Booking</button>
            </form>
            <div id="appt-status" class="small text-success mt-2"></div>
          </div>
        </div>
        <div class="col-md-6">
          <div class="card shadow-sm p-4">
            <h2 class="h5 mb-3">AI Clinic Receptionist (Offline)</h2>
            <form id="ai-form" class="d-flex gap-2">
              <label for="ai-q" class="visually-hidden">Ask the AI clinic receptionist</label>
              <input id="ai-q" class="form-control" placeholder="OPD timings, doctor info..." required />
              <button class="btn btn-dark">Ask</button>
            </form>
            <p id="ai-a" class="mt-3 small text-secondary"></p>
          </div>
        </div>
      </div>
    </main>
    <script>
      document.getElementById("appt-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const res = await fetch("http://localhost:${backendPort}/api/appointments", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            patient_name: document.getElementById("p-name").value,
            phone: document.getElementById("p-phone").value,
            visit_date: document.getElementById("p-date").value,
          }),
        });
        const data = await res.json();
        document.getElementById("appt-status").textContent = "Booked #" + data.id + " for " + data.patient_name;
      });
      document.getElementById("ai-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const res = await fetch("http://localhost:${backendPort}/api/receptionist", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt: document.getElementById("ai-q").value }),
        });
        const data = await res.json();
        document.getElementById("ai-a").textContent = data.reply || data.detail;
      });
    </script>
  </body>
</html>
`,
      };
    },
  },

  "dukaan-box": {
    label: "Retail / Dukaan Pack (Inventory + Billing + Low-Stock Alerts)",
    defaultBrand: "Apna Dukaan Store",
    defaultContact: "+91-98000-00002",
    stack: {
      frontend: "tailwind",
      backend: "express",
      database: "postgres",
      ai: "none",
    },
    buildOverlay: ({ brand, contact, ports }) => {
      const safeBrand = escapeHtml(brand);
      const safeContact = escapeHtml(contact);
      const backendPort = ports?.backend ?? 5000;
      const frontendPort = ports?.frontend ?? 3000;
      const defaultCorsOrigins =
        frontendPort === 5173
          ? "http://localhost:5173"
          : `http://localhost:${frontendPort},http://localhost:5173`;
      return {
        "db/migrations/001_initial.sql": `CREATE TABLE IF NOT EXISTS products (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(btrim(name, E' \\t\\r\\n')) > 0),
  sku TEXT UNIQUE NOT NULL CHECK (length(btrim(sku, E' \\t\\r\\n')) > 0),
  stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  price NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (price >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_products_low_stock ON products (stock) WHERE stock <= 5;
`,
        "backend/server.js": `import express from "express";
import cors from "cors";

const app = express();
const port = Number(process.env.PORT || 5000);
const allowedOrigins = (process.env.CORS_ORIGIN || "${defaultCorsOrigins}")
  .split(",")
  .map((origin) => origin.trim())
  .filter((origin) => origin && origin !== "*");

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
  })
);
app.use(express.json());

const ALLOWED_PRODUCT_FIELDS = new Set(["name", "sku", "stock", "price"]);

const inventory = [
  { id: 1, name: "Basmati Rice 5kg", sku: "RICE-5K", stock: 4, price: 480 },
  { id: 2, name: "Mustard Oil 1L", sku: "OIL-1L", stock: 18, price: 165 },
];

app.get("/health", (_req, res) => {
  res.json({ status: "ok", pack: "dukaan-box", brand: ${serializeStringLiteral(brand)} });
});

app.get("/api/products", (_req, res) => res.json({ items: inventory }));

app.post("/api/products", (req, res) => {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return res.status(400).json({ error: "Request body must be a JSON object." });
  }

  const unexpectedFields = Object.keys(body).filter((key) => !ALLOWED_PRODUCT_FIELDS.has(key));
  if (unexpectedFields.length > 0) {
    return res.status(400).json({ error: "Unexpected fields: " + unexpectedFields.join(", ") });
  }

  if (typeof body.name !== "string" || body.name.trim().length === 0) {
    return res.status(400).json({ error: "Field 'name' must be a non-empty string." });
  }
  if (typeof body.sku !== "string" || body.sku.trim().length === 0) {
    return res.status(400).json({ error: "Field 'sku' must be a non-empty string." });
  }
  if (typeof body.stock !== "number" || !Number.isInteger(body.stock) || body.stock < 0) {
    return res.status(400).json({ error: "Field 'stock' must be a non-negative integer." });
  }
  if (typeof body.price !== "number" || !Number.isFinite(body.price) || body.price < 0) {
    return res.status(400).json({ error: "Field 'price' must be a non-negative number." });
  }

  const item = {
    id: inventory.length + 1,
    name: body.name.trim(),
    sku: body.sku.trim(),
    stock: body.stock,
    price: body.price,
  };
  inventory.push(item);
  return res.status(201).json(item);
});

app.get("/api/alerts/low-stock", (_req, res) => {
  res.json({ lowStock: inventory.filter((p) => Number(p.stock) <= 5) });
});

app.listen(port, "0.0.0.0", () => {
  console.log("Dukaan API listening on port " + port);
});
`,
        "frontend/index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeBrand} — Inventory &amp; Billing</title>
    <script src="https://cdn.tailwindcss.com"></script>
  </head>
  <body class="min-h-screen bg-slate-950 text-slate-100 p-6">
    <div class="max-w-3xl mx-auto space-y-6">
      <header class="flex items-center justify-between border-b border-slate-800 pb-4">
        <div>
          <h1 class="text-2xl font-bold text-amber-400">${safeBrand}</h1>
          <p class="text-xs text-slate-400">Dukaan-in-a-Box &bull; Support: ${safeContact}</p>
        </div>
        <button id="refresh-btn" class="rounded bg-amber-400 px-3 py-1.5 text-xs font-semibold text-slate-950">Load Inventory</button>
      </header>
      <div id="items" class="grid gap-3"></div>
    </div>
    <script>
      function createProductCard(item) {
        const card = document.createElement("div");
        card.className = "rounded-lg border border-slate-800 bg-slate-900 p-4 flex justify-between";

        const left = document.createElement("div");
        const nameEl = document.createElement("p");
        nameEl.className = "font-semibold";
        nameEl.textContent = String(item.name ?? "");
        const skuEl = document.createElement("p");
        skuEl.className = "text-xs text-slate-400";
        skuEl.textContent = "SKU: " + String(item.sku ?? "");
        left.append(nameEl, skuEl);

        const right = document.createElement("div");
        right.className = "text-right";
        const priceEl = document.createElement("p");
        priceEl.className = "text-amber-300 font-bold";
        priceEl.textContent = "Rs. " + String(item.price ?? "");
        const stockEl = document.createElement("p");
        stockEl.className = "text-xs " + (Number(item.stock) <= 5 ? "text-rose-400" : "text-emerald-400");
        stockEl.textContent = "Stock: " + String(item.stock ?? "");
        right.append(priceEl, stockEl);

        card.append(left, right);
        return card;
      }
      async function loadProducts() {
        const res = await fetch("http://localhost:${backendPort}/api/products");
        const data = await res.json();
        const container = document.getElementById("items");
        container.replaceChildren(...(data.items || []).map(createProductCard));
      }
      document.getElementById("refresh-btn").addEventListener("click", loadProducts);
      loadProducts();
    </script>
  </body>
</html>
`,
      };
    },
  },

  "coaching-box": {
    label: "Coaching / School Pack (Student Portal + Doubt Solver AI + Postgres)",
    defaultBrand: "Apex Coaching Academy",
    defaultContact: "+91-98000-00003",
    stack: {
      frontend: "tailwind",
      backend: "fastapi",
      database: "postgres",
      ai: "ollama",
    },
    buildOverlay: ({ brand, contact, ports }) => {
      const safeBrand = escapeHtml(brand);
      const safeContact = escapeHtml(contact);
      const backendPort = ports?.backend ?? 8000;
      return {
        "db/migrations/001_initial.sql": `CREATE TABLE IF NOT EXISTS study_notes (
  id SERIAL PRIMARY KEY,
  subject TEXT NOT NULL CHECK (length(btrim(subject, E' \\t\\r\\n')) > 0),
  title TEXT NOT NULL CHECK (length(btrim(title, E' \\t\\r\\n')) > 0),
  content TEXT NOT NULL CHECK (length(btrim(content, E' \\t\\r\\n')) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_study_notes_subject_created_at ON study_notes (subject, created_at DESC);
`,
        "backend/main.py": buildFastApiOllamaMainPy({
          appTitle: `${brand} Portal API`,
          healthPayloadExpr: `{"status": "ok", "pack": "coaching-box", "brand": ${serializeStringLiteral(brand)}}`,
          routePath: "/api/doubt-solver",
          handlerName: "solve_doubt",
          requestModelName: "DoubtRequest",
          promptSetupLines: [
            `system = ${serializeStringLiteral(`You are a helpful AI tutor at ${brand}. Explain clearly step by step.`)}`,
          ],
          promptExpr: 'f"{system}\\nStudent Question: {body.prompt}"',
          errorPrefix: "Ollama unavailable",
        }),
        "frontend/index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeBrand} — Student AI Portal</title>
    <script src="https://cdn.tailwindcss.com"></script>
  </head>
  <body class="min-h-screen bg-slate-950 text-slate-100 p-6 flex items-center justify-center">
    <div class="w-full max-w-2xl rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4">
      <div class="flex items-center justify-between border-b border-slate-800 pb-3">
        <div>
          <h1 class="text-2xl font-bold text-violet-400">${safeBrand}</h1>
          <p class="text-xs text-slate-400">Student Doubt Solver &bull; Helpdesk: ${safeContact}</p>
        </div>
      </div>
      <form id="doubt-form" class="flex gap-2">
        <label for="doubt-input" class="sr-only">Ask any Maths, Science, or Coding doubt</label>
        <input id="doubt-input" class="flex-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm" placeholder="Ask any Maths, Science, or Coding doubt..." required />
        <button class="rounded-lg bg-violet-500 px-4 py-2 text-sm font-semibold text-white">Solve</button>
      </form>
      <div id="doubt-reply" class="rounded-lg bg-slate-950 p-4 text-sm text-slate-200 min-h-[120px]"></div>
    </div>
    <script>
      document.getElementById("doubt-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const prompt = document.getElementById("doubt-input").value;
        const res = await fetch("http://localhost:${backendPort}/api/doubt-solver", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt }),
        });
        const data = await res.json();
        document.getElementById("doubt-reply").textContent = data.reply || data.detail;
      });
    </script>
  </body>
</html>
`,
      };
    },
  },
};

/**
 * Generate a complete white-labeled Business-in-a-Box container stack.
 */
export function generateBusinessPackFiles({ packId, projectName, brandName, contact, ports }) {
  const pack = BUSINESS_PACKS[packId];
  if (!pack) {
    throw new Error(
      `Unknown business pack "${packId}". Valid packs: ${Object.keys(BUSINESS_PACKS).join(", ")}`
    );
  }

  const brand = String(brandName ?? "").trim() || pack.defaultBrand;
  const phone = String(contact ?? "").trim() || pack.defaultContact;
  const resolvedPorts = resolveStackPorts(
    {
      frontend: findOption("frontend", pack.stack.frontend || "none"),
      backend: findOption("backend", pack.stack.backend || "none"),
      database: findOption("database", pack.stack.database || "none"),
      ai: findOption("ai", pack.stack.ai || "none"),
    },
    ports
  );
  const baseFiles = generateStackFiles({
    projectName: projectName || packId,
    ...pack.stack,
    ports,
  });

  return {
    ...baseFiles,
    ...pack.buildOverlay({ brand, contact: phone, ports: resolvedPorts }),
  };
}
