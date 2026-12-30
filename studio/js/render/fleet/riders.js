// The same seated, clothed figure is part of the assembled machine and, with one bone per
// recorded joint, a separate mesh for the core's articulated rider. Never create a fall pose.
import { v3 } from "../math.js";
import { partPoint } from "../mesh-v2.js";
import { legAt, legBone } from "./pedals.js";
import { sides } from "./geometry.js";

const { add, lerp, normalize, sub } = v3;
const suffix = side => side < 0 ? "_r" : "_l";
const elbowShare = 105;
const structure = [
  ["pelvis",null,"waist"], ["waist","pelvis","neck"], ["neck","waist"],
  ...sides.flatMap(s => {
    const k = suffix(s);
    return [["shoulder"+k,"waist","elbow"+k],["elbow"+k,"shoulder"+k,"wrist"+k],["wrist"+k,"elbow"+k],
      ["hip"+k,"pelvis","knee"+k],["knee"+k,"hip"+k,"ankle"+k],["ankle"+k,"knee"+k]];
  }),
];
const id = Object.fromEntries(structure.map(([name], i) => [name,i]));

// Hands sit round the bars. The elbow moves part of the way with the wrist. Transfer these same
// points, including the current pedal phase, to the first interpolated articulated frame.
export function riderGeometry({ moto, cast, assist, grip, steer }) {
  const { hip } = legAt(1,0,moto);
  const pelvis = [hip[0],0,hip[2]], lean = cast ? 0.186 : moto ? 0.106 : assist ? 0.136 : 0.239;
  const neck = add(pelvis,[lean,0,Math.sqrt(0.6033 ** 2 - lean ** 2)]);
  const waist = lerp(pelvis,neck,0.1457/0.6033);
  const pose = (rolled,turn) => {
    const points = { pelvis, waist, neck };
    for (const side of sides) {
      const gripAt = [grip[0],side*grip[1],grip[2]];
      const shoulder = add(neck,[-0.017,side*0.188,-0.066]);
      const wrist = add(gripAt,[-0.058,0,0.025]);
      const elbow = add(lerp(shoulder,wrist,0.51),[-0.094,side*0.049,-0.104]);
      const { hip,knee,ankle } = legAt(side,rolled,moto);
      const posed = { shoulder, elbow:partPoint([],0,elbow,0,turn,steer,elbowShare/255),
        wrist:partPoint([],0,wrist,0,turn,steer,1), hip,knee,ankle };
      for (const [name,p] of Object.entries(posed)) points[name+suffix(side)] = p;
    }
    return points;
  };
  const rest = pose(0,0), height = neck[2]+(moto ? 0.288 : 0.265);
  const joints = structure.map(([name,parent,tip]) => ({ name,parent:id[parent] ?? -1,tip:id[tip],bind:rest[name] }));
  return { joints, rest, pose, height, steer, eye:add(neck,[moto ? -0.33 : -0.46,0,0.175]) };
}

// Use the same steering weight at the end of a sleeve as at the next joint.
function sleeve(b, a, z, start, end, r, r2, colour) {
  const i0 = b.data.length;
  b.tube(a,z,r,colour,0,{endRadius:r2,sections:b.near ? 12 : 7});
  if (b.node !== 8) return;
  const d = normalize(sub(z,a)), mid = lerp(a,z,0.5);
  for (let i=i0; i<b.data.length; i+=11) {
    b.data[i+8] = v3.dot(sub(b.data.slice(i,i+3),mid),d) < 0 ? start : end;
  }
}

export function drawRider(b, spec) {
  const { rider:{rest}, moto, assist, cast, grip, detached } = spec;
  const cloth = moto ? cast ? "navy" : "seat" : assist ? "shirt" : "green";
  const trousers = moto ? "shirt" : "navy", boot = moto ? "black" : "cream";
  const sections = b.near ? 16 : b.far ? 6 : 9;
  const ball = (p,r,finish) => b.ellipsoid(p,r,finish,0,{sections,rings:b.near ? 9 : b.far ? 4 : 6});
  const bone = (name, pedal=0, share=0) => {
    b.node = detached ? 0 : 8;
    b.bone = detached ? id[name] : moto ? 0 : pedal;
    b.share = detached ? 0 : share;
  };
  const { pelvis,waist,neck } = rest;
  bone("pelvis");
  ball(pelvis,[0.133,0.196,0.117],trousers);
  ball(add(pelvis,[0,0,0.066]),[0.124,0.177,0.103],trousers);
  const top = lerp(waist,neck,0.859);
  bone("waist");
  const jacket = [[-0.159,0.134,0.168],[-0.114,0.144,0.173],[0.05,0.138,0.171],[0.54,0.129,0.188],[0.85,0.107,0.214],
    [0.932,0.089,0.189],[1,0.08,0.093]];
  b.loft(jacket.map(([t,x,y]) => {
    const p = lerp(waist,neck,t);
    return Array.from({length:sections},(_,i) => {
      const a = i*2*Math.PI/sections;
      return add(p,[x*Math.cos(a),y*Math.sin(a),0]);
    });
  }),cloth);
  if (!b.far) {
    let previous = null;
    for (const [t,x] of jacket) {
      const at = add(lerp(waist,neck,t),[x+0.001,0,0]);
      if (previous) b.rod(previous,at,0.004,"black");
      previous = at;
    }
    for (const s of sides) {
      const mid = lerp(waist,neck,0.561);
      b.rod(add(mid,[0.109,s*0.066,0.018]),add(mid,[0.075,s*0.146,0.019]),0.008,moto ? "alloy" : "lime");
      b.rod(add(waist,[0.079,s*0.141,0.004]),add(waist,[0.121,s*0.076,0.083]),0.006,"trim");
    }
    b.rod(add(top,[-0.099,-0.121,-0.041]),add(top,[-0.099,0.121,-0.041]),0.008,moto ? "alloy" : "lime");
    ball(lerp(waist,neck,-0.15),[0.137,0.17,0.021],"trim");
  }

  bone("neck");
  b.rod(add(neck,[0,0,-0.042]),add(neck,[0.026,0,0.096]),0.068,moto ? "black" : "skin");
  const head = add(neck,[0.039,0,0.133]);
  if (moto) {
    ball(head,[0.142,0.132,0.155], cast ? "blacktop" : "cream");
    ball(add(head,[0.061,0,0.008]),[0.104,0.129,0.091],"tint");
    b.block(add(head,[0.095,0,-0.068]),[0.119,0.194,0.066],cast ? "navy" : "white",0,0.058);
    if (!b.far) for (const s of sides) {
      b.rod(add(head,[0,s*0.121,0.013]),add(head,[0,s*0.136,0.013]),0.022,"trim");
      b.rod(add(head,[0.153,s*0.039,-0.067]),add(head,[0.153,s*0.016,-0.075]),0.005,"black");
    }
  } else {
    ball(head,[0.104,0.088,0.116],"skin");
    ball(add(head,[-0.03,0,0.016]),[0.093,0.093,0.109],"hair");
    ball(add(head,[0.001,0,0.074]),[0.136,0.114,0.058],assist ? "white" : "yellow");
    if (!b.far) {
      ball(add(head,[0.096,0,-0.006]),[0.023,0.018,0.023],"skin");
      b.rod(add(head,[0.093,-0.026,-0.048]),add(head,[0.093,0.026,-0.048]),0.003,"hair");
      for (const s of sides) {
        ball(add(head,[0.093,s*0.046,0.013]),[0.019,0.042,0.022],"tint");
        b.rod(add(head,[0.104,0,0.019]),add(head,[0.016,s*0.09,0.016]),0.008,"black");
        b.rod(add(head,[-0.014,s*0.091,0.056]),add(head,[0.027,s*0.052,-0.103]),0.006,"frame");
        ball(add(head,[0.012,s*0.045,0.124]),[0.064,0.011,0.006],"trim");
      }
    }
  }
  for (const s of sides) {
    const k = suffix(s);
    const shoulder = rest["shoulder"+k], elbow = rest["elbow"+k], wrist = rest["wrist"+k];
    const hip = rest["hip"+k], knee = rest["knee"+k], ankle = rest["ankle"+k];
    const hand = [grip[0],s*grip[1],grip[2]];
    bone("shoulder"+k);
    ball(shoulder,[0.079,0.077,0.079],cloth);
    sleeve(b,shoulder,elbow,0,elbowShare,0.072,0.055,cloth);
    bone("elbow"+k,0,elbowShare);
    ball(elbow,[0.059,0.059,0.059],cloth);
    sleeve(b,elbow,wrist,elbowShare,255,0.056,0.039,cloth);
    bone("wrist"+k,0,255);
    if (!b.far) b.rod(wrist,add(wrist,[-0.019,0,0.008]),0.044,"trim");
    b.node = 0; // keep the hand, even through the saddle camera's own-driver mask
    b.rod(wrist,hand,0.038,"black");
    ball(add(hand,[0,0,0.014]),[0.054,0.055,0.035],moto ? "black" : "hair");
    if (b.near) for (const j of [-1.5,-0.5,0.5,1.5]) {
      b.rod(add(hand,[0.032,j*0.021,0.017]),add(hand,[0.025,j*0.021,-0.015]),0.01,moto ? "trim" : "skin");
    }
    const index = legBone(s);
    bone("hip"+k,index+2);
    b.tube(hip,knee,0.096,trousers,0,{endRadius:0.071,sections});
    bone("knee"+k,index+3);
    ball(knee,[0.074,0.075,0.074],trousers);
    b.tube(knee,ankle,0.068,trousers,0,{endRadius:0.049,sections});
    bone("ankle"+k,index+1);
    ball(ankle,[0.073,0.058,0.064],boot);
    if (b.near) {
      for (let j=0; j<3; j++) b.rod(add(ankle,[0.051+j*0.018,-0.046,0.018-j*0.006]),
        add(ankle,[0.059+j*0.018,0.046,0.018-j*0.006]),0.004,moto ? "trim" : "steel");
    }
    ball(add(ankle,[0.067,0,-0.029]),[0.127,0.059,0.041],boot);
    b.block(add(ankle,[0.061,0,-0.064]),[0.253,0.113,0.022],"tyre",0,0.052);
  }
  b.node = b.share = b.bone = 0;
}
