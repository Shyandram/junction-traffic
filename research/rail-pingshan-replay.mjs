import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { createRailCrossingScene } from "./corridor-rail-crossing-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";

const reference = JSON.parse(await readFile(new URL("./fixtures/rail-pingshan-observations.json", import.meta.url), "utf8"));
const variants = ["observed-west", "east-only-control"];
const detectorCases = {
  "detector-disabled": { track_id: "west-main", delivery: "train_channel", enabled: false },
  "detector-local": { track_id: "west-main", delivery: "local" },
  "detector-train": { track_id: "west-main", delivery: "train_channel" },
  "detector-east-only": { track_id: "east-main", delivery: "train_channel" },
};
const stepMs = 100;

export function createPingshanReplay(variant, { period_ticks = 10, phase_ticks, confirmation_samples, occupancy_duration_ticks } = {}) {
  const detector = Object.hasOwn(detectorCases, variant) ? detectorCases[variant] : undefined;
  requireValid(variants.includes(variant) || detector, `Expected one of ${[...variants, ...Object.keys(detectorCases)].join(", ")}`);
  const origin = Date.parse(reference.alarmed_at);
  const elapsed = stamp => (Date.parse(stamp) - origin) / stepMs;
  const [barrier, contact, stopped, train, impact] = [reference.barrier_lowering_at, reference.barrier_contact_at,
    reference.trailer_stopped_on_west_at, reference.train_entered_at, reference.impact_at].map(elapsed);
  const ticks = [0, barrier, contact, stopped, train, impact];
  requireValid(ticks.every((tick, i) => Number.isSafeInteger(tick) && (i === 0 || tick > ticks[i - 1])),
    "Expected ordered Pingshan observations on the replay grid");
  // The last step is the reported impact observation. Exit is a sentinel outside the replay.
  const scenario = createRailCrossingScene([{ id: "train-3198", track_id: reference.observed_track_id,
    warning_tick: 0, enter_tick: train, exit_tick: impact + 1 }]);
  Object.assign(scenario.manifest, { scenario_id: `pingshan-${variant}`, site_id: "pingshan-occupancy-proxy",
    duration_ticks: impact, source: { dataset: "ttsb-report-occupancy-proxy", recording_id: reference.case_id } });
  Object.assign(scenario.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  scenario.map.rail_crossings[0].track_bands = [
    { id: "east-main", ranges: [{ movement_id: "across", start_s_m: 2, end_s_m: 4 }] },
    { id: "west-main", ranges: [{ movement_id: "across", start_s_m: 6, end_s_m: 8 }] },
  ];
  if (detector) scenario.map.rail_crossings[0].obstruction_detectors = [{
    id: "road-obstruction", period_ticks, ...(phase_ticks === undefined ? {} : { phase_ticks }),
    ...(confirmation_samples === undefined ? {} : { confirmation_samples }), ...detector,
  }];
  const actions = Array.from({ length: impact }, (_, i) => ({ target_tick: i + 1 }));
  // This small rectangle represents a documented occupancy state, with no reconstructed vehicle pose.
  actions[stopped - 1].physics = { objects: [{ id: "trailer-occupancy-proxy", kind: "obstruction", physics_state: "settled",
    position_m: [variant === "east-only-control" ? 33 : 37, 0, 0], yaw_rad: 0, length_m: 0.8, width_m: 1, height_m: 1 }] };
  if (occupancy_duration_ticks !== undefined) {
    const clearTick = stopped + occupancy_duration_ticks;
    requireValid(Number.isSafeInteger(occupancy_duration_ticks) && occupancy_duration_ticks > 0 && clearTick <= impact,
      "Expected an occupancy duration clearing within the replay");
    actions[clearTick - 1].physics = { cleared_objects: ["trailer-occupancy-proxy"] };
  }
  return { scenario, actions, observed_ticks: { barrier_lowering: barrier, barrier_contact: contact, trailer_stopped: stopped,
    train_entered: train, impact } };
}

export function runPingshanReplay(variant, detectorTiming) {
  const { scenario, actions, observed_ticks } = createPingshanReplay(variant, detectorTiming);
  const detector = scenario.map.rail_crossings[0].obstruction_detectors?.[0];
  const world = new CorridorWorld();
  const initial_phase = world.reset(scenario).rail_crossings[0].phase;
  const train_events = [];
  const samples = [], alerts = [];
  for (const input of actions) {
    for (const event of world.step(input).events) {
      if (event.type === "rail_crossing_train_enter" || event.type === "rail_crossing_train_conflict") train_events.push(event);
      if (event.type === "rail_obstruction_sample") samples.push(event);
      if (event.type === "rail_obstruction_alert") alerts.push(event);
    }
  }
  const occupied = samples.filter(event => event.status === "occupied");
  return { variant, initial_phase, observed_ticks, train_events, ...(detector && { detection: {
    detector, samples: samples.length, occupied_samples: occupied.length, first_occupied_tick: occupied[0]?.tick ?? null,
    train_alerts: alerts.length, first_train_alert_tick: alerts[0]?.tick ?? null,
    alert_lead_s: alerts.length ? (observed_ticks.train_entered - alerts[0].tick) * stepMs / 1000 : null,
  } }) };
}

export function comparePingshanReplay({ detection = false } = {}) {
  const selected = detection ? Object.keys(detectorCases) : variants;
  return { reference, step_ns: stepMs * 1e6, variants: selected.map(variant => runPingshanReplay(variant)) };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { export: { type: "string" }, variant: { type: "string", default: "observed-west" },
      "compare-detection": { type: "boolean" } } });
    requireValid(values.export === undefined || !values["compare-detection"], "Choose a comparison or export a single variant");
    if (values.export === undefined) console.log(JSON.stringify(comparePingshanReplay({ detection: values["compare-detection"] }), null, 2));
    else {
      const { scenario, actions, observed_ticks } = createPingshanReplay(values.variant);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      await writeFile(join(values.export, "observations.json"), JSON.stringify({ ...reference, observed_ticks }, null, 2) + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
