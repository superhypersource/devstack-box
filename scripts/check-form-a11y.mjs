#!/usr/bin/env node
/**
 * Automated WCAG 2.2 Level A Form Accessibility Audit (devstack-box).
 * Audits Studio UI (src/studio-ui.html) and all generated HTML templates
 * from src/packs.js and src/templates.js.
 */

import fs from "node:fs";
import path from "node:path";
import { generateBusinessPackFiles } from "../src/packs.js";
import { FRONTEND_TEMPLATES } from "../src/templates.js";

const ROOT = process.cwd();
const failures = [];
let totalControls = 0;

function auditHtml(sourceName, html) {
  const labelForIds = new Set();
  const labelRe = /<label\b[^>]*\bfor\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
  let lm;
  while ((lm = labelRe.exec(html)) !== null) {
    labelForIds.add(lm[1] ?? lm[2]);
  }

  const controlRe = /<(input|select|textarea)\b([^>]*)>/gi;
  let m;
  while ((m = controlRe.exec(html)) !== null) {
    const tag = m[1].toLowerCase();
    const attrs = m[2];
    if (tag === "input") {
      const typeMatch = attrs.match(/\btype\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
      const inputType = (typeMatch?.[1] ?? typeMatch?.[2] ?? "text").toLowerCase();
      if (["hidden", "submit", "button", "reset"].includes(inputType)) continue;
    }

    totalControls += 1;
    const hasAriaLabel = /\baria-label(?:ledby)?\s*=/i.test(attrs);
    const idMatch = attrs.match(/\bid\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
    const controlId = idMatch?.[1] ?? idMatch?.[2];
    const hasExplicitLabel = Boolean(controlId && labelForIds.has(controlId));

    const before = html.slice(0, m.index);
    const hasWrappingLabel = before.lastIndexOf("<label") > before.lastIndexOf("</label>");

    if (!hasAriaLabel && !hasExplicitLabel && !hasWrappingLabel) {
      failures.push(`${sourceName} — Unlabeled <${tag}${controlId ? ` id="${controlId}"` : ""}>`);
    }
  }
}

// 1. Audit Studio UI
const studioHtml = fs.readFileSync(path.join(ROOT, "src", "studio-ui.html"), "utf8");
auditHtml("src/studio-ui.html", studioHtml);

if (!studioHtml.includes("aria-invalid") || !studioHtml.includes("aria-describedby")) {
  failures.push("src/studio-ui.html — Missing aria-invalid / aria-describedby validation wiring");
}

// 2. Audit Business Pack generated templates
for (const packId of ["clinic-box", "dukaan-box", "coaching-box"]) {
  const files = generateBusinessPackFiles({
    packId,
    projectName: `${packId}-demo`,
    brandName: "Test Brand",
    contact: "+1-555-0100",
  });
  for (const [filePath, content] of Object.entries(files)) {
    if (filePath.endsWith(".html")) {
      auditHtml(`packs/${packId}/${filePath}`, content);
    }
  }
}

// 3. Audit Frontend Templates (including AI-wired tailwind)
for (const [name, fn] of Object.entries(FRONTEND_TEMPLATES)) {
  const variants =
    name === "tailwind"
      ? [fn("demo-app", {}), fn("demo-app", { ai: "ollama", backend: "fastapi" })]
      : [fn("demo-app", {})];
  for (const files of variants) {
    for (const [filePath, content] of Object.entries(files)) {
      if (filePath.endsWith(".html")) {
        auditHtml(`templates/${name}/${filePath}`, content);
      }
    }
  }
}

if (failures.length > 0) {
  console.error(`[check-form-a11y] Found ${failures.length} form accessibility violation(s):`);
  for (const failure of failures) {
    console.error(`  - ${failure}`);
  }
  process.exit(1);
}

console.log(`[check-form-a11y] OK — audited ${totalControls} Studio UI and generated template form controls with 0 violations.`);
