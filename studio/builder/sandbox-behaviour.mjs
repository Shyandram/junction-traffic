// G5 wiring (v0.6 T11, register V6-06): the library's behaviour layer -> the core's per-arrival profile override.
//
// Wiring only, never fitting (G27 sign-off blocks calibration). The mapping is the register's section 3 table ([assumption],
// K-43), with the roles filled by the library's real field names (K-110). It is a wiring, not an equivalence: the sandbox's
// IDM `T` and `s0` mean something else than the core's `leader_headway_s` and `gap_m` (vehicle-catalog-design.md:31).
//
//   core field          role (register)                 library field            note
//   acceleration_mps2   maximum acceleration            behaviour.sandbox.a      IDM a
//   braking_mps2        MAXIMUM braking deceleration    behaviour.corridor.max_decel_mps2   never a comfort field (not IDM b)
//   gap_m               standstill gap (IDM s0)         behaviour.sandbox.s0
//   leader_headway_s    desired time headway (IDM T)    behaviour.sandbox.T
//   (no core field)     IDM v0                          behaviour.sandbox.v0     -> `unmapped` (the core's speed limit comes from the map)
//
// A set is all four or none: a missing, unavailable or unsourced field returns the class legacy set whole (the core keeps its class
// table; nothing is mixed), with the missing roles named.
import { LIBRARY } from "../../library/index.js";

export const BEHAVIOUR_SOURCE = "library-v1";

// Role -> library field (K-110). `braking_mps2` is the corridor engine's max_decel_mps2 (the capability, library D14); the sandbox
// block has only comfort_decel_mps2 and that is never read.
export const ROLE_FIELDS = Object.freeze({
  acceleration_mps2: Object.freeze({ engine: "sandbox", key: "a" }),
  braking_mps2: Object.freeze({ engine: "corridor", key: "max_decel_mps2" }),
  gap_m: Object.freeze({ engine: "sandbox", key: "s0" }),
  leader_headway_s: Object.freeze({ engine: "sandbox", key: "T" }),
});

// K-111: a value is usable when the library gives a finite value with a source, i.e. not `assumed` and not `unavailable`.
// `legacy` counts (it carries a source: the engine snapshot) but is not a literature value; see the report.
export const ACCEPTED_STATUSES = Object.freeze(["measured", "derived", "calibrated", "legacy"]);

const usable = entry => entry && ACCEPTED_STATUSES.includes(entry.status) && typeof entry.value === "number" && Number.isFinite(entry.value) && entry.value > 0;

// The variant's own entry, else its class's (the library's behaviour layer inherits the same way, compile.js).
function entryOf(library, variant, engine, key) {
  const own = variant?.behaviour?.[engine]?.[key];
  if (own !== undefined) return own;
  return library.entry(variant.class)?.behaviour?.[engine]?.[key];
}

/** The four core fields for a library variant (or class, which resolves to its default variant), or the class legacy set whole. */
export function libraryProfile(variantId, library = LIBRARY) {
  const index = library.resolve(variantId);
  const variant = index >= 0 ? library.entry(library.variants[index]) : undefined;
  if (!variant) return { source: "class-legacy", missing: Object.keys(ROLE_FIELDS), reason: "unknown variant" };
  const profile = {};
  const missing = [];
  for (const [role, { engine, key }] of Object.entries(ROLE_FIELDS)) {
    const entry = entryOf(library, variant, engine, key);
    if (usable(entry)) profile[role] = entry.value;
    else missing.push(role);
  }
  return missing.length ? { source: "class-legacy", missing } : { ...profile, source: "library" };
}

/**
 * Turn the switch on for an exported package: sets closed_loop.behaviour_source and gives every arrival whose class the library can
 * wire its `profile`. Arrivals of other classes keep the core's class table (no `profile`) and the fallback is noted. Arrivals are
 * the exporter's own rows (type = a core class id); the exporter draws no variants (K-112), so each takes the class's default variant.
 */
export function applyBehaviourSource({ arrivals, closedLoop, unmapped, notes, library = LIBRARY }) {
  closedLoop.behaviour_source = BEHAVIOUR_SOURCE;
  const byType = new Map();
  for (const arrival of arrivals) {
    if (!byType.has(arrival.type)) byType.set(arrival.type, libraryProfile(arrival.type, library));
    const { source, missing, reason, ...fields } = byType.get(arrival.type);
    if (source === "library") arrival.profile = fields;
  }
  for (const [type, result] of byType) {
    if (result.source !== "library") notes.push(`行為接線：${type} 的參數庫行為欄位不全（缺 ${result.missing.join("、")}），整組沿用核心的類別值。`);
  }
  unmapped.push({ key: "behaviourSource.v0", value: BEHAVIOUR_SOURCE, level: "ignored",
    reason: "參數庫的期望速度 v0 沒有核心欄位：核心的速限來自地圖，沒有每車期望速度；接線只帶加速度、最大煞車、靜止間距與車頭時距，且不等價於 IDM。校準尚未做（封鎖：等 G27 簽核）。" });
}
