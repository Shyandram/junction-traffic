const directions = new Map([
  ["through", { sign: 0, min: 0, max: 0.60, ideal: 0 }],
  ["slight_left", { sign: 1, min: 0.12, max: 1.10, ideal: 0.45 }],
  ["left", { sign: 1, min: 0.60, max: 2.50, ideal: Math.PI / 2 }],
  ["sharp_left", { sign: 1, min: 1.65, max: 2.50, ideal: 2.10 }],
  ["slight_right", { sign: -1, min: 0.12, max: 1.10, ideal: 0.45 }],
  ["right", { sign: -1, min: 0.60, max: 2.50, ideal: Math.PI / 2 }],
  ["sharp_right", { sign: -1, min: 1.65, max: 2.50, ideal: 2.10 }],
]);

export function osmTurnLanes(road, input, diagnose) {
  const { tags, way, bidirectional } = road;
  const { source_direction: direction, source_lane_count: count } = input;
  const unsupported = [`turn:lanes:${direction}:conditional`, "turn:lanes:conditional",
    ...["motorcar", "motor_vehicle", "motorcycle"].flatMap(mode => [`turn:${mode}:lanes:${direction}`, `turn:${mode}:lanes`])]
    .find(key => tags[key] !== undefined);
  const key = unsupported ?? [`turn:lanes:${direction}`, "turn:lanes"].find(key => tags[key] !== undefined);
  if (!key) return null;
  const raw = tags[key];
  const lists = typeof raw === "string" ? raw.split("|").map(cell =>
    cell === "" || cell === "none" ? [] : [...new Set(cell.split(";"))]) : [];
  if (unsupported || (bidirectional && key === "turn:lanes") || lists.length !== count ||
    lists.some(list => list.some(turn => !directions.has(turn)))) {
    diagnose("blocking", "osm_turn_lanes_unresolved", { way_id: way.id, direction, key, value: raw });
    return null;
  }
  return { key, lists };
}

export function markedTurnTargets(arrows, index, targets, angleFor, diagnose, detail) {
  const result = new Map();
  for (const indication of arrows[index]) {
    const { sign, min, max, ideal } = directions.get(indication);
    const matches = targets.flatMap(candidates => {
      const angle = angleFor(candidates[0]);
      const magnitude = Math.abs(angle);
      return (!sign || Math.sign(angle) === sign) && magnitude >= min && magnitude <= max
        ? [{ candidates, error: Math.abs(magnitude - ideal) }] : [];
    }).sort((a, b) => a.error - b.error);
    if (matches.length > 1 && matches[1].error - matches[0].error < 0.10) {
      diagnose("blocking", "osm_turn_lanes_branch_unresolved", { ...detail, indication });
      continue;
    }
    if (!matches.length) {
      diagnose("approximation", "osm_turn_lanes_exit_not_found", { ...detail, indication });
      continue;
    }
    const beside = sign > 0 ? arrows.slice(0, index) : arrows.slice(index + 1);
    const rank = beside.filter(list => list.includes(indication)).length;
    const side = sign > 0 ? "left" : sign < 0 ? "right" : "through";
    result.set(matches[0].candidates, { side, rank, of: arrows.filter(list => list.includes(indication)).length });
  }
  return result;
}
