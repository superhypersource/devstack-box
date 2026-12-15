import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";

import { parseArgs } from "../src/cli.js";
import { PRESETS } from "../src/catalog.js";
import { BUSINESS_PACKS } from "../src/packs.js";

const SITE_INDEX_PATH = path.resolve("site/index.html");

function tokenizeShellCommand(commandLine) {
  const tokens = [];
  let current = "";
  let quote = null;

  for (let i = 0; i < commandLine.length; i += 1) {
    const ch = commandLine[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }

  if (quote) {
    throw new Error(`Unterminated quote in command: ${commandLine}`);
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function extractLandingItems(html) {
  const setupMatch = html.match(/const\s+CLONE_SETUP\s*=\s*["']([^"']+)["'];/);
  assert.ok(setupMatch, "site/index.html should define CLONE_SETUP");

  const itemsMatch = html.match(/const\s+ITEMS\s*=\s*(\[[\s\S]*?\]);/);
  assert.ok(itemsMatch, "site/index.html should define ITEMS array");

  const sandbox = { CLONE_SETUP: setupMatch[1] };
  return JSON.parse(JSON.stringify(vm.runInNewContext(itemsMatch[1], sandbox)));
}

test("site/index.html has no unpublished npx devstack-box references and includes CTAs, copy feedback, and telemetry", async () => {
  const html = await fs.readFile(SITE_INDEX_PATH, "utf8");

  assert.doesNotMatch(
    html,
    /npx\s+devstack-box/i,
    "site/index.html must not reference unpublished npx devstack-box commands"
  );

  assert.match(html, /id="cta-launch-studio"/, "Hero should include primary Launch Browser Studio CTA");
  assert.match(html, /id="cta-explore-presets"/, "Hero should include secondary Explore CLI Presets CTA");
  assert.match(html, /id="cta-clone-github"/, "Hero should include Clone on GitHub CTA");
  assert.match(html, /id="copy-cmd-btn"/, "Explorer should include a Copy button");
  assert.match(html, /id="copy-status"[^>]*aria-live="polite"|aria-live="polite"[^>]*id="copy-status"/s);
  assert.match(html, /document\.execCommand\("copy"\)/, "Copy helper should provide a fallback when Clipboard API is unavailable");

  for (const eventName of ["cta_click", "preset_select", "command_copy", "outbound_click"]) {
    assert.ok(
      html.includes(`"${eventName}"`),
      `Landing page telemetry should emit "${eventName}"`
    );
  }
});

test("site/index.html explorer covers all 8 modes with verified local clone and src/cli.js flags", async () => {
  const html = await fs.readFile(SITE_INDEX_PATH, "utf8");
  const cliSource = await fs.readFile(path.resolve("src/cli.js"), "utf8");
  const items = extractLandingItems(html);

  const expectedIds = [
    "browser-studio",
    "universal-ai",
    "clinic-box",
    "dukaan-box",
    "coaching-box",
    "idea-mode",
    "repo-scan",
    "mcp-server",
  ];
  assert.deepEqual(
    items.map((item) => item.id),
    expectedIds,
    "Explorer ITEMS should cover Browser Studio, all presets/packs, Idea Mode, Repo Scanner, and MCP server"
  );

  const supportedFlags = new Set(cliSource.match(/--[a-z][a-z0-9-]*/g) || []);

  for (const item of items) {
    assert.ok(
      item.cmd.includes("git clone https://github.com/superhypersource/devstack-box.git && cd devstack-box"),
      `${item.id} should include the local clone setup command`
    );

    const nodeLine = item.cmd
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.startsWith("node ./bin/devstack.js"));
    assert.ok(nodeLine, `${item.id} should include a local "node ./bin/devstack.js" invocation`);

    const tokens = tokenizeShellCommand(nodeLine);
    assert.equal(tokens[0], "node");
    assert.equal(tokens[1], "./bin/devstack.js");

    const argv = tokens.slice(2);
    for (const token of argv) {
      if (token.startsWith("--")) {
        assert.ok(
          supportedFlags.has(token),
          `${item.id} uses flag ${token} which must be supported in src/cli.js`
        );
      }
    }

    const parsed = parseArgs(argv);
    if (parsed.preset) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(PRESETS, parsed.preset),
        `${item.id} references unknown preset "${parsed.preset}"`
      );
    }
    if (parsed.pack) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(BUSINESS_PACKS, parsed.pack),
        `${item.id} references unknown business pack "${parsed.pack}"`
      );
    }
  }
});
