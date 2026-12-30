// Small made roads for the car that drives itself: synthetic OSM through the importer, and other cars put into the package by hand.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NativeEpisode } from "./native-backend.mjs";
import { buildPlace } from "./place.mjs";

export const LAT = 25, LON = 121, M_PER_LAT = 111_195, M_PER_LON = M_PER_LAT * Math.cos(LAT * Math.PI / 180);
const node = (id, x, y) => ({ type: "node", id, lat: LAT + y / M_PER_LAT, lon: LON + x / M_PER_LON });
const way = (id, nodes, highway) => ({ type: "way", id, nodes, tags: { highway, lanes: "2" } });

// A major road west-east through a minor one south-north, no light and no sign; or the south-north road alone.
export function snapshot(cross) {
  const elements = [node(1, 0, 0), node(2, 0, 150), node(3, 0, -150), way(10, [3, 1], "residential"), way(11, [1, 2], "residential")];
  if (cross) elements.push(node(4, 150, 0), node(5, -150, 0), way(12, [5, 1], "primary"), way(13, [1, 4], "primary"));
  const path = join(mkdtempSync(join(tmpdir(), "junction-made-")), "osm.json");
  writeFileSync(path, JSON.stringify({ version: 0.6, elements }));
  return path;
}

export const place = (cross, more = {}) => buildPlace({ area: { lat: LAT, lon: LON, half_size_m: 200, snapshot: snapshot(cross), driving_side: "right" },
  seed: 3, traffic: "none", duration_s: 120, ...more });

// The lane of the map whose first point is nearest (x, y) and heads along (dx, dy).
export function laneAt(build, x, y, dx, dy) {
  const map = JSON.parse(build.files[0][1]);
  const rows = map.lanes.filter(lane => {
    const [a, b] = [lane.centerline_m[0], lane.centerline_m.at(-1)];
    return (b[0] - a[0]) * dx + (b[1] - a[1]) * dy > 0.7 * Math.hypot(b[0] - a[0], b[1] - a[1]);
  }).map(lane => [Math.hypot(lane.centerline_m[0][0] - x, lane.centerline_m[0][1] - y), lane.id]);
  return rows.sort((a, b) => a[0] - b[0])[0][1];
}

// `build` with one more car: {id, tick, from, to, mps}.
export function withCar(build, { id, tick, from, to, mps = 10 }) {
  const files = build.files.map(([name, text]) => {
    if (name !== "arrivals.json") return [name, text];
    const rows = JSON.parse(text);
    const own = rows.find(row => row.id === build.ego.id);
    rows.push({ ...own, id, tick, start_lane_id: from, end_lane_id: to, desired_mps: mps, entry_speed_mps: mps });
    rows.sort((a, b) => a.tick - b.tick);
    return [name, `${JSON.stringify(rows, null, 2)}\n`];
  });
  return { ...build, files };
}

// Runs `policy(ego, tick) -> pedals action` and returns what every tick showed of the ego and of `other`.
export function run(build, policy, ticks, other = "other") {
  const episode = new NativeEpisode({ backend: "cpp", build, actionLevel: "pedals" });
  const rows = [];
  try {
    let obs = episode.reset().obs;
    for (let tick = 0; tick < ticks && !episode.ended; tick++) {
      const result = episode.step(obs.ego ? policy(obs.ego, tick, obs) : null);
      obs = result.obs;
      const car = (obs.objects ?? []).find(row => row.id === other);
      rows.push({ tick: result.world_tick, ego: obs.ego && { at: obs.ego.position_m, speed: obs.ego.speed_mps, on_route: obs.ego.on_route,
        off_m: obs.ego.off_road.beyond_edge_m }, other: car && { at: car.position_m, speed: Math.hypot(...car.velocity_mps) },
      events: result.events, end: result.end_reason, detail: result.end_detail });
    }
  } finally {
    episode.close();
  }
  return rows;
}

const clamp = (value, bound) => Math.max(-bound, Math.min(bound, value));
const headingOf = car => car.heading_rad ?? car.yaw_rad;

// Pedals that keep a heading along the line `offset(car) = 0` (metres to the right of it: a positive offset steers left).
export const follow = (car, heading, offset) => clamp(0.6 * (heading + clamp(0.08 * offset, 0.2) - headingOf(car)), 0.5);

// Up the minor road, a tight right turn into the eastbound lane of the major one, on to x = `stopX` and stand there.
export const turnRightAndStand = stopX => car => {
  const [x, y] = car.position_m;
  const steer_rad = y < -8.2 ? follow(car, Math.PI / 2, x - 1.75) : follow(car, 0, -1.75 - y);
  if (x >= stopX) return { throttle: 0, brake: 0.8, steer_rad: 0 };
  return { throttle: car.speed_mps < (y < -30 ? 8 : 3) ? 0.25 : 0, brake: y > -30 && car.speed_mps > 3.5 ? 0.3 : 0, steer_rad };
};
