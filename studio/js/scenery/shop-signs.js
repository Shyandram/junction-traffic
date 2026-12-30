// Shop signs of Taiwanese streets: flat fascia signs over the shop front (招牌, 正面型) and signs standing out from the wall,
// lettered top to bottom (直式招牌, 側懸型). Display only. A sign with a mapped shop's name is `mapped`; the rest are
// `inferred`: the map does not say a shop is there, the trade is picked and the words are the trade's, no brand.
// 招牌廣告及樹立廣告管理辦法 art. 4 (text read 2026-12-24, https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=D0070140):
// a side sign stands out at most 1.5 m, its lower edge 4.6 m up over a carriageway and 3 m elsewhere; a flat sign stands out at
// most 0.5 m. Art. 3: without a building permit a flat sign is at most 2 m tall and a side sign 6 m; signs here keep to those.
// Everything else (how many, which face, colours, which are lit, character size) is ASSUMED, judged from photographs.
import { countryData } from "../countries/index.js";
import { GROUND, SHOP_HEAD, WINDOWS, highWindow } from "../render/wall-looks.js";
import { drain } from "../render/deferred.js";
import { columnSigns } from "./sign-columns.js";
const SIDE_REACH_M = 1.5, ROAD_CLEAR_M = 4.6, WALK_CLEAR_M = 3, FLAT_MAX_M = 2, SIDE_MAX_M = 6, FLAT_MIN_M = 0.7; // a flatter board reads as a strip (assumed)
const GAP_M = 0.04, FLAT_DEPTH = 0.12, BLADE_DEPTH = 0.18, CHAR_M = 0.55, CHAR_MIN_M = 0.36;
// Looks met on ordinary streets (photographs of Yuanlin, Chiayi and Hsinchu; shares and sizes ASSUMED): a ruled border, none, a
// block of the second colour at one end, a band along the foot, and side signs made of a box to each character.
const BLADE_WIDTHS = [0.55, 0.7, 0.9], LOOKS = { flat: ["framed", "solid", "tab", "band"], side: ["framed", "solid", "tab", "cells"] };
const UPPER = ["補習班", "牙醫診所", "美容護膚", "瑜珈教室", "事務所"], UPPER_FROM = 5, UPPER_SHARE = 0.5;
export const SLOT_M = 4.5; // a shop's frontage (assumed)
// A wall face of this length is let out as this many shop frontages: the signs and the ground floors under them both ask here.
export const slotCount = length => Math.max(1, Math.round(length / SLOT_M));
// Inferred signs are few (user 2026-12-24): one flat sign to a building, two on a long one, and at most one side sign.
const SHARE = 0.35;        // of the slots on a street front that are taken as a shop (assumed)
const BLADE_SHARE = 0.4;   // of those shops, the ones with a side sign as well (assumed)
const LONG_M = 15;         // of street front from which a building may carry two (assumed)
const REPEAT_M = 30;       // no trade is inferred twice this near (assumed)
const NAME_MAX = 24;       // letters of a mapped name that are written; a longer one stops at a word
const DEEP_M = 12;         // a mapped shop further than this from any wall has no front of its own (assumed)
const TOWER = 8;           // storeys: a residential tower's street face carries no inferred signs (assumed)
const MAIN = new Set(["primary", "secondary", "tertiary", "pedestrian"]);
const NO_SIGNS = new Set(["school", "university", "church", "temple", "cathedral", "hospital", "garage", "garages", "shed", "roof",
  "greenhouse", "carport", "hut", "service", "construction", "industrial", "warehouse", "factory", "hangar", "government", "public"]);

// [words, lit at night]. Ordinary trades of a Taiwanese street.
const TRADES = [["早餐店", false], ["便當", true], ["麵店", true], ["小吃", true], ["飲料", true], ["機車行", true], ["藥局", true], ["超商", true],
  ["五金行", false], ["美髮", true], ["洗衣", false], ["牙醫診所", true], ["眼鏡行", true], ["茶行", false], ["雜貨行", false], ["服飾", true],
  ["水果行", true], ["麵包店", true], ["鐘錶行", false], ["文具行", false]];
export const INFERRED_WORDS = TRADES.map(([words]) => words);
// What a mapped shop without a name is called.
const TRADE_WORDS = { restaurant: "餐廳", cafe: "咖啡", fast_food: "速食", bar: "酒吧", pub: "酒吧", bank: "銀行", pharmacy: "藥局", chemist: "藥妝",
  dentist: "牙醫診所", clinic: "診所", doctors: "診所", convenience: "超商", car: "汽車", car_parts: "汽車百貨", motorcycle: "機車行", bakery: "麵包店",
  hairdresser: "美髮", post_office: "郵局", supermarket: "超市", mall: "購物中心", optician: "眼鏡行", clothes: "服飾" };
// Background and lettering (assumed: the common painted and lit boxes).
export const PALETTES = [["#f2c21a", "#c01f1f"], ["#f4f2ea", "#c4202a"], ["#f4f2ea", "#163f8f"], ["#b81d22", "#fbf6e6"],
  ["#1c4f9c", "#f6f6f2"], ["#1d6b46", "#f6f6f2"], ["#f4f2ea", "#1b1b1b"], ["#e2622b", "#fdf7ea"]];

const hash = value => {
  let h = 2166136261;
  for (const c of String(value)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  h = Math.imul(h ^ h >>> 15, 2246822507);
  return ((h ^ h >>> 13) >>> 0) / 4294967296;
};

// A building's walls as the drawing lays them out (render/scenery.js): straight faces with their bay width, and the storeys.
// runs: wallRuns(ring); ground: wall-looks.js GROUND; opening: wall-looks.js OPENING; photo: a photographed facade.
export function wallFront(ring, runs, { bay, ...facts }) {
  const faces = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < 0.01) continue;
    const { from, total } = runs[i], bayW = total < 1.5 ? total : total / Math.max(1, Math.round(total / bay));
    const last = faces.at(-1), dir = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    if (last && Math.abs(last.dir[0] * dir[1] - last.dir[1] * dir[0]) * length < 0.05 && last.dir[0] * dir[0] + last.dir[1] * dir[1] > 0) {
      last.b = [...b]; last.length += length;
    } else faces.push({ a: [...a], b: [...b], dir, length, from, total, bay: bayW });
  }
  return { ...facts, faces };
}

const inside = ([x, y], ring) => {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) within = !within;
  }
  return within;
};
const closest = (p, a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  const q = [a[0] + dx * t, a[1] + dy * t];
  return { q, t, distance: Math.hypot(p[0] - q[0], p[1] - q[1]) };
};
// Items by the cells their box covers.
function grid(size) {
  const cells = new Map(), cell = v => Math.floor(v / size);
  const span = (points, reach, visit) => {
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    for (let x = cell(Math.min(...xs) - reach); x <= cell(Math.max(...xs) + reach); x++)
      for (let y = cell(Math.min(...ys) - reach); y <= cell(Math.max(...ys) + reach); y++) visit(`${x},${y}`);
  };
  return {
    add(points, item) { span(points, 0, key => cells.get(key)?.push(item) ?? cells.set(key, [item])); },
    near(points, reach = 0) { const found = new Set(); span(points, reach, key => cells.get(key)?.forEach(item => found.add(item))); return found; },
  };
}

// The sign's footprint as four corners, and points over it to test against things.
const corners = ({ center, u, w, depth }, grow = 0) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => [
  center[0] + u[0] * (w / 2 + grow) * i - u[1] * (depth / 2 + grow) * j, center[1] + u[1] * (w / 2 + grow) * i + u[0] * (depth / 2 + grow) * j]);
const probes = sign => {
  const list = corners(sign, -0.01), n = Math.max(1, Math.ceil(sign.w / 0.5));
  for (let k = 0; k <= n; k++) for (const [a, b] of [[list[0], list[1]], [list[3], list[2]]]) list.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
  return list;
};
// Whether two boxes (footprint by height) overlap: separating axes of the two rectangles.
function overlap(a, b, margin = 0.05) {
  if (Math.abs(a.center[2] - b.center[2]) >= (a.h + b.h) / 2 + margin) return false;
  const ca = corners(a, margin), cb = corners(b);
  for (const [x, y] of [a.u, [-a.u[1], a.u[0]], b.u, [-b.u[1], b.u[0]]]) {
    const pa = ca.map(p => p[0] * x + p[1] * y), pb = cb.map(p => p[0] * x + p[1] * y);
    if (Math.max(...pa) <= Math.min(...pb) || Math.max(...pb) <= Math.min(...pa)) return false;
  }
  return true;
}
// Whether the line of sight from eye to head passes through the box, in the box's own frame.
function hides(sign, eye, head) {
  const local = p => [(p[0] - sign.center[0]) * sign.u[0] + (p[1] - sign.center[1]) * sign.u[1],
    -(p[0] - sign.center[0]) * sign.u[1] + (p[1] - sign.center[1]) * sign.u[0], p[2] - sign.center[2]];
  const a = local(eye), b = local(head), half = [sign.w / 2 + 0.15, sign.depth / 2 + 0.15, sign.h / 2 + 0.15];
  let lo = 0, hi = 0.98; // not the head itself
  for (let k = 0; k < 3; k++) {
    const d = b[k] - a[k];
    if (Math.abs(d) < 1e-9) { if (Math.abs(a[k]) > half[k]) return false; continue; }
    const t0 = (-half[k] - a[k]) / d, t1 = (half[k] - a[k]) / d;
    lo = Math.max(lo, Math.min(t0, t1)); hi = Math.min(hi, Math.max(t0, t1));
    if (lo > hi) return false;
  }
  return true;
}

// The mapped name, whole where it fits, never cut inside a Latin word.
function lettering(name) {
  const letters = [...name.trim()];
  if (letters.length <= NAME_MAX) return name.trim();
  const head = letters.slice(0, NAME_MAX + 1).join(""), space = head.lastIndexOf(" ");
  return (space > 0 ? head.slice(0, space) : letters.slice(0, NAME_MAX).join("")).trim();
}

// Top of the ground floor's opening above the building's base, as the wall shader draws it (render/wall-textures.js), or
// the arcade's ceiling where the front stands back.
export function openingTop({ ground, opening, floorH, top }) {
  if (top !== undefined) return top;
  if (ground === GROUND.shutter || ground === GROUND.glazing || ground === GROUND.lobby) return Math.min(floorH - SHOP_HEAD.below, SHOP_HEAD.most);
  const [, height, sill] = WINDOWS[opening] ?? highWindow(floorH);
  return Math.min(sill + height, floorH - 0.3);
}

// fronts: wallFront of every drawn building; shops: the map's (osm-scenery.js); taken: buildings the map gives another use; streets, areas: the map's; buildings: footprints;
// posts: [{ position, top }] lamp columns, sign and signal posts; heads: [{ position, yaw, back?, side?, eye?, what? }]
// signal heads and sign faces, and the way their
// approach drives; onRoad(x, y): in the drawn carriageway.
// left: mapped shops without a sign, by reason; omitted: single signs refused, by reason.
// -> { signs: [{ kind, center, u (unit, along the panel), out (the wall's outward unit), w, h, depth, text, vertical, bg, fg,
//      lit, source }], counts: { mapped, inferred }, omitted, left }
export const shopSigns = input => drain(shopSignSteps(input));

// The same a piece at a time (render/deferred.js): yields after each mapped shop and each front.
export function* shopSignSteps({ country, fronts = [], shops = [], taken = new Set(), streets = [], areas = [], buildings = [], posts = [], heads = [], onRoad = () => false }) {
  // Britain and America: only the names the map gives, on flat signs; no trade is made up there. Japan: sign-columns.js.
  const kind = countryData(country).shopSigns, abroad = kind === "fascia";
  const signs = [], omitted = {}, left = {};
  const leave = why => { left[why] = (left[why] ?? 0) + 1; };
  const skip = why => { omitted[why] = (omitted[why] ?? 0) + 1; };
  const result = () => ({ signs, omitted, left, counts: { mapped: signs.filter(s => s.source === "mapped").length, inferred: signs.filter(s => s.source === "inferred").length,
    ...(kind === "columns" && { blank: signs.filter(s => s.source === "blank").length }) } });
  if (!kind) return result();

  const walls = grid(20), placed = grid(8), standing = grid(8), roads = grid(30);
  for (const b of buildings) if ((b.min_height ?? 0) < 3) walls.add(b.footprint, b);
  for (const post of posts) standing.add([post.position], post);
  for (const street of streets) for (let i = 1; i < street.line.length; i++) {
    const a = street.line[i - 1], b = street.line[i];
    roads.add([a, b], { a, b, kind: street.tags?.highway?.replace(/_link$/, ""), tags: street.tags });
  }
  const commercial = areas.filter(area => area.kind === "commercial");
  // Ways through buildings: the wall is open there.
  const openings = fronts.flatMap(front => (front.openings ?? []).map(way => ({ ...way })));
  const within = (p, own) => [...walls.near([p])].some(b => b !== own && inside(p, b.footprint));

  // The street a face looks on to: { main, distance }, or null.
  const facing = face => {
    const mid = [(face.a[0] + face.b[0]) / 2, (face.a[1] + face.b[1]) / 2], out = [face.dir[1], -face.dir[0]];
    let best = null;
    for (const s of roads.near([mid], 22)) {
      if (!s.kind || s.kind === "service" && !s.tags?.name || ["footway", "cycleway", "steps", "path", "track", "proposed", "corridor"].includes(s.kind)) continue;
      const { q, distance } = closest(mid, s.a, s.b), l = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) || 1;
      if (distance > 22 || distance < 0.3 || (q[0] - mid[0]) * out[0] + (q[1] - mid[1]) * out[1] < 0.6 * distance) continue;
      if (Math.abs(face.dir[0] * (s.b[0] - s.a[0]) + face.dir[1] * (s.b[1] - s.a[1])) / l < 0.7) continue;
      const main = MAIN.has(s.kind);
      if (!best || main && !best.main || main === best.main && distance < best.distance) best = { main, distance };
    }
    // Another building in between shuts the face off.
    if (best) for (let d = 0.6; d < Math.min(best.distance - 2, 10); d += 1.2) if (within([mid[0] + out[0] * d, mid[1] + out[1] * d])) return null;
    return best;
  };

  // Puts a sign up unless something is in its way.
  const hang = sign => {
    const over = probes(sign);
    if (over.some(p => within(p))) return skip("no room: a wall is in the way"), false;
    if (openings.some(way => sign.center[2] - sign.h / 2 < way.top
      && over.some(p => way.line.some((b, i) => i && closest(p, way.line[i - 1], b).distance <= way.half + 0.1)))) return skip("over a way through the building"), false;
    if ([...placed.near(over, 1)].some(other => overlap(sign, other))) return skip("another sign is there"), false;
    const reach = Math.max(sign.w, sign.depth) / 2 + 1;
    if ([...standing.near([sign.center], reach)].some(post => sign.center[2] - sign.h / 2 < post.top
      && inside(post.position, corners(sign, 0.3)))) return skip("a lamp or post is there"), false;
    for (const head of heads) {
      const along = [Math.cos(head.yaw), Math.sin(head.yaw)], gone = (head.position[0] - sign.center[0]) * along[0] + (head.position[1] - sign.center[1]) * along[1];
      if (gone < -1 || gone > 70) continue;
      // Who looks: drivers by default; a pedestrian signal brings its own distances and eye height.
      for (const back of head.back ?? [8, 15, 25, 40, 60]) for (const side of head.side ?? [-6, -3, 0, 3, 6]) {
        const eye = [head.position[0] - along[0] * back - along[1] * side, head.position[1] - along[1] * back + along[0] * side, sign.base + (head.eye ?? 1.3)];
        if (hides(sign, eye, head.position)) return skip(`hides ${head.what ?? "a signal head"}`), false;
      }
    }
    delete sign.look; delete sign.size;
    signs.push(sign);
    placed.add(corners(sign), sign);
    return true;
  };

  if (kind === "columns") {
    yield* columnSigns({ fronts, shops, taken, facing, hang, leave, onRoad, hash });
    return result();
  }

  const at = (face, s) => [face.a[0] + face.dir[0] * s, face.a[1] + face.dir[1] * s];
  // A flat sign centred s metres along the face, at most `width` wide.
  const fascia = (front, face, s, width, words) => {
    const bottom = openingTop(front) + 0.08, top = Math.min(front.floorH + (front.photo ? 0.15 : 0.7), front.eave - 0.05);
    const tall = Math.min(1.5, FLAT_MAX_M, top - bottom), h = Math.max(Math.min(tall, FLAT_MIN_M), tall * (0.7 + 0.3 * words.size));
    const w = Math.min(width, face.length - 0.2);
    if (h < FLAT_MIN_M || w < 1.6) return false;
    const centre = Math.max(w / 2 + 0.1, Math.min(face.length - w / 2 - 0.1, s)), p = at(face, centre), out = [face.dir[1], -face.dir[0]];
    const off = GAP_M + FLAT_DEPTH / 2;
    const put = hang({ kind: "fascia", center: [p[0] + out[0] * off, p[1] + out[1] * off, front.base + bottom + h / 2], base: front.base,
      u: face.dir, out, w, h, depth: FLAT_DEPTH, vertical: false, ...words, style: LOOKS.flat[words.look] });
    return put && front.base + bottom + h;
  };
  // A sign standing out from the wall at the bay boundary nearest s metres along the face.
  const blade = (front, face, s, words, over = 0) => { // over: the top of the shop's own flat sign, which it clears
    // Bays are laid out over the whole run; a photographed facade's piers are not known, so there only the run's ends will do.
    const along = face.from + s, step = front.photo ? face.total : face.bay;
    const local = Math.max(0.15, Math.min(face.length - 0.15, Math.round(along / step) * step - face.from));
    const boundary = (face.from + local) / step, off = Math.abs(boundary - Math.round(boundary)) * step;
    // Where the piers are unknown the run's end may be far off: then no side sign rather than one by another shop.
    if (off > 0.16 || Math.abs(local - s) > SLOT_M / 2) return false;
    const width = BLADE_WIDTHS[Math.floor(words.size * BLADE_WIDTHS.length)];
    const p = at(face, local), out = [face.dir[1], -face.dir[0]], reach = GAP_M + width / 2;
    const center = [p[0] + out[0] * reach, p[1] + out[1] * reach];
    const road = onRoad(p[0] + out[0] * (GAP_M + width), p[1] + out[1] * (GAP_M + width)) || onRoad(...center);
    const bottom = Math.max(road ? ROAD_CLEAR_M : WALK_CLEAR_M, openingTop(front) + 0.1, over - front.base + 0.1);
    const room = Math.min(SIDE_MAX_M, front.eave - 0.1 - bottom), letters = [...words.text].length;
    const charM = Math.min(CHAR_M, width * 0.8, (room - 0.2) / letters);
    if (charM < CHAR_MIN_M) return false;
    const h = letters * charM + 0.2;
    const put = hang({ kind: "blade", center: [...center, front.base + bottom + h / 2], base: front.base, u: out, out, w: width, h, depth: BLADE_DEPTH, vertical: true, ...words, style: LOOKS.side[words.look] });
    return put && front.base + bottom + h;
  };
  const style = (seed, lit) => {
    const [bg, fg] = PALETTES[Math.floor(hash(`${seed}c`) * PALETTES.length)];
    return { bg, fg, lit, look: Math.floor(hash(`${seed}k`) * 4), size: hash(`${seed}z`) };
  };

  // Mapped shops first: they take their place before any inferred sign.
  const byId = new Map(fronts.map(front => [front.id, front]));
  const frontGrid = grid(20);
  for (const front of fronts) frontGrid.add(front.faces.flatMap(face => [face.a, face.b]), front);
  // Ground floor first; shops upstairs hang their side signs over what is then there.
  const storey = shop => ["0", "1"].includes(String(shop.level ?? "1").trim()) ? 1 : Number(String(shop.level).split(";")[0]) || 0;
  for (const shop of [...shops].sort((a, b) => (storey(a) !== 1) - (storey(b) !== 1))) {
    yield;
    const level = storey(shop), upstairs = level !== 1;
    if (abroad && (upstairs || !shop.name)) { leave(shop.name ? "a shop above the ground floor" : "the map gives no name"); continue; }
    if (upstairs && (level < 2 || !/^[^A-Za-z]{2,7}$/u.test(shop.name ?? ""))) { leave("a shop above the ground floor"); continue; }
    if (/停業|歇業|closed/i.test(shop.name ?? "")) { leave("the map says it has closed"); continue; }
    const own = byId.get(shop.id);
    let best = null;
    for (const front of own ? [own] : frontGrid.near([shop.position], DEEP_M)) for (const face of front.faces) {
      const { t, distance } = closest(shop.position, face.a, face.b);
      if (!own && distance > DEEP_M || face.length < 1.8) continue;
      const street = facing(face);
      if (!street) continue;
      const cost = distance + street.distance * 0.3;
      if (!best || cost < best.cost) best = { front, face, s: t * face.length, cost };
    }
    if (!best) { leave("no street front near the mapped shop"); continue; }
    const text = lettering(shop.name ?? TRADE_WORDS[shop.trade] ?? "商店");
    const words = { text, source: "mapped", trade: shop.trade, ...style(shop.id, true) };
    if (upstairs) {
      // At its own floor if it fits there, else wherever above the ground floor there is room.
      const { front, face, s } = best, floors = [Math.min(level, front.storeys) - 1, 1, 2, 3];
      if (!floors.some(k => [0, -1, 1, -2, 2].some(shift => blade(front, face, s + shift * front.bay, words, front.base + k * front.floorH)))) leave("a shop above the ground floor");
      continue;
    }
    const width = Math.max(2.6, Math.min(8, [...text].length * (abroad ? 0.4 : 0.7) + 0.8));
    let up = false;
    for (const shift of [0, 2, -2, 4, -4, 6, -6]) if ((up = fascia(best.front, best.face, best.s + shift, width, words))) break;
    if (!up) leave("no room on the wall");
    // A name short enough to read downwards stands out from the wall as well.
    if (!abroad && up && shop.name && /^[^A-Za-z]{2,7}$/u.test(text) && hash(`${shop.id}b`) < 0.6) blade(best.front, best.face, best.s + width / 2, words, up);
  }

  const said = []; // inferred signs so far: [words, position]
  for (const front of abroad ? [] : fronts) {
    yield;
    const commerce = front.kind === "retail" || front.kind === "commercial" || front.kind === "supermarket";
    if (taken.has(front.id) || shops.some(shop => shop.id === front.id) || NO_SIGNS.has(front.kind) || front.ground === 3 || !commerce && front.storeys >= TOWER) continue;
    const slots = [];
    let length = 0;
    for (const [f, face] of front.faces.entries()) {
      if (face.length < 2.8) continue;
      const street = facing(face);
      if (!street) continue;
      const mid = at(face, face.length / 2);
      if (!street.main && !commerce && !commercial.some(area => inside(mid, area.polygon))) continue;
      length += face.length;
      const count = slotCount(face.length), slot = face.length / count;
      for (let k = 0; k < count; k++) {
        const seed = `${front.id}:${f}:${k}:${front.variation}`;
        if (hash(`${seed}f`) < SHARE) slots.push({ face, k, slot, seed });
      }
    }
    let flats = 0, blades = 0, hung = null; // hung: where the side sign went, for a second trade above it
    const most = length >= LONG_M ? 2 : 1;
    // In an order of their own, so that the shop is not always at the wall's first corner.
    for (const { face, k, slot, seed } of slots.sort((a, b) => hash(`${a.seed}o`) - hash(`${b.seed}o`))) {
      if (flats >= most) break;
      const p = at(face, (k + 0.5) * slot), first = Math.floor(hash(seed) * TRADES.length);
      const [text, lit] = TRADES.map((_, i) => TRADES[(first + i) % TRADES.length])
        .find(([words]) => !said.some(([w, q]) => w === words && Math.hypot(p[0] - q[0], p[1] - q[1]) < REPEAT_M)) ?? TRADES[first];
      const words = { text, source: "inferred", ...style(seed, lit && hash(`${seed}l`) < 0.85) };
      const top = fascia(front, face, (k + 0.5) * slot, slot - 0.2, words);
      if (!top) continue;
      flats++;
      said.push([text, p]);
      // A building with a second trade often hangs its side sign over the first one's (share assumed).
      if (hung && text !== hung.text && hash(`${seed}w`) < UPPER_SHARE) { blade(hung.front, hung.face, hung.s, words, hung.over); hung = null; }
      if (!blades && hash(`${seed}b`) < BLADE_SHARE) for (const s of [k * slot + 0.2, (k + 1) * slot - 0.2]) {
        const over = blade(front, face, s, words, top);
        if (!over) continue;
        blades++;
        hung = { front, face, s, text, over };
        // On a taller house a second business upstairs often has its own sign above (share assumed).
        if (front.storeys >= UPPER_FROM && hash(`${seed}u`) < UPPER_SHARE) {
          const trade = UPPER[Math.floor(hash(`${seed}t`) * UPPER.length)];
          blade(front, face, s, { text: trade, source: "inferred", ...style(`${seed}u`, hash(`${seed}v`) < 0.7) }, over);
        }
        break;
      }
    }
  }
  return result();
}
