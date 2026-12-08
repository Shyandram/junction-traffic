// node port/carla/export.mjs --replay replay.jsonl [--package <dir|map.json>] --out DIR [--csv] [--name NAME]
// Writes map.xodr, trajectories.json (+ trajectories.csv with --csv), map-index.json and manifest.json for port/carla/replay.py.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";

import { buildOpenDrive } from "./opendrive-writer.mjs";
import { makeYawConformer } from "./yaw-conform.mjs";
import { extractTrajectories, readReplay, trajectoriesToCsv } from "./trajectories.mjs";
import { checkOnLanes } from "./verify.mjs";

export const APPROXIMATIONS = [
  "Lane centrelines are polylines in Junction; the default (faithful) .xodr uses straight lines and exact arcs along the polyline, and rounds each line-line kink with a tangent fillet arc (target vertex deviation 0.05 m, minimum radius FILLET_MIN_RADIUS_M, each fillet at most half of each neighbouring line). Sharp kinks can deviate more; the largest deviation is reported as map.max_fillet_deviation_m. paramPoly3 is used only in the opt-in smooth mode.",
  "Heading across polyline kinks: Junction agents take the heading of the chord they are on, so their yaw steps at a vertex, while the exported lane turns smoothly through the fillet arc. Inside a fillet, the yaw of an agent that equals one of the two joined chord headings (and that sits on that lane) is replaced by the exported lane heading (manifest.yaw_conform counts these); positions are never changed. Agents whose yaw is not a chord heading (lane change, collision) keep their yaw.",
  "Lane widths are constant per lane (width_m, else the mean boundary distance, else 3.25 m). Variable-width tapers are not exported.",
  "Parallel lanes with the same source road are merged into one road only when their centres match within 0.05 m; otherwise each lane is its own one-lane road.",
  "Junction movements become one-lane connecting roads; conflict relations, stop lines, signal groups, crosswalks and sidewalks are NOT exported (CARLA traffic lights are not driven).",
  "Fork or merge lane successors without a movement become short connecting roads; where lane end and next start coincide a 0.1 m stub is used.",
  "road rule is always RHT: lanes of each road are numbered so that id < 0 follows the reference direction; the real driving side is carried by the geometry.",
  "Vehicle poses are the replay's agent centre; CARLA places the actor origin at the blueprint's own reference, so the body may be offset by up to half a vehicle length. Vehicle size is not matched (the nearest blueprint is used).",
  "pitch (nose up positive) and roll (right side down positive) are passed through unchanged; checked in CARLA 0.9.15 on a 6 % grade and with +-8 deg of roll (README section 7). Crossfall (banking) of the road itself is not exported: only the vehicle roll in the replay is.",
];

const sha = bytes => createHash("sha256").update(bytes).digest("hex");

function loadPackageMap(path) {
  const file = statSync(path).isDirectory() ? join(path, "map.json") : path;
  const bytes = readFileSync(file);
  return { map: JSON.parse(bytes.toString("utf8")), sha256: sha(bytes), name: basename(file) };
}

export async function exportCarla({ replay, packagePath, out, csv = false, name = "junction-export" }) {
  const rep = await readReplay(replay);
  const pkg = packagePath ? loadPackageMap(packagePath) : null;
  const map = pkg ? pkg.map : rep.scene.map;
  if (!map?.lanes?.length) throw new Error("no map.lanes in the replay scene or package");
  const od = buildOpenDrive(map, { name });
  const yawConformer = makeYawConformer(od);
  const traj = extractTrajectories(rep, { conformYaw: yawConformer.conform });
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "map.xodr"), od.xml);
  const trajectories = {
    format: "junction-carla-trajectories-v1",
    frame: "xodr-enu: right-handed, x east, y north, z up, metres; yaw_rad counter-clockwise from +x (= OpenDRIVE hdg). replay.py converts to CARLA (x, -y, z, yaw_deg = -deg(yaw)).",
    columns: ["id", "x_m", "y_m", "z_m", "yaw_rad", "speed_mps", "pitch_rad", "roll_rad"],
    dt_s: traj.dt_s, actors: traj.actors, ticks: traj.ticks,
  };
  writeFileSync(join(out, "trajectories.json"), JSON.stringify(trajectories));
  if (csv) writeFileSync(join(out, "trajectories.csv"), trajectoriesToCsv(traj));
  writeFileSync(join(out, "map-index.json"), `${JSON.stringify(od.index, null, 1)}\n`);
  const check = checkOnLanes(od.xml, traj);
  const types = {};
  for (const a of Object.values(traj.actors)) types[a.type] = (types[a.type] ?? 0) + 1;
  const manifest = {
    format: "junction-carla-export-v1",
    source: { replay_file: basename(replay), replay_sha256: rep.sha256, scene_rows: rep.sceneCount, map_from: pkg ? `package:${pkg.name}` : "replay scene.map", map_sha256: pkg?.sha256 ?? sha(JSON.stringify(map)),
      scenario_id: rep.scene.manifest?.scenario_id ?? null },
    outputs: { "map.xodr": sha(od.xml), "trajectories.json": sha(readFileSync(join(out, "trajectories.json"))) },
    frame: { replay_and_xodr: "ENU right-handed (x east, y north, z up), yaw counter-clockwise from +x", carla: "left-handed Unreal: location (x, -y, z), yaw_deg = -degrees(yaw)",
      reference: "carla LibCarla/source/carla/road/Lane.cpp 'Unreal's Y axis hack' (tag 0.9.15)" },
    dt_s: traj.dt_s, ticks: traj.ticks.length, actors: Object.keys(traj.actors).length, actor_types: types, skipped: traj.skipped,
    map: od.summary, lane_fit: check, yaw_conform: yawConformer.stats(), notes: od.notes.slice(0, 50), notes_total: od.notes.length, approximations: APPROXIMATIONS,
    verification: "the exporter was checked in CARLA 0.9.15 on synthetic scenes (port/carla/README.md section 7); this particular export was checked with our own code only (lane_fit above)",
  };
  writeFileSync(join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { replay: { type: "string" }, package: { type: "string" }, out: { type: "string" }, csv: { type: "boolean" }, name: { type: "string" } } });
    if (!values.replay || !values.out) throw new Error("usage: node port/carla/export.mjs --replay replay.jsonl [--package dir|map.json] --out DIR [--csv] [--name NAME]");
    const m = await exportCarla({ replay: values.replay, packagePath: values.package, out: values.out, csv: values.csv, name: values.name });
    console.log(JSON.stringify({ out: values.out, map: m.map, ticks: m.ticks, actors: m.actors, lane_fit: m.lane_fit }, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
