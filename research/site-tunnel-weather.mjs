import { requireValid } from "./road-map.mjs";

const roadBedM = 0.25;

export function createSiteTunnelShelter(sections, clearanceM, untilTick) {
  requireValid(Number.isFinite(clearanceM) && clearanceM > 0, "Expected a positive tunnel clearance in metres");
  requireValid(sections?.length, "Selected site has no drivable tunnel to shelter");
  const volumes = [];
  const floorPoint = ([x, y, z]) => [x, y, z - roadBedM];
  for (const { id, right_edge_m: right, left_edge_m: left } of sections) {
    for (let i = 1; i < right.length; i++) {
      const a = floorPoint(right[i - 1]), b = floorPoint(right[i]);
      const c = floorPoint(left[i]), d = floorPoint(left[i - 1]);
      for (const [face, floor] of [["right", [a, b, c]], ["left", [a, c, d]]]) {
        const [p, q, r] = floor;
        const area = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
        if (Math.abs(area) <= 1e-10) continue;
        volumes.push({ id: `tunnel-shelter:${id}:${i}:${face}`, tick: 0, until_tick: untilTick,
          floor_triangle_m: floor, height_m: clearanceM + roadBedM, shelter_from_ambient: true });
      }
    }
  }
  requireValid(volumes.length > 0, "Selected site has no usable drivable tunnel geometry to shelter");
  const source_way_ids = [...new Set(sections.map(section => section.source_way_id))];
  return { volumes, metadata: { clearance_m: clearanceM, volume_count: volumes.length, source_way_ids,
    geometry_source: "untrimmed-imported-lane-envelope" } };
}
