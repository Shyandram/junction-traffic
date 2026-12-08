// The closed_loop.live_controls block of a sandbox package (v0.8). Interface layer only: it describes the arrival streams the exporter
// already built (the same demand rows, routes and limits) so the C++ core can draw later arrivals when a demand control comes in.
// No behaviour lives here. Without the block the package is the v0.6/v0.7 one byte for byte.
export const LIVE_VERSION = "v08-live-1";
export const DEFAULT_MIN_HEADWAY_S = 1.2; // sandbox-package.mjs MIN_HEADWAY_S (engine.js sampleHeadway)

// `demand` are the scene's rows ({ prefix, route, rate_vph, min_headway_s }); `destinationGroupOf(start, end)` the exporter's rule
// (through movements get the outgoing arm as destination group, K-102); `scale` the demandScale the package was built with.
export function liveBlock({ demand, map, seed, weights, scale, destinationGroupOf, minHeadway = DEFAULT_MIN_HEADWAY_S }) {
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const streams = [];
  for (const entry of demand) {
    const routes = Array.isArray(entry.route[0]) ? entry.route : [entry.route];
    const options = [];
    for (const route of routes) {
      const ids = route.filter(id => lanes.has(id));
      if (!ids.length) continue;
      const limits = ids.map(id => lanes.get(id).speed_limit_mps).filter(Number.isFinite);
      if (!limits.length) continue;
      const group = destinationGroupOf(ids[0], ids.at(-1));
      options.push({ start_lane_id: ids[0], end_lane_id: ids.at(-1), ...(group ? { destination_group_id: group } : {}), lanes: ids, desired_mps: Math.min(...limits) });
    }
    if (!options.length) continue;
    streams.push({ id: entry.prefix, prefix: entry.prefix, rate_vph: entry.rate_vph * scale, min_headway_s: entry.min_headway_s ?? minHeadway, options });
  }
  return { version: LIVE_VERSION, seed, weights: { ...weights }, streams };
}
