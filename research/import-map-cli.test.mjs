import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, rmdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";

const xodr = `<OpenDRIVE><header revMajor="1" revMinor="8"/>
  <road id="solo" length="20" junction="-1">
    <planView><geometry s="0" x="0" y="0" hdg="0" length="20"><line/></geometry></planView>
    <lanes><laneSection s="0"><center><lane id="0" type="none"/></center><right><lane id="-1" type="driving">
      <width sOffset="0" a="3" b="0" c="0" d="0"/>
    </lane></right></laneSection></lanes>
  </road></OpenDRIVE>`;

const lanelet = `<osm version="0.6">
  <node id="1" lat="25.00001" lon="121"><tag k="ele" v="2"/></node>
  <node id="2" lat="25.00001" lon="121.0003"><tag k="ele" v="2"/></node>
  <node id="3" lat="24.99998" lon="121"><tag k="ele" v="2"/></node>
  <node id="4" lat="24.99998" lon="121.0003"><tag k="ele" v="2"/></node>
  <way id="10"><nd ref="1"/><nd ref="2"/><tag k="type" v="line_thin"/><tag k="subtype" v="solid"/></way>
  <way id="11"><nd ref="3"/><nd ref="4"/><tag k="type" v="line_thin"/><tag k="subtype" v="solid"/></way>
  <relation id="100"><member type="way" ref="10" role="left"/><member type="way" ref="11" role="right"/>
    <tag k="type" v="lanelet"/><tag k="subtype" v="road"/><tag k="location" v="urban"/>
  </relation>
</osm>`;

function run(args) {
  return spawnSync(process.execPath, ["research/import-map-cli.mjs", ...args], { encoding: "utf8" });
}

async function files(t, values) {
  const dir = await mkdtemp(join(process.cwd(), ".junction-import-test-"));
  t.after(async () => {
    for (const file of await readdir(dir)) await unlink(join(dir, file));
    await rmdir(dir);
  });
  for (const [name, value] of Object.entries(values)) await writeFile(join(dir, name), value);
  return dir;
}

test("both source files output maps the normal offline corridor CLI can run", async t => {
  const base = await files(t, { "road.xodr": xodr, "road.osm": lanelet });
  for (const [format, file, options] of [["opendrive", "road.xodr", []],
    ["lanelet2", "road.osm", ["--origin", "25,121,0"]]]) {
    const imported = run([format, join(base, file), ...options]);
    assert.equal(imported.status, 0, imported.stderr);
    const map = JSON.parse(imported.stdout);
    assert.equal(map.topology_version, "connected-3d-v1");
    assert.equal(map.lanes.length, 1);
    assert.match(map.import_metadata.source_sha256, /^[0-9a-f]{64}$/);
    if (format === "lanelet2") {
      assert.deepEqual(map.coordinate_frame.origin, { lat: 25, lon: 121, elevation_m: 0 });
      assert.equal(map.lanes[0].id, "100");
    }
    const manifest = { schema_version: "0.1", scenario_id: "import-test", site_id: "fixture",
      coordinate_frame: map.coordinate_frame ?? { axes: "ENU" }, map: "map.json", duration_ticks: 160, step_ns: 100_000_000,
      closed_loop: { model: "lane-following-v1", demand: "arrivals.json" } };
    const [lane] = map.lanes;
    await writeFile(join(base, manifest.map), imported.stdout);
    await writeFile(join(base, manifest.closed_loop.demand), JSON.stringify([
      { id: "vehicle", type: "car", desired_mps: 6, tick: 1, start_lane_id: lane.id, end_lane_id: lane.id },
    ]));
    const manifestFile = join(base, "manifest.json");
    await writeFile(manifestFile, JSON.stringify(manifest));
    const result = spawnSync(process.execPath, ["research/corridor-cli.mjs", manifestFile], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const [header, ...frames] = result.stdout.trim().split(/\r?\n/).map(JSON.parse);
    assert.deepEqual(header.map, map);
    assert(frames.some(frame => frame.events.some(event => event.type === "despawn" && event.agent_id === "vehicle")));
    assert.equal(frames.at(-1).end_reason, "duration_reached");
  }
});

test("reports unresolved signals without making the imported map runnable", async t => {
  const source = xodr.replace("</road>", '<signals><signal id="light" s="18" t="-2" orientation="+" dynamic="yes" type="100"/></signals></road>');
  const base = await files(t, { "signal.xodr": source, "bad.osm": Buffer.from([0x80]) });
  const reported = run(["opendrive", join(base, "signal.xodr"), "--report"]);
  assert.equal(reported.status, 0, reported.stderr);
  const { map, diagnostics } = JSON.parse(reported.stdout);
  assert(diagnostics.some(issue => issue.severity === "blocking"));
  assert.equal(map.import_metadata.controls_resolved, false);
  const manifest = { schema_version: "0.1", scenario_id: "unresolved", site_id: "fixture", coordinate_frame: { axes: "ENU" },
    map: "map.json", duration_ticks: 30, step_ns: 100_000_000, closed_loop: { model: "lane-following-v1", demand: "arrivals.json" } };
  await writeFile(join(base, "map.json"), JSON.stringify(map));
  await writeFile(join(base, "arrivals.json"), "[]");
  await writeFile(join(base, "manifest.json"), JSON.stringify(manifest));
  const compiled = await loadCorridorScenario(join(base, "manifest.json"));
  assert.throws(() => new CorridorWorld().reset(compiled), /unresolved traffic controls/i);

  const invalid = run(["lanelet2", join(base, "bad.osm")]);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /valid UTF-8/i);
  assert.equal(invalid.stdout, "");
});
