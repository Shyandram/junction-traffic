// Engine tables built from the legacy snapshot (data/legacy.js). Engines that read the library start from these, so a
// migration reproduces today's numbers exactly before any sourced value replaces one. Only the snapshot is imported, not
// the compiler, so physics/ can load this cheaply in the browser worker.
import { LEGACY } from "./data/legacy.js";

const copy = value => (Array.isArray(value) ? value.map(copy) : value && typeof value === "object"
  ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)])) : value);

// { <engine type>: values } in snapshot key order; a fresh deep copy on every call.
export function legacyTable(engine) {
  const table = Object.hasOwn(LEGACY, engine) ? LEGACY[engine] : null;
  if (!table) throw new Error(`Unknown legacy table: ${engine}`);
  return Object.fromEntries(Object.entries(table.types).map(([type, row]) => [type, copy(row.values)]));
}
