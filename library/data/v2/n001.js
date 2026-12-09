// N-001 base table (G27 batch 1, signed off 2026-12-09 as "structure signed, values: no source, to be overridden by the fit").
// 6 classes x 3 values (a = acceleration, b = maximum braking capability, s0 = standstill gap). `current` is the value the engine
// uses today (native/core/world/profile.h:51-56); library/v2.test.mjs parses profile.h and checks it. Nothing here changes it.
//
// outcome:
//   sourced   : a row with prior "centre_and_range" exists. Its value is the prior centre, [lo, hi] the prior range.
//   partial   : a row with prior "range_only" (a range, no centre) or "reference_only" (one value on a different basis, no prior).
//               The centre stays at `current`, marked "no source, to be overridden by the fit".
//   no-source : only an "unavailable" row (and perhaps a regulatory floor). The centre stays at `current`, marked the same way.
// `row` points at the row that carries the prior (or the reference, or the unavailable record). The basis of the row is the
// definition of the prior; it is not converted to the definition the engine happens to use.
// fleetSpread: "available" only where a multi-vehicle observed distribution exists (Chennai standstill gaps for cars and two-wheelers).

export const N001_CELLS = [
  { class: "car", q: "a", current: 2.4, outcome: "sourced", row: "acc-car-class", fleetSpread: "unavailable", floor: null },
  { class: "car", q: "b", current: 4.0, outcome: "sourced", row: "brk-car-class-dry", fleetSpread: "unavailable", floor: "brk-car-floor-tw-annex-42-3" },
  { class: "car", q: "s0", current: 1.7, outcome: "sourced", row: "gap-car-chennai", fleetSpread: "available", floor: null },
  { class: "motorcycle", q: "a", current: 3.0, outcome: "partial", row: "acc-moto-gogoro-s1", fleetSpread: "unavailable", floor: null },
  { class: "motorcycle", q: "b", current: 3.5, outcome: "partial", row: "brk-moto-class", fleetSpread: "unavailable", floor: "brk-moto-floor-r78-abs" },
  { class: "motorcycle", q: "s0", current: 0.7, outcome: "sourced", row: "gap-moto-chennai", fleetSpread: "available", floor: null },
  { class: "bicycle", q: "a", current: 1.0, outcome: "partial", row: "acc-bike-parkin", fleetSpread: "unavailable", floor: null },
  { class: "bicycle", q: "b", current: 3.1, outcome: "no-source", row: "na-brk-bicycle-measured", fleetSpread: "unavailable", floor: "brk-bike-floor-cpsc" },
  { class: "bicycle", q: "s0", current: 0.8, outcome: "no-source", row: "na-cell-bicycle-s0", fleetSpread: "unavailable", floor: null },
  { class: "bus", q: "a", current: 1.2, outcome: "sourced", row: "acc-bus-class", fleetSpread: "unavailable", floor: null },
  { class: "bus", q: "b", current: 3.5, outcome: "sourced", row: "brk-bus-class-dry", fleetSpread: "unavailable", floor: "brk-bus-floor-fmvss121" },
  { class: "bus", q: "s0", current: 2.5, outcome: "no-source", row: "na-cell-bus-s0", fleetSpread: "unavailable", floor: null },
  { class: "heavy_vehicle", q: "a", current: 1.3, outcome: "no-source", row: "na-cell-heavy-a", fleetSpread: "unavailable", floor: null },
  { class: "heavy_vehicle", q: "b", current: 4.0, outcome: "no-source", row: "na-brk-heavy-rigid-measured", fleetSpread: "unavailable", floor: "brk-heavy-floor-fmvss121-loaded" },
  { class: "heavy_vehicle", q: "s0", current: 2.5, outcome: "partial", row: "gap-hcv-chennai", fleetSpread: "unavailable", floor: null },
  { class: "articulated_vehicle", q: "a", current: 1.0, outcome: "partial", row: "acc-art-freight-curriculum", fleetSpread: "unavailable", floor: null },
  { class: "articulated_vehicle", q: "b", current: 4.0, outcome: "sourced", row: "brk-art-class", fleetSpread: "unavailable", floor: "brk-art-floor-fmvss121" },
  { class: "articulated_vehicle", q: "s0", current: 3.0, outcome: "no-source", row: "na-cell-articulated-s0", fleetSpread: "unavailable", floor: null },
];
