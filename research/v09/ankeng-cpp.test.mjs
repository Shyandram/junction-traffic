// v0.9 Task 6: the Ankeng C++ scoring line (parity/ankeng-run-cpp.mjs). Synthetic series only; the refusal test reads the
// committed v2 ledger's ids and roles (never a data file: the loader stub fails the test if it is ever called).
import assert from "node:assert/strict";
import test from "node:test";

import { loadLedgerV2 } from "../../parity/ledger-v2.mjs";
import { applyTunnelSpeedCap, loadAnkengDay, poolWindows, scoreRows, scoreWindow } from "../../parity/ankeng-run-cpp.mjs";

const lane = (volume, speed_kph) => ({ id: "l", lane_id: "l", volume, speed_kph });
const bin = (minute_index, stations) => ({ minute_index, detectors: Object.entries(stations).map(([id, lanes]) => ({ id, lanes })) });

test("v09 ankeng-run-cpp scores a synthetic detector series", () => {
  // Window starts at field index 10; two scored minutes (relative 4 and 5), one unpaired minute (null volume) and one with no speed.
  const field = Array.from({ length: 16 }, (_, i) => ({ label_utc: `m${i}`, detectors: [
    { id: "downstream", lanes: [lane(10, 80), lane(10, 100)] }, { id: "merge-section", lanes: [lane(30, 60)] }] }));
  field[15].detectors[0].lanes = [lane(null, null)];
  const bins = [
    bin(4, { downstream: [lane(18, 72), lane(12, 90)], "merge-section": [lane(24, 50)] }),
    bin(5, { downstream: [lane(5, null), lane(5, null)], "merge-section": [lane(33, 63)] }),
  ];
  const score = scoreWindow(bins, field, 10);
  // downstream: minute 14 field volume 20, speed (10*80+10*100)/20 = 90; sim volume 30, speed (18*72+12*90)/30 = 79.2.
  //             minute 15 field volume null -> not paired for flow; speeds null.
  assert.equal(score.downstream.paired_flow_minutes, 1);
  assert.equal(score.downstream.field_flow_sum, 20);
  assert.equal(score.downstream.abs_flow_error_sum, 10);
  assert.equal(score.downstream.flow_wape, 0.5);
  assert.equal(score.downstream.paired_speed_minutes, 1);
  assert.ok(Math.abs(score.downstream.speed_mae_kph - 10.8) < 1e-9);
  // merge-section: field 30 / 60 km/h both minutes; sim 24 / 50 and 33 / 63 -> WAPE (6 + 3) / 60 = 0.15, speed MAE (10 + 3) / 2 = 6.5.
  assert.equal(score["merge-section"].paired_flow_minutes, 2);
  assert.ok(Math.abs(score["merge-section"].flow_wape - 0.15) < 1e-12);
  assert.ok(Math.abs(score["merge-section"].speed_mae_kph - 6.5) < 1e-12);
  // Pooling two identical windows keeps the ratio and doubles the counts.
  const pooled = poolWindows([score, score]);
  assert.equal(pooled["merge-section"].paired_flow_minutes, 4);
  assert.ok(Math.abs(pooled["merge-section"].flow_wape - 0.15) < 1e-12);
  // No paired minutes: null, not NaN.
  assert.equal(scoreRows([]).flow_wape, null);
  assert.equal(scoreRows([]).speed_mae_kph, null);
});

test("v09 ankeng-run-cpp tunnel speed cap is a scenario parameter that defaults to no cap", () => {
  const scenario = { map: { lanes: [{ id: "t1", speed_limit_mps: 30 }, { id: "t2" }, { id: "up", speed_limit_mps: 30 }] }, arrivals: [] };
  const bindings = [{ id: "downstream", lanes: [{ lane_id: "t1" }, { lane_id: "t2" }] }, { id: "merge-section", lanes: [{ lane_id: "up" }] }];
  assert.equal(applyTunnelSpeedCap(scenario, bindings, null), scenario);
  assert.equal(applyTunnelSpeedCap(scenario, bindings, undefined), scenario);
  const capped = applyTunnelSpeedCap(scenario, bindings, 12.5);
  assert.deepEqual(capped.map.lanes.map(l => l.speed_limit_mps), [12.5, 12.5, 30]);
  assert.equal(scenario.map.lanes[0].speed_limit_mps, 30); // the input is not modified
  assert.throws(() => applyTunnelSpeedCap(scenario, bindings, 0), /positive/);
});

test("v09 ankeng-run-cpp refuses the three contaminated days", async () => {
  const ledger = loadLedgerV2();
  const contaminated = [...ledger.contaminated.keys()];
  assert.equal(contaminated.length, 3);
  let reads = 0;
  const load = async () => { reads++; throw new Error("the loader must not be called"); };
  for (const id of contaminated) {
    for (const purpose of ["develop", "fit", "score_holdout"]) {
      await assert.rejects(loadAnkengDay(id, { ledger, purpose, load }), /marked contaminated/, `${id} ${purpose}`);
    }
  }
  // The replacement holdout days (no hashes yet, or role holdout) and the unpromoted alternates are refused for development use too.
  // The v2 ledger also holds the G10 role rows (T18); the Ankeng replacements are its ankeng-<date> rows.
  const replacements = ledger.datasets.filter(d => ledger.v2Ids.has(d.id) && /^ankeng-/.test(d.id)).map(d => d.id);
  assert.equal(replacements.length, 3);
  for (const id of replacements) await assert.rejects(loadAnkengDay(id, { ledger, load }), /holdout|not allowed|unhashed/, id);
  for (const alt of ledger.alternates) await assert.rejects(loadAnkengDay(alt.id, { ledger, load }), /unpromoted alternate/, alt.id);
  assert.equal(reads, 0);
});
