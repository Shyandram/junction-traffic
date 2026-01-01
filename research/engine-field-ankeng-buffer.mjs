import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { nativeCore } from "../physics/native-core.js";
import { probeAnkengLaneChangeZone } from "./ankeng-lane-change-survey.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { PROGRESS_COMMITMENT, RELATIVE_BRAKING_GAP } from "./corridor-lane-change.mjs";
import { CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";
import { loadFreewayVdStudy } from "./freeway-vd-input.mjs";
import { requireValid } from "./road-map.mjs";
import { createSimVdObserver } from "./sim-vd.mjs";
import { station } from "./vd-conditional-trial.mjs";
import { sceneMessage } from "./world-stream.mjs";

const BOUNDS = [35, 380];
const WARMUP_MINUTES = 4;
const CLIP_SECONDS = [50, 110];
const TUNNEL = "downstream";
const DETECTORS = new Set(["merge-section", TUNNEL]);
const PREVIEW_EVENTS = new Set(["lane_change_intent", "lane_change_start", "lane_marking_crossed", "lane_change_end", "merge_zone_enter"]);

function candidate(source) {
  const bindings = source.manifest.generation.detector_bindings;
  const { zone, diagnostics } = probeAnkengLaneChangeZone(source.map, bindings, "upstream",
    { fromIndex: 3, toIndex: 2, stations: BOUNDS });
  requireValid(diagnostics.compiler.passed && !diagnostics.detector_intersections.length &&
    !diagnostics.merge_guard_intersections.length, "Expected a clear parallel lane-change interval");
  const group = { id: "ankeng-southbound-exit", lane_ids: bindings.find(detector => detector.id === TUNNEL).lanes.map(row => row.lane_id) };
  const map = { ...source.map, destination_groups: [group], lane_change_zones: [{
    ...zone, source: "estimated dashed interval for field-model sensitivity", marking_style: "dashed", commitment_policy: PROGRESS_COMMITMENT, gap_policy: RELATIVE_BRAKING_GAP,
  }] };
  const manifest = { ...source.manifest, scenario_id: `${source.manifest.scenario_id}-parallel-merge-candidate`,
    generation: { ...source.manifest.generation, lane_change_trial: { marking_permission: "hypothetical-unverified", source_s_m: BOUNDS } } };
  const arrivals = source.arrivals.map(row => ({ ...row, destination_group_id: group.id }));
  return { scene: { ...source, map, manifest, arrivals }, diagnostics };
}

const measurement = ({ agents, ...observation }) => ({ ...observation, agents: agents.map(
  ({ id, type, valid, lane_id, position_m, velocity_mps, yaw_rad, length_m, width_m, height_m, wait_reason }) =>
    ({ id, type, valid, lane_id, position_m, velocity_mps, yaw_rad, length_m, width_m, height_m, wait_reason })) });

function simulate(scene, field, preview) {
  const world = new CorridorWorld();
  const bindings = scene.manifest.generation.detector_bindings.filter(row => DETECTORS.has(row.id));
  const detector = createSimVdObserver(scene, bindings);
  const footprints = createCorridorFootprintAudit({ trackLaneChanges: true });
  const transitions = [];
  const waiting = new Map();
  const rendered = preview ? [sceneMessage(scene)] : null;
  const stepSeconds = scene.manifest.step_ns / 1e9;
  const pendingEvents = [];
  detector.step(world.reset(scene));
  let frame, completed = 0;
  do {
    frame = world.step();
    const { observation, events } = frame;
    detector.step(observation);
    const changes = events.filter(row => row.type === "lane_change_end");
    transitions.push(...changes);
    footprints.step(observation.agents, changes.length ? new Set(changes.map(row => row.agent_id)) : undefined);
    for (const row of events) {
      if (row.type === "despawn" && row.reason === "route_completed") completed++;
      if (row.type === "lane_change_blocked") waiting.set(row.reason, (waiting.get(row.reason) ?? 0) + 1);
    }
    const seconds = observation.tick * stepSeconds;
    if (rendered && seconds >= CLIP_SECONDS[0] && seconds <= CLIP_SECONDS[1]) {
      pendingEvents.push(...events.filter(row => PREVIEW_EVENTS.has(row.type)));
      if (observation.tick % 5 === 0) rendered.push({ type: "frame", observation: measurement(observation),
        events: pendingEvents.splice(0), done: seconds === CLIP_SECONDS[1] });
    }
  } while (!frame.done);
  const pending = Object.values(frame.observation.pending).reduce((sum, count) => sum + count, 0);
  const active = frame.observation.agents.length;
  requireValid(completed + active + pending === scene.arrivals.length, "Ankeng source demand did not balance");
  const scores = Object.fromEntries(bindings.map(({ id }) => {
    const rows = detector.result().slice(WARMUP_MINUTES).map(bin => {
      const index = scene.manifest.generation.window.start_minute_index + bin.minute_index;
      return { label_utc: field.bins[index].label_utc,
        simulated: station(bin.detectors.find(row => row.id === id).lanes),
        field: station(field.bins[index].detectors.find(row => row.id === id).lanes) };
    });
    const metrics = Object.fromEntries(["volume", "speed_kph"].map(key => {
      const pairs = rows.filter(row => row.field[key] !== null && row.simulated[key] !== null);
      const mean = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
      return [key, { pairs: pairs.length, observed: mean(pairs.map(row => row.field[key])),
        simulated: mean(pairs.map(row => row.simulated[key])), mae: mean(pairs.map(row => Math.abs(row.simulated[key] - row.field[key]))) }];
    }));
    return [id, { metrics, series: rows }];
  }));
  return { rendered, report: { scores, accounting: { completed, active, pending }, transitions,
    blocked_by_reason: Object.fromEntries(waiting), footprints: footprints.result() } };
}

const { positionals: [manifest, fieldDir], values } = parseArgs({ allowPositionals: true, options: { preview: { type: "string" } } });
requireValid(manifest && fieldDir, "Usage: node research/engine-field-ankeng-buffer.mjs MANIFEST FIELD_DIR [--preview FILE]");
const [source, { field }] = await Promise.all([loadCorridorScenario(manifest),
  loadFreewayVdStudy(join(fieldDir, "study.json"), join(fieldDir, "VD.xml"), fieldDir)]);
const window = source.manifest.generation.window;
requireValid(field.bins[window.start_minute_index]?.label_utc === window.first_label_utc &&
  window.start_minute_index + window.minutes <= field.bins.length, "Ankeng field window differs from the source scene");
const { scene, diagnostics } = candidate(source);
const fixed = simulate(source, field, false);
const buffer = simulate(scene, field, Boolean(values.preview));
if (buffer.rendered) await writeFile(values.preview, buffer.rendered.map(row => JSON.stringify(row)).join("\n") + "\n");
console.log(JSON.stringify({ engine: nativeCore ? "junction-cpp" : "junction-js", window,
  demand_sha256: createHash("sha256").update(JSON.stringify(source.arrivals)).digest("hex"),
  marking_permission: "hypothetical-unverified", diagnostics, preview_seconds: CLIP_SECONDS, fixed: fixed.report, buffer: buffer.report }, null, 2));
