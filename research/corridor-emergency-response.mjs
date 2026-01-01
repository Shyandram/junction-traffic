import { isId, isRecord, requireValid } from "./road-map.mjs";

const EMERGENCY_ROLES = new Set(["police", "ambulance", "fire_engine", "engineering_rescue", "hazmat_response"]);
// Ground positions serve as a proxy for audibility across separate road decks.
const AUDIBLE_ELEVATION_DIFFERENCE_M = 2;
const nonnegativeRange = value => Number.isFinite(value) && value >= 0;
const nonnegativeTicks = value => Number.isSafeInteger(value) && value >= 0;
const boolean = value => typeof value === "boolean";
const compareIds = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const compareActors = (a, b) => compareIds(a.id, b.id);

export function compileEmergencyResponse(value) {
  if (value === undefined) return null;
  requireValid(isRecord(value), "Expected an emergency_response configuration");
  const { auditory_range_m = 100, visual_range_m = 65, default_reaction_ticks = 0,
    driver_profiles = [], signal_preemption = false, unsignalized_all_way_stop_priority = false } = value;
  requireValid(nonnegativeRange(auditory_range_m) && nonnegativeRange(visual_range_m) &&
    nonnegativeTicks(default_reaction_ticks) && Array.isArray(driver_profiles) && boolean(signal_preemption),
  "Invalid emergency_response configuration");
  requireValid(boolean(unsignalized_all_way_stop_priority), "Expected boolean unsignalized_all_way_stop_priority");
  const drivers = new Map();
  for (const row of driver_profiles) {
    requireValid(isRecord(row), "Expected an emergency_response driver profile");
    const { agent_id, reaction_ticks = default_reaction_ticks, complies = true, hearing = true, vision = true } = row;
    requireValid(isId(agent_id) && !drivers.has(agent_id) && nonnegativeTicks(reaction_ticks) &&
      boolean(complies) && boolean(hearing) && boolean(vision), `Invalid emergency_response driver profile: ${agent_id}`);
    drivers.set(agent_id, { reaction_ticks, complies, hearing, vision });
  }
  return { auditory_range_m, visual_range_m, signal_preemption, unsignalized_all_way_stop_priority, drivers,
    defaultDriver: { reaction_ticks: default_reaction_ticks, complies: true, hearing: true, vision: true } };
}

export function prepareEmergencyUpdates(rows, knownRoles, config) {
  if (rows === undefined) return new Map();
  requireValid(Array.isArray(rows), "Expected an emergency_signals array");
  requireValid(config || rows.length === 0, "emergency_signals require an emergency_response configuration");
  const updates = new Map();
  for (const row of rows) {
    requireValid(isRecord(row), "Expected an emergency_signals snapshot");
    const { agent_id, active, siren, lights } = row;
    requireValid(isId(agent_id) && EMERGENCY_ROLES.has(knownRoles.get(agent_id)) && !updates.has(agent_id) &&
      boolean(active) && boolean(siren) && boolean(lights) && (active || (!siren && !lights)),
    `Invalid emergency_signals snapshot: ${agent_id}`);
    updates.set(agent_id, { agent_id, active, siren, lights });
  }
  return updates;
}

function detectWarning(config, driver, source, signal, profile, { visible, audible }) {
  const dx = source.position_m[0] - driver.position_m[0];
  const dy = source.position_m[1] - driver.position_m[1];
  const dz = source.position_m[2] - driver.position_m[2];
  const distance = Math.hypot(dx, dy, dz);
  const heard = signal.siren && profile.hearing && config.auditory_range_m > 0 &&
    distance <= config.auditory_range_m && Math.abs(dz) <= AUDIBLE_ELEVATION_DIFFERENCE_M &&
    (audible?.(driver, source) ?? true);
  const seen = signal.lights && profile.vision && config.visual_range_m > 0 && distance <= config.visual_range_m &&
    (driver.yaw_rad === undefined || dx * Math.cos(driver.yaw_rad) + dy * Math.sin(driver.yaw_rad) >= 0) &&
    (visible?.(driver, source) ?? true);
  return { heard, seen };
}

export function advanceEmergencyResponse(config, previous, updates, actors, tick, events, hooks = {}) {
  if (!config) return null;
  const signals = new Map(previous?.signals);
  if (hooks.signalIds) {
    for (const id of signals.keys()) if (!hooks.signalIds.has(id)) signals.delete(id);
  }
  for (const id of [...updates.keys()].sort(compareIds)) {
    if (hooks.signalIds && !hooks.signalIds.has(id)) continue;
    const signal = updates.get(id);
    const prior = signals.get(id);
    signals.set(id, signal);
    if (!prior || prior.active !== signal.active || prior.siren !== signal.siren || prior.lights !== signal.lights) {
      events.push({ type: "emergency_signal_changed", tick, ...signal });
    }
  }

  const awareness = new Map();
  const readyByDriver = new Map();
  const sources = actors.filter(actor => {
    const signal = signals.get(actor.id);
    return signal?.active && (signal.siren || signal.lights) && EMERGENCY_ROLES.has(actor.response_role);
  }).sort(compareActors);
  const drivers = sources.length ? [...actors].sort(compareActors) : [];
  for (const driver of drivers) {
    if (driver.type === "pedestrian" || signals.get(driver.id)?.active) continue;
    const agent_id = driver.id;
    const profile = config.drivers.get(agent_id) ?? config.defaultDriver;
    const notices = new Map();
    const ready = [];
    const priorNotices = previous?.awareness.get(agent_id);
    const priorReady = previous?.readyByDriver.get(agent_id);
    for (const source of sources) {
      if (source.id === agent_id) continue;
      const emergency_agent_id = source.id;
      const signal = signals.get(emergency_agent_id);
      const { heard, seen } = detectWarning(config, driver, source, signal, profile, hooks);
      if (!heard && !seen) continue;
      const prior = priorNotices?.get(emergency_agent_id);
      const noticed_tick = prior?.noticed_tick ?? tick;
      const complies = profile.complies;
      const ready_tick = complies ? noticed_tick + profile.reaction_ticks : null;
      const notice = { heard, seen, noticed_tick, ready_tick, complies };
      const event = { tick, agent_id, emergency_agent_id, ...notice };
      notices.set(emergency_agent_id, notice);
      if (!prior) events.push({ type: "emergency_warning_noticed", ...event });
      if (signal.siren && complies && tick - noticed_tick >= profile.reaction_ticks) {
        ready.push(emergency_agent_id);
        if (!priorReady?.includes(emergency_agent_id)) events.push({ type: "emergency_driver_ready", ...event });
      }
    }
    if (notices.size) awareness.set(agent_id, notices);
    if (ready.length) readyByDriver.set(agent_id, ready);
  }
  for (const [agent_id, notices] of previous?.awareness ?? []) {
    for (const emergency_agent_id of notices.keys()) {
      if (!awareness.get(agent_id)?.has(emergency_agent_id)) {
        events.push({ type: "emergency_warning_cleared", tick, agent_id, emergency_agent_id });
      }
    }
  }
  return { signals, awareness, readyByDriver };
}
