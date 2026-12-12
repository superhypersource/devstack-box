/**
 * Self-contained local CSS stylesheets emitted into generated starter packs
 * and frontend templates so every generated app renders cleanly offline
 * without external CDN dependencies.
 */

export const BOOTSTRAP_PACK_CSS = `/* DevStack Local Bootstrap-Compatible Stylesheet (Offline-First) */
*, *::before, *::after {
  box-sizing: border-box;
}

body {
  margin: 0;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  font-size: 1rem;
  line-height: 1.5;
  color: #212529;
  background-color: #f8f9fa;
}

h1, h2, h3, p {
  margin-top: 0;
}

.bg-light { background-color: #f8f9fa !important; }
.bg-white { background-color: #ffffff !important; }
.bg-primary { background-color: #0d6efd !important; }
.bg-dark { background-color: #212529 !important; }

.navbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  padding: 0.75rem 1rem;
}

.navbar-dark .navbar-brand {
  color: #ffffff;
}

.navbar-brand {
  font-size: 1.25rem;
  text-decoration: none;
  white-space: nowrap;
}

.container {
  width: 100%;
  max-width: 1140px;
  margin-left: auto;
  margin-right: auto;
  padding-left: 0.75rem;
  padding-right: 0.75rem;
}

.navbar > .container {
  display: flex;
  flex-wrap: inherit;
  align-items: center;
  justify-content: space-between;
}

.row {
  display: flex;
  flex-wrap: wrap;
  margin-left: -0.75rem;
  margin-right: -0.75rem;
}

.row.g-4 {
  row-gap: 1.5rem;
}

.col-md-6 {
  width: 100%;
  padding-left: 0.75rem;
  padding-right: 0.75rem;
}

@media (min-width: 768px) {
  .col-md-6 {
    flex: 0 0 auto;
    width: 50%;
  }
}

.card {
  background-color: #ffffff;
  border: 1px solid rgba(0, 0, 0, 0.125);
  border-radius: 0.5rem;
}

.shadow-sm { box-shadow: 0 0.125rem 0.25rem rgba(0, 0, 0, 0.075); }
.rounded-3 { border-radius: 0.5rem; }

.p-4 { padding: 1.5rem; }
.p-5 { padding: 3rem; }
.mb-3 { margin-bottom: 1rem; }
.mb-4 { margin-bottom: 1.5rem; }
.mt-2 { margin-top: 0.5rem; }
.mt-3 { margin-top: 1rem; }

.fw-bold { font-weight: 700; }
.small { font-size: 0.875rem; }
.h5 { font-size: 1.25rem; font-weight: 600; }
.display-6 { font-size: 2.25rem; line-height: 1.2; }
.lead { font-size: 1.25rem; font-weight: 300; }

.text-white-50 { color: rgba(255, 255, 255, 0.75); }
.text-secondary { color: #6c757d; }
.text-success { color: #198754; }

.vstack {
  display: flex;
  flex-direction: column;
}

.d-flex {
  display: flex;
}

.gap-2 {
  gap: 0.5rem;
}

.form-control {
  display: block;
  width: 100%;
  padding: 0.5rem 0.75rem;
  font-size: 1rem;
  line-height: 1.5;
  color: #212529;
  background-color: #ffffff;
  border: 1px solid #ced4da;
  border-radius: 0.375rem;
  font-family: inherit;
}

.form-control:focus {
  outline: none;
  border-color: #86b7fe;
  box-shadow: 0 0 0 0.2rem rgba(13, 110, 253, 0.25);
}

.btn {
  display: inline-block;
  font-weight: 500;
  text-align: center;
  vertical-align: middle;
  cursor: pointer;
  border: 1px solid transparent;
  padding: 0.5rem 0.9rem;
  font-size: 1rem;
  line-height: 1.5;
  border-radius: 0.375rem;
  font-family: inherit;
}

.btn-primary {
  color: #ffffff;
  background-color: #0d6efd;
  border-color: #0d6efd;
}

.btn-primary:hover {
  background-color: #0b5ed7;
}

.btn-dark {
  color: #ffffff;
  background-color: #212529;
  border-color: #212529;
}

.btn-dark:hover {
  background-color: #1c1f23;
}
`;

export const TAILWIND_PACK_CSS = `/* DevStack Local Tailwind-Compatible Stylesheet (Offline-First) */
*, *::before, *::after {
  box-sizing: border-box;
  border: 0 solid #1e293b;
}

html, body {
  margin: 0;
  padding: 0;
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}

h1, h2, h3, p {
  margin: 0;
}

button, input {
  font-family: inherit;
  font-size: 100%;
  color: inherit;
}

button {
  cursor: pointer;
  border: none;
}

.min-h-screen { min-height: 100vh; }
.w-full { width: 100%; }
.max-w-xl { max-width: 36rem; }
.max-w-2xl { max-width: 42rem; }
.max-w-3xl { max-width: 48rem; }
.mx-auto { margin-left: auto; margin-right: auto; }
.h-64 { height: 16rem; }
.min-h-\\[120px\\] { min-height: 120px; }

.flex { display: flex; }
.grid { display: grid; }
.flex-1 { flex: 1 1 0%; }
.items-center { align-items: center; }
.justify-center { justify-content: center; }
.justify-between { justify-content: space-between; }

.gap-2 { gap: 0.5rem; }
.gap-3 { gap: 0.75rem; }

.space-y-2 > :not([hidden]) ~ :not([hidden]) { margin-top: 0.5rem; }
.space-y-4 > :not([hidden]) ~ :not([hidden]) { margin-top: 1rem; }
.space-y-6 > :not([hidden]) ~ :not([hidden]) { margin-top: 1.5rem; }

.p-4 { padding: 1rem; }
.p-6 { padding: 1.5rem; }
.p-8 { padding: 2rem; }
.px-3 { padding-left: 0.75rem; padding-right: 0.75rem; }
.px-4 { padding-left: 1rem; padding-right: 1rem; }
.py-1\\.5 { padding-top: 0.375rem; padding-bottom: 0.375rem; }
.py-2 { padding-top: 0.5rem; padding-bottom: 0.5rem; }
.pb-3 { padding-bottom: 0.75rem; }
.pb-4 { padding-bottom: 1rem; }

.mt-1 { margin-top: 0.25rem; }
.mt-3 { margin-top: 0.75rem; }
.mt-4 { margin-top: 1rem; }

.overflow-y-auto { overflow-y: auto; }

.rounded { border-radius: 0.25rem; }
.rounded-lg { border-radius: 0.5rem; }
.rounded-2xl { border-radius: 1rem; }

.border { border-width: 1px; }
.border-b { border-bottom-width: 1px; }
.border-slate-700 { border-color: #334155; }
.border-slate-800 { border-color: #1e293b; }

.bg-slate-800 { background-color: #1e293b; }
.bg-slate-900 { background-color: #0f172a; }
.bg-slate-950 { background-color: #020617; }
.bg-amber-400 { background-color: #fbbf24; }
.bg-violet-500 { background-color: #8b5cf6; }
.bg-sky-500 { background-color: #0ea5e9; }

.hover\\:bg-sky-400:hover { background-color: #38bdf8; }
.focus\\:outline-none:focus { outline: none; }
.focus\\:border-sky-500:focus { border-color: #0ea5e9; }

.shadow-xl { box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.35), 0 8px 10px -6px rgba(0, 0, 0, 0.3); }

.text-right { text-align: right; }
.text-xs { font-size: 0.75rem; line-height: 1rem; }
.text-sm { font-size: 0.875rem; line-height: 1.25rem; }
.text-2xl { font-size: 1.5rem; line-height: 2rem; }
.text-3xl { font-size: 1.875rem; line-height: 2.25rem; }

.font-semibold { font-weight: 600; }
.font-bold { font-weight: 700; }

.text-white { color: #ffffff; }
.text-slate-100 { color: #f1f5f9; }
.text-slate-200 { color: #e2e8f0; }
.text-slate-300 { color: #cbd5e1; }
.text-slate-400 { color: #94a3b8; }
.text-slate-950 { color: #020617; }
.text-amber-300 { color: #fcd34d; }
.text-amber-400 { color: #fbbf24; }
.text-violet-400 { color: #a78bfa; }
.text-sky-400 { color: #38bdf8; }
.text-emerald-400 { color: #34d399; }
.text-rose-400 { color: #fb7185; }
`;
