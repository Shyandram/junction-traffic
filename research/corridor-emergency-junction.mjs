// Priority changes entry permission. Existing vehicle, pedestrian and receiving-space checks still apply.
export function planEmergencyJunctions(agents, permits, { lookahead, tolerance, isActive, canRequest, canOverrideRed = isActive }) {
  const requests = [];
  const approaches = [];
  for (const agent of agents) {
    if (!isActive(agent)) continue;
    const { id: agentId, position, profile, route } = agent;
    const half = profile.length / 2;
    const front = position + half;
    const rear = position - half;
    for (const transition of route.transitions) {
      const { movementId, entry, exit } = transition;
      const signalControlled = permits.get(movementId)?.groupId !== undefined;
      if (front > entry + tolerance) {
        if (signalControlled && rear < exit - tolerance) {
          requests.push({ agentId, movementId, phase: "committed", distance: 0 });
        }
        continue;
      }
      const distance = Math.max(0, entry - front);
      if (signalControlled && distance <= lookahead && canRequest(agent, transition, front, distance)) {
        approaches.push({ agent, transition, request: { agentId, movementId, phase: "approaching", distance } });
      }
      break;
    }
  }

  const conflicts = (a, b) => permits.get(a)?.conflicts.has(b) || permits.get(b)?.conflicts.has(a);
  // Committed vehicles retain priority while clearing. Break approach ties by arrival and ID.
  requests.sort((a, b) => compareIds(a.agentId, b.agentId) || compareIds(a.movementId, b.movementId));
  approaches.sort((a, b) => a.request.distance - b.request.distance || a.agent.tick - b.agent.tick ||
    compareIds(a.agent.id, b.agent.id));
  const redEntries = new Map();
  for (const { agent, transition, request } of approaches) {
    const { agentId, movementId } = request;
    if (requests.some(other => other.movementId === movementId ||
      (other.agentId !== agentId && conflicts(other.movementId, movementId)))) continue;
    requests.push(request);
    if (canOverrideRed(agent, transition)) redEntries.set(movementId, agentId);
  }

  const blockerFor = (agentId, movementId) => requests.find(request => request.agentId !== agentId && conflicts(request.movementId, movementId));
  return {
    requestFor: (agentId, movementId) => requests.find(request => request.agentId === agentId && request.movementId === movementId),
    signalRequests: () => [...requests.filter(request => request.phase === "committed"), ...approaches.map(({ request }) => request)],
    blockerFor,
    holds: (agentId, movementId) => blockerFor(agentId, movementId) !== undefined,
    allowsRed: (agentId, movementId) => redEntries.has(movementId) && redEntries.get(movementId) === agentId,
  };
}

function compareIds(a, b) {
  return a < b ? -1 : Number(a > b);
}
