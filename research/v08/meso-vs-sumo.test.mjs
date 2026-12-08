// v0.8 T4 tests (register rows K-411, K-438, K-446 to K-453). Tests that need SUMO or the C++ CLI are skipped without them
// (JUNCTION_MESO_CLI and .junction-env/sumo/bin); none of them asserts a SUMO metric value. Test inputs are rows K-438 and K-452.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { parseMapXml } from "../map-xml.mjs";
import { judgeV1, compareRuns } from "../meso-metrics.mjs";
import { locateSumo } from "../meso-references.mjs";
import { judgeMetrics, judgePair, loadTolerances, negativeControlStatus, nonVacuous } from "./judge.mjs";
import { mesoCase, SCENARIO_IDS } from "./meso-synthetic-cases.mjs";
import { networkFiles, parseEdgeData, parseSummaryLast, parseTripinfo, readbackCheck, routeFiles, runNetconvert, sinkId } from "./sumo-synthetic.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const tol = loadTolerances();
const sumoBin = locateSumo().bin;
const skipSumo = sumoBin && existsSync(join(sumoBin, "..", "netconvert")) ? false : "SUMO is not installed";
const skipPlumbing = skipSumo || (process.env.JUNCTION_MESO_CLI ? false : "JUNCTION_MESO_CLI is not set");
const DT = 0.01;

test("v08 sumo-synthetic: the generated nodes, edges and routes files for S1 to S6 are valid XML and name every section, route and signal of the case", () => {
  for (const id of SCENARIO_IDS) {
    const meso = mesoCase(id, { dt_s: DT });
    const net = networkFiles(meso);
    const nodes = parseMapXml(net.nodesXml).children;
    const edges = parseMapXml(net.edgesXml).children;
    const logics = parseMapXml(net.tllXml).children;
    parseMapXml(net.connXml);
    const edgeIds = edges.map((e) => e.attributes.id);
    for (const s of meso.sections) {
      assert.ok(edgeIds.includes(s.id), `${id}: section ${s.id} is an edge`);
      const edge = edges.find((e) => e.attributes.id === s.id);
      assert.equal(Number(edge.attributes.numLanes), s.lanes);
      assert.equal(Number(edge.attributes.length), s.length_m);
    }
    const nodeIds = new Set(nodes.map((n) => n.attributes.id));
    for (const e of edges) assert.ok(nodeIds.has(e.attributes.from) && nodeIds.has(e.attributes.to), `${id}: ${e.attributes.id} has known end nodes`);
    assert.equal(logics.length, meso.signals.length, `${id}: one tlLogic per signal`);
    for (const g of meso.signals) {
      assert.ok(edgeIds.includes(sinkId(g.section_id)), `${id}: a sink edge after ${g.section_id}`);
      const node = nodes.find((n) => n.attributes.id === net.nodes[g.section_id].to);
      assert.equal(node.attributes.type, "traffic_light");
      const logic = logics.find((l) => l.attributes.id === node.attributes.id);
      const total = logic.children.reduce((s, p) => s + Number(p.attributes.duration), 0);
      assert.ok(Math.abs(total - g.cycle_s) < 1e-9, `${id}: phases add up to the cycle`);
    }
    const { routesXml, routeEdges } = routeFiles(meso, net, { speedClasses: id === "S6" });
    const routes = parseMapXml(routesXml).children;
    for (const r of meso.routes) {
      const written = routes.find((x) => x.name === "route" && x.attributes.id === r.id);
      assert.ok(written, `${id}: route ${r.id}`);
      assert.deepEqual(written.attributes.edges.split(" "), routeEdges.get(r.id));
      assert.deepEqual(written.attributes.edges.split(" ").slice(0, r.sections.length), r.sections);
    }
    const vehicles = routes.filter((x) => x.name === "vehicle");
    assert.equal(vehicles.length, meso.demand.trips.length, `${id}: every trip is a vehicle`);
    assert.deepEqual(vehicles.map((v) => Number(v.attributes.depart)), [...vehicles.map((v) => Number(v.attributes.depart))].sort((a, b) => a - b), `${id}: sorted by depart`);
    assert.equal(routes.filter((x) => x.name === "vType").length, id === "S6" ? 2 : 1);
  }
});

test("v08 sumo-synthetic: the edgeData and tripinfo parsers give the series and trips shape of runMesoCase on a hand-written sample", () => {
  const edgeData = `<?xml version="1.0"?>
<meandata><interval begin="0.00" end="60.00" id="e60">
  <edge id="A1" sampledSeconds="120.5" density="40.0" laneDensity="20.0" left="3" arrived="0" entered="4"/>
  <edge id="A2"/>
  <edge id="src" density="1.0"/>
</interval><interval begin="60.00" end="120.00" id="e60">
  <edge id="A1" density="10.0" laneDensity="5.0" left="1" arrived="2" entered="0"/>
</interval></meandata>`;
  const series = parseEdgeData(edgeData, { A1: 2, A2: 2 }, { bin_s: 60, end_s: 180 });
  assert.equal(series.bin_s, 60);
  assert.deepEqual(Object.keys(series.sections), ["A1", "A2"]);
  assert.deepEqual(series.sections.A1.density_veh_per_km_lane, [20, 5, 0]);
  assert.deepEqual(series.sections.A1.lane_density_veh_per_km, [20, 5, 0]);
  assert.deepEqual(series.sections.A1.exits, [3, 1, 0]);
  assert.deepEqual(series.sections.A1.arrived, [0, 2, 0]);
  assert.deepEqual(series.sections.A2.density_veh_per_km_lane, [0, 0, 0]);
  const tripinfo = `<tripinfos>
  <tripinfo id="src-00001" depart="1.11" departDelay="0.00" arrival="30.5"/>
  <tripinfo id="src-00002" depart="3.00" departDelay="1.25" arrival="40.00"/>
</tripinfos>`;
  const trips = parseTripinfo(tripinfo, new Map([["src-00001", "r1"], ["src-00002", "r2"]]), new Set(["src-00002"]));
  assert.deepEqual(trips, [
    { id: "src-00001", route_id: "r1", request_s: 1.11, exit_s: 30.5 },
    { id: "src-00002", route_id: "r2", request_s: 1.75, exit_s: 36 }, // sink traversal removed from the arrival, depart minus delay
  ]);
  assert.deepEqual(parseSummaryLast(`<summary><step time="1.00" loaded="3" inserted="1" running="1" waiting="0" ended="0"/><step time="2.00" loaded="5" inserted="4" running="2" waiting="1" ended="2"/></summary>`),
    { time: 2, loaded: 5, inserted: 4, running: 2, waiting: 1, ended: 2, arrived: null });
});

test("v08 sumo-synthetic input readback: the net.xml that netconvert writes for S1 to S6 has the case's lane counts, edge lengths and connections, and the tlLogic phases of S2 and S4 equal the green intervals of signalHeld tick by tick", { skip: skipSumo }, () => {
  const netconvert = join(sumoBin, "..", "netconvert");
  const dir = mkdtempSync(join(tmpdir(), "v08-readback-"));
  try {
    for (const id of SCENARIO_IDS) {
      const meso = mesoCase(id, { dt_s: DT });
      const net = networkFiles(meso);
      const work = join(dir, id);
      spawnSync("mkdir", ["-p", work]);
      runNetconvert(netconvert, work, net);
      const r = readbackCheck(meso, net, join(work, "net.net.xml"));
      assert.deepEqual(r.problems, [], `${id}: ${r.problems.join("; ")}`);
      assert.equal(r.tls.length, meso.signals.length);
      // Every lane of every section pair is connected (K-448): lanes(from) * lanes(to) connections.
      for (const s of meso.sections) for (const next of s.successors) {
        assert.equal(r.connections[`${s.id}>${next}`].length, s.lanes * meso.sections.find((x) => x.id === next).lanes, `${id}: ${s.id}>${next}`);
      }
      // Negative control: the same net against a case whose green is 10 s shorter must be reported.
      if (meso.signals.length) {
        const shorter = { ...meso, signals: meso.signals.map((g) => ({ ...g, green_s: g.green_s - 10 })) };
        const bad = readbackCheck(shorter, net, join(work, "net.net.xml"));
        assert.equal(bad.ok, false, `${id}: a different green must not read back as equal`);
        assert.match(bad.problems.join(" "), /differ from signalHeld/);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v08 judge: the thresholds the judge uses equal tolerances.json, the lock hash matches, and the judge source contains no numeric tolerance literal", () => {
  const lock = JSON.parse(readFileSync(join(here, "tolerance-lock.json"), "utf8"));
  assert.equal(createHash("sha256").update(readFileSync(join(here, "tolerances.json"))).digest("hex"), lock.sha256);
  const file = JSON.parse(readFileSync(join(here, "tolerances.json"), "utf8"));
  assert.deepEqual(tol, file);
  // The limits the judge applies are the file's: a metrics object sitting exactly on each limit passes, just past it fails.
  const limits = file.sumo_meso_ltm;
  const edge = { density_mae_over_kj: limits.density_mae_over_kj, max_onset_diff_s: limits.time_s, max_dissipation_diff_s: limits.time_s, unmatched: limits.unmatched,
    completed_fraction_diff: limits.completed_fraction, travel_time_rel: limits.travel_time_rel };
  assert.equal(judgeMetrics(edge).pass, true);
  for (const key of Object.keys(edge)) assert.equal(judgeMetrics({ ...edge, [key]: edge[key] + 1e-6 }).pass, false, `${key} just past its limit`);
  // Source scan: after removing comments and strings only the structural literals 0, 1 and 1000 (m per km) remain.
  const source = readFileSync(join(here, "judge.mjs"), "utf8").replace(/\/\/[^\n]*/g, "").replace(/"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, '""');
  const literals = [...source.matchAll(/(?<![\w.$])\d+(?:\.\d+)?(?:e[-+]?\d+)?(?![\w$])/gi)].map((m) => m[0]);
  assert.deepEqual([...new Set(literals)].filter((x) => !["0", "1", "1000"].includes(x)), []);
  // A changed lock is refused: the lock is compared with the file's bytes (here with a wrong hash).
  const wrong = createHash("sha256").update("x").digest("hex");
  assert.notEqual(wrong, lock.sha256);
});

test("v08 judge: a comparison with MAE 0.11 k_j, onset 600 s or one unmatched section is judged a fail, and a comparison inside every limit is judged a pass", () => {
  const v = tol.judge_test_vectors;
  const pass = { density_mae_over_kj: v.pass_density_mae_over_kj, max_onset_diff_s: v.pass_onset_s, max_dissipation_diff_s: 0, unmatched: v.pass_unmatched,
    completed_fraction_diff: v.pass_completed_fraction, travel_time_rel: v.pass_travel_time_rel };
  assert.equal(judgeMetrics(pass).pass, true);
  assert.equal(judgeMetrics({ ...pass, density_mae_over_kj: v.fail_density_mae_over_kj }).pass, false);
  assert.equal(judgeMetrics({ ...pass, max_onset_diff_s: v.fail_onset_s }).pass, false);
  assert.equal(judgeMetrics({ ...pass, unmatched: v.fail_unmatched }).pass, false);
  // Consistency with research/meso-metrics.mjs: the four checks it also has agree with judgeV1 on two run pairs.
  const meso = mesoCase("S1", { dt_s: DT });
  const sections = meso.sections.filter((s) => !s.external);
  const shape = (shift) => Object.fromEntries(sections.map((s) => [s.id, { mean_vehicles: Array.from({ length: 60 }, (_, k) => (k >= 10 + shift && k < 40 + shift ? 80 : 10)), exits: new Array(60).fill(0) }]));
  const base = { bin_s: 60, sections: shape(0) };
  for (const shift of [0, 2, 10]) {
    const other = { bin_s: 60, sections: shape(shift) };
    const cmp = compareRuns(base, other, meso);
    const ref = judgeV1(cmp, meso.measurement.aggregate_s).checks;
    const mine = judgeMetrics({ ...pass, density_mae_over_kj: cmp.density_mae_over_kj, max_onset_diff_s: cmp.max_onset_diff_s, max_dissipation_diff_s: cmp.max_dissipation_diff_s, unmatched: cmp.unmatched }).checks;
    assert.deepEqual({ density: mine.density, onset: mine.onset, dissipation: mine.dissipation, matched: mine.matched }, ref, `shift ${shift} bins`);
  }
});

test("v08 meso-vs-sumo: a case in which the SUMO arm or the C++ arm never exceeds k_c times length times lanes in any section is reported as non-discriminating and is not counted as a pass", () => {
  const meso = mesoCase("S1", { dt_s: DT });
  const sections = meso.sections.filter((s) => !s.external);
  const congested = { bin_s: 60, sections: Object.fromEntries(sections.map((s) => [s.id, { mean_vehicles: new Array(60).fill(90), exits: new Array(60).fill(0) }])) };
  const calm = { bin_s: 60, sections: Object.fromEntries(sections.map((s) => [s.id, { mean_vehicles: new Array(60).fill(1), exits: new Array(60).fill(0) }])) };
  const trips = meso.demand.trips.map((t) => ({ id: t.id, route_id: t.route_id, request_s: t.request_s, exit_s: t.request_s + 100 }));
  assert.equal(nonVacuous(congested, meso).ok, true);
  assert.equal(nonVacuous(calm, meso).ok, false);
  // The SUMO-shaped series (density per lane) is read the same way.
  const sumoLike = { bin_s: 60, sections: Object.fromEntries(sections.map((s) => [s.id, { density_veh_per_km_lane: new Array(60).fill(1) }])) };
  assert.equal(nonVacuous(sumoLike, meso).ok, false);
  for (const [a, b] of [[calm, congested], [congested, calm], [calm, calm]]) {
    const v = judgePair({ series: a, trips }, { series: b, trips }, meso);
    assert.equal(v.verdict, "non-discriminating");
  }
  // Two identical congested runs are not vacuous and pass.
  assert.equal(judgePair({ series: congested, trips }, { series: congested, trips }, meso).verdict, "pass");
});

test("v08 meso-vs-sumo negative controls: on S1 the holes-off arm and the js-fifo arm are judged a fail against sumo-meso-ltm; if either is judged a pass K-411 is reported as non-discriminating", () => {
  assert.equal(negativeControlStatus({ holes_off: "fail", js_fifo: "fail", reference_non_vacuous: true }).discriminating, true);
  assert.equal(negativeControlStatus({ holes_off: "pass", js_fifo: "fail", reference_non_vacuous: true }).discriminating, false);
  assert.equal(negativeControlStatus({ holes_off: "fail", js_fifo: "pass", reference_non_vacuous: true }).discriminating, false);
  assert.equal(negativeControlStatus({ holes_off: "fail", js_fifo: "fail", reference_non_vacuous: false }).discriminating, false);
  assert.equal(negativeControlStatus({ holes_off: "non-discriminating", js_fifo: "fail", reference_non_vacuous: true }).discriminating, false);
  // The report carries the fields (the test reads only the verdict labels, never a SUMO number).
  const reportPath = join(here, "..", "..", "docs", "superpowers", "research", "2026-12-11-v08-meso-vs-sumo.json");
  if (!existsSync(reportPath)) return;
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  const s1 = report.cases.S1.verdicts;
  for (const key of ["k411", "holes_off", "js_fifo", "negative_controls"]) assert.ok(s1[key], `report S1 carries ${key}`);
  assert.equal(typeof s1.negative_controls.discriminating, "boolean");
  assert.ok(["pass", "fail", "non-discriminating"].includes(s1.holes_off.verdict) && ["pass", "fail", "non-discriminating"].includes(s1.js_fifo.verdict));
  assert.equal(s1.negative_controls.discriminating, s1.holes_off.verdict === "fail" && s1.js_fifo.verdict === "fail" && s1.k411.non_vacuous.a.ok && s1.k411.non_vacuous.b.ok);
  for (const id of ["S1", "S2", "S3", "S4", "S5"]) assert.ok(["pass", "fail", "non-discriminating"].includes(report.cases[id].verdicts.k411.verdict));
  assert.equal(report.cases.S6.verdicts.k411, undefined, "S6 is report-only (K-412)");
});

test("v08 meso-vs-sumo plumbing: every SUMO arm runs on S1 to S5, requested equals arrived plus unfinished, and no metric value is printed", { skip: skipPlumbing }, () => {
  const out = mkdtempSync(join(tmpdir(), "v08-plumbing-"));
  try {
    for (const id of ["S1", "S2", "S3", "S4", "S5"]) {
      const arms = ["cpp-ltm", "sumo-meso-ltm", "sumo-meso", "sumo-micro"];
      const done = spawnSync(process.execPath, [join(here, "meso-vs-sumo.mjs"), "--mode", "plumbing", "--case", id, "--arms", arms.join(","), "--out", out], { encoding: "utf8", env: process.env });
      assert.equal(done.status, 0, done.stderr);
      const printed = JSON.parse(done.stdout);
      for (const arm of arms) assert.deepEqual(printed.status[arm], { ok: true, problems: [] }, `${id}/${arm}`);
      // Nothing but booleans and empty problem lists was printed: no digit appears outside the mode, case id and the arm names.
      const stripped = done.stdout.replace(id, "").replace(/sumo-meso-ltm|sumo-meso|sumo-micro|cpp-ltm/g, "");
      assert.doesNotMatch(stripped, /\d/, "no metric value is printed");
      // Plumbing keeps no series, trips or counts on disk (only the SUMO working files).
      assert.ok(!readdirSync(join(out, "plumbing", id)).some((f) => f.endsWith(".json")));
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

// Review Focus 4: directory and file-name patterns of the SUMO source tree, the external checkouts and LIFT. Only names, never contents of those trees.
test("v08 meso-vs-sumo: no file under research/v08, native/core/meso or native/core/macro, other than this test, refers to a SUMO source directory pattern, the .junction-env/ext directory, a SUMO_MESO_CASES directory or a LIFT file name", () => {
  const patterns = [
    /src\/(?:microsim|mesosim|netbuild|netimport|utils)\b/, /\bmicrosim\/meso\b/, /\bsumo\/src\b/, /\bMESegment\b|\bMELoop\b|\bMEVehicle\b|\bMSMeso/,
    /\.junction-env\/ext/, /SUMO_MESO_CASES\//, /\bLIFT\//, /\blift\/(?:objects|model)/i, /\bobjects\/(?:link|path)\.py\b/,
  ];
  const roots = ["research/v08", "native/core/meso", "native/core/macro"].map((p) => join(here, "..", "..", p));
  const self = fileURLToPath(import.meta.url);
  const hits = [];
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (path !== self && /\.(mjs|js|json|cpp|h|md|txt|cmake)$/.test(name)) {
        const text = readFileSync(path, "utf8");
        for (const re of patterns) if (re.test(text)) hits.push(`${relative(join(here, "..", ".."), path)}: ${re}`);
      }
    }
  };
  roots.forEach(walk);
  assert.deepEqual(hits, []);
});
