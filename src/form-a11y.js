/**
 * Zero-dependency vanilla DOM form accessibility helpers for devstack-box.
 * Mirrors @superhypersource/form-a11y-contract/dom (WCAG 2.2 Level A).
 */

export function mergeDescribedBy(...values) {
  const seen = new Set();
  const ordered = [];
  for (const value of values) {
    if (!value || typeof value !== "string") continue;
    for (const token of value.trim().split(/\s+/)) {
      if (!token || seen.has(token)) continue;
      seen.add(token);
      ordered.push(token);
    }
  }
  return ordered.length > 0 ? ordered.join(" ") : undefined;
}

export function bindFieldDescription(element, token) {
  if (!element || !token) return;
  const merged = mergeDescribedBy(element.getAttribute("aria-describedby"), token);
  if (merged) {
    element.setAttribute("aria-describedby", merged);
  }
}

export function unbindFieldDescription(element, token) {
  if (!element || !token) return;
  const current = element.getAttribute("aria-describedby") || "";
  const remaining = current
    .trim()
    .split(/\s+/)
    .filter((item) => item && item !== token);
  if (remaining.length > 0) {
    element.setAttribute("aria-describedby", remaining.join(" "));
  } else {
    element.removeAttribute("aria-describedby");
  }
}

export function setFieldError(control, errorId, message) {
  if (errorId && typeof document !== "undefined") {
    const errorEl = document.getElementById(errorId);
    if (errorEl) {
      if (typeof message === "string") errorEl.textContent = message;
      errorEl.classList.remove("hidden", "sr-only");
    }
  }
  if (!control) return;
  control.setAttribute("aria-invalid", "true");
  if (errorId) bindFieldDescription(control, errorId);
}

export function clearFieldError(control, errorId) {
  if (control) {
    control.removeAttribute("aria-invalid");
    if (errorId) unbindFieldDescription(control, errorId);
  }
  if (errorId && typeof document !== "undefined") {
    const errorEl = document.getElementById(errorId);
    if (errorEl) {
      errorEl.textContent = "";
      errorEl.classList.add("hidden");
    }
  }
}
