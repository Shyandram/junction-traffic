// Shared helpers for the regression tools in this folder. Every tool takes the repository root to measure as its
// first argument, so the same tool runs against this tree and a read-only baseline worktree (G19 plan, Task 1).
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Loads the sandbox engine, profiles and scenarios of the tree at `root`.
export async function load(root) {
  const base = pathToFileURL(resolve(root, "studio/sandbox") + "/").href;
  const { DT, SandboxWorld } = await import(base + "engine.js");
  const { driverProfile } = await import(base + "profiles.js");
  const { SCENARIOS, settingsFor } = await import(base + "scenarios.js");
  const junction = SCENARIOS.find(scene => scene.id === "junction");
  return { DT, SandboxWorld, driverProfile, SCENARIOS, settingsFor, junction };
}

// An empty junction: no generated vehicles or pedestrians, only what a probe places.
export function emptyWorld(lib, extra = {}) {
  return new lib.SandboxWorld(lib.junction, lib.settingsFor(lib.junction, { seed: 1, maxFrames: 0, demandScale: 0, pedestrianScale: 0, ...extra }));
}

// Places a vehicle of `type` on the route `laneIds` with its centre at path position `s` (as in junction-keep-clear.test.mjs).
export function place(world, lib, type, laneIds, s, speed = 0) {
  const route = world.route(laneIds);
  const before = new Set(world.agents.keys());
  world.spawnAgent(type, route, lib.driverProfile(type, world.settings, world.rng), speed, null);
  const agent = [...world.agents.values()].find(item => !before.has(item.id));
  agent.s = s;
  const pose = route.path.offsetPose(s, agent.d);
  Object.assign(agent, { x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw });
  return agent;
}

// A pedestrian on `crosswalkId` waiting at the kerb, as world.addPedestrian does; trees before G20 (no addPedestrian)
// get the same record built here, so the probes also run on the pre-G20 baseline. Draws nothing from the world's rng.
export function addPedestrian(world, crosswalkId, { direction = 1, offset = 0, speed = 1.3, group } = {}) {
  if (world.addPedestrian) return world.addPedestrian(crosswalkId, { direction, offset, speed, group });
  const walk = world.crosswalks.get(crosswalkId);
  const id = `ped-${world.nextId++}`;
  const body = world.bodyFor("pedestrian");
  const person = {
    id, type: "pedestrian", walk, crosswalkId, group: group ?? walk.crossing.signal_group_id,
    direction, p: direction > 0 ? -1.2 : walk.length + 1.2, offset,
    v: 0, speed, state: "waiting", length: body.length, width: body.width, height: body.height, mass: body.mass,
    variant: body.variant ?? null, variantIndex: body.variantIndex ?? -1, variantFallback: body.variantFallback ?? false,
    x: 0, y: 0, z: 0, yaw: 0, vx: 0, vy: 0, spawnTime: world.time, uid: world.nextUid++,
  };
  world.pedestrians.set(id, person);
  world.noteVariant?.("pedestrian", body);
  world.integratePedestrian(person);
  world.grid.insert(person);
  let list = world.crosswalkIndex.get(crosswalkId);
  if (!list) world.crosswalkIndex.set(crosswalkId, list = []);
  list.push(person);
  return person;
}

// The least distance between two oriented rectangles { x, y, yaw, length, width } (G26 plan Task 2): the Euclidean
// distance between their outlines when apart (corner to corner included, not the separating-axis lower bound), 0 when
// they touch, and minus the penetration depth of the separating-axis test when they overlap: the least translation
// along any of the four axes that separates them, as engine.js satOverlap measures it.
export function rectGap(a, b) {
  const corners = r => {
    const c = Math.cos(r.yaw), s = Math.sin(r.yaw), hl = r.length / 2, hw = r.width / 2;
    return [[-hl, -hw], [hl, -hw], [hl, hw], [-hl, hw]].map(([u, w]) => [r.x + u * c - w * s, r.y + u * s + w * c]);
  };
  const pa = corners(a), pb = corners(b);
  let depth = Infinity;
  for (const r of [a, b]) for (const [ux, uy] of [[Math.cos(r.yaw), Math.sin(r.yaw)], [-Math.sin(r.yaw), Math.cos(r.yaw)]]) {
    let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity;
    for (const [x, y] of pa) { const p = x * ux + y * uy; minA = Math.min(minA, p); maxA = Math.max(maxA, p); }
    for (const [x, y] of pb) { const p = x * ux + y * uy; minB = Math.min(minB, p); maxB = Math.max(maxB, p); }
    depth = Math.min(depth, maxA - minB, maxB - minA);
  }
  if (depth > 0) return -depth;
  // Apart or touching: for two convex polygons that do not overlap, the least distance is from a vertex of one to an
  // edge of the other.
  const toSegment = ([px, py], [ax, ay], [bx, by]) => {
    const dx = bx - ax, dy = by - ay, length2 = dx * dx + dy * dy;
    const t = length2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length2)) : 0;
    return Math.hypot(px - ax - dx * t, py - ay - dy * t);
  };
  let best = Infinity;
  for (const [from, to] of [[pa, pb], [pb, pa]]) for (const p of from) for (let i = 0; i < 4; i++) best = Math.min(best, toSegment(p, to[i], to[(i + 1) % 4]));
  return best;
}
