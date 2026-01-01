// G32 phase A Task 13: counts-only error and logging wrappers.
// Ensures no trajectory row content, raw HTTP response body, stack, or cause leaks through errors or logs.

/** Error raised for expected page, count, HTTP status, or store preflight failures (counts and categories only). */
export class NgsimPageError extends Error {
  constructor(message) {
    super(message);
    this.name = "NgsimPageError";
  }
}

/**
 * Run `fn` and replace any thrown value other than `NgsimPageError` with a generic error naming only
 * the stage, optional page index, and error class. Original message, stack, and cause are discarded.
 */
export async function wrapUnexpected(fn, context = {}) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof NgsimPageError) throw err;
    const stage = typeof context?.stage === "string" && context.stage ? context.stage : "unknown";
    const hasPage = context?.page !== undefined && context?.page !== null;
    const pagePart = hasPage ? ` page ${context.page}` : "";
    const cls = err && typeof err === "object" && typeof err.constructor?.name === "string" && err.constructor.name
      ? err.constructor.name
      : typeof err;
    throw new Error(`ngsim: unexpected failure at ${stage}${pagePart} (error class ${cls})`);
  }
}

/**
 * Emit a log record to `sink` only if every own property value is an integer or a boolean.
 * Throws without quoting rejected values.
 */
export function logCounts(sink, obj) {
  if (typeof sink !== "function") {
    throw new Error("counts-only: log sink must be a function");
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    throw new Error("counts-only: payload must be a plain object");
  }
  const clean = {};
  for (const [key, value] of Object.entries(obj)) {
    if (typeof value !== "boolean" && !Number.isInteger(value)) {
      throw new Error(`counts-only: field ${key} must be an integer or boolean`);
    }
    clean[key] = value;
  }
  sink(clean);
}
