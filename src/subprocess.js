import { spawn } from "node:child_process";

export const DEFAULT_COMMAND_TIMEOUT_MS = 15_000;
export const DEFAULT_KILL_GRACE_MS = 2_000;
const DEFAULT_MAX_BUFFER = 10 * 1024 * 1024;

export function resolveTimeoutMs(explicitMs, envVarName, fallbackMs) {
  if (typeof explicitMs === "number" && Number.isFinite(explicitMs) && explicitMs > 0) {
    return Math.floor(explicitMs);
  }
  const raw = envVarName ? process.env[envVarName] : undefined;
  if (raw) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.floor(parsed);
    }
  }
  return fallbackMs;
}

function createAbortError(cmd, args, reason, { killed = false, signal, stdout = "", stderr = "" } = {}) {
  const err = new Error(`Command aborted: ${cmd} ${args.join(" ")}`);
  err.name = "AbortError";
  err.code = "ABORT_ERR";
  err.killed = killed;
  if (signal !== undefined) {
    err.signal = signal;
  }
  err.stdout = stdout;
  err.stderr = stderr;
  if (reason !== undefined) {
    err.cause = reason;
  }
  return err;
}

/**
 * Run an external command with non-interactive defaults, an explicit timeout,
 * optional AbortSignal cancellation, and SIGTERM -> SIGKILL escalation if the child ignores SIGTERM.
 */
export function runBoundedCommand(cmd, args = [], options = {}) {
  const timeoutMs = resolveTimeoutMs(
    options.timeoutMs,
    options.timeoutEnvVar || "DEVSTACK_COMMAND_TIMEOUT_MS",
    DEFAULT_COMMAND_TIMEOUT_MS,
  );
  const killGraceMs = resolveTimeoutMs(options.killGraceMs, undefined, DEFAULT_KILL_GRACE_MS);
  const maxBuffer =
    typeof options.maxBuffer === "number" && Number.isFinite(options.maxBuffer) && options.maxBuffer > 0
      ? Math.floor(options.maxBuffer)
      : DEFAULT_MAX_BUFFER;
  const abortSignal = options.signal;

  if (abortSignal?.aborted) {
    return Promise.reject(createAbortError(cmd, args, abortSignal.reason));
  }

  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    ...(options.env || {}),
  };

  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(cmd, args, {
      cwd: options.cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const stdoutChunks = [];
    const stderrChunks = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let aborted = false;
    let timedOut = false;
    let bufferExceeded = false;
    let killTimer = null;

    const clearTimers = () => {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
    };

    const escalateKill = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore if already exited
      }
      if (!killTimer) {
        killTimer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore if already exited
          }
        }, killGraceMs);
        killTimer.unref?.();
      }
    };

    const onAbort = () => {
      aborted = true;
      escalateKill();
    };

    const cleanup = () => {
      clearTimers();
      if (abortSignal) {
        abortSignal.removeEventListener("abort", onAbort);
      }
    };

    if (abortSignal) {
      abortSignal.addEventListener("abort", onAbort, { once: true });
    }

    const getOutput = () => ({
      stdout: Buffer.concat(stdoutChunks).toString("utf8"),
      stderr: Buffer.concat(stderrChunks).toString("utf8"),
    });

    const finishReject = (err) => {
      if (settled) return;
      settled = true;
      rejectPromise(err);
    };

    const finishResolve = (value) => {
      if (settled) return;
      settled = true;
      resolvePromise(value);
    };

    let timeoutTimer = setTimeout(() => {
      timedOut = true;
      escalateKill();
    }, timeoutMs);
    timeoutTimer.unref?.();

    child.stdout?.on("data", (chunk) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxBuffer) {
        bufferExceeded = true;
        escalateKill();
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr?.on("data", (chunk) => {
      stderrBytes += chunk.length;
      if (stderrBytes > maxBuffer) {
        bufferExceeded = true;
        escalateKill();
        return;
      }
      stderrChunks.push(chunk);
    });

    child.on("error", (err) => {
      cleanup();
      const { stdout, stderr } = getOutput();
      err.stdout = stdout;
      err.stderr = stderr;
      finishReject(err);
    });

    child.on("close", (code, signal) => {
      cleanup();
      const { stdout, stderr } = getOutput();

      if (aborted) {
        finishReject(
          createAbortError(cmd, args, abortSignal?.reason, {
            killed: true,
            signal: signal || "SIGTERM",
            stdout,
            stderr,
          }),
        );
        return;
      }

      if (timedOut) {
        const err = new Error(`Command timed out after ${timeoutMs}ms: ${cmd} ${args.join(" ")}`);
        err.code = "ETIMEDOUT";
        err.killed = true;
        err.signal = signal || "SIGTERM";
        err.stdout = stdout;
        err.stderr = stderr;
        finishReject(err);
        return;
      }

      if (bufferExceeded) {
        const err = new Error(`Command output exceeded ${maxBuffer} bytes: ${cmd} ${args.join(" ")}`);
        err.code = "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
        err.killed = true;
        err.signal = signal || "SIGTERM";
        err.stdout = stdout;
        err.stderr = stderr;
        finishReject(err);
        return;
      }

      if (code !== 0) {
        const detail = stderr.trim() || stdout.trim();
        const err = new Error(
          `Command failed (${signal ? `signal ${signal}` : `exit code ${code}`}): ${cmd} ${args.join(" ")}${detail ? `: ${detail}` : ""}`,
        );
        err.code = code ?? signal;
        err.signal = signal;
        err.stdout = stdout;
        err.stderr = stderr;
        finishReject(err);
        return;
      }

      finishResolve({ stdout, stderr });
    });
  });
}
