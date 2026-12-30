// Two small geared street bikes, a diamond frame and a low step-through with hub assist.
// All dimensions in metres, including the open wheel rings (no opaque disk behind the spokes).
import { v3 } from "../math.js";
import { variantLayout } from "../vehicle-templates.js";
import { sides } from "./geometry.js";
import { crank, drivetrain, pedals } from "./pedals.js";
import { drawRider, riderGeometry } from "./riders.js";

function ring(b, x, r, profile, material, sections) {
  const rings = profile.map(([y, radius]) => Array.from({length: sections}, (_, j) => {
    const a = 2 * Math.PI * j / sections;
    return [x + radius * Math.cos(a), y, r - radius * Math.sin(a)];
  }));
  b.loft([...rings, rings[0]], material, 0, { capBottom: false, capTop: false });
}

function wheel(b, spec, front) {
  const { radius: r, moto, cast } = spec;
  const x = front ? spec.front : spec.rear;
  const sections = b.near ? 40 : b.far ? 12 : 20;
  const w = moto ? (front ? 0.044 : 0.055) : spec.assist ? 0.021 : 0.016;
  const lip = r - 1.43 * w;
  const axle = spec.assist && !front ? 0.09 : moto ? 0.061 : 0.022;
  b.node = front ? 1 : 3;
  b.share = front ? 255 : 0;
  Object.assign(b.parts[b.node], { pivot: [x, 0, r], radius: r });
  ring(b, x, r, b.near ? [[-w,lip],[-w,r-0.72*w],[-w*0.65,r-0.11*w],[0,r],[w*0.65,r-0.11*w],
    [w,r-0.72*w],[w,lip],[0,lip-0.005]] : [[-w,lip],[0,r],[w,lip]], "tyre", sections);
  const rim = lip - (moto ? 0.024 : 0.018);
  if (!b.far) {
    ring(b, x, r, [[-w*0.66,lip+0.004],[w*0.66,lip+0.004],[w*0.66,rim],[-w*0.66,rim]],
      cast ? "frame" : "bright", sections);
    if (b.near && moto) {
      const a = front ? 0.129 : 0.097;
      ring(b, x, r, [[-0.061,a],[-0.055,a],[-0.055,0.057],[-0.061,0.057]], "steel", 32);
      for (let j = 0; j < 12; j++) {
        const t = Math.PI * j / 6;
        b.rod([x+0.82*a*Math.cos(t),-0.062,r+0.82*a*Math.sin(t)],
          [x+0.82*a*Math.cos(t),-0.058,r+0.82*a*Math.sin(t)],0.005,"frame",0,5);
      }
    }
  }
  b.rod([x,-0.057,r],[x,0.057,r],axle, spec.assist ? "frame" : "alloy", 0, b.near ? 16 : 6);
  const count = cast ? 6 : b.near ? 32 : b.far ? 6 : 12;
  for (let i = 0; i < count; i++) {
    const a = Math.PI * 2 * i / count;
    const t = a + (cast ? 0.12 : (i%4 < 2 ? 0.39 : -0.39));
    const d = b.far ? lip : rim + 0.009;
    b.rod([x+axle*0.8*Math.cos(t),cast ? 0 : (i%2 ? 1 : -1)*0.027,r+axle*0.8*Math.sin(t)],
      [x+d*Math.cos(a),0,r+d*Math.sin(a)],cast ? 0.017 : b.near ? 0.002 : 0.004,
      cast ? "frame" : "steel", 0, cast && b.near ? 7 : 3);
  }
  b.node = 0;
  if (front || spec.assist || moto) {
    const start = front ? 0.87 : moto ? 1.21 : 0.32;
    const end = front ? 2.84 : moto ? 3.06 : 3.38;
    const radius = r + (moto ? 0.027 : 0.016);
    const point = (a, s, k) => [x+(radius+k)*Math.cos(a), s*(w+0.01), r+(radius+k)*Math.sin(a)];
    const n = b.near ? 20 : 7;
    for (let i = 0; i < n; i++) {
      const a = start + i*(end-start)/n, c = start + (i+1)*(end-start)/n;
      const colour = moto ? front ? "paint" : "black" : "steel";
      b.face([point(a,-1,0),point(a,1,0),point(c,1,0),point(c,-1,0)], colour);
      if (b.far) continue;
      b.face([point(c,-1,-0.006),point(c,1,-0.006),point(a,1,-0.006),point(a,-1,-0.006)], "frame");
      for (const s of sides) {
        const q = [point(a,s,0),point(a,s,-0.021),point(c,s,-0.021),point(c,s,0)];
        b.face(s < 0 ? q.reverse() : q, colour);
      }
    }
  }
  b.share = 0;
}

function fork(b,spec) {
  const { moto, front, radius: r, grip, neck, crown } = spec;
  const bar = [neck[0]-0.029,0,grip[2]-0.038];
  b.share = 255;
  const large = moto ? 0.029 : 0.016;
  b.rod(crown, neck, large, "frame");
  b.rod(neck, bar, large, "alloy");
  const space = moto ? 0.092 : 0.059;
  b.rod([front,-space-0.014,r],[front,space+0.014,r],0.014,"steel");
  b.rod([crown[0],-space,crown[2]],[crown[0],space,crown[2]],large, "frame");
  for (const s of sides) {
    const lower = [front,space*s,r], upper = [crown[0],space*s,crown[2]];
    b.rod(lower,upper,large*0.76,"chrome");
    b.rod(lower,lower.map((v,j) => v+0.62*(upper[j]-v)),large,moto ? "alloy" : "paint");
    const bend = [grip[0]+0.039,s*(grip[1]-0.11),grip[2]-0.017];
    b.rod(bar,bend,0.015, "chrome");
    b.rod(bend,[grip[0],s*grip[1],grip[2]],0.015,"bright");
    b.rod([grip[0], s*(grip[1]-0.076),grip[2]], [grip[0],s*(grip[1]+0.066),grip[2]],0.021,"black");
    if (!b.far) {
      b.rod(bend,[grip[0]+0.078,s*(grip[1]+0.038),grip[2]-0.015],0.007,"bright");
      b.block(bend,[0.044,0.032,0.05],"trim",0,0.008);
      if (b.near) {
        b.block([bend[0]-0.018,bend[1],bend[2]+0.017],[0.017,0.021,0.013], s < 0 ? "signal" : "frame");
        const loop = [bar[0]+0.098,s*0.116,grip[2]-0.147];
        b.rod(bend,loop,0.004,"black");
        b.rod(loop,upper,0.004,"black");
      }
    }
    if (moto) {
      const [x,y,z,w,h] = spec.cockpit.door;
      b.rod(bend,[x+0.014,s*y,z],0.009,"chrome");
      // The live glass is at x. The bezel and its middle-distance insert must stay behind it.
      b.block([x+0.030,s*y,z],[0.045,w+0.011,h+0.012],"black",0,0.021);
      if (!b.near && !b.far) b.block([x+0.006,s*y,z],[0.005,w,h],"alloy");
      b.rod([neck[0],0,0.883],[0.514,s*0.164,0.877],0.015,"frame");
      b.block([0.517,s*0.166,0.877],[0.072,0.073,0.041],"amber",4,0.022);
    }
  }
  if (moto) {
    const [x,y,z,w,h] = spec.cockpit.cluster;
    b.rod(neck,[x,y,z-0.031],0.028,"frame");
    b.block([x,y,z-0.038],[h+0.018,w+0.018,0.056],"black",0,0.028);
    b.block([x,y,z-0.009],[h,w,0.005],"tint");
    if (spec.cast) {
      b.block([0.506,0,0.901],[0.154,0.226,0.162],"paint",0,0.052);
      b.block([0.581,0,0.907],[0.028,0.164,0.105],"lamp",3,0.013);
    } else {
      b.rod([neck[0]-0.008,0,0.884],[0.569,0,0.884],0.111,"black",0,b.near ? 24 : 10);
      b.rod([0.558,0,0.884],[0.589,0,0.884],0.107,"chrome",0,b.near ? 24 : 10);
      b.rod([0.583,0,0.884],[0.596,0,0.884],0.09,"lamp",3,b.near ? 24 : 10);
    }
  } else {
    b.rod(crown,[crown[0]+0.074,0,crown[2]],0.037,"frame");
    b.rod([crown[0]+0.066,0,crown[2]],[crown[0]+0.089,0,crown[2]],0.033,"lamp",3);
    if (spec.assist) b.block([bar[0],0,bar[2]+0.025],[0.084,0.097,0.037],"tint",0,0.014);
  }
  b.share = 0;
}

function motorcycle(b, spec) {
  const { rear, radius: r, cast, crown, neck } = spec;
  const colour = cast ? "frame" : "chrome";
  const tank = cast ? [[0.642,-0.128,0.232,0.112,0.049],[0.795,-0.086,0.338,0.174,0.097],
    [0.907,0.036,0.313,0.129,0.079],[0.931,0.088,0.282,0.084,0.059]]
    : [[0.644,-0.14,0.268,0.111,0.082],[0.731,-0.102,0.317,0.146,0.139],
      [0.836,0.004,0.316,0.138,0.134],[0.893,0.082,0.26,0.083,0.079]];
  b.shell(tank,"paint");
  const cap = tank.at(-1)[0];
  b.rod([0.181,0,cap],[0.181,0,cap+0.012],0.042,colour,0,16);
  b.shell([[0.672,-0.768,-0.071,0.127,0.079],[0.745,-0.762,-0.041,0.158,0.117],
    [0.786,-0.698,-0.052,0.132,0.102]],"seat");
  b.shell([[0.506,-0.411,-0.117,0.092,0.057],[0.703,-0.476,-0.084,0.147,0.092]],"paint");
  // Frame rails, power unit, kickstand bracket and the exhaust header.
  b.rod(crown,neck,0.045,"frame");
  b.rod([-0.294,0,0.61],neck,0.039,"frame");
  b.rod([0,0,0.32],[0.094,0,0.592],0.108,"steel",0,12);
  b.rod([0,-0.136,0.341],[0,0.136,0.341],0.132,"alloy",0,b.near ? 20 : 10);
  b.block([0.116,0,0.597],[0.188,0.218,0.083],"alloy",0,0.039);
  b.rod([0.182,-0.039,0.561],[0.304,-0.062,0.497],0.026,colour);
  b.rod([0.304,-0.062,0.497],[0.269,-0.112,0.203],0.024,colour);
  b.rod([0.269,-0.112,0.203],[-0.301,-0.173,0.208],0.024,colour);
  b.tube([-0.271,-0.173,0.201],[-0.834,-0.185,cast ? 0.353 : 0.294],0.043,colour,0,{endRadius:0.071,sections:b.near ? 16 : 8});
  b.rod([-0.836,-0.185,cast ? 0.353 : 0.294],[-0.852,-0.185,cast ? 0.354 : 0.296],0.043,"black");
  b.rod([rear,-0.116,r],[rear,0.116,r],0.018,"chrome");
  for (const s of sides) {
    const y = s*0.091;
    b.rod([rear,y,r],[-0.16,y,0.355],0.032,"frame");
    b.rod([-0.194,y,0.35],[-0.312,y,0.692],0.029,"frame");
    b.rod([-0.71,y,0.674],[-0.263,y,0.674],0.026,"frame");
    b.rod([-0.218,y,0.343],[-0.159,y,0.189],0.022,"frame");
    b.rod([-0.159,y,0.189],[0.179,y,0.189],0.021,"frame");
    b.rod([0.179,y,0.189],[crown[0],s*0.025,crown[2]],0.021,"frame");
    // Twin rear shocks on the wire-wheeled version, central spring on the alloy bike.
    if (!cast || s > 0) {
      const lower = cast ? [-0.367,0,0.33] : [rear+0.045,s*0.108,r];
      const upper = cast ? [-0.226,0,0.62] : [-0.448,s*0.109,0.674];
      b.rod(lower,upper,0.025,"steel");
      if (!b.far) for (let j=0; j<9; j++) b.rod(v3.lerp(lower,upper,0.18+j*0.079),
        v3.lerp(lower,upper,0.21+j*0.079),0.036,cast ? "red" : "bright");
    }
    b.rod([-0.016,y,0.309],[-0.016,s*0.237,0.309],0.014,"black");
    b.rod([-0.339,y,0.55],[-0.391,s*0.162,0.34],0.012,"steel");
    b.rod([-0.391,s*0.162,0.34],[-0.391,s*0.231,0.34],0.016,"black");
    b.rod([-0.738,y,0.669],[-0.827,s*0.18,0.652],0.013,"frame");
    b.block([-0.824,s*0.173,0.655],[0.061,0.071,0.042],"amber",4,0.026);
    b.rod([-0.653,y,0.656],[-0.741,s*0.161,0.819],0.014,colour);
    b.rod([-0.741,s*0.161,0.819],[-0.84,s*0.116,0.816],0.014,colour);
    if (b.near) {
      b.rod([-0.003,s*0.131,0.341],[-0.003,s*0.151,0.341],0.088,"steel",0,18);
      b.rod([-0.475,s*0.142,0.753],[-0.475,s*0.136,0.789],0.015,"black");
      b.rod([-0.426,y,0.788],[-0.213,y,0.788],0.003,"steel");
    }
  }
  if (!b.far) {
    b.rod([-0.475,-0.138,0.79],[-0.475,0.138,0.79],0.012,"black");
    b.rod([rear,0.061,r],[rear,0.083,r],0.098,"alloy",0,18);
    for (const s of sides) b.rod([rear,0.078,r+s*0.098],[-0.104,0.078,0.353+s*0.043],0.012,"frame");
    for (let j=0; j<5; j++) b.block([0.069+j*0.008,0,0.469+j*0.022],[0.181,0.25,0.009],"alloy");
  }
  b.rod([-0.84,-0.116,0.816],[-0.84,0.116,0.816],0.014,colour);
  b.rod([-0.731,0,0.713],[-0.861,0,0.668],0.059,"black");
  b.block([-0.86,0,0.689],[0.068,0.197,0.073],"red",2,0.023);
  b.block([-0.869,0,0.576],[0.025,0.187,0.119],"frame");
  b.block([-0.887,0,0.576],[0.014,0.175,0.107],"white");
}

function cycle(b, spec) {
  const { rear, radius: r, assist, crown, neck } = spec;
  const seat = [-0.16,0,0.833], join = [-0.128,0,0.691];
  b.rod(crank,join,0.021,"paint");
  b.rod(join,seat,0.016,"steel");
  b.rod(crown,neck,0.029,"paint");
  if (assist) {
    const step = [0.118,0,0.34];
    b.rod(crank,step,0.041,"paint");
    b.rod(step,crown,0.054,"paint");
    b.rod(v3.lerp(step,crown,0.106),v3.lerp(step,crown,0.839),0.061,"frame",0,8);
    b.rod(crank,[-0.073,0,0.489],0.051,"frame");
    b.block([rear,0,0.731],[0.362,0.16,0.021],"steel",0,0.009);
    for (const s of sides) {
      for (const x of [rear-0.136,rear+0.131]) b.rod([rear,s*0.039,r],[x,s*0.072,0.731],0.007,"frame");
      b.rod([rear+0.139,s*0.072,0.731],join,0.008,"frame");
      if (b.near) b.rod([0.17,s*0.034,0.449],[0.337,s*0.034,0.691],0.008,"sky");
    }
  } else {
    b.rod(crank,crown,0.022,"paint");
    b.rod(join,neck,0.018,"paint");
    if (!b.far) b.rod([0.014,0,0.443],[0.118,0,0.546],0.032,"white");
  }
  for (const s of sides) {
    const hub = [rear,s*0.043,r];
    b.rod(hub,join,0.013,"paint");
    b.rod(hub,[crank[0],s*0.026,crank[2]],0.014,"paint");
  }
  b.ellipsoid(seat,[0.132,0.084,0.033],"black",0,{sections:b.near ? 18 : 8,rings:5});
  b.rod([seat[0],0,seat[2]-0.013],[seat[0]+0.151,0,seat[2]],0.024,"black");
  b.block(assist ? [rear-0.171,0,0.718] : [-0.164,0,0.758],[0.038,0.071,0.041],"red",2,0.013);
  drivetrain(b,rear,r);
}

function draw(b, spec) {
  wheel(b,spec,false);
  wheel(b,spec,true);
  fork(b,spec);
  if (spec.moto) motorcycle(b,spec);
  else cycle(b,spec);
  if (spec.ridden) drawRider(b,spec);
}

function machine(key, variant, style) {
  const layout = variantLayout(variant);
  const { length, width, axleFront, axleRear } = layout;
  const moto = variant.startsWith("motorcycle."), cast = style === "cast", assist = style === "assist";
  const front = axleFront*length, rear = axleRear*length;
  const radius = moto ? 0.302 : 0.336;
  const neck = moto ? [0.395,0,0.947] : [0.386,0,0.868];
  const crown = v3.lerp([front,0,radius],neck,0.73);
  const grip = moto ? [cast ? 0.313 : 0.268,0.306,cast ? 1.014 : 1.053] : [assist ? 0.259 : 0.345,0.239,1.046];
  const cockpit = moto ? { moto: true, door:[0.291,0.321,1.189,0.118,0.071],
    cluster:[0.424,0,1.087,0.14,0.083,Math.PI/2] } : undefined;
  const base = { key:"studio_"+key, kind:"scooter", moto, cast, assist, front, rear, radius, neck, crown, grip, draw, cockpit,
    steer:{ at:neck, axis:v3.normalize(v3.sub(neck,crown)) }, pedals:moto ? undefined : pedals,
    paint: assist ? "#3f998f" : moto && !cast ? "#983638" : undefined };
  const rider = riderGeometry(base);
  const draws = assist ? [variant] : [variant,variant.split(".")[0]];
  const occupied = { ...base, ridden:true, draws, size_m:[length,width,rider.height],
    saddleEye:rider.eye, rider, weight:moto ? 0.125 : 1, fit:moto ? 0.1 : 0.06 };
  const bare = { ...base, key:base.key+"_bare", ridden:false, draws:[], size_m:[length,width,moto ? 1.231 : 1.07] };
  const separate = { key:base.key+"_rider", kind:"rider", seats:[base.key], draws:[], size_m:[0.48,0.64,1.772],
    rider, moto, cast, assist, grip, detached:true, draw:drawRider };
  return [occupied,bare,separate];
}

export const twoWheelers = [
  ...machine("classic125","motorcycle.underbone","wire"),
  ...machine("street125","motorcycle.underbone","cast"),
  ...machine("diamond","bicycle.standard","diamond"),
  ...machine("step","bicycle.e_bike","assist"),
];
