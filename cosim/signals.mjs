// SUMO traffic lights → core signal groups (one-way: SUMO is the single source).
// A core movement is matched to the SUMO junction lanes its path runs along;
// each such internal lane belongs to one controlled SUMO link (tls, linkIndex).

import { isDeepStrictEqual } from "node:util";
import { angleDifference, pointAt, polylineLength, project } from "./geometry.mjs";
import { VAR } from "./traci.mjs";

/** SUMO link state characters → core states. Permissive `g` is configurable (see docs/synchronous-boundary.md). */
export function linkState(character, permissive) {
  switch (character) {
    case "G": return "green";
    case "g": return permissive;
    case "y": case "Y": return "yellow";
    case "r": case "R": case "s": case "u": return "red";
    default: return "unknown"; // o, O (off / blinking) need a dedicated mapping
  }
}

const RANK = { red: 0, yellow: 1, unknown: 2, green: 3 };

/** Most restrictive state of the group's links: a group only shows green when every mapped link is green. */
export function combine(states) {
  let result = "green";
  for (const state of states) if (RANK[state] < RANK[result]) result = state;
  return result;
}

/**
 * Normal SUMO lanes next to a core lane: walking upstream (or downstream) through core
 * lanes until the first SUMO normal lane is found on each branch. Junction clusters in
 * SUMO can swallow several short core lanes, so a few hops may be needed.
 */
function neighbourSumoLanes(laneTable, coreLanes, start, direction, hops = 4) {
  const predecessors = new Map();
  if (direction === "up") {
    for (const lane of coreLanes.values()) for (const next of lane.successors) {
      if (!predecessors.has(next)) predecessors.set(next, []);
      predecessors.get(next).push(lane.id);
    }
  }
  const found = new Set();
  let frontier = [start];
  const seen = new Set(frontier);
  for (let depth = 0; depth < hops && frontier.length; depth++) {
    const next = [];
    for (const id of frontier) {
      const runs = laneTable.core[id]?.sumo_lanes ?? [];
      const normal = runs.filter(run => !run.internal);
      const pick = direction === "up" ? normal.at(-1) : normal[0];
      if (pick) { found.add(pick.id); continue; }
      const neighbours = direction === "up" ? predecessors.get(id) ?? [] : coreLanes.get(id)?.successors ?? [];
      for (const other of neighbours) if (!seen.has(other)) { seen.add(other); next.push(other); }
    }
    frontier = next;
  }
  return found;
}

export function mapSignals(map, network, laneTable) {
  const coreLanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const internal = [...network.lanes.values()].filter(lane => lane.internal && lane.shape.length >= 2 && lane.shapeLength > 0);
  // Internal lanes split by internal junctions: map the later piece back to the first one.
  const previous = new Map();
  for (const c of network.connections) if (c.from.startsWith(":") && c.via) previous.set(c.via, `${c.from}_${c.fromLane}`);
  const links = new Map();
  for (const c of network.connections) if (c.via && c.tl !== undefined && c.linkIndex !== undefined) links.set(c.via, c);
  const linkOf = laneId => {
    for (let id = laneId, hops = 0; id && hops < 8; id = previous.get(id), hops++) if (links.has(id)) return links.get(id);
    return null;
  };
  const movements = new Map(map.movements.map(movement => [movement.id, movement]));
  const groups = [];
  for (const group of map.signal_groups) {
    const rows = group.movement_ids.map(id => {
      const movement = movements.get(id);
      const path = movement.path_m.map(([x, y]) => [x, y]);
      const length = polylineLength(path);
      const found = new Map();
      // Links that run from the SUMO edge before the movement to the SUMO edge after it.
      const up = laneTable ? neighbourSumoLanes(laneTable, coreLanes, movement.incoming_lane_id, "up") : new Set();
      const down = laneTable ? neighbourSumoLanes(laneTable, coreLanes, movement.outgoing_lane_id, "down") : new Set();
      const edgeOf = id => network.lanes.get(id)?.edge;
      const upEdges = new Set([...up].map(edgeOf)), downEdges = new Set([...down].map(edgeOf));
      const edgeLinks = network.connections.filter(c => c.tl !== undefined && c.linkIndex !== undefined &&
        upEdges.has(c.from) && downEdges.has(c.to));
      const laneLinks = edgeLinks.filter(c => up.has(`${c.from}_${c.fromLane}`));
      const allowed = new Set((laneLinks.length ? laneLinks : edgeLinks).map(c => `${c.tl}#${c.linkIndex}`));
      const samples = Math.max(3, Math.ceil(length) + 1);
      for (let index = 0; index < samples; index++) {
        const { point, heading } = pointAt(path, index * length / (samples - 1));
        let best = null;
        for (const lane of internal) {
          const hit = project(lane.shape, point);
          if (hit.distance > 2.0 || hit.s < -0.5 || hit.s > lane.shapeLength + 0.5) continue;
          if (angleDifference(hit.heading, heading) > Math.PI / 4) continue;
          if (!best || hit.distance < best.distance) best = { lane, distance: hit.distance };
        }
        const link = best && linkOf(best.lane.id);
        if (link) found.set(`${link.tl}#${link.linkIndex}`, { tl: link.tl, index: link.linkIndex, dir: link.dir });
      }
      // Prefer links that satisfy both the geometry and the up/down edges; fall back to either alone.
      const both = [...found.entries()].filter(([key]) => allowed.has(key)).map(([, link]) => link);
      let links = both;
      let basis = "geometry+edges";
      if (!links.length && allowed.size) {
        const byKey = new Map((laneLinks.length ? laneLinks : edgeLinks).map(c => [`${c.tl}#${c.linkIndex}`,
          { tl: c.tl, index: c.linkIndex, dir: c.dir }]));
        links = [...byKey.values()];
        basis = "edges";
      } else if (!links.length && !laneTable) {
        links = [...found.values()];
        basis = "geometry";
      }
      return { movement_id: id, basis: links.length ? basis : "none", links };
    });
    const mapped = rows.every(row => row.links.length > 0);
    groups.push({ id: group.id, source_node_id: group.source_node_id, mapped, movements: rows });
  }
  return groups;
}

export class SignalFeed {
  constructor(groups, { permissive = "unknown" } = {}) {
    this.groups = groups.filter(group => group.mapped);
    this.permissive = permissive;
    this.tls = [...new Set(this.groups.flatMap(group => group.movements.flatMap(row => row.links.map(link => link.tl))))].sort();
    this.states = new Map();
    this.mixed = new Map(this.groups.map(group => [group.id, 0]));
    this.ticks = 0;
    this.time = new Map(this.groups.map(group => [group.id, { red: 0, yellow: 0, unknown: 0, green: 0 }]));
  }

  get ids() { return this.groups.map(group => group.id); }

  set(tl, state) { this.states.set(tl, state); }

  async subscribe(traci) {
    for (const tl of this.tls) {
      const reading = await traci.subscribeTrafficLight(tl, [VAR.TL_RED_YELLOW_GREEN_STATE]);
      this.set(tl, reading[VAR.TL_RED_YELLOW_GREEN_STATE]);
    }
  }

  checkpointState() {
    const { groups, permissive, states, mixed, ticks, time } = this;
    return structuredClone({ groups, permissive, states, mixed, ticks, time });
  }

  restoreCheckpointStatistics({ states, mixed, ticks, time }) {
    if (!isDeepStrictEqual(this.states, states)) throw new Error("Checkpoint SUMO traffic light state differs after replay");
    Object.assign(this, structuredClone({ mixed, ticks, time }));
  }

  signals() {
    this.ticks++;
    const result = {};
    for (const group of this.groups) {
      const states = group.movements.flatMap(row => row.links.map(link => {
        const text = this.states.get(link.tl);
        return text === undefined ? "unknown" : linkState(text[link.index] ?? "o", this.permissive);
      }));
      const state = combine(states);
      if (new Set(states).size > 1) this.mixed.set(group.id, this.mixed.get(group.id) + 1);
      this.time.get(group.id)[state]++;
      result[group.id] = state;
    }
    return result;
  }

  summary(step_s) {
    return this.groups.map(group => ({ id: group.id, links: [...new Set(group.movements.flatMap(row => row.links.map(link => `${link.tl}#${link.index}`)))],
      mixed_share: this.ticks ? Math.round(this.mixed.get(group.id) / this.ticks * 1000) / 1000 : 0,
      seconds: Object.fromEntries(Object.entries(this.time.get(group.id)).map(([state, ticks]) => [state, Math.round(ticks * step_s * 10) / 10])) }));
  }
}
