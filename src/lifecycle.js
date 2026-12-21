/**
 * Local HTTP and MCP stdio lifecycle helpers for devstack-box.
 * Pure Node.js built-ins only (>=20.0.0).
 */

export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;
export const DEFAULT_MCP_REQUEST_TIMEOUT_MS = 30_000;

export function resolvePositiveTimeoutMs(value, fallbackMs) {
  if (value !== undefined && value !== null && value !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.floor(parsed);
    }
  }
  return fallbackMs;
}

export function formatServerBindError(
  err,
  { host = "127.0.0.1", port, serviceName = "devstack-studio" } = {},
) {
  const target = port !== undefined ? `http://${host}:${port}` : host;
  if (err && typeof err === "object") {
    if (err.code === "EADDRINUSE") {
      return `[${serviceName}] Failed to bind ${target}: port is already in use (EADDRINUSE).`;
    }
    if (err.code === "EACCES") {
      return `[${serviceName}] Failed to bind ${target}: permission denied (EACCES).`;
    }
    if (typeof err.message === "string" && err.message.length > 0) {
      return `[${serviceName}] Server error on ${target}: ${err.message}`;
    }
  }
  return `[${serviceName}] Server error on ${target}: ${String(err)}`;
}

/**
 * Bounded SIGINT/SIGTERM lifecycle controller for an HTTP server.
 */
export function createHttpLifecycle(server, options = {}) {
  const serviceName = options.serviceName || "devstack-studio";
  const shutdownTimeoutMs = resolvePositiveTimeoutMs(
    options.shutdownTimeoutMs ?? process.env.DEVSTACK_SHUTDOWN_TIMEOUT_MS,
    DEFAULT_SHUTDOWN_TIMEOUT_MS,
  );
  const signals = options.signals || ["SIGINT", "SIGTERM"];
  const processRef = options.processRef || process;
  const stderr = options.stderr || process.stderr;
  const onShutdownComplete = options.onShutdownComplete;

  let draining = false;
  let shutdownPromise = null;
  const signalHandlers = new Map();

  function isDraining() {
    return draining;
  }

  function detachSignals() {
    for (const [signal, handler] of signalHandlers.entries()) {
      processRef.off(signal, handler);
    }
    signalHandlers.clear();
  }

  function shutdown(reason = "shutdown") {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    draining = true;
    detachSignals();
    stderr.write(
      `[${serviceName}] Received ${reason}; draining connections (timeout: ${shutdownTimeoutMs}ms)...\n`,
    );

    shutdownPromise = new Promise((resolve) => {
      let settled = false;
      let forced = false;

      const finish = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err && err.code !== "ERR_SERVER_NOT_RUNNING") {
          stderr.write(
            `[${serviceName}] Error during server close: ${err.message || String(err)}\n`,
          );
        }
        const result = { reason, forced, error: err || null };
        if (typeof onShutdownComplete === "function") {
          onShutdownComplete(result);
        }
        resolve(result);
      };

      const timer = setTimeout(() => {
        forced = true;
        stderr.write(
          `[${serviceName}] Shutdown deadline (${shutdownTimeoutMs}ms) reached; forcing remaining connections closed.\n`,
        );
        if (typeof server.closeAllConnections === "function") {
          server.closeAllConnections();
        }
        finish(null);
      }, shutdownTimeoutMs);
      if (typeof timer.unref === "function") {
        timer.unref();
      }

      if (!server.listening) {
        finish(null);
        return;
      }

      server.close((err) => {
        finish(err || null);
      });

      if (typeof server.closeIdleConnections === "function") {
        server.closeIdleConnections();
      }
    });

    return shutdownPromise;
  }

  function attachSignals() {
    if (signalHandlers.size > 0) {
      return detachSignals;
    }
    for (const signal of signals) {
      const handler = () => {
        void shutdown(signal);
      };
      signalHandlers.set(signal, handler);
      processRef.on(signal, handler);
    }
    return detachSignals;
  }

  return {
    isDraining,
    shutdown,
    attachSignals,
    detachSignals,
    shutdownTimeoutMs,
  };
}

/**
 * Bounded SIGINT/SIGTERM lifecycle wrapper for an MCP stdio server.
 * All diagnostics are written to stderr so stdout carries only valid JSON-RPC frames.
 */
export function createMcpLifecycle(options = {}) {
  const serviceName = options.serviceName || "devstack-mcp";
  const shutdownTimeoutMs = resolvePositiveTimeoutMs(
    options.shutdownTimeoutMs ?? process.env.DEVSTACK_SHUTDOWN_TIMEOUT_MS,
    DEFAULT_SHUTDOWN_TIMEOUT_MS,
  );
  const signals = options.signals || ["SIGINT", "SIGTERM"];
  const processRef = options.processRef || process;
  const stderr = options.stderr || process.stderr;
  const rl = options.rl;
  const waitForDrain = options.waitForDrain;
  const onForceShutdown = options.onForceShutdown;

  let shuttingDown = false;
  let shutdownPromise = null;
  const signalHandlers = new Map();

  function isShuttingDown() {
    return shuttingDown;
  }

  function detachSignals() {
    for (const [signal, handler] of signalHandlers.entries()) {
      processRef.off(signal, handler);
    }
    signalHandlers.clear();
  }

  function shutdown(reason = "shutdown") {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    shuttingDown = true;
    detachSignals();
    stderr.write(
      `[${serviceName}] Received ${reason}; shutting down MCP stdio server (timeout: ${shutdownTimeoutMs}ms)...\n`,
    );

    if (rl && typeof rl.close === "function") {
      rl.close();
    }

    shutdownPromise = new Promise((resolve) => {
      let settled = false;
      let forced = false;

      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ reason, forced });
      };

      const timer = setTimeout(() => {
        forced = true;
        stderr.write(
          `[${serviceName}] MCP shutdown deadline (${shutdownTimeoutMs}ms) reached; forcing teardown.\n`,
        );
        if (typeof onForceShutdown === "function") {
          onForceShutdown();
        }
        finish();
      }, shutdownTimeoutMs);
      if (typeof timer.unref === "function") {
        timer.unref();
      }

      const drainPromise =
        typeof waitForDrain === "function" ? Promise.resolve(waitForDrain()) : Promise.resolve();
      drainPromise.then(finish, finish);
    });

    return shutdownPromise;
  }

  function attachSignals() {
    if (signalHandlers.size > 0) {
      return detachSignals;
    }
    for (const signal of signals) {
      const handler = () => {
        void shutdown(signal);
      };
      signalHandlers.set(signal, handler);
      processRef.on(signal, handler);
    }
    return detachSignals;
  }

  return {
    isShuttingDown,
    shutdown,
    attachSignals,
    detachSignals,
    shutdownTimeoutMs,
  };
}
