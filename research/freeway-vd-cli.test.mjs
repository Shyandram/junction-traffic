import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { CorridorWorld } from "./corridor-world.mjs";
import { frameMessage, initialFrame, sceneMessage } from "./world-stream.mjs";

const config = {
  start_at: "2025-03-17T08:00:00+08:00", timestamp_at: "start", minutes: 1,
  detectors: [{ id: "main", role: "mainline", field_detector_id: "VD-1", field_link_id: "east",
    lanes: [{ id: "outside", field_lane_id: 0, lane_id: "main-lane", line_m: [[100, -2, 0], [100, 2, 0]], direction_xy: [1, 0] }] }],
};

const inventoryXml = `<VDList xmlns="http://traffic.transportdata.tw/standard/traffic/schema/">
  <VDs><VD><VDID>VD-1</VDID><DetectionLinks>
    <DetectionLink><LinkID>west</LinkID><RoadDirection>W</RoadDirection><LaneNum>1</LaneNum></DetectionLink>
    <DetectionLink><LinkID>east</LinkID><RoadDirection>E</RoadDirection><LaneNum>1</LaneNum></DetectionLink>
  </DetectionLinks></VD></VDs></VDList>`;

function fieldLink(linkId, count, speed, occupancy) {
  return `<LinkFlow><LinkID>${linkId}</LinkID><Lanes><Lane>
    <LaneID>0</LaneID><Speed>${speed}</Speed><Occupancy>${occupancy}</Occupancy>
    <Vehicles><Vehicle><VehicleType>S</VehicleType><Volume>${count}</Volume></Vehicle></Vehicles>
  </Lane></Lanes></LinkFlow>`;
}

const snapshotXml = `<VDLiveList xmlns="http://traffic.transportdata.tw/standard/traffic/schema/">
  <UpdateInterval>60</UpdateInterval><VDLives><VDLive><VDID>VD-1</VDID><LinkFlows>
    ${fieldLink("west", 99, 90, 70)}
    ${fieldLink("east", 3, 40, 8)}
  </LinkFlows><Status>0</Status><DataCollectTime>2025-03-17T00:00:00Z</DataCollectTime></VDLive></VDLives>
</VDLiveList>`;

function simulatedStream() {
  const scene = {
    manifest: { schema_version: "0.1", scenario_id: "vd-case", site_id: "vd-site", coordinate_frame: { axes: "ENU" },
      step_ns: 500_000_000, duration_ticks: 120, closed_loop: { model: "lane-following-v1" } },
    map: { topology_version: "connected-3d-v1", movements: [], signal_groups: [], stop_lines: [],
      lanes: [{ id: "main-lane", centerline_m: [[0, 0, 0], [500, 0, 0]], allowed_types: ["car", "motorcycle"], successors: [] }] },
    arrivals: [{ id: "car", type: "car", tick: 1 }, { id: "scooter", type: "motorcycle", tick: 40 }].map(arrival =>
      ({ ...arrival, start_lane_id: "main-lane", end_lane_id: "main-lane", desired_mps: 10 })),
  };
  const world = new CorridorWorld();
  const frames = [sceneMessage(scene), initialFrame(world.reset(scene))];
  do frames.push(frameMessage(world.step())); while (!frames.at(-1).done);
  return frames.map(frame => JSON.stringify(frame)).join("\n") + "\n";
}

function runCli(args, input) {
  const cli = join(import.meta.dirname, "freeway-vd-cli.mjs");
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", input });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("CLI pairs one archived field minute with real CorridorWorld detector passages", async t => {
  // Outside the repository: research/ is in the provenance hash (studio/lab/provenance.mjs SOURCE_SCOPE), and a temp file
  // that vanishes while another test's server hashes that tree fails it.
  const temp = await mkdtemp(join(tmpdir(), "freeway-vd-cli-"));
  const snapshots = join(temp, "snapshots");
  const configPath = join(temp, "study.json");
  const inventoryPath = join(temp, "VD.xml");
  const snapshotPath = join(snapshots, "VDLive_20250317_0800.xml");
  t.after(async () => {
    for (const path of [configPath, inventoryPath, snapshotPath]) {
      await unlink(path).catch(error => { if (error.code !== "ENOENT") throw error; });
    }
    for (const path of [snapshots, temp]) {
      await rmdir(path).catch(error => { if (error.code !== "ENOENT") throw error; });
    }
  });
  await mkdir(snapshots);
  await Promise.all([
    writeFile(configPath, JSON.stringify(config)), writeFile(inventoryPath, inventoryXml), writeFile(snapshotPath, snapshotXml),
  ]);

  const args = [configPath, inventoryPath, snapshots];
  const observed = runCli(args);
  assert.equal(observed.field.bins[0].label_utc, "2025-03-17T00:00:00.000Z");
  const [totals] = observed.field.totals;
  assert.equal(totals.measured_volume, 3);
  assert.equal(totals.weighted_speed_kph, 40);
  assert.equal(totals.mean_occupancy_pct, 8);

  const paired = runCli([...args, "--compare-stream"], simulatedStream());
  assert.deepEqual(paired.field, observed.field);
  const { metrics } = paired.comparison.detectors[0].lanes[0];
  assert.deepEqual(metrics.volume, { paired: 1, field_only: 0, sim_only: 0, neither: 0, mae: 1, rmse: 1, bias: -1 });
  assert.equal(metrics.speed_kph.paired, 1);
  assert.equal(metrics.speed_kph.bias, -4);
  assert.equal(metrics.occupancy_pct.paired, 0);
  assert.equal(metrics.occupancy_pct.field_only, 1);
});
