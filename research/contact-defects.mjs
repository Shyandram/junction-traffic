// Flow comparisons against crash-free field samples (user 2026-12-23, docs/RULES.md section 7) run the C++ core with
// closed_loop.contact_consequences = "record_only" and report the simulator's own contacts as model defects, beside the flow errors.
// JUNCTION_CONTACT_CONSEQUENCES=physics keeps the earlier behaviour (wrecks), for reproducing a registered result.

/** The setting a comparison adds to closed_loop: none for a package that needs the crash itself. */
export function contactSetting(closedLoop = {}, env = process.env) {
  if (env.JUNCTION_CONTACT_CONSEQUENCES === "physics" || closedLoop.crash_physics) return {};
  return { contact_consequences: "record_only" };
}

// One encounter is one pair until it has been apart this long (assumed, the core's own value). The same rule for both settings:
// wrecks touching each other emit many events.
const APART_S = 1;

/** Feed every core frame record; `result()` is the defect summary of one run. */
export function contactLog(stepS, requests = null) {
  const last = new Map(), pairs = {}, places = {}, wrecked = new Set(), spawned = new Set(), despawned = new Set(), rows = new Map();
  const recovered = new Set(); // taken off as wrecks (closed_loop.wreck_clearance): gone from the road, not finished
  let events = 0, encounters = 0;
  const count = (table, key) => { table[key] = (table[key] ?? 0) + 1; };
  return {
    observe({ observation, events: frameEvents }) {
      for (const agent of observation.agents) rows.set(agent.id, { type: agent.type, lane: agent.lane_id });
      for (const event of frameEvents) {
        if (event.type === "spawn") spawned.add(event.agent_id);
        else if (event.type === "despawn") {
          despawned.add(event.agent_id);
          if (event.reason === "removed_by_recovery") recovered.add(event.agent_id);
        }
        else if (event.type === "vehicle_disabled" || event.type === "vehicle_physics_motion") wrecked.add(event.agent_id);
        if (event.type !== "contact" || event.agent_ids?.length !== 2) continue;
        events++;
        const key = [...event.agent_ids].sort().join("|"), at = observation.tick * stepS, seen = last.get(key);
        last.set(key, at);
        if (seen !== undefined && at - seen <= APART_S) continue;
        encounters++;
        count(pairs, event.agent_ids.map(id => rows.get(id)?.type ?? "other").sort().join("|"));
        count(places, event.lane_id || rows.get(event.agent_ids[0])?.lane || rows.get(event.agent_ids[1])?.lane || "junction");
      }
    },
    result() {
      const onRoad = [...spawned].filter(id => !despawned.has(id)).length;
      return { events, encounters, by_pair: pairs, by_place: places, wrecked_vehicles: wrecked.size,
        completed: despawned.size - recovered.size, on_road_at_end: onRoad, never_spawned: requests === null ? null : requests - spawned.size };
    },
  };
}

/** Sum of several runs' summaries. */
export function sumContacts(list) {
  const total = {};
  for (const row of list) for (const [key, value] of Object.entries(row)) {
    if (value === null) total[key] ??= null;
    else if (typeof value === "number") total[key] = (total[key] ?? 0) + value;
    else {
      total[key] ??= {};
      for (const [name, n] of Object.entries(value)) total[key][name] = (total[key][name] ?? 0) + n;
    }
  }
  return total;
}

/** The one line every comparison prints per run. */
export const contactLine = (label, setting, row) => `contacts ${label} [${setting ?? "physics"}] ${JSON.stringify(row)}`;
