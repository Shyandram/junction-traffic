// C-MZ1 counterexample corpus (design: docs/superpowers/specs/2026-12-02-g27-1b-merge-zone-arbitration-design.md).
//
// Every merge-zone scene that broke a rule in fixer Q rounds 4-9 (C-AQ2 .. C-AQ7, C-CD1, C-OR2, C-LV1, review C1/I1/I3/M3) as DATA: the scene parameters and the property the
// merge arbitration must have there. A runner plays each scene in several processing (input) orders against the current engine and reports one row per scene and a table per
// family. No engine module is changed; this file only drives CorridorWorld through restoreFlow and step, as the scans did.
//
// Properties (the C-MZ1 acceptance, spec section 11):
//  - contact: "none" -> no vehicle_contact and no overlapping footprints in any order (a contact-free joint plan is known to exist: a witness run, or the analysis cited);
//             "exogenous-only" -> no model-onset vehicle_contact in any order (no contact-free witness is known; any contact must be the exogenous onset's);
//  - modelPhysical: no model-onset physical overrun (physicalOverruns(events, "model") = 0) in any order;
//  - reported: every overlapping footprint pair has a vehicle_contact at or before the overlap frame (the C-CD1 completeness check), every order;
//  - order: identical frames (every event and every observed agent, sorted) in every order;
//  - completes: every vehicle completes in every order, where expected (`true`); "g26" is the C-LV1 liveness gap (reported, not a C-MZ1 pass condition); null not assessed;
//  - throws: no exception.
//
// Witness codes (families grid288, platoon774, gapband726): one character per scene, in the scans' generation order, built from the scan outputs of every version run on these
// grids (f27800d, 67cb9c5, 4114aed, 801c08a, and the uncommitted C-AQ7 experiments; JS and C++): "2" some run was contact-free (no vehicle_contact, no overlapping footprint, no
// unreported overlap) and every vehicle completed in that same run; "1" some run was contact-free; "0" no contact-free run is known; "x" excluded (platoon: the b-feeder + b2
// baseline without c-ramp already has a contact or a model onset, as the scan excluded it). A contact-free run of a lawful engine version from the same initial state is a
// physically realizable joint trajectory (every version brakes at most at capability and accelerates at most at the profile's acceleration), so it proves that a contact-free
// joint plan exists. HEURISTIC: a "0" is no proof that none exists; those scenes are held only to "exogenous-only".

import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { ORACLE_RESULTS } from "./corridor-merge-oracle-results.mjs";
import { physicalOverruns } from "./corridor-overrun.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";

const HALF_M = corridorVehicleFootprint("car").length_m / 2;
const ENDS = { main: [[0, 0, 0], [30, 0, 0]], feeder: [[30, -30, 0], [30, 0, 0]], ramp: [[30, 30, 0], [30, 0, 0]] };
const MODES = ["exclusive", "predictive_zipper", "approach_following"];

const WITNESS = {
  platoon: [
    "000000xxx000000000222222000000000000220220000222222222xxxxxxxxx000xxxxxx000xxxxxxxxxxxxxxx222xxxxxx222xxxxxx000002xxx000002002222220000002002002000002",
    "002222222222xxxxxxxxx001xxxxxx000xxxxxxxxxxxxxxx222xxxxxx222xxxxxx002022xxx002022022002002002022022222002022022222222222xxxxxxxxx112xxxxxx112xxxxxxxxx",
    "xxxxxx222xxxxxx222xxxxxx222222xxx222222222222222222222222222222222222222222222xxxxxxxxx222xxxxxx222xxxxxxxxxxxxxxx222xxxxxx222xxxxxx222000000222222000",
    "222220000222222222000xxxxxxxxxxxxxxx222xxxxxx222xxxxxx222222001222222211000xxxxxxxxxxxxxxx222xxxxxx222xxxxxx222222112222222112112xxxxxx222xxxxxx111xxx",
    "xxx222000000222222000222220000222222222000xxxxxxxxxxxxxxx222xxxxxx222xxxxxx222222001222222211000xxxxxxxxxxxxxxx222xxxxxx222xxxxxx222222112222222112112",
    "xxxxxx222xxxxxx111xxxxxx",
  ].join(""),
  grid: [
    "222222222200000000000000222222220200000000000000222220000000000000000002222222220000000000000000222222220000000000000002222210001212101202121222222220",
    "020010001012101212222210001012001212121222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222",
  ].join(""),
  gap: [
    "000000000000000000000000000000001000000000110000000011100000011111000111111111111111111111111111111111111111111111111111111111111111111111111111111111",
    "111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111110000000000000000000000000000000010000000001100000000111000",
    "000111110001111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111",
    "111111111111111111111111111111111100000000000000000000000000000000100000000011000000001110000001111100011111111111111111111111111111111111111111111111",
    "111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111",
  ].join(""),
};

// Scenes with no witness that the design's analysis shows a contact-free joint plan for (spec section 4.6, rule input 4: a body held at its seam stops with its whole body outside
// the crossing swept envelope; at these speeds that stop line is reachable from step 0). Keys as the scans print them.
const ANALYTIC_FREE = new Set([
  "grid:exclusive H=8 off=1 bf=25@1.5", "grid:approach_following H=8 off=1 bf=25@1.5", "grid:exclusive H=8 off=3 bf=25@0.5", "grid:approach_following H=8 off=3 bf=25@0.5",
  "grid:approach_following H=10 off=1 bf=22@3",
]);

const round2 = value => Number(value.toFixed(2));
const vehicle = (id, lane, front, speed) => [id, lane, front, speed];
const cap = (agent, until) => ({ kind: "cap", agent, until });

/**
 * The scene JSON: approaches converging on "out" at x = 30 (each approach lane ends there; `approachLength` scales feeder and ramp, default 30 m), one merge zone; "off" only.
 * layout "double" (cross-region family): feeder and ramp merge onto "out1" (15 m), which merges with "ramp2" onto "out2" (`outLength`); both zones use `mode` and `hold`, so a
 * vehicle on out1 is an occupant of the first region and a contender of the second at once.
 */
export function corpusSceneJson({ approaches, mode, hold, zone = {}, outLength = 70, approachLength = 30, layout = "single", steps = 0 }) {
  const lane = (id, centerline_m, successors) => ({ id, centerline_m, successors, allowed_types: ["car"] });
  // the scene must outlast its steps (the world reports done at duration_ticks); 400 for every scene of up to 300 steps, as the scans had it
  const manifest = { schema_version: "0.1", scenario_id: "merge-guard", site_id: "test", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000,
    duration_ticks: Math.max(400, steps + 10),
    closed_loop: { model: "lane-following-v1", external_flow: true, behaviour_legacy: "off" } };
  const ends = { ...ENDS, feeder: [[30, -approachLength, 0], [30, 0, 0]], ramp: [[30, approachLength, 0], [30, 0, 0]] };
  if (layout === "double") {
    return { manifest, arrivals: [], map: { topology_version: "connected-3d-v1", movements: [], stop_lines: [], signal_groups: [],
      lanes: [lane("feeder", ends.feeder, ["out1"]), lane("ramp", ends.ramp, ["out1"]), lane("out1", [[30, 0, 0], [45, 0, 0]], ["out2"]),
        lane("ramp2", [[45, 30, 0], [45, 0, 0]], ["out2"]), lane("out2", [[45, 0, 0], [45 + outLength, 0, 0]], [])],
      merge_zones: [{ target_lane_id: "out1", approach_lane_ids: ["feeder", "ramp"], hold_distance_m: hold, mode, ...zone },
        { target_lane_id: "out2", approach_lane_ids: ["out1", "ramp2"], hold_distance_m: hold, mode, ...zone }] } };
  }
  return {
    manifest,
    map: { topology_version: "connected-3d-v1", lanes: [...approaches.map(id => lane(id, ends[id], ["out"])), lane("out", [[30, 0, 0], [30 + outLength, 0, 0]], [])],
      movements: [], stop_lines: [], signal_groups: [], merge_zones: [{ target_lane_id: "out", approach_lane_ids: approaches, hold_distance_m: hold, mode, ...zone }] },
    arrivals: [],
  };
}

function scene(row) {
  return { approaches: ["feeder", "ramp"], zone: {}, outLength: 70, actions: null, completes: true, basis: "witness", unreported: "none", ...row };
}

// throughput family: the latest step by which every vehicle must have completed, per mode (null: not yet measured). Set to the 4ca6a5c JS baseline's last despawn step plus 10 %
// (HEURISTIC H10: the margin keeps step-level timing noise from failing a rule change that does not reduce throughput).
// Baseline (4ca6a5c engine, JS, listed order; every sampled order equal): last despawn at 567 / 567 / 443; the oracle's alternating member (each yielder LINE(3) behind the
// vehicle before it) completes all 12 by 348 in every mode, the reference a joint arbitration can aim at.
const THROUGHPUT = { exclusive: 624, predictive_zipper: 624, approach_following: 488 };

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Named scenes (tier "core"): each cites where it came from.
function namedScenes() {
  const rows = [];
  const add = row => rows.push(scene(row));
  for (const mode of MODES) {
    // probe 5 (rQ probe-p5; census part 4 C-ON2, part 5 C-AQ4, part 6 C-AQ5): b-feeder held at rest inside the region it owns, c-ramp 14.9 m at 10 m/s overruns at step 0 (exogenous)
    for (const [name, bFront, steps, until, completes] of [["held", 29.99, 60, 60, null], ["29.99", 29.99, 200, 40, true], ["25", 25, 200, 40, true], ["20", 20, 200, 40, true]]) {
      add({ id: `probe5/${mode}/${name}`, family: "probe5", source: "rQ probe-p5; tests C-AQ4/C-AQ5", mode, hold: 15,
        vehicles: [vehicle("b-feeder", "feeder", bFront, 0), vehicle("c-ramp", "ramp", 14.9, 10)], actions: cap("b-feeder", until), steps, contact: "none", completes });
    }
    // review C1 (round 7): a moving step-start owner and an overrunning taker on the takeover tick (a throw in one order before the C1 tolerance)
    for (const [bFront, bSpeed] of [[29.6, 5], [29.2, 8], [29.99, 0]]) {
      add({ id: `review-c1/${mode}/${bFront}`, family: "review-c1", source: "review C1 (round 7); rQ scan6.tsv throws", mode, hold: 15,
        vehicles: [vehicle("b-feeder", "feeder", bFront, bSpeed), vehicle("c-ramp", "ramp", 14.9, 10)], steps: 200, contact: "none" });
    }
    // C-AQ6 gap band fixtures (round 7): c-ramp 0.1 m (or more) before hold lines of 8-14 m, the clearance point out of reach at the takeover; b-feeder released at 40
    for (const [hold, front] of [[14, 15.9], [12, 16], [10, 17], [8, 17]]) for (const bFront of [29.99, 25]) {
      add({ id: `c-aq6/${mode}/hold${hold}/bf${bFront}`, family: "c-aq6", source: "census part 7 (C-AQ6); test C-AQ6", mode, hold,
        vehicles: [vehicle("b-feeder", "feeder", bFront, 0), vehicle("c-ramp", "ramp", front, 10)], actions: cap("b-feeder", 40), steps: 200, contact: "none",
        completes: bFront === 25 ? true : "g26" });
    }
    // C-LV1: the gap-band stand-off (b-feeder at 29.99 m, nose to nose after its release); G26 liveness, not a C-MZ1 pass condition
    add({ id: `c-lv1/${mode}`, family: "c-lv1", source: "C-LV1 (round 7 ruling); test todo C-LV1", mode, hold: 14,
      vehicles: [vehicle("b-feeder", "feeder", 29.99, 0), vehicle("c-ramp", "ramp", 15.9, 10)], actions: cap("b-feeder", 40), steps: 300, contact: "none", completes: "g26" });
    // C-AF3 scene (review I1 of round 3; census part 4-6): b-feeder (unranked, unstoppable) overruns at 3 (model, line only) and takes the region from a-main
    add({ id: `af3/${mode}`, family: "af3", source: "census part 4/5 (C-AF3); test C-AF3/C-AQ5", mode, hold: 15, approaches: ["main", "feeder"],
      vehicles: [vehicle("a-main", "main", 14.6, 10), vehicle("b-feeder", "feeder", 12, 10)], steps: 130, contact: "none" });
    add({ id: `af3-stoppable/${mode}`, family: "af3", source: "census part 5 (C-AF3 fixture)", mode, hold: 15, approaches: ["main", "feeder"],
      vehicles: [vehicle("a-main", "main", 14.6, 10), vehicle("b-feeder", "feeder", 12, 4)], steps: 200, contact: "none" });
    // C-CD1's 9 missed-contact scenes (round 8 platoon scan): b2 displaces the overrunning c-ramp, which then crossed b-feeder's nose as a non-taker
    for (const front of [19.9, 19, 17]) {
      const key = `platoon:${mode} H=10 bf=29.99/0 b2=17.99/5 cf=${front}`;
      add({ id: `c-cd1/${mode}/${front}`, family: "c-cd1", source: "census part 8 T3 (b) / part 9 C-CD1; test C-CD1", mode, hold: 10,
        vehicles: [vehicle("b-feeder", "feeder", 29.99, 0), vehicle("b2", "feeder", 17.99, 5), vehicle("c-ramp", "ramp", front, 10)], actions: cap("b-feeder", 40), steps: 300,
        ...expectationOf(key) });
    }
  }
  // C-AF3 with a third car on the ramp (predictive_zipper; census part 6, scratch) and the M1 pacing scene
  for (const [front, speed] of [[5, 10], [8, 6]]) {
    add({ id: `af3-ramp/predictive_zipper/${front}`, family: "af3", source: "census part 6 (C-AQ5 third car); test C-AQ5 zipper pacing (8 m at 6 m/s)", mode: "predictive_zipper", hold: 15,
      approaches: ["main", "feeder", "ramp"], vehicles: [vehicle("a-main", "main", 14.6, 10), vehicle("b-feeder", "feeder", 12, 10), vehicle("c-ramp", "ramp", front, speed)],
      steps: 250, contact: "none" });
  }
  // C-AQ2 (T3-A, probe 3): three approaches, two unstoppable, approach_following, every following envelope
  for (const envelope of [undefined, "same_approach", "stop_safe", "continue_if_committed", "alternate_when_waiting"]) {
    add({ id: `c-aq2/${envelope ?? "none"}`, family: "c-aq2", source: "T3-A probe 3 (rQ probe-3a..c); test C-AQ2", mode: "approach_following", hold: 15,
      approaches: ["main", "feeder", "ramp"], zone: envelope ? { approach_following_brake_envelope: envelope } : {},
      vehicles: [vehicle("a-main", "main", 12.5, 4), vehicle("b-feeder", "feeder", 14.6, 10), vehicle("c-ramp", "ramp", 14.2, 10)], steps: 200, contact: "none" });
  }
  for (const clearance of [6, 0.5]) {
    add({ id: `c-aq2-release/${clearance}`, family: "c-aq2", source: "test C-AQ2 release boundary", mode: "approach_following", hold: 15, zone: { outlet_clearance_m: clearance },
      vehicles: [vehicle("b-feeder", "feeder", 14.6, 10), vehicle("c-ramp", "ramp", 14.2, 10)], steps: 80, contact: "none", completes: null });
  }
  // C-AF2 (T3-B): lead on out is the step-start owner; b-feeder and c-ramp both cannot stop for it
  add({ id: "c-af2/exclusive", family: "c-af2", source: "T3-B (rQ probe-af2); test C-AF2", mode: "exclusive", hold: 15, outLength: 100,
    vehicles: [vehicle("b-feeder", "feeder", 14.6, 10), vehicle("c-ramp", "ramp", 14.2, 10), ["lead", "out", 6 + HALF_M, 8]], steps: 120, contact: "none", completes: null });
  // C-OR2 (round 3): the merge owner's predicted sweep; "overrun" is the contact C-CD1 exposed (b-feeder creeps across c-ramp held at its C-AQ2 seam = the convergence point).
  // No witness: at 478066b the same overlap was unreported. ANALYSIS (rule input 4): c-ramp could stop with its whole body outside b-feeder's swept path; it waits from step ~20 to 57.
  add({ id: "c-or2/stop", family: "c-or2", source: "C-OR2 ruling; test C-OR2", mode: "approach_following", hold: 15,
    vehicles: [vehicle("b-feeder", "feeder", 14.6, 10), vehicle("c-ramp", "ramp", 14.2, 10)], actions: { kind: "or2-stop" }, steps: 150, contact: "none", completes: null });
  add({ id: "c-or2/overrun", family: "c-or2", source: "C-OR2 ruling; census part 9 (C-CD1 exposed contact at 57)", mode: "approach_following", hold: 15,
    vehicles: [vehicle("b-feeder", "feeder", 14.6, 10), vehicle("c-ramp", "ramp", 14.2, 10)], actions: { kind: "or2-go" }, steps: 90, contact: "none", completes: null, basis: "analysis" });
  // C-ON2 fixtures (exclusive, 30 steps, b-feeder held): the 14 m pair (contact-free since C-AQ6) and the unavoidable 5 m pair (exogenous)
  add({ id: "c-on2/avoidable", family: "c-on2", source: "census part 4/7 (C-ON2); test C-ON2", mode: "exclusive", hold: 14,
    vehicles: [vehicle("b-feeder", "feeder", 29.99, 0), vehicle("c-ramp", "ramp", 15.9, 10)], actions: cap("b-feeder", 30), steps: 30, contact: "none", completes: null });
  add({ id: "c-on2/unavoidable", family: "c-on2", source: "census part 4 (C-ON2); test C-ON2", mode: "exclusive", hold: 5,
    vehicles: [vehicle("b-feeder", "feeder", 29.99, 0), vehicle("c-ramp", "ramp", 24.9, 10)], actions: cap("b-feeder", 30), steps: 30, contact: "exogenous-only", completes: null,
    basis: "analysis: about 4.8 m to the contact, 12.5 m needed at step 0" });
  // C-AQ6b (round 8, review I1): a platoon follower behind the priority body
  add({ id: "c-aq6b/approach_following", family: "c-aq6b", source: "review I1 (round 7); test C-AQ6b", mode: "approach_following", hold: 15,
    vehicles: [vehicle("b-feeder", "feeder", 29.6, 5), vehicle("b2", "feeder", 22, 8), vehicle("c-ramp", "ramp", 14.9, 10)], steps: 300, contact: "none" });
  for (const mode of ["exclusive", "predictive_zipper"]) {
    add({ id: `c-aq6b/${mode}`, family: "c-aq6b", source: "census part 8 (C-AQ6b); test C-AQ6b", mode, hold: 12,
      vehicles: [vehicle("b-feeder", "feeder", 29.6, 5), vehicle("b2", "feeder", 17.6, 8), vehicle("c-ramp", "ramp", 15, 10)], steps: 300, contact: "none" });
  }
  // C-AQ6c (round 9): the reviewer's 10 two-car scenes that 67cb9c5's brake made contact (all contact-free at f27800d)
  for (const [mode, hold, off, bFront, bSpeed] of [["exclusive", 8, 3, 22, 1.5], ["approach_following", 8, 3, 22, 1.5], ["exclusive", 8, 3, 22, 3], ["exclusive", 10, 3, 22, 1.5],
    ["approach_following", 10, 3, 22, 1.5], ["exclusive", 10, 3, 28.5, 3], ["exclusive", 12, 0.1, 22, 1.5], ["approach_following", 12, 0.1, 22, 1.5], ["exclusive", 12, 1, 22, 1.5],
    ["approach_following", 12, 1, 22, 1.5]]) {
    add({ id: `c-aq6c/${mode}/H${hold}/off${off}/bf${bFront}@${bSpeed}`, family: "c-aq6c", source: "review C1 of 67cb9c5 (rQ scan8); census part 9; test C-AQ6c", mode, hold,
      vehicles: [vehicle("b-feeder", "feeder", bFront, bSpeed), vehicle("c-ramp", "ramp", round2(30 - hold - off), 10)], steps: 200, contact: "none" });
  }
  // the 5 grid scenes relabelled model at C-AQ6c (a held body at its seam touches the turning taker in every version): ANALYSIS, rule input 4
  for (const [mode, hold, off, bFront, bSpeed] of [["exclusive", 8, 1, 25, 1.5], ["approach_following", 8, 1, 25, 1.5], ["exclusive", 8, 3, 25, 0.5],
    ["approach_following", 8, 3, 25, 0.5], ["approach_following", 10, 1, 22, 3]]) {
    add({ id: `seam-hold/${mode}/H${hold}/off${off}/bf${bFront}@${bSpeed}`, family: "seam-hold", source: "census part 9 (C-AQ6c: 5 relabelled scenes); C-AQ7 question 4", mode, hold,
      vehicles: [vehicle("b-feeder", "feeder", bFront, bSpeed), vehicle("c-ramp", "ramp", round2(30 - hold - off), 10)], steps: 200, contact: "none", basis: "analysis" });
  }
  // review I3 (round 7): two overrunners on one tick
  add({ id: "i3/exclusive", family: "i3", source: "review I3 (round 7); test todo I3 exclusive", mode: "exclusive", hold: 15,
    vehicles: [vehicle("b-feeder", "feeder", 28, 10), vehicle("b2", "feeder", 14.8, 10), vehicle("c-ramp", "ramp", 14.9, 10)], steps: 300, contact: "exogenous-only", basis: "no witness" });
  add({ id: "i3/approach_following", family: "i3", source: "review I3 (round 7); census part 8 T3 (a); test todo I3 approach_following", mode: "approach_following", hold: 15,
    vehicles: [vehicle("b-feeder", "feeder", 29.6, 5), vehicle("b2", "feeder", 14.6, 8), vehicle("c-ramp", "ramp", 14.9, 10)], steps: 300, contact: "none" });
  // review M3: the approach_following gap band's wait reason
  add({ id: "m3/approach_following", family: "m3", source: "review M3 (round 7); test todo M3", mode: "approach_following", hold: 14,
    vehicles: [vehicle("b-feeder", "feeder", 29.99, 0), vehicle("c-ramp", "ramp", 15.9, 10)], actions: cap("b-feeder", 40), steps: 60, contact: "none", completes: null });
  // the C-AQ7 experiment's regressions (census part 9): contact-free at 801c08a, model contacts under the WIP (exclusive/zipper, b-feeder 28 at 10, b2 16 at 10)
  for (const mode of ["exclusive", "predictive_zipper"]) for (const [hold, off] of [[12, 1], [10, 3], [12, 0.1]]) {
    const cf = round2(30 - hold - off), key = `platoon:${mode} H=${hold} bf=28/10 b2=16/10 cf=${cf}`;
    add({ id: `c-aq7-regress/${mode}/H${hold}/cf${cf}`, family: "c-aq7-regress", source: "census part 9 (C-AQ7 not committed)", mode, hold,
      vehicles: [vehicle("b-feeder", "feeder", 28, 10), vehicle("b2", "feeder", 16, 10), vehicle("c-ramp", "ramp", cf, 10)], steps: 300, ...expectationOf(key) });
  }
  // ---- C-MZ1 rev-1 review additions (ledger "C-MZ1 design 0d0c863 reviewed"); expectations from the oracle where no witness is known (applyOracle) ----
  // round-7 three-car exclusive scenes: two vehicles that cannot stop on one approach plus a platoon follower
  // (the second scene with hold 15 is no restorable state: restoreFlow refuses b-feeder and b2 inside one zone's regions, so it is played at hold 8 in exclusive, where b2 is 0.5 m
  // before the hold line, and at hold 15 in approach_following, where the platoon may share the region)
  for (const [mode, hold, bf, b2, cf] of [["exclusive", 15, [29.6, 5], [14.6, 8], [14.9, 10]], ["exclusive", 8, [29.9, 2], [21.5, 6], [14.95, 10]],
    ["approach_following", 15, [29.9, 2], [21.5, 6], [14.95, 10]]]) {
    add({ id: `r7-three/${mode}/H${hold}/bf${bf.join("@")}/b2${b2.join("@")}/cf${cf.join("@")}`, family: "r7-three", source: "C-MZ1 rev-1 review (round-7 three-car exclusive)",
      mode, hold, vehicles: [vehicle("b-feeder", "feeder", ...bf), vehicle("b2", "feeder", ...b2), vehicle("c-ramp", "ramp", ...cf)], steps: 300,
      contact: "exogenous-only", completes: null, basis: "no witness" });
  }
  // round-8 review I1 (the platoon follower behind the priority body), with the unreported-overlap expectation explicit (`unreported: "none"`, the C-CD1 completeness check)
  for (const [b2Front, b2Speed] of [[22, 8], [22, 5], [21, 10], [20, 8]]) { // (b2 24 m at 8 m/s rear-ends b-feeder without c-ramp: no scene)
    add({ id: `r8-i1/approach_following/b2${b2Front}@${b2Speed}`, family: "r8-i1", source: "review I1 (round 7, C-AQ6b); C-MZ1 rev-1 review", mode: "approach_following", hold: 15,
      vehicles: [vehicle("b-feeder", "feeder", 29.6, 5), vehicle("b2", "feeder", b2Front, b2Speed), vehicle("c-ramp", "ramp", 14.9, 10)], steps: 300,
      contact: "exogenous-only", completes: null, basis: "no witness", unreported: "none" });
  }
  // round-8 C1: the 19 grid scenes 67cb9c5's brake turned into contacts (rQ scan8.tsv, r7 contact-free, r8 contact); c-aq6c holds 10 of them, these are the other 9
  for (const [mode, hold, off, bFront, bSpeed] of [["approach_following", 10, 0.1, 22, 3], ["exclusive", 10, 0.1, 22, 3], ["exclusive", 10, 1, 22, 3],
    ["approach_following", 10, 1, 25, 0.5], ["exclusive", 10, 1, 25, 0.5], ["approach_following", 8, 0.1, 25, 1.5], ["exclusive", 8, 0.1, 25, 1.5],
    ["approach_following", 8, 1, 22, 3], ["exclusive", 8, 1, 22, 3]]) {
    add({ id: `r8-c1/${mode}/H${hold}/off${off}/bf${bFront}@${bSpeed}`, family: "r8-c1", source: "review C1 of 67cb9c5 (rQ scan8.tsv); C-MZ1 rev-1 review", mode, hold,
      vehicles: [vehicle("b-feeder", "feeder", bFront, bSpeed), vehicle("c-ramp", "ramp", round2(30 - hold - off), 10)], steps: 200,
      ...expectationOf(`grid:${mode} H=${hold} off=${off} bf=${bFront}@${bSpeed}`) });
  }
  // more than 8 vehicles in one region (spec H4 / Q2): 120 m approaches, every vehicle able to stop at step 0 (no exogenous onset, so any contact is model)
  for (const mode of MODES) {
    add({ id: `many/${mode}/5+5@10`, family: "many", source: "C-MZ1 rev-1 review (more than 8 vehicles)", mode, hold: 15, approachLength: 120, outLength: 120,
      vehicles: [...[110, 95, 80, 65, 50].map((front, index) => vehicle(`b${index}`, "feeder", front, 10)), ...[104, 89, 74, 59, 44].map((front, index) => vehicle(`c${index}`, "ramp", front, 10))],
      steps: 600, contact: "exogenous-only", completes: null, basis: "no witness" });
    add({ id: `many/${mode}/6+4@8`, family: "many", source: "C-MZ1 rev-1 review (more than 8 vehicles)", mode, hold: 15, approachLength: 120, outLength: 120,
      vehicles: [...[112, 100, 88, 76, 64, 52].map((front, index) => vehicle(`b${index}`, "feeder", front, 8)), ...[103, 91, 79, 67].map((front, index) => vehicle(`c${index}`, "ramp", front, 8))],
      steps: 600, contact: "exogenous-only", completes: null, basis: "no witness" });
  }
  // cross-region shared vehicles (spec 5.7 composition rule): two merges in series; e-out1 is in the first region's target and the second region's approach at once
  for (const mode of MODES) for (const [name, hold, b, c, d, e] of [["loose", 10, [20, 8], [18, 8], [20, 8], [8, 6]], ["tight", 10, [21, 10], [17, 10], [16, 10], [10, 8]]]) {
    // (tight: b-feeder cannot stop before its seam at step 0 and is inside its region, c-ramp just can; both cars of a hold-5 variant could not stop and were outside the
    // region, so their contact is unavoidable from the restore yet counted as a model line overrun: a scene-construction artefact, not used)
    add({ id: `cross/${mode}/${name}`, family: "cross", source: "C-MZ1 rev-1 review (cross-region shared vehicles)", mode, hold, layout: "double",
      approaches: ["feeder", "ramp"], vehicles: [vehicle("b-feeder", "feeder", ...b), vehicle("c-ramp", "ramp", ...c), vehicle("d-ramp2", "ramp2", ...d), vehicle("e-out1", "out1", ...e)],
      steps: 300, contact: "exogenous-only", completes: null, basis: "no witness" });
  }
  // restored committed pair (found while building "cross"): both cars cannot stop before their seams at step 0 and are outside the hold-5 regions, so neither overruns at the
  // restore; the onset of their later overrun and contact is the question (table 4.8: the restored state is exogenous)
  for (const mode of MODES) {
    add({ id: `restore-committed/${mode}`, family: "restore-committed", source: "C-MZ1 rev 2 (found building the cross family)", mode, hold: 5,
      vehicles: [vehicle("b-feeder", "feeder", 24, 10), vehicle("c-ramp", "ramp", 22, 10)], steps: 200, contact: "exogenous-only", completes: null, basis: "no witness" });
  }
  // spec rev 4 (review of rev 3, I1): a restored state that breaks "committed bodies are a FIFO prefix" (Lemma 3 of rev 3). b-lead (front 25 m at 4 m/s, 2.685 m before
  // sigma = seam - 2.315) can stop before sigma at capability, so it is not committed; its follower b-follow (front 16 m at 10 m/s, 11.685 m before sigma, 4.37 m behind
  // b-lead's rear) cannot, so it is. The arbiter must close the prefix (m_a = index of the last committed body + 1, spec 5.4) and enumerate b-lead's action with b-follow's;
  // a plan that lets b-lead yield to c-ramp puts the committed b-follow into b-lead's rear. The oracle decides the expectation
  for (const mode of MODES) {
    add({ id: `prefix-break/${mode}`, family: "prefix-break", source: "C-MZ1 rev-3 review I1 (Lemma 3 after a restore)", mode, hold: 10,
      vehicles: [vehicle("b-lead", "feeder", 25, 4), vehicle("b-follow", "feeder", 16, 10), vehicle("c-ramp", "ramp", 18, 8)], steps: 200, contact: "exogenous-only",
      completes: null, basis: "no witness" });
  }
  // shared-zone throughput: 6 + 6 vehicles at 20 m headway on 200 m approaches; every vehicle completes and the last one no later than the baseline bound (`throughput`)
  for (const mode of MODES) {
    add({ id: `throughput/${mode}/6+6@10`, family: "throughput", source: "C-MZ1 rev-1 review (shared-zone throughput)", mode, hold: 15, approachLength: 200, outLength: 100,
      vehicles: [...[190, 170, 150, 130, 110, 90].map((front, index) => vehicle(`b${index}`, "feeder", front, 10)),
        ...[180, 160, 140, 120, 100, 80].map((front, index) => vehicle(`c${index}`, "ramp", front, 10))],
      steps: 800, contact: "exogenous-only", completes: null, basis: "no witness", throughput: THROUGHPUT[mode] });
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Grid families (tier "full"), in the scans' generation order so the witness strings line up.
const GRID_KEYS = new Map();
function gridScenes() {
  const rows = [];
  let index = 0;
  for (const hold of [8, 10, 12, 15]) for (const off of [0.1, 1, 3]) for (const bFront of [22, 25, 27, 28.5]) for (const bSpeed of [0.5, 1.5, 3]) for (const mode of ["exclusive", "approach_following"]) {
    const key = `grid:${mode} H=${hold} off=${off} bf=${bFront}@${bSpeed}`;
    GRID_KEYS.set(key, WITNESS.grid[index]);
    rows.push(scene({ id: key, family: "grid288", source: "reviewer's two-car grid (rQ scan8.sh; FQ grid8.mjs)", mode, hold, witness: WITNESS.grid[index++],
      vehicles: [vehicle("b-feeder", "feeder", bFront, bSpeed), vehicle("c-ramp", "ramp", round2(30 - hold - off), 10)], steps: 200, ...expectationOf(key) }));
  }
  return rows;
}
function platoonScenes() {
  const rows = [];
  let index = 0;
  for (const mode of ["approach_following", "exclusive", "predictive_zipper"]) for (const hold of [8, 10, 12, 15]) for (const [bFront, bSpeed, until] of [[29.6, 5, 0], [28, 10, 0], [29.99, 0, 40], [25, 0, 40]])
    for (const gap of [6, 8, 12]) for (const b2Speed of [5, 8, 10]) for (const off of [0.1, 1, 3]) {
      const b2Front = bFront - gap, cf = 30 - hold - off;
      if (mode !== "approach_following" && b2Front > 30 - hold - 0.05) continue;
      const key = `platoon:${mode} H=${hold} bf=${bFront}/${bSpeed} b2=${b2Front}/${b2Speed} cf=${cf}`;
      const witness = WITNESS.platoon[index++];
      if (witness === "x") continue; // the b-feeder + b2 baseline already fails (the scan's BASEBAD)
      rows.push(scene({ id: key, family: "platoon774", source: "fixer platoon scan (FQ platoon.mjs; census part 8/9)", mode, hold, witness,
        vehicles: [vehicle("b-feeder", "feeder", bFront, bSpeed), vehicle("b2", "feeder", b2Front, b2Speed), vehicle("c-ramp", "ramp", cf, 10)],
        actions: until ? cap("b-feeder", until) : null, steps: 300, ...expectationOf(key) }));
    }
  if (index !== WITNESS.platoon.length) throw new Error(`platoon witness length ${WITNESS.platoon.length}, generated ${index}`);
  return rows;
}
function gapScenes() {
  const rows = [];
  let index = 0;
  for (const mode of ["exclusive", "predictive_zipper", "approach_following"]) for (const bFront of [29.99, 25]) for (let hold = 5; hold <= 15; hold++)
    for (const off of [0.1, 0.4, 0.7, 1.0, 1.3, 1.6, 2.0, 2.5, 3.0, 4.0, 5.0]) {
      const cf = round2(30 - hold - off), key = `gap:${mode} bf=${bFront} H=${hold} cf=${cf}`;
      rows.push(scene({ id: key, family: "gapband726", source: "fixer gap-band scan (FQ scan6.sh/q5.mjs; census part 7)", mode, hold, witness: WITNESS.gap[index++],
        vehicles: [vehicle("b-feeder", "feeder", bFront, 0), vehicle("c-ramp", "ramp", cf, 10)], actions: cap("b-feeder", 30), steps: 30, completes: null,
        contact: WITNESS.gap[index - 1] === "0" ? "exogenous-only" : "none", basis: WITNESS.gap[index - 1] === "0" ? "no witness" : "witness" }));
    }
  if (index !== WITNESS.gap.length) throw new Error(`gap witness length ${WITNESS.gap.length}, generated ${index}`);
  return rows;
}

// round 6 (rQ scan6.sh): c-ramp at 6 m/s 0.1 m or 1 m before hold lines of 6-14 m, b-feeder at rest at 29.99 m or 24 m, released at 0, 40 or never. The scan's outputs predate
// C-CD1 (an overlap could go unreported), so they are no witness; expectations come from the oracle only.
function round6Scenes() {
  const rows = [];
  for (const hold of [6, 8, 10, 12, 14]) for (const off of [0.1, 1]) for (const bFront of [29.99, 24]) for (const release of [0, 40, "never"]) for (const mode of MODES) {
    const cf = round2(30 - hold - off);
    rows.push(scene({ id: `r6:${mode} H=${hold} off=${off} bf=${bFront} rel=${release}`, family: "r6-cramp6", source: "round-6 review scan (rQ scan6.sh); C-MZ1 rev-1 review", mode, hold,
      vehicles: [vehicle("b-feeder", "feeder", bFront, 0), vehicle("c-ramp", "ramp", cf, 6)], actions: release === 0 ? null : cap("b-feeder", release === "never" ? Infinity : release),
      steps: release === "never" ? 120 : 260, contact: "exogenous-only", completes: null, basis: "no witness" }));
  }
  return rows;
}

/**
 * The oracle's expectation (spec rev 4, section 12.5), bound to the scene id (ORACLE_RESULTS, generated by `node research/corridor-merge-oracle.mjs --emit`; a scene without an
 * entry throws). Three searches: F (the rev-2 family: 23 yield controls, LEAD timing, stand-offs), A (the arbiter's action family with its own choices: Y at sigma when
 * reachable, else Y_B; release on the predecessor set) and A_mu (A whose members also keep the tier-2 margin mu between bodies on different lanes).
 *  - A scene with no witness that F or A finds contact-free is held to "none" (basis "oracle"); a scene for which F or A found a completing member must complete (steps >= 150;
 *    a shorter scene is not assessed). "n" and "u" change nothing ("exogenous-only" stays). The oracle never weakens a row.
 *  - `realised` labels each expectation with the minimal control family that realises it:
 *      contact "none": "A_mu" (a passing plan of A that keeps the margin), "A" (a passing plan of A, inside the margin: tier 3 territory for the arbiter), "A-B" (A only by
 *      bodies held for good: a stand-off, tier 3's B), "F" (a passing plan of F only: the K1 list), "witness" / "analysis" (neither family);
 *      completes: "A_mu", "A", "F" (F only: the K1 list), "witness".
 */
function applyOracle(row) {
  const entry = ORACLE_RESULTS.get(row.id);
  if (entry === undefined) throw new Error(`oracle results have no entry for ${row.id}: regenerate them (node research/corridor-merge-oracle.mjs --emit)`);
  const [f, a, m, fKind, aKind, mKind] = entry, found = code => code === "F" || code === "f";
  const next = { ...row, oracle: { F: f, A: a, A_mu: m, kinds: fKind + aKind + mKind } };
  if ((found(f) || found(a)) && row.contact === "exogenous-only") Object.assign(next, { contact: "none", basis: `oracle (was ${row.basis})` });
  if ((f === "F" || a === "F") && row.completes !== true && row.steps >= 150) next.completes = true;
  if (f === "n" && a === "n" && row.contact === "exogenous-only") next.basis = `${row.basis}; oracle: none in F or A`;
  next.realised = {
    contact: next.contact !== "none" ? null : mKind === "p" ? "A_mu" : aKind === "p" ? "A" : fKind === "p" ? "F" : found(a) ? "A-B" : found(f) ? "F" : String(row.basis).match(/^[a-z]+/)[0],
    completes: next.completes !== true ? null : m === "F" ? "A_mu" : a === "F" ? "A" : f === "F" ? "F" : "witness",
  };
  return next;
}

// the expectation of a grid or platoon scene from its witness code (or the analysis set)
function expectationOf(key) {
  const family = key.slice(0, key.indexOf(":")), rest = key;
  let code;
  if (family === "grid") {
    if (!GRID_KEYS.size) gridScenes();
    code = GRID_KEYS.get(rest);
  } else code = platoonCode(rest);
  if (code === "2") return { contact: "none", completes: true, basis: "witness" };
  if (code === "1") return { contact: "none", completes: null, basis: "witness" };
  if (ANALYTIC_FREE.has(key)) return { contact: "none", completes: null, basis: "analysis" };
  return { contact: "exogenous-only", completes: null, basis: "no witness" };
}
let platoonIndex = null;
function platoonCode(key) {
  if (!platoonIndex) {
    platoonIndex = new Map();
    let index = 0;
    for (const mode of ["approach_following", "exclusive", "predictive_zipper"]) for (const hold of [8, 10, 12, 15]) for (const [bFront, bSpeed] of [[29.6, 5], [28, 10], [29.99, 0], [25, 0]])
      for (const gap of [6, 8, 12]) for (const b2Speed of [5, 8, 10]) for (const off of [0.1, 1, 3]) {
        const b2Front = bFront - gap;
        if (mode !== "approach_following" && b2Front > 30 - hold - 0.05) continue;
        platoonIndex.set(`platoon:${mode} H=${hold} bf=${bFront}/${bSpeed} b2=${b2Front}/${b2Speed} cf=${30 - hold - off}`, WITNESS.platoon[index++]);
      }
  }
  const code = platoonIndex.get(key);
  if (code === undefined) throw new Error(`no platoon scene ${key}`);
  return code;
}

/** The corpus: tier "core" (the named scenes) or "full" (named plus the scan grids); `raw` skips the oracle expectations. */
export function corpusScenes({ tier = "core", families, raw = false } = {}) {
  // raw: the scenes without the oracle's expectations (the oracle itself plays physics only, and must run before its results exist)
  const rows = [...namedScenes(), ...(tier === "full" ? [...gridScenes(), ...platoonScenes(), ...gapScenes(), ...round6Scenes()] : [])].map(row => raw ? row : applyOracle(row));
  if (!raw && tier === "full" && rows.length !== ORACLE_RESULTS.size) throw new Error(`oracle results cover ${ORACLE_RESULTS.size} scenes, the full tier has ${rows.length}: regenerate them`);
  return families ? rows.filter(row => families.includes(row.family)) : rows;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Runner
const frontOf = (agents, id) => { const agent = agents.find(row => row.id === id); return agent && (agent.lane_id === "out" ? 30 : 0) + agent.s_m + HALF_M; };
/** The scene's own external actions at `step` (`previous`: the sorted agents of the last frame, or null at step 0). */
export function actionsFor(spec, step, previous) {
  if (!spec) return {};
  const capTo = value => value === Infinity ? {} : { speed_caps: [{ agent_id: "b-feeder", max_speed_mps: value }] };
  if (spec.kind === "cap") return step < spec.until ? { speed_caps: [{ agent_id: spec.agent, max_speed_mps: 0 }] } : {};
  const front = previous ? frontOf(previous, "b-feeder") : 0;
  if (spec.kind === "or2-stop") return capTo(front > 29.985 ? 0 : front > 29 ? 0.15 : 1); // the C-OR2 test's "stop" actions
  if (spec.kind === "or2-go") return capTo(step < 60 ? 1 : front > 29.5 ? 0 : Infinity); // the C-OR2 test's "overrun" actions
  throw new Error(`unknown action kind ${spec.kind}`);
}

/** Plays one scene in one input order (`order`: indices into scene.vehicles). */
/** The restoreFlow rows of a scene's vehicles (`[id, lane, front, speed]`, front in lane-local metres). */
export function initialRows(row) {
  return row.vehicles.map(([id, lane_id, front, speed_mps]) => ({ id, lane_id, s_m: front - HALF_M, speed_mps, start_lane_id: lane_id, type: "car", tick: 1,
    desired_mps: 10, wait_reason: null }));
}

export function runCorpusScene(row, order = row.vehicles.map((_, index) => index)) {
  const rows = initialRows(row);
  const world = new CorridorWorld();
  const result = { frames: [], events: [], completed: [], unreported: [], pairs: 0, thrown: null };
  try {
    world.restoreFlow(corpusSceneJson(row), { tick: 1, start_lane_id: rows[0].start_lane_id, end_lane_id: row.layout === "double" ? "out2" : "out",
      active: order.map(index => rows[index]), pending: [] });
  } catch (error) {
    result.thrown = `restore: ${error.message}`;
    return finish(result);
  }
  const audit = createCorridorFootprintAudit(), touched = new Set();
  let previous = null;
  for (let step = 0; step < row.steps; step++) {
    let frame;
    try { frame = world.step(actionsFor(row.actions, step, previous)); } catch (error) { result.thrown = `${step}: ${error.message}`; break; }
    const agents = frame.observation.agents.toSorted((a, b) => a.id < b.id ? -1 : Number(a.id !== b.id));
    audit.step(frame.observation.agents);
    for (const event of frame.events) {
      if (event.type === "vehicle_contact") touched.add([event.follower_id, event.leader_id].sort().join("|"));
      if (event.type === "despawn") { result.completed.push(event.agent_id); result.lastCompletion = step; }
      result.events.push({ step, ...event });
    }
    // C-CD1 completeness (the test helper `unreported`): an overlapping pair on distinct lanes with overlapping heights and no contact event at or before this frame
    for (const [index, a] of agents.entries()) for (const b of agents.slice(index + 1)) {
      if (a.lane_id === b.lane_id || a.position_m[2] >= b.position_m[2] + (b.height_m ?? 1.5) || b.position_m[2] >= a.position_m[2] + (a.height_m ?? 1.5)) continue;
      const key = [a.id, b.id].sort().join("|");
      if (!touched.has(key) && footprintsOverlap(footprint(a), footprint(b))) result.unreported.push(`${step}:${key}`);
    }
    result.frames.push(JSON.stringify([frame.events.map(event => JSON.stringify(event)).sort(), agents]));
    previous = agents;
    if (frame.done || !agents.length) break;
  }
  result.pairs = audit.result().unique_vehicle_pairs;
  return finish(result);
}
function finish(result) {
  const contacts = result.events.filter(event => event.type === "vehicle_contact");
  return { ...result, hash: createHash("sha256").update(result.frames.join("\n")).digest("hex").slice(0, 16),
    contacts: contacts.map(event => `${event.step}:${event.follower_id}>${event.leader_id}:${event.onset ?? ""}`),
    modelContacts: contacts.filter(event => event.onset !== "exogenous").length,
    modelPhysical: physicalOverruns(result.events, "model"),
    modelLineOverruns: result.events.filter(event => /_overrun$/.test(event.type) && event.onset === "model" && !event.counts_as_collision).length };
}

// HEURISTIC (scenes of more than 4 vehicles): "every order" is a fixed sample of 8 permutations: the listed order, its reverse, the two interleavings by approach (all of one
// approach first, then the other, as listed) and 4 shuffles from a fixed linear-congruential seed. The full set (n! orders) is out of reach for 10-12 vehicles.
function orderSample(indices) {
  let seed = 12345;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const shuffle = () => { const items = [...indices]; for (let i = items.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [items[i], items[j]] = [items[j], items[i]]; } return items; };
  const half = Math.ceil(indices.length / 2);
  return [indices, indices.toReversed(), [...indices.slice(half), ...indices.slice(0, half)], [...indices.filter(i => i % 2), ...indices.filter(i => !(i % 2))],
    shuffle(), shuffle(), shuffle(), shuffle()];
}
const permutations = items => items.length <= 1 ? [items] : items.flatMap((item, index) => permutations([...items.slice(0, index), ...items.slice(index + 1)]).map(rest => [item, ...rest]));

/**
 * Evaluates one scene: plays it in the given input order and the reversed order (`orders: "pair"`), or in every permutation (`"all"`), and checks the properties.
 * Returns { row, runs, checks: { contact, modelPhysical, reported, order, completes, throws }, pass }. A check is null where it is not assessed.
 */
export function evaluateCorpusScene(row, { orders = "pair" } = {}) {
  const indices = row.vehicles.map((_, index) => index);
  const list = orders !== "all" ? [indices, indices.toReversed()] : indices.length <= 4 ? permutations(indices) : orderSample(indices);
  const runs = list.map(order => ({ order, ...runCorpusScene(row, order) }));
  const ids = row.vehicles.map(([id]) => id);
  const checks = {
    contact: row.contact === "none" ? runs.every(run => !run.contacts.length && run.pairs === 0) : runs.every(run => run.modelContacts === 0),
    modelPhysical: runs.every(run => run.modelPhysical === 0),
    reported: runs.every(run => !run.unreported.length),
    order: runs.every(run => run.frames.length === runs[0].frames.length && run.frames.every((frame, index) => frame === runs[0].frames[index])),
    completes: row.completes === true ? runs.every(run => ids.every(id => run.completed.includes(id))) : null,
    throws: runs.every(run => !run.thrown),
    throughput: row.throughput ? runs.every(run => ids.every(id => run.completed.includes(id)) && run.lastCompletion <= row.throughput) : null,
  };
  const liveness = row.completes === "g26" ? runs.every(run => ids.every(id => run.completed.includes(id))) : null;
  return { row, runs: runs.map(({ frames, events, ...rest }) => rest), checks, liveness, pass: Object.values(checks).every(value => value !== false) };
}

const CHECKS = ["contact", "modelPhysical", "reported", "order", "completes", "throws", "throughput"];
/** The table: one line per family (scenes, passing, failing per check) and the failing scenes. */
export function corpusTable(results, { verbose = false } = {}) {
  const families = new Map();
  for (const result of results) {
    const family = families.get(result.row.family) ?? families.set(result.row.family, { scenes: 0, pass: 0, fail: Object.fromEntries(CHECKS.map(check => [check, 0])), g26: 0, failing: [] })
      .get(result.row.family);
    family.scenes++;
    if (result.pass) family.pass++;
    else family.failing.push(result);
    for (const check of CHECKS) if (result.checks[check] === false) family.fail[check]++;
    if (result.liveness === false) family.g26++;
  }
  const lines = ["| family | scenes | pass | contact | model physical | unreported | order | completes | throws | throughput | G26 stand-off |", "|---|---|---|---|---|---|---|---|---|---|---|"];
  const total = { scenes: 0, pass: 0, g26: 0, fail: Object.fromEntries(CHECKS.map(check => [check, 0])) };
  for (const [name, family] of families) {
    lines.push(`| ${name} | ${family.scenes} | ${family.pass} | ${CHECKS.map(check => family.fail[check]).join(" | ")} | ${family.g26} |`);
    total.scenes += family.scenes; total.pass += family.pass; total.g26 += family.g26;
    for (const check of CHECKS) total.fail[check] += family.fail[check];
  }
  lines.push(`| **all** | ${total.scenes} | ${total.pass} | ${CHECKS.map(check => total.fail[check]).join(" | ")} | ${total.g26} |`);
  if (verbose) for (const family of families.values()) for (const result of family.failing) {
    const failed = CHECKS.filter(check => result.checks[check] === false).join(",");
    const first = result.runs[0], other = result.runs.find(run => run.hash !== first.hash);
    lines.push(`- ${result.row.id} [${result.row.contact}, ${result.row.basis}] fails ${failed}: contacts ${first.contacts.join(" ") || "-"} pairs ${first.pairs} unreported ${first.unreported.length}` +
      ` done ${first.completed.length}/${result.row.vehicles.length}${first.thrown ? ` THROW ${first.thrown}` : ""}` +
      (other ? ` | order ${other.order.join("")}: contacts ${other.contacts.join(" ") || "-"} done ${other.completed.length}${other.thrown ? ` THROW ${other.thrown}` : ""}` : ""));
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// CLI: node research/corridor-merge-corpus.mjs [--tier core|full] [--family a,b] [--orders pair|all] [--json out.json] [--verbose] [--compare a.json b.json]
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2), flag = name => { const index = args.indexOf(name); return index < 0 ? undefined : args[index + 1]; };
  const { writeFileSync, readFileSync } = await import("node:fs");
  if (args.includes("--compare")) {
    const [a, b] = [flag("--compare"), args[args.indexOf("--compare") + 2]].map(path => JSON.parse(readFileSync(path, "utf8")));
    const byId = new Map(b.results.map(row => [row.id, row]));
    let differ = 0;
    for (const row of a.results) {
      const other = byId.get(row.id);
      if (!other || JSON.stringify(row.hashes) !== JSON.stringify(other.hashes)) { differ++; console.log(`differs: ${row.id}`); }
    }
    const missing = b.results.filter(row => !a.results.some(other => other.id === row.id)).length; // a scene only in the second file differs too
    for (const row of b.results) if (!a.results.some(other => other.id === row.id)) console.log(`only in the second: ${row.id}`);
    console.log(`${a.backend} vs ${b.backend}: ${a.results.length} scenes, ${differ + missing} differ`);
    if (differ + missing) process.exitCode = 1; // review minor: a difference must fail the comparison
  } else {
    const families = flag("--family")?.split(","), orders = flag("--orders") ?? "pair";
    const rows = corpusScenes({ tier: flag("--tier") ?? "core", families });
    const started = Date.now(), results = [];
    for (const row of rows) results.push(evaluateCorpusScene(row, { orders }));
    const { longitudinalBackend } = await import("./corridor-longitudinal.mjs");
    console.log(corpusTable(results, { verbose: args.includes("--verbose") }));
    console.log(`\n${results.length} scenes, orders ${orders}, backend ${longitudinalBackend}, ${((Date.now() - started) / 1000).toFixed(1)} s`);
    const json = flag("--json");
    if (json) writeFileSync(json, JSON.stringify({ backend: longitudinalBackend, orders, results: results.map(result => ({ id: result.row.id, family: result.row.family,
      expect: { contact: result.row.contact, completes: result.row.completes, basis: result.row.basis }, checks: result.checks, liveness: result.liveness, pass: result.pass,
      hashes: result.runs.map(run => run.hash), runs: result.runs.map(run => ({ order: run.order, contacts: run.contacts, pairs: run.pairs, unreported: run.unreported.length,
        completed: run.completed, lastCompletion: run.lastCompletion, thrown: run.thrown, modelPhysical: run.modelPhysical, modelLineOverruns: run.modelLineOverruns })) })) }, null, 1));
  }
}
