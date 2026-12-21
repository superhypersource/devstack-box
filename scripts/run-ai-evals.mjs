#!/usr/bin/env node
/**
 * Deterministic golden-dataset evaluation runner for devstack-box stack planner.
 * Zero external dependencies (pure Node.js built-ins).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { planStackFromIdea } from "../src/planner.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const DEFAULT_DATASET = path.join(ROOT_DIR, "evals", "planner-golden.v1.json");
const DEFAULT_SCORECARD =
  process.env.AI_EVAL_SCORECARD_PATH || path.join(ROOT_DIR, "eval-scorecard.json");

const FIELDS = ["frontend", "backend", "database", "ai"];

export function evaluatePlannerGoldenDataset(datasetPath = DEFAULT_DATASET, options = {}) {
  const dataset = JSON.parse(fs.readFileSync(datasetPath, "utf8"));
  const thresholds = {
    minExactMatchRate: dataset.thresholds?.minExactMatchRate ?? 0.9,
    minFieldAccuracy: dataset.thresholds?.minFieldAccuracy ?? 0.95,
    ...(options.thresholds || {}),
  };

  let exactMatches = 0;
  let fieldMatches = 0;
  const totalCases = dataset.cases.length;
  const totalFields = totalCases * FIELDS.length;
  const results = [];

  for (const testCase of dataset.cases) {
    const actual = planStackFromIdea(testCase.idea);
    const mismatches = [];
    for (const field of FIELDS) {
      if (actual[field] === testCase.expected[field]) {
        fieldMatches += 1;
      } else {
        mismatches.push({
          field,
          expected: testCase.expected[field],
          actual: actual[field],
        });
      }
    }
    const exact = mismatches.length === 0;
    if (exact) exactMatches += 1;
    results.push({
      id: testCase.id,
      passed: exact,
      expected: testCase.expected,
      actual: {
        frontend: actual.frontend,
        backend: actual.backend,
        database: actual.database,
        ai: actual.ai,
      },
      mismatches,
    });
  }

  const exactMatchRate = totalCases > 0 ? Number((exactMatches / totalCases).toFixed(4)) : 0;
  const fieldAccuracy = totalFields > 0 ? Number((fieldMatches / totalFields).toFixed(4)) : 0;
  const passed =
    exactMatchRate >= thresholds.minExactMatchRate &&
    fieldAccuracy >= thresholds.minFieldAccuracy;

  return {
    suite: dataset.suite || "devstack-box-planner",
    datasetVersion: dataset.version || "1.0.0",
    mode: process.env.AI_EVAL_MODE || "replay",
    timestamp: new Date().toISOString(),
    passed,
    thresholds,
    metrics: {
      totalCases,
      exactMatches,
      exactMatchRate,
      fieldAccuracy,
    },
    results,
  };
}

function parseCliArgs(argv) {
  const opts = { dataset: DEFAULT_DATASET, output: DEFAULT_SCORECARD };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--dataset" && argv[i + 1]) {
      opts.dataset = path.resolve(argv[++i]);
    } else if (argv[i] === "--output" && argv[i + 1]) {
      opts.output = path.resolve(argv[++i]);
    } else if (argv[i] === "--min-exact" && argv[i + 1]) {
      opts.minExactMatchRate = Number(argv[++i]);
    } else if (argv[i] === "--min-field" && argv[i + 1]) {
      opts.minFieldAccuracy = Number(argv[++i]);
    }
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseCliArgs(process.argv.slice(2));
  const thresholdOverride = {};
  if (Number.isFinite(args.minExactMatchRate)) {
    thresholdOverride.minExactMatchRate = args.minExactMatchRate;
  }
  if (Number.isFinite(args.minFieldAccuracy)) {
    thresholdOverride.minFieldAccuracy = args.minFieldAccuracy;
  }
  const scorecard = evaluatePlannerGoldenDataset(args.dataset, {
    thresholds: thresholdOverride,
  });
  fs.writeFileSync(args.output, JSON.stringify(scorecard, null, 2) + "\n", "utf8");
  console.log(
    `[ai-eval] ${scorecard.suite} v${scorecard.datasetVersion}: ` +
      `exact=${scorecard.metrics.exactMatches}/${scorecard.metrics.totalCases} ` +
      `(${(scorecard.metrics.exactMatchRate * 100).toFixed(1)}%), ` +
      `fieldAccuracy=${(scorecard.metrics.fieldAccuracy * 100).toFixed(1)}% -> ` +
      `${scorecard.passed ? "PASS" : "FAIL"}`
  );
  if (!scorecard.passed) {
    for (const r of scorecard.results.filter((item) => !item.passed)) {
      console.error(`  FAIL ${r.id}: ${JSON.stringify(r.mismatches)}`);
    }
    process.exit(1);
  }
}
