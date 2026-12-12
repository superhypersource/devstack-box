import fs from "node:fs/promises";
import path from "node:path";

/**
 * Returns true if candidatePath is lexically inside parentDir.
 */
export function isPathInside(parentDir, candidatePath, { allowEqual = false } = {}) {
  const rel = path.relative(parentDir, candidatePath);
  if (rel === "") return allowEqual;
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Resolves the real filesystem path for targetPath, falling back to resolving
 * the deepest existing ancestor when trailing segments do not yet exist.
 */
export async function resolveRealPathWithFallback(targetPath) {
  const resolved = path.resolve(targetPath);
  const trailingSegments = [];
  let current = resolved;

  while (true) {
    try {
      const realCurrent = await fs.realpath(current);
      return trailingSegments.length > 0
        ? path.join(realCurrent, ...trailingSegments.reverse())
        : realCurrent;
    } catch (err) {
      if (err.code !== "ENOENT") {
        throw err;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return resolved;
      }
      trailingSegments.push(path.basename(current));
      current = parent;
    }
  }
}

function createGuardError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * Verifies that targetPath stays lexically and canonically inside rootDir and
 * does not traverse any symlinked parent directories or (optionally) target file.
 */
export async function assertNoSymlinkEscape(
  rootDir,
  targetPath,
  { allowEqual = false, rejectTargetSymlink = true, label = targetPath } = {}
) {
  if (typeof targetPath !== "string" || targetPath.includes("\0")) {
    throw createGuardError(`Invalid path "${label}"`, "INVALID_PATH");
  }

  const realRootDir = await resolveRealPathWithFallback(rootDir);
  const resolvedTarget = path.resolve(realRootDir, targetPath);

  if (!isPathInside(realRootDir, resolvedTarget, { allowEqual })) {
    throw createGuardError(`Path "${label}" escapes root directory`, "PATH_ESCAPE");
  }

  // Walk every relative segment under realRootDir to catch symlinked parent dirs or target files.
  const rel = path.relative(realRootDir, resolvedTarget);
  if (rel !== "") {
    const segments = rel.split(path.sep).filter(Boolean);
    let current = realRootDir;
    for (let i = 0; i < segments.length; i += 1) {
      current = path.join(current, segments[i]);
      const isLast = i === segments.length - 1;
      try {
        const stat = await fs.lstat(current);
        if (stat.isSymbolicLink()) {
          if (!isLast || rejectTargetSymlink) {
            throw createGuardError(
              `Refusing to traverse symbolic link at "${label}"`,
              "SYMLINK_ESCAPE"
            );
          }
        }
      } catch (err) {
        if (err.code === "ENOENT") {
          break;
        }
        throw err;
      }
    }
  }

  const realParent = await resolveRealPathWithFallback(path.dirname(resolvedTarget));
  if (!isPathInside(realRootDir, realParent, { allowEqual: true })) {
    throw createGuardError(
      `Resolved parent directory for "${label}" escapes root directory`,
      "SYMLINK_ESCAPE"
    );
  }

  const realTarget = await resolveRealPathWithFallback(resolvedTarget);
  if (!isPathInside(realRootDir, realTarget, { allowEqual })) {
    throw createGuardError(
      `Resolved path "${label}" escapes root directory`,
      "SYMLINK_ESCAPE"
    );
  }

  return { realRootDir, realTarget };
}

/**
 * Normalizes a list or delimiter-separated string of allowed root directories
 * into resolved canonical directory paths.
 */
export async function resolveAllowedRoots(roots, fallbackDir = process.cwd()) {
  let rawList = [];
  if (Array.isArray(roots)) {
    rawList = roots;
  } else if (typeof roots === "string" && roots.trim()) {
    rawList = roots.split(path.delimiter);
  } else if (fallbackDir) {
    rawList = [fallbackDir];
  }

  const normalized = [];
  const seen = new Set();
  for (const entry of rawList) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const realDir = await resolveRealPathWithFallback(trimmed);
    if (!seen.has(realDir)) {
      seen.add(realDir);
      normalized.push(realDir);
    }
  }
  return normalized;
}

/**
 * Verifies that targetPath resolves inside at least one of the allowedRoots.
 */
export async function assertPathWithinAllowedRoots(
  targetPath,
  allowedRoots,
  { allowEqual = true } = {}
) {
  if (typeof targetPath !== "string" || !targetPath.trim() || targetPath.includes("\0")) {
    throw createGuardError("Scan path must be a valid non-empty path string", "INVALID_PATH");
  }

  const resolvedRoots = await resolveAllowedRoots(allowedRoots, null);
  if (resolvedRoots.length === 0) {
    throw createGuardError("No allowed scan root directories are configured", "SCAN_ROOT_DENIED");
  }

  const trimmed = targetPath.trim();
  // Resolve relative paths against the first configured root so "./sub" works ergonomically.
  const lexicalCandidate = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(resolvedRoots[0], trimmed);
  const realCandidate = await resolveRealPathWithFallback(lexicalCandidate);

  for (const root of resolvedRoots) {
    if (
      isPathInside(root, lexicalCandidate, { allowEqual }) &&
      isPathInside(root, realCandidate, { allowEqual })
    ) {
      return { root, resolvedPath: realCandidate };
    }
  }

  throw createGuardError(
    `Path "${targetPath}" is outside the allowed scan root directories.`,
    "SCAN_ROOT_DENIED"
  );
}
