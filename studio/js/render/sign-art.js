// What is on each sign plate, as filled paths: the official faces (sign-faces.js) and the text set on them. Pure; signs.js
// paints the result on a canvas. A plate is { w, layers: [[colour, path, matrix?]] } in units 1000 to the plate's width.
import { CJK, FACES, LATIN } from "./sign-faces.js";
import { JP_FACES } from "./sign-faces-jp.js";

const glyph = c => LATIN[c] ?? CJK[c];
const extent = path => { const v = path.match(/-?\d+/g).map(Number), ys = v.filter((_, i) => i % 2); return [Math.min(...ys), Math.max(...ys)]; };
const CAP = extent(LATIN.H[1]), HAN = extent((CJK["停"] ?? LATIN.H)[1]);

// Text `height` tall (capitals, or a Chinese character) centred on x with its foot at y, narrowed to `width` if wider. A character
// not shipped is drawn by the browser with its own font (layer [colour, null, matrix, character]).
export function lettering(text, colour, x, y, height, width = Infinity) {
  const chars = [...text], han = chars.some(c => c.codePointAt(0) >= 0x2e80);
  const [top, foot] = han ? HAN : CAP, k = height / (foot - top);
  const advance = c => glyph(c)?.[0] ?? (c.codePointAt(0) >= 0x2e80 ? 1000 : 550);
  const natural = chars.reduce((sum, c) => sum + advance(c), 0) * k, squeeze = Math.min(1, width / natural);
  let at = x - natural * squeeze / 2;
  return chars.map(c => {
    const matrix = [k * squeeze, 0, 0, k, at, y - foot * k], g = glyph(c);
    at += advance(c) * k * squeeze;
    return g ? [colour, g[1], matrix] : [colour, null, matrix, c];
  }).filter(layer => layer[1] !== "");
}
export const textWidth = (text, height) => {
  const han = [...text].some(c => c.codePointAt(0) >= 0x2e80), [top, foot] = han ? HAN : CAP;
  return [...text].reduce((sum, c) => sum + (glyph(c)?.[0] ?? (c.codePointAt(0) >= 0x2e80 ? 1000 : 550)), 0) * height / (foot - top);
};

const rect = (x0, y0, x1, y1) => `M${x0} ${y0}L${x1} ${y0} ${x1} ${y1} ${x0} ${y1}Z`;
// A bordered rectangle plate 1000 wide and h tall.
const board = (h, ground, rim, inset, border) => [[rim === null ? ground : rim, rect(0, 0, 1000, h)],
  ...(rim === null ? [] : [[ground, rect(inset, inset, 1000 - inset, h - inset)], ...(border ? [[rim, ""]] : [])])].filter(([, d]) => d);
const framed = (h, ground, line, gap, stroke) => [[ground, rect(0, 0, 1000, h)], [line, rect(gap, gap, 1000 - gap, h - gap)],
  [ground, rect(gap + stroke, gap + stroke, 1000 - gap - stroke, h - gap - stroke)]];

const SHORT = { Street: "St", Avenue: "Ave", Road: "Rd", Boulevard: "Blvd", Drive: "Dr", Place: "Pl", Court: "Ct", North: "N", South: "S", East: "E", West: "W" };
export const bladeName = name => name.split(" ").map(word => SHORT[word] ?? word).join(" ");

// Japanese words are left to the reader's own font (the shipped characters are Chinese forms): centred on x, `em` tall from y.
function japanese(text, colour, x, y, em, width = Infinity) {
  const chars = [...text], narrow = c => c.codePointAt(0) < 0x2e80, natural = chars.reduce((sum, c) => sum + (narrow(c) ? 0.55 : 1), 0) * em;
  const squeeze = Math.min(1, width / natural);
  let at = x - natural * squeeze / 2;
  return chars.map(c => {
    const matrix = [em / 1000 * squeeze, 0, 0, em / 1000, at, y];
    at += (narrow(c) ? 0.55 : 1) * em * squeeze;
    return [colour, null, matrix, c, "ja"];
  }).filter(layer => layer[3] !== " ");
}

// spec: { face } an official face; with value (speed limit); { name: "tw" | "us" | "gb", text, en? } street names;
// { plate: "all_way" | "except_cycles" | "time", text? }. ratio: the plate's height over its width where the spec sets it.
export function artwork(spec) {
  if (spec.plate === "all_way") return { h: 500, layers: [...framed(500, "#d9261c", "#ffffff", 25, 25), ...lettering("ALL WAY", "#ffffff", 500, 360, 230, 860)] };
  if (spec.plate === "except_cycles") return { h: 333, layers: [...framed(333, "#ffffff", "#000000", 20, 20), ...lettering("Except cycles", "#000000", 500, 215, 110, 880)] };
  if (spec.plate === "time") return { h: 333, layers: [...framed(333, "#ffffff", "#000000", 20, 20), ...lettering(spec.text, "#000000", 500, 225, 120, 900)] };
  if (spec.name === "tw") {
    const h = Math.round(1000 * spec.ratio);
    return { h, layers: [...framed(h, "#009a00", "#ffffff", 22, 22),
      ["#ffffff", `M55 ${h / 2}L105 ${h / 2 - 70} 105 ${h / 2 + 70}ZM945 ${h / 2}L895 ${h / 2 - 70} 895 ${h / 2 + 70}Z`],
      ...lettering(spec.text, "#ffffff", 500, spec.en ? h * 0.56 : h * 0.68, h * (spec.en ? 0.36 : 0.44), 700),
      ...(spec.en ? lettering(spec.en, "#ffffff", 500, h * 0.83, h * 0.15, 720) : [])] };
  }
  if (spec.name === "us") {
    const h = Math.round(1000 * spec.ratio);
    return { h, layers: [...framed(h, "#00663c", "#ffffff", 10, 10), ...lettering(bladeName(spec.text), "#ffffff", 500, h * 0.73, h * 0.46, 920)] };
  }
  if (spec.name === "gb") {
    const h = Math.round(1000 * spec.ratio);
    return { h, layers: [...framed(h, "#ffffff", "#111111", 14, 8), ...lettering(spec.text.toUpperCase(), "#111111", 500, h * 0.72, h * 0.44, 900)] };
  }
  // 119: white, the name between two blue ends; 114の2: the junction's name in blue on white with its reading in Latin letters.
  if (spec.name === "jp_road" || spec.name === "jp_junction") {
    const h = Math.round(1000 * spec.ratio), blue = "#1c4a9e", road = spec.name === "jp_road", wide = road ? 700 : 880;
    return { h, layers: [["#ffffff", rect(0, 0, 1000, h)], [blue, rect(12, 12, 988, h - 12)], ["#ffffff", rect(26, 26, 974, h - 26)],
      ...(road ? [[blue, `M45 45L110 45 110 ${h - 45} 45 ${h - 45}ZM890 45L955 ${Math.round(h / 2)} 890 ${h - 45}Z`]] : []),
      ...japanese(spec.text, blue, 500, Math.round(h * 0.06), Math.round(h * (spec.en ? 0.52 : 0.68)), wide),
      ...(spec.en ? lettering(spec.en, blue, 500, Math.round(h * 0.87), Math.round(h * 0.18), wide) : [])] };
  }
  if (spec.face?.startsWith("jp_")) {
    const [h, parts] = JP_FACES[spec.face], layers = parts.map(([colour, path]) => [colour, path]);
    if (spec.face === "jp_stop") layers.push(...japanese("止まれ", "#ffffff", 500, 95, 230, 620), ...lettering("STOP", "#ffffff", 500, 455, 120, 400));
    if (spec.value !== undefined) layers.push(...lettering(String(spec.value), "#1c4a9e", 500, 670, 340, 560));
    return { h, layers };
  }
  const [h, parts] = FACES[spec.face];
  const layers = parts.map(([colour, path]) => [colour, path]);
  if (spec.face === "uk_ahead_from_left") for (const layer of layers) layer[2] = [0, 1, -1, 0, 1000, 0]; // 606 turned to point ahead
  // Pointing left: the Taiwanese plate is mirrored whole; on the US one the arrow alone, so that its lettering still reads.
  if (spec.mirror) for (const layer of layers) {
    const xs = layer[1].match(/-?\d+/g).map(Number).filter((_, i) => i % 2 === 0);
    if (spec.face.startsWith("tw_") || layer[0] === "#ffffff" && Math.max(...xs) - Math.min(...xs) > 500) layer[2] = [-1, 0, 0, 1, 1000, 0];
  }
  if (spec.value !== undefined) {
    const [foot, cap, width] = spec.face === "us_speed" ? [1085, 420, 760] : [h / 2 + (spec.face === "tw_speed" ? 170 : 180), spec.face === "tw_speed" ? 340 : 360, 600];
    layers.push(...lettering(String(spec.value), "#000000", 500, foot, cap, width));
  }
  // the traced figures are drawn with holes; the lettering on them (no holes of this kind) reads the same either way
  layers.evenodd = spec.face.startsWith("tw_");
  return { h, layers };
}

export const faceRatio = name => (JP_FACES[name] ?? FACES[name])[0] / 1000;
