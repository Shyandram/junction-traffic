// Two unbranded panel-van conversions in addition to the indexed box ambulances. Long-wheelbase
// dimensions use the Transit passenger van specification as a proxy. No agency or medical emblem.
import { COUNTRIES, keepsLeft } from "../../countries/index.js";
import { fittings, windows } from "./cabin.js";
import { sides } from "./geometry.js";
import { lettering, lightBar, plates } from "./livery.js";

function ambulance(b, spec) {
  const { market, high, size_m: [length,width,height], sill, screen, eye } = spec;
  const half = width/2, nose = length/2, rear = -nose;
  const door = eye[0]-0.29, light = high ? "blue" : "signal";
  const flip = keepsLeft(market) ? -1 : 1;
  const belt = [sill,rear,screen,half-0.019,0.106], brow = [1.968,rear+0.036,screen-0.572,half-0.081,0.122];
  const side = (s, patch, point) => {
    if (high) {
      const w = (screen - rear - 0.366)/9;
      for (let i=0; i<9; i++) for (let j=0; j<2; j++) {
        const x = rear + 0.185 + i*w, z = 0.494 + j*0.307;
        patch(x,x+w,z,z+0.307,(i+j)%2 ? "green" : "lime");
      }
    } else {
      patch(rear+0.139,screen-0.014,0.789,1.026,"red");
      patch(rear+0.139,screen-0.014,1.064,1.094,"red");
    }
    if (b.far) return;
    for (const x of [rear+0.856,door-1.378,door,screen-0.119]) {
      const bottom = Math.abs(x-spec.axles[1][0]) < 0.409 || x > eye[0] ? 0.818 : 0.303;
      patch(x-0.007,x+0.007,bottom,sill,"trim",0.008);
    }
    for (const x of [door-0.167,door+0.186]) b.block(point(x,1.13,0.012),[0.184,0.039,0.047],"black",0,0.015);
    b.block(point(0,0.306,0.005),[2.808,0.034,0.062],"trim");
  };
  b.shell([[0.212, rear+0.046,nose-0.041,half-0.067,0.12],
    [0.303,rear,nose,half-0.026,0.152],[0.559,rear,nose,half,0.154],
    [0.874,rear,nose-0.089,half,0.183],[0.994,rear,nose-0.203,half-0.003,0.19],belt],
  "paint", { top: !b.near, axles: spec.axles, decals: side, band: i => i === 0 ? "trim" : undefined, ends: strip => {
    strip(1,1,-0.557,0.557,0.547,0,0.348,"trim");
    strip(1,1,-0.438,0.438,0.336,0,0.131,"black");
    if (!b.far) for (let i=1; i<=5; i++) strip(1,1,-0.514,0.514,0.521+i*0.064,0,0.014,"alloy",0,2);
    for (const s of sides) {
      const bank = s > 0 ? 15 : 16;
      strip(1,s,0.553,0.948,0.646,0.101,0.201,"frame");
      strip(1,s,0.574,0.839,0.679,0.072,0.121,"lamp",3,2);
      strip(1,s,0.853,0.916,0.741,0.041,0.161,"amber",4,2);
      strip(1,s,0.253,0.427,0.658,0,0.071,light,bank,3);
      strip(-1,s,0.814,0.971,0.677,0.059,0.476,"red",2);
      strip(-1,s,0.814,0.971,0.824,0.059,0.081,"amber",4,2);
      for (let i=0; i<4; i++) strip(-1,s,0.002,0.784,0.54+i*0.203,-0.251,0.101,"red");
    }
  } });
  windows(b,belt,brow,[[door,door-0.015,0.108]],{blind:true,rearGlass:false});
  b.shell([brow,[2.076,rear+0.048,screen-0.609,half-0.083,0.149],
    [height-0.215,rear+0.087,screen-0.756,half-0.098,0.151],
    [height-0.058,rear+0.164,screen-0.851,half-0.155,0.179],
    [height,rear+0.29,screen-1.089,half-0.275,0.198]],"paint");
  const bar = screen - 1.177;
  lightBar(b,bar,height,1.471,light);
  b.block([rear+0.836,0,height+0.018],[0.671,0.684,0.108],"white",0,0.083);
  b.block([rear+0.017,0,0.303],[0.201,width-0.066,0.157],"trim",0,0.036);
  plates(b,market,[nose+0.016,0.471],[rear-0.005,0.613]);
  for (const s of sides) {
    const bank = s > 0 ? 15 : 16;
    // Red scene lamps on the medium roof and blue corner lights on the high roof.
    b.block([rear+0.056,s*0.591,height-0.262],[0.108,0.342,0.164],light,bank,0.044);
    for (const x of [rear+0.301,bar]) {
      b.block([x,s*(half-0.094),height-0.265],[0.312,0.082,0.152],"black",0,0.032);
      b.block([x,s*(half-0.063),height-0.265],[0.266,0.048,0.11],light,bank,0.018);
    }
    if (b.far) continue;
    const skin = (x,z,lift) => [x,s*(belt[3]+(brow[3]-belt[3])*(z-sill)/(brow[0]-sill)+lift),z];
    const window = (x,z,w,h,material,lift) => {
      const quad = [skin(x-w/2,z-h/2,lift),skin(x+w/2,z-h/2,lift),skin(x+w/2,z+h/2,lift),skin(x-w/2,z+h/2,lift)];
      b.face(s > 0 ? quad.reverse() : quad, material);
    };
    window(door-0.677,1.549,1.152,0.619,"black",0.006);
    window(door-0.677,1.549,1.094,0.558,"tint",0.011);
    if (!high) window(rear+1.214,1.312,1.975,0.056,"red",0.007);
    b.rod(skin(door-1.378,sill,0.004),skin(door-1.378,brow[0],0.004),0.008,"trim");
    b.block([rear+0.015,s*0.422,1.56],[0.059,0.658,0.651],"black",0,0.034);
    b.block([rear-0.017,s*0.422,1.562],[0.014,0.603,0.599],"tint");
    b.block([rear-0.015,s*0.807,0.638],[0.058,0.078,0.079],"steel");
    b.block([rear+0.032,s*0.807,1.823],[0.076,0.078,0.079],"steel");
    lettering(b, "AMBULANCE", 1.971, (u,v) => skin(rear+1.233 - u*s*flip,1.62+v,0.014), high ? "green" : "red");
  }
  if (!b.far) {
    b.rod([rear-0.012,0,0.35],[rear+0.026,0,1.95],0.012,"trim");
    b.block([rear-0.02,0.128,1.134],[0.032,0.181,0.057],"black");
    b.block([door-0.089,0,1.479],[0.068,width-0.216,1.032],"dash");
    b.block([door-0.049,0,1.542],[0.028,0.554,0.321],"tint");
  }
  fittings(b,spec);
  spec.axles.forEach((axle,i) => b.axle(i,axle));
}

function rescue(country) {
  const high = country.fleet.rescue === "highRoof";
  // FordPro 2025/26 Fleet Guide, long-length passenger vans, inches. Front overhang is assumed.
  const [length,width,height,base] = [235.5,81.3,high ? 108.6 : 99.2,148].map(x => x*0.0254);
  const front = length/2-1.007, screen = length/2-0.886;
  const eye = [screen-1.152,0.479,1.637];
  return { key: "studio_rescue_"+country.code.toLowerCase(), kind: "vehicle", countries: [country.code], market: country.code,
    draws: ["car.ambulance"], fit: 0.13, size_m: [length,width,height], high, rhd: true, paint: high ? "#e5ef48" : "#f2f3ef",
    eye, screen, sill: 1.196, draw: ambulance, axles: [front,front-base].map(x => [x,1.754,0.358,0.231]),
    cockpit: { door: [screen-0.291,width/2+0.151,1.426,0.168,0.267],cluster: [screen-0.263,eye[1],1.296,0.268,0.097],plain:true } };
}

export const rescueVans = COUNTRIES.filter(c => ["highRoof","midRoof"].includes(c.fleet?.rescue)).map(rescue);
