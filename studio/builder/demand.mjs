// Demand: scenario entries -> arrivals.json rows.
//
// Each entry has its own random stream seeded from (scenario seed, entry id), so editing one entry never reshuffles another.
// "poisson" arrivals are a shifted exponential: a minimum headway plus an exponential gap whose mean makes the long-run rate
// equal vehicles_per_hour (an assumption, not a calibrated arrival process); "fixed" spaces vehicles evenly. Vehicle type,
// destination and entry lane are drawn from the same stream (the lane draw is an assumption: uniform over the entry lanes
// that can reach the destination). The same scenario and seed give byte-identical output.
import { TICKS_PER_S } from "./controls.mjs";

export function hash32(text) {
  let h = 0x811c9dc5;
  for (const ch of String(text)) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

export function stream(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(weights, random) {
  const entries = Object.entries(weights).filter(([, w]) => w > 0).sort(([a], [b]) => a < b ? -1 : 1);
  const total = entries.reduce((sum, [, w]) => sum + w, 0);
  let x = random() * total;
  for (const [key, w] of entries) { if (x < w) return key; x -= w; }
  return entries.at(-1)[0];
}

export const rateAt = (entry, t) => entry.vehicles_per_hour / 3600 * (entry.profile?.find(row => t >= row.from_s && t < row.until_s)?.factor ?? 1);

// Arrival times in seconds for one entry over [0, durationS).
export function arrivalTimes(entry, { arrival, min_headway_s }, durationS, random) {
  const times = [];
  const boundaries = [...new Set((entry.profile ?? []).flatMap(row => [row.from_s, row.until_s]))].sort((a, b) => a - b);
  let t = 0;
  while (true) {
    const lambda = rateAt(entry, t);
    if (lambda <= 0) {
      const next = boundaries.find(b => b > t);
      if (next === undefined) break;
      t = next;
      continue;
    }
    const mean = 1 / lambda;
    let gap;
    if (arrival === "fixed") gap = mean;
    else {
      const extra = Math.max(0, mean - min_headway_s);
      gap = min_headway_s + (extra > 0 ? -Math.log(1 - random()) * extra : 0);
    }
    t += gap;
    if (t >= durationS - 0.1) break;
    times.push(t);
  }
  return times;
}

export function generateArrivals({ scenario, network, route, durationTicks }) {
  const issues = [], assumptions = [];
  const warn = (code, path, message, extra = {}) => issues.push({ level: "warn", code, path, message, ...extra });
  const durationS = durationTicks / TICKS_PER_S;
  const endNodes = new Set(scenario.nodes.filter(node => scenario.roads.filter(r => r.from === node.id || r.to === node.id).length === 1).map(n => n.id));
  const lanesFrom = node => network.lanes.filter(lane => lane.source_start_node === node).sort((a, b) => a.id < b.id ? -1 : 1);
  const lanesInto = node => network.lanes.filter(lane => lane.source_end_node === node && !lane.successors.length).sort((a, b) => a.id < b.id ? -1 : 1);
  const arrivals = [];
  const stats = {};
  for (const entry of scenario.demand.entries) {
    const random = stream(hash32(`${scenario.demand.seed}:${entry.id}`));
    const entryLanes = lanesFrom(entry.node);
    const exits = entry.destinations ? Object.keys(entry.destinations).sort() : [...endNodes].filter(n => n !== entry.node).sort();
    const times = arrivalTimes(entry, scenario.demand, durationS, random);
    stats[entry.id] = { requested: times.length, placed: 0, skipped: 0 };
    if (!entryLanes.length) { warn("entry_no_lanes", `demand.entries.${entry.id}`, `入口 ${entry.id}：這個端點沒有駛離的車道`, { entry: entry.id }); continue; }
    const rate = entry.vehicles_per_hour / 3600;
    if (scenario.demand.arrival === "poisson" && rate > 0 && 1 / rate < scenario.demand.min_headway_s) {
      warn("entry_saturated", `demand.entries.${entry.id}`, `入口 ${entry.id}：每小時 ${entry.vehicles_per_hour} 輛超過最小車頭時距 ${scenario.demand.min_headway_s} s 允許的上限，實際到達會被壓平`, { entry: entry.id });
    }
    let serial = 0;
    for (const t of times) {
      const type = pick(entry.mix, random);
      const weights = entry.destinations ?? Object.fromEntries(exits.map(n => [n, 1]));
      const options = [];
      for (const lane of entryLanes) {
        if (!lane.allowed_types.includes(type)) continue;
        for (const exit of exits) {
          const target = lanesInto(exit).find(l => l.allowed_types.includes(type) && route(lane.id, l.id, type));
          if (target && weights[exit] > 0) options.push({ lane, exit, target });
        }
      }
      const destinationNodes = [...new Set(options.map(o => o.exit))];
      if (!destinationNodes.length) { stats[entry.id].skipped++; continue; }
      const exit = pick(Object.fromEntries(destinationNodes.map(n => [n, weights[n]])), random);
      const lanes = options.filter(o => o.exit === exit);
      const chosen = lanes[Math.min(lanes.length - 1, Math.floor(random() * lanes.length))];
      const ids = route(chosen.lane.id, chosen.target.id, type);
      const limits = ids.map(id => network.lanes.find(l => l.id === id).speed_limit_mps).filter(v => v !== undefined);
      const desired = entry.desired_mps ?? Math.min(13.89, ...(limits.length ? limits : [11.11]));
      if (entry.desired_mps === undefined && !limits.length && !assumptions.some(a => a.field === `demand.entries.${entry.id}.desired_mps`)) {
        assumptions.push({ field: `demand.entries.${entry.id}.desired_mps`, status: "假設", value: desired, note: "期望速度預設值（40 km/h），沒有出處" });
      }
      serial++;
      arrivals.push({ id: `${entry.id}-${String(serial).padStart(4, "0")}`, type, tick: Math.max(1, Math.round(t * TICKS_PER_S)),
        start_lane_id: chosen.lane.id, end_lane_id: chosen.target.id, desired_mps: desired, route_lane_ids: ids });
      stats[entry.id].placed++;
    }
    if (stats[entry.id].skipped) warn("entry_unreachable", `demand.entries.${entry.id}`, `入口 ${entry.id}：有 ${stats[entry.id].skipped} 輛車找不到可達的出口而被略過`, { entry: entry.id });
  }
  arrivals.sort((a, b) => a.tick - b.tick || (a.id < b.id ? -1 : 1));
  return { arrivals, issues, assumptions, stats };
}
