// The ground floor of an inferred street front, one shop frontage at a time. Where a shop sign hangs (scenery/shop-signs.js
// places them) there is an open shop; the other frontages of a shop street are closed shutters or stair doors, and a side
// street's are house doors, garage shutters or a window. All of it inferred, none of it the real building.
import { MATERIAL } from "./geometry.js";
import { FACADE_BASE, GROUND, random, roomSeed } from "./wall-looks.js";
import { openingTop, slotCount } from "../scenery/shop-signs.js";

// A lit shop front from p to q as a light source (lamp-shade.js), just in front of it.
const shopLight = (p, q, out) => ({ x: (p[0] + q[0]) / 2 + out[0] * 0.1, y: (p[1] + q[1]) / 2 + out[1] * 0.1, out, width: Math.hypot(q[0] - p[0], q[1] - p[1]) });

// The face of the signs' front that the edge a-b lies on, and how far along it the edge starts.
function faceOf(front, a, b) {
  const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  for (const face of front.faces) {
    const x = mid[0] - face.a[0], y = mid[1] - face.a[1], s = x * face.dir[0] + y * face.dir[1];
    if (s > -0.01 && s < face.length + 0.01 && Math.abs(x * face.dir[1] - y * face.dir[0]) < 0.3) {
      return { face, start: (a[0] - face.a[0]) * face.dir[0] + (a[1] - face.a[1]) * face.dir[1] };
    }
  }
  return null;
}

// Which inside the wall shader gives a shop (wall-textures.js shopRoom), from the map's shop= or amenity= value where it has
// one, else from the words on its sign. The picture is a typical one of the trade, not the real shop's.
const TRADES_BY_LOOK = [
  /^(convenience|supermarket|books|newsagent|chemist|pharmacy|stationery|bakery|butcher|greengrocer|alcohol|hardware|doityourself|toys|gift|variety_store|florist)$/,
  /^(restaurant|cafe|fast_food|bar|pub|ice_cream|coffee|confectionery|deli)$/,
  /^(bank|post_office|dentist|clinic|doctors|veterinary|optician|hairdresser|beauty|estate_agent|bookmaker|laundry|dry_cleaning|funeral_directors|copyshop|locksmith|travel_agency|mobile_phone|telecommunication|car|car_parts|car_repair|motorcycle|bicycle|insurance|money_lender)$/,
  /^(clothes|shoes|fashion|boutique|charity|department_store|bag|jewelry|sports|outdoor)$/,
];
export function shopLook(text, trade = null) {
  const mapped = trade ? TRADES_BY_LOOK.findIndex(kinds => kinds.test(trade)) : -1;
  if (mapped >= 0) return mapped;
  return /麵|便當|小吃|飲|餐|食|咖啡|茶|酒/.test(text) ? 1 : /服飾|衣|鞋/.test(text) ? 3
    : /髮|診所|牙|銀行|郵局|眼鏡|洗衣|美容|補習|瑜珈|事務|通訊|機車|汽車|車行|車業|輪胎|腳踏車|單車|修理/.test(text) ? 2 : 0;
}
export { roomSeed };

// Where the signs on this face stand along it, from and to.
export const signSpans = (signs, face) => signs.filter(sign => {
  const out = [face.dir[1], -face.dir[0]], away = (sign.center[0] - face.a[0]) * out[0] + (sign.center[1] - face.a[1]) * out[1];
  return sign.kind === "fascia" && sign.out[0] * out[0] + sign.out[1] * out[1] > 0.9 && away > -0.2 && away < 1;
}).map(sign => { const s = (sign.center[0] - face.a[0]) * face.dir[0] + (sign.center[1] - face.a[1]) * face.dir[1]; return [s - sign.w / 2 - 0.3, s + sign.w / 2 + 0.3, sign.trade]; });

// Whether a sign hangs on this face over the frontage from s0 to s1.
export const signed = (signs, face, s0, s1) => Boolean(signOver(signs, face, s0, s1));
function signOver(signs, face, s0, s1) { // flat signs only: a side sign upstairs is not the shop below it
  const out = [face.dir[1], -face.dir[0]];
  return signs.find(sign => {
    const x = sign.center[0] - face.a[0], y = sign.center[1] - face.a[1];
    const s = x * face.dir[0] + y * face.dir[1], away = x * out[0] + y * out[1];
    if (sign.kind !== "fascia" || sign.out[0] * out[0] + sign.out[1] * out[1] < 0.9 || away < -0.2 || away > 1) return false;
    const half = sign.w / 2;
    return Math.min(s1, s + half) - Math.max(s0, s - half) > Math.min(0.6, half);
  });
}

export function addGrounds(writerAt, { a, b, inner, top, base, floorH, storeys, look, colour, plainColour, use, id, front, houses = 0, houseColour, run }, signs, lights) {
  const on = faceOf(front, a, b);
  if (!on) return;
  const { face, start } = on, length = Math.hypot(b[0] - a[0], b[1] - a[1]), t = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  const along = p => (p[0] - a[0]) * t[0] + (p[1] - a[1]) * t[1];
  const here = signs.filter(sign => Math.abs(sign.center[0] - a[0]) < length + 20 && Math.abs(sign.center[1] - a[1]) < length + 20);
  const from = Math.max(0, along(inner[0])), to = Math.min(length, along(inner[1]));
  // The drawn line: the edge itself, or set back under an arcade.
  const depth = [(inner[0][0] - a[0]) - t[0] * along(inner[0]), (inner[0][1] - a[1]) - t[1] * along(inner[0])];
  const at = s => [a[0] + t[0] * s + depth[0], a[1] + t[1] * s + depth[1]];
  const count = slotCount(face.length), slot = face.length / count, paint = look.layer < FACADE_BASE ? colour : plainColour;
  for (let k = 0; k < count; k++) {
    const s0 = Math.max(from, k * slot - start), s1 = Math.min(to, (k + 1) * slot - start);
    if (s1 - s0 < 0.02) continue;
    const own = random(look.seed, 31 + k + (Number(id) % 97 || 0)), pick = random(own, 5);
    const shop = s1 - s0 < 1 ? null : // Where an arcade turns the corner the wall stops short of the face's end: a sign out there belongs to the last wall.
      signOver(here, face, from > 0.01 && s0 < from + 1 ? 0 : k * slot, to < length - 0.01 && s1 > to - 1 ? face.length : (k + 1) * slot);
    const code = s1 - s0 < 1 ? GROUND.blank : shop ? GROUND.open
      : use === "shops" && look.ground === GROUND.glazing ? GROUND.lobby // an office's or shop building's own glass
      : use === "shops" ? (pick < 0.65 ? GROUND.shutter : GROUND.door)
        : pick < 0.4 ? GROUND.door : pick < 0.7 ? GROUND.shutter : GROUND.same;
    // One bay per frontage: the wall's own axes restart where the frontage starts.
    const o = at(k * slot - start), p = at(s0), q = at(s1), w = writerAt(p[0], p[1]);
    w.material = MATERIAL.wall;
    w.face = { o: [o[0], o[1], base], t: [t[0], t[1], 0], b: [0, 0, 1], bayW: slot, floorH,
      look: [look.plain, look.opening + 8 * code, shop ? roomSeed(shopLook(shop.text ?? "", shop.trade), own) : code === GROUND.lobby ? roomSeed(2, own) : own,
        storeys + (look.tint ? 1024 : 0)] };
    // A frontage that spans two houses changes tiles where they meet.
    const cuts = [s0, ...Array.from({ length: houses }, (_, j) => j * run.total / houses - run.from).filter(s => s > s0 + 0.05 && s < s1 - 0.05), s1];
    for (let j = 1; j < cuts.length; j++) {
      const c = at(cuts[j - 1]), d = at(cuts[j]);
      w.quad([c[0], c[1], base], [d[0], d[1], base], [d[0], d[1], top], [c[0], c[1], top], houseColour?.((cuts[j - 1] + cuts[j]) / 2) ?? paint, [t[1], -t[0], 0]);
    }
    if (code === GROUND.open) lights.push(shopLight(p, q, [t[1], -t[0]]));
    w.face = null;
  }
}

// A flat sign on a wall that has no inferred street front (a mapped shop on a side wall, a low building, a passage
// house) still gets an open shop under it: its frontage is drawn just in front of the wall. fronts: the signs' wall
// fronts, each with the wall's plain skin; drawn: the edges addGrounds covers, { front, a, b }.
export function* addSignedFronts(writerAt, fronts, drawn, signs, lights) {
  const done = new Set(), on = (face, [x, y]) => {
    const dx = x - face.a[0], dy = y - face.a[1];
    return { s: dx * face.dir[0] + dy * face.dir[1], away: dx * face.dir[1] - dy * face.dir[0] };
  };
  const boxes = fronts.map(front => {
    const xs = front.faces.flatMap(face => [face.a[0], face.b[0]]), ys = front.faces.flatMap(face => [face.a[1], face.b[1]]);
    return [Math.min(...xs) - 1.5, Math.min(...ys) - 1.5, Math.max(...xs) + 1.5, Math.max(...ys) + 1.5, front];
  });
  for (const sign of signs) {
    if (sign.kind !== "fascia") continue;
    yield;
    const [x, y] = sign.center;
    for (const [x0, y0, x1, y1, front] of boxes) if (x >= x0 && x <= x1 && y >= y0 && y <= y1) for (const face of front.faces) {
      const out = [face.dir[1], -face.dir[0]], { s, away } = on(face, sign.center);
      if (!front.skin || sign.out[0] * out[0] + sign.out[1] * out[1] < 0.9 || away < -0.2 || away > 1 || s < 0 || s > face.length) continue;
      const covered = drawn.some(edge => {
        if (edge.front !== front) return false;
        const p = on(face, edge.a), q = on(face, edge.b);
        return Math.abs(p.away) < 0.3 && Math.abs(q.away) < 0.3 && Math.abs(q.s - p.s) >= 1 && s >= Math.min(p.s, q.s) && s <= Math.max(p.s, q.s);
      });
      const count = slotCount(face.length), slot = face.length / count, k = Math.min(count - 1, Math.floor(s / slot));
      const key = `${front.id},${face.a},${k}`;
      if (covered || done.has(key) || slot < 1) continue;
      done.add(key);
      const at = d => [face.a[0] + face.dir[0] * d + out[0] * 0.02, face.a[1] + face.dir[1] * d + out[1] * 0.02];
      const o = at(k * slot), q = at((k + 1) * slot), top = front.base + openingTop(front), w = writerAt(o[0], o[1]);
      w.material = MATERIAL.wall;
      w.face = { o: [o[0], o[1], front.base], t: [face.dir[0], face.dir[1], 0], b: [0, 0, 1], bayW: slot, floorH: front.floorH,
        look: [front.skin.plain, front.opening + 8 * GROUND.open, roomSeed(shopLook(sign.text ?? "", sign.trade), random(front.skin.seed, 31 + k)), front.storeys + front.skin.tint] };
      w.quad([o[0], o[1], front.base], [q[0], q[1], front.base], [q[0], q[1], top], [o[0], o[1], top], front.skin.colour, [out[0], out[1], 0]);
      lights.push(shopLight(o, q, out));
      w.face = null;
    }
  }
}
