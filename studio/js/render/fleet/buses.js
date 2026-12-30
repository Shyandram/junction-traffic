// Original bus exteriors. City uses the library sheet. Touring keeps the library's visual
// fallback. The one-door intercity example has its own dimensions, never a coach measurement.
// No change to bus routes, service frequencies or physical presets.
import { variantLayout } from "../vehicle-templates.js";
import { fittings, windows } from "./cabin.js";
import { sides } from "./geometry.js";
import { frame } from "./trucks.js";

function passengerArea(b, spec) {
  const { city, touring, size_m:[length, width], sill, doors, cabRear, head } = spec;
  const rear = -length/2, level = city ? 0.57 : sill - 0.38;
  b.block([(cabRear + rear)/2, 0, level], [cabRear - rear - 0.15, width - 0.13, 0.087], "trim");
  // A central aisle, forward-facing seats and a clear entrance on the kerb side.
  for (const s of sides) {
    for (let x = rear + 0.59; x < cabRear - 0.4; x += city ? 0.87 : 0.93) {
      if (s < 0 && doors.some(([a,c]) => x + 0.39 > a && x - 0.33 < c)) continue;
      const z = city && (x < -2 || x > 2.25) ? 1.25 : level + 0.53;
      b.block([x - 0.17, s*0.747, z + 0.27], [0.13,0.82,city ? 0.61 : 0.79], "seat", 0, 0.049);
      if (!b.near) continue;
      b.block([x, s*0.747, z - 0.085], [0.45,0.82,0.115], "seat", 0, 0.047);
      b.block([x - 0.026, s*0.747, (z + level)/2], [0.125,0.26,z-level], "frame");
      if (!city) for (const y of [0.54,0.95])
        b.block([x - 0.152,s*y,z + 0.67], [0.142,0.32,0.207], touring ? "cream" : "sky", 0, 0.04);
    }
    if (city) {
      b.rod([rear+0.3,s*0.43,head-0.28], [cabRear,s*0.43,head-0.28], 0.025, "yellow");
      for (const x of [-4.63,-1.07,1.45,3.1])
        b.rod([x,s*0.43,level], [x,s*0.43,head-0.28], 0.025, "yellow");
    } else b.block([-0.95, s*0.942, head-0.059], [9.34,0.424,0.116], "trim", 0, 0.056);
  }
}

function bus(b, spec) {
  const { city, touring, size_m:[length, width, height], sill, doors, axles, screen, head } = spec;
  const half = width/2, end = length/2, rear = -end;
  const belt = [sill, rear+0.04, screen, half, 0.16];
  const roof = [head, rear+0.09, screen - (city ? 0.09 : touring ? 0.38 : 0.27), half-0.035, 0.17];
  const line = city ? "sky" : touring ? "yellow" : "navy";
  const skirt = city ? 0.28 : 0.34;
  const pattern = (s, patch) => {
    patch(rear+0.18,end-0.2,skirt+0.11,skirt+0.28,line);
    patch(rear+0.18,end-0.2,sill-0.12,sill-0.046,"trim");
    if (!city && !b.far) {
      for (let x = -1.99; x < 2.5; x += 1.1) {
        patch(x,x+0.016,0.5,sill-0.19,"trim");
        if (x < 2) patch(x+0.45,x+0.62,sill-0.34,sill-0.29,"frame");
      }
    }
    if (s < 0) for (const [a,c] of doors) {
      patch(a,c,skirt+0.042,sill,"black",0.008);
      patch(a+0.046,c-0.046,skirt+0.24,sill,"tint",0.012);
      patch(a,c,skirt+0.083,skirt+0.116,"yellow",0.014);
      if (city) patch((a+c)/2-0.029,(a+c)/2+0.029,skirt+0.06,sill,"black",0.015);
    }
    if (!b.far) for (let i = 0; i < 6; i++)
      patch(rear+0.275,rear+1.39,0.62+i*0.063,0.651+i*0.063,"frame");
  };
  const wells = b.shell([[skirt,rear+0.062,end-0.069,half-0.061,0.185],
    [skirt+0.105,rear,end,half-0.009,0.17], [0.91,rear,end,half,0.155], belt],
    "paint", { axles, top:!b.near, band:i => i === 0 ? "black" : undefined, decals:pattern });
  const posts = city ? [-4.53,-3.04,-1.51,-0.34,1.01,2.45,doors[0][0],doors[0][1]] :
    [-4.25,-2.58,-0.9,0.77,2.44,doors[0][0],doors[0][1]];
  windows(b, belt, roof, posts.map(x => [x,x-0.104,touring ? 0.144 : 0.095]), { rearGlass:city, frontEntry:true });
  b.shell([roof,[head+0.118,rear+0.133,roof[2]-0.076,half-0.083,0.179],
    [height-0.205,rear+0.21,roof[2]-0.222,half-0.18,0.238]],"paint",{ band:i => i === 0 ? "black" : undefined });
  // Roof pod, ventilation grilles, marker lamps and the rear service hatch.
  const pod = city ? -2 : -0.9;
  b.block([pod,0,height-0.112],[city ? 5 : 3.3,1.78,0.224],"cargo",0,0.101);
  if (!b.far) {
    for (const x of [-0.72,0.72]) b.rod([pod+x,0,height-0.02],[pod+x,0,height+0.004],0.43,"trim",0,20);
    for (const x of [rear+1.01,2.77]) b.block([x,0,height-0.188],[0.81,0.94,0.098],"steel",0,0.049);
    for (let i=0; i<5; i++) b.block([rear-0.005,0,0.835+0.061*i],[0.023,1.52,0.03],"trim");
  }
  for (const s of sides) {
    b.block([end,s*0.908,0.677],[0.027,0.41,0.19],"black",0,0.04);
    b.block([end+0.015,s*0.854,0.676],[0.029,0.26,0.122],"lamp",3,0.025);
    b.block([end+0.014,s*1.055,0.674],[0.031,0.103,0.117],"amber",4,0.016);
    b.block([rear,s*1.023,0.737],[0.041,0.155,0.302],"red",2,0.029);
    b.block([rear,s*1.023,0.934],[0.038,0.155,0.076],"amber",4,0.011);
    if (!b.far) {
      b.block([roof[2]-0.088,s*0.925,head+0.125],[0.038,0.125,0.045],"amber");
      b.block([2.91,s*(half+0.011),1.087],[0.115,0.031,0.062],"amber",4);
    }
  }
  for (const d of sides) b.block([d*(end+0.018),0,0.55],[0.036,0.443,0.183],"cream");
  b.block([roof[2]-0.082,0,head+0.103],[0.166,1.596,0.213],"black",0,0.036);
  if (!b.far) {
    // Abstract blocks of amber LEDs. No operator, real route number or text to reverse in left traffic.
    for (let i=0;i<20;i++) if (![4,10,11,16].includes(i))
      b.block([roof[2]+0.012,(i-9.5)*0.069,head+0.103],[0.023,0.049,i%3 ? 0.089 : 0.051],"amber");
    for (const [a,c] of doors) {
      const divider = x => b.rod([x,-half,sill],[x-0.104,0.035-half,head],0.026,"black");
      divider(a);
      divider(c);
      if (city) divider((a+c)/2);
      b.block([(a+c)/2,0.057-half,skirt+0.081],[c-a,0.16,0.045],"steel");
    }
    if (b.near) b.interior(city ? wells : null, () => passengerArea(b,spec));
  }
  frame(b,rear+0.14,end-0.17,0.344,0.453,0.138);
  b.axle(0,axles[0]);
  b.axle(1,axles[1],true);
  fittings(b,spec);
}

function body(style, layout, selectors, paint) {
  const city = style === "city", touring = style === "touring";
  const size = layout ? variantLayout(layout) : null;
  // One-door intercity sheet, master-12m-intercity-sheet. The axle group is centred by assumption.
  const { length, width, height } = size ?? { length:12.15, width:2.5, height:3.49 };
  const end = length/2, front = size ? size.axleFront*length : 3.05, rear = size ? size.axleRear*length : -3.05;
  const door = [end-1.94,end-0.67], eye = [end-1.36,0.775,city ? 1.927 : 2.043];
  return { key:"studio_bus_"+style, kind:"vehicle", draws:selectors, paint, layout, city, touring,
    size_m:[length,width,height], rhd:true, cabRear:end-2.049, screen:end-0.037, frontEntry:true,
    sill:city ? 1.232 : 1.414, head:height-0.538, eye, doors:city ? [door,[-0.34,1.01]] : [door],
    axles:[[front,2.1,0.486,0.271],[rear,1.85,0.486,0.482]], draw:bus,
    // The touring windscreen leans farther back. Mount its mirror inside the side window's
    // sight line between the sloping front pillar and the first door post.
    cockpit:{ door:[end-(touring ? 0.478 : 0.428),1.414,eye[2]+0.084,0.185,0.409],
      cluster:[end-0.618,eye[1],eye[2]-0.316,0.334,0.151], plain:true } };
}

export const buses = [
  body("city", "bus.city", ["bus","bus.city"], "#2a7980"),
  body("intercity", null, ["bus"], "#e7e8e5"),
  body("touring", "bus.coach", ["bus.coach"], "#48639a"),
];
