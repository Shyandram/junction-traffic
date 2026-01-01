// v0.4 T10a Step 4: runs the interchange set one run at a time and writes the gate summary as JSON. Run it under thermal-run; it runs nothing in parallel.
//   node research/v04/interchange-set.mjs --out rows.json [--types diamond,trumpet,parclo_a2] [--seeds 1,2,3] [--light 0.25]
// For every type and seed: one run (gates A1, A3 to A6, drain and the soft items) and a second run whose stream hash must equal the first (A2).
// --light <scale> adds one run per type at seed 1 with the demand multiplied by <scale> (the soft item "mean through-lane speed at light demand";
// the scale is an [assumption], the plan gives no figure for "light"). --missed-exit (T10c) sends the closed_loop.freeway block and the missed-exit continuation.
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { evaluateGates } from "./interchange-gates.mjs";
import { variantOptions } from "./cloverleaf-variants.mjs";
import { INTERCHANGE_RUN_TYPES, buildInterchangeScenario, runInterchange } from "./interchange-run.mjs";

const count = (list, key) => { const out = {}; for (const row of list) out[row[key] ?? "none"] = (out[row[key] ?? "none"] ?? 0) + 1; return out; };

// Each red_overrun event with the signal state of its movement at the decision tick (research the dilemma: a car in amber that cannot stop).
export function redOverrunRows(run, scenarioIntervals, signalGroups) {
  const groupOf = new Map(signalGroups.flatMap(group => group.movement_ids.map(id => [id, group.id])));
  const wait = new Map();
  for (const frame of run.frames) for (const a of frame.agents) wait.set(`${a.id}@${frame.tick}`, a.wait_reason);
  return run.events.filter(event => event.type === "red_overrun").map(event => {
    const group = groupOf.get(event.constraint_id) ?? null;
    const at = event.decision_tick ?? event.tick - 1;
    const interval = scenarioIntervals.find(row => row.signal_group_id === group && row.tick <= at && at < row.until_tick);
    return { agent_id: event.agent_id, tick: event.tick, lane_id: event.lane_id, constraint_id: event.constraint_id, signal_group: group, state_at_decision: interval?.state ?? null,
      ticks_into_state: interval ? at - interval.tick : null, speed_before_mps: +event.speed_before_mps.toFixed(2), contact_room_m: +event.contact_room_m.toFixed(3),
      capability_mps2: event.capability_mps2, stop_distance_needed_m: +(event.speed_before_mps ** 2 / (2 * event.capability_mps2)).toFixed(3),
      wait_reason: wait.get(`${event.agent_id}@${at}`) ?? wait.get(`${event.agent_id}@${event.tick}`) ?? null, onset: event.onset, physical: event.physical };
  });
}

function summarize(run, gates, extra) {
  const stalls = gates.A4.stalls;
  return {
    type: run.type, seed: run.seed, ...extra, exit_code: run.exit_code, stderr: run.stderr || undefined, hash: run.hash, admitted: run.admitted,
    A1: gates.A1.pass, A2: gates.A2.pass, A3: gates.A3.pass, A4: gates.A4.pass, A5_pass: gates.A5.pass, A6_pass: gates.A6.pass,
    contacts: gates.A3.contacts, tolerated_touches: gates.A3.tolerated_touches,
    stalls: stalls.map(s => ({ agent_id: s.agent_id, lane_id: s.lane_id, seconds: s.seconds, wait_reason: s.wait_reason, from_tick: s.from_tick, open_at_end: s.last_tick >= run.frames.at(-1).tick })),
    stall_by_reason: count(stalls, "wait_reason"), stall_by_lane: count(stalls, "lane_id"),
    exempt_stalls: gates.A4.exempt.length, exempt_by_reason: count(gates.A4.exempt, "wait_reason"),
    A5: gates.A5, A6: gates.A6, completion: gates.completion, drain: gates.soft.drain, soft: { mean_speed_mps: gates.soft.mean_speed_mps, mean_through_speed: gates.soft.mean_through_speed, max_lane_flow: gates.soft.max_lane_flow },
    red_overrun: gates.red_overrun, event_counts: count(run.events, "type"),
    missed_exit_events: run.events.filter(e => e.type === "missed_exit").length,
  };
}

async function main() {
  const { values } = parseArgs({ options: { out: { type: "string" }, types: { type: "string" }, seeds: { type: "string" }, light: { type: "string" }, "missed-exit": { type: "string" }, variant: { type: "string" }, "no-repeat": { type: "boolean" }, "exit-lc": { type: "string" } } });
  // T10b: --variant <name> takes the run options of research/v04/cloverleaf-variants.mjs (and replaces --missed-exit).
  const variant = values.variant ? variantOptions(values.variant) : {};
  const exit_lc = values["exit-lc"] ?? "off";
  const missed_exit = values["missed-exit"] === undefined ? false : values["missed-exit"] === "all" || values["missed-exit"] === "exit-zones" ? values["missed-exit"] : true;
  if (!values.out) throw new Error("usage: node research/v04/interchange-set.mjs --out rows.json [--types a,b] [--seeds 1,2,3] [--light 0.25] [--missed-exit exit-only|all|exit-zones]");
  const types = values.types ? values.types.split(",") : INTERCHANGE_RUN_TYPES;
  const seeds = (values.seeds ?? "1,2,3").split(",").map(Number);
  const rows = [];
  const plan = types.flatMap(type => seeds.map(seed => ({ type, seed, scale: 1 })));
  if (values.light) for (const type of types) plan.push({ type, seed: 1, scale: Number(values.light), light: true });
  for (const { type, seed, scale, light } of plan) {
    const started = Date.now();
    const options = { type, seed, missed_exit, demand_scale: scale, exit_lc, ...variant };
    const first = await runInterchange(options);
    const repeat = values["no-repeat"] ? { hash: null } : await runInterchange(options);
    const { scenario } = buildInterchangeScenario(options);
    const gates = evaluateGates({ ...first, repeat_hash: repeat.hash }, { through_lane_ids: first.through_lane_ids });
    const row = summarize(first, gates, { demand_scale: scale, missed_exit, exit_lc, variant: values.variant, light: light === true, elapsed_s: +((Date.now() - started) / 1000).toFixed(1) });
    row.red_overrun_rows = redOverrunRows(first, scenario.signalIntervals ?? [], scenario.map.signal_groups ?? []);
    rows.push(row);
    writeFileSync(values.out, JSON.stringify(rows, null, 1));
    const g = row;
    console.log(`${type}${values.variant ? ` [${values.variant}]` : ""} seed ${seed}${light ? ` light x${scale}` : ""}: A1 ${g.A1} A2 ${g.A2} A3 ${g.A3} A4 ${g.A4} (${row.stalls.length} stalls) A5 ${g.A5_pass} A6 ${g.A6_pass} completed ${row.completion.completed}/${row.admitted} drain ${row.drain.pass} (active ${row.drain.active}) missed_exit ${row.missed_exit_events} red ${row.red_overrun.count} ${row.elapsed_s}s`);
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch(error => { console.error(error.stack ?? error.message); process.exitCode = 1; });
}
