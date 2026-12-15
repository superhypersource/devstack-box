import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { parseArgs } from "../src/cli.js";
import { FileConflictError, planFileWrites, safeWriteFiles } from "../src/safe-writer.js";
import { CLI_PATH } from "./helpers/subprocess.js";

const execFileAsync = promisify(execFile);

test("safe-writer classifies create, overwrite, and unchanged and blocks partial writes", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-safe-writer-"));
  try {
    await fs.writeFile(path.join(tmpDir, "same.txt"), "hello\n", "utf8");
    await fs.writeFile(path.join(tmpDir, "custom.yml"), "custom: true\n", "utf8");

    const files = {
      "same.txt": "hello\n",
      "custom.yml": "generated: true\n",
      "nested/new.txt": "fresh\n",
    };

    const planned = await planFileWrites(tmpDir, files);
    assert.deepEqual(planned.plan, [
      { path: "same.txt", action: "unchanged" },
      { path: "custom.yml", action: "overwrite" },
      { path: "nested/new.txt", action: "create" },
    ]);
    assert.deepEqual(planned.conflicts, ["same.txt", "custom.yml"]);

    // Dry-run writes nothing
    const dryRes = await safeWriteFiles(tmpDir, files, { dryRun: true });
    assert.equal(dryRes.dryRun, true);
    assert.deepEqual(dryRes.written, []);
    await assert.rejects(fs.access(path.join(tmpDir, "nested/new.txt")));

    // Default write throws FileConflictError before writing any new file
    await assert.rejects(
      safeWriteFiles(tmpDir, files),
      (err) => err instanceof FileConflictError && err.conflicts.includes("custom.yml")
    );
    assert.equal(await fs.readFile(path.join(tmpDir, "custom.yml"), "utf8"), "custom: true\n");
    await assert.rejects(fs.access(path.join(tmpDir, "nested/new.txt")));

    // Force write succeeds and writes all target files
    const forced = await safeWriteFiles(tmpDir, files, { force: true });
    assert.equal(forced.dryRun, false);
    assert.deepEqual(forced.written, ["same.txt", "custom.yml", "nested/new.txt"]);
    assert.equal(await fs.readFile(path.join(tmpDir, "custom.yml"), "utf8"), "generated: true\n");
    assert.equal(await fs.readFile(path.join(tmpDir, "nested/new.txt"), "utf8"), "fresh\n");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("CLI --scan warns on existing container files, blocks --write without --force, and succeeds with --force", async () => {
  const parsed = parseArgs(["--scan", ".", "--write", "--dry-run"]);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.write, true);

  const tmpRepo = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-scan-conflict-"));
  try {
    await fs.writeFile(
      path.join(tmpRepo, "package.json"),
      JSON.stringify({ name: "my-api", dependencies: { express: "^4.21.0" } }),
      "utf8"
    );
    const sentinel = "# hand-tuned compose\nversion: '3.9'\n";
    await fs.writeFile(path.join(tmpRepo, "docker-compose.yml"), sentinel, "utf8");

    // 1. Scan without --write surfaces existing container file warning
    const scanOnly = await execFileAsync(process.execPath, [CLI_PATH, "--scan", tmpRepo]);
    assert.match(scanOnly.stdout, /Warning: Existing container files detected:/);
    assert.match(scanOnly.stdout, /docker-compose\.yml/);

    // 2. --scan --write without --force fails non-zero, lists docker-compose.yml, leaves disk untouched
    await assert.rejects(
      execFileAsync(process.execPath, [CLI_PATH, "--scan", tmpRepo, "--write"]),
      (err) => {
        assert.notEqual(err.code, 0);
        assert.match(err.stderr, /docker-compose\.yml/);
        return true;
      }
    );
    assert.equal(await fs.readFile(path.join(tmpRepo, "docker-compose.yml"), "utf8"), sentinel);
    await assert.rejects(fs.access(path.join(tmpRepo, ".devcontainer/devcontainer.json")));
    await assert.rejects(fs.access(path.join(tmpRepo, ".env.example")));

    // 3. --scan --write --force overwrites existing container files and reports each written path
    const forced = await execFileAsync(process.execPath, [
      CLI_PATH,
      "--scan",
      tmpRepo,
      "--write",
      "--force",
    ]);
    assert.match(forced.stdout, /Wrote: docker-compose\.yml/);
    assert.match(forced.stdout, /Wrote: \.devcontainer\/devcontainer\.json/);
    assert.match(forced.stdout, /Wrote: \.env\.example/);
    const updatedCompose = await fs.readFile(path.join(tmpRepo, "docker-compose.yml"), "utf8");
    assert.match(updatedCompose, /devstack-net/);
  } finally {
    await fs.rm(tmpRepo, { recursive: true, force: true });
  }
});

test("CLI --dry-run previews create and overwrite actions without modifying disk across scan, pack, preset, and idea", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "devstack-dry-run-"));
  const scanRepo = path.join(tmpRoot, "existing-repo");
  await fs.mkdir(scanRepo, { recursive: true });

  try {
    await fs.writeFile(
      path.join(scanRepo, "package.json"),
      JSON.stringify({ name: "dry-api", dependencies: { express: "^4.21.0" } }),
      "utf8"
    );
    await fs.writeFile(path.join(scanRepo, "docker-compose.yml"), "# custom\n", "utf8");

    // 1. --scan --write --dry-run
    const scanDry = await execFileAsync(process.execPath, [
      CLI_PATH,
      "--scan",
      scanRepo,
      "--write",
      "--dry-run",
    ]);
    assert.match(scanDry.stdout, /\[overwrite\] docker-compose\.yml/);
    assert.match(scanDry.stdout, /\[create\] \.devcontainer\/devcontainer\.json/);
    assert.equal(await fs.readFile(path.join(scanRepo, "docker-compose.yml"), "utf8"), "# custom\n");
    await assert.rejects(fs.access(path.join(scanRepo, ".devcontainer/devcontainer.json")));

    // 2. --pack --dry-run
    const packDry = await execFileAsync(process.execPath, [
      CLI_PATH,
      "--pack",
      "clinic-box",
      "--name",
      "dry-clinic",
      "--out",
      tmpRoot,
      "--dry-run",
    ]);
    assert.match(packDry.stdout, /\[create\] docker-compose\.yml/);
    await assert.rejects(fs.access(path.join(tmpRoot, "dry-clinic")));

    // 3. --preset --dry-run
    const presetDry = await execFileAsync(process.execPath, [
      CLI_PATH,
      "--preset",
      "fullstack-modern",
      "--name",
      "dry-preset",
      "--out",
      tmpRoot,
      "--dry-run",
    ]);
    assert.match(presetDry.stdout, /\[create\] docker-compose\.yml/);
    await assert.rejects(fs.access(path.join(tmpRoot, "dry-preset")));

    // 4. --idea --dry-run
    const ideaDry = await execFileAsync(process.execPath, [
      CLI_PATH,
      "--idea",
      "Offline Hindi clinic AI",
      "--name",
      "dry-idea",
      "--out",
      tmpRoot,
      "--dry-run",
    ]);
    assert.match(ideaDry.stdout, /\[create\] docker-compose\.yml/);
    await assert.rejects(fs.access(path.join(tmpRoot, "dry-idea")));
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
