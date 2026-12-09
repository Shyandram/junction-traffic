import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createLaneNetwork, requireValid } from "./road-map.mjs";
import { prepareGreenDischarge } from "./yingcai-green-discharge.mjs";
import { createYingcaiPcuLedger } from "./yingcai-pcu-ledger.mjs";
import { loadYingcaiInputs, runYingcai } from "./yingcai-turn-demand.mjs";

const FLEET_SOURCE = new URL("./fixtures/place-taichung-yingcai/corridor-class-counts.json", import.meta.url);
const STATIONS = ["tai12-1", "tai12-2"];
export const YINGCAI_FLEET_CASES = ["all-car", ...STATIONS];
const DIRECTIONS = [["a-", "westbound"], ["c-", "eastbound"]];
const HOUR = 36_000;
const sum = values => values.reduce((total, value) => total + value, 0);

export async function loadCorridorClassCounts() {
  const contents = (await readFile(FLEET_SOURCE, "utf8")).replaceAll("\r\n", "\n");
  const document = JSON.parse(contents);
  requireValid(document.count_unit === "vehicles/day" && document.observation_date === "2025-11-03" &&
    document.pcu_factors.motorcycle * 2 === 1 && document.pcu_factors.light_vehicle === 1, "Unexpected Tai12 vehicle conversion");
  for (const station of STATIONS) {
    for (const [, direction] of DIRECTIONS) {
      const row = document.stations[station][direction];
      const entries = Object.entries(document.pcu_factors);
      requireValid(entries.every(([type]) => Number.isSafeInteger(row[type]) && row[type] >= 0) && row.motorcycle > 0 && row.light_vehicle > 0 &&
        sum(entries.map(([type]) => row[type])) === row.vehicles &&
        Math.round(sum(entries.map(([type, factor]) => row[type] * factor))) === row.reported_pcu,
      `Vehicle totals do not reconcile for ${station} ${direction}`);
    }
  }
  return { ...document, fixture_sha256: createHash("sha256").update(contents).digest("hex") };
}

function motorcyclePairs(requests, eligible, pairs) {
  const byRoute = new Map();
  for (const request of requests) {
    if (!eligible(request)) continue;
    const key = request.route_lane_ids.join(">");
    if (!byRoute.has(key)) byRoute.set(key, []);
    byRoute.get(key).push(request);
  }
  const available = sum([...byRoute.values()].map(route => route.length));
  requireValid(pairs <= available, "Requested motorcycle mix exceeds eligible C01 PCU");
  const groups = [...byRoute].map(([key, route]) => {
    const numerator = pairs * route.length;
    return { key, route, quota: Math.floor(numerator / available), remainder: numerator % available };
  }).sort((a, b) => b.remainder - a.remainder || (a.key < b.key ? -1 : Number(a.key > b.key)));
  const remainder = pairs - sum(groups.map(row => row.quota));
  const replacements = new Map();
  for (const [rank, { route, quota: base }] of groups.entries()) {
    const count = route.length, quota = base + Number(rank < remainder);
    for (const [i, request] of route.entries()) {
      if (Math.floor((i + 1) * quota / count) === Math.floor(i * quota / count)) continue;
      const before = request.tick - (route[i - 1]?.tick ?? 1), after = (route[i + 1]?.tick ?? HOUR - 1) - request.tick;
      const offset = Math.floor(Math.min(before, after) / 4);
      replacements.set(request.id, [-offset, offset].map((delta, index) => ({ ...request,
        id: `${request.id}-m${index + 1}`, type: "motorcycle", tick: request.tick + delta })));
    }
  }
  requireValid(replacements.size === pairs, "C01 motorcycle allocation failed to preserve PCU");
  return replacements;
}

export function prepareMixedYingcai(data, fleet, period, study, selection) {
  requireValid(YINGCAI_FLEET_CASES.includes(study), `Unknown C01 fleet case: ${study}`);
  const input = prepareGreenDischarge(data, period, "geometric-clearance", selection);
  if (study === "all-car") return { ...input, study };
  const { scenario } = input;
  const ways = new Map(data.osm.elements.filter(row => row.type === "way").map(row => [row.id, row]));
  for (const lane of scenario.map.lanes) {
    const fast = lane.id.includes("-fast:");
    const way = ways.get(lane.source_osm_way_id);
    requireValid(way && (way.tags.motorcycle === "no") === fast, `Unexpected motorcycle access evidence on lane ${lane.id}`);
    if (!fast) lane.allowed_types.push("motorcycle");
  }
  const network = createLaneNetwork(scenario.map);
  const eligible = arrival => network.allowsRoute(arrival.route_lane_ids, "motorcycle");
  const substitutions = new Map(), directional = {};
  const station = fleet.stations[study];
  for (const [prefix, direction] of DIRECTIONS) {
    const requests = scenario.arrivals.filter(row => row.start_lane_id.startsWith(prefix));
    const { motorcycle, light_vehicle } = station[direction];
    // Each replacement converts one 1-PCU car into two 0.5-PCU motorcycles.
    const pairs = Math.round(requests.length * motorcycle / (2 * light_vehicle + motorcycle));
    const selected = motorcyclePairs(requests, eligible, pairs);
    for (const [id, replacement] of selected) substitutions.set(id, replacement);
    directional[direction] = { survey_pcu: requests.length, cars: requests.length - pairs, motorcycles: 2 * pairs,
      proxy_motorcycle_share: motorcycle / (motorcycle + light_vehicle) };
  }
  scenario.arrivals = scenario.arrivals.flatMap(row => substitutions.get(row.id) ?? [row]);
  scenario.arrivals.sort((a, b) => a.tick - b.tick || (a.id < b.id ? -1 : Number(a.id > b.id)));
  scenario.manifest.scenario_id += `-${study}`;
  Object.assign(scenario.manifest.generation, { fleet_case: study,
    demand_proxy: "equal turn and lane-pair PCU with transferred arterial composition",
    pcu_factors: { car: 1, motorcycle: 0.5 },
    fleet_evidence: { source: fleet.url, fixture_sha256: fleet.fixture_sha256, station: station.name, observation_date: fleet.observation_date,
      station_count_unit: fleet.count_unit, directional, observed_at_yingcai: false } });
  return { ...input, study };
}

export function runMixedYingcai(input, { world } = {}) {
  const ledger = createYingcaiPcuLedger(input.period, input.scenario.arrivals);
  const result = runYingcai(input, { includeSameSection: true, ...(world ? { world } : {}),
    onVehicleEvent: (event, _movement, field) => ledger.record(event.agent_id, field) });
  return ledger.summarize({ ...result, study: input.study });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { period: { type: "string" }, station: { type: "string" }, export: { type: "string" },
    selection: { type: "string" } } });
  requireValid(!values.export || values.period && values.station, "An export needs --period and --station");
  const [data, fleet] = await Promise.all([loadYingcaiInputs(), loadCorridorClassCounts()]);
  const cases = [];
  for (const period of values.period ? [values.period] : ["am", "pm"]) {
    const variants = [];
    for (const station of values.station ? [values.station] : YINGCAI_FLEET_CASES) {
      const input = prepareMixedYingcai(data, fleet, period, station, values.selection);
      if (values.export) await writeCorridorPackage(input.scenario, values.export);
      variants.push(runMixedYingcai(input));
    }
    cases.push({ period, variants });
  }
  console.log(JSON.stringify({ cases }, null, 2));
}
