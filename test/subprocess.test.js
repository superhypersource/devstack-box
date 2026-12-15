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
      assert.equal(err.signal, "SIGKILL");
      assert.match(err.message, /timed out/i);
      return true;
    },
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 10_000, `Expected hung child to be killed under load, took ${elapsed}ms`);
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
        assert.equal(err.signal, "SIGKILL");
        assert.match(err.message, /timed out/i);
        return true;
      },
    );
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 10_000, `Expected stalled git clone to terminate under load, took ${elapsed}ms`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
