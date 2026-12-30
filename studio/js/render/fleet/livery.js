// Blank plate dimensions from Studio's existing plate kits, in metres. A plate is trim, never
// a car of its own. Local symbols, serial numbers and unit identifiers are deliberately omitted.
import { countryData } from "../../countries/index.js";
import { sides } from "./geometry.js";

export function plates(b, market, front, rear) {
  const plate = countryData(market).fleet?.plate;
  if (b.far || !plate) return;
  const [w, h, rearColour] = plate;
  for (const s of sides) {
    const [x, z] = s > 0 ? front : rear;
    b.block([x, 0, z], [0.026, w + 0.031, h + 0.024], "trim", 0, 0.012);
    b.block([x + s * 0.015, 0, z], [0.009, w, h], s < 0 ? rearColour : "white");
    if (b.near) for (const bolt of sides) b.rod([x, bolt * (w / 2 - 0.019), z], [x + s * 0.021, bolt * (w / 2 - 0.019), z], 0.006, "steel");
  }
}

// Stroke lettering for roof signs and service bodies. Drawn with straight strips in the panel's
// own plane. The start and end pairs are in fifths of the width and sevenths of the height.
const strokes = {
  A: "0005 0527 2755 5550 0353", B: "0007 0747 4756 5654 5443 4303 4352 5251 5140 4000",
  C: "5010 1001 0106 0617 1757", E: "0007 0757 0353 0050", F: "0007 0757 0343",
  I: "0050 0757 3037", L: "0700 0050", M: "0007 0723 2357 5750",
  N: "0007 0750 5057", O: "1001 0106 0617 1747 4756 5651 5140 4010",
  P: "0007 0747 4756 5654 5443 4303", R: "0007 0747 4756 5654 5443 4303 2350",
  T: "0757 3037", U: "0701 0110 1040 4051 5157", X: "0057 0750",
};
export function lettering(b, label, span, at, colour) {
  if (!b.near) return;
  const scale = span / (label.length * 8 - 3);
  for (const [i, c] of [...label].entries()) {
    for (const stroke of strokes[c].split(" ")) {
      const [x, y, u, v] = [...stroke].map(Number);
      const line = (a, h) => at((i * 8 + a) * scale - span / 2, (h - 3.5) * scale);
      b.rod(line(x, y), line(u, v), scale * 0.69, colour, 0, 5);
    }
  }
}

export function lightBar(b, x, z, width, left, right = left) {
  for (const s of sides) {
    b.block([x, s * width * 0.27, z + 0.013], [0.142, 0.104, 0.083], "trim", 0, 0.024);
  }
  b.block([x, 0, z + 0.06], [0.294, width, 0.047], "black", 0, 0.109);
  b.block([x, 0, z + 0.105], [0.254, width * 0.183, 0.061], "bright", 0, 0.077);
  for (const s of sides) {
    const colour = s > 0 ? left : right;
    b.block([x, s * width * 0.287, z + 0.117], [0.286, width * 0.402, 0.084], colour, s > 0 ? 15 : 16, 0.099);
    if (b.near) for (let i = 1; i < 6; i++) {
      b.block([x, s * width * (0.092 + i * 0.059), z + 0.118], [0.291, 0.008, 0.087], "trim");
    }
  }
}
