// Render synthetic Studio frames on the test server. Only --impact runs an in-memory collision.
// node scripts/g11-fleet-review.mjs OUT [--people] [key ...]   VIEWS is comma separated.
// node scripts/g11-fleet-review.mjs OUT --impact
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { launch } from "./demo-cdp.mjs";
import { fleet } from "../studio/js/render/fleet/catalogue.js";

const [out, ...keys] = process.argv.slice(2);
if (!out) throw new Error("give a directory for the pictures");
const people = keys[0] === "--people";
const impact = keys[0] === "--impact";
if (impact && (keys.length > 1 || process.env.VIEWS)) throw new Error("use --impact alone");
if (people) keys.shift();
const catalogue = people ? JSON.parse(await readFile(new URL("../studio/assets/meshes/index.json", import.meta.url), "utf8"))
  .assets.filter(asset => asset.kind === "pedestrian" && asset.draws.includes("pedestrian")) : fleet;
const pictures = keys.length ? keys : catalogue.filter(m => m.draws.length).map(model => model.key);
const views = (process.env.VIEWS ?? (people ? "stand,walk,struck,fallen" : "nose,rear,seat,night,far")).split(",");
await mkdir(out, { recursive: true });
const page = await launch({ cameraOnly: true, width: 960, height: 540 });
try {
  await page.send("Page.navigate", { url: page.base + "/camera.html" });
  await page.until(() => page.evaluate(() => !!globalThis.cameraPage), "camera page", 60000);
  const read = async name => (await readFile(new URL("../studio/js/sources/"+name+".fixture.jsonl",import.meta.url),"utf8"))
    .trim().split("\n").map(row => JSON.parse(row));
  const frames = (await read("core-bodies")).filter(r => r.type === "frame").map(r => r.observation);
  const positions = await read("core-bodies-between");
  const flight = frames.findLast(o => o.riders?.length), person = frames.findLast(o => o.ragdolls?.length);
  const ground = positions.find(row => row.name.startsWith("moto")), fallen = positions.find(row => row.name.startsWith("ped"));
  await page.evaluate(async (flight, ground, person, fallen) => {
    const { adaptCoreFrame, namedJoints } = await import("/js/sources/core-frame-adapter.js");
    const { Renderer } = await import("/js/render/renderer.js");
    const { cockpitOf, quadCorners } = await import("/js/render/cockpit.js");
    const { blinkOn } = await import("/js/sources/vehicle-lights.js");
    const { loadStudioMeshes, pickMesh, rigidPair } = await import("/js/render/mesh-assets.js");
    const { fleet } = await import("/js/render/fleet/catalogue.js");
    const canvas = document.createElement("canvas");
    Object.assign(canvas.style, { width: "960px", height: "540px" });
    document.body.append(canvas);
    const r = new Renderer(canvas);
    r.setQuality("high");
    r.setTier("detailed");
    if (!r.setRealism(true)) throw new Error(r.realismError);
    const store = await loadStudioMeshes();
    r.setMeshAssets(store);
    // Confirm the actual GPU batch for each opaque distance level. Loading a mesh alone
    // does not tell us whether the ordinary template or a proxy was drawn in its place.
    let batches = [];
    const drawGroups = r.drawAgentGroups.bind(r);
    r.drawAgentGroups = (groups, uniforms) => {
      batches = [...groups].filter(([, list]) => list.length).map(([model]) => model);
      return drawGroups(groups, uniforms);
    };
    const coordinate_frame = { axes: "ENU", origin: { lat: 25.006, lon: 121.312, elevation_m: 0 }, projection: "WGS84-ECEF-ENU-local-layout-height" };
    const map = { topology_version: "1", coordinate_frame, import_metadata: { driving_side: "right" },
      lanes: [-1, 0, 1].map(i => ({ id: "lane" + i, width_m: 3.6, centerline_m: [[-100, i * 3.6, 0], [200, i * 3.6, 0]] })),
      movements: [], signal_groups: [], stop_lines: [] };
    r.setScene({ type: "scene", protocol_version: 1, manifest: { schema_version: "0.1", scenario_id: "fleet",
      site_id: "fleet", coordinate_frame, step_ns: 1e8, duration_ticks: 5 }, map }, { showGuides: false });
    const pause = () => new Promise(done => setTimeout(done, 20));
    const until = Date.now()+60000;
    while (["idle", "loading"].includes(r.surfaces.state)) {
      if (Date.now()>until) throw new Error("road surfaces timed out");
      await pause();
    }
    // Capture synchronously, before yielding back to the browser. With the default
    // WebGL context its back buffer can be cleared as soon as the frame is presented.
    const capture = () => {
      const pixels = new Uint8Array(canvas.width * 4);
      r.gl.readPixels(0, Math.floor(canvas.height/2), canvas.width, 1, r.gl.RGBA, r.gl.UNSIGNED_BYTE, pixels);
      if (r.gl.getError() || !pixels.some((v,i) => i%4 !== 3 && v !== pixels[i%4])) throw new Error("blank WebGL capture");
      return canvas.toDataURL("image/png").split(",")[1];
    };
    // Use the same pedestrian id across gait and injury views. The two joint samples are
    // separate recorded fixtures, not successive frames of the same event.
    globalThis.people = async (key, angle) => {
      r.country = "TW";
      r.leftTraffic = false;
      const asset = store.entries.find(e => e.kind === "pedestrian" && e.key === key);
      if (!asset) throw new Error("no pedestrian " + key);
      const [length_m,width_m,height_m] = asset.size_m;
      const standing = { type:"pedestrian", valid:true, length_m, width_m, height_m, position_m:[0,0,0],
        yaw_rad:0, velocity_mps:[angle === "walk" ? 1.3 : 0,0,0] };
      for (let i = 0; ; i++) {
        if (i === 5000) throw new Error("unreachable " + key);
        standing.id = "walker-" + i;
        if (pickMesh(store.entries, standing, false, r.country)?.key === key) break;
      }
      r.meshFor(standing);
      await Promise.all(store.pending.values());
      const mesh = r.meshFor(standing);
      if (mesh?.key !== key || !(mesh.stride_m > 0)) throw new Error("unloaded pedestrian " + key);
      const struck = angle === "struck", down = angle === "fallen";
      let agent = standing;
      if (struck || down) {
        const body = adaptCoreFrame(person, { ragdolls:person.ragdolls }).find(a => a.joints);
        agent = { ...body, id:standing.id };
        if (down) {
          const joints = namedJoints(fallen.a);
          agent = { ...agent, position_m:joints[0].position_m, joints, ragdoll:undefined, ground_z_m:fallen.road_m };
        }
        if (agent.joints.length !== 15) throw new Error("incomplete joint row " + key);
      }
      const target = agent.joints ? [0,1,2].map(axis => {
        const points = agent.joints.map(j => j.position_m[axis]);
        return (Math.min(...points) + Math.max(...points))/2;
      }) : [0,0,height_m*0.49];
      Object.assign(r.camera, { mode:"orbit", target, yaw:1.05, pitch:down ? 0.86 : 0.16,
        distance:down || struck ? 3.1 : 2.98, held:null });
      r.walked.set(standing.id, { x:0, y:0, distance: angle === "walk" ? mesh.stride_m * 0.24 : 0 });
      r.render({ agents:[agent], colorMode:"natural", timeNs:2e8, timeOfDay:10, signals:{}, showShadows:true, layers:{} });
      const seen = [...r.near.models.values()].filter(row => row.agents.length).map(row => row.asset.key);
      if (r.stats.awaited || r.gl.getError() || !seen.includes(key)) throw new Error("pedestrian frame failed " + key + " " + seen);
      return { id:agent.id, seen, joints:agent.joints?.length ?? 0, sample:struck ? person.tick : down ? fallen.name : null,
        png:capture() };
    };
    // Select the actual car and its released wheel, without changing their recorded positions.
    // The fourth view omits the truck to expose the wheel well hidden at first contact.
    globalThis.impact = async ({ agents: rows, timeNs }, release, cutaway) => {
      const { detachedWheelMask } = await import("/js/render/mesh-v2.js");
      r.country = "TW";
      r.leftTraffic = false;
      const agents = rows.filter(a => !cutaway || a.id === "car" || a.objectId === release.object_id)
        .map(a => a.type === "truck" ? { ...a, type: "heavy_vehicle" } : a);
      const car = agents.find(a => a.id === "car"), detached = timeNs >= 1e9 * release.time_s;
      const loose = agents.filter(a => a.objectId === release.object_id);
      if ((detachedWheelMask(car) & 1) !== +detached || loose.length !== +detached) throw new Error("inconsistent wheel");
      for (const a of agents) r.meshFor(a);
      await Promise.all(store.pending.values());
      const choice = r.meshFor(car);
      if (!choice) throw new Error("missing car model");
      const [x, y] = car.position_m;
      const hub = loose[0]?.wheel_motion?.center_m ?? loose[0]?.position_m;
      const target = cutaway ? [x + 0.68, y + 0.32, 0.6] : [hub ? (x+hub[0])/2 : x+0.6, hub ? (y+hub[1])/2 : y+0.8, 0.8];
      const span = hub ? Math.hypot(x - hub[0], y - hub[1]) : 0;
      Object.assign(r.camera, { mode:"orbit", target, held:null, yaw:cutaway ? car.yaw_rad+1.05 : 0.32,
        pitch:cutaway ? 0.22 : 0.64, distance:cutaway ? 5.95 : Math.max(9.5, 2*span) });
      r.render({ agents, colorMode:"natural", timeNs, timeOfDay:10, signals:{}, showShadows:true, layers:{} });
      const seen = [...r.near.models.values()].filter(row => row.agents.length).map(row => row.asset.key);
      if (!seen.includes(choice.key) || r.stats.awaited || r.gl.getError()) throw new Error("incomplete impact view " + seen);
      return { id:car.id, timeNs, seen, choice:choice.key, wheelMask:detachedWheelMask(car), position_m:car.position_m,
        release_s:release.time_s, looseId:loose[0]?.id, hub_m:hub, damage:car.damage, cutaway,
        png:capture() };
    };
    globalThis.picture = async (key, angle) => {
      const spec = fleet.find(m => m.key === key);
      const [selector] = spec.draws;
      const crash = angle === "flight" || angle === "ground", bare = angle === "bare" || crash;
      if ((bare || angle === "turn") && !spec.ridden || crash && !spec.moto) return null;
      const mirrors = angle === "mirror", far = angle === "far", middle = angle === "middle";
      // Scooters have a single 90 px switch from near to far in the current renderer.
      if (middle && spec.kind === "scooter") return null;
      if (mirrors && !spec.cockpit) return null;
      const pair = ["tractor", "trailer"].includes(selector), seat = angle === "seat" || mirrors;
      if (seat && !spec.cockpit && !spec.saddleEye) return null;
      const release = angle === "release";
      if (release && (pair || !spec.axles)) return null;
      const [length_m, width_m, height_m] = pair ? [16.5, 2.55, 3.6] : spec.size_m;
      const type = pair ? "articulated_vehicle" : selector.split(".")[0];
      const variant = selector.includes(".") ? selector : undefined;
      const country = spec.countries?.[0] ?? (spec.family ? null : "TW");
      r.country = country;
      r.leftTraffic = country === "GB" || country === "JP";
      const agent = { type, variant, rider_separated: bare, valid: true, length_m, width_m, height_m, position_m: [0, 0, 0], yaw_rad: 0,
        velocity_mps: [0, 0, 0], brake: angle === "night", beacon: spec.patrol ? (country === "TW" ? "police" : country === "JP" ? "red" : "blue") : /ambulance|fire_engine/.test(selector) ? (country === "GB" ? "blue" : "red") : null };
      for (let i = 0; ; i++) {
        if (i === 5000) throw new Error(key + " never picked");
        agent.id = "fleet-" + i;
        const parts = rigidPair(agent) ?? [agent];
        if (parts.some(p => pickMesh(store.entries, p, false, country)?.key === key)) break;
      }
      for (const p of rigidPair(agent) ?? [agent]) r.meshFor(p);
      await Promise.all(store.pending.values());
      const choice = (rigidPair(agent) ?? [agent]).map(p => r.meshFor(p, bare)?.key);
      const wanted = key + (bare ? "_bare" : "");
      if (!choice.includes(wanted)) throw new Error("model unavailable: " + key + " " + choice);
      const cab = selector === "tractor" && !far && !middle && angle !== "rear";
      const d = cab ? 9.4 : pair ? 18.6 : spec.ridden ? 3.18 : Math.max(height_m * 2.6, length_m * 1.39);
      const target = [cab ? 5.32 : 0, 0, height_m * 0.45];
      Object.assign(r.camera, { mode: seat ? "ego" : "orbit", target, yaw: angle === "rear" ? 2.15 : angle === "side" ? Math.PI / 2 : angle === "kerb" ? (r.leftTraffic ? 1.19 : -1.19) : 0.87,
        distance: far ? length_m * 10.5 : middle ? (pair ? spec.size_m[0] : length_m) * 5.4 : d, pitch: angle === "side" ? 0.015 : 0.21, held: null });
      // Close to the left front door: square on, and along the panel.
      if (angle === "door" || angle === "seam") {
        const line = spec.family ? spec.pillar : spec.cabHeight ? spec.cabRear + (spec.light ? 0.182 : 0.496) : spec.eye?.[0] - 0.3;
        if (!Number.isFinite(line) || !Number.isFinite(spec.sill)) return null;
        Object.assign(r.camera, { target: [line + 0.22 + (cab ? 5.32 : 0), width_m / 2, spec.sill - 0.17], yaw: angle === "door" ? 1.44 : 0.47,
          distance: spec.cabHeight && !spec.light ? 2.88 : 2.21, pitch: angle === "door" ? 0.085 : 0.21 });
      }
      let agents = [agent];
      r.near.motion.clear();
      // A controlled display case, not a recorded collision. Left front corner 0 is absent,
      // the separated wheel has its own hub, and the front of the body is dented 20 cm.
      if (release) {
        const [x, track, radius, width] = spec.axles[0];
        const center_m = [x + radius, track / 2 + 1.1, radius];
        Object.assign(agent, { detached_wheel_mask: 1, damage: { crush_m: { front: 0.2 }, disabled: true } });
        agents.push({ id: "released", type: "wheel_object", length_m: 2*radius, width_m: width, height_m: 2*radius,
          valid: true, position_m: [center_m[0], center_m[1], 0], yaw_rad: 0, velocity_mps: [0, 0, 0],
          wheel_motion: { center_m, orientation_wxyz: [1, 0, 0, 0] } });
        Object.assign(r.camera, { yaw: 1.24, pitch: 0.29, distance: d * 1.07, target: [0, 0.38, height_m*0.44] });
      }
      if (angle === "turn") r.near.motion.set(agent.id, { x:0,y:0,yaw:0,rolled:1.14,steer:0.35 });
      if (crash) {
        // Preserve recorded position, rotation and joint rows. Select the requested outfit by id
        // and variant. The ground sample records the rider only, so no machine is drawn there.
        const recorded = adaptCoreFrame(flight,{ riders:flight.riders });
        const body = recorded.find(a => a.source_vehicle_id), machine = recorded.find(a => a.id === body.source_vehicle_id);
        const bike = { ...machine, id:agent.id, variant };
        const rider = { ...body,source_vehicle_id:bike.id };
        if (angle === "flight") {
          agents = [bike,rider];
          Object.assign(r.camera,{target:[bike.position_m[0]-0.75,0,0.91],yaw:1.93,distance:4.46});
        } else {
          const joints = namedJoints(ground.a);
          const p = joints[0].position_m;
          agents = [{ ...rider,position_m:p,joints,ground_z_m:ground.road_m,handover:{prior:bike,alpha:1} }];
          Object.assign(r.camera,{target:p,yaw:1.53,pitch:0.77,distance:2.65});
        }
      }
      // Drive the normal mirror pass on software WebGL only for this fixed test. Look at both
      // moving traffic and an empty parked motorcycle behind, out of sight of the main camera.
      const software = r.software;
      if (mirrors) {
        r.software = false;
        r.cockpit?.forget();
        r.mirrorState = { next: 0 };
        const behind = [-1, 0, 1].map(side => {
          const parked = side === 1;
          const [length_m, width_m, height_m] = parked ? [1.86, 0.74, 1.1] : [4.5, 1.8, 1.5];
          return { type: parked ? "motorcycle" : "car", id: "behind-" + side, parked, length_m, width_m, height_m,
            valid: true, yaw_rad: 0, velocity_mps: [0, 0, 0], position_m: [pair ? -12 : -9, side * (pair ? 3.25 : 2.18), 0] };
        });
        for (const back of behind) r.meshFor(back, back.parked);
        await Promise.all(store.pending.values());
        for (const back of behind) {
          const which = r.meshFor(back, back.parked);
          if (!which || (back.parked && !which.key.endsWith("_bare"))) throw new Error("missing rear traffic: " + key);
        }
        agents.push(...behind);
      }
      const view = { agents, selectedId: seat ? agent.id : null, colorMode: "natural", timeNs: 2e8,
        timeOfDay: angle === "night" ? 23 : 10, signals: {}, showShadows: true, layers: {} };
      if (angle === "signal" || angle === "night" || release) {
        if (!release) agent.indicator = angle === "night" ? "hazard" : "left";
        for (let i = 0; i < 10 && !blinkOn(agent.id, view.timeNs); i++) view.timeNs += 5e7;
        if (!blinkOn(agent.id, view.timeNs)) throw new Error("missing flash: " + key);
      }
      for (let i = 0; i < (mirrors ? 4 : 1); i++) r.render(view);
      r.software = software;
      const reflected = mirrors ? [...r.cockpit.pictures].filter(([, pic]) => pic.drawn).map(([side]) => side) : [];
      if (mirrors && !reflected.length) throw new Error("no visible mirrors on " + key);
      if (mirrors && spec.frontEntry) {
        const driver = r.leftTraffic ? "right" : "left";
        const glass = cockpitOf(key, r.leftTraffic).mirrors.find(m => m.side === driver);
        // These shots use an unscaled bus at the origin, facing +x.
        for (const point of quadCorners(glass.centre, glass.width, glass.height)) {
          const p = r.project(point);
          if (!p || p[0] < 0 || p[0] > 960 || p[1] < 0 || p[1] > 540) throw new Error(key+" mirror cut off at "+p);
        }
        if (!reflected.includes(driver)) throw new Error(key+" driver mirror did not refresh");
      }
      if (r.stats.awaited || r.gl.getError()) throw new Error("WebGL frame failed " + key);
      const seen = [...r.near.models.values()].filter(row => row.agents.length).map(row => row.asset.key);
      const expected = wanted + (spec.rhd && r.leftTraffic ? ":rhd" : seat && spec.ridden ? ":saddle" : "");
      if (seen.some(name => name.split(":")[0] === key && name !== expected)) throw new Error("wrong seat side: " + seen);
      if (crash && !seen.includes(key+"_rider")) throw new Error("missing separated rider: "+seen);
      if (far || middle) {
        const level = far ? "1" : "0";
        if (r.stats.proxies || !batches.some(name => name.startsWith("mesh:" + key + ":") && name.split(":").at(-2) === level)) {
          throw new Error("missing level " + level + " for " + key + " saw " + batches);
        }
      } else if (angle !== "ground" && !seen.includes(expected)) throw new Error("missing close-up: " + key+" "+seen);
      return { choice, seen, reflected, batches, timeNs: view.timeNs, id: agent.id, eye: [...r.camera.eye], png: capture() };
    };
  }, flight, ground, person, fallen);
  const record = {};
  if (impact) {
    const { sideImpact } = await import("./g11-side-impact.mjs");
    const frames = sideImpact();
    for (const sample of ["before", "detached", "cutaway", "after"]) {
      const cutaway = sample === "cutaway", frame = frames[cutaway ? "detached" : sample];
      const { png, ...info } = await page.evaluate((...args) => globalThis.impact(...args), frame, frames.release, cutaway);
      const name = "impact-" + sample;
      console.log(name, info.timeNs, info.choice, info.wheelMask, info.looseId);
      record[name] = info;
      await writeFile(join(out, name + ".png"), Buffer.from(png, "base64"));
    }
  } else for (const key of pictures) {
    assert.ok(catalogue.some(spec => spec.key === key), key);
    for (const angle of views) {
      if (!(people ? ["stand", "walk", "struck", "fallen"] : ["nose", "rear", "seat", "night", "side", "kerb", "middle", "far", "bare", "turn", "flight", "ground", "mirror", "release", "signal", "door", "seam"]).includes(angle)) throw new Error(angle);
      const found = await page.evaluate((k, a, p) => (p ? globalThis.people : globalThis.picture)(k, a), key, angle, people);
      if (!found) continue;
      const { png, ...info } = found, name = key + "-" + angle;
      console.log(name, info.id, info.seen.join(" ") || info.batches?.join(" ") || "distance");
      record[name] = info;
      await writeFile(join(out, name + ".png"), Buffer.from(png, "base64"));
    }
  }
  assert.deepEqual(page.exceptions, []);
  await writeFile(join(out, "review.json"), JSON.stringify(record, null, 2) + "\n");
} finally {
  await page.close();
}
