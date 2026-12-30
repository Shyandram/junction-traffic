// Compiled mesh assets (.jmsh), written by native/scene (junction_scene_assets) and drawn with the ordinary agent shader.
//
// File: "JMSH", u32 header length, JSON header, binary. All little-endian, sections 4-byte aligned, offsets from the start of the
// binary. Per level of detail: `frames` blocks of vertices (u16 x 3 position over [min, max], i8 x 3 normal, one spare byte), then
// one block of colours (u8 x 3 sRGB, u8 part), then u16 indices. Frames share colours and indices: a pedestrian's walk cycle plus
// a standing pose (last frame). Working frame: metres, x forward, y left, z up, ground at 0.
// Version 2 adds a near level with textures, moving parts and a skeleton (mesh-v2.js); its far levels are the version 1 ones.
import { builtInVehicle, fleet } from "./fleet/catalogue.js";
import { LIBRARY_COUNTRY } from "../countries/index.js";
import { checkNear, decodeImages } from "./mesh-v2.js";

const MAGIC = 0x48534d4a;

export function parseMeshAsset(buffer) {
  const view = new DataView(buffer);
  if (buffer.byteLength < 8 || view.getUint32(0, true) !== MAGIC) throw new Error("not a JMSH mesh asset");
  const start = 8 + view.getUint32(4, true);
  if (start > buffer.byteLength) throw new Error("JMSH: truncated header");
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, start - 8)));
  if (head.version !== 1 && head.version !== 2) throw new Error(`JMSH: unsupported version ${head.version}`);
  const three = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
  const count = value => Number.isInteger(value) && value >= 0;
  if (!three(head.size_m) || !head.size_m.every(value => value > 0)) throw new Error("JMSH: bad size");
  // Checked here, before drawing: an error inside the render loop would stop the picture.
  if (!three(head.min) || !three(head.max) || !(head.frames >= 1) || !count(head.frames) || !(head.lods?.length >= 2)) throw new Error("JMSH: incomplete header");
  for (const lod of head.lods) {
    if (![lod.vertices, lod.indices, lod.frames_at, lod.colours_at, lod.indices_at].every(count)) throw new Error("JMSH: incomplete header");
    const ends = [lod.frames_at + lod.vertices * 10 * head.frames, lod.colours_at + lod.vertices * 4, lod.indices_at + lod.indices * 2];
    if (Math.max(...ends) > buffer.byteLength - start) throw new Error("JMSH: truncated data");
    const indices = new DataView(buffer, start + lod.indices_at, lod.indices * 2);
    for (let i = 0; i < lod.indices; i++) if (indices.getUint16(i * 2, true) >= lod.vertices) throw new Error("JMSH: index outside the vertices");
  }
  if (head.version === 1) return { ...head, near: undefined, buffer, start };
  checkNear(head, buffer, start);
  return { ...head, buffer, start, clipData: {} };
}

// One frame of one level as the renderer's 11-float template in the unit box: positions are divided by size_m, so mirrors and
// handlebars reach past ±0.5 while the body keeps the simulated width.
export function meshTemplate(asset, level = 0, frame = 0) {
  if (asset.templates) return asset.templates[level];
  const lod = asset.lods[level];
  const { buffer, start, min, max, size_m: size } = asset;
  const vertices = new DataView(buffer, start + lod.frames_at + frame * lod.vertices * 10, lod.vertices * 10);
  const colours = new Uint8Array(buffer, start + lod.colours_at, lod.vertices * 4);
  const indices = new DataView(buffer, start + lod.indices_at, lod.indices * 2);
  const out = new Float32Array(lod.indices * 11);
  for (let i = 0; i < lod.indices; i++) {
    const v = indices.getUint16(i * 2, true);
    const o = i * 11;
    for (let axis = 0; axis < 3; axis++) {
      out[o + axis] = (min[axis] + vertices.getUint16(v * 10 + axis * 2, true) / 65535 * (max[axis] - min[axis])) / size[axis];
      // The shader divides template normals by the instance size.
      out[o + 3 + axis] = vertices.getInt8(v * 10 + 6 + axis) / 127 * size[axis];
      out[o + 6 + axis] = colours[v * 4 + axis] / 255;
    }
    out[o + 9] = 1;
    out[o + 10] = colours[v * 4 + 3];
  }
  return out;
}

// Lamp anchors for the glow sprites, one per side: [{ p, kind }] with kind 0 head, 1 tail/brake.
export function meshLamps(asset) {
  const template = meshTemplate(asset, 0, 0);
  // Studio two-wheelers have a single central housing. A broad tail lens can straddle both
  // sides of the usual grouping radius, so use its centre once, even when it is very wide.
  const central = asset.kind === "scooter" && asset.templates;
  // Templates use unit-box coordinates. Keep the glow two centimetres beyond the lens at nominal size.
  const offset = 0.02 / asset.size_m[0];
  const lamps = [];
  for (const [part, kind] of [[3, 0], [2, 1]]) {
    for (const side of central ? [0] : [-1, 1]) {
      const sum = [0, 0, 0];
      let count = 0;
      for (let o = 0; o < template.length; o += 11) {
        if (template[o + 10] !== part || side && Math.sign(template[o + 1] || 1) !== side) continue;
        // Some meshes use the same white lens code at both ends. A rear lens must not
        // shift the forward glow away from the headlamp or create one on its own.
        if (part === 3 && template[o] < 0) continue;
        for (let axis = 0; axis < 3; axis++) sum[axis] += template[o + axis];
        count++;
      }
      if (count) lamps.push({ p: sum.map((value, axis) => central && axis === 1 ? 0 : value / count + (axis ? 0 : kind ? -offset : offset)), kind });
    }
  }
  // A single central lamp (scooters) shows up as two halves.
  return lamps.filter((lamp, i) => !lamps.slice(0, i).some(other => other.kind === lamp.kind && Math.abs(other.p[1] - lamp.p[1]) < 0.2));
}

export const hash = text => { let value = 2166136261; for (const c of String(text)) value = Math.imul(value ^ c.codePointAt(0), 16777619); return value >>> 0; };

// Which mesh stands for an agent, picked from the index alone so that nothing has to be loaded to decide. An index entry is
// { key, kind, size_m, draws, fit?, countries?, weight?, bare? }: `draws` lists what it may stand for, each a library variant id or, for an agent
// without a variant (real-place runs name a class and a size only), the class. A vehicle is never scaled by more than `fit` to the
// simulated length; `countries` limits a model to places where that vehicle exists. The pick among the fitting ones is display
// only and stable per id; `weight` (default 1) is how often an entry is picked against the others, so that the common vehicle
// of a place is the common one in the picture. `bare` names the entry without a rider (default <key>_bare).
// A scene with no country has no local vehicle to get wrong, and a library variant there was drawn from the Taiwanese
// composition (library/data/composition.js), so it is drawn as the Taiwanese one; a class-only agent says nothing of the kind.
// A core response vehicle (response_role, no variant) is drawn as that service where the place has a mesh for it.
// Null: the ordinary template draws the agent.
export const DEFAULT_FIT = 0.06;
// Walkers are numbered in the order they appear, so those standing together have neighbouring numbers: stepping through the
// choices by an irrational fraction of the number keeps neighbours apart (a hash repeats by chance, four alike in a row).
const spread = (id, step) => { const n = /(\d+)$/.exec(id); return n ? Number(n[1]) * step % 1 : hash(`${id}:${step}`) % 1000 / 1000; };
// Upper garments [assumption: muted street colours]; null keeps the model's own.
const CLOTHES = [null, "#2f4a75", "#8d9096", "#d9d6cd", "#a8433d", "#b58a35", "#5d6b45", "#2f7474", "#6e3650", "#86aacb", "#b9a283", "#35373c"];
const RESPONDERS = { police: "car.police", ambulance: "car.ambulance", fire_engine: "heavy_vehicle.fire_engine", tow_truck: "heavy_vehicle.tow_truck" };
// Older cached indexes can still name these retired third-party vehicles.
const retired = new Set(["tractor_daf", "ambulance_tw"]);
const activeMesh = entry => !retired.has(entry.key) && !retired.has(entry.mesh) && !retired.has(entry.extra);
export function pickMesh(entries, agent, riderless = false, country = null) {
  if (!entries || agent.external || agent.objectKind) return null;
  const where = country ?? (agent.variant ? LIBRARY_COUNTRY : null);
  const fitting = selector => {
    const all = entries.filter(entry => activeMesh(entry) && entry.draws?.includes(selector) && (!entry.countries || entry.countries.includes(where)) &&
      (!entry.replaces || country) && (entry.kind === "pedestrian" || Math.abs(entry.size_m[0] / agent.length_m - 1) <= (entry.fit ?? DEFAULT_FIT)));
    // `replaces`: a country's own dress of a mesh (its number plates) stands in for the plain one there.
    return all.filter(entry => !all.some(other => other.replaces === entry.key));
  };
  let fits = agent.variant ? [] : fitting(RESPONDERS[agent.response_role]);
  if (!fits.length) fits = fitting(agent.variant ?? agent.type);
  if (!fits.length) return null;
  let at = (fits[0].kind === "pedestrian" ? spread(agent.id, 0.6180339887) : hash(agent.id) % 1000 / 1000) * fits.reduce((sum, entry) => sum + (entry.weight ?? 1), 0);
  const pick = fits.find(entry => (at -= entry.weight ?? 1) < 0) ?? fits.at(-1);
  if (!riderless || agent.type !== "motorcycle" && agent.type !== "bicycle") return pick;
  const key = pick.bare ?? `${pick.key}_bare`;
  const bare = entries.find(entry => entry.key === key);
  if (bare || !pick.mesh) return bare ?? null;
  // A kit can use the base cycle's empty frame. Keep the battery and hub motor after the rider leaves.
  const base = entries.find(entry => entry.key === pick.mesh);
  const empty = base && entries.find(entry => entry.key === (base.bare ?? base.key + "_bare"));
  return empty ? { ...pick, key, mesh: empty.key, size_m: empty.size_m, draws: [] } : null;
}

// A failed file (including just the plate or kit of a derived model) must not leave a hole in
// the street. Use the same selection for the camera, mirrors, parked vehicles and crash bodies.
// Do not replace an intact file when an unrelated model failed, or change a pick during loading.
export function selectedMesh(store, agent, riderless = false, country = null) {
  const pick = pickMesh(store.entries, agent, riderless, country);
  if (!store.fallback) return pick;
  if (!pick) return riderless ? pickMesh(store.fallback, agent, true, country) : null;
  if (!store.failed.size) return pick;
  const bad = entry => entry && [entry.key, entry.mesh, entry.extra].some(key => store.failed.has(key));
  const other = pick.kind === "scooter" && pickMesh(store.entries, agent, !riderless, country);
  const seat = riderless ? other : pick;
  const rider = seat?.kind === "scooter" && store.entries.find(entry => entry.seats?.includes(seat.key));
  if (!bad(pick) && !bad(other) && !bad(rider)) return pick;
  const replacement = pickMesh(store.fallback, agent, riderless, country);
  return replacement ?? (bad(pick) ? null : pick);
}

// An articulated vehicle as its two halves { tractor, trailer }, each an agent of its own to pick a mesh for and to draw: the
// record's articulation when it has one, else the simulated length with the tractor's nose at its front, the trailer's tail at
// its back, and the two overlapping at the coupling. Null for other vehicles and for a drawbar (full) trailer.
export const TRACTOR_M = 6.0, TRAILER_M = 13.6, COUPLED_M = 16.5;
export function rigidPair(agent) {
  if (agent.external || agent.objectKind || agent.segments?.length) return null;
  let parts = agent.articulation;
  if (!parts) {
    const selector = agent.variant ?? agent.type;
    if (selector !== "articulated_vehicle" && selector !== "articulated_vehicle.semi_trailer") return null;
    const scale = agent.length_m / COUPLED_M, yaw = agent.yaw_rad ?? 0, [x, y, z] = agent.position_m;
    const place = (offset, length) => ({ position_m: [x + Math.cos(yaw) * offset * scale, y + Math.sin(yaw) * offset * scale, z], length_m: length * scale, yaw_rad: yaw });
    parts = { tractor: place((COUPLED_M - TRACTOR_M) / 2, TRACTOR_M), trailer: place((TRAILER_M - COUPLED_M) / 2, TRAILER_M) };
  }
  // The segments have independent motion and mesh choices, but share the vehicle's flasher.
  return ["tractor", "trailer"].map(name => ({ ...agent, ...parts[name], id: `${agent.id}:${name}`, lampSourceId: agent.id, type: name, variant: undefined,
    articulation: undefined }));
}

// The meshes of an index, each fetched the first time a scene needs it. A file that is missing or damaged costs its own kind only:
// the built-in template goes on drawing those agents.
export class MeshStore {
  constructor(entries, load, fallback = null) {
    this.fallback = fallback;
    this.failed = new Set();
    this.entries = entries.filter(activeMesh);
    this.load = load;
    this.assets = new Map();
    this.pending = new Map();
    this.settled = new Set();
  }

  // Asked for and still on its way: the renderer then waits with the agent instead of showing a stand-in shape.
  awaited(entry) {
    if (entry?.mesh) return this.parts(entry).some(part => this.awaited(part));
    return Boolean(entry) && this.pending.has(entry.key) && !this.settled.has(entry.key);
  }

  // A derived entry { mesh, extra } is another entry's mesh with a part of its own drawn over it (a light bar, a livery),
  // so that the two share their bytes.
  parts(entry) { return [entry.mesh, entry.extra].map(key => this.entries.find(other => other.key === key)); }

  // The loaded asset of an index entry, or null while it is on its way (or could not be had).
  ready(entry) {
    if (!entry || !activeMesh(entry)) return null;
    const asset = this.assets.get(entry.key);
    if (asset) return asset;
    if (entry.mesh) {
      const parts = this.parts(entry);
      if (parts.some(part => !part)) { this.failed.add(entry.key); return null; }
      const [mesh, extra] = parts.map(part => this.ready(part));
      if (!mesh || !extra) return null;
      // The same key: drawn in one batch with the plain mesh, in the entry's own paint if it has one (a livery).
      const both = { ...mesh, extra: entry.trueSize ? { ...extra, trueSize: true } : extra, paint: entry.paint, trueSize: entry.trueSize };
      this.assets.set(entry.key, both);
      return both;
    }
    if (!this.pending.has(entry.key)) {
      // `rhd`: a mesh whose sides may be swapped for traffic on the left (mirrorNear).
      this.pending.set(entry.key, Promise.resolve().then(() => this.load(entry.key)).then(loaded => { if (entry.rhd) loaded.rhd = true; if (entry.rightHand) loaded.rightHand = true; this.assets.set(entry.key, loaded); return loaded; })
        .catch(error => { this.failed.add(entry.key); console.warn(`Mesh ${entry.key} unavailable, using the built-in model:`, error); return null; })
        .finally(() => this.settled.add(entry.key)));
    }
    return null;
  }

  // Loads every entry `wanted` accepts and waits (tests and tools).
  async loadAll(wanted = () => true) {
    for (const entry of this.entries.filter(wanted)) this.ready(entry);
    await Promise.all(this.pending.values());
    return this.entries.map(entry => this.ready(entry)).filter(Boolean);
  }
}

// Ground covered per figure since it was first drawn, kept in `walked` (id -> { x, y, distance }). A jump (replay scrubbed) adds nothing.
export function walkedDistance(walked, agent) {
  const [x, y] = agent.position_m, last = walked.get(agent.id);
  const step = last ? Math.hypot(x - last.x, y - last.y) : 0;
  const distance = (last?.distance ?? 0) + (step < 2 ? step : 0);
  walked.set(agent.id, { x, y, distance });
  return distance;
}

// Walk cycles behind a figure that has covered `distance`: a person scaled to the agent's height takes a stride scaled with
// them. Every level of detail takes its phase from here.
export function gaitCycle(asset, agent, distance) {
  const height = asset.kind === "pedestrian" && agent.height_m > 0 ? agent.height_m : asset.size_m?.[2];
  const scale = height > 0 ? height / asset.size_m[2] : 1;
  return distance / (asset.stride_m * scale);
}

// Frame of a walking figure from the ground it covered, so that feet do not slide; the last frame is the standing pose.
export function walkFrame(asset, agent, distance) {
  if (asset.frames < 2) return 0;
  const speed = agent.speed ?? Math.hypot(...(agent.velocity_mps ?? [0, 0]));
  if (!(speed > 0.15) || !(asset.stride_m > 0)) return asset.frames - 1;
  const cycle = gaitCycle(asset, agent, distance);
  return Math.floor((cycle - Math.floor(cycle)) * (asset.frames - 1)) % (asset.frames - 1);
}

// The box the mesh is drawn in. A person is scaled to the agent's height; a vehicle uniformly to the simulated length, so that its
// proportions stay those of the real one (pickMesh keeps that scale within a few percent).
export function meshBox(asset, agent) {
  // `trueSize`: a type whose simulated length has no source is drawn at the size it was built to.
  const scale = asset.kind === "pedestrian" ? (agent.height_m > 0 ? agent.height_m / asset.size_m[2] : 1) : asset.trueSize ? 1 : agent.length_m / asset.size_m[0];
  const box = { length_m: asset.size_m[0] * scale, width_m: asset.size_m[1] * scale, height_m: asset.size_m[2] * scale };
  // A townsperson's upper garment takes a colour of their own (gl.js); uniforms keep theirs.
  const cloth = asset.key?.startsWith("person_") ? CLOTHES[Math.floor(spread(agent.id ?? "", 0.4142135624) * CLOTHES.length)] : null;
  return asset.paint ? { ...box, paint: asset.paint } : cloth ? { ...box, cloth } : box;
}

// The store of the meshes listed in <base>/index.json, or null when the folder is absent (public export, static site): the caller
// then keeps drawing the built-in templates. Only the index is read here.
export async function loadMeshAssets(base = "assets/meshes", fetcher = globalThis.fetch) {
  try {
    const index = await fetcher(`${base}/index.json`);
    if (!index.ok) return null;
    const { assets } = await index.json();
    const valid = assets.filter(entry => /^[a-z0-9_]+$/.test(entry?.key) && Array.isArray(entry.draws) && entry.size_m?.length === 3);
    return new MeshStore(valid, async key => {
      const response = await fetcher(`${base}/${key}.jmsh`);
      if (!response.ok) throw new Error(`mesh ${key}: HTTP ${response.status}`);
      return decodeImages(parseMeshAsset(await response.arrayBuffer()));
    });
  } catch (error) {
    console.warn("Mesh assets unavailable, using the built-in models:", error);
    return null;
  }
}


// File assets retain their selectors and remain available alongside the models built here. The
// browser can still draw the generated fleet when serving a static copy without the optional index.
export async function loadStudioMeshes(base, fetcher) {
  const files = await loadMeshAssets(base, fetcher);
  const reserved = new Set(fleet.map(spec => spec.key));
  const entries = [...(files?.entries ?? []).filter(entry => !reserved.has(entry.key)), ...fleet];
  return new MeshStore(entries, key => builtInVehicle(key) ?? files.load(key), fleet);
}
