// Mechanics bench locks (2026-12-05, origin/main 57a302c). Every tolerance is the one in the source as it stood that
// day; nothing was tuned. Each entry names where its tolerance is written.
//
// Check scripts: the tolerance sits in the script's own check() call at the line given. The script's sha256 is locked,
// so any edit to a script (a tolerance, a case, a label) fails the bench until this file is updated on purpose.
//
// expect: "pass" | "known-fail" (fails today; `reason` says why) | "approx" (the script prints ≈: inside its looser
//         band, not counted as a check) | "unstable" (wall-clock timing; reported, not gated).
// layer:  "native" when the code under test is a native kernel called directly; otherwise "js-only (port pending: …)"
//         naming the JS-only orchestration the result passes through. The bench always loads the native core, so the
//         kernels inside that orchestration (contact, sweep, wheel forces, crush deposition) run in C++. A js-only result
//         is the reference the C++ port must reproduce.

export const NATIVE = "native";
export const WORLD = "js-only (port pending: world step)"; // physics/world.js loop + physics/damage.js bookkeeping
export const VEHICLE = "js-only (port pending: vehicle step)"; // physics/vehicle.js brake demand, load transfer, slip
export const WORLD_VEHICLE = "js-only (port pending: world step, vehicle step)";
export const RAGDOLL = NATIVE; // native/core/ragdoll.cpp through the physics/ragdoll.js facade
export const SMOKE = "js-only (port pending: smoke)"; // physics/smoke.js, no C++ code

const row = (label, line, layer, expect = "pass", reason) => ({ label, line, layer, expect, ...(reason ? { reason } : {}) });

export const SCRIPT_LOCKS = [
  {
    script: "physics/check.mjs",
    sha256: "44542775ed8b21691722c7963dbe1e239758631a93b3acb933bffdb72d14d081",
    checks: [
      // Studio PhysicsWorld against the research ImpactWorld: exact = Δv < 0.02 m/s, Δr < 0.01 rad/s, Δpos < 0.05 m
      // (check.mjs:29); the "≈" band is 0.3 m/s, 0.15 rad/s, 0.3 m (:32).
      row("rear-end a", 34, WORLD), row("rear-end b", 34, WORLD), row("rear-end contacts", 39, WORLD),
      row("offset a", 32, WORLD, "approx"), row("offset b", 32, WORLD, "approx"), row("offset contacts", 39, WORLD),
      row("barrier a", 34, WORLD), row("barrier wall", 34, WORLD), row("barrier contacts", 39, WORLD),
      row("overpass a", 34, WORLD), row("overpass b", 34, WORLD), row("overpass contacts", 39, WORLD),
      row("dry 100→0 km/h braking (ABS)", 61, VEHICLE), // ideal < d < 1.25·ideal
      row("dry locked wheels brake longer", 64, VEHICLE),
      row("wet 100→0 km/h (20 mm/h rain) longer than dry", 67, VEHICLE), // > 1.25·dry
      row("ice 50→0 km/h", 69, VEHICLE), // > 50 m
      row("dry skidpad lateral limit", 85, VEHICLE), // 0.75–1.05 g
      row("wet skidpad lower than dry", 87, VEHICLE),
      row("step steer yaw-rate gain", 102, VEHICLE), // within 15 % of linear, peak < 1.4·linear
      row("near-limit steady steer stays bounded", 120, VEHICLE), // < 1.05 g
      row("braking in a turn stays bounded", 123, VEHICLE),
      row("locked front wheels: steering has no yaw authority", 126, VEHICLE), // |yaw| < 0.01 rad
      row("post-crash slide comes to rest", 136, WORLD), // speed < 0.3 m/s, |r| < 0.05 rad/s
      row("2000 vehicles per 0.1 s step", 151, WORLD, "unstable",
        "wall-clock budget < 100 ms/step; 100.7 ms on one core at nice 19 under thermal-run on 2026-12-05. Host speed, not physics"),
    ],
  },
  {
    script: "physics/faults-check.mjs",
    sha256: "9501759bf2b556e8b779d426238a9f72f4cc0519c400f970acfecb2af13c9310",
    checks: [
      row("deflation: no-fault run stays straight", 72, VEHICLE),
      row("deflation: while cruising the car yaws toward the flat (left) side", 74, VEHICLE),
      row("deflation: stopping distance not shorter", 79, VEHICLE),
      row("deflation: one vehicle_fault event, reported at injection time", 80, VEHICLE),
      row("brake failure: stopping distance much longer", 89, VEHICLE),
      row("brake failure: stays straight (symmetric)", 90, VEHICLE),
      row("brake failure: part reported failed", 91, VEHICLE),
      row("one-sided brake: pulls toward the working (left) side", 98, VEHICLE),
      row("steer limit: lane change offset reduced", 107, VEHICLE),
      row("steer stuck: wheel frozen at its angle, car keeps turning", 112, VEHICLE),
      row("side impact alone deflates the struck wheel", 158, WORLD),
      row("same id: one record carries both sources", 160, WORLD),
      row("same id: the crash is reported as its own event under that id", 161, WORLD),
      row("merge keeps the worse value: crash deeper than the leak", 163, WORLD),
      row("merge keeps the worse value: leak deeper than the crash", 165, WORLD),
      row("a leak scheduled later does not delay the crash damage", 166, WORLD),
      row("telemetry loss: rear-right state unknown, wheel row hidden", 168, WORLD),
      row("telemetry loss: bit-identical motion", 182, VEHICLE),
      row("telemetry loss on a brake circuit hides that brake state only", 191, WORLD),
      row("a wheel id the vehicle does not have is rejected", 201, VEHICLE),
      row("a negative steering cap is clamped to 0, not a self-steering wheel", 203, VEHICLE),
      row("a negative rate scale is clamped", 209, VEHICLE),
    ],
  },
  {
    script: "physics/structure-check.mjs",
    sha256: "76b7d8f73523d0b031e645a1adffb266514a69d2dae83b0d4e6754f2b594a669",
    checks: [
      row("station crush equals the zone crush for one full-width impact", 60, WORLD),
      row("up to 1° off the wall: still a full-width hit (uniform crush within 5 %, no corner spin)", 64, WORLD),
      row("offset crush is local: struck 40 % crushed, the rest intact", 121, WORLD),
      row("a second contact on the crushed part comes later by crush / speed", 123, WORLD),
      row("a second contact on the intact part is unchanged", 125, WORLD),
      row("body_bounds_m keeps the envelope (intact corner still at full length)", 127, WORLD),
      row("front pole dent delays a second contact at the dent by crush / speed", 158, WORLD),
      row("front pole dent leaves the envelope at full size", 160, WORLD),
      row("door pole dent delays a second contact at the dent by crush / speed", 158, WORLD),
      row("door pole dent leaves the envelope at full size", 160, WORLD),
      // Direct calls to depositCrush / crushedOutline / splitWheel: native kernels (damage.cpp, crush_outline.cpp,
      // components.cpp) behind thin JS wrappers.
      row("random dents: consistent stations, convex pieces, pieces cover the crushed region (no missing material)", 233, NATIVE),
      row("random dents: pieces add no material beyond the crushed region (bounded merge: within 2 cm)", 234, NATIVE),
      row("opposite-face hits keep each face's stations and crush aligned", 243, NATIVE),
      row("a wall squarely on both shoulders of a notch does not spin the car", 257, WORLD),
      row("a deep notch stays open however many other dents there are", 278, WORLD),
      row("narrow bodies: a side crush past the centreline is applied", 308, WORLD),
      row("crushed from both sides past the centre, the middle is gone; a body crushed through keeps a 1 cm residual (not the undamaged rectangle)", 309, WORLD),
      row("a face stepped by a shallow dent still takes a full-width hit (no spin, both halves crushed)", 329, WORLD),
      row("overlap at a seam between pieces pushes out of the real face", 344, WORLD),
      row("body_bounds_m front = half length − crush (body frame, rotated pose)", 360, WORLD),
      row("frontal parts: radar, lamps and radiator failed, powertrain hit; rear and doors intact", 363, WORLD),
      row("the struck front-left wheel is torn off as a loose body", 415, WORLD),
      row("mass is transferred, not duplicated", 417, WORLD),
      row("the wheel record is detached and keeps the tyre fault id", 420, WORLD),
      row("suspension failed, steering limited, front door hit, rear right intact", 422, WORLD),
      row("the loose wheel moves and later settles; settled rows have zero velocity", 424, WORLD),
      row("the loose wheel hits the parked car (secondary contact, damage on the parked car)", 426, WORLD),
      row("vehicle observation leaves the loose wheel out", 428, WORLD),
      row("a settled wheel struck again reports moving with its new velocity", 439, WORLD),
      row("under wheel telemetry loss a torn-off wheel still reads detached", 454, WORLD),
      row("…and its wheel telemetry stays hidden", 457, WORLD),
      row("a struck pedestrian has no vehicle part records", 467, WORLD),
      row("pedestrian contact: the pedestrian's damage entry is null, the car's is reported; no crush record on the pedestrian", 472, WORLD),
      row("the split conserves mass, linear and angular momentum and kinetic energy, and keeps the yaw rate", 510, NATIVE),
      row("in the world the split changes no total momentum in the detaching step", 531, WORLD),
    ],
  },
  {
    script: "physics/ragdoll-check.mjs",
    sha256: "270b44549cb819cabbfd7fee42498c99c1a704deaf818222d08acf4b850bbd4b",
    checks: [
      // η in (0.7, 0.95), throw inside the Searle bounds at μ = 0.6, rising with speed (ragdoll-check.mjs:34).
      ...[20, 30, 40, 50, 60].map(kmh => row(`car ${kmh} km/h`, 34, RAGDOLL)),
      row("car 40 km/h head strikes the windscreen region", 44, RAGDOLL), // WAD 1.7–2.2 m, 0.09–0.17 s
      row("suv 40 km/h head strikes the bonnet (high leading edge)", 49, RAGDOLL), // WAD 1.3–1.9 m
      row("van 40 km/h head strikes the bonnet (high leading edge)", 49, RAGDOLL),
      row("truck 40 km/h projects the body forward", 54, RAGDOLL), // η 0.95–1.12
      row("every case comes to rest within 8 s", 62, RAGDOLL),
      row("every body ends lying on the road (bounds height ≤ 0.6 m)", 64, RAGDOLL),
      row("no body leaves faster than 1.15 × the impact speed", 66, RAGDOLL),
      row("deterministic: identical inputs give identical poses", 68, RAGDOLL),
      row("falling body never gains energy (> 1 J per substep) and comes to rest", 87, RAGDOLL),
      row("rest position does not depend on how the caller steps time", 98, RAGDOLL), // spread < 0.02 m
      row("a pedestrian 10 m beside the vehicle path is not struck", 100, RAGDOLL),
      row("standing body is as tall as height_m", 102, RAGDOLL), // within 5 mm
      row("head contact speed is the approach speed, not the residual after correction", 104, RAGDOLL), // 0.6–1.4·v
      row("flat-front head strike is recorded", 107, RAGDOLL),
      row("soot rate of a 4 MW fire", 116, SMOKE), // 12.8 ± 0.01 g/s
      row("dense near the vehicle, thinning downwind", 117, SMOKE),
      row("at most four smoke boxes active at a time", 120, SMOKE),
      row("volumes pass the core weather validation", 123, SMOKE),
      row("no smoke upwind or far to the side", 125, SMOKE),
      row("light wind (0.5 m/s): smoke rises above eye height", 130, SMOKE),
      row("3 m/s: eye-height smoke beside the wreck, lifted 15 m downwind; 10 m/s: still on the road there", 135, SMOKE),
      row("pedestrian impact accepted by the core and settles", 144, RAGDOLL),
      row("sidecar carries the body segments of every reported tick", 146, RAGDOLL),
      row("contact lies inside its target step at 5–90 km/h, all fronts", 156, RAGDOLL),
      row("smoke attenuates the driver's view of the wreck", 159, SMOKE),
      row("smoke suppresses lidar returns from the wreck", 161, SMOKE),
    ],
  },
];

// Rows marked "retired": the Δv max(1 km/h, 10 %) limit was retired 2026-12-22 (docs/evaluation-policy.md); the error is
// still computed and reported, never counted as a pass or a failure.
// Field cases (physics/bench/field-cases.mjs computes them). Development rows only; the spent holdouts are listed in
// physics/bench/README.md and are never run here.
export const FIELD_LOCKS = [
  // NCAP frontal crush, 11 car tests (physics/crush-calibration.mjs:22-35). Tolerance from physics/crush-fit.test.mjs:
  // the leave-one-out log-RMS of model/measured average crush must not exceed the legacy pair's (:32), and neither
  // may the shipped pair's in-sample log-RMS (:34). No holdout partition exists for these tests.
  row("ncap: leave-one-out log-RMS ≤ legacy log-RMS", "physics/crush-fit.test.mjs:32", WORLD),
  row("ncap: shipped in-sample log-RMS ≤ legacy log-RMS", "physics/crush-fit.test.mjs:34", WORLD),
  // ESV-285 OW3759 (development): target Δv at e = 0.15, equal masses, within max(1 km/h, 10 % of measured)
  // (research/engine-field-rear-impact.mjs:25; docs/engine-field-validation-results.md:718).
  row("esv OW3759: target Δv within max(1 km/h, 10 %)", "research/engine-field-rear-impact.mjs:25", WORLD, "retired"),
  // NHTSA VEHDB 8550 (development): rigid impulse at e = 0.15, per-vehicle Δv within max(1 km/h, 10 %)
  // (research/engine-field-nhtsa-rear.mjs scoreBins, threshold max(1, 0.36·Δv[m/s]) km/h).
  row("nhtsa 8550 striker: Δv within max(1 km/h, 10 %)", "research/engine-field-nhtsa-rear.mjs:92", WORLD, "retired"),
  row("nhtsa 8550 target: Δv within max(1 km/h, 10 %)", "research/engine-field-nhtsa-rear.mjs:92", WORLD, "retired"),
  // NHTSA DOT HS 808 874 braking, 100 km/h, ABS on, wet reference μ 0.66: stopping distance inside the figure 3.1
  // observed range 47–71 m (docs/engine-field-validation-results.md:712). The dry range is not written down in the repo,
  // so dry distances are reported only.
  ...["Neon", "Taurus", "Town Car"].flatMap(vehicle => [
    row(`braking ${vehicle} wet regulated ABS: 47–71 m`, "docs/engine-field-validation-results.md:712", WORLD_VEHICLE),
    row(`braking ${vehicle} wet legacy ABS: 47–71 m`, "docs/engine-field-validation-results.md:712", WORLD_VEHICLE, "known-fail",
      "the default (legacy) ABS lowers tyre friction when demand exceeds it: 77.1–77.7 m on 2026-12-05 (the doc table at :708 says 76.9–77.6 m; the small drift was not investigated); only the explicit regulated mode (62.2–62.7 m) reaches the range"),
  ]),
];

export const BRAKING_WET_RANGE_M = [47, 71];
