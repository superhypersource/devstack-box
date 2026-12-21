import fs from "node:fs/promises";
import path from "node:path";
import { assertNoSymlinkEscape, resolveRealPathWithFallback } from "./path-guard.js";

/**
 * Error thrown when safeWriteFiles detects one or more existing target files
 * and force is not enabled.
 */
export class FileConflictError extends Error {
  constructor(targetDir, conflicts, plan = []) {
    const fileList = conflicts.join(", ");
    super(
      `Refusing to overwrite existing file${conflicts.length === 1 ? "" : "s"} in "${targetDir}": ${fileList}. Pass --force to overwrite.`
    );
    this.name = "FileConflictError";
    this.code = "FILE_CONFLICTS";
    this.targetDir = targetDir;
    this.conflicts = conflicts;
    this.plan = plan;
  }
}

/**
 * Inspect target paths on disk before writing any bytes and classify each file
 * as "create", "overwrite", or "unchanged".
 */
export async function planFileWrites(targetDir, files) {
  const resolvedTargetDir = path.resolve(targetDir);

  try {
    const dirStat = await fs.lstat(resolvedTargetDir);
    if (dirStat.isSymbolicLink()) {
      const err = new Error(`Target directory "${resolvedTargetDir}" cannot be a symbolic link.`);
      err.code = "SYMLINK_ESCAPE";
      throw err;
    }
    if (!dirStat.isDirectory()) {
      throw new Error(`Target path "${resolvedTargetDir}" already exists and is not a directory.`);
    }
  } catch (err) {
    if (err.code !== "ENOENT") {
      throw err;
    }
  }

  const realTargetDir = await resolveRealPathWithFallback(resolvedTargetDir);

  const plan = [];
  const conflicts = [];

  for (const [relPath, content] of Object.entries(files)) {
    const { realTarget: fullPath } = await assertNoSymlinkEscape(realTargetDir, relPath, {
      allowEqual: false,
      rejectTargetSymlink: true,
      label: relPath,
    });

    let action = "create";
    try {
      const stat = await fs.lstat(fullPath);
      if (stat.isSymbolicLink()) {
        const err = new Error(`Refusing to write through symbolic link "${relPath}".`);
        err.code = "SYMLINK_ESCAPE";
        throw err;
      }
      if (stat.isFile()) {
        const existingContent = await fs.readFile(fullPath, "utf8");
        action = existingContent === content ? "unchanged" : "overwrite";
      } else {
        action = "overwrite";
      }
    } catch (err) {
      if (err.code === "ENOENT") {
        action = "create";
      } else {
        throw err;
      }
    }

    plan.push({ path: relPath, action });
    if (action === "overwrite") {
      conflicts.push(relPath);
    }
  }

  return {
    targetDir: realTargetDir,
    plan,
    conflicts,
  };
}

/**
 * Pre-flight check all target files and write them only when allowed.
 * - When dryRun is true, returns the planned actions without touching disk.
 * - When conflicts exist and force is false, throws FileConflictError before
 *   creating any directories or writing any bytes.
 */
export async function safeWriteFiles(targetDir, files, { force = false, dryRun = false } = {}) {
  const { targetDir: resolvedTargetDir, plan, conflicts } = await planFileWrites(targetDir, files);

  if (dryRun) {
    return {
      targetDir: resolvedTargetDir,
      dryRun: true,
      plan,
      conflicts,
      written: [],
    };
  }

  if (conflicts.length > 0 && !force) {
    throw new FileConflictError(resolvedTargetDir, conflicts, plan);
  }

  const actionByPath = new Map(plan.map((entry) => [entry.path, entry.action]));
  const written = [];
  for (const [relPath, content] of Object.entries(files)) {
    const { realTarget: fullPath } = await assertNoSymlinkEscape(resolvedTargetDir, relPath, {
      allowEqual: false,
      rejectTargetSymlink: true,
      label: relPath,
    });
    if (!force && actionByPath.get(relPath) === "unchanged") {
      continue;
    }
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, content, "utf8");
    if (relPath.endsWith(".sh")) {
      await fs.chmod(fullPath, 0o755);
    }
    written.push(relPath);
  }

  return {
    targetDir: resolvedTargetDir,
    dryRun: false,
    plan,
    conflicts,
    written,
  };
}

/**
 * Format a dry-run file plan as human-readable lines.
 */
export function formatDryRunPlan(plan) {
  return plan.map((entry) => `  [${entry.action}] ${entry.path}`);
}
