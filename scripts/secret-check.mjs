#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".ico",
  ".webp",
  ".svg",
  ".woff",
  ".woff2",
  ".ttf",
  ".eot",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".wasm",
  ".mp4",
  ".webm",
  ".penpot",
]);

const SKIP_BASENAMES = new Set(["package-lock.json", "yarn.lock", "pnpm-lock.yaml", "Cargo.lock"]);

const RULES = [
  {
    id: "SEC-001",
    severity: "CRITICAL",
    label: "GitHub token",
    regex: new RegExp(`\\b${"gh"}[pousr]_[A-Za-z0-9_]{16,}\\b`, "g"),
  },
  {
    id: "SEC-002",
    severity: "CRITICAL",
    label: "AWS Access Key ID",
    regex: new RegExp(`\\b${"AKIA"}[0-9A-Z]{16}\\b`, "g"),
  },
  {
    id: "SEC-003",
    severity: "CRITICAL",
    label: "Stripe live key",
    regex: new RegExp(`\\b${"sk_live_"}[A-Za-z0-9]{16,}\\b`, "g"),
  },
  {
    id: "SEC-004",
    severity: "HIGH",
    label: "Google API key",
    regex: new RegExp(`\\b${"AIza"}[0-9A-Za-z_-]{20,}\\b`, "g"),
  },
  {
    id: "SEC-005",
    severity: "CRITICAL",
    label: "PEM private key",
    regex: new RegExp(`${"-----BEGIN "}(?:RSA |EC |OPENSSH )?${"PRIVATE KEY-----"}`, "g"),
  },
  {
    id: "SEC-006",
    severity: "HIGH",
    label: "High-entropy secret assignment",
    regex:
      /\b(?:AUTH_TOKEN|API_KEY|SECRET|TOKEN|PASSWORD)\s*[:=]\s*["']([A-Za-z0-9+/=_-]{20,})["']/gi,
    minEntropy: 3.4,
  },
];

function shannonEntropy(input) {
  if (!input) return 0;
  const counts = new Map();
  for (const ch of input) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / input.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function redactToken(token) {
  if (token.length <= 8) return "****";
  return `${token.slice(0, 4)}****${token.slice(-4)}`;
}

function isIgnoredCandidate(candidate) {
  return (
    candidate.includes("****") ||
    candidate.includes("EXAMPLE") ||
    candidate.includes("PLACEHOLDER") ||
    /(.)\1{11,}/.test(candidate)
  );
}

function scanLine(filePath, lineNo, lineText, findings) {
  for (const rule of RULES) {
    rule.regex.lastIndex = 0;
    let match = rule.regex.exec(lineText);
    while (match !== null) {
      const candidate = match[1] ?? match[0];
      if (!isIgnoredCandidate(candidate)) {
        const entropy = shannonEntropy(candidate);
        const roundedEntropy = Math.round(entropy * 100) / 100;
        if (rule.minEntropy === undefined || roundedEntropy >= rule.minEntropy) {
          findings.push({
            file: filePath,
            line: lineNo,
            ruleId: rule.id,
            severity: rule.severity,
            label: rule.label,
            redacted: redactToken(candidate),
          });
        }
      }
      match = rule.regex.exec(lineText);
    }
  }
}

function scanStagedDiff() {
  const diff = execFileSync("git", ["diff", "--cached", "-U0", "--no-color", "--no-ext-diff"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const findings = [];
  let currentFile = "";
  let currentLine = 0;

  for (const rawLine of diff.split(/\r?\n/)) {
    if (rawLine.startsWith("+++ b/")) {
      currentFile = rawLine.slice(6);
      continue;
    }
    if (rawLine.startsWith("@@ ")) {
      const match = /\+(\d+)/.exec(rawLine);
      currentLine = match ? Number(match[1]) : 1;
      continue;
    }
    if (rawLine.startsWith("+") && !rawLine.startsWith("+++")) {
      if (currentFile && !shouldSkipPath(currentFile)) {
        scanLine(currentFile, currentLine, rawLine.slice(1), findings);
      }
      currentLine += 1;
    }
  }
  return findings;
}

function shouldSkipPath(filePath) {
  const base = path.basename(filePath);
  if (SKIP_BASENAMES.has(base)) return true;
  const ext = path.extname(filePath).toLowerCase();
  return BINARY_EXTENSIONS.has(ext);
}

function scanRepositoryFiles() {
  const raw = execFileSync("git", ["ls-files", "-z"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const files = raw.split("\0").filter(Boolean);
  const findings = [];

  for (const filePath of files) {
    if (shouldSkipPath(filePath)) continue;
    let buf;
    try {
      buf = fs.readFileSync(filePath);
    } catch {
      continue;
    }
    if (buf.includes(0)) continue;
    const text = buf.toString("utf8");
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      scanLine(filePath, i + 1, lines[i], findings);
    }
  }
  return findings;
}

const stagedOnly = process.argv.includes("--staged");
const findings = stagedOnly ? scanStagedDiff() : scanRepositoryFiles();

if (findings.length > 0) {
  console.error(
    `Secret check failed: found ${findings.length} potential secret(s) (${stagedOnly ? "staged diff" : "repository"}).`,
  );
  for (const f of findings) {
    console.error(
      `  [${f.severity}] ${f.ruleId} (${f.label}) ${f.file}:${f.line} -> ${f.redacted}`,
    );
  }
  process.exit(1);
}

console.log(`Secret check passed: 0 findings (${stagedOnly ? "staged diff" : "repository"}).`);
