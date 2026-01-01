import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { loadA05Crosswalk } from "./amit-a05-crosswalk.mjs";
import { CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";
import { measureA05Crossing } from "./engine-field-a05-live.mjs";
import { requireValid } from "./road-map.mjs";

const ids = id => id.startsWith("sumo:") ? id.slice(5) : id;
const readJson = path => readFile(path, "utf8").then(JSON.parse);
const mean = list => list.length ? list.reduce((sum, value) => sum + value, 0) / list.length : null;

function run(scenario, observedTicks, original, actions) {
  const dt = scenario.manifest.step_ns / 1e9;
  const observer = measureA05Crossing(scenario.map.crosswalks[0], dt, observedTicks);
  const world = new CorridorWorld();
  observer.observe(world.reset(scenario));
  const spawn = new Map(), exits = new Set();
  let peakPending = 0, frame;
  for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
    frame = world.step(actions?.[tick - 1]);
    const observation = frame.observation;
    observer.observe({ ...observation, agents: observation.agents.map(agent => ({ ...agent, id: ids(agent.id) })) });
    peakPending = Math.max(peakPending, Object.values(observation.pending).reduce((sum, value) => sum + value, 0));
    for (const event of frame.events) {
      const id = ids(event.agent_id ?? "");
      if (!original.has(id)) continue;
      if (event.type === "spawn") spawn.set(id, tick);
      if (event.type === "despawn" && event.reason === "route_completed") exits.add(id);
    }
    for (const completion of frame.boundary?.exited ?? []) exits.add(ids(completion.id));
  }
  return { center: observer.first, spawn, metrics: { ...observer.result(), completed: exits.size, peak_pending: peakPending,
    max_request_to_spawn_s: Math.max(...[...spawn].map(([id, at]) => (at - original.get(id).tick) * dt)) } };
}

function compare(a, b, step) {
  const pairs = [...a.center].filter(([id]) => b.center.has(id));
  const errors = pairs.map(([id, tick]) => (b.center.get(id) - tick) * step);
  const spawn = pairs.filter(([id]) => a.spawn.has(id) && b.spawn.has(id))
    .map(([id]) => (b.spawn.get(id) - a.spawn.get(id)) * step);
  return { paired_entries: pairs.length, mean_signed_center_shift_s: mean(errors),
    mean_absolute_center_shift_s: mean(errors.map(Math.abs)), mean_absolute_spawn_shift_s: mean(spawn.map(Math.abs)) };
}

async function main() {
  const [sourceManifest, sessionDirectory, amitPrefix] = process.argv.slice(2);
  requireValid(amitPrefix, "Usage: node engine-field-a05-seam-attribution.mjs SOURCE_MANIFEST LIVE_RESULT_DIR AMIT_PREFIX");
  const [source, live, content, field, { recording }] = await Promise.all([
    loadCorridorScenario(sourceManifest), loadCorridorScenario(join(sessionDirectory, "core", "manifest.json")),
    readFile(join(sessionDirectory, "actions.jsonl"), "utf8"), readJson(join(sessionDirectory, "paired-entries.json")),
    loadA05Crosswalk(amitPrefix),
  ]);
  const actions = content.trim().split("\n").map(JSON.parse);
  const original = new Map(source.arrivals.map(row => [row.id, row]));
  const clock = live.manifest.step_ns / 1e9;
  const observedTicks = new Set();
  for await (const frame of recording.frames()) if (frame.agents.length > 0) observedTicks.add(frame.tick);
  requireValid(source.manifest.source.recording_id === live.manifest.source.recording_id &&
    live.manifest.source.recording_id === recording.manifest.source.recording_id &&
    actions.length === live.manifest.duration_ticks, "Recording or timeline mismatch");

  const ordered = Map.groupBy(source.arrivals, row => row.tick);
  const exactInflow = actions.map(({ target_tick: tick }) => {
    const arrivals = (ordered.get(tick) ?? []).map(({ id, tick, ...row }) => ({
      ...row, id: `sumo:${id}`, original_request_tick: tick,
    }));
    return { target_tick: tick, ...(arrivals.length && { arrivals }) };
  });
  const recordedInflow = actions.map(({ receiving_groups, ...rest }) => rest);
  const scheduled = { ...source, map: live.map, manifest: { ...source.manifest, coordinate_frame: live.manifest.coordinate_frame,
    duration_ticks: live.manifest.duration_ticks } };
  const arms = {
    scheduled: run(scheduled, observedTicks, original),
    synchronous_exact_inflow: run(live, observedTicks, original, exactInflow),
    synchronous_recorded_inflow: run(live, observedTicks, original, recordedInflow),
    live_receiving_groups: run(live, observedTicks, original, actions),
  };
  requireValid(field.every(row => row.hybrid_tick === arms.live_receiving_groups.center.get(row.id)),
    "Replay did not reproduce the live hybrid entry times");
  console.log(JSON.stringify({ recording_id: live.manifest.source.recording_id,
    arms: Object.fromEntries(Object.entries(arms).map(([key, arm]) => {
      const scores = field.filter(row => arm.center.has(row.id));
      return [key, { ...arm.metrics, matched_to_field: scores.length,
        entry_mae_s: mean(scores.map(row => Math.abs(arm.center.get(row.id) - row.field_tick) * clock)) }];
    })),
    differences: {
      synchronous_rules: compare(arms.scheduled, arms.synchronous_exact_inflow, clock),
      sumo_inflow: compare(arms.synchronous_exact_inflow, arms.synchronous_recorded_inflow, clock),
      sumo_outlet_gating: compare(arms.synchronous_recorded_inflow, arms.live_receiving_groups, clock),
    } }, null, 2));
}

if (import.meta.main) await main();
