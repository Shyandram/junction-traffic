import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { polylineLength } from "../cosim/geometry.mjs";
import { nativeCore } from "../physics/native-core.js";
import { createAnkengFinalStaging } from "./ankeng-final-staging.mjs";
import { CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { createSimVdObserver } from "./sim-vd.mjs";
import { station } from "./vd-conditional-trial.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const UPSTREAM = "merge-section", OUTLET = "downstream", FINAL = "ankeng-after-drop-2";
const sha = value => createHash("sha256").update(value).digest("hex");
const json = path => readFile(path, "utf8").then(JSON.parse);
const attrs = line => Object.fromEntries([...line.matchAll(/(\w+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));

function sumoPassages(report, xml, arrivals, location, end) {
  requireValid(report.crossings_sha256 === sha(xml), "SUMO crossings do not match their report");
  const gates = new Map(report.detectors.map(row => [`${row.detector_id}-${row.field_lane_id}`, row.detector_id]));
  const records = new Map([location, UPSTREAM, OUTLET].map(id => [id, new Map()]));
  for (const [, line] of xml.matchAll(/<instantOut\b([^>]*?)\/>/g)) {
    const row = attrs(line);
    const time = Number(row.time);
    const record = records.get(gates.get(row.id));
    if (row.state !== "enter" || time < 0 || time >= end || !record) continue;
    const arrival = arrivals.get(row.vehID);
    requireValid(arrival && Number.isFinite(time) && Number.isFinite(Number(row.speed)) && !record.has(arrival.id),
      "Unexpected repeated, invalid or unmatched SUMO crossing");
    record.set(arrival.id, { time_s: time, speed_mps: Number(row.speed) });
  }
  return records;
}

function replayPassages(scenario, actions, receiptsByTick, report, onFrame, staging) {
  const world = new CorridorWorld();
  const bindings = scenario.manifest.generation.detector_bindings;
  const observer = createSimVdObserver(scenario, bindings);
  let previous = world.reset(scenario);
  observer.step(previous);
  let frame;
  for (const action of actions.trimEnd().split("\n").map(JSON.parse)) {
    if (staging) requireValid(JSON.stringify(staging.actions(previous.agents, previous.tick)) === JSON.stringify(action.speed_caps ?? []),
      `Final staging speed caps differ at tick ${action.target_tick}`);
    frame = world.step(action);
    previous = frame.observation;
    const expected = receiptsByTick.get(action.target_tick) ?? [];
    requireValid(frame.boundary.entered.length === expected.length &&
      frame.boundary.entered.every(id => expected.includes(id)), `Replay entry differs at tick ${action.target_tick}`);
    observer.step(frame.observation);
    onFrame?.(frame);
  }
  requireValid(frame?.done && frame.observation.tick === report.live_handoff.verified_ticks &&
    frame.observation.agents.length === report.accounting.active, "Replay ended in a different state");
  if (staging) requireValid(Object.entries(staging.result(previous.tick)).every(([key, value]) =>
    JSON.stringify(value) === JSON.stringify(report.final_staging[key])), "Final staging replay disagrees with archived grants");
  const observed = observer.result().slice(report.warmup_minutes);
  for (const binding of bindings) {
    const minutes = binding.id === OUTLET ? report.minutes : report.station_minutes[binding.id];
    requireValid(minutes.length === observed.length && minutes.every((row, i) => {
      const simulated = station(observed[i].detectors.find(detector => detector.id === binding.id).lanes);
      return simulated.volume === row.handoff.volume && simulated.speed_kph === row.handoff.speed_kph;
    }), `Replayed station series differs at ${binding.id}`);
  }
  const results = new Map(bindings.map(binding => [binding.id, new Map()]));
  for (const row of observer.passages({ includeSpeed: true })) {
    const detector = results.get(row.detector_id);
    requireValid(!detector.has(row.agent_id), "Unexpected repeated Junction crossing");
    detector.set(row.agent_id, { time_s: row.time_ns / 1e9, speed_mps: row.speed_mps });
  }
  return results;
}

function statistics(values) {
  const ordered = values.toSorted((a, b) => a - b);
  const at = p => ordered[Math.ceil(p * ordered.length) - 1] ?? null;
  return { samples: ordered.length, p50: at(0.5), p90: at(0.9),
    mean: ordered.length ? ordered.reduce((a, b) => a + b, 0) / ordered.length : null };
}

function finalReleaseObserver(core, warmup, step, staging) {
  const zone = staging?.zone ?? core.map.merge_zones.find(row => row.target_lane_id === FINAL);
  requireValid(zone?.approach_lane_ids.length === 2, "Expected two retained final merge approaches");
  const approaches = zone.approach_lane_ids;
  const seam = new Map(core.map.lanes.filter(lane => approaches.includes(lane.id))
    .map(lane => [lane.id, polylineLength(lane.centerline_m)]));
  const visits = new Map();
  const previous = new Map();
  const headWait = Object.fromEntries(approaches.map(id => [id, {}]));
  const recordedGrants = staging && new Map(staging.grants.map(row => [row.id, row.tick * step]));
  const safetyEvents = [];
  let simultaneousHeads = 0, simultaneousStopped = 0, receivingStopped = 0, measuredTicks = 0;

  function crossed(before, after, boundary, time) {
    if (before === undefined || before >= boundary || after < boundary) return undefined;
    return time - step + step * (boundary - before) / (after - before);
  }

  return {
    observe({ observation, events }) {
      const time = observation.tick * step;
      const heads = new Map();
      let stoppedReceiver = false;
      for (const agent of observation.agents) {
        const side = seam.get(agent.lane_id);
        if (side === undefined && agent.lane_id !== FINAL) continue;
        const stopped = Math.hypot(...agent.velocity_mps) <= 0.2;
        if (agent.lane_id === FINAL && agent.s_m <= 30 && stopped) stoppedReceiver = true;
        if (side !== undefined && !visits.has(agent.id)) {
          visits.set(agent.id, { id: agent.id, approach: agent.lane_id, type: agent.type });
        }
        const row = visits.get(agent.id);
        if (!row || row.rear_clear_s !== undefined) continue;
        const center = agent.s_m - (side ?? 0);
        const front = center + agent.length_m / 2, rear = center - agent.length_m / 2;
        const prior = previous.get(agent.id);
        row.front_at_seam_s ??= crossed(prior?.front, front, 0, time);
        row.rear_clear_s ??= crossed(prior?.rear, rear, zone.outlet_clearance_m, time);
        if (row.rear_clear_s === undefined) previous.set(agent.id, { front, rear });
        else previous.delete(agent.id);

        if (side !== undefined && front <= 0) {
          const head = heads.get(agent.lane_id);
          const hold = zone.approach_hold_by_type_m?.[agent.lane_id]?.[agent.type] ?? zone.hold_distance_m;
          if (front >= -hold - 8 && (!head || front > head.front)) {
            heads.set(agent.lane_id, { front, stopped, reason: agent.wait_reason ?? "slow" });
          }
        }
      }
      for (const { type, agent_id, target_lane_id } of events) {
        if (type !== "merge_zone_enter" || target_lane_id !== FINAL) continue;
        const row = visits.get(agent_id);
        requireValid(row && row.entered_s === undefined, "Final protection was entered twice or by an untracked vehicle");
        row.entered_s = time;
      }
      if (time <= warmup) return;
      measuredTicks++;
      safetyEvents.push(...events.filter(isCannotStopEvent));
      for (const [id, { stopped, reason }] of heads) {
        if (stopped) headWait[id][reason] = (headWait[id][reason] ?? 0) + 1;
      }
      if (heads.size === approaches.length) {
        simultaneousHeads++;
        if ([...heads.values()].every(head => head.stopped)) simultaneousStopped++;
      }
      if (stoppedReceiver) receivingStopped++;
    },
    result() {
      if (recordedGrants) for (const row of visits.values()) {
        row.entered_s = recordedGrants.get(row.id);
        requireValid(row.front_at_seam_s === undefined || row.entered_s !== undefined &&
          row.entered_s <= row.front_at_seam_s + 1e-7, "Vehicle crossed the staged final seam without a grant");
      }
      const order = [...visits.values()].filter(row => row.front_at_seam_s !== undefined)
        .sort((a, b) => a.front_at_seam_s - b.front_at_seam_s || a.id.localeCompare(b.id));
      const summaries = { same_approach: [], cross_approach: [] };
      for (let i = 1; i < order.length; i++) {
        const before = order[i - 1], after = order[i];
        if (after.front_at_seam_s < warmup) continue;
        const key = before.approach === after.approach ? "same_approach" : "cross_approach";
        summaries[key].push({
          headway_s: after.front_at_seam_s - before.front_at_seam_s,
          preceding_front_to_rear_clear_s: before.rear_clear_s === undefined ? null : before.rear_clear_s - before.front_at_seam_s,
          preceding_clear_to_next_enter_s: after.entered_s === undefined || before.rear_clear_s === undefined ?
            null : after.entered_s - before.rear_clear_s,
          next_enter_to_front_s: after.entered_s === undefined ? null : after.front_at_seam_s - after.entered_s,
        });
      }
      const scored = order.filter(row => row.front_at_seam_s >= warmup);
      const countBy = (rows, property) => Object.fromEntries([...Map.groupBy(rows, row => row[property])]
        .map(([key, group]) => [key, group.length]));
      return { target_lane_id: FINAL, scored_steps: measuredTicks, approaches,
        crossed_by_approach: countBy(scored, "approach"), crossed_by_type: countBy(scored, "type"),
        head_stopped_steps_by_reason: headWait, both_heads_near_steps: simultaneousHeads,
        both_heads_stopped_steps: simultaneousStopped, receiving_first_30m_stopped_steps: receivingStopped,
        safety_events: safetyEvents,
        intervals: Object.fromEntries(Object.entries(summaries).map(([key, rows]) => [key, Object.fromEntries(
          ["headway_s", "preceding_front_to_rear_clear_s", "preceding_clear_to_next_enter_s", "next_enter_to_front_s"]
            .map(metric => [metric, statistics(rows.map(row => row[metric]).filter(value => value !== null))]))])),
        crossings: scored };
    },
  };
}

function compareCounts(ids, solo, live, transfers, evaluationStart) {
  const counts = { sumo: 0, live: 0, both: 0, sumo_only_no_transfer: 0,
    sumo_only_transferred_no_outlet: 0, sumo_only_live_before_scoring: 0,
    live_only_no_sumo_outlet: 0, live_only_sumo_before_scoring: 0 };
  for (const id of ids) {
    const a = solo.get(id), b = live.get(id);
    const inSolo = a?.time_s >= evaluationStart;
    const inLive = b?.time_s >= evaluationStart;
    if (inSolo) counts.sumo++;
    if (inLive) counts.live++;
    if (inSolo && inLive) counts.both++;
    else if (inSolo) {
      if (!transfers.has(id)) counts.sumo_only_no_transfer++;
      else if (!b) counts.sumo_only_transferred_no_outlet++;
      else counts.sumo_only_live_before_scoring++;
    } else if (inLive) {
      if (!a) counts.live_only_no_sumo_outlet++;
      else counts.live_only_sumo_before_scoring++;
    }
  }
  const soloOnly = counts.sumo_only_no_transfer + counts.sumo_only_transferred_no_outlet + counts.sumo_only_live_before_scoring;
  const liveOnly = counts.live_only_no_sumo_outlet + counts.live_only_sumo_before_scoring;
  requireValid(counts.sumo === counts.both + soloOnly && counts.live === counts.both + liveOnly, "Outlet count partition does not close");
  return counts;
}

async function main() {
  const [manifestPath, soloPath, livePath, sessionDir, extra] = process.argv.slice(2);
  requireValid((process.argv.length === 6 || process.argv.length === 7 && extra === "--final-release") && nativeCore,
    "Usage: activate Junction C++, then ankeng-handoff-attribution.mjs MANIFEST SUMO_REPORT LIVE_REPORT LIVE_DIR [--final-release]");
  const [source, standalone, live, core, transfers, actions, xml] = await Promise.all([
    loadCorridorScenario(manifestPath), json(soloPath), json(livePath),
    loadCorridorScenario(join(sessionDir, "core", "manifest.json")), json(join(sessionDir, "transfers.json")),
    readFile(join(sessionDir, "actions.jsonl"), "utf8"), readFile(join(dirname(soloPath), "crossings.xml"), "utf8"),
  ]);
  const sourceFiles = await Promise.all([source.manifest.map, source.manifest.closed_loop.demand]
    .map(file => readFile(join(dirname(manifestPath), file))));
  requireValid(live.live_handoff?.verified_ticks && live.live_handoff.actions_sha256 === sha(actions) &&
    live.live_handoff.sumo_network_sha256 === standalone.network_sha256 &&
    live.source_map_sha256 === standalone.source_map_sha256 && sha(sourceFiles[0]) === live.source_map_sha256 &&
    live.source_demand_sha256 === standalone.source_demand_sha256 && sha(sourceFiles[1]) === live.source_demand_sha256 &&
    live.warmup_minutes === standalone.warmup_minutes && core.manifest.scenario_id === live.scenario_id,
    "Sources, live session, and standalone SUMO controls must match");
  const originals = new Map(source.arrivals.toSorted((a, b) => a.tick - b.tick || (a.id < b.id ? -1 : Number(a.id > b.id)))
    .map((row, index) => [`v${index}`, row]));
  const byId = new Map(transfers.map(row => [row.id, row]));
  requireValid(byId.size === transfers.length && byId.size === live.accounting.transferred &&
    transfers.every(row => originals.get(row.sumo_id)?.id === row.id), "Live receipts do not match archived demand");
  const byTick = Map.groupBy(transfers, row => row.admitted_tick);
  for (const [tick, rows] of byTick) byTick.set(tick, rows.map(row => row.id));
  const end = source.manifest.duration_ticks * source.manifest.step_ns / 1e9;
  const solo = sumoPassages(standalone, xml, originals, live.handoff_location, end);
  const step = core.manifest.step_ns / 1e9;
  let staging;
  if (live.final_staging) {
    const reconstructed = createAnkengFinalStaging(core.map, live.final_staging.zone,
      live.articulated_audits.map(row => row.drawbar_m), source.arrivals, step, live.final_staging.mode);
    requireValid(reconstructed.screenHash === live.final_staging.screen_sha256, "Final staging screen differs from archived controls");
    staging = reconstructed.control;
  }
  const finalRelease = extra === "--final-release" ? finalReleaseObserver(core, live.warmup_minutes * 60, step, live.final_staging) : null;
  const junction = replayPassages(core, actions, byTick, live, finalRelease?.observe, staging);
  const sourceOutletCount = Object.values(standalone.accounting.by_entry_lane)
    .reduce((sum, lane) => sum + lane.passages_including_warmup[OUTLET], 0);
  // Earlier upstream reports counted any station under observed_tunnel.
  // The reported per-minute tunnel series was always scoped correctly.
  const reportedScope = live.passage_count_scope === OUTLET || !junction.has(UPSTREAM) ? junction.get(OUTLET).size :
    new Set([...junction.values()].flatMap(rows => [...rows.keys()])).size;
  requireValid(solo.get(OUTLET).size === sourceOutletCount && reportedScope === live.accounting.observed_tunnel,
    "Full-period vehicle passages do not match the archived reports");
  const demandByOrigin = Map.groupBy(source.arrivals, row => row.vd_origin.detector_id);
  const stageRows = [...demandByOrigin].map(([origin, requests]) => {
    const ids = requests.map(row => row.id);
    const soloGate = solo.get(live.handoff_location);
    const bothGate = ids.filter(id => soloGate.has(id) && byId.has(id));
    const bothSections = ids.filter(id => [solo, junction].every(engine => engine.get(UPSTREAM)?.has(id) && engine.get(OUTLET).has(id)));
    return [origin, { requests: ids.length, sumo_gate_crossings: ids.filter(id => soloGate.has(id)).length,
      live_transfers: ids.filter(id => byId.has(id)).length,
      full_outlet: compareCounts(ids, solo.get(OUTLET), junction.get(OUTLET), byId, 0),
      scored_outlet: compareCounts(ids, solo.get(OUTLET), junction.get(OUTLET), byId, live.warmup_minutes * 60),
      live_admission_minus_nominal_sumo_gate_s: statistics(bothGate.map(id =>
        byId.get(id).admitted_tick * source.manifest.step_ns / 1e9 - soloGate.get(id).time_s)),
      live_minus_sumo_detector_travel_s: statistics(bothSections.map(id =>
        (junction.get(OUTLET).get(id).time_s - junction.get(UPSTREAM).get(id).time_s) -
        (solo.get(OUTLET).get(id).time_s - solo.get(UPSTREAM).get(id).time_s))),
    }];
  });
  console.log(JSON.stringify({ engine: "junction-cpp", scenario_id: live.scenario_id, handoff_location: live.handoff_location,
    verified_ticks: live.live_handoff.verified_ticks, actions_sha256: live.live_handoff.actions_sha256,
    matched_demand_sha256: live.source_demand_sha256, by_origin: Object.fromEntries(stageRows),
    ...(finalRelease && { final_release: finalRelease.result() }) }, null, 2));
}

if (import.meta.main) await main();
