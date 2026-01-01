// The G27 behaviour legacy flag set (phase 1b plan, Ruling R1). One set for both engines:
// - "pre-g27" reproduces both engines' behaviour before G27's engine integration bit for bit (G15 v1 runs, today's sandbox);
// - "off" is the new default.
// Research manifests carry it as closed_loop.behaviour_legacy, sandbox settings as behaviourLegacy. When the key is absent,
// the engine reads the test-suite switch JUNCTION_BEHAVIOUR_LEGACY ("pre-g27", or unset/empty for "off"). Entry points that
// write records pass useEnv: false, so the switch can never alter a record.

export const LEGACY_SET = "pre-g27";
export const NEW_SET = "off";

const invalid = value => new Error(`behaviour legacy must be "${LEGACY_SET}" or "${NEW_SET}", got ${JSON.stringify(value)}`);

/**
 * The resolved flag inside an engine (Ruling P1b-T2e): only entry points resolve the key and the switch; every internal draw
 * function takes the boolean and fails loudly if it was dropped or mistyped, instead of reading the switch itself.
 */
export function requireLegacyFlag(legacy) {
  if (typeof legacy !== "boolean") {
    throw new Error(`legacy must be a boolean resolved at the entry point (resolveBehaviourLegacy), got ${legacy === undefined ? "undefined" : JSON.stringify(legacy)}`);
  }
  return legacy;
}

/** true for "pre-g27", false for "off"; undefined falls back to the switch (useEnv) or to "off". Anything else throws. */
export function resolveBehaviourLegacy(explicit, { useEnv = true } = {}) {
  if (explicit === LEGACY_SET) return true;
  if (explicit === NEW_SET) return false;
  if (explicit !== undefined) throw invalid(explicit);
  if (!useEnv) return false;
  const value = globalThis.process?.env?.JUNCTION_BEHAVIOUR_LEGACY;
  if (value === undefined || value === "") return false;
  if (value === LEGACY_SET) return true;
  throw invalid(value);
}
