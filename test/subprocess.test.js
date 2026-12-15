import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runBoundedCommand } from "../src/subprocess.js";
import { defaultCloneRepo } from "../src/scanner.js";

test("runBoundedCommand passes GIT_TERMINAL_PROMPT=0 and returns stdout", async () => {
  const { stdout } = await runBoundedCommand(
    process.execPath,
    ["-e", "process.stdout.write(process.env.GIT_TERMINAL_PROMPT || '')"],
    { timeoutMs: 2000 },
  );
  assert.equal(stdout, "0");
});

test("runBoundedCommand escalates from SIGTERM to SIGKILL for hung child processes", async () => {
  const started = Date.now();
  await assert.rejects(
    () =>
      runBoundedCommand(
        process.execPath,
        [
          "-e",
          "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);",
        ],
        { timeoutMs: 120, killGraceMs: 120 },
      ),
    (err) => {
      assert.equal(err.code, "ETIMEDOUT");
      assert.equal(err.killed, true);
      assert.match(err.message, /timed out/i);
      return true;
    },
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 2000, `Expected hung child to be killed quickly, took ${elapsed}ms`);
});

test("defaultCloneRepo aborts stalled git clone within configured timeout", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-clone-timeout-"));
  const fakeBinDir = path.join(tmpDir, "bin");
  const destDir = path.join(tmpDir, "repo");
  await fs.mkdir(fakeBinDir, { recursive: true });

  // Fake git executable that traps SIGTERM and hangs until SIGKILL
  const fakeGit = path.join(fakeBinDir, "git");
  await fs.writeFile(
    fakeGit,
    `#!${process.execPath}\nprocess.on('SIGTERM', () => {});\nsetInterval(() => {}, 1000);\n`,
    { mode: 0o755 },
  );

  try {
    const started = Date.now();
    await assert.rejects(
      () =>
        defaultCloneRepo("https://github.com/example/stalled.git", destDir, {
          cloneTimeoutMs: 120,
          killGraceMs: 120,
          env: { PATH: `${fakeBinDir}${path.delimiter}${process.env.PATH || ""}` },
        }),
      (err) => {
        assert.equal(err.code, "ETIMEDOUT");
        assert.equal(err.killed, true);
        return true;
      },
    );
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 2000, `Expected stalled git clone to terminate quickly, took ${elapsed}ms`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("runBoundedCommand skips spawning when signal is already aborted", async () => {
  const controller = new AbortController();
  controller.abort(new Error("pre-aborted"));

  const markerFile = path.join(os.tmpdir(), `devstack-no-spawn-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await assert.rejects(
    () =>
      runBoundedCommand(
        process.execPath,
        ["-e", `require('node:fs').writeFileSync(${JSON.stringify(markerFile)}, 'spawned')`],
        { signal: controller.signal, timeoutMs: 2000 },
      ),
    (err) => {
      assert.equal(err.name, "AbortError");
      assert.equal(err.code, "ABORT_ERR");
      assert.equal(err.killed, false);
      return true;
    },
  );
  await assert.rejects(() => fs.access(markerFile), { code: "ENOENT" });
});

test("runBoundedCommand aborts running child via escalateKill and removes abort listener on close", async () => {
  const controller = new AbortController();
  const started = Date.now();

  const promise = runBoundedCommand(
    process.execPath,
    ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"],
    { signal: controller.signal, timeoutMs: 10_000, killGraceMs: 120 },
  );

  setTimeout(() => controller.abort(new Error("request cancelled")), 60);

  await assert.rejects(
    () => promise,
    (err) => {
      assert.equal(err.name, "AbortError");
      assert.equal(err.code, "ABORT_ERR");
      assert.equal(err.killed, true);
      return true;
    },
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 2000, `Expected aborted child to terminate quickly, took ${elapsed}ms`);

  // Verify abort listener is cleaned up when a command finishes normally
  const sharedController = new AbortController();
  const { stdout } = await runBoundedCommand(
    process.execPath,
    ["-e", "process.stdout.write('ok')"],
    { signal: sharedController.signal, timeoutMs: 2000 },
  );
  assert.equal(stdout, "ok");
  // Aborting after close must be a clean no-op
  assert.doesNotThrow(() => sharedController.abort());
});
