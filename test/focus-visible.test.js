import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import test from "node:test";
import { createStudioServer } from "../src/studio.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");

function hasPythonPlaywright() {
  const res = spawnSync("python3", ["-c", "import playwright.sync_api"], {
    stdio: "ignore",
    timeout: 5000,
  });
  return res.status === 0;
}

test("devstack-box Studio UI and site define --shs-color-accent-focus and :focus-visible ring contract without bare outline: none", () => {
  const targets = [
    resolve(REPO_ROOT, "src/studio-ui.html"),
    resolve(REPO_ROOT, "site/index.html"),
  ];

  for (const filePath of targets) {
    const content = readFileSync(filePath, "utf8");
    assert.match(
      content,
      /--shs-color-accent-focus\s*:\s*#38bdf8\s*;/i,
      `${filePath} must define --shs-color-accent-focus`,
    );
    assert.match(content, /:focus-visible/, `${filePath} must define :focus-visible rules`);
    assert.match(content, /\.shs-focus-ring:focus-visible/, `${filePath} must expose .shs-focus-ring:focus-visible`);
    assert.match(
      content,
      /outline\s*:\s*2px\s+solid\s+var\(--shs-color-accent-focus\)\s*;/,
      `${filePath} must declare 2px solid var(--shs-color-accent-focus) outline`,
    );
    assert.match(content, /outline-offset\s*:\s*2px\s*;/, `${filePath} must declare 2px outline-offset`);
  }

  const scanFiles = [...targets, resolve(REPO_ROOT, "src/templates.js")];
  const violations = [];
  for (const filePath of scanFiles) {
    const lines = readFileSync(filePath, "utf8").split("\n");
    lines.forEach((line, idx) => {
      const hasBareOutlineNone =
        /\boutline\s*:\s*(?:none|0|['"]none['"])\b/i.test(line) ||
        /\bfocus:outline-none\b/.test(line);
      if (hasBareOutlineNone && !/:focus-visible|focus-visible:/.test(line)) {
        violations.push(`${filePath}:${idx + 1}: ${line.trim()}`);
      }
    });
  }

  assert.deepEqual(
    violations,
    [],
    `Found bare outline: none or focus:outline-none without :focus-visible:\n${violations.join("\n")}`,
  );
});

test("devstack-box Playwright keyboard Tab navigation renders 2px solid :focus-visible ring in Studio UI and site/index.html", async (t) => {
  if (!hasPythonPlaywright()) {
    t.skip("Playwright browser runtime not installed in this environment");
    return;
  }

  const studioServer = createStudioServer(REPO_ROOT);
  await new Promise((resolveListen) => studioServer.listen(0, "127.0.0.1", resolveListen));
  const studioAddr = studioServer.address();
  const studioUrl = `http://127.0.0.1:${studioAddr.port}`;

  const siteHtml = readFileSync(resolve(REPO_ROOT, "site/index.html"), "utf8");
  const siteServer = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(siteHtml);
  });
  await new Promise((resolveListen) => siteServer.listen(0, "127.0.0.1", resolveListen));
  const siteAddr = siteServer.address();
  const siteUrl = `http://127.0.0.1:${siteAddr.port}`;

  const pyScript = `
import json, sys
from playwright.sync_api import sync_playwright

studio_url = sys.argv[1]
site_url = sys.argv[2]
studio_shot = sys.argv[3] if len(sys.argv) > 3 else ""
site_shot = sys.argv[4] if len(sys.argv) > 4 else ""

def assert_focus_ring(page, label):
    info = page.evaluate("""() => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        const s = getComputedStyle(el);
        return {
            tag: el.tagName.toLowerCase(),
            id: el.id || "",
            outlineStyle: s.outlineStyle,
            outlineWidth: s.outlineWidth,
            outlineOffset: s.outlineOffset,
        };
    }""")
    if info:
        assert info["outlineStyle"] == "solid", f"[{label}] Expected solid ring on {info}"
        assert info["outlineWidth"] == "2px", f"[{label}] Expected 2px ring width on {info}"
        assert info["outlineOffset"] == "2px", f"[{label}] Expected 2px outline offset on {info}"
    return info

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)

    # 1. Verify Studio UI
    page = browser.new_page(viewport={"width": 1280, "height": 800})
    page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(studio_url) or route.request.url.startswith("data:") else route.abort())
    page.goto(studio_url, wait_until="domcontentloaded")
    page.wait_for_selector("#idea-input", timeout=10000)

    # Mouse click on button must not leave a persistent focus ring
    page.locator("#download-btn").click()
    mouse_style = page.locator("#download-btn").evaluate("el => { const s = getComputedStyle(el); return { outlineStyle: s.outlineStyle }; }")
    assert mouse_style["outlineStyle"] == "none", f"Mouse click triggered focus ring: {mouse_style}"

    # Keyboard Tab traversal in Studio UI
    page.evaluate("() => { document.activeElement?.blur(); }")
    studio_tags = set()
    studio_ids = set()
    for _ in range(30):
        page.keyboard.press("Tab")
        info = assert_focus_ring(page, "studio")
        if info:
            studio_tags.add(info["tag"])
            if info["id"]:
                studio_ids.add(info["id"])
            if studio_shot and info["id"] == "idea-input":
                page.screenshot(path=studio_shot)

    # Ensure #scan-path is also explicitly verified via keyboard focus if tab panel was hidden
    if "scan-path" not in studio_ids:
        page.locator("button[data-tab='scan']").click()
        page.locator("button[data-tab='scan']").focus()
        page.keyboard.press("Tab")
        scan_info = assert_focus_ring(page, "studio-scan")
        assert scan_info and scan_info["id"] == "scan-path", f"Expected #scan-path focus, got {scan_info}"
        studio_tags.add(scan_info["tag"])
        studio_ids.add(scan_info["id"])

    assert "idea-input" in studio_ids, f"Expected #idea-input to be verified, got {studio_ids}"
    assert "scan-path" in studio_ids, f"Expected #scan-path to be verified, got {studio_ids}"
    assert {"button", "textarea", "input"}.issubset(studio_tags), f"Expected button/textarea/input in Studio, got {studio_tags}"

    # 2. Verify site/index.html
    site_page = browser.new_page(viewport={"width": 1280, "height": 800})
    site_page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(site_url) or route.request.url.startswith("data:") else route.abort())
    site_page.goto(site_url, wait_until="domcontentloaded")
    site_page.wait_for_selector("#preset-buttons button", timeout=10000)

    site_tags = set()
    for _ in range(8):
        site_page.keyboard.press("Tab")
        info = assert_focus_ring(site_page, "site")
        if info:
            site_tags.add(info["tag"])
            if site_shot and info["tag"] == "button":
                site_page.screenshot(path=site_shot)

    assert {"a", "button"}.issubset(site_tags), f"Expected a/button in site/index.html, got {site_tags}"
    print(json.dumps({"studioTags": sorted(studio_tags), "siteTags": sorted(site_tags)}))
    browser.close()
`;

function runAsync(command, args, timeoutMs = 30000) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      rejectRun(new Error(`Timed out after ${timeoutMs}ms\nstdout: ${stdout}\nstderr: ${stderr}`));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    child.on("error", (err) => { clearTimeout(timer); rejectRun(err); });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolveRun({ status: code, stdout, stderr });
    });
  });
}

  try {
    const studioShot = process.env.FOCUS_RING_STUDIO_SCREENSHOT || "";
    const siteShot = process.env.FOCUS_RING_SITE_SCREENSHOT || "";
    const args = ["-c", pyScript, studioUrl, siteUrl];
    if (studioShot || siteShot) {
      args.push(studioShot, siteShot);
    }
    const res = await runAsync("python3", args, 30000);
    assert.equal(res.status, 0, `Playwright focus-ring test failed:\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  } finally {
    await new Promise((resolveClose) => studioServer.close(() => resolveClose()));
    await new Promise((resolveClose) => siteServer.close(() => resolveClose()));
  }
});
