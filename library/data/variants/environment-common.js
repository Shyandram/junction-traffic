// Shared builders for the environment variants. A value is only written where a fetched source gives it; every other
// field the class's models require is `unavailable` with the reason, so a variant is never filled by copying another one.
import { FIELDS } from "../../schema.js";
import { unavailableAll } from "../legacy-entries.js";

export { derived, measured, requiredFor } from "./heavy-common.js";

// `assumed` with a source: the source bounds the value but does not give it (the note says which bound and why it is used).
export const assumed = (key, value, source, note) => ({ value, unit: FIELDS[key].unit, source, status: "assumed", note });

// Every required field not already given, as `unavailable` with one shared reason.
export function fill(required, given, why) {
  const rest = required.filter(key => !Object.hasOwn(given, key));
  return { ...unavailableAll(rest, why), ...given };
}
