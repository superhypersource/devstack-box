import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const STUDIO_HTML_PATH = path.resolve("src/studio-ui.html");
const HELPER_JS_PATH = path.resolve("design/aria-widgets.js");

test("studio-ui.html embeds design/aria-widgets.js without drift", () => {
  const html = fs.readFileSync(STUDIO_HTML_PATH, "utf8");
  const helper = fs.readFileSync(HELPER_JS_PATH, "utf8");

  const begin = "// BEGIN SYNCED aria-widgets.js";
  const end = "// END SYNCED aria-widgets.js";
  const startIdx = html.indexOf(begin);
  const endIdx = html.indexOf(end);

  assert.notEqual(startIdx, -1, "missing BEGIN SYNCED aria-widgets.js marker");
  assert.notEqual(endIdx, -1, "missing END SYNCED aria-widgets.js marker");
  assert.ok(endIdx > startIdx, "END marker must appear after BEGIN marker");

  const embedded = html.slice(startIdx + begin.length, endIdx).trim();
  assert.equal(embedded, helper.trim(), "embedded aria-widgets.js must match design/aria-widgets.js");
});

test("studio-ui.html exposes WAI-ARIA tablists, panels, and polite status region", () => {
  const html = fs.readFileSync(STUDIO_HTML_PATH, "utf8");

  assert.match(html, /id="workspace-tabs"[^>]*role="tablist"[^>]*aria-label="Workspace modes"/);
  assert.match(html, /id="tab-idea"[^>]*role="tab"[^>]*aria-selected="true"[^>]*aria-controls="panel-idea"[^>]*tabindex="0"/);
  assert.match(html, /id="tab-custom"[^>]*role="tab"[^>]*aria-selected="false"[^>]*aria-controls="panel-custom"[^>]*tabindex="-1"/);
  assert.match(html, /id="tab-scan"[^>]*role="tab"[^>]*aria-selected="false"[^>]*aria-controls="panel-scan"[^>]*tabindex="-1"/);
  assert.match(html, /id="panel-idea"[^>]*role="tabpanel"[^>]*aria-labelledby="tab-idea"/);
  assert.match(html, /id="panel-custom"[^>]*role="tabpanel"[^>]*aria-labelledby="tab-custom"/);
  assert.match(html, /id="panel-scan"[^>]*role="tabpanel"[^>]*aria-labelledby="tab-scan"/);

  assert.match(html, /id="builder-mode-tabs"[^>]*role="tablist"/);
  assert.match(html, /id="mode-custom-btn"[^>]*role="tab"[^>]*aria-selected="true"[^>]*aria-controls="custom-stack-panel"[^>]*tabindex="0"/);
  assert.match(html, /id="mode-pack-btn"[^>]*role="tab"[^>]*aria-selected="false"[^>]*aria-controls="business-pack-panel"[^>]*tabindex="-1"/);
  assert.match(html, /id="custom-stack-panel"[^>]*role="tabpanel"[^>]*aria-labelledby="mode-custom-btn"/);
  assert.match(html, /id="business-pack-panel"[^>]*role="tabpanel"[^>]*aria-labelledby="mode-pack-btn"/);

  assert.match(html, /id="status-msg"[^>]*role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"/);
});

test("design/aria-widgets.js manages roving tabindex, arrow keys, and live regions", () => {
  const code = fs.readFileSync(HELPER_JS_PATH, "utf8");
  const elementsById = new Map();

  function makeEl(id, attrs = {}) {
    const attrMap = new Map(Object.entries(attrs));
    const classes = new Set();
    const listeners = new Map();
    const el = {
      id,
      textContent: "",
      focused: false,
      hidden: false,
      classList: {
        toggle(name, force) {
          if (force) classes.add(name);
          else classes.delete(name);
        },
        contains(name) {
          return classes.has(name);
        },
      },
      setAttribute(k, v) {
        attrMap.set(k, String(v));
      },
      getAttribute(k) {
        return attrMap.has(k) ? attrMap.get(k) : null;
      },
      addEventListener(type, fn) {
        listeners.set(type, fn);
      },
      removeEventListener(type) {
        listeners.delete(type);
      },
      dispatch(type, event) {
        const fn = listeners.get(type);
        if (fn) fn(event);
      },
      focus() {
        el.focused = true;
      },
      querySelectorAll() {
        return el._tabs || [];
      },
    };
    if (id) elementsById.set(id, el);
    return el;
  }

  const sandbox = {
    document: {
      getElementById: (id) => elementsById.get(id) || null,
      activeElement: null,
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  vm.runInNewContext(code, sandbox);

  const tab1 = makeEl("tab-idea", { role: "tab", "aria-selected": "true", "aria-controls": "panel-idea" });
  const tab2 = makeEl("tab-custom", { role: "tab", "aria-selected": "false", "aria-controls": "panel-custom" });
  const panel1 = makeEl("panel-idea");
  const panel2 = makeEl("panel-custom");
  const tablist = makeEl("workspace-tabs");
  tablist._tabs = [tab1, tab2];

  let selectedId = null;
  sandbox.SHS_ARIA.initTabs(tablist, {
    managePanels: true,
    hiddenClass: "hidden",
    onSelect: (tab) => {
      selectedId = tab.id;
    },
  });

  assert.equal(tab1.getAttribute("tabindex"), "0");
  assert.equal(tab2.getAttribute("tabindex"), "-1");
  assert.equal(panel1.classList.contains("hidden"), false);
  assert.equal(panel2.classList.contains("hidden"), true);

  let prevented = false;
  tablist.dispatch("keydown", {
    key: "ArrowRight",
    target: tab1,
    preventDefault() {
      prevented = true;
    },
  });

  assert.equal(prevented, true);
  assert.equal(selectedId, "tab-custom");
  assert.equal(tab2.getAttribute("aria-selected"), "true");
  assert.equal(tab2.getAttribute("tabindex"), "0");
  assert.equal(tab2.focused, true);
  assert.equal(panel2.classList.contains("hidden"), false);

  const statusEl = makeEl("status-msg");
  sandbox.SHS_ARIA.announceStatus(statusEl, "Preview ready");
  assert.equal(statusEl.getAttribute("role"), "status");
  assert.equal(statusEl.getAttribute("aria-live"), "polite");
  assert.equal(statusEl.textContent, "Preview ready");
});
