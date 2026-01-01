export function findDestinationRoute(network, start, preferred, group, type, options, buildCandidate) {
  const ends = group ? [preferred, ...group.lanes.filter(lane => lane !== preferred)] : [preferred];
  for (const end of ends) {
    if (options.excludedLanes?.has(end)) continue;
    const lanes = network.findRoute(start, end, type, options);
    const candidate = lanes && buildCandidate(lanes);
    if (candidate) return candidate;
  }
  return null;
}

export function destinationAssignment(agent) {
  if (!agent.destinationGroup) return;
  return { destination_group_id: agent.destinationGroup.id, preferred_end_lane_id: agent.destination,
    assigned_end_lane_id: agent.route.laneIds.at(-1) };
}

export function completedDestination(agent) {
  if (!agent.destinationGroup) return;
  return { destination_group_id: agent.destinationGroup.id, end_lane_id: agent.route.laneIds.at(-1) };
}
