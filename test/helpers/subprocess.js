import { spawn } from "node:child_process";
import path from "node:path";

export const CLI_PATH = path.resolve("bin/devstack.js");

/**
 * Format full subprocess diagnostics (command, exit code, signal, stdout, stderr)
 * so CI and local test failures expose root causes immediately.
 */
export function formatProcessDiagnostics({ command, args = [], code = null, signal = null, stdout = "", stderr = "" }) {
  const cmdLine = [command, ...args].join(" ");
  const formattedStdout = stdout && stdout.length > 0 ? stdout.trimEnd() : "(empty)";
  const formattedStderr = stderr && stderr.length > 0 ? stderr.trimEnd() : "(empty)";
  return [
    `Command: ${cmdLine}`,
    `Exit code: ${code === null ? "null" : code}`,
    `Signal: ${signal === null ? "null" : signal}`,
    `--- stdout ---`,
    formattedStdout,
    `--- stderr ---`,
    formattedStderr,
  ].join("\n");
}

/**
 * Spawn a child process with automatic stdout/stderr buffering, exit tracking,
 * and diagnostic helpers for startup waits and unexpected exits.
 */
export function spawnManagedProcess(command, args = [], options = {}) {
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: options.stdio || ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  let exited = false;
  let exitCode = null;
  let exitSignal = null;

  const stdoutListeners = new Set();

  if (child.stdout) {
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      for (const listener of stdoutListeners) {
        listener(stdout, chunk);
      }
    });
  }

  if (child.stderr) {
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
  }

  const formatDiagnostics = () =>
    formatProcessDiagnostics({
      command,
      args,
      code: exitCode,
      signal: exitSignal,
      stdout,
      stderr,
    });

  const exitPromise = new Promise((resolve, reject) => {
    child.once("error", (err) => {
      err.stdout = stdout;
      err.stderr = stderr;
      err.diagnostics = formatDiagnostics();
      reject(err);
    });
    child.once("close", (code, signal) => {
      exited = true;
      exitCode = code;
      exitSignal = signal;
      resolve({
        command,
        args,
        code,
        signal,
        stdout,
        stderr,
        formatDiagnostics,
      });
    });
  });

  /**
   * Wait until accumulated stdout matches a string or RegExp.
   * Rejects with full stdout/stderr/exit diagnostics on timeout or early exit.
   */
  function waitForStdout(matcher, { timeoutMs = 5000, description = "expected stdout" } = {}) {
    const checkMatch = (current) => {
      if (typeof matcher === "string") {
        return current.includes(matcher) ? current : null;
      }
      if (matcher instanceof RegExp) {
        return current.match(matcher);
      }
      if (typeof matcher === "function") {
        return matcher(current);
      }
      throw new TypeError("matcher must be a string, RegExp, or function");
    };

    const existing = checkMatch(stdout);
    if (existing) {
      return Promise.resolve(existing);
    }

    return new Promise((resolve, reject) => {
      let settled = false;

      const cleanupListeners = () => {
        clearTimeout(timer);
        stdoutListeners.delete(onStdout);
      };

      const onStdout = (current) => {
        if (settled) return;
        const matched = checkMatch(current);
        if (matched) {
          settled = true;
          cleanupListeners();
          resolve(matched);
        }
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanupListeners();
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for ${description}\n${formatDiagnostics()}`));
      }, timeoutMs);
      timer.unref?.();

      stdoutListeners.add(onStdout);

      exitPromise.then(
        (res) => {
          if (settled) return;
          const matched = checkMatch(res.stdout);
          settled = true;
          cleanupListeners();
          if (matched) {
            resolve(matched);
          } else {
            reject(
              new Error(
                `Process exited early (code=${res.code}, signal=${res.signal}) before ${description}\n${res.formatDiagnostics()}`
              )
            );
          }
        },
        (err) => {
          if (settled) return;
          settled = true;
          cleanupListeners();
          reject(err);
        }
      );
    });
  }

  function kill(signal = "SIGTERM") {
    if (!exited && child.exitCode === null) {
      child.kill(signal);
    }
  }

  function cleanup() {
    if (!exited && child.exitCode === null) {
      child.kill("SIGKILL");
    }
  }

  return {
    child,
    exitPromise,
    waitForStdout,
    kill,
    cleanup,
    getStdout: () => stdout,
    getStderr: () => stderr,
    formatDiagnostics,
  };
}

/**
 * Run a subprocess to completion, always capturing stdout, stderr, exit code, and signal.
 * Never swallows stderr; returns a result object with formatDiagnostics().
 */
export async function runSubprocess(command, args = [], options = {}) {
  const { timeoutMs, input, ...spawnOptions } = options;
  const stdio = input !== undefined ? ["pipe", "pipe", "pipe"] : spawnOptions.stdio || ["ignore", "pipe", "pipe"];
  const proc = spawnManagedProcess(command, args, { ...spawnOptions, stdio });

  let timer = null;
  if (typeof timeoutMs === "number" && timeoutMs > 0) {
    timer = setTimeout(() => {
      proc.kill("SIGKILL");
    }, timeoutMs);
    timer.unref?.();
  }

  if (input !== undefined && proc.child.stdin) {
    proc.child.stdin.write(input);
    proc.child.stdin.end();
  }

  try {
    return await proc.exitPromise;
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

export function spawnCli(args = [], options = {}) {
  return spawnManagedProcess(process.execPath, [CLI_PATH, ...args], options);
}

export function runCli(args = [], options = {}) {
  return runSubprocess(process.execPath, [CLI_PATH, ...args], options);
}
