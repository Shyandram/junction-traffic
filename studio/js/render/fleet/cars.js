// Passenger bodies use library dimensions except for the tall hail cab (see docs/studio/fleet.md).
// The two sedans, the two crossovers and the taxi wagon have different glass, pillars, rooflines and
// fascias. The styling, door cuts, driving position and service fittings are design assumptions.
import { COUNTRIES, countryData, keepsLeft } from "../../countries/index.js";
import { variantLayout } from "../vehicle-templates.js";
import { fittings, windows } from "./cabin.js";
import { sides } from "./geometry.js";
import { lettering, lightBar, plates } from "./livery.js";

// Posts, wheel cutouts and creases follow the metal rather than a rectangular overlay.
function sidesOf(b, spec, s, patch, point) {
  const { sill, axles: [a, c], pillar, patrol, market, tall, square, scheme } = spec;
  const head = a[0] - a[2] - 0.065, tail = c[0] + c[2] + 0.065;
  const seam = (x, z, u, h) => patch(x - 0.005, x + 0.005, z, h, "frame", 0.008, u - x);
  if (patrol) {
    if (scheme === "battenburg") {
      const span = (spec.size_m[0] - 0.716) / 8;
      for (let i = -4; i < 4; i++) for (let j = 0; j < 2; j++) {
        const low = sill - 0.494 + j * 0.214;
        patch(i * span, (i + 1) * span, low, low + 0.214, (i + j) % 2 ? "lime" : "blue");
      }
    } else if (scheme === "checker") {
      patch(-1.795, 1.795, 0.443, 0.676, "sky");
      if (!b.far) for (let j = -17; j < 17; j++) {
        const low = 0.679 + (j % 2 ? 0.078 : 0);
        patch(j * 0.083, (j+1) * 0.083, low, low + 0.076, "navy");
      }
    } else if (scheme === "whiteDoors") patch(tail - 0.174, head + 0.036, 0.286, sill, "white");
    // The right-hand near mesh is mirrored, including its lettering. Undo that here for both sides.
    const flip = spec.rhd && keepsLeft(market) ? -1 : 1;
    const z = scheme === "blackSkirt" ? 0.509 : scheme === "checker" ? 0.549 : scheme === "battenburg" ? sill - 0.277 : 0.582;
    if (scheme === "battenburg") patch(-0.608, 0.593, z - 0.112, z + 0.112, "white", 0.011);
    lettering(b, "POLICE", 0.966, (u, v) => point(-s * flip * u, z + v, 0.019), scheme === "blackSkirt" ? "white" : "navy");
  }
  if (spec.hail && s < 0) {
    // The sliding door ends up on the left when the right-hand-drive mesh is reflected.
    patch(-1.86,-0.938,sill-0.181,sill-0.149,"steel",0.013);
    if (!b.far) b.block(point(-0.337,sill-0.12,0.025),[0.046,0.028,0.152],"bright",0,0.014);
  }
  if (b.far) return;
  const base = tall ? 0.317 : 0.245;
  patch(tail, head, base - 0.036, base + 0.01, tall || square ? "trim" : "steel");
  if (square && !patrol) patch(-1.737, 1.737, 0.49, 0.534, "trim");
  for (const x of [pillar + 0.174, tail - 0.079]) {
    const p = point(x, sill - 0.113, 0.011);
    b.block(p, [0.173, 0.025, 0.033], square ? "black" : "trim", 0, 0.012);
    b.block([x, p[1] + s * 0.018, p[2]+0.008], [0.132, 0.015, 0.016], square ? "alloy" : "paint", 0, 0.007);
  }
  if (!b.near) return;
  // The edge of the rear door runs around the tyre and up toward the last window.
  for (const [x, u] of [[head, spec.screen - 0.112], [pillar, pillar], [tail, c[0] + 0.104]]) {
    seam(x, base + 0.023, x, 0.485);
    seam(x, 0.485, u, sill - 0.103);
    seam(u, sill - 0.103, u, sill);
  }
  patch(tail, head, base + 0.018, base + 0.028, "frame", 0.008);
  if (tall) for (const [x,, r] of spec.axles) {
    const at = (i, extra) => {
      const t = i * Math.PI / 20;
      return point(x + Math.cos(t) * (r + extra + 0.042), r + 0.045 + Math.sin(t) * (r + extra + 0.016), 0.008);
    };
    for (let i = 0; i < 20; i++) {
      const band = [at(i, 0.001), at(i, 0.064), at(i+1, 0.064), at(i+1, 0.001)];
      b.face(s > 0 ? band.reverse() : band, "trim");
    }
  }
}

function ends(b, spec, strip) {
  const { tall, square, market, sill, size_m: [length, width] } = spec;
  const nose = length / 2, back = -nose, half = width / 2;
  const lampZ = sill - 0.236, low = tall ? 0.365 : 0.287;
  // Intake, recessed projector housings, separate outboard indicators and high tail lamps.
  const panel = (z, w, h, layer, m) => strip(1, 1, -w/2, w/2, z - h/2, 0, h, m, 0, layer);
  panel(low + 0.061, square ? 0.84 : 1.044, square ? 0.105 : 0.174, 1, "black");
  panel(lampZ - 0.038, square ? 0.705 : 0.844, square ? 0.167 : 0.104, 1, "trim");
  if (!b.far) {
    panel(lampZ + (square ? 0.051 : 0.014), square ? 0.758 : 0.893, 0.018, 2, "bright");
    for (let j = -1; j <= 1; j++) panel(lampZ - 0.032 + j * 0.026, square ? 0.681 : 0.821, 0.011, 2, "black");
    b.block([back + 0.017, 0, low], [0.067, width - 0.364, 0.111], tall || square ? "trim" : "paint", 0, 0.032);
    b.block([back + 0.013, 0, lampZ + 0.08], [0.051, 0.76, 0.023], "alloy");
    plates(b, market, [nose + 0.018, low + 0.093], [back - 0.004, lampZ - 0.029]);
  }
  for (const s of sides) {
    const sw = square ? 0.018 : 0.078;
    const edge = half - 0.019;
    strip(1, s, 0.347, edge, lampZ - 0.11, sw, 0.15, "black", 0, 2);
    strip(1, s, 0.384, edge - 0.096, lampZ - 0.077, sw * 0.79, 0.085, "lamp", 3, 3);
    strip(1, s, edge - 0.085, edge - 0.008, lampZ + sw - 0.087, 0.009, 0.091, "amber", 4, 3);
    strip(-1, s, 0.328, edge, lampZ - 0.044, sw, square ? 0.149 : 0.119, "red", 2);
    strip(-1, s, edge - 0.174, edge - 0.008, lampZ + sw - 0.029, 0.015, 0.046, "amber", 4, 2);
    if (b.far) continue;
    if (tall) strip(-1, s, edge - 0.158, edge, lampZ + 0.066, 0.009, 0.147, "red", 2);
    strip(-1, s, 0.367, edge - 0.196, lampZ - 0.021, sw/2, 0.029, "bright", 0, 2);
    strip(-1, s, half - 0.347, half - 0.168, low, 0.009, 0.037, "red", 0, 2);
    strip(1, s, half - 0.294, half - 0.103, low, 0.022, 0.087, "trim");
    strip(1, s, half - 0.26, half - 0.123, low + 0.027, 0.014, 0.029, "alloy", 0, 2);
    if (!b.near) continue;
    strip(1, s, 0.349, edge, lampZ + 0.018, sw, 0.013, "bright", 0, 3);
    b.rod([nose - 0.19, s * 0.486, sill - 0.125], [spec.screen + 0.068, s * 0.674, sill - 0.004], 0.005, "frame");
    b.rod([back + 0.011, s * 0.416, lampZ + 0.146], [back - 0.006, s * 0.367, low + 0.062], 0.006, "frame");
    if (s < 0 || !square) b.rod([back + 0.265, s * 0.51, low - 0.075], [back + 0.008, s * 0.51, low - 0.075], 0.048, "steel", 0, 12);
  }
}

function passenger(b, spec) {
  const { tall, square, patrol, market, size_m: [length, width, height], sill, screen } = spec;
  const half = width / 2, nose = length / 2, back = -nose, clearance = tall ? 0.216 : 0.153;
  const darkSkirt = spec.scheme === "blackSkirt";
  const belt = [sill, spec.deck, screen, half - (square ? 0.037 : 0.059), square ? 0.087 : 0.115];
  const top = [height - (square ? 0.079 : 0.097), spec.hatch, spec.brow, half - (square ? 0.144 : 0.191), 0.097];
  const rounded = square ? 0.136 : 0.204;
  const wells = b.shell([[clearance, back + 0.174, nose - 0.094, half - 0.093, rounded],
    [clearance+0.065, back + 0.036, nose - 0.018, half - 0.039, rounded],
    [sill - 0.455, back, nose, half - 0.012, rounded],
    [sill - 0.33, back, nose - 0.023, half, rounded + 0.045],
    [sill - 0.158, back + 0.027, nose - 0.092, half, rounded + 0.066],
    [sill - 0.083, back + 0.094, nose - 0.221, half - 0.016, rounded + 0.073],
    [sill - 0.046, tall ? back + 0.132 : back + 0.176, nose - 0.54, half - 0.036, 0.141], belt],
  "paint", { axles: spec.axles, top: !b.near,
    band: i => darkSkirt && i < 5 ? "blacktop" : i === 0 && (tall || square) ? "trim" : undefined,
    decals: (...args) => sidesOf(b, spec, ...args), ends: strip => ends(b, spec, strip) });
  const posts = [[spec.pillar, spec.pillar - (square ? 0.007 : 0.084), square ? 0.089 : 0.115]];
  if (tall) posts.unshift([-1.214, -1.196, 0.093]);
  else posts.unshift([spec.deck + 0.266, spec.hatch + 0.113, 0.041]);
  windows(b, belt, top, posts);
  b.shell([top, [height - 0.044, spec.hatch + 0.065, spec.brow - 0.047, top[3] - 0.031, 0.127],
    [height - 0.016, spec.hatch + 0.172, spec.brow - 0.155, top[3] - 0.084, 0.159],
    [height, spec.hatch + 0.312, spec.brow - 0.279, top[3] - 0.238, 0.161]],
  spec.scheme === "whiteDoors" ? "white" : "paint");
  if (!b.far) {
    for (const s of sides) {
      if (tall && square && !spec.hail) {
        const at = t => [spec.hatch + (spec.brow-spec.hatch) * t, s * (top[3] - 0.076), height - 0.032];
        const lift = p => [p[0], p[1], height + 0.032];
        const a = at(0.109), c = at(0.912);
        b.rod(a, lift(at(0.169)), 0.024, "trim");
        b.rod(lift(at(0.169)), lift(at(0.83)), 0.023, "alloy");
        b.rod(lift(at(0.83)), c, 0.024, "trim");
      }
      if (b.near) {
        b.rod([spec.deck + 0.071, s * (belt[3]-0.047), sill], [spec.hatch + 0.055, s * (top[3]-0.019), top[0]], 0.063, "paint");
        b.block([-1.18, s * 0.392, sill + 0.082], [0.112, 0.241, 0.147], "seat", 0, 0.045);
      }
    }
    b.interior(wells, () => {
      b.block([spec.deck + 0.16, 0, sill - 0.071], [0.404, width - 0.395, 0.128], "dash", 0, 0.067);
      b.block([-1.231, 0, sill - 0.128], [0.196, width - 0.28, 0.346], "seat", 0, 0.061);
    });
    if (tall) {
      b.block([spec.hatch + 0.036, 0, top[0] + 0.014], [0.235, 2 * top[3] - 0.094, 0.057], "paint", 0, 0.044);
      b.rod([spec.deck - 0.009, -0.41, sill + 0.043], [spec.deck + 0.019, 0.231, sill + 0.069], 0.012, "black");
    }
    b.block([tall ? spec.hatch - 0.081 : spec.deck + 0.054, 0, tall ? top[0] + 0.019 : sill + 0.031], [0.043, 0.324, 0.029], "red", 2);
    const [mx, my, mz, mw, mh] = spec.cockpit.inside;
    b.block([mx + 0.023, my, mz], [0.04, mw + 0.021, mh + 0.019], "trim", 0, 0.017);
    const mountZ = mz + mh * 0.38;
    const mountX = screen + (spec.brow - screen) * (mountZ - sill) / (top[0] - sill);
    b.rod([mx + 0.026, my, mz], [mountX, my, mountZ], 0.013, "black");
  }
  if (spec.hail) {
    // A small roof lantern and a red sign behind the windscreen.
    b.block([0.069,0,height+0.012],[0.201,0.328,0.034],"frame",0,0.053);
    b.ellipsoid([0.069,0,height+0.049],[0.093,0.151,0.071],"white");
    if (b.near) {
      b.block([screen-0.182,-0.405,sill+0.042],[0.037,0.22,0.08],"trim");
      b.block([screen-0.162,-0.405,sill+0.042],[0.005,0.196,0.053],"red");
    }
  } else if (spec.taxi) {
    b.block([-0.367, 0, height + 0.009], [0.282, 0.564, 0.064], "trim", 0, 0.076);
    b.block([-0.367, 0, height + 0.102], [0.217, 0.522, 0.145], "white", 0, 0.066);
    for (const s of sides) lettering(b, "TAXI", 0.375, (u, v) => [-0.367 + s * 0.112, s * u, height + 0.107 + v], "black");
  }
  if (patrol) {
    const { beacon } = countryData(market);
    const blue = (beacon.any ?? beacon.police) === "blue";
    lightBar(b, -0.328, height, 1.072, blue ? "blue" : "signal", darkSkirt ? "signal" : "blue");
    if (b.near) b.rod([-0.691, 0.213, height - 0.014], [-0.764, 0.213, height + 0.306], 0.006, "black");
  }
  fittings(b, spec, wells);
  spec.axles.forEach((a, i) => b.axle(i, a, false, square ? 0 : tall ? 6 : 5));
}

// A regional plate replaces only the plain dress of the same new body. Original file entries are
// outside this namespace. Each alternative gets half the display weight of the original family.
function car(style, market = null, service = null) {
  const taxi = service === "taxi", patrol = service === "police";
  const hail = style === "hail";
  const tall = hail || ["estate", "suv", "crossover"].includes(style);
  const square = hail || ["estate", "suv", "saloon"].includes(style);
  const variant = taxi ? "car.taxi" : patrol ? "car.police" : tall ? "car.suv" : "car.sedan";
  const layout = patrol && tall ? "car.suv" : variant;
  // Tall hail cab based on the published exterior and wheelbase, assumed front overhang.
  const { length, width, height, axleFront, axleRear, halfTrack } = hail ?
    { length:4.4, width:1.695, height:1.75, axleFront:1.42/4.4, axleRear:-1.33/4.4 } : variantLayout(layout);
  const rear = -length/2;
  const deck = rear + (tall ? 0.187 : square ? 0.768 : 0.491);
  const hatch = deck + (tall ? square ? 0.174 : 0.542 : square ? 0.548 : 0.891);
  const screen = hail ? 1.251 : tall ? 1.169 : square ? 1.054 : 1.225;
  const brow = screen - (hail ? 0.435 : square ? 0.528 : 0.702);
  const sill = hail ? 1.06 : height - (square ? 0.581 : 0.539);
  const eye = [screen - 1.121, width * 0.228, height - 0.269];
  const family = "studio_" + (service ?? style), key = family + (market ? "_" + market.toLowerCase() : "");
  const police = patrol ? countryData(market).fleet.police : null;
  const tyre = tall && !taxi ? 0.344 : square ? 0.303 : 0.319;
  const track = halfTrack ? halfTrack * width * 2 : width - 0.253;
  return { key, family, market, square, tall, taxi, patrol, kind: "vehicle", draw: passenger, size_m: [length, width, height],
    hail, layout: hail ? undefined : layout, draws: hail ? [variant, "car", "car.sedan", "car.suv"] : service ? [variant] : [variant, "car"], countries: market ? [market] : undefined,
    replaces: market && !service ? family : undefined, weight: hail ? 0.25 : service ? 1 : 0.5, rhd: true,
    paint: hail ? "#152541" : taxi ? "#f4b926" : police?.paint, scheme: police?.scheme,
    deck, hatch, screen, brow, sill, eye, pillar: eye[0] - 0.273, cabRear: deck,
    axles: [axleFront, axleRear].map((at,i) => hail ? [at*length,i ? 1.47 : 1.485,0.302,0.185] :
      [at * length, track, tyre, tall && !taxi ? 0.225 : 0.201]),
    cockpit: {
      door: hail ? [1.935,0.813,1.185,0.16,0.11] : [screen - 0.353, width / 2 + 0.104, sill + 0.117, 0.173, 0.119],
      inside: [brow + (hail ? 0.006 : 0.054), 0.131, height - 0.182, 0.202, 0.059, 0.06],
      cluster: [screen - 0.361, eye[1], sill + (square ? 0.059 : 0.048), 0.247, 0.081], plain: true,
    } };
}

const markets = COUNTRIES.filter(c => c.fleet);
export const cars = [
  ...["saloon", "fastback", "suv", "crossover"].flatMap(style => [car(style), ...markets.map(c => car(style, c.code))]),
  ...markets.filter(c => c.fleet.taxi).map(c => car(c.fleet.taxi, c.code, "taxi")),
  ...markets.filter(c => c.fleet.police).map(c => car(c.fleet.police.body, c.code, "police")),
];
