// v1 matrix cell plumbing (G32 v0.3 Task 9a). A matrix cell is one demonstration scenario on a straight two-lane road (the
// geometry of research/g32/v1-probe.mjs, which is where every number below comes from unless a note says it is assumed). It is
// C++-only: it uses boundary fields the JS CorridorWorld rejects (`accelerations`, overlapping `physics.moving` poses). The ego
// is one of the cell's vehicles (id "ego"); the other vehicles are the cell's traffic. Events are either scheduled boundary
// input (`inputs`, in world ticks) or the ego's own scripted action (`eventScript`, played by the B-EVENT policy).
// The cells are fixed: the master seed changes nothing in the OFF group (no demand, no sampled reaction), so `fixedSeed` is true
// and the bench runs one seed per cell.
import { createHash } from "node:crypto";

import { canonicalJson } from "../../../studio/lab/provenance.mjs";
import { excursionAccel, excursionProfile, excursionVelocity, movingRow, twoLaneScenario } from "../../../research/g32/scripted-actor.mjs";

export const STEP_NS = 100_000_000;
export const DT_S = 0.1;
export const LANE_W_M = 3.5;
export const ROAD_M = 900;
export const CAR_LENGTH_M = 4.63;
export const EGO_ID = "ego";
const LIMITS = Object.freeze({ egoBlockedS: 180, entryCapTicks: 600 });
const PROBE_FILE = "research/g32/v1-probe.mjs";
const PROBE_DOC = "docs/superpowers/research/2026-12-07-v03-matrix-probe.md";

const sha256Hex = text => createHash("sha256").update(text).digest("hex");
export const laneY = lane => (lane === "adjacent" ? LANE_W_M : 0);

// The ON group (Task 9c): the same fixture with closed_loop.interaction enabled (native/core/world/README.md "AV interaction", plan
// section 4). `reaction`, `jerk`, `intrusion` and `sidestep` are on for every A cell; `lateral` stays off (an A cell sends no
// lateral target; B cells that do turn it on with `on.flags`). The parameters are the core's unfitted priors (the defaults), so a
// cell lists none of them; the master seed is the trait seed (`params.seed`), so the traits differ by seed and the same seed
// reproduces them. `on.decelOverride` maps a role to a braking capability for the scripted braking car only (E3, L3, S3).
export const ON_FLAGS = Object.freeze({ lateral: false, reaction: true, jerk: true, intrusion: true, sidestep: true });
export const INTERACTION_VERSION = "g32-v1";
export const SCRIPTED_BRAKE_MPS2 = 6.0;
export const INTERACTION_GROUPS = Object.freeze(["off", "on"]);

// interactionBlock(template, seed) -> the `closed_loop.interaction` object of the ON group for one template and master seed.
export function interactionBlock(template, seed) {
  const { flags = {}, params = {}, decelOverride = {} } = template.on ?? {};
  const overrides = Object.fromEntries(Object.entries(decelOverride).map(([role, value]) => {
    const id = template.roles[role];
    if (typeof id !== "string") throw new Error(`${template.id}: on.decelOverride names role ${role}, which is not an agent id`);
    return [id, value];
  }));
  return { version: INTERACTION_VERSION, ...ON_FLAGS, ...flags,
    params: { seed, ...params, ...(Object.keys(overrides).length && { max_decel_override_mps2: overrides }) } };
}

// One arrival: `tick` is the world tick of the boundary arrival, `note` / `assumed` feed the provenance map.
export function vehicle(id, tick, lane, front, speed, extra = {}) {
  const { note, assumed, desired = speed, inScenario = false, ...rest } = extra;
  return { id, tick, lane, front, speed, desired, note, assumed, inScenario, rest };
}

// Body poses of a scripted physics.moving body that was spawned as an arrival at `spawnTick` with its front at `front` m and
// moves at `speed` m/s along x (negative = against the lane direction). The first pose is at spawnTick + 1, one step of travel
// from the spawn centre (research/g32/v1-probe.mjs movingImpact). Returns [{ tick, row }].
export function bodyPoses({ id, spawnTick, front, speed, y = 0, untilTick }) {
  const baseX = front - CAR_LENGTH_M / 2;
  const out = [];
  for (let tick = spawnTick + 1; tick <= untilTick; tick++) {
    out.push({ tick, row: movingRow({ id, x_m: baseX + (tick - spawnTick) * speed * DT_S, y_m: y, speed_mps: speed }) });
  }
  return out;
}

// Poses of a scripted body that spawned as an arrival at `spawnTick` and drives along x at `speed` m/s (negative = against the lane
// direction) while its centre follows y(t) = baseY + sign * excursion(t - startS), the G32 phase A smoothstep excursion
// (research/g32/scripted-actor.mjs: ramp, hold, return), with the matching lateral velocity and yaw rate. Used where a car cannot
// perform the event (N2: an oncoming body, a traffic car cannot be driven against its lane).
export function excursionBodyPoses({ id, spawnTick, front, speed, baseY, offsetM, startTick, rampS, holdS, backS, untilTick }) {
  const spec = { offset_m: offsetM, ramp_s: rampS, hold_s: holdS, back_s: backS };
  const y = excursionProfile(spec), vy = excursionVelocity(spec), ay = excursionAccel(spec);
  const baseX = front - CAR_LENGTH_M / 2;
  const out = [];
  for (let tick = spawnTick + 1; tick <= untilTick; tick++) {
    const t = Math.max(0, (tick - startTick) * DT_S);
    const v2 = speed * speed + vy(t) ** 2;
    out.push({ tick, row: movingRow({ id, x_m: baseX + (tick - spawnTick) * speed * DT_S, y_m: baseY + y(t), speed_mps: speed, vy_mps: vy(t),
      yaw_rate_rad_s: v2 > 0 ? speed * ay(t) / v2 : 0 }) });
  }
  return out;
}

// Boundary rows that hold a lateral target (C++ `lateral_targets`, needs interaction.lateral) on ticks from..to, inclusive.
export const lateralHold = (id, from, to, offsetM, extra = {}) => Array.from({ length: to - from + 1 }, (_, index) =>
  ({ tick: from + index, lateral_targets: [{ agent_id: id, offset_m: offsetM }], ...extra }));

// The interaction switch of the lateral-only cells (plan section 4): only `lateral` is on.
export const LATERAL_ONLY = Object.freeze({ version: "g32-v1", reaction: false, jerk: false, intrusion: false, sidestep: false, lateral: true });

// defineCell(spec, moduleUrl). spec: { id, cell, title, probe, durationTicks, vehicles, inputs?, eventScript?, map?, pedestrians?,
// roles, expect, interaction? }. `interaction: "lateral"` turns on closed_loop.interaction with only `lateral` (Task 9b cells); absent, the
// switch is absent (OFF). `inputs` is [{ tick, ...boundary fields }] (several rows for one tick are merged); `eventScript` is
// [{ from_tick, to_tick | null, action, note }] in world ticks; `roles` maps role names to agent ids for the checks.
export function defineCell(spec, moduleUrl) {
  const { id, cell, title, probe, durationTicks, vehicles, inputs = [], eventScript = [], map = {}, pedestrians, roles, on = {} } = spec;
  const ego = vehicles.find(item => item.id === EGO_ID);
  if (!ego) throw new Error(`${id}: the cell has no vehicle named ${EGO_ID}`);
  const provenance = {};
  const cite = (key, value, kind, text) => { provenance[key] = { value, [kind]: text }; };
  const fromProbe = `${PROBE_FILE} probe ${probe} (results in ${PROBE_DOC})`;
  cite("geometry", { lanes: ["main", "adjacent"], length_m: ROAD_M, lane_width_m: LANE_W_M, step_ns: STEP_NS }, "source",
    `the two-lane demonstration road of ${PROBE_FILE} (base()); synthetic geometry, not a measured site`);
  cite("duration_ticks", durationTicks, "source", `the probe duration (${fromProbe})`);
  cite("behaviour_legacy", "off", "source", `closed_loop.behaviour_legacy "off" (phase 1b on), as in ${PROBE_FILE} base()`);
  const interaction = spec.interaction ?? "off";
  if (!["off", "lateral"].includes(interaction)) throw new Error(`${id}: interaction must be "off" or "lateral"`);
  const onSpec = { ...on, flags: { lateral: interaction === "lateral", ...(on.flags ?? {}) } };
  cite("interaction", interaction === "lateral" ? LATERAL_ONLY : null, "source", interaction === "lateral"
    ? "closed_loop.interaction with only lateral on (plan section 4): reaction, jerk, intrusion and sidestep stay off, so neighbours see the lateral command only through the swept body (Task 9b)"
    : "the v0.3 interaction switch is absent (OFF group)");
  for (const item of vehicles) {
    const value = { tick: item.tick, lane: item.lane, entry_front_s_m: item.front, speed_mps: item.speed, desired_mps: item.desired, ...item.rest };
    if (item.assumed) cite(`vehicles.${item.id}`, value, "assumed", item.assumed);
    else cite(`vehicles.${item.id}`, value, "source", item.note ?? fromProbe);
  }
  for (const [index, item] of eventScript.entries()) {
    const { note, assumed, ...rest } = item;
    if (assumed) cite(`event_script.${index}`, rest, "assumed", assumed);
    else cite(`event_script.${index}`, rest, "source", note ?? fromProbe);
  }
  const inputNotes = new Map();
  for (const { note, assumed, tick, ...rest } of inputs) {
    const key = `inputs.${Object.keys(rest).join("+")}`;
    const row = inputNotes.get(key) ?? { first_tick: tick, last_tick: tick, count: 0, assumed: assumed ?? null, note: note ?? null };
    row.last_tick = Math.max(row.last_tick, tick);
    row.count += 1;
    inputNotes.set(key, row);
  }
  for (const [key, row] of inputNotes) {
    const value = { first_tick: row.first_tick, last_tick: row.last_tick, rows: row.count };
    if (row.assumed) cite(key, value, "assumed", row.assumed);
    else cite(key, value, "source", row.note ?? fromProbe);
  }
  if (spec.params) cite("params", spec.params, "assumed", "cell parameters of this variant (demonstration values; the plan's E1/S1 gap times 0.6-1.5 s and E2 offsets 0.3, 0.5, 1.0 m)");
  if (spec.assumptions) for (const [key, text] of Object.entries(spec.assumptions)) cite(key, null, "assumed", text);
  cite("seed", "no effect", "assumed", "OFF group: the cell has no demand and no sampled behaviour, so every master seed builds the same scenario; " +
    "the bench runs one seed per cell (fixedSeed)");
  // ON group provenance: the interaction block of buildCell(template, seed, { interaction: "on" }).
  const provenanceOn = structuredClone(provenance);
  provenanceOn.behaviour_legacy.source += "; ON group: closed_loop.interaction enabled on top";
  const flags = { ...ON_FLAGS, ...onSpec.flags };
  provenanceOn.interaction = { value: flags, source: "ON group: closed_loop.interaction with this block (plan docs/superpowers/plans/2026-12-07-v03-av-interaction-cpp.md section 4 and native/core/world/README.md AV interaction)" };
  provenanceOn.interaction_flags = { value: flags, source: "plan docs/superpowers/plans/2026-12-07-v03-av-interaction-cpp.md section 4 and native/core/world/README.md AV interaction; " +
    "reaction and jerk because every cell has a follower or a hazard to perceive, intrusion and sidestep so that K3 and K4 run where a hazard is in the lane; lateral on only for the cells that send a lateral command (Task 9b: E1, E2, L2, S1, S2, R2)" };
  provenanceOn.interaction_params = { value: onSpec.params ?? {}, assumed: "the core's unfitted priors (reaction median 0.4 s UN R157 Annex 3, log sigma 0.25 assumed, jerk 8 m/s3 +-2 Markkula 2016 / assumed width, intrusion speed 0.2 +-0.05 m/s assumed, " +
    "prediction horizon 0.5 +-0.1 s assumed, sidestep probability 0.15 +-0.10 assumed); no fitting" };
  if (onSpec.decelOverride) provenanceOn.max_decel_override_mps2 = { value: onSpec.decelOverride, source: "plan Task 9: 6.0 m/s2 on the scripted braking car only, friction cap (0.92 mu g) kept; Task 7 params.max_decel_override_mps2" };
  provenanceOn.seed = { value: "master seed", assumed: "ON group: the master seed is interaction.params.seed, so the sampled traits (reaction time, jerk) differ by seed; one seed reproduces them" };
  return Object.freeze({ id, family: `G32-${cell}`, title, cell, sources: [PROBE_FILE, PROBE_DOC], sourceId: null, probe, durationTicks,
    vehicles, inputs, eventScript, map, pedestrians, roles, on: onSpec, interaction, params: spec.params ?? null, backends: ["cpp"], fixedSeed: true, entrances: [], expect: spec.expect ?? null,
    modulePath: moduleUrl, provenance, provenanceOn });
}

// buildCell(template, seed) -> the same build object the v0 templates give (port/suite/template.mjs buildFromTemplate).
export function buildCell(template, seed, { interaction = "off" } = {}) {
  if (!Number.isSafeInteger(seed) || seed < 0) throw new Error(`seed must be a non-negative integer: ${seed}`);
  if (!INTERACTION_GROUPS.includes(interaction)) throw new Error(`interaction must be one of ${INTERACTION_GROUPS.join(", ")}: ${interaction}`);
  const { id, durationTicks, vehicles, inputs, eventScript, map, pedestrians } = template;
  const scenario = twoLaneScenario({ length_m: ROAD_M, lane_width_m: LANE_W_M, step_ns: STEP_NS, duration_ticks: durationTicks, ...map });
  scenario.manifest.scenario_id = id;
  scenario.manifest.closed_loop.behaviour_legacy = "off";
  // OFF group: the switch is absent, or only `lateral` is on for the Task 9b cells that drive a lateral command (template.interaction).
  // ON group: the full block (interactionBlock).
  if (interaction === "on") scenario.manifest.closed_loop.interaction = interactionBlock(template, seed);
  else if (template.interaction === "lateral") scenario.manifest.closed_loop.interaction = structuredClone(LATERAL_ONLY);
  if (pedestrians) {
    scenario.map.crosswalks = structuredClone(pedestrians.crosswalks);
    scenario.pedestrians = structuredClone(pedestrians.rows);
  }
  const schedule = new Map();
  const at = tick => {
    if (!schedule.has(tick)) schedule.set(tick, { target_tick: tick });
    return schedule.get(tick);
  };
  for (const item of vehicles) {
    const row = { id: item.id, type: "car", start_lane_id: item.lane, end_lane_id: item.lane,
      entry_front_s_m: item.front, desired_mps: item.desired, entry_speed_mps: item.speed, ...structuredClone(item.rest) };
    // A vehicle with `inScenario` is a row of the package's arrivals.json (with its tick), not a boundary arrival: the core
    // keeps a destination group only on package arrivals (cell L1).
    if (item.inScenario) (scenario.arrivals ??= []).push({ ...row, tick: item.tick });
    else (at(item.tick).arrivals ??= []).push(row);
  }
  for (const { tick, note, assumed, ...fields } of inputs) {
    const target = at(tick);
    for (const [key, value] of Object.entries(fields)) {
      if (key === "physics") {
        target.physics ??= {};
        for (const [kind, rows] of Object.entries(value)) target.physics[kind] = [...(target.physics[kind] ?? []), ...structuredClone(rows)];
      } else if (Array.isArray(value)) target[key] = [...(target[key] ?? []), ...structuredClone(value)];
      else target[key] = structuredClone(value);
    }
  }
  const sorted = new Map([...schedule].sort(([a], [b]) => a - b));
  const egoVehicle = vehicles.find(item => item.id === EGO_ID);
  const build = {
    scenario, schedule: sorted,
    ego: { id: EGO_ID, entryTick: egoVehicle.tick, route: { start_lane_id: egoVehicle.lane, end_lane_id: egoVehicle.lane } },
    limits: { durationTicks, ...LIMITS },
    scenarioSha256: sha256Hex(canonicalJson({ scenario, schedule: [...sorted] })),
    subSeeds: { master: seed }, signalOffsetTicks: null, meetingTick: null, signalCycleTicks: null,
    // The ego's scripted event (B-EVENT), in world ticks; cell id and roles for the checks.
    eventScript: structuredClone(eventScript.map(({ note, assumed, ...rest }) => rest)), cell: template.cell, roles: structuredClone(template.roles),
    interaction, interactionBlock: scenario.manifest.closed_loop.interaction ?? null,
    params: structuredClone(template.params),
  };
  return build;
}

// Input rows for every tick in [from, to] with the same boundary fields.
export const span = (from, to, fields, extra = {}) => Array.from({ length: to - from + 1 }, (_, index) => ({ tick: from + index, ...fields, ...extra }));
export const crate = (id, lane, x) => ({ id, kind: "debris", physics_state: "settled", position_m: [x, laneY(lane), 0], velocity_mps: [0, 0, 0],
  yaw_rad: 0, length_m: 1, width_m: 1, height_m: 1, mass_kg: 20 });
