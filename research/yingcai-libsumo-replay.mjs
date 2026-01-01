import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { parseNet } from "../cosim/sumo-net.mjs";
import { requireValid } from "./road-map.mjs";
import { writeLibsumoTraceReplay } from "./sumo-native-replay.mjs";
import { loadCorridorClassCounts, prepareMixedYingcai } from "./yingcai-mixed-traffic.mjs";
import { buildSumoInputs, runSumoCase } from "./yingcai-sumo.mjs";
import { loadYingcaiInputs } from "./yingcai-turn-demand.mjs";

const SIGNAL_STATES = new Map([["r", "red"], ["y", "yellow"], ["g", "permissive_green"], ["G", "green"]]);
function laneLocations(net, model) {
  const locations = new Map([...model.edges.values()].map(({ id, lane }) => [`${id}_0`, { lane_id: lane.id, start_m: 0 }]));
  for (const link of model.links) {
    let internal = net.connections.find(row => row.from === link.from && row.to === link.to)?.via;
    requireValid(internal, `Missing SUMO connector: ${link.id}`);
    let start_m = 0;
    while (internal) {
      const lane = net.lanes.get(internal);
      requireValid(lane?.internal && !locations.has(internal), `Unknown or shared SUMO connector: ${internal}`);
      locations.set(internal, { movement_id: link.id, start_m });
      start_m += lane.length;
      const next = net.connections.find(row => row.from === lane.edge && row.fromLane === lane.index && row.to === link.to);
      requireValid(next, `Unknown SUMO connector continuation: ${internal}`);
      internal = next.via;
    }
  }
  return locations;
}

export async function writeYingcaiLibsumoReplay(input, folder, stride, report) {
  const model = buildSumoInputs(input);
  const netXml = await readFile(join(folder, "network.net.xml"), "utf8");
  const locations = laneLocations(parseNet(netXml), model);
  const signalLinks = Map.groupBy(model.links, link => link.signalGroup);
  function signalSnapshot(row) {
    requireValid(row.tls.length === model.links.length, `Invalid libsumo signal width at tick ${row.tick}`);
    const signals = {};
    for (const [id, links] of signalLinks) {
      const mode = row.tls[links[0].index];
      requireValid(SIGNAL_STATES.has(mode) && links.every(link => row.tls[link.index] === mode), `Inconsistent SUMO signal: ${id}`);
      signals[id] = { state: SIGNAL_STATES.get(mode), source: "libsumo" };
    }
    return signals;
  }
  const requested = report.requested_vehicles ?? report.requested_pcu;
  return writeLibsumoTraceReplay({ scenario: input.scenario, folder, stride, vehicles: model.vehicles, locations, signalSnapshot,
    totals: { departed: requested - report.waiting_to_enter_at_end, arrived: report.completed_trips,
      active: report.active_at_end, collisions: report.collisions } });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { native: { type: "string" }, netconvert: { type: "string" },
    out: { type: "string" }, period: { type: "string", default: "am" }, station: { type: "string", default: "tai12-1" },
    "sample-stride": { type: "string", default: "5" } } });
  const stride = Number(values["sample-stride"]);
  requireValid(values.native && values.out && Number.isSafeInteger(stride) && stride > 0 && stride < 2147483647,
    "Expected --native EXECUTABLE --out NEW_DIRECTORY and an optional positive --sample-stride");
  const exe = process.platform === "win32" ? "netconvert.exe" : "netconvert";
  const netconvert = values.netconvert ? resolve(values.netconvert) : process.env.SUMO_HOME ? join(process.env.SUMO_HOME, "bin", exe) : exe;
  const [data, fleet] = await Promise.all([loadYingcaiInputs(), loadCorridorClassCounts()]);
  const input = prepareMixedYingcai(data, fleet, values.period, values.station);
  const folder = resolve(values.out);
  const report = await runSumoCase(input, folder, { netconvert, native: { executable: resolve(values.native), stride } });
  const playback = await writeYingcaiLibsumoReplay(input, folder, stride, report);
  await writeFile(join(folder, "native-report.json"), JSON.stringify(playback, null, 2) + "\n");
  console.log(JSON.stringify(playback, null, 2));
}
