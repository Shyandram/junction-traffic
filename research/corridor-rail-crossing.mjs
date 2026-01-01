import { indexIds, isRecord, requireValid } from "./road-map.mjs";
import { intervalAt, PERMISSIVE_GREEN } from "./signal-timeline.mjs";

const fields = new Set(["id", "movement_ids", "exit_buffer_m", "approach_speed_mps", "trains", "signal_preemption", "track_bands",
  "obstruction_detectors"]);
const trainFields = new Set(["id", "warning_tick", "enter_tick", "exit_tick", "reopen_tick", "preemption_tick", "track_id"]);
const preemptionFields = new Set(["clearance_signal_group_id", "hold_signal_group_ids", "yellow_ticks", "transfer_all_red_ticks",
  "release_all_red_ticks", "hold_entry_movement_ids"]);
const detectorFields = new Set(["id", "track_id", "period_ticks", "phase_ticks", "confirmation_samples", "enabled", "delivery"]);

function trainTimeline(trains, crossingId, hasPreemption, trackIds) {
  indexIds(trains, `rail train at ${crossingId}`);
  const edges = new Map();
  for (const train of trains) {
    const { id, warning_tick: warning, enter_tick: enter, exit_tick: exit, reopen_tick: reopen = exit, preemption_tick: notice } = train;
    requireValid(Object.keys(train).every(key => trainFields.has(key)) && [warning, enter, exit, reopen].every(Number.isSafeInteger) &&
      0 <= warning && warning < enter && enter < exit && exit <= reopen, `Invalid rail train interval for ${id} at ${crossingId}`);
    requireValid(notice === undefined || hasPreemption && Number.isSafeInteger(notice) && 0 <= notice && notice <= warning,
      `Invalid rail preemption tick for ${id} at ${crossingId}`);
    requireValid(trackIds ? trackIds.has(train.track_id) : train.track_id === undefined,
      `Invalid rail track ID for train ${id} at ${crossingId}`);
    for (const [tick, from, to] of [[warning, null, "warning"], [enter, "warning", "occupied"],
      [exit, "occupied", "recovery"], [reopen, "recovery", null]]) {
      if (!edges.has(tick)) edges.set(tick, []);
      edges.get(tick).push({ id, from, to });
    }
  }
  const ticks = [...edges.keys()].sort((a, b) => a - b);
  const active = { warning: new Set(), occupied: new Set(), recovery: new Set() };
  return ticks.map((tick, index) => {
    for (const { id, from, to } of edges.get(tick)) {
      if (from) active[from].delete(id);
      if (to) active[to].add(id);
    }
    const phase = active.occupied.size ? "occupied" : active.warning.size ? "warning" : active.recovery.size ? "recovery" : "open";
    return { tick, until_tick: ticks[index + 1] ?? Infinity, phase, train_ids: [...active.occupied].sort() };
  });
}

function compileTrackBands(rows, ids, movements, buildRoute, crossingId) {
  const trackIds = indexIds(rows, `rail track band at ${crossingId}`);
  requireValid(trackIds.size > 0, `Expected rail track bands at ${crossingId}`);
  const byMovement = new Map(ids.map(id => [id, []]));
  const lengths = new Map(ids.map(id => {
    const move = movements.get(id);
    const [transition] = buildRoute([move.incoming_lane_id, move.outgoing_lane_id]).transitions;
    return [id, transition.exit - transition.entry];
  }));
  for (const row of rows) {
    const { id, ranges } = row;
    requireValid(Object.keys(row).length === 2 && Array.isArray(ranges) && ranges.length > 0 &&
      new Set(ranges.map(range => range?.movement_id)).size === ranges.length,
      `Invalid rail track band ranges for ${id} at ${crossingId}`);
    for (const range of ranges) {
      requireValid(isRecord(range) && Object.keys(range).length === 3, `Invalid rail track band range for ${id}`);
      const { movement_id: movement, start_s_m: start, end_s_m: end } = range;
      requireValid(Number.isFinite(start) && Number.isFinite(end) && 0 <= start && start < end && end <= lengths.get(movement),
        `Invalid rail track band limits for ${id} at ${crossingId}`);
      byMovement.get(movement).push({ id, start, end });
    }
  }
  requireValid([...byMovement.values()].every(bands => bands.length), `Rail track bands must cover every controlled movement at ${crossingId}`);
  return { trackIds, byMovement };
}

function compileObstructionDetectors(rows, tracks, crossingId) {
  indexIds(rows, `rail obstruction detector at ${crossingId}`);
  return rows.flatMap(row => {
    const { id, track_id, period_ticks, phase_ticks = 0, confirmation_samples = 1, enabled = true, delivery } = row;
    requireValid(Object.keys(row).every(key => detectorFields.has(key)) && tracks?.has(track_id) &&
      Number.isSafeInteger(period_ticks) && period_ticks > 0 &&
      Number.isSafeInteger(phase_ticks) && phase_ticks >= 0 && phase_ticks < period_ticks && typeof enabled === "boolean" &&
      Number.isSafeInteger(confirmation_samples) && confirmation_samples > 0 &&
      (delivery === "local" || delivery === "train_channel"), `Invalid rail obstruction detector ${id} at ${crossingId}`);
    return enabled ? [{ id, track_id, period_ticks, phase_ticks, confirmation_samples, delivery }] : [];
  });
}

function preemptionTimeline(trains, crossingId, config, ids, movements, permitted, signals, claimed) {
  requireValid(isRecord(config) && Object.keys(config).every(key => preemptionFields.has(key)), `Invalid rail signal preemption at ${crossingId}`);
  const { clearance_signal_group_id: clear, hold_signal_group_ids: hold, yellow_ticks: yellow,
    transfer_all_red_ticks: transfer, release_all_red_ticks: release, hold_entry_movement_ids: holdEntries = [] } = config;
  requireValid(Array.isArray(hold) && new Set([clear, ...hold]).size === hold.length + 1 &&
    [clear, ...hold].every(id => signals.has(id) && !claimed.has(id)) &&
    [yellow, transfer, release].every(ticks => Number.isSafeInteger(ticks) && ticks > 0),
  `Invalid or overlapping rail signal preemption groups or timing at ${crossingId}`);
  requireValid(Array.isArray(holdEntries) && new Set(holdEntries).size === holdEntries.length &&
    [...holdEntries].every(id => ids.includes(id)), `Invalid rail preemption entry hold at ${crossingId}`);
  const outlets = new Set(ids.map(id => movements.get(id).outgoing_lane_id));
  const clearMovements = [...permitted].filter(([, p]) => p.groupId === clear).map(([id]) => movements.get(id));
  requireValid(clearMovements.length > 0 && clearMovements.every(move => outlets.has(move.incoming_lane_id) && !ids.includes(move.id)),
    `Rail preemption clearance signal must control the downstream road at ${crossingId}`);
  for (const move of clearMovements) {
    const conflicts = new Set([...(move.conflict_movement_ids ?? []), ...permitted.get(move.id).conflicts]);
    for (const other of movements.values()) if (other.conflict_movement_ids?.includes(move.id)) conflicts.add(other.id);
    requireValid([...conflicts].every(id => hold.includes(permitted.get(id)?.groupId)),
      `Rail preemption must hold every conflicting downstream movement at ${crossingId}`);
  }

  const groups = [clear, ...hold];
  for (const id of groups) claimed.add(id);
  const vehicleGroups = new Set([...permitted.values()].map(permit => permit.groupId));
  const episodes = [];
  const calls = trains.map(({ warning_tick, preemption_tick: start = warning_tick, exit_tick, reopen_tick: end = exit_tick }) => ({ start, end }));
  for (const { start, end } of calls.sort((a, b) => a.start - b.start)) {
    requireValid(Number.isSafeInteger(start + yellow + transfer) && Number.isSafeInteger(end + yellow + release),
      `Invalid rail preemption timing at ${crossingId}`);
    const last = episodes.at(-1);
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else episodes.push({ start, end });
  }
  const windows = [];
  const red = Object.fromEntries(groups.map(id => [id, "red"]));
  function add(tick, until_tick, phase, command_overrides) {
    if (tick < until_tick) windows.push({ tick, until_tick, phase, command_overrides,
      ...(phase === "clearance" && holdEntries.length && { held_entry_movement_ids: [...holdEntries] }) });
  }
  for (const [{ start, end }, next] of episodes.map((row, index) => [row, episodes[index + 1]?.start ?? Infinity])) {
    const prior = windows.at(-1)?.until_tick === start ? windows.at(-1).command_overrides : null;
    const entering = Object.fromEntries(groups.map(id => {
      const state = prior?.[id] ?? intervalAt(signals.get(id), start - 1)?.state;
      return [id, vehicleGroups.has(id) && (state === "green" || state === PERMISSIVE_GREEN || state === "yellow") ? "yellow" : "red"];
    }));
    const allRed = Math.min(end, start + yellow);
    const clearance = Math.min(end, start + yellow + transfer);
    add(start, allRed, "yellow", entering);
    add(allRed, clearance, "all_red", red);
    add(clearance, end, "clearance", { ...red, [clear]: "green" });
    const releaseStart = clearance < end ? Math.min(next, end + yellow) : end;
    add(end, releaseStart, "release_yellow", { ...red, [clear]: "yellow" });
    add(releaseStart, Math.min(next, releaseStart + release), "release", red);
  }
  return windows;
}

export function compileRailCrossings(rows, movements, permitted, signals, buildRoute, tolerance) {
  indexIds(rows, "rail crossing");
  if (!rows.length) return null;
  const preemptionSignals = new Set();
  const groups = rows.map(row => {
    const { id, movement_ids: ids, exit_buffer_m: exitBuffer = 0, approach_speed_mps: approachSpeed, trains } = row;
    requireValid(Object.keys(row).every(key => fields.has(key)) && Array.isArray(ids) && ids.length > 0 &&
      new Set(ids).size === ids.length && Array.from(ids).every(move => movements.has(move) && !permitted.get(move)?.railCrossing) &&
      Number.isFinite(exitBuffer) && exitBuffer >= 0 && (approachSpeed === undefined || Number.isFinite(approachSpeed) && approachSpeed > 0),
    `Invalid rail crossing ${id}`);
    const bands = row.track_bands === undefined ? undefined : compileTrackBands(row.track_bands, ids, movements, buildRoute, id);
    const timeline = trainTimeline(trains, id, row.signal_preemption !== undefined, bands?.trackIds);
    const preemption = row.signal_preemption === undefined ? undefined :
      preemptionTimeline(trains, id, row.signal_preemption, ids, movements, permitted, signals, preemptionSignals);
    const trainTracks = bands && new Map(trains.map(train => [train.id, train.track_id]));
    const detectors = row.obstruction_detectors === undefined ? [] : compileObstructionDetectors(row.obstruction_detectors, bands?.trackIds, id);
    const group = { id, exitBuffer, approachSpeed, timeline, preemption, bands: bands?.byMovement, trainTracks,
      detectors, trains: detectors.length ? trains.map(({ id, track_id, warning_tick, enter_tick }) => ({ id, track_id, warning_tick, enter_tick })) : [] };
    for (const movement of ids) {
      const permit = permitted.get(movement) ?? { conflicts: new Set() };
      permit.railCrossing = group;
      permitted.set(movement, permit);
    }
    return group;
  });

  function at(tick) {
    return new Map(groups.map(({ id, timeline, preemption, trainTracks }) => {
      const active = intervalAt(timeline, tick);
      const signal = preemption && intervalAt(preemption, tick);
      const { phase, command_overrides, held_entry_movement_ids } = signal ?? {};
      const train_ids = active?.train_ids ?? [];
      return [id, { id, phase: active?.phase ?? "open", train_ids,
        ...(trainTracks && { occupied_track_ids: [...new Set(train_ids.map(id => trainTracks.get(id)))].sort() }),
        ...(signal && { signal_preemption: { phase, command_overrides,
          ...(held_entry_movement_ids && { held_entry_movement_ids }) } }) }];
    }));
  }

  function recordOccupancy(occupants, crossing, movement, actor, from, until) {
    if (!occupants.has(crossing.id)) occupants.set(crossing.id, new Map());
    const byTrack = occupants.get(crossing.id);
    const bands = crossing.bands?.get(movement);
    const tracks = bands ? bands.filter(({ start, end }) => Math.min(until, end) - Math.max(from, start) > tolerance)
      .map(band => band.id) : [undefined];
    for (const track of tracks) {
      if (!byTrack.has(track)) byTrack.set(track, new Set());
      byTrack.get(track).add(actor);
    }
  }

  function emitChanges(previous, next, railOccupants, tick, events, previousStreaks) {
    const streaks = new Map(previousStreaks);
    for (const { id, trainTracks, detectors, trains } of groups) {
      const before = previous.get(id);
      const state = next.get(id);
      if (before.phase !== state.phase) events.push({ type: "rail_crossing_phase", crossing_id: id, phase: state.phase });
      const phase = state.signal_preemption?.phase ?? "inactive";
      if (phase !== (before.signal_preemption?.phase ?? "inactive")) {
        const hold = state.signal_preemption?.held_entry_movement_ids;
        events.push({ type: "rail_signal_preemption_phase", crossing_id: id, phase,
          ...(state.signal_preemption && { command_overrides: { ...state.signal_preemption.command_overrides } }),
          ...(hold && { held_entry_movement_ids: [...hold] }) });
      }
      for (const detector of detectors) {
        const { id: detector_id, track_id, period_ticks, phase_ticks, confirmation_samples, delivery } = detector;
        if (tick % period_ticks !== phase_ticks) continue;
        const agent_ids = [...(railOccupants.get(id)?.get(track_id) ?? [])].sort();
        const details = { crossing_id: id, detector_id, track_id, agent_ids };
        const occupied = agent_ids.length > 0;
        const occupied_sample_streak = occupied ? (streaks.get(detector) ?? 0) + 1 : 0;
        if (confirmation_samples > 1) {
          if (occupied) streaks.set(detector, occupied_sample_streak);
          else streaks.delete(detector);
        }
        events.push({ type: "rail_obstruction_sample", ...details, status: occupied ? "occupied" : "clear",
          ...(confirmation_samples > 1 && { occupied_sample_streak, confirmation_samples }) });
        if (occupied_sample_streak < confirmation_samples || delivery !== "train_channel") continue;
        const train_ids = trains.filter(train => train.track_id === track_id && train.warning_tick <= tick && tick < train.enter_tick)
          .map(train => train.id).sort();
        if (train_ids.length) events.push({ type: "rail_obstruction_alert", ...details, train_ids });
      }
      const arrivals = state.train_ids.filter(train => !before.train_ids.includes(train));
      if (!arrivals.length) continue;
      for (const train_id of arrivals) {
        const track = trainTracks?.get(train_id);
        const details = { crossing_id: id, train_id, ...(track === undefined ? {} : { track_id: track }) };
        const occupants = railOccupants.get(id)?.get(track);
        events.push({ type: "rail_crossing_train_enter", ...details });
        if (occupants?.size) events.push({ type: "rail_crossing_train_conflict", ...details, agent_ids: [...occupants].sort() });
      }
    }
    return streaks;
  }
  return { at, emitChanges, preemptionSignals, recordOccupancy };
}

export function railApproachSpeed(agent, front, { railControl, permits, dt }, braking) {
  if (!railControl) return Infinity;
  const rear = front - agent.profile.length;
  let limit = Infinity;
  for (const { entry, exit, movementId } of agent.route.transitions) {
    const target = permits.get(movementId)?.railCrossing?.approachSpeed;
    if (target === undefined || rear >= exit) continue;
    const distance = Math.max(0, entry - front);
    const brakingStep = braking * dt;
    const allowed = Math.sqrt(brakingStep ** 2 + target ** 2 + 2 * braking * distance) - brakingStep;
    limit = Math.min(limit, Math.max(target, allowed));
  }
  return limit;
}
