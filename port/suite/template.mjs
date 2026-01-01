// v0 template plumbing (AV port P1, Task 3). A template is a Task 1 conversion (`CONVERTERS[sourceId]()`) plus seeded
// background demand that stands in for the stripped source rows, an ego entry window and a signal-offset rule. Every number
// a template uses is in its `provenance` map, with a `source` or an `assumed` reason.
import { createHash } from "node:crypto";

import { canonicalJson } from "../../studio/lab/provenance.mjs";
import { corridorVehicleProfile } from "../../research/corridor-world.mjs";
import { createDemand } from "../demand.mjs";
import { createRng, deriveSeed } from "../seeds.mjs";
import { CONVERTERS, EGO_ID, SOURCE_ROWS } from "./conversion-probe.mjs";

// Ruling P8 (.superpowers/sdd/2026-11-24-av-port-p1/progress.md): emergency variants stay out of ordinary demand; they
// appear only where a template scripts them.
export const EMERGENCY_VARIANTS = Object.freeze(["car.police", "car.ambulance"]);
// Plan call, assumed: the ego enters within ±50 ticks (±5 s at the 0.1 s corridor step) of its anchor. Wide enough that the
// seed moves the ego's phase against the signals and the other traffic, narrow enough that it still meets the template's event
// at about the source's timing.
export const EGO_WINDOW_HALF_WIDTH_TICKS = 50;
const EGO_WINDOW_REASON = `plan call: ±${EGO_WINDOW_HALF_WIDTH_TICKS} ticks around the anchor, clipped at tick 1`;
// The plan's Task 3 interface (limits) and Task 1's probe limit.
const LIMITS = Object.freeze({ egoBlockedS: 180, entryCapTicks: 600 });
const RULING_P8 = "Ruling P8 (.superpowers/sdd/2026-11-24-av-port-p1/progress.md, Task 3 dispatch)";

const sha256Hex = text => createHash("sha256").update(text).digest("hex");
const sourceFile = origin => origin.replace(/:\d+$/, "");

// Background entrances: one per (start lane, end lane, class, desired speed) group of stripped source rows. A sum of
// independent Poisson streams is a Poisson stream at the summed rate with the same class and end-lane split, so this keeps the
// source's lane mix (sourceDemand.entrances[lane].shares) and its end-lane split, which createDemand would otherwise draw
// uniformly, and each class keeps its own source speed.
// With `carrySourceEntry`, rows also group by their entry front and speed, which the entrance's arrivals then take.
function groupRows(rows, carrySourceEntry) {
  const groups = new Map();
  for (const row of rows) {
    const entry = carrySourceEntry && (row.entry_front_s_m !== undefined || row.entry_speed_mps !== undefined) ?
      `@${row.entry_front_s_m ?? ""}m${row.entry_speed_mps ?? ""}mps` : "";
    const key = `bg:${row.start_lane_id}>${row.end_lane_id}:${row.type}:${row.desired_mps}${entry}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
}

export function defineTemplate(spec, moduleUrl) {
  const { id, family, title, sourceId, excludeRows = {}, restoreActors = {}, rateOverrides = {}, egoWindow = {}, signalCycle,
    excludeVariants = {}, carrySourceEntry = false, fieldEntrances = [], meetingActor = null } = spec;
  const converted = CONVERTERS[sourceId]();
  const { scenario, sourceDemand, ego } = converted;
  const row = SOURCE_ROWS.find(item => item.sourceId === sourceId);
  const origin = sourceDemand.origin;
  const durationS = sourceDemand.duration_s;
  const provenance = {};
  const cite = (key, value, kind, text, extra = {}) => { provenance[key] = { value, [kind]: text, ...extra }; };

  // Rows that are not replayed as demand.
  for (const rowId of [...Object.keys(excludeRows), ...Object.keys(restoreActors)]) {
    if (!sourceDemand.rows.some(item => item.id === rowId)) throw new Error(`${id}: no source row ${rowId}`);
  }
  cite("excluded_rows", Object.keys(excludeRows), "source",
    Object.keys(excludeRows).length ? Object.entries(excludeRows).map(([rowId, why]) => `${rowId}: ${why}`).join("; ") : "none");
  // Scripted actors this template restores from the stripped rows (into the script, at their source tick).
  const restored = sourceDemand.rows.filter(item => Object.hasOwn(restoreActors, item.id));
  const script = structuredClone(converted.script);
  for (const { tick, ...arrival } of restored) {
    let action = script.find(item => item.target_tick === tick);
    if (!action) script.push(action = { target_tick: tick });
    (action.arrivals ??= []).push({ ...arrival, entry_front_s_m: arrival.entry_front_s_m ?? corridorVehicleProfile(arrival.type).length });
  }
  script.sort((a, b) => a.target_tick - b.target_tick);
  if (restored.length) {
    cite("restored_actors", restored.map(item => item.id), "assumed",
      Object.entries(restoreActors).map(([rowId, why]) => `${rowId}: ${why}`).join("; "));
  }

  const skip = new Set([...Object.keys(excludeRows), ...Object.keys(restoreActors)]);
  const entrances = [];
  const entryOverrides = {};
  for (const [entranceId, rows] of groupRows(sourceDemand.rows.filter(item => !skip.has(item.id)), carrySourceEntry)) {
    const [first] = rows;
    const rowIds = rows.map(item => item.id);
    const lane = sourceDemand.entrances[first.start_lane_id];
    const override = rateOverrides[entranceId];
    const extra = excludeVariants[first.type];
    const excluded = [...(first.type === "car" ? EMERGENCY_VARIANTS : []), ...(extra?.variants ?? [])];
    const entrance = {
      id: entranceId, start_lane_id: first.start_lane_id, end_lane_ids: [first.end_lane_id],
      rate_veh_per_h: override ? override.rate_veh_per_h : rows.length * 3600 / durationS,
      class_shares: { [first.type]: 1 }, desired_mps: first.desired_mps,
      ...(excluded.length && { exclude_variants: excluded }),
    };
    entrances.push(entrance);
    const at = name => `entrances.${entranceId}.${name}`;
    if (override) cite(at("rate_veh_per_h"), entrance.rate_veh_per_h, "assumed", override.assumed, { rows: rowIds });
    else {
      cite(at("rate_veh_per_h"), entrance.rate_veh_per_h, "source", `${rows.length} source rows over the ${durationS} s source ` +
        `duration (${origin}; demand citation: ${sourceDemand.citation}); a lead from hand-placed arrivals, not a measured rate`,
      { rows: rowIds });
    }
    cite(at("class_shares"), entrance.class_shares, "source", `class of the source rows; with the other entrances on ` +
      `${first.start_lane_id} it reproduces the source lane mix ${JSON.stringify(lane.shares)} (${origin})`);
    cite(at("desired_mps"), entrance.desired_mps, "source", `desired_mps of source rows ${rowIds.join(", ")} (${origin})`);
    cite(at("end_lane_ids"), entrance.end_lane_ids, "source", `end lane of the source rows (${origin})`);
    cite(at("exclude_variants"), entrance.exclude_variants ?? null, "source", [first.type === "car" && RULING_P8, extra?.reason]
      .filter(Boolean).join("; ") || "nothing excluded at this entrance");
    if (carrySourceEntry) {
      const entry = Object.fromEntries(["entry_front_s_m", "entry_speed_mps"].filter(key => first[key] !== undefined)
        .map(key => [key, first[key]]));
      if (Object.keys(entry).length) {
        entryOverrides[entranceId] = entry;
        cite(at("entry"), entry, "source", `entry front and speed of source rows ${rowIds.join(", ")} (${origin})`);
      }
    }
  }
  // Entrances backed by field data or a stated assumption rather than by stripped source rows (no `rows`).
  for (const { entrance: given, cites, entry } of fieldEntrances) {
    const entrance = { ...given, ...(given.class_shares.car > 0 && { exclude_variants: [...EMERGENCY_VARIANTS] }) };
    entrances.push(entrance);
    if (entry) {
      entryOverrides[entrance.id] = entry.value;
      cite(`entrances.${entrance.id}.entry`, entry.value, entry.kind, entry.text);
    }
    for (const name of ["rate_veh_per_h", "class_shares", "desired_mps", "end_lane_ids"]) {
      const [kind, text] = cites[name];
      cite(`entrances.${entrance.id}.${name}`, entrance[name], kind, text, name === "rate_veh_per_h" ? { rows: [] } : {});
    }
    cite(`entrances.${entrance.id}.exclude_variants`, entrance.exclude_variants ?? null, "source",
      entrance.exclude_variants ? RULING_P8 : "nothing excluded at this entrance");
  }
  if (!entrances.length) cite("entrances", [], "source", "no source rows remain to replay as demand");
  if (fieldEntrances.some(item => item.entry)) {
    cite("demand_entry", "per entrance (entrances.*.entry)", "source", "field entrances enter at their field speed");
  } else if (carrySourceEntry) {
    cite("demand_entry", "source entry front and speed per entrance", "source", "each entrance takes the entry front and " +
      `speed of its source rows (entrances.*.entry, ${origin})`);
  } else {
    cite("demand_entry", "lane start, from rest", "assumed", "createDemand's core default (entry_front_s_m = vehicle length, " +
      "research/corridor-world.mjs:2127; entry speed 0, research/corridor-world.mjs:335); the source rows' hand-placed entry " +
      "fronts and speeds staged fixed timings and are not carried over");
  }
  cite("duration_ticks", scenario.manifest.duration_ticks, "source", `manifest.duration_ticks of the source scenario (${row.file})`);

  // Ego entry window: anchored on the source tick of the arrival the ego mirrors, unless the template names another anchor.
  const mirrored = sourceDemand.ego_like === null ? null : sourceDemand.rows.find(item => item.id === sourceDemand.ego_like);
  const anchor = egoWindow.anchorTick ?? mirrored?.tick;
  if (!Number.isSafeInteger(anchor)) throw new Error(`${id}: the ego window needs an anchor tick`);
  const anchorWhy = egoWindow.anchorTick !== undefined ? egoWindow.anchorReason :
    `anchor: tick ${anchor} of ${mirrored.id}, the source arrival the ego mirrors (${origin})`;
  const egoEntryWindowTicks = [Math.max(1, anchor - EGO_WINDOW_HALF_WIDTH_TICKS),
    Math.min(anchor + EGO_WINDOW_HALF_WIDTH_TICKS, egoWindow.lastTick ?? Infinity)];
  cite("ego_entry_window_ticks", egoEntryWindowTicks, "assumed",
    `${EGO_WINDOW_REASON}; ${anchorWhy}${egoWindow.lastTick !== undefined ? `; ${egoWindow.lastReason}` : ""}`);
  cite("ego", ego, "source", `${sourceDemand.ego_basis} (Task 1 converter, ${origin})`);

  const signalCycleTicks = signalCycle.ticks;
  cite("signal_cycle_ticks", signalCycleTicks, signalCycle.assumed ? "assumed" : "source", signalCycle.assumed ?? signalCycle.source);
  const hasDriverProfiles = scenario.manifest.closed_loop.driver_profiles !== undefined;
  cite("driver_profiles", hasDriverProfiles, "source", hasDriverProfiles ? "closed_loop.driver_profiles of the source scenario" :
    "the source scenario has no closed_loop.driver_profiles, so the driver_profiles sub-seed is not applied");

  // A scripted actor that copies a source row and enters at a seeded offset from the ego's entry tick (sub-seed "meeting").
  let meeting = null;
  if (meetingActor) {
    const like = sourceDemand.rows.find(item => item.id === meetingActor.like);
    if (!like) throw new Error(`${id}: the meeting actor mirrors a missing row ${meetingActor.like}`);
    const { tick, ...arrival } = like;
    meeting = { arrival: { ...arrival, id: meetingActor.id }, offsetTicks: meetingActor.offsetTicks };
    cite("meeting_actor", meeting.arrival, "source", `copy of source row ${like.id} (${origin}) with id ${meetingActor.id}`);
    cite("meeting_offset_ticks", meeting.offsetTicks, "source", meetingActor.reason);
  }

  const sources = [...new Set([row.file, sourceFile(origin), ...(spec.extraSources ?? [])])];
  return Object.freeze({ id, family, title, sources, sourceId, modulePath: moduleUrl,
    converted: { ...converted, script }, entrances, entryOverrides, meeting, egoEntryWindowTicks, signalCycleTicks, hasDriverProfiles,
    provenance });
}

// The signal plan advanced by `offset` ticks: the state at tick t is the source state at (t + offset) mod cycle. Only for
// plans that repeat with `cycle` from tick 0 (the suite test checks this per template); the span ends where the source's does.
export function shiftSignalPlan(intervals, cycle, offset) {
  const end = Math.max(...intervals.map(item => item.until_tick));
  const out = [];
  for (const group of [...new Set(intervals.map(item => item.signal_group_id))]) {
    const rows = intervals.filter(item => item.signal_group_id === group);
    const at = tick => rows.find(item => item.tick <= tick && tick < item.until_tick);
    let current = null;
    for (let tick = 0; tick < end; tick++) {
      const { state, source } = at((tick + offset) % cycle);
      if (current && current.state === state && current.source === source) current.until_tick = tick + 1;
      else out.push(current = { signal_group_id: group, tick, until_tick: tick + 1, state, source });
    }
  }
  return out;
}

// buildFromTemplate(template, seed): the scenario, the per-tick boundary input and the ego for one master seed.
export function buildFromTemplate(template, seed) {
  if (!Number.isSafeInteger(seed) || seed < 0) throw new Error(`seed must be a non-negative integer: ${seed}`);
  const { converted, entrances, entryOverrides = {}, meeting = null, egoEntryWindowTicks: [first, last], signalCycleTicks,
    hasDriverProfiles } = template;
  const scenario = structuredClone(converted.scenario);
  const { step_ns: stepNs, duration_ticks: durationTicks } = scenario.manifest;
  const subSeeds = { master: seed, demand: deriveSeed(seed, "demand"), driver_profiles: null, signal_offset: null,
    ego_entry: deriveSeed(seed, "ego_entry"), meeting: null };

  if (hasDriverProfiles) {
    subSeeds.driver_profiles = deriveSeed(seed, "driver_profiles");
    scenario.manifest.closed_loop.driver_profiles.seed = subSeeds.driver_profiles;
  }
  let signalOffsetTicks = null;
  if (signalCycleTicks !== null) {
    subSeeds.signal_offset = deriveSeed(seed, "signal_offset");
    signalOffsetTicks = Math.floor(createRng(subSeeds.signal_offset)() * signalCycleTicks);
    scenario.signalIntervals = shiftSignalPlan(scenario.signalIntervals, signalCycleTicks, signalOffsetTicks);
  }
  const entryTick = first + Math.floor(createRng(subSeeds.ego_entry)() * (last - first + 1));

  const schedule = new Map();
  const input = tick => {
    if (!schedule.has(tick)) schedule.set(tick, { target_tick: tick });
    return schedule.get(tick);
  };
  for (const { target_tick: tick, ...action } of converted.script) Object.assign(input(tick), structuredClone(action));
  (input(entryTick).arrivals ??= []).push(structuredClone(converted.ego));
  let meetingTick = null;
  if (meeting) {
    // The offset is drawn uniformly in the window, cut so that the actor's tick is at least 1.
    subSeeds.meeting = deriveSeed(seed, "meeting");
    const low = Math.max(meeting.offsetTicks[0], 1 - entryTick), high = meeting.offsetTicks[1];
    meetingTick = entryTick + low + Math.floor(createRng(subSeeds.meeting)() * (high - low + 1));
    (input(meetingTick).arrivals ??= []).push(structuredClone(meeting.arrival));
  }
  for (const [tick, rows] of demandArrivals(template, subSeeds.demand)) (input(tick).arrivals ??= []).push(...rows);
  const sorted = new Map([...schedule].sort(([a], [b]) => a - b));
  const egoArrival = converted.ego;
  if (egoArrival.id !== EGO_ID) throw new Error(`${template.id}: the ego arrival must have id ${EGO_ID}`);
  return {
    scenario, schedule: sorted,
    ego: { id: EGO_ID, entryTick, route: { start_lane_id: egoArrival.start_lane_id, end_lane_id: egoArrival.end_lane_id } },
    limits: { durationTicks, ...LIMITS },
    scenarioSha256: sha256Hex(canonicalJson({ scenario, schedule: [...sorted] })),
    subSeeds, signalOffsetTicks, meetingTick,
    // The template's fixed signal cycle (null for one-shot timelines); Episode.runOut extends the plan with it.
    signalCycleTicks,
  };
}

// The template's background demand as boundary arrivals: createDemand at `demandSeed`, without `variant` (provenance only;
// the boundary accepts no such field, research/corridor-boundary.mjs:12), with each entrance's source entry where carried.
export function demandArrivals(template, demandSeed) {
  const { step_ns: stepNs, duration_ticks: durationTicks } = template.converted.scenario.manifest;
  const demand = createDemand({ entrances: template.entrances, seed: demandSeed, stepNs, durationTicks });
  const overrides = template.entryOverrides ?? {};
  return new Map([...demand].map(([tick, rows]) => [tick, rows.map(({ variant, ...arrival }) => {
    const entranceId = arrival.id.replace(/-\d+$/, "");
    return { ...arrival, ...overrides[entranceId] };
  })]));
}
