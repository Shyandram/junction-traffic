// G12 F0, Task 5: the six rule switches (plan ruling R2). Every switch defaults to the value that lowers nothing new (R1),
// so an absent `rules` object leaves every existing scenario, map and pin unchanged. The switches live in a `rules` object
// passed to the template, the exporter and the runner, never in `closed_loop`.

// Values are listed default first (R2).
const RULE_VALUES = Object.freeze({
  lane_permissions: Object.freeze(['off', 'static']),
  lane_change_prohibitions: Object.freeze(['off', 'static']),
  acceleration_lane: Object.freeze(['end-merge', 'dead-end']),
  weave_connection: Object.freeze(['single', 'sumo-two-lane']),
  class_speed_limits: Object.freeze(['off', 'map']),
  overtake_right: Object.freeze(['allowed', 'prohibited'])
});

// v0.4 T5 (rules register V-01): an optional seventh switch. It has no default entry: an absent key means off, so the resolved
// default object keeps its six keys and every existing report, manifest and test that lists them stays unchanged.
// "on" writes closed_loop.freeway.class_lane_changes and one required-zone row per non-car class (research/freeway-template.mjs).
const OPTIONAL_RULE_VALUES = Object.freeze({
  class_lane_changes: Object.freeze(['off', 'on']),
  // v0.4 T15 (register V-15): "relative-braking-v1" writes gap_policy on the required zones of an exit (the core's existing per-zone policy).
  exit_gap_policy: Object.freeze(['off', 'relative-braking-v1']),
  // v0.5 T5 (register W-09, unsigned, default off): the same policy on the required zones of an entrance (the V-15 scope extended; map data only, no native change).
  entrance_gap_policy: Object.freeze(['off', 'relative-braking-v1']),
  // v0.4 T16 (register V-17): "exit-zones" writes required_role "exit" on the required zones of an exit; the block key closed_loop.freeway.missed_exit_scope makes the core read it.
  missed_exit_scope: Object.freeze(['off', 'exit-zones'])
});

export const FREEWAY_RULE_DEFAULTS = Object.freeze(
  Object.fromEntries(Object.entries(RULE_VALUES).map(([key, values]) => [key, values[0]]))
);

export function resolveFreewayRules(input = undefined) {
  if (input === undefined || input === null) return FREEWAY_RULE_DEFAULTS;
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('rules must be an object');
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(RULE_VALUES, key) && !Object.hasOwn(OPTIONAL_RULE_VALUES, key)) throw new Error(`Unknown freeway rule: ${key}`);
  }
  const out = { ...FREEWAY_RULE_DEFAULTS };
  for (const key of Object.keys(RULE_VALUES)) {
    if (!Object.hasOwn(input, key)) continue;
    const value = input[key];
    // R5: "prohibited" has no complete documented SUMO form, so it lands with D75 (phase 4).
    if (key === 'overtake_right' && value === 'prohibited') {
      throw new Error('overtake_right: prohibited lands with D75 (phase 4); F0 supports allowed only');
    }
    if (!RULE_VALUES[key].includes(value)) {
      throw new Error(`Invalid ${key}: ${value}; expected one of ${RULE_VALUES[key].join(', ')}`);
    }
    out[key] = value;
  }
  for (const key of Object.keys(OPTIONAL_RULE_VALUES)) {
    if (!Object.hasOwn(input, key)) continue;
    const value = input[key];
    if (!OPTIONAL_RULE_VALUES[key].includes(value)) {
      throw new Error(`Invalid ${key}: ${value}; expected one of ${OPTIONAL_RULE_VALUES[key].join(', ')}`);
    }
    out[key] = value;
  }
  return Object.freeze(out);
}
