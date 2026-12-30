// Parked cars and scooters where the map says there is parking: car parks, Taiwanese motorcycle parking and streets
// tagged parking:*. Which spaces are taken, how they are laid out and which way each faces are assumed; they are
// drawn as scenery and known to nothing else (not the traffic, not the driving information).

import { countryData } from "../countries/index.js";
const BAY = { car: { long: 5, wide: 2.5, size: [4.5, 1.8, 1.5] }, motorcycle: { long: 2, wide: 0.9, size: [1.86, 0.74, 1.1] } };
const AISLE_M = 6, TAKEN = 0.55, KERB_BAY_M = 6, KERB_TAKEN = 0.6, END_CLEAR_M = 10;
const KERBSIDE = { lane: -1, half_on_kerb: 0, on_kerb: 1, street_side: 1 }; // across the kerb, in car half-widths
const OFF_STREET = /^(underground|multi-storey|rooftop|garage_boxes|garages|carports|sheds)$/;

function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

// What the map says, gathered from the OSM elements. ring(way) and point(id) give scene metres.
export function mappedParking({ ways, nodes, point, ring, country }) {
  const lots = [], moto = [], kerbs = [];
  const add = (list, item, tags) => { if (!OFF_STREET.test(tags.parking ?? "") && !tags.building) list.push(item); };
  for (const way of ways.values()) {
    const tags = way.tags ?? {};
    if (tags.amenity === "parking") add(lots, { id: way.id, polygon: ring(way) }, tags);
    if (tags.amenity === "motorcycle_parking" && countryData(country).motoBays) add(moto, { id: way.id, polygon: ring(way) }, tags);
    if (!tags.highway) continue;
    for (const [side, sign] of [["left", 1], ["right", -1]]) {
      // The newer tagging, else the older parking:lane:* whose value is how the cars stand.
      const old = tags[`parking:lane:${side}`] ?? tags["parking:lane:both"];
      const where = tags[`parking:${side}`] ?? tags["parking:both"] ?? (old && /^(parallel|diagonal|perpendicular)$/.test(old) ? tags[`parking:lane:${side}:parallel`] ?? tags["parking:lane:both:parallel"] ?? "lane" : null);
      const turned = tags[`parking:${side}:orientation`] ?? tags["parking:both:orientation"] ?? old;
      const line = (way.nodes ?? []).map(point).filter(Boolean);
      // Angled and square-on rows are not laid: their bays' depth on the street is not mapped.
      if (where in KERBSIDE && line.length > 1 && !/^(diagonal|perpendicular)$/.test(turned ?? "")) kerbs.push({ id: way.id, line, sign, where });
    }
  }
  if (countryData(country).motoBays) for (const node of nodes.values()) {
    if (node.tags?.amenity === "motorcycle_parking" && point(node.id)) add(moto, { id: node.id, point: point(node.id), capacity: parseInt(node.tags.capacity, 10) || 5 }, node.tags);
  }
  return { lots, moto, kerbs };
}

const corners = ([x, y], yaw, long, wide) => [[0, 0], [1, 1], [1, -1], [-1, 1], [-1, -1], [1, 0], [-1, 0]].map(([u, v]) =>
  [x + Math.cos(yaw) * u * long / 2 - Math.sin(yaw) * v * wide / 2, y + Math.sin(yaw) * u * long / 2 + Math.cos(yaw) * v * wide / 2]);

function inside([x, y], ring) {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) within = !within;
  }
  return within;
}

// Rows along the lot's longest edge: two rows of bays back to back, then an aisle.
function lotBays(polygon, type) {
  const { long, wide } = BAY[type];
  let best = [0, 0];
  polygon.forEach((a, i) => { const b = polygon[(i + 1) % polygon.length], d = Math.hypot(b[0] - a[0], b[1] - a[1]); if (d > best[0]) best = [d, Math.atan2(b[1] - a[1], b[0] - a[0])]; });
  const yaw = best[1], c = Math.cos(yaw), s = Math.sin(yaw);
  const u = polygon.map(([x, y]) => x * c + y * s), v = polygon.map(([x, y]) => y * c - x * s);
  const out = [], aisle = type === "car" ? AISLE_M : 1.5;
  for (let row = Math.min(...v) + long / 2 + 0.2, k = 0; row < Math.max(...v); row += long + (k++ % 2 ? 0 : aisle)) {
    for (let at = Math.min(...u) + wide / 2 + 0.2; at < Math.max(...u); at += wide) {
      const p = [at * c - row * s, at * s + row * c];
      if (corners(p, yaw + Math.PI / 2, long, wide).every(q => inside(q, polygon))) out.push({ p, yaw: yaw + (k % 2 ? -1 : 1) * Math.PI / 2 });
    }
  }
  return out;
}

// blocked([x, y]) -> whether nothing may stand there (a lane, a crossing, a house ...). road([x, y]) -> on the drawn
// carriageway; kerbside bays are measured from its edge. walk([x, y]) -> the nearest way's direction, for a mapped point.
// -> { vehicles: [{ type, position: [x, y], yaw, size }], counts: { car|kerb|motorcycle: [taken, fitting, bays] } }
export function parkVehicles(parking, { blocked, road = () => false, walk = () => null, leftSide = false }) {
  const vehicles = [], counts = { lot: [0, 0, 0], kerb: [0, 0, 0], motorcycle: [0, 0, 0] };
  const stand = (what, type, p, yaw, key, taken) => {
    const { size: [length, width] } = BAY[type];
    counts[what][2]++;
    if (corners(p, yaw, length, width).some(blocked) || vehicles.some(o => Math.hypot(o.position[0] - p[0], o.position[1] - p[1]) < width * 0.95)) return;
    counts[what][1]++;
    if (hash(key) >= taken) return;
    counts[what][0]++;
    vehicles.push({ type, position: p, yaw, size: BAY[type].size });
  };
  for (const lot of parking.lots) lotBays(lot.polygon, "car").forEach(({ p, yaw }, i) => stand("lot", "car", p, yaw, `${lot.id}:${i}`, TAKEN));
  for (const place of parking.moto) {
    if (place.polygon) lotBays(place.polygon, "motorcycle").forEach(({ p, yaw }, i) => stand("motorcycle", "motorcycle", p, yaw, `${place.id}:${i}`, 0.7));
    else {
      // Side by side along the nearest way, noses across it.
      const along = walk(place.point) ?? 0;
      for (let i = 0; i < place.capacity; i++) {
        const d = (i - (place.capacity - 1) / 2) * BAY.motorcycle.wide;
        stand("motorcycle", "motorcycle", [place.point[0] + Math.cos(along) * d, place.point[1] + Math.sin(along) * d], along + Math.PI / 2, `${place.id}:${i}`, 0.7);
      }
    }
  }
  for (const { id, line, sign, where } of parking.kerbs) {
    const total = line.slice(1).reduce((sum, b, i) => sum + Math.hypot(b[0] - line[i][0], b[1] - line[i][1]), 0);
    let start = 0;
    for (let i = 1, next = END_CLEAR_M; i < line.length; i++) {
      const [ax, ay] = line[i - 1], [bx, by] = line[i], length = Math.hypot(bx - ax, by - ay);
      for (; length && next <= start + length && next <= total - END_CLEAR_M; next += KERB_BAY_M) {
        const t = (next - start) / length, c = (bx - ax) / length, s = (by - ay) / length, out = [-s * sign, c * sign];
        const at = d => [ax + (bx - ax) * t + out[0] * d, ay + (by - ay) * t + out[1] * d];
        let edge = 0;
        while (edge < 15 && road(at(edge))) edge += 0.1;
        if (edge < 1.5 || edge >= 15) continue; // no road drawn here, or a junction's open asphalt
        // Traffic keeps to one side: a parked car faces the way of the lane beside it.
        const forward = (sign > 0) === leftSide;
        stand("kerb", "car", at(edge + KERBSIDE[where] * (BAY.car.size[1] / 2 + 0.15)), Math.atan2(s, c) + (forward ? 0 : Math.PI), `${id}:${sign}:${next}`, KERB_TAKEN);
      }
      start += length;
    }
  }
  return { vehicles, counts };
}
