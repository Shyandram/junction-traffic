// Picking what is not a body: a signal (its stop lines), a junction (its centre), a lane (its centre line). The renderer only picks
// agents, so this projects the map's own geometry with the renderer's project().
const REACH = { signal: 14, junction: 24, lane: 12 };

export function sceneTargets(map, junctions = []) {
  const stops = new Map((map?.stop_lines ?? []).map(stop => [stop.id, stop]));
  return [
    ...(map?.signal_groups ?? []).flatMap(group => (group.stop_line_ids ?? []).map(id => ({ kind: "signal", id: group.id, line: stops.get(id)?.line_m }))),
    ...junctions.flatMap(junction => [junction.center ? [junction.center] : null, ...(junction.lines ?? [])]
      .map(line => ({ kind: "junction", id: junction.id, line }))),
    ...(map?.lanes ?? []).map(lane => ({ kind: "lane", id: lane.id, line: lane.centerline_m })),
  ].filter(target => target.line?.length);
}

// Nearest point of the screen segment a–b to (x, y): [distance, fraction along it].
function nearest(x, y, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], length = dx * dx + dy * dy;
  const t = length ? Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / length)) : 0;
  return [Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t), t];
}

// Returns { kind, id, point (world, where it was hit) } or null. Signals before junctions before lanes: the smaller thing wins.
export function pickScene(x, y, targets, project) {
  for (const kind of ["signal", "junction", "lane"]) {
    let best = null, reach = REACH[kind];
    for (const target of targets) {
      if (target.kind !== kind) continue;
      const screen = target.line.map(project);
      for (let i = 0; i < Math.max(1, screen.length - 1); i++) {
        const a = screen[i], b = screen[i + 1] ?? screen[i];
        if (!a || !b) continue;
        const [distance, t] = nearest(x, y, a, b);
        if (distance >= reach) continue;
        const from = target.line[i], to = target.line[i + 1] ?? from;
        reach = distance;
        best = { kind, id: target.id, point: from.map((value, axis) => value + ((to[axis] ?? value) - value) * t) };
      }
    }
    if (best) return best;
  }
  return null;
}
