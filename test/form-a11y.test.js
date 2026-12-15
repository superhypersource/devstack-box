import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { mergeDescribedBy } from "../src/form-a11y.js";
import { generateBusinessPackFiles } from "../src/packs.js";
import { FRONTEND_TEMPLATES } from "../src/templates.js";

const ROOT = path.resolve(import.meta.dirname, "..");

test("devstack-box form-a11y static audit passes with 0 unlabeled controls", () => {
  const output = execFileSync(process.execPath, [path.join(ROOT, "scripts", "check-form-a11y.mjs")], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.match(output, /\[check-form-a11y\] OK/);
  assert.match(output, /0 violations/);
});

test("Studio UI labels bind explicitly to #idea-input and #scan-path and wire validation errors", () => {
  const html = fs.readFileSync(path.join(ROOT, "src", "studio-ui.html"), "utf8");
  assert.ok(html.includes('for="idea-input"'));
  assert.ok(html.includes('for="scan-path"'));
  assert.ok(html.includes('id="idea-input-error"'));
  assert.ok(html.includes('id="scan-path-error"'));
  assert.ok(html.includes('role="alert"'));
  assert.ok(html.includes('setAttribute("aria-invalid", "true")'));
  assert.ok(html.includes('setAttribute("aria-describedby"'));
});

test("Generated templates in packs.js and templates.js include explicit <label for> bindings for all 6 inputs", () => {
  const clinic = generateBusinessPackFiles({
    packId: "clinic-box",
    projectName: "test-clinic",
    brandName: "Test Clinic",
  })["frontend/index.html"];
  assert.ok(clinic.includes('for="p-name"'));
  assert.ok(clinic.includes('for="p-phone"'));
  assert.ok(clinic.includes('for="p-date"'));
  assert.ok(clinic.includes('for="ai-q"'));

  const coaching = generateBusinessPackFiles({
    packId: "coaching-box",
    projectName: "test-academy",
    brandName: "Test Academy",
  })["frontend/index.html"];
  assert.ok(coaching.includes('for="doubt-input"'));

  const tailwindAi = FRONTEND_TEMPLATES.tailwind("demo", { ai: "ollama", backend: "fastapi" })["frontend/index.html"];
  assert.ok(tailwindAi.includes('for="prompt"'));
});

test("form-a11y mergeDescribedBy merges and deduplicates ARIA IDREF tokens", () => {
  assert.equal(mergeDescribedBy("hint-1", "err-1", "hint-1", undefined), "hint-1 err-1");
  assert.equal(mergeDescribedBy("", null, undefined), undefined);
});
