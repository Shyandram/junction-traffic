import { parseArgs } from "node:util";

import { compileDriverVisibility } from "./driver-visibility.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { requireValid } from "./road-map.mjs";

const laneWidth = 3.5;
const bodyWidth = 1.85;
const edgeMargin = 0.15;
const maxShift = (laneWidth - bodyWidth) / 2 - edgeMargin;
const lateralSpeed = 0.5;
const sightPoint = 85;
const conflictPoint = 55;
const conflictHorizon = 5;
const confirmationSeconds = 0.3;
const tolerance = 1e-9;

function actor(id, x, y, width, length = 4.5, yaw = 0, height = 1.5) {
  return { id, type: "car", valid: true, position_m: [x, y, 0], velocity_mps: [0, 0, 0],
    yaw_rad: yaw, pitch_rad: 0, roll_rad: 0, width_m: width, length_m: length, height_m: height };
}

function observer(target) {
  return compileDriverVisibility({ observers: [{ id: "driver", agent_id: "ego", target_ids: [target], eye_offset_m: [0.75, 0, 1.2], range_m: 110 }] });
}

export function trial({ step, parkStation, parkWidth, parkShift, oncoming, probe, survey: coverage = "point" }) {
  const parked = actor("parked", parkStation, parkShift, parkWidth, 5.5, 0, 1.85);
  const sightTargets = (coverage === "corridor" ? [55, 65, 75, 85, 95, 105].flatMap(x =>
    [-0.5, 0, 0.5].map(offset => [x, laneWidth + offset])) : [[sightPoint, laneWidth]])
    .map(([x, y], index) => actor(`sight-${index}`, x, y, 0.2, 0.2));
  const surveys = sightTargets.map(target => ({ target, sensor: observer(target.id) }));
  const traffic = observer("oncoming");
  const sample = (sensor, target, ego, tick) => sensor.sample({ tick, time_ns: Math.round(tick * step * 1e9),
    agents: [ego, parked, target] })[0].targets[0].status;
  let offset = 0, phase = probe ? "observe" : "fixed", decision = null, decisionTick = null;
  let firstClear = null, clearSince = null, firstHazard = null, returnedTick = null, peak = 0, overlappingFrames = 0;
  let clearWithHiddenTraffic = false;
  const samples = [];
  for (let tick = 0; tick <= Math.round(4 / step); tick++) {
    const ego = actor("ego", 0, offset, bodyWidth);
    const x = 92 - 10 * tick * step;
    const other = oncoming ? actor("oncoming", x, laneWidth, bodyWidth, 4.5, Math.PI) : null;
    const clear = surveys.every(({ target, sensor }) => sample(sensor, target, ego, tick) === "visible");
    const seesVehicle = other && sample(traffic, other, ego, tick) === "visible";
    const withinRisk = other && x >= conflictPoint && (x - conflictPoint) / 10 <= conflictHorizon;
    const hazardous = withinRisk && seesVehicle;
    if (clear) firstClear ??= tick;
    clearSince = clear ? clearSince ?? tick : null;
    if (hazardous) firstHazard ??= tick;
    const egoBody = footprint(ego);
    if (footprintsOverlap(egoBody, footprint(parked)) || (other && footprintsOverlap(egoBody, footprint(other)))) overlappingFrames++;
    peak = Math.max(peak, offset);
    requireValid(offset + bodyWidth / 2 <= laneWidth / 2 - edgeMargin + tolerance, "Probe body left its bounded lane envelope");
    samples.push({ tick, offset_m: offset, sight_clear: clear, approach_detected: Boolean(hazardous) });

    const verified = clearSince !== null && (coverage === "point" || (tick - clearSince) * step >= confirmationSeconds - tolerance);
    const exhausted = !clear && probe && offset >= maxShift - tolerance;
    if (decision === null && (hazardous || verified || exhausted)) {
      decision = hazardous ? "withdraw-for-traffic" : verified ? "sight-established" : "withdraw-occluded";
      clearWithHiddenTraffic = decision === "sight-established" && Boolean(withinRisk && !seesVehicle);
      decisionTick = tick;
      if (!probe && offset === 0) break;
      phase = "recenter";
    }
    if (phase === "recenter" && offset <= tolerance) {
      returnedTick = tick;
      break;
    }
    if (phase === "observe" && (coverage === "point" || !clear)) offset = Math.min(maxShift, offset + lateralSpeed * step);
    if (phase === "recenter") offset = offset <= lateralSpeed * step + tolerance ? 0 : offset - lateralSpeed * step;
  }
  return { decision: decision ?? "held-occluded", decision_s: decisionTick === null ? null : decisionTick * step,
    first_clear_s: firstClear === null ? null : firstClear * step, first_hazard_s: firstHazard === null ? null : firstHazard * step,
    returned_s: returnedTick === null ? null : returnedTick * step, peak_offset_m: peak, clear_with_hidden_traffic: clearWithHiddenTraffic,
    overlapping_frames: overlappingFrames, samples };
}

function main() {
  const { values } = parseArgs({ options: { "step-ms": { type: "string", default: "100" } } });
  const step = Number(values["step-ms"]) / 1000;
  requireValid([0.05, 0.1, 0.2].includes(step), "Expected step-ms 50, 100 or 200");
  const cases = [];
  for (const parkStation of [17, 21, 27]) for (const parkWidth of [1.85, 2.1, 2.45]) for (const parkShift of [0, 0.2]) {
    for (const oncoming of [false, true]) {
      const input = { step, parkStation, parkWidth, parkShift, oncoming };
      cases.push({ input, fixed: trial({ ...input, probe: false }), probe: trial({ ...input, probe: true }),
        corridor_probe: trial({ ...input, probe: true, survey: "corridor" }) });
    }
  }
  console.log(JSON.stringify({ step_s: step, lane_width_m: laneWidth, maximum_probe_m: maxShift, cases }, null, 2));
}

if (import.meta.main) main();
