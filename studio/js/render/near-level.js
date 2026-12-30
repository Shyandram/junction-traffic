// The frame's near-level instances (mesh-v2.js): one instanced draw per asset however many agents use it. Wheel roll, steering
// and the walk cycle come from the ground each agent covered.
import { figureState, roadUnder, stateMatrices } from "./body-pose.js";
import { liningBelow } from "./dash.js";
import { OWN_CABIN_FLAG, cabinBounds, liningFrom, ownHidden } from "./driver-eye.js";
import { gaitCycle, meshLamps, walkedDistance } from "./mesh-assets.js";
import { Mesh2Model, clipPose, detachedWheelMask, mirrorNear, partMask, poseFromPositions, raiseArms, segmentTargets, skinMatrices, vehicleMotion } from "./mesh-v2.js";

export class NearLevel {
  // `walked` (id -> ground covered) is the renderer's own, so that a walking figure keeps its step when its level changes.
  constructor(gl, locations, lampGlow, shareInstances, walked = new Map(), assets = null) {
    this.assets = assets;      // the mesh store, to find the scooter a thrown rider sat on
    this.country = null;
    this.gl = gl;
    this.locations = locations;
    this.lampGlow = lampGlow;
    this.shareInstances = shareInstances;
    this.models = new Map();   // asset key -> { asset, model, agents, data, parts, joints }
    this.motion = new Map();   // vehicle id -> ground covered and steering
    this.walked = walked;
    this.count = 0;
    // The seated driver is built into the left seat: where traffic keeps left a mesh that may be mirrored is (rhd), and the
    // others show no driver.
    this.leftTraffic = false;
    this.ego = null;           // the id of the vehicle the first-person view looks from
  }

  entry(asset) {
    let entry = this.models.get(asset.key);
    if (!entry) {
      const model = new Mesh2Model(this.gl, asset, this.locations);
      model.cabin = [...cabinBounds(asset), ...liningBelow(asset)];
      model.liningFrom = liningFrom(asset);
      const glow = asset.joints ? null : this.shareInstances.call(model, this.lampGlow(meshLamps(asset)));
      this.models.set(asset.key, entry = { asset, model, glow, agents: [], data: null, parts: null, joints: null });
    }
    return entry;
  }

  begin() {
    for (const entry of this.models.values()) entry.agents.length = 0;
    this.count = 0;
  }

  add(asset, agent) {
    this.entry(this.leftTraffic && asset.rhd ? (asset.mirrored ??= mirrorNear(asset)) : asset).agents.push(agent);
    this.count++;
  }

  // Takes vehicles out again once their shadow is drawn (a camera fixed to one of them does not see it).
  remove(ids, write) {
    const left = [...this.models.values()].filter(entry => entry.agents.some(agent => ids.includes(agent.id)));
    for (const entry of left) {
      const before = entry.agents.length;
      entry.agents = entry.agents.filter(agent => !ids.includes(agent.id));
      this.count += entry.agents.length - before;
    }
    this.upload(write, left);
  }

  // How far a vehicle's wheels have rolled, in the model's own metres (so that a scaled wheel rolls without slipping), and steer.
  turnWheels(asset, agent) {
    const axle = name => asset.parts.find(part => part.name === name)?.pivot[0] ?? 0;
    const scale = agent.length_m / asset.size_m[0];
    const { rolled, steer } = vehicleMotion(this.motion, agent, (axle("wheel_fl") - axle("wheel_rl")) * scale);
    return { rolled: rolled / scale, steer: agent.type === "trailer" ? 0 : steer };
  }

  // `write(data, index, agent)` fills the ordinary 16 instance floats.
  upload(write, entries = this.models.values()) {
    for (const entry of entries) {
      const { asset, model, agents } = entry, count = agents.length, joints = asset.joints?.length ?? 0;
      const bones = joints || asset.pedals?.count || 0;
      if (count && (!entry.data || entry.data.length < count * 16)) {
        entry.data = new Float32Array(count * 2 * 16);
        entry.parts = new Float32Array(count * 2 * 4);
        entry.joints = bones ? new Float32Array(count * 2 * bones * 12) : null;
      }
      for (let i = 0; i < count; i++) {
        let agent = agents[i];
        let rolled = 0, steer = 0, floor = null;
        // Whole bodies from the core (articulated-v1): the joints say where every part is, so the box is the model's own, unturned.
        const figure = joints && agent.joints ? figureState(asset, agent, this.assets, this.walked, this.country, this.motion) : null;
        if (figure) {
          const [length_m, width_m, height_m] = asset.size_m;
          const road = roadUnder(agent);
          floor = road === null ? null : road - figure[0].p[2];
          agent = { ...agent, position_m: figure[0].p, yaw_rad: 0, pitch_rad: 0, roll_rad: 0, body_bounds_m: undefined, length_m, width_m, height_m };
        }
        const struck = !figure && joints && agent.segments?.length ? segmentTargets(asset.joints, agent.segments, agent.position_m, agent.yaw_rad ?? 0) : null;
        if (struck) {
          // The segments say where every part is, so the box is upright and scaled to the body's own lengths.
          const [length_m, width_m, height_m] = asset.size_m.map(value => value * struck.scale);
          agent = { ...agent, length_m, width_m, height_m, pitch_rad: 0, roll_rad: 0 };
        }
        write(entry.data, i, agent);
        // The flags lane marks the vehicle looked from, whose cabin the eye is in (gl.js).
        if (this.ego != null && asset.kind === "vehicle" && (agent.id === this.ego || agent.id === `${this.ego}:tractor`)) entry.data[i * 16 + 11] += OWN_CABIN_FLAG;
        if (figure) {
          stateMatrices(asset, figure, agent.position_m, entry.joints, i * joints * 12);
        } else if (struck) {
          skinMatrices(asset.joints, poseFromPositions(asset.joints, struck.targets, clipPose(asset, "idle", 0)), entry.joints, i * joints * 12);
        } else if (joints) {
          const covered = walkedDistance(this.walked, agent);
          const speed = agent.speed ?? Math.hypot(...(agent.velocity_mps ?? [0, 0]));
          let pose = speed > 0.15 && asset.stride_m > 0 ? clipPose(asset, "walk", gaitCycle(asset, agent, covered)) : clipPose(asset, "idle", 0);
          if (agent.arms) pose = raiseArms(asset.joints, pose, agent.arms);
          skinMatrices(asset.joints, pose, entry.joints, i * joints * 12);
        } else {
          // A motorcycle whose rider came off slides and tumbles: its wheels and bar stay as they were, nothing computed turns them.
          if (!agent.bike_body) ({ rolled, steer } = this.turnWheels(asset, agent));
          else if (this.motion.has(agent.id)) {
            ({ rolled, steer } = this.motion.get(agent.id));
            rolled /= agent.length_m / asset.size_m[0];
          }
          asset.pedals?.write(rolled, entry.joints, i * bones * 12);
        }
        // Nobody sits at the wheel of a vehicle left standing at the roadside.
        const own = ownHidden(agent, this.ego);
        const hidden = agent.roadside_stop_kind || this.leftTraffic && asset.kind === "vehicle" && !asset.rhd && !asset.rightHand ? [...(own ?? []), "driver"] : own;
        // A body's skin is thicker than the core's contact spheres: what would be under the road is pressed flat on it (mesh-v2.js).
        entry.parts.set([floor ?? rolled, floor === null ? steer : 1, partMask(asset.parts, hidden, detachedWheelMask(agent)), partMask(asset.parts, agent.dark_parts)], i * 4);
      }
      model.upload(entry.data, entry.parts, count, entry.joints);
    }
  }

  // `glassFar(asset)`: the distance per metre of drawn length at which that asset leaves the near level; its windows are opaque by then.
  draw(uniforms, range, glassFar = null) {
    for (const { asset, model } of this.models.values()) {
      if (uniforms.uGlassFar && glassFar) this.gl.uniform1f(uniforms.uGlassFar, glassFar(asset));
      model.draw(uniforms, range);
    }
  }

  drawGlow() { for (const { glow } of this.models.values()) glow?.draw(); }

  dispose() {
    for (const { model } of this.models.values()) model.dispose();
    this.models.clear();
  }
}
