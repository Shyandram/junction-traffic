// v0.4 T15: the three opt-in exit lane-change rules (docs/superpowers/research/2026-12-08-v04-exit-lc-fixes.md, rules register V-14, V-15, V-16),
// as one table so the F0 reproducer, the interchange runner and the tests name them the same way. Nothing here is a model value.
//   room    V-14  closed_loop.freeway.required_room: "relative-braking-v1"   (native)
//   gap     V-15  template rule exit_gap_policy: "relative-braking-v1"       (map: gap_policy on the exit required zones)
//   window  V-16  closed_loop.freeway.required_distance: "hold-run-v1"       (native)
//   seek    V-18  closed_loop.freeway.gap_seeking: "target-gap-v1"           (native, T17; only by name, "all" stays the three T15 rules)
export const EXIT_LC_VARIANTS = Object.freeze(["off", "room", "gap", "window", "all"]);
const ALL = Object.freeze(["room", "gap", "window"]);
const NAMES = Object.freeze([...ALL, "seek"]);

// A variant is "off", "all", one rule name, or rule names joined by "+" (for example "room+gap").
function rulesOf(variant) {
  if (variant === "off") return new Set();
  if (variant === "all") return new Set(ALL);
  const parts = String(variant).split("+");
  if (parts.length === 0 || parts.some(part => !NAMES.includes(part)) || new Set(parts).size !== parts.length) throw new Error(`unknown exit-lc variant: ${variant}`);
  return new Set(parts);
}

// -> { rules: template rules object (only the exit rule), freeway: closed_loop.freeway block (always present, so the missed-exit continuation is accepted) }
export function exitLcConfig(variant) {
  const on = rulesOf(variant);
  return {
    rules: on.has("gap") ? { exit_gap_policy: "relative-braking-v1" } : {},
    freeway: { version: "g12-v1", ...(on.has("room") && { required_room: "relative-braking-v1" }), ...(on.has("window") && { required_distance: "hold-run-v1" }), ...(on.has("seek") && { gap_seeking: "target-gap-v1" }) },
  };
}
