// What each party of each contact was doing before it: node research/contact-report.mjs PACKAGE_DIR RUN.jsonl [--ticks 50] [--every 5]
import { createReadStream, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const bare = id => String(id ?? "").replace(/osm:|join:|:0:0(?=:)|:(?:forward|backward)/g, "");
const round = (v, n = 1) => typeof v === "number" ? Number(v.toFixed(n)) : v;

// One row per pair (first onset); `secondary` = a party had already been in a contact, so its cause may be that one.
export function contactReport({ map, arrivals }, frames, { ticks = 50, every = 5 } = {}) {
  const history = [], seen = new Set(), hit = new Set(), out = [];
  const movements = new Map(map.movements.map(row => [row.id, row]));
  const along = route => route.slice(1).map((to, i) => `join:${route[i]}>${to}`).filter(id => movements.has(id));
  for (const { observation, events } of frames) {
    history.push({ tick: observation.tick, agents: new Map(observation.agents.map(a => [a.id, a])), events });
    if (history.length > ticks) history.shift();
    for (const c of events) {
      if (c.type !== "contact") continue;
      const key = [...c.agent_ids].sort().join("+");
      if (seen.has(key)) continue;
      seen.add(key);
      const parties = c.agent_ids.map(id => {
        const route = arrivals.find(a => a.id === id)?.route_lane_ids ?? [];
        const rows = history.filter(h => h.agents.has(id));
        return { id, type: rows.at(-1)?.agents.get(id).type, route, movements: along(route),
          states: rows.filter((h, i) => i % every === 0 || i >= rows.length - 2 || h.agents.get(id).wait_reason !== rows[i - 1]?.agents.get(id).wait_reason).map(h => {
            const a = h.agents.get(id);
            return { tick: h.tick, lane: a.lane_id ?? a.movement_id, s_m: round(a.s_m, 2), position_m: a.position_m.slice(0, 2).map(v => round(v)),
              heading_deg: round(a.yaw_rad * 180 / Math.PI, 0), speed_mps: round(Math.hypot(...a.velocity_mps.slice(0, 2)), 2),
              offset_m: round(a.lateral_offset_m, 2), wait: a.wait_reason ?? null };
          }),
          events: history.flatMap(h => h.events.filter(e => e !== c && e.agent_id === id).map(e => ({ ...e, tick: h.tick }))) };
      });
      const [a, b] = parties.map(p => new Set(p.movements));
      out.push({ tick: c.tick, position_m: c.position_m.slice(0, 2).map(v => round(v)), kind: c.kind, closing_mps: round(c.closing_speed_mps, 2),
        delta_v_mps: round(c.damage?.[0]?.delta_v_mps, 2), severity: c.severity, secondary: c.agent_ids.some(id => hit.has(id)), parties,
        // every declared conflict between a movement of one route and one of the other
        declared_conflicts: [...a].flatMap(id => (movements.get(id).conflict_movement_ids ?? []).filter(other => b.has(other)).map(other => [id, other])) });
      c.agent_ids.forEach(id => hit.add(id));
    }
  }
  return out;
}

export function format(report) {
  return report.map(c => [`contact tick ${c.tick} at ${c.position_m} ${c.kind} closing ${c.closing_mps} delta_v ${c.delta_v_mps} ${c.severity}${c.secondary ? " (secondary)" : ""}`,
    ...c.parties.flatMap(p => [` ${p.id} ${p.type} route ${p.route.map(bare).join(" > ")}`,
      ...p.states.map(s => `   ${s.tick} ${bare(s.lane)} s=${s.s_m} @${s.position_m} hd=${s.heading_deg} v=${s.speed_mps}${s.offset_m ? ` off=${s.offset_m}` : ""} ${s.wait ?? ""}`),
      ...p.events.map(e => `   event ${e.tick} ${e.type} ${bare(e.movement_id ?? e.lane_id)} ${e.reason ?? ""} ${e.blocker_id ?? e.other_id ?? ""}`)]),
    ` declared conflicts: ${c.declared_conflicts.map(([x, y]) => `${bare(x)} x ${bare(y)}`).join("; ") || "none"}`].join("\n")).join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [dir, run, ...rest] = process.argv.slice(2), option = name => rest.includes(name) ? Number(rest[rest.indexOf(name) + 1]) : undefined;
  const read = name => JSON.parse(readFileSync(join(dir, name), "utf8"));
  const frames = [];
  // read line by line (a peak run exceeds one string); only what the report needs is kept
  for await (const line of createInterface({ input: createReadStream(run), crlfDelay: Infinity })) {
    const row = JSON.parse(line);
    if (row.type === "frame") frames.push({ observation: { tick: row.observation.tick, agents: row.observation.agents }, events: row.events });
  }
  const demand = read("arrivals.json");
  console.log(format(contactReport({ map: read("map.json"), arrivals: demand.arrivals ?? demand }, frames, { ticks: option("--ticks"), every: option("--every") })));
}
