// Geometry and replay checks. Only recorded joints are used for separation and landing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { adaptCoreFrame, namedJoints } from "../sources/core-frame-adapter.js";
import { interpolateObservation } from "../sources/common.js";
import { attitude, bodyAsset, bodyState, CORE, figureState, riderEntry, stateMatrices } from "./body-pose.js";
import { fleet } from "./fleet/catalogue.js";
import { arm, crank, legAt, legBone, metresPerTurn, pedals } from "./fleet/pedals.js";
import { v3 } from "./math.js";
import { loadStudioMeshes, meshLamps, meshTemplate, pickMesh } from "./mesh-assets.js";
import { checkNear, NEAR_STRIDE, partPoint, turnVector } from "./mesh-v2.js";
import { NearLevel } from "./near-level.js";
import { saddleNear, saddleSeat } from "./saddle.js";
import { variantLayout } from "./vehicle-templates.js";

const { add, sub, scale, length } = v3;
const around = (a,b) => assert.ok(Math.abs(a-b)<1e-6, a+" != "+b);
const near = (a,b) => around(length(sub(a,b)),0);
const at = (data,slot,[x,y,z]) => [0,1,2].map(j => {
  const i = 12*slot + 4*j;
  return x*data[i]+y*data[i+1]+z*data[i+2]+data[i+3];
});
const store = await loadStudioMeshes("blank", async () => ({ ok:false }));
const machines = fleet.filter(s => s.ridden);
for (const spec of store.entries.filter(m => m.kind !== "vehicle")) store.ready(spec);
await Promise.all(store.pending.values());
const rows = name => readFileSync(new URL("../sources/"+name+".fixture.jsonl", import.meta.url),"utf8")
  .trim().split("\n").map(line => JSON.parse(line));
const frames = rows("core-bodies").filter(row => row.type === "frame").map(row => row.observation);
const releases = frames.findIndex(f => f.riders?.length);
const landing = rows("core-bodies-between").filter(pair => pair.name.startsWith("moto"));
const observe = f => ({ ...f, agents:adaptCoreFrame(f,{ riders:f.riders,ragdolls:f.ragdolls }) });
const change = interpolateObservation(observe(frames[releases-1]),observe(frames[releases]),0.25);
const released = change.agents.find(a => a.source_vehicle_id);
const src = released.handover.prior;

test("a full turn keeps the two pedals opposite, level and in contact with the soles, without changing leg lengths", () => {
  const data = new Float32Array(2*pedals.count*12);
  for (let i=-12; i<=96; i++) {
    const roll = metresPerTurn*i/96, base = pedals.count*12;
    pedals.write(roll,data,base);
    const left = legAt(1,roll), right = legAt(-1,roll);
    near(scale(add(left.foot,right.foot),0.5),crank);
    for (const side of [-1,1]) {
      const l = legAt(side,roll), original = legAt(side,0);
      const bone = pedals.count+legBone(side);
      around(length(sub(l.hip,l.knee)),CORE.thigh);
      around(length(sub(l.knee,l.ankle)),CORE.shank);
      around(Math.hypot(l.foot[0]-crank[0], l.foot[2]-crank[2]),arm);
      near(at(data,bone,crank),crank);
      near(at(data,bone,original.foot),l.foot);
      near(at(data,bone+1,original.ankle),l.ankle);
      near(at(data,bone+1,add(original.ankle,[0.073,0,-0.075])),add(l.foot,[0,0,0.01]));
      near(at(data,bone+2,original.hip),l.hip);
      near(at(data,bone+2,original.knee),l.knee);
      near(at(data,bone+3,original.knee),l.knee);
      near(at(data,bone+3,original.ankle),l.ankle);
    }
    assert.ok(data.slice(0,base).every(n => n === 0));
  }
});

for (const spec of machines) {
  const { key, draws:[variant], size_m:[length_m], moto } = spec;
  const type = variant.split(".")[0];
  const mesh = store.ready(spec);
  const only = store.entries.filter(s => !s.ridden || s === spec);
  const bike = {...src, type, variant, length_m };
  const bare = store.ready(pickMesh(only,bike,true));
  const loose = store.ready(riderEntry(only,spec));
  test(key+" has separate geometry, moving front and fixed rear fork, lamps and helmet", () => {
    assert.equal(bare.key, key+"_bare");
    assert.equal(loose.key,key+"_rider");
    assert.equal(mesh.near.vertices, bare.near.vertices+loose.near.vertices);
    assert.deepEqual(saddleSeat(mesh).eye,spec.saddleEye);
    assert.equal(saddleSeat(bare),null);
    const saddle = saddleNear(mesh);
    assert.ok(saddle.near.indices > bare.near.indices && saddle.near.indices < mesh.near.indices);
    const order = saddle.near.index_bytes===2 ? new Uint16Array(saddle.buffer,saddle.near.index_at,saddle.near.indices)
      : new Uint32Array(saddle.buffer,saddle.near.index_at,saddle.near.indices);
    const vertices = new DataView(mesh.buffer);
    const onSaddle = new DataView(saddle.buffer);
    let sleeves = 0;
    for (const i of order) if (vertices.getUint8(i*36+26)===8) {
      assert.ok(vertices.getUint8(i*36+27)>0);
      assert.equal(onSaddle.getUint8(i*36+26),0);
      sleeves++;
    }
    assert.ok(sleeves);
    for (const asset of [mesh,bare,saddle,loose]) checkNear(asset,asset.buffer,0);
    for (const asset of [mesh,bare]) {
      assert.deepEqual(meshLamps(asset).map(x=>[x.kind,x.p[1]]),[[0,0],[1,0]]);
      let last = asset.near.indices;
      for (const level of [0,1]) {
        const data = meshTemplate(asset,level);
        assert.ok(data.length/11<last && data.every(Number.isFinite));
        last = data.length/11;
        const lights = new Set();
        for (let i=10; i<data.length; i+=11) lights.add(data[i]);
        for (const lamp of (moto ? [2,3,4] : [2,3])) assert.ok(lights.has(lamp));
      }
    }
    const layout = variantLayout(variant);
    around(mesh.parts[1].pivot[0]-mesh.parts[3].pivot[0],length_m*(layout.axleFront-layout.axleRear));
    let hands = 0, front = 0, back = 0;
    for (let i=0; i<mesh.near.vertices; i++) {
      const at = i*NEAR_STRIDE, node = vertices.getUint8(at+26), weight = vertices.getUint8(at+27);
      if (node===1) { assert.equal(weight,255); front++; }
      if (node===3) { assert.equal(weight,0); back++; }
      if (i>=bare.near.vertices && node===0) { assert.equal(weight,255); hands++; }
      if (i<bare.near.vertices) assert.notEqual(node,8);
      if (Math.hypot(...[12,13,14].map(k=>vertices.getInt8(at+k))) < 125) assert.fail("zero surface normal");
      if (vertices.getUint8(at+28)>0) {
        assert.ok(!moto && vertices.getUint8(at+28)<pedals.count);
        assert.equal(vertices.getUint8(at+32),255);
      }
    }
    assert.ok(hands && front && back);
    for (const steering of [-0.6,0,0.6]) for (const side of [-1,1]) {
      const { grip,steer } = spec;
      const palm = partPoint(mesh.parts,0,[grip[0],side*grip[1],grip[2]],0,steering,steer,1);
      const wrist = spec.rider.pose(1,steering)[side<0 ? "wrist_r" : "wrist_l"];
      around(length(sub(palm,wrist)),Math.hypot(0.058,0.025));
      near(partPoint(mesh.parts,1,mesh.parts[1].pivot,1.3,steering,steer,1),mesh.parts[1].pivot);
    }
  });

  test(key+" follows the outgoing rider from the moving seat to every recorded core joint", () => {
    // Reuse the 15 recorded joints with each outfit. Changing the display selector does not resimulate an accident.
    const isolated = { entries:only, ready:entry=>store.ready(entry) };
    const agent = { ...released, handover:{ prior:bike, alpha:0 } };
    const asset = bodyAsset(isolated,agent,[]);
    assert.equal(asset,loose);
    const k = bike.length_m/length_m, turn = 0.29, roll = 0.94;
    const memory = new Map([[bike.id,{rolled:roll*k,steer:turn}]]);
    const seated = figureState(asset,agent,isolated,new Map(),null,memory);
    const pose = spec.rider.pose(roll,turn);
    asset.joints.forEach(({name},i) => near(seated[i].p,add(bike.position_m,turnVector(
      attitude(bike.yaw_rad,bike.pitch_rad,bike.roll_rad),scale(pose[name],k)))));
    for (const alpha of [0,0.25,0.5,0.75,1]) {
      agent.handover.alpha = alpha;
      const state = figureState(asset,agent,isolated,new Map(),null,memory);
      assert.ok(state.every(row=>[...row.p,...row.q,...row.U].every(Number.isFinite)));
      if (alpha===1) asset.joints.forEach(({name},i) => near(state[i].p,agent.joints.find(j=>j.name===name).position_m));
    }
    assert.ok(landing.length);
    for (const frame of [agent.joints,...landing.flatMap(pair=>[namedJoints(pair.a),namedJoints(pair.b)])]) {
      const state = bodyState(asset,frame);
      const matrices = stateMatrices(asset,state,[0,0,0],new Float64Array(state.length*12));
      for (const [i,{name,bind,tip}] of asset.joints.entries()) {
        near(at(matrices,i,bind),frame.find(j=>j.name===name).position_m);
        if (tip!==undefined) near(at(matrices,i,asset.joints[tip].bind),state[tip].p);
      }
    }
  });
}

test("left traffic keeps the rider, a bicycle body on the ground stops pedalling and steering", () => {
  const asset = store.ready(machines.find(s=>s.pedals)), nearLevel = new NearLevel(null,null,null,null);
  const bike = { id:"cycle", type:"bicycle", position_m:[0,0,0], length_m:asset.size_m[0] };
  const entry = { asset, model:{ upload(){} }, agents:[bike] };
  const draw = () => nearLevel.upload(()=>{},[entry]);
  nearLevel.leftTraffic = true;
  draw();
  assert.equal(entry.parts[2],0);
  Object.assign(bike,{position_m:[1.1,0,0],yaw_rad:0.35});
  draw();
  assert.ok(entry.parts[0] && entry.parts[1]);
  const parts = entry.parts.slice(), palette = entry.joints.slice();
  Object.assign(bike,{position_m:[1.6,0,0],bike_body:true,yaw_rad:0.54});
  draw();
  assert.deepEqual(entry.parts,parts);
  assert.deepEqual(entry.joints,palette);
});
