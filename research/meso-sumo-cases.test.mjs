import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { parseMapXml } from "./map-xml.mjs";
import { signalHeld } from "./meso-case.mjs";
import { locateReference, locateSumo } from "./meso-references.mjs";
import { readSumoMesoCase, runSumoArm, sumoSignalLinks } from "./meso-sumo-cases.mjs";

const checkout = locateReference("sumo_meso_cases");
const sumo = locateSumo();
const workRoot = mkdtempSync(join(tmpdir(), "meso-sumo-"));
after(() => rmSync(workRoot, { recursive: true, force: true }));

// Skips with the locator's message when the checkout (and, for runs, SUMO) is missing (spec §8.6).
function needs(t, { run = false } = {}) {
  const missing = [checkout.missing, run ? sumo.missing : undefined].filter(Boolean);
  if (missing.length) t.skip(missing.join("; "));
  return missing.length === 0;
}
const arm = (scenario, name, options = {}) => runSumoArm({ checkoutDir: checkout.dir, scenario, arm: name, workRoot, sumoBin: sumo.bin, ...options });
const xml = (path) => parseMapXml(readFileSync(path, "utf8"));
const STEP_S = 0.25; // scenario cfgs: <step-length value="0.25"/>

test("case 1 counts one passenger lane per edge", (t) => {
  if (!needs(t)) return;
  const meso = readSumoMesoCase(checkout.dir, "scenario1");
  assert.equal(meso.id, "e-m1-case1");
  assert.ok(meso.sections.length > 0);
  for (const section of meso.sections) assert.equal(section.lanes, 1, section.id);
  assert.equal(meso.sections.find((s) => s.id === "2526").length_m, 110.6);
  assert.equal(meso.source.green_origin, "half-open");
});

test("case 1 has 2,320 trips on two routes", (t) => {
  if (!needs(t)) return;
  const meso = readSumoMesoCase(checkout.dir, "scenario1");
  assert.equal(meso.routes.length, 2);
  const sizes = meso.routes.map((route) => meso.demand.trips.filter((trip) => trip.route_id === route.id).length);
  assert.deepEqual(sizes, [1450, 870]); // counted from corridor.rou.xml on 2026-11-24
  assert.equal(meso.duration_s, 10800);
  assert.deepEqual(meso.measurement, { bin_s: 60, aggregate_s: 300 });
});

test("case 2 is a 2-2-2-1 lane drop with 2,500 vehicles", (t) => {
  if (!needs(t)) return;
  const meso = readSumoMesoCase(checkout.dir, "scenario2");
  assert.equal(meso.id, "e-m1-case2");
  assert.deepEqual(meso.sections.map((s) => s.lanes), [2, 2, 2, 1]);
  assert.deepEqual(meso.sections.map((s) => s.length_m), [111, 30, 105, 46]); // spec §4.4
  assert.equal(meso.demand.trips.length, 2 * (50 + 100 + 150 + 200 + 250 + 100 + 100 + 100 + 50 + 50 + 50 + 50));
  assert.deepEqual(meso.signals, []);
  assert.equal(meso.sections[0].fd.capacity_veh_per_s_lane, 1 / 1.22);
});

test("signal schedule matches SUMO's TLS states", (t) => {
  if (!needs(t, { run: true })) return;
  const meso = readSumoMesoCase(checkout.dir, "scenario1");
  const links = sumoSignalLinks(checkout.dir, "scenario1");
  const run = arm("scenario1", "sumo-micro", { end_s: 120, extraAdditional: { "junction-tls.add.xml": '<additional>\n  <timedEvent type="SaveTLSStates" dest="junction-tls.xml"/>\n</additional>\n' } });
  const states = new Map();
  for (const row of xml(join(run.workDir, "junction-tls.xml")).children) {
    if (row.name === "tlsState") states.set(`${row.attributes.id}@${row.attributes.time}`, row.attributes.state);
  }
  assert.ok(meso.signals.length > 0);
  let compared = 0;
  for (const signal of meso.signals) {
    const approach = links[signal.section_id];
    assert.ok(approach.length > 0, signal.section_id);
    for (let step = 0; step * STEP_S < 120; step++) {
      const time = (step * STEP_S).toFixed(2);
      for (const { tl, link_index } of approach) {
        const state = states.get(`${tl}@${time}`);
        assert.ok(state, `${tl} at ${time}`);
        const green = state[link_index] === "G" || state[link_index] === "g";
        assert.equal(!signalHeld(signal, Math.round((step * STEP_S) / meso.dt_s), meso.dt_s), green, `${signal.section_id} at ${time}`);
        compared++;
      }
    }
  }
  assert.ok(compared >= 7 * 480);
});

test("flow expansion matches SUMO's desired departures", (t) => {
  if (!needs(t, { run: true })) return;
  const meso = readSumoMesoCase(checkout.dir, "scenario2");
  const expanded = new Map(meso.demand.trips.map((trip) => [trip.id, trip.request_s]));
  const run = arm("scenario2", "sumo-meso", { end_s: 600 });
  assert.ok(run.trips.length > 100);
  for (const trip of run.trips) {
    assert.ok(expanded.has(trip.id), trip.id);
    assert.ok(Math.abs(trip.request_s - expanded.get(trip.id)) <= 1e-6, `${trip.id}: ${trip.request_s} vs ${expanded.get(trip.id)}`);
  }
});

test("SUMO density is normalised by passenger lanes", (t) => {
  if (!needs(t, { run: true })) return;
  const run = arm("scenario1", "sumo-meso");
  assert.equal(run.series.bin_s, 60);
  let differs = 0;
  for (const interval of xml(join(run.workDir, "junction-edgedata-60.xml")).children) {
    if (interval.name !== "interval") continue;
    const bin = Math.round(Number(interval.attributes.begin) / 60);
    for (const edge of interval.children) {
      const series = run.series.sections[edge.attributes.id];
      if (!series) continue;
      const raw = edge.attributes.density === undefined ? 0 : Number(edge.attributes.density);
      assert.equal(series.density_veh_per_km_lane[bin], raw, `${edge.attributes.id} bin ${bin}`);
      assert.equal(series.exits[bin], edge.attributes.left === undefined ? 0 : Number(edge.attributes.left));
      if (raw > 0 && Number(edge.attributes.laneDensity) !== raw) differs++;
    }
  }
  assert.ok(differs > 0, "laneDensity (all lanes) differs from the per-passenger-lane density");
  assert.deepEqual(run.command.slice(1, 3), ["-c", "corridor_meso.sumocfg"]);
  const cfg = xml(join(checkout.dir, "scenario1", "corridor_meso.sumocfg"));
  const seed = cfg.children.find((c) => c.name === "random_number").children.find((c) => c.name === "seed").attributes.value;
  assert.equal(run.seed, Number(seed));
});

test("a SUMO run leaves the checkout untouched", (t) => {
  if (!needs(t, { run: true })) return;
  arm("scenario2", "sumo-meso-ltm", { end_s: 300 });
  const status = spawnSync("git", ["-C", checkout.dir, "status", "--porcelain", "--ignored"], { encoding: "utf8" });
  assert.equal(status.status, 0);
  assert.equal(status.stdout, "");
});
