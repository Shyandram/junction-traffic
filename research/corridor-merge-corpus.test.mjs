// C-MZ1 counterexample corpus (research/corridor-merge-corpus.mjs; design docs/superpowers/specs/2026-12-02-g27-1b-merge-zone-arbitration-design.md, section 12).
// Each named scene of the "core" tier is one test, played in EVERY processing order of its vehicles. A scene that fails at 4ca6a5c (the merge guard of fixer Q round 9) is a
// todo naming the failing checks: those are the open T3s C-MZ1 must close, not pass conditions. When C-MZ1 lands, a todo whose checks pass must become a plain test (the list
// below shrinks; it never grows without a ruling). The "full" tier (the 288 two-car grid, the 450 platoon scenes and the 726 gap-band scenes) runs under MERGE_CORPUS_FULL=1.
import assert from "node:assert/strict";
import test from "node:test";

import { corpusScenes, corpusTable, evaluateCorpusScene, runCorpusScene } from "./corridor-merge-corpus.mjs";

// scene id -> the checks that fail at 4ca6a5c (JS and C++ alike; every order; spec rev 2 expectations, the oracle's included). Measured with
// `node research/corridor-merge-corpus.mjs --orders all --verbose`.
const OPEN_AT_4CA6A5C = new Map([
  ...["hold14", "hold12", "hold10", "hold8"].map(hold => [`c-aq6/approach_following/${hold}/bf29.99`, "order (review M3: b-feeder's wait reason)"]),
  ["c-lv1/approach_following", "order (review M3)"],
  ...["exclusive", "predictive_zipper", "approach_following"].map(mode => [`c-cd1/${mode}/17`, "contact (model c-ramp>b-feeder at 14; the oracle finds a contact-free member)"]),
  // c-or2/overrun (contact, model b-feeder>c-ramp at 57: c-ramp held at its C-AQ2 seam, the convergence point) passes since C-AQ7 (2026-12-03) and is a test again
  ...["H10/off3", "H12/off0.1", "H12/off1"].map(scene => [`c-aq6c/approach_following/${scene}/bf22@1.5`, "order (review M3/I3)"]),
  ...[["exclusive", "H8/off1/bf25@1.5"], ["approach_following", "H8/off1/bf25@1.5"], ["exclusive", "H8/off3/bf25@0.5"], ["approach_following", "H8/off3/bf25@0.5"],
    ["approach_following", "H10/off1/bf22@3"]].map(([mode, scene]) => [`seam-hold/${mode}/${scene}`, "contact, completes (a held body at its seam touches the turning taker)"]),
  ["i3/exclusive", "contact, order, completes (review I3 (b); the oracle finds a completing contact-free member)"],
  ["i3/approach_following", "contact, modelPhysical, order, completes (review I3 (a))"],
  ["m3/approach_following", "order (review M3)"],
  ...["exclusive", "predictive_zipper"].flatMap(mode => ["H12/cf17", "H10/cf17", "H12/cf17.9"].map(scene => [`c-aq7-regress/${mode}/${scene}`,
    "contact, order, completes (C-AQ6c in-step occupancy; the oracle's member completes)"])),
  // spec rev 2 additions
  ...[["H10", "off0.1", "bf22@3"], ["H10", "off1", "bf25@0.5"], ["H8", "off0.1", "bf25@1.5"], ["H8", "off1", "bf22@3"]].map(parts => [`r8-c1/approach_following/${parts.join("/")}`,
    "order (review M3/I3 shape)"]),
  ...["exclusive", "predictive_zipper", "approach_following"].map(mode => [`restore-committed/${mode}`,
    `contact${mode === "exclusive" ? ", order" : ""} (a model contact the oracle finds no contact-free member for: the onset of a restored committed pair, table 4.8)`]),
  // spec rev 4 addition (review of rev 3, I1)
  ...["exclusive", "predictive_zipper", "approach_following"].map(mode => [`prefix-break/${mode}`,
    "contact, modelPhysical, order, completes (b-lead, not committed, is held for c-ramp; the committed b-follow runs into it at step 13 (model); the oracle's member completes)"]),
]);

const describe = result => result.runs.map(run => `order ${run.order.join("")}: contacts ${run.contacts.join(" ") || "-"}, pairs ${run.pairs}, unreported ${run.unreported.length}, ` +
  `done ${run.completed.join(",") || "-"}${run.thrown ? `, threw ${run.thrown}` : ""}`).join("\n");

for (const row of corpusScenes({ tier: "core" })) {
  const open = OPEN_AT_4CA6A5C.get(row.id);
  test(`C-MZ1 corpus: ${row.id} [${row.contact}${row.completes === true ? ", completes" : ""}] (${row.source})`, open ? { todo: `open T3 at 4ca6a5c: ${open}` } : {}, () => {
    const result = evaluateCorpusScene(row, { orders: "all" });
    for (const [check, value] of Object.entries(result.checks)) assert.notEqual(value, false, `${row.id}: ${check}\n${describe(result)}`);
  });
}

// C-LV1 (G26, 7E inventory): the gap-band stand-off; C-MZ1 reports it (merge_standoff) but does not resolve it
test("C-MZ1 corpus: the C-LV1 stand-off scenes complete (G26)", { todo: "C-LV1: liveness is G26's (lateral kinematics / swept envelope); C-MZ1 reports the stand-off. " +
  "The oracle finds no completing member for these scenes (contact-free only as a stand-off: the turning body's corner protrusion), so no witness requires completion here" }, () => {
  for (const row of corpusScenes({ tier: "core" }).filter(scene => scene.completes === "g26")) {
    assert.equal(evaluateCorpusScene(row).liveness, true, row.id);
  }
});

test("C-MZ1 corpus: the full tier (grid288, platoon774, gapband726, r6-cramp6) passes in every order", { skip: !process.env.MERGE_CORPUS_FULL && "set MERGE_CORPUS_FULL=1 (about 1 min JS)",
  todo: "open at 4ca6a5c: 402 of 1785 scenes fail (spec rev 4 section 12.4)" }, () => {
  const results = corpusScenes({ tier: "full" }).map(row => evaluateCorpusScene(row, { orders: "all" }));
  const failing = results.filter(result => !result.pass);
  assert.equal(failing.length, 0, corpusTable(results, { verbose: true }));
});

// ---- spec rev 3 (review of rev 2): arbiter-level assertions, todos until the arbiter lands (MZ-4 / MZ-6); the bodies fail at 4ca6a5c by construction ----
const permutationsOf = items => items.length <= 1 ? [items] : items.flatMap((item, index) => permutationsOf([...items.slice(0, index), ...items.slice(index + 1)]).map(rest => [item, ...rest]));
const fronts = run => run.frames.map(frame => new Map(JSON.parse(frame)[1].map(agent => [agent.id, { lane: agent.lane_id, front: agent.s_m + 2.315, speed: Math.hypot(...agent.velocity_mps) }])));
// the step at which each vehicle's centre is first on the target lane, in order
const passOrder = (run, target = "out") => {
  const first = new Map();
  run.frames.forEach((frame, step) => { for (const agent of JSON.parse(frame)[1]) if (agent.lane_id === target && !first.has(agent.id)) first.set(agent.id, step); });
  return [...first].sort((a, b) => a[1] - b[1]).map(([id]) => id);
};

// review: "add a test that tier 3 picks all-B on c-cd1/*/17". The oracle shows no passing plan of A is contact-free there (corridor-merge-oracle.test.mjs); the arbiter must
// therefore hold b-feeder and c-ramp for good (B; b2 B or blocked behind b-feeder): no contact and neither front past its seam, in every order.
for (const mode of ["exclusive", "predictive_zipper", "approach_following"]) {
  test(`C-MZ1 rev 3: tier 3 holds b-feeder and c-ramp (all-B) in c-cd1/${mode}/17`, { todo: "MZ-4 (arbiter tier 3); at 4ca6a5c c-ramp touches b-feeder at step 14 (model)" }, () => {
    const row = corpusScenes({ tier: "core" }).find(scene => scene.id === `c-cd1/${mode}/17`);
    for (const order of permutationsOf(row.vehicles.map((_, index) => index))) {
      const run = runCorpusScene(row, order);
      assert.equal(run.contacts.length, 0, `${order}: ${run.contacts}`);
      for (const [step, frame] of fronts(run).entries()) for (const id of ["b-feeder", "c-ramp"]) {
        const body = frame.get(id);
        assert.ok(body && body.lane !== "out" && body.front <= 30 + 1e-9, `${order} step ${step}: ${id} past its seam`);
      }
    }
  });
}

// K8 condition (b): an obstructing body's precedence covers only clearing the holder's path; its same-approach followers do not inherit it. In i3/approach_following,
// b-feeder (29.6 m at 5 m/s, in c-ramp's path) goes first, then the reservation holder c-ramp, then b2 (the oracle's family A has this order contact-free and completing).
test("C-MZ1 rev 3 (K8 b): the obstructing body's follower does not inherit its precedence (i3/approach_following: b-feeder, c-ramp, b2 in every order)",
  { todo: "MZ-4 (obstruction handling, spec 5.2); at 4ca6a5c the order depends on processing order" }, () => {
    const row = corpusScenes({ tier: "core" }).find(scene => scene.id === "i3/approach_following");
    for (const order of permutationsOf(row.vehicles.map((_, index) => index))) {
      const run = runCorpusScene(row, order);
      assert.equal(run.contacts.length, 0, `${order}: ${run.contacts}`);
      assert.deepEqual(passOrder(run), ["b-feeder", "c-ramp", "b2"], String(order));
    }
  });

// minor (rev 2 review): in-step occupy rows of involved bodies must be invisible to their own component or identical to the pre-written row. MZ-6 shuffle test: scenes
// in which two involved bodies are on the shared target lane in one step (b-feeder and b2 behind it in i3/exclusive; the 6+6 throughput streams) give identical frames in
// every processing order, and every occupancy row an involved body reads during motion is its component's pre-written row (diagnostic `arbitration.rows_read`).
test("C-MZ1 rev 3 (MZ-6 shuffle): two involved bodies on the shared target lane, every order identical and only pre-written rows read",
  { todo: "MZ-6 (world integration); at 4ca6a5c i3/exclusive is order-dependent and there is no arbitration diagnostic" }, () => {
    for (const id of ["i3/exclusive", "throughput/exclusive/6+6@10"]) {
      const row = corpusScenes({ tier: "core" }).find(scene => scene.id === id);
      const result = evaluateCorpusScene(row, { orders: "all" });
      assert.equal(result.checks.order, true, id);
      const run = runCorpusScene(row);
      const read = run.events.filter(event => event.arbitration?.rows_read);
      assert.ok(read.length, `${id}: no arbitration.rows_read diagnostic`);
      for (const event of read) assert.equal(event.arbitration.rows_read.every(rowRead => rowRead.prewritten), true, `${id} step ${event.step}`);
    }
  });

// review of rev 3, I1: Lemma 3 (committed bodies are a FIFO prefix) is not an invariant after a restore. In prefix-break/*, b-lead can stop before sigma and b-follow behind it
// cannot. The arbiter closes the prefix (m_a = index of the last committed body + 1, spec rev 4, 5.4), so b-lead is enumerated with b-follow and passes first; the oracle's
// only contact-free passing order is b-lead, b-follow, c-ramp (corridor-merge-oracle.test.mjs). The diagnostic arbitration.prefix lists the closed prefix per approach.
for (const mode of ["exclusive", "predictive_zipper", "approach_following"]) {
  test(`C-MZ1 rev 4 (prefix closure): prefix-break/${mode} passes b-lead, b-follow, c-ramp without contact in every order, the feeder prefix closed over b-lead`,
    { todo: "MZ-4 (prefix closure, spec 5.4); at 4ca6a5c b-follow runs into b-lead at step 13 (model)" }, () => {
      const row = corpusScenes({ tier: "core" }).find(scene => scene.id === `prefix-break/${mode}`);
      for (const order of permutationsOf(row.vehicles.map((_, index) => index))) {
        const run = runCorpusScene(row, order);
        assert.equal(run.contacts.length, 0, `${order}: ${run.contacts}`);
        assert.deepEqual(passOrder(run), ["b-lead", "b-follow", "c-ramp"], String(order));
        const first = run.events.find(event => event.arbitration?.prefix);
        assert.ok(first, `${order}: no arbitration.prefix diagnostic`);
        assert.deepEqual(first.arbitration.prefix.feeder, ["b-lead", "b-follow"], String(order));
      }
    });
}
