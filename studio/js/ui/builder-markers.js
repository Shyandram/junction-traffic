// The things the user places on lanes (ego, breakdown, closure, pedestrian): where each one is drawn and which one is under the pointer.
import { dist, pointAtS, polylineLength, sliceByS } from "./builder-geom.js";
import { laneExtent, laneFrame, lanePolyline, trimOf } from "./builder-lanes.js";
import { EVENT_LABELS } from "./builder-events.js";
import { roadById, roadPoints } from "./builder-model.js";

// [{ key, type: "ego" | "event", id?, kind, point, heading, span (closure: the lane's centre line), label }]
export function markersOf(doc, report = null) {
  const out = [];
  const onLane = (row, extra) => {
    const road = roadById(doc, row.road);
    if (!road || !road.lanes[row.direction] || row.lane_index >= road.lanes[row.direction]) return null;
    const frame = laneFrame(doc, road, row.direction, row.lane_index, row.s_m + trimOf(report, row.road, row.direction, row.lane_index));
    return { ...frame, ...extra };
  };
  if (doc.ego) {
    const marker = onLane(doc.ego, { key: "ego", type: "ego", kind: "ego", label: `主車 ${doc.ego.id}` });
    if (marker) out.push(marker);
  }
  for (const event of doc.events) {
    if (event.kind === "weather") continue;
    const road = roadById(doc, event.road);
    if (!road) continue;
    if (event.kind === "pedestrian") {
      const line = roadPoints(doc, road);
      const at = pointAtS(line, Math.min(event.s_m, polylineLength(line)));
      const a = line[at.index], b = line[Math.min(at.index + 1, line.length - 1)];
      out.push({ key: `event:${event.id}`, type: "event", id: event.id, kind: "pedestrian", point: at.point, heading: Math.atan2(b[1] - a[1], b[0] - a[0]), label: `${EVENT_LABELS.pedestrian} ${event.id}` });
    } else if (event.kind === "breakdown") {
      const marker = onLane(event, { key: `event:${event.id}`, type: "event", id: event.id, kind: "breakdown", label: `${EVENT_LABELS.breakdown} ${event.id}` });
      if (marker) out.push(marker);
    } else if (event.kind === "closure") {
      if (!road.lanes[event.direction] || event.lane_index >= road.lanes[event.direction]) continue;
      const full = lanePolyline(doc, road, event.direction, event.lane_index);
      const [from, to] = laneExtent(report, road, event.direction, event.lane_index, polylineLength(full));
      const span = sliceByS(full, from, to);
      if (span.length < 2) continue;
      const middle = pointAtS(span, polylineLength(span) / 2);
      const a = span[middle.index], b = span[middle.index + 1];
      out.push({ key: `event:${event.id}`, type: "event", id: event.id, kind: "closure", point: middle.point, heading: Math.atan2(b[1] - a[1], b[0] - a[0]), span, label: `${EVENT_LABELS.closure} ${event.id}` });
    }
  }
  return out;
}

// The marker nearest to `world` within the pixel tolerance (a closure counts along its whole lane).
export function markerAt(doc, report, world, { scale, tolerancePx = 10 } = {}) {
  const tolerance = tolerancePx / scale;
  let best = null;
  for (const marker of markersOf(doc, report)) {
    let d = dist(world, marker.point);
    if (marker.span) for (let i = 1; i < marker.span.length; i++) {
      const [a, b] = [marker.span[i - 1], marker.span[i]];
      const length2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
      const t = length2 ? Math.min(1, Math.max(0, ((world[0] - a[0]) * (b[0] - a[0]) + (world[1] - a[1]) * (b[1] - a[1])) / length2)) : 0;
      d = Math.min(d, dist(world, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]));
    }
    if (d <= tolerance && (!best || d < best.d)) best = { d, marker };
  }
  return best?.marker ?? null;
}
