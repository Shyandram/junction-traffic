// Shop signs of a Japanese city centre: 袖看板, a column of panels standing out from the street front, one to a storey, and the
// shop's name in letters over its own front. Called by shop-signs.js, which knows what is in a sign's way.
// A panel is lettered only where the map names a shop of that building; the others are blank: a tenant is there, who is not known.
// LIMITS: 東京都屋外広告物条例施行規則 別表第三, signs standing out from a building: at most 1 m over the road's edge and 1.5 m from the
// wall; the lower edge at least 3.5 m up over a pavement, 4.5 m over a road without one (text in 屋外広告物のしおり 2026, read 2026-12-27:
// https://www.toshiseibi.metro.tokyo.lg.jp/documents/d/toshiseibi/kou-siori2026-p61-95_booklet). The walls stand on the road's edge
// here [assumed], so 1 m it is. Which buildings carry a column, where on the front, its width, colours and what is lit are ASSUMED, judged
// from photographs (city-fronts.js names them).
export const LIMITS = { reach: 1, overWalk: 3.5, overRoad: 4.5 };
export const TINY_M2 = 15; // [assumed] a block this small is no house: plain walls, no shop, no sign column
const WALL_GAP = 0.04, PANEL_GAP = 0.08, PANEL_DEPTH = 0.24, WIDTHS = [0.7, 0.85, 0.95], MOST = 9, SHARE = { narrow: 0.42, wide: 0.14 }, NARROW_M = 13;
const HEAD_M = 3.1, UNDER_FLOOR = 0.6, BOARD_M = 0.5; // the shop's glass ends here (render/city-fronts-glsl.js), the name goes over it
const NO_COLUMN = new Set(["hotel", "house", "school", "hospital", "public", "government", "temple", "church", "train_station", "construction", "roof", "garage", "shed", "station_entrance"]);
// [ground, letters, weight]
export const PANELS = [["#f3f2ec", "#1d1d1f", 0.3], ["#f3f2ec", "#8c1c22", 0.08], ["#f3f2ec", "#1d3c6e", 0.1], ["#19191b", "#f1efe8", 0.18], ["#e9e2cf", "#3a2417", 0.1],
  ["#1e3357", "#f4f3ee", 0.08], ["#7d1a20", "#f6efe2", 0.06], ["#33271f", "#e2cf9d", 0.05], ["#25493a", "#f1efe4", 0.05]];
const BOARDS = [["#1a1a1c", "#f1efe8", 0.4], ["#efede6", "#1d1d1f", 0.35], ["#33271f", "#e2cf9d", 0.15], ["#1e3357", "#f4f3ee", 0.1]];
// A blank panel is seldom white: a row of white ones reads as boards, not as signs.
const BLANKS = [["#19191b", "#8f8a80", 0.24], ["#33271f", "#b59d6c", 0.14], ["#1e3357", "#c9ccd2", 0.16], ["#7d1a20", "#d9c7a8", 0.1], ["#25493a", "#c7ccb8", 0.08], ["#d8cfba", "#5b4636", 0.14], ["#8d8f90", "#e9e7e1", 0.14]];
const BLANK = ["block", "foot", "rule", "block", "stripe", "solid"]; // fields of colour, no letters and nobody's mark
const weighted = (list, value) => { let sum = 0; return list.find(row => value < (sum += row.at(-1))) ?? list[0]; };

// The storeys a mapped shop is on, counted from 0 at street level as OpenStreetMap does; below ground negative; none given: 0.
export const floorsOf = level => {
  const floors = String(level ?? "0").split(/[;,]/).flatMap(part => {
    const range = part.trim().match(/^(-?\d+)\s*-\s*(-?\d+)$/);
    return range ? Array.from({ length: Math.min(30, Math.abs(range[2] - range[1]) + 1) }, (_, i) => Math.min(+range[1], +range[2]) + i) : [Number(part)];
  }).filter(Number.isInteger);
  return floors.length ? floors : [0];
};
const wide = text => [...text].reduce((sum, c) => sum + (/[\u0000-\u024f\s]/u.test(c) ? 0.56 : 1), 0); // letters, in full-width ones
const area = faces => Math.abs(faces.reduce((sum, { a, b }) => sum + a[0] * b[1] - b[0] * a[1], 0) / 2);
const holds = (front, [x, y]) => {
  let within = false;
  for (const { a, b } of front.faces) if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) within = !within;
  return within;
};

// facing(face) -> the street it looks on to or null; hang(sign) -> whether it went up; leave(why): a mapped shop with no sign.
export function* columnSigns({ fronts, shops, taken, facing, hang, leave, onRoad, hash }) {
  const tenants = new Map(), streets = new Map();
  const street = front => {
    if (!streets.has(front)) streets.set(front, front.faces.map(face => ({ face, street: face.length >= 2.4 ? facing(face) : null })).filter(row => row.street));
    return streets.get(front);
  };
  const at = (face, s, off) => [face.a[0] + face.dir[0] * s + face.dir[1] * off, face.a[1] + face.dir[1] * s - face.dir[0] * off];
  const near = (p, { a, dir, length }) => { const s = Math.max(0, Math.min(length, (p[0] - a[0]) * dir[0] + (p[1] - a[1]) * dir[1])); return { s, distance: Math.hypot(a[0] + dir[0] * s - p[0], a[1] + dir[1] * s - p[1]) }; };
  for (const shop of shops) {
    yield;
    if (!shop.name) { leave("the map gives no name"); continue; }
    if (/閉店|休業中|closed/i.test(shop.name)) { leave("the map says it has closed"); continue; }
    const own = fronts.find(front => front.id === shop.id) ?? fronts.find(front => holds(front, shop.position))
      ?? fronts.map(front => ({ front, distance: Math.min(...front.faces.map(face => near(shop.position, face).distance)) })).filter(row => row.distance < 6).sort((a, b) => a.distance - b.distance)[0]?.front;
    if (own?.landmark) { leave("a building with a model of its own"); continue; }
    if (!own || !street(own).length) { leave("no street front near the mapped shop"); continue; }
    (tenants.get(own) ?? tenants.set(own, []).get(own)).push(shop);
  }
  for (const front of fronts) {
    yield;
    const faces = street(front), named = tenants.get(front) ?? [], r = k => hash(`${front.id}:${front.variation}:${k}`);
    if (front.landmark || !faces.length) continue;
    // The names of the shops at street level, over their fronts.
    for (const shop of named.filter(shop => floorsOf(shop.level).includes(0))) {
      const text = shop.name.trim(), h = Math.min(BOARD_M, front.floorH - Math.min(front.floorH - UNDER_FLOOR, HEAD_M) - 0.1);
      const w = Math.max(1.4, wide(text) * h * 0.66 + 0.5), [bg, fg] = weighted(BOARDS, hash(`${shop.id}b`));
      const spot = faces.map(({ face }) => ({ face, ...near(shop.position, face) })).filter(row => row.face.length > w + 0.3).sort((a, b) => a.distance - b.distance)[0];
      if (!spot || h < 0.28 || w > 9) { leave("no room on the wall"); continue; }
      const up = front.base + Math.min(front.floorH - UNDER_FLOOR, HEAD_M) + 0.07 + h / 2;
      const put = [0, 1.5, -1.5, 3, -3, 5, -5].some(shift => {
        const s = Math.max(w / 2 + 0.15, Math.min(spot.face.length - w / 2 - 0.15, spot.s + shift));
        return hang({ kind: "fascia", center: [...at(spot.face, s, WALL_GAP + 0.05), up], base: front.base, u: spot.face.dir, out: [spot.face.dir[1], -spot.face.dir[0]],
          w, h, depth: 0.1, vertical: false, text, bg, fg, lit: true, style: "solid", source: "mapped", trade: shop.trade, script: "ja" });
      });
      if (!put) leave("no room on the wall");
    }
    // The column: at one end of the longest street front, clear of the corner.
    const upstairs = named.filter(shop => !floorsOf(shop.level).includes(0)), main = faces.reduce((a, b) => b.face.length > a.face.length ? b : a).face;
    const share = main.length < NARROW_M ? SHARE.narrow : SHARE.wide;
    if (NO_COLUMN.has(front.kind) || area(front.faces) < TINY_M2 || front.storeys < 3 || taken.has(front.id) || !upstairs.length && (front.storeys > 12 || r("c") > share)) {
      upstairs.forEach(() => leave("a shop above the ground floor of a building with no column"));
      continue;
    }
    const w = WIDTHS[Math.floor(r("w") * WIDTHS.length)], first = r("e") < 0.5, reach = WALL_GAP + w / 2;
    for (const s of [0.3, main.length - 0.3].sort((a, b) => first ? a - b : b - a)) {
      const p = at(main, s, reach), over = onRoad(...at(main, s, WALL_GAP + w)) || onRoad(...p) ? LIMITS.overRoad : LIMITS.overWalk;
      const most = Math.min(front.storeys, MOST + 1), waiting = [...upstairs];
      let hung = 0;
      for (let floor = 1; floor < most; floor++) {
        const low = Math.max(front.base + over, front.base + floor * front.floorH + PANEL_GAP / 2), high = Math.min(front.base + (floor + 1) * front.floorH - PANEL_GAP / 2, front.eave - 0.3);
        if (high - low < 1.6) continue;
        // A shop's own storey first; what is left (basements, storeys over the column) takes the lowest panel.
        const mine = waiting.findIndex(shop => floorsOf(shop.level).includes(floor)), k = mine >= 0 ? mine : hung ? -1 : waiting.findIndex(shop => floorsOf(shop.level).every(f => f < 0 || f >= most));
        const shop = k >= 0 ? waiting.splice(k, 1)[0] : null, [bg, fg] = weighted(shop ? PANELS : BLANKS, hash(`${front.id}:${floor}p`));
        if (hang({ kind: "blade", center: [...p, (low + high) / 2], base: front.base, u: [main.dir[1], -main.dir[0]], out: [main.dir[1], -main.dir[0]], w, h: high - low, depth: PANEL_DEPTH, vertical: true,
          text: shop?.name.trim() ?? "", bg, fg, lit: hash(`${front.id}:${floor}l`) < 0.75, style: shop ? "solid" : BLANK[Math.floor(hash(`${front.id}:${floor}s`) * BLANK.length)], source: shop ? "mapped" : "blank", ...(shop && { trade: shop.trade }), script: "ja" })) hung++;
        else if (shop) waiting.push(shop);
      }
      if (hung) { waiting.forEach(() => leave("no panel left for it")); break; }
    }
  }
}
