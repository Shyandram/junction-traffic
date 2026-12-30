// Where the piers of a bridge can stand: clear of every road, junction paving, ramp, trench and railway below. A pier is
// moved along the deck first, then made a frame astride what is below, and left out and listed only if neither fits.
import { densify, nearestStation, polylineLength, poseAlong } from "./geometry.js";

const SPAN_M = 28;                       // assumed: an urban girder viaduct
const SPAN_MIN_M = 15, SPAN_MAX_M = 45;  // assumed: the range a pier is moved within
const FRAME_M = 25;                      // assumed: the longest cross beam between two columns
export const FOOT_M = 0.67;              // half the plinth of a column (scene-builder.js bridgePier)
const SHY_M = 0.3;                       // assumed
export const SOFFIT_M = 0.9, BEAM_M = 0.5; // the deck as drawn; a frame's beam keeps within the 1.4 m the importer gives a deck
const CLEARANCE_M = 4.6;                 // 市區道路及附屬工程設計標準 §14
const RAIL_HALF_M = 1.7;                 // the drawn ballast

// decks: [{ id, center, width }] of the raised lanes. road(x, y, margin, top): a road surface within margin, below top.
// rails: lines of the tracks on the ground. -> { piers: [{ deck, at: [x, y, z], yaw, width, columns: [[x, y]], beam }], omitted }
export function planPiers(decks, { groundZ, road, holes = [], rails = [], walls = [] }) {
  const lines = decks.map(deck => ({ ...deck, points: densify(deck.center, 2) }));
  const piers = [], omitted = [];
  const inQuad = (quad, x, y, margin) => quad.every((a, i) => {
    const b = quad[(i + 1) % quad.length];
    return (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) > -margin * Math.hypot(b[0] - a[0], b[1] - a[1]);
  });
  const clear = ([x, y], top) => !road(x, y, FOOT_M + SHY_M, top) && !holes.some(hole => inQuad(hole, x, y, FOOT_M))
    && !rails.some(line => nearestStation(line, [x, y]).distance < RAIL_HALF_M + FOOT_M)
    && !walls.some(ring => ring.reduce((within, [xi, yi], i) => { const [xj, yj] = ring.at(i - 1); return (yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi ? !within : within; }, false));
  // The deck across at this station: this lane and those beside it at the same level.
  const across = (own, p, yaw) => {
    const n = [-Math.sin(yaw), Math.cos(yaw)];
    const strips = lines.filter(other => other !== own).flatMap(other => {
      const near = nearestStation(other.points, p);
      if (near.distance > 15) return [];
      const q = poseAlong(other.points, near.s), dx = q.position[0] - p[0], dy = q.position[1] - p[1];
      if (Math.abs(q.position[2] - p[2]) > 0.8 || Math.abs(Math.cos(q.yaw - yaw)) < 0.9 || Math.abs(dx * Math.cos(yaw) + dy * Math.sin(yaw)) > 1) return [];
      const d = dx * n[0] + dy * n[1];
      return [[d - other.width / 2, d + other.width / 2]];
    });
    let lo = -own.width / 2, hi = own.width / 2;
    for (let grown = true; grown;) {
      grown = false;
      for (const [a, b] of strips) if (a <= hi + 1.5 && b >= lo - 1.5 && (a < lo || b > hi)) { lo = Math.min(lo, a); hi = Math.max(hi, b); grown = true; }
    }
    return { lo, hi, n };
  };
  for (const line of lines) {
    const length = polylineLength(line.points);
    const station = s => {
      const { position, yaw } = poseAlong(line.points, s), { lo, hi, n } = across(line, position, yaw), mid = (lo + hi) / 2;
      return { s, position, yaw, lo, hi, n, at: [position[0] + n[0] * mid, position[1] + n[1] * mid, position[2]] };
    };
    // A pier near by holds this lane only if the lane lies on the deck it was made for.
    const served = here => piers.some(pier => {
      const dx = here.position[0] - pier.at[0], dy = here.position[1] - pier.at[1], c = Math.cos(pier.yaw), s = Math.sin(pier.yaw);
      return Math.abs(pier.at[2] - here.position[2]) < 1.5 && Math.abs(dx * c + dy * s) < SPAN_MIN_M && Math.abs(dy * c - dx * s) <= pier.width / 2 + 0.5;
    });
    const column = here => clear(here.at, here.position[2] - SOFFIT_M - 0.1) ? { columns: [here.at.slice(0, 2)] } : null;
    const frame = here => {
      const top = here.position[2] - SOFFIT_M - BEAM_M;
      const foot = (edge, side) => {
        for (let out = FOOT_M + SHY_M; out <= FRAME_M / 2; out += 0.5) {
          const p = [here.position[0] + here.n[0] * (edge + side * out), here.position[1] + here.n[1] * (edge + side * out)];
          if (clear(p, top)) return { p, lat: edge + side * out };
        }
        return null;
      };
      const a = foot(here.lo, -1), b = foot(here.hi, 1);
      if (!a || !b || b.lat - a.lat > FRAME_M) return null;
      // Whatever passes under the beam keeps its clearance.
      for (let lat = a.lat; lat <= b.lat; lat += 0.5) {
        if (road(here.position[0] + here.n[0] * lat, here.position[1] + here.n[1] * lat, 0, here.position[2] - SOFFIT_M - 0.1, top - CLEARANCE_M)) return null;
      }
      return { columns: [a.p, b.p], beam: true };
    };
    let last = null;
    for (let target = 0; target <= length;) {
      const from = last === null ? 0 : last + SPAN_MIN_M, to = Math.min(length, last === null ? SPAN_MIN_M : last + SPAN_MAX_M);
      if (from > length) break;
      const stations = [];
      for (let s = from; s <= to; s += 2) stations.push(station(s));
      stations.sort((a, b) => Math.abs(a.s - target) - Math.abs(b.s - target));
      let done = stations.find(served);
      if (!done) {
        const high = stations.filter(here => here.position[2] - SOFFIT_M - groundZ > 1);
        for (const make of [column, frame]) {
          for (const here of high) {
            const made = make(here);
            if (!made) continue;
            piers.push({ deck: line.id, at: here.at, yaw: here.yaw, width: here.hi - here.lo, lo: here.lo, hi: here.hi, ...made });
            done = here;
            break;
          }
          if (done) break;
        }
        if (!done && high.length) omitted.push({ deck: line.id, at: high[0].at });
      }
      last = done?.s ?? target;
      target = last + SPAN_M;
    }
  }
  return { piers, omitted };
}
