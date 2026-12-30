// One drive of a real place (studio/place-drive.mjs), in its own process (and process group, so that stopping it stops the core with
// it): the port's C++ episode reads the core synchronously and would hold up the Studio server.
// Messages: { id, type, ... } in, { id, result } or { id, error } out.
import { appendFileSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { drivenZones } from "../port/driven-zones.mjs";
import { NativeEpisode } from "../port/native-backend.mjs";
import { buildPlace, entriesAndExits } from "../port/place.mjs";
import { createLaneNetwork } from "../research/road-map.mjs";
import { crossingPair, describeEnds, enterable, streetEntries } from "./drive-entry.mjs";
import { violationText } from "./js/drive-pedals.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "junction-drive-"));
const record = join(work, "drive.jsonl"); // written as the drive goes, so a long one is not held in memory
let episode = null;
let seen = null; // the last observation: what a lane change may be asked for

// Entries and exits with names a driver reads (the road's name in the snapshot and the side of the place the lane's end is on), and
// which exits each entry can reach.
function ends({ spec, snapshot }) {
  const built = buildPlace(spec);
  const map = JSON.parse(built.files.find(([name]) => name === "map.json")[1]);
  const names = new Map(), wayTags = new Map();
  for (const element of JSON.parse(readFileSync(resolve(root, snapshot), "utf8")).elements ?? []) {
    if (element.type !== "way") continue;
    wayTags.set(element.id, element.tags ?? {});
    if (element.tags?.name) names.set(String(element.id), element.tags.name);
  }
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const found = entriesAndExits(map), network = createLaneNetwork(map);
  const reach = Object.fromEntries(found.entries.map(from => [from,
    found.exits.filter(to => to !== from && network.findRoute(from, to, "car"))]));
  // At a place with lights the core takes no car onto a lane shorter than itself: such a lane is not offered.
  const entries = streetEntries(found.entries.filter(id => reach[id].length && enterable(map, lanes.get(id))), lanes, wayTags);
  const usable = found.exits.filter(id => entries.some(from => reach[from].includes(id)));
  const { entry, exit } = crossingPair(map, entries, reach) ?? { entry: entries[0], exit: reach[entries[0]]?.[0] };
  // Where the driven car may change lane: the map's own zones and the ones made for it from the drawn lines.
  const zones = [...(map.lane_change_zones ?? []), ...drivenZones(map, wayTags)];
  return { ...describeEnds(map, names, { entries, exits: usable, reach }, zones), reach, entry, exit };
}

function take() {
  const frame = episode.latest;
  appendFileSync(record, `${JSON.stringify(frame)}\n`);
  return frame;
}

const handlers = {
  ends,
  start: ({ spec, level }, progress) => {
    progress([1, 2, "建立道路和車流"]);
    episode = new NativeEpisode({ backend: "cpp", cliPath: process.env.JUNCTION_DRIVE_CLI, build: buildPlace(spec), retain: false,
      ...(level === "pedals" && { actionLevel: "pedals" }),
      radiusM: 100, maxObjects: 64 });
    progress([2, 2, "讓其他車流跑到穩定，再讓你的車進場"]);
    const first = episode.reset();
    writeFileSync(record, `${JSON.stringify(episode.scene)}\n`);
    seen = first.obs;
    return { scene: episode.scene, frame: take(), obs: first.obs, place: first.place, pid: episode.pid };
  },
  // One tick, so what the panel says belongs to the frame that is drawn.
  step: ({ action }) => {
    if (!episode || episode.ended) return { frame: null, obs: null, end: { reason: episode?.endReason ?? "engine_error" } };
    // The port refuses a zone that is no longer offered (the car moved on since the page asked): say so, and drive on.
    let asked = action, gone = null;
    const zone = action?.lane_change_zone_id;
    if (zone !== undefined && !seen?.route?.lane_change_options?.some(option => option.zone_id === zone)) {
      const { lane_change_zone_id: _, ...rest } = action;
      asked = Object.keys(rest).length ? rest : null;
      gone = { zone_id: zone, status: "rejected", reason: "unavailable_zone" };
    }
    const result = episode.step(asked);
    seen = result.obs;
    const { lane_change_request: change, requested_lateral_offset_m, lateral_offset_m } = result.applied;
    // What the core says the driver broke in this tick (it brakes for none of it at the pedals level).
    const violations = result.events.map(event => event.type).filter(type => violationText(type));
    return { frame: take(), obs: result.obs, violations, applied: { lane_change_request: gone ?? change, requested_lateral_offset_m, lateral_offset_m },
      end: result.end_reason ? { reason: result.end_reason } : null };
  },
  // An ordinary protocol-1 replay: the scene line, then every frame of the drive.
  save: ({ directory, name, note }) => {
    copyFileSync(record, join(directory, name));
    writeFileSync(join(directory, name.replace(/\.jsonl$/u, ".run.json")), `${JSON.stringify(note, null, 2)}\n`);
    return { name };
  },
};

function leave() {
  episode?.close();
  rmSync(work, { recursive: true, force: true });
  process.exit(0);
}
process.on("message", ({ id, type, ...body }) => {
  if (type === "close") return leave();
  try {
    process.send({ id, result: handlers[type](body, progress => process.send({ id, progress })) });
  } catch (error) {
    console.error(`駕駛程序：${error.message}`);
    process.send({ id, error: error.message });
  }
});
process.on("disconnect", leave); // the Studio went away
