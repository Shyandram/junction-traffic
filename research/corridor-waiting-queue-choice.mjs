import { routePartAt } from "./route-geometry.mjs";

const DECISION_LOOKAHEAD_M = 12;
const EPS = 1e-8;

function branchRoute(agent, forkIndex, branch, scenario) {
  const { buildRoute, network, waitingAreas, mergeGuard, canClearMergeOutlet, pathConflicts } = scenario;
  const { route, profile, type } = agent;
  if (route.laneIds[forkIndex + 2] === branch.area.lane) return route;
  const prefix = [...route.laneIds.slice(0, forkIndex + 1), branch.approach, branch.area.lane];
  const excludedLanes = new Set([...prefix, ...waitingAreas.incompatibleLanes(type, profile)]);
  if (excludedLanes.has(branch.outlet)) return null;
  const tail = network.findRoute(branch.outlet, route.laneIds.at(-1), type, { prefixLanes: prefix, excludedLanes });
  if (!tail) return null;
  const ids = [...prefix, ...tail];
  if (new Set(ids).size !== ids.length || !network.allowsRoute(ids, type)) return null;
  const alternate = buildRoute(ids);
  if (agent.boundaryExternal && ids.some(lane => profile.width > (scenario.laneWidths.get(lane) ?? Infinity))) return null;
  if (!waitingAreas.supportsRoute(alternate, type, profile) || !canClearMergeOutlet(alternate, profile) ||
    mergeGuard?.canReroute(agent, alternate) === false) return null;
  const half = profile.length / 2;
  if (pathConflicts && [agent, { ...agent, route: alternate }].some(candidate =>
    pathConflicts.protectsPlacement(candidate, agent.position - half, agent.position + half))) return null;
  return alternate;
}

export function chooseWaitingAreaQueues(agents, scenario, motion, events) {
  const { waitingAreas } = scenario;
  if (!waitingAreas?.queueChoices.size) return agents;
  const queue = new Map(), approaching = [], chosen = new Map();
  const add = area => queue.set(area, (queue.get(area) ?? 0) + 1);
  for (const agent of agents) {
    const { route, position, profile } = agent;
    const part = routePartAt(route, position);
    const { lane_id: lane, movement_id: movement } = part.segment.location;
    const index = lane !== undefined ? route.laneIds.indexOf(lane) : route.transitions.findIndex(row => row.entry === part.offset);
    const next = route.transitions[index + (lane === undefined ? 1 : 0)];
    const area = agent.waitingArea?.area ?? waitingAreas.byEntry.get(movement) ?? waitingAreas.byEntry.get(next?.movementId);
    if (area) {
      add(area);
      continue;
    }
    const fork = route.laneIds[index];
    const branches = waitingAreas.queueChoices.get(fork);
    if (!branches) continue;
    const current = waitingAreas.byLane.get(route.laneIds[index + 2]);
    if (!current || !branches.some(row => row.area === current)) continue;
    const distance = route.transitions[index].entry - position - profile.length / 2;
    if (distance < -EPS || agent.waitingQueueChoice === fork || agent.waitingAreaExplicitRoute || agent.parking ||
      agent.transit || agent.requiredTransfer || agent.laneChange || agent.emergencyLateral || Math.abs(agent.offset_m ?? 0) > EPS ||
      agent.vehicleFailure || agent.roadIncidentIds?.length || agent.redEntry || agent.yellowEntry || agent.yellowBehavior) {
      add(current);
    } else if (distance <= Math.max(DECISION_LOOKAHEAD_M, (agent.speed + profile.acceleration * motion.dt) * motion.dt)) {
      approaching.push({ agent, branches, current, fork, index, distance });
    }
  }

  approaching.sort((a, b) => a.distance - b.distance);
  for (const { agent, branches, current, fork, index } of approaching) {
    const candidates = branches.flatMap(branch => {
      const route = branchRoute(agent, index, branch, scenario);
      if (!route) return [];
      const { area, approach, outlet } = branch;
      const from = route.transitions[index].entry;
      const to = route.transitions[index + 3]?.entry ?? route.length;
      const closed = [approach, area.lane, outlet].some(id => motion.traffic.closed.has(id));
      const obstructed = route.parts.some(part => part.end > from + EPS && part.offset < to - EPS &&
        motion.occupied.get(part.segment)?.length);
      const count = queue.get(area) ?? 0;
      return [{ area, route, closed, obstructed, count, load: count / area.slots.length }];
    });
    candidates.sort((a, b) => Number(a.closed) - Number(b.closed) || Number(a.obstructed) - Number(b.obstructed) || a.load - b.load ||
      Number(b.area === current) - Number(a.area === current));
    const selected = candidates[0];
    if (!selected) continue;
    const { area, route } = selected;
    add(area);
    chosen.set(agent, { ...agent, route, waitingQueueChoice: fork });
    events.push({ type: "waiting_area_channel_choice", agent_id: agent.id, waiting_area_id: area.id, decision_lane_id: fork,
      previous_channel_id: current.channel, channel_id: area.channel, candidates: candidates.map(row => ({ channel_id: row.area.channel,
        queued_vehicles: row.count, capacity: row.area.slots.length, closed: row.closed, obstructed: row.obstructed })) });
  }
  return chosen.size ? agents.map(agent => chosen.get(agent) ?? agent) : agents;
}
