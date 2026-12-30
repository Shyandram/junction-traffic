// Chassis for light goods, rigid haulage and municipal bodies. Fixed ladder frame, wheel stations,
// cab and tail lamps stay common. Bed, lockers, hydraulic equipment and couplers are illustrative.
import { DATA } from "../../../../library/index.js";
import { COUNTRIES, countryData } from "../../countries/index.js";
import { variantLayout } from "../vehicle-templates.js";
import { fittings, windows } from "./cabin.js";
import { sides } from "./geometry.js";
import { lettering, lightBar } from "./livery.js";
import { frame, truckCab } from "./trucks.js";

function runningGear(b, spec) {
  const { size_m: [length, width], axles: [front, rear], light, deck, cabRear } = spec;
  const tail = -length/2, half = width/2;
  const [x, track, r, w] = rear;
  const z = light ? 0.395 : 0.714, offset = half - (light ? 0.324 : 0.401);
  frame(b, tail + 0.073, -tail - 0.16, deck - 0.189, width * 0.175, light ? 0.15 : 0.248);
  b.axle(0, front);
  b.axle(1, rear, !light);
  b.rod([x, -track / 2, r], [x, track / 2, r], 0.106, "frame");
  b.block([tail + 0.116, 0, z], [0.191, width - 0.121, light ? 0.155 : 0.236], "trim", 0, 0.032);
  if (!light) b.block([tail + 0.187, 0, 0.397], [0.129, width - 0.218, 0.145], "alloy");
  for (const s of sides) {
    const box = (y, z, w, h, m, part) => b.block([tail + 0.022, s * y, z], [0.054, w, h], m, part, 0.024);
    box(offset, z, light ? 0.205 : 0.292, light ? 0.084 : 0.12, "red", 2);
    box(offset + (light ? 0.165 : 0.212), z, 0.09, light ? 0.084 : 0.12, "amber", 4);
    b.block([tail+0.143, s*width*0.175, (deck+z)/2], [0.093,0.089,deck-z], "frame");
    const outer = track / 2 + w / 2 + 0.023;
    const rearEdge = x - r - 0.096;
    b.block([rearEdge, s * track/2, (deck-0.076)/2+0.119], [0.04, w+0.085, deck-0.274], "tyre");
    b.block([x, s * track/2, deck - 0.079], [2*r+0.243, w+0.079, 0.058], "trim");
    const shield = x + r + 0.127;
    if (!light) {
      b.block([shield + 0.834, s * 0.859, 0.726], [1.462, 0.567, 0.667], s > 0 ? "steel" : "trim", 0, 0.089);
      for (const h of [0.472, 0.716]) b.block([(cabRear + shield)/2, s * (half-0.068), h], [cabRear - shield - 0.132, 0.071, 0.105], "alloy");
      for (const at of [cabRear - 0.336, shield + 0.372, tail + 0.214]) {
        b.block([at, s * (half-0.139), 0.801], [0.108, 0.096, 0.715], "frame");
      }
    }
    if (b.far) continue;
    if (!light) for (const dx of [0.365, 1.286]) {
      b.block([shield+dx, s * 0.859, 0.726], [0.075, 0.591, 0.68], "frame");
    }
    b.block([shield-0.016, s * track/2, deck-0.292], [0.032, w + 0.069, 0.45], "frame");
    for (const at of [rearEdge, shield]) b.block([at, s * outer, deck - 0.28], [0.055, 0.044, 0.452], "steel");
    if (b.near) {
      b.rod([x - 0.501, s * 0.488, deck - 0.183], [x, s * 0.488, r], 0.055, "black");
      for (let i = 0; i < 3; i++) b.block([x, s * 0.436, r + 0.119 + i * 0.029], [0.763 + i * 0.18, 0.081, 0.024], "steel");
      box(offset - (light ? 0.156 : 0.208), z, 0.081, 0.073, "white");
    }
  }
  b.block([tail + 0.018, 0, z], [0.031, 0.402, 0.151], "white");
}

function cargo(b, spec, start, end) {
  const { size_m: [, width, height], deck, light } = spec;
  const mid = (start + end) / 2, span = end-start, half = width/2;
  const h = height-deck, count = light ? 6 : 14;
  b.block([mid, 0, deck+h/2], [span-0.063, width-0.082, h], "cargo", 0, 0.064);
  for (const s of sides) {
    const edge = s*(half-0.036);
    for (const x of [start+0.037, end-0.037]) b.block([x, edge, deck+h/2], [0.093, 0.066, h], "steel");
    b.block([mid, edge, deck + 0.094], [span, 0.067, 0.185], light ? "steel" : "navy");
    b.block([mid, edge, height-0.055], [span, 0.061, 0.108], "alloy");
    if (!light) b.block([mid, edge, deck + 0.52], [span-0.11, 0.043, 0.032], "navy");
    if (b.far) continue;
    for (let i = 1; i < count; i++) {
      const x = start + span * i/count;
      b.block([x, edge, deck + 0.042], [0.153, 0.077, 0.033], i%2 ? "white" : "red");
      if (b.near && !light) b.block([x, edge, deck + 0.331], [0.037, 0.063, 0.289], "alloy");
    }
    for (let i = 1; i < (light ? 7 : 15); i++) {
      const z = deck + 0.167 + i * (h-0.321)/(light ? 7 : 15);
      b.block([mid, edge, z], [span-0.14, 0.023, 0.016], "alloy");
    }
    const y = s*(half/2-0.035);
    b.block([start + 0.017, y, deck + h/2], [0.067, half - 0.085, h - 0.138], "alloy");
    b.block([start - 0.019, y, deck + h/2], [0.017, half - 0.146, h - 0.20], "cargo");
    b.rod([start-0.046, y, deck + 0.133], [start-0.046, y, height - 0.123], 0.021, "steel");
    for (const z of [deck + 0.229, height - 0.231]) {
      b.block([start-0.044, s*(half-0.119), z], [0.056, 0.145, 0.055], "steel");
    }
    b.block([start-0.049, y+0.083, deck + 0.423], [0.038, 0.179, 0.035], "trim");
  }
}

function dropSide(b, spec, start, end) {
  const { deck, size_m: [,width,height] } = spec, half = width/2, span = end-start;
  const mid = (start+end)/2;
  b.block([mid, 0, deck], [span, width-0.025, 0.086], "steel");
  b.block([mid, 0, deck+0.046], [span-0.068, width-0.106, 0.017], "alloy");
  const h = 0.374;
  for (const s of sides) {
    const y = s*(half - 0.042);
    b.block([mid, y, deck + h/2 + 0.022], [span-0.035, 0.061, h], "paint");
    b.block([end - 0.037, y, (height+deck)/2], [0.064, 0.074, height-deck], "paint");
    if (b.far) continue;
    b.block([mid, y, deck+h+0.047], [span, 0.084, 0.035], "steel");
    for (const z of [deck+0.135, deck+0.272]) b.block([mid, y, z], [span, 0.074, 0.033], "paint");
    for (const x of [start+0.049, mid, end-0.042]) {
      b.block([x, y, deck+0.205], [0.068, 0.082, h], "paint");
      b.rod([x-0.066, s * half, deck+0.026], [x+0.066, s * half, deck+0.026], 0.023, "steel");
    }
  }
  for (const x of [start+0.011,end-0.029]) b.block([x, 0, deck+0.226], [0.054, width-0.052, 0.404], "paint");
  for (const z of [deck+0.511, height-0.053]) b.block([end-0.034, 0, z], [0.064,width-0.08,0.045], "paint");
  if (!b.far) for (let i = -2; i <= 2; i++) b.block([end-0.034,i*0.243,(height+deck)/2], [0.043,0.038,height-deck-0.078], "paint");
}

// A lower open carrier for the 10 and 10.5 m class. The front guard is higher than the side gates.
function stakeBed(b, spec, start, end) {
  const { deck, size_m: [,width,height] } = spec;
  const mid = (start+end)/2, span = end-start, edge = width/2-0.073;
  b.block([mid,0,deck], [span,width-0.063,0.092], "steel");
  b.block([mid,0,deck+0.056], [span-0.119,width-0.217,0.046], "cargo");
  b.block([end-0.083,0,(height+deck)/2], [0.104,width-0.145,height-deck], "paint");
  for (const s of sides) {
    b.block([mid,s*edge,deck+0.286], [span,0.084,0.473], "paint");
    for (const z of [deck+0.563,deck+0.975,deck+1.346]) b.block([mid,s*edge,z], [span,0.075,0.075], "steel");
    for (let i=0; i<=6; i++) {
      const x = start+0.064+(span-0.128)*i/6;
      b.block([x,s*edge,deck+0.679], [0.091,0.114,1.421], "paint");
      if (!b.far) b.block([x,s*edge,deck+0.057], [0.146,0.131,0.074], "amber");
    }
    if (!b.far) for (const z of [deck+0.179,deck+0.327]) b.block([mid,s*edge,z],[span,0.102,0.024],"paint");
  }
  b.block([start+0.039,0,deck+0.309], [0.081,width-0.192,0.497], "paint");
  for (const z of [deck+0.975,deck+1.346]) b.block([start+0.054,0,z], [0.076,width-0.139,0.075], "steel");
}

function compactor(b, spec, start, end) {
  const { deck: z, size_m: [, width, height] } = spec;
  const half = width/2, gate = start + 1.346, span = end - gate, roof = height - 0.125;
  b.shell([[z, gate+0.071, end, half-0.097, 0.065], [z+0.34, gate, end, half-0.03, 0.063],
    [roof-0.413, gate, end, half-0.03, 0.08], [roof-0.106, gate+0.021, end-0.026, half-0.137, 0.094],
    [roof, gate+0.072, end-0.121, half-0.358, 0.154]], "paint");
  // A loading hopper with an open rear throat, a top ram shroud and a pair of lifting cylinders.
  b.block([gate, 0, (roof+z)/2], [0.138, width-0.231, roof-z], "steel");
  b.block([start+0.606, 0, z-0.023], [1.217, width-0.15, 0.151], "trim");
  b.block([gate-0.472, 0, roof-0.258], [0.906, width-0.157, 0.417], "paint", 0, 0.167);
  b.block([gate-0.511, 0, z+0.473], [0.136, width-0.406, 0.773], "frame");
  for (const s of sides) {
    const q = [[start,z-0.127],[gate,z-0.127],[gate,roof],[gate-0.928,roof-0.102],[start+0.063,z+0.481]];
    const wall = y => q.map(([x,h]) => [x,s*y,h]);
    const a = wall(half-0.051), c = wall(half-0.244);
    b.face(s > 0 ? a.slice().reverse() : a, "paint");
    b.face(s < 0 ? c.slice().reverse() : c, "steel");
    for (let i = 0; i < q.length; i++) {
      const j = (i+1)%q.length;
      b.face([a[i], a[j], c[j], c[i]], "paint");
    }
    b.block([gate+span/2,s*(half-0.031),z+0.597], [span,0.038,0.151], "white");
    b.block([start+0.079, s*(half-0.171), z+0.261], [0.071, 0.139, 0.194], "red", 2);
    b.block([gate-0.487, s*0.761, roof+0.012], [0.246,0.131,0.137], "amber");
    if (b.far) continue;
    const hinge = [gate+0.17,s*(half-0.011),roof-0.306];
    b.rod([start+0.212,s*(half-0.011),z+0.368], hinge, 0.041, "bright");
    const base = [start+0.766,s*(half-0.011),z+0.35+(roof-z-0.656)*0.426];
    b.rod(base, hinge, 0.083, "steel");
    for (let i = 0; i < 6; i++) {
      const x = gate + 0.106 + (span-0.212)*i/5;
      b.block([x, s*(half-0.03), (z+roof-0.224)/2], [0.087,0.079,roof-z-0.436], "paint");
    }
    for (const h of [z+0.118,roof-0.334]) b.block([end-0.19, s*half, h], [0.139,0.035,0.059], "amber");
    b.rod([start+0.12, s*(half-0.205), z+0.431], [start+0.277, s*(half-0.205), roof-0.516], 0.024, "bright");
  }
}

function recovery(b, spec, start, end) {
  const { deck, size_m: [,width] } = spec, span = end-start, mid = (end+start)/2;
  const half = width/2;
  // Recovery carrier in transport position. Nothing moves independently of a recorded body.
  b.block([mid,0,deck], [span,width-0.056,0.106], "steel");
  b.block([end-0.085,0,deck+0.457], [0.146,width-0.062,0.891], "paint", 0, 0.049);
  b.block([end-0.316,0,deck+0.168], [0.365,0.612,0.224], "trim");
  lightBar(b, end-0.071, deck+1.637, 1.374, "amber");
  b.block([end-0.07,0,deck+1.604], [0.123,width-0.204,0.082], "paint");
  for (const s of sides) {
    const y = s*(half-0.094);
    b.block([end-0.07,y,deck+1.153], [0.117,0.086,0.995], "paint");
    b.block([mid,s*(half-0.033),deck+0.037], [span,0.063,0.131], "paint");
    b.block([mid,s*0.621,deck+0.073], [span,0.477,0.04], "alloy");
    b.block([start+0.373,s*0.621,deck-0.131], [0.742,0.477,0.094], "frame");
    if (b.far) continue;
    b.rod([end-0.356,s*0.251,deck+0.232],[end-0.356,-s*0.018,deck+0.232],0.107,"bright");
    b.rod([end-0.057,y,deck+1.602],[end-0.692,y,deck+0.116],0.032,"paint");
    for (let j=0; j<10; j++) {
      const x = start+(j+0.5)*span/10;
      b.block([x,s*half,deck+0.046], [0.282,0.015,0.045], j%2 ? "red" : "white");
      if (b.near) b.block([x,s*0.621,deck+0.096], [0.037,0.333,0.009], "frame");
    }
  }
}

function pump(b, spec, start, end) {
  const { deck: z, market, size_m: [,width,height] } = spec;
  const style = countryData(market).fleet.fire;
  const stripe = style === "pump" ? "lime" : "white", light = style === "pump" ? "blue" : "signal";
  const top = height-0.409, span = end-start, mid = (start+end)/2, half = width/2;
  const bays = style === "compact" ? 2 : style === "pump" ? 4 : 3;
  b.block([mid,0,(top+z)/2], [span,width-0.094,top-z], "paint", 0, 0.061);
  b.block([mid,0,top], [span,width-0.142,0.049], "alloy");
  b.block([start+0.013,0,z+0.632], [0.087,width-0.51,1.181], "trim");
  lightBar(b, spec.screen-0.546, spec.cabHeight, width*0.713, light);
  for (const s of sides) {
    const bank = s > 0 ? 15 : 16;
    b.block([start+0.041, s*(half-0.144), top-0.128], [0.147,0.148,0.185], light, bank, 0.031);
    b.block([mid, s*(half-0.039), z+0.109], [span,0.081,0.134], stripe);
    b.block([mid, s*(half-0.06), top-0.064], [span,0.092,0.053], stripe);
    b.block([start+0.012, s*(half-0.127), z+0.481], [0.085,0.164,0.251], "red", 2);
    b.block([mid, s * 0.275, top+0.173], [span-0.134, 0.073, 0.169], "bright");
    for (let i=0; i<bays; i++) {
      const x = start+span*(i+0.5)/bays, w = span/bays-0.096;
      const controls = i === bays-1 && style !== "pump";
      b.block([x,s*(half-0.039), (z+top+0.094)/2], [w,0.051,top-z-0.328], controls ? "trim" : "alloy");
      if (b.far) continue;
      if (controls) {
        for (let k=-1; k<=1; k++) {
          const pipe = (a, c, h, r, f) => b.rod([x+k*w*0.276,s*a,h],[x+k*w*0.276,s*c,h],r,f,0,12);
          pipe(half-0.044,half+0.014,z+0.543,0.102,"bright");
          pipe(half+0.014,half+0.026,z+0.543,0.073,"black");
          pipe(half-0.048,half+0.012,z+0.917,0.081,"white");
          pipe(half+0.012,half+0.029,z+0.917,0.024,"red");
        }
      } else {
        if (b.near) for (let j=1; j<=9; j++) {
          b.block([x,s*(half-0.013), z+0.216+j*(top-z-0.329)/10], [w,0.014,0.012], "steel");
        }
        b.block([x,s*(half-0.004),z+0.442], [0.352,0.041,0.043], "black");
      }
    }
    if (b.far) continue;
    const y = s*0.754;
    b.rod([start+0.214,y,top+0.134], [end-0.226,y,top+0.134], 0.105, style === "tanker" ? "cream" : "trim");
    for (const x of [start+0.325,mid,end-0.345]) {
      b.block([x,y,top+0.125],[0.057,0.241,0.234],"steel");
      b.block([x,s*(half-0.032),top-0.166],[0.256,0.086,0.091],light,bank);
    }
    for (const h of [z+0.532,z+0.954]) {
      b.rod([start-0.029,s*0.518,h],[start-0.104,s*0.518,h],0.144,"alloy",0,12);
      b.rod([start-0.104,s*0.518,h],[start-0.121,s*0.518,h],0.103,"black",0,12);
    }
  }
  if (!b.far) for (let x=start+0.153; x<end-0.096; x+=0.319) {
    b.block([x,0,top+0.163], [0.043,0.539,0.063], "alloy");
  }
  if (style === "tanker") {
    b.rod([mid,0.752,top+0.154],[mid,0.752,height-0.128],0.082,"steel");
    b.rod([mid+0.328,0.752,height-0.128],[mid-0.402,0.752,height-0.128],0.084,"paint");
  }
  lettering(b, "FIRE", 0.639, (u, v) => [start-0.035, (style === "pump" || style === "compact" ? 1 : -1) * u, z+1.036+v], "white");
}

// Small flatbed with a short sloping bonnet and a separate windscreen. The enclosed carrier below
// gets a flat cab-over and a tall box on the same two axles.
function smallCab(b, spec) {
  const { size_m: [length, width], cabRear: rear, cabHeight: top, sill, screen } = spec;
  const nose = length/2, half = width/2;
  const belt = [sill, rear, screen, half-0.037, 0.089];
  const brow = [top-0.127, rear+0.063, screen-0.251, half-0.104, 0.124];
  b.shell([[0.235, rear, nose-0.067, half-0.09, 0.092], [0.311, rear, nose, half-0.016, 0.111],
    [0.514,rear,nose,half,0.132], [0.735,rear,nose-0.084,half,0.166],
    [0.904,rear,nose-0.188,half-0.01,0.162], belt],
  "paint", { axles: spec.axles.slice(0,1), top: !b.near, band: i => i <= 1 ? "trim" : undefined,
    decals: (s, patch, point) => {
      if (b.far) return;
      patch(rear+0.173,rear+0.191,0.3775,sill,"trim");
      b.block(point(rear+0.317,0.939,0.008), [0.149,0.039,0.042], "black", 0, 0.016);
    },
    ends: strip => {
      strip(1,1,-0.406,0.406,0.564,0,0.18,"trim");
      for (const side of sides) {
        strip(1,side,0.435,0.819,0.538,0.049,0.176,"black");
        strip(1,side,0.463,0.689,0.574,0.025,0.119,"lamp",3,2);
        strip(1,side,0.703,0.808,0.605,0.012,0.103,"amber",4,2);
      }
      if (!b.far) for (const z of [0.596,0.647,0.692]) strip(1,1,-0.396,0.396,z,0,0.016,"alloy",0,2);
    } });
  windows(b, belt, brow, [[rear+0.214, rear+0.239, 0.062]], { blind: true });
  b.shell([brow,[top-0.042,rear+0.089,screen-0.296,half-0.139,0.145],
    [top,rear+0.167,screen-0.389,half-0.24,0.182]],"paint");
  b.block([nose+0.009,0,0.415], [0.023,0.382,0.143], "white");
  if (!b.far) for (const s of sides) {
    b.block([nose-0.376,s*half,0.692], [0.092,0.027,0.061], "amber", 4);
  }
  fittings(b,spec);
}

function commercialBody(b, spec) {
  if (spec.body === dropSide) smallCab(b, spec);
  else truckCab(b, spec, spec.cabRear);
  runningGear(b, spec);
  spec.body(b, spec, -spec.size_m[0]/2+0.056, spec.cabRear-0.088);
}

function goods(name, variant, body, { market, extended = false, paint } = {}) {
  const p = variantLayout(variant);
  // The legacy class and service vehicle in corridor packages use different nominal lengths.
  // The second frame keeps the cab and tyre sizes fixed and lengthens only the rails and body.
  const { length, width, height } = extended ? DATA.legacy.sandbox.types.heavy_vehicle.values : p;
  const light = variant === "car.light_truck", fire = body === pump;
  const nose = length/2;
  const style = countryData(market).fleet?.fire, crew = fire && style !== "compact";
  const flatbed = body === dropSide;
  const cabRear = nose - (light ? 1.788 : crew ? 3.464 : 2.514);
  const screen = nose - (flatbed ? 0.444 : 0.14);
  const sill = light ? 1.114 : 1.826;
  const eye = [screen - (light ? 0.916 : 1.126), width*0.24, light ? 1.476 : 2.353];
  const r = light ? 0.314 : 0.512;
  const track = p.halfTrack ? p.halfTrack*width*2 : width - (light ? 0.302 : 0.459);
  const front = extended ? nose-1.75 : p.axleFront*length;
  const rear = extended ? -nose+2.148 : p.axleRear*length;
  const box = light && !flatbed;
  return { key: "studio_"+name+(market ? "_"+market.toLowerCase() : "")+(extended ? "_long" : ""), kind: "vehicle",
    draws: variant === "heavy_vehicle.rigid_truck" ? [variant, "heavy_vehicle"] : [variant],
    market, countries: market ? [market] : undefined, paint, rhd: true, draw: commercialBody, body, crew, light,
    darkRoof: fire && style === "pumper", layout: extended || box ? undefined : variant, size_m: [length,width,box ? 2.451 : height],
    cabRear, cabHeight: light ? 1.92 : 2.972, sill, screen, eye, deck: light ? 0.793 : 1.227,
    axles: [[front,track,r,light ? 0.201 : 0.296],[rear,light ? track : width-0.658,r,light ? 0.201 : 0.578]],
    cockpit: {
      door: [screen - (light ? 0.201 : 0.14), width/2 + (light ? 0.137 : 0.169), light ? 1.288 : 2.196,
        light ? 0.162 : 0.21, light ? 0.257 : 0.437],
      cluster: [screen - (light ? 0.181 : 0.306), eye[1], light ? 1.219 : 2.017, light ? 0.237 : 0.286, light ? 0.091 : 0.108], plain: true,
    } };
}

export const commercial = [
  goods("flatbed", "car.light_truck", dropSide, { paint: "#33679b" }),
  goods("parcel", "car.light_truck", cargo, { paint: "#e6ebe9" }),
  goods("stake", "heavy_vehicle.rigid_truck", stakeBed, { paint: "#335d70", extended: true }),
  goods("rigid", "heavy_vehicle.rigid_truck", cargo, { paint: "#32678b" }),
  ...[false,true].flatMap(extended => [
    goods("refuse", "heavy_vehicle.garbage_truck", compactor, { paint: "#e5ae26", extended }),
    goods("recovery", "heavy_vehicle.tow_truck", recovery, { paint: "#e98822", extended }),
    ...COUNTRIES.filter(c => c.fleet?.fire).map(c => goods("fire", "heavy_vehicle.fire_engine", pump,
      { market: c.code, paint: "#bf2522", extended })),
  ]),
];
