// C-MZ1 MZ-0 oracle (research/corridor-merge-oracle.mjs; spec section 12.5) and its test-only engine hook (CorridorWorld testUncontrolledSeams).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { corpusSceneJson, corpusScenes, initialRows } from "./corridor-merge-corpus.mjs";
import { CorridorWorld, corridorVehicleFootprint, corridorVehicleSpacing } from "./corridor-world.mjs";
import { FAMILIES, capabilityOf, oracleMembers, physicsKey, playMember, searchScene, sigmaOffset, sigmaSignature } from "./corridor-merge-oracle.mjs";
import { stationarySafeSpeed } from "./corridor-longitudinal.mjs";
import { ORACLE_RESULTS } from "./corridor-merge-oracle-results.mjs";

const scene = id => corpusScenes({ tier: "full" }).find(row => row.id === id);

// a bare-seam scene (merge zone removed) played in a world with and without the hook
function bareHash(row, options) {
  const json = corpusSceneJson(row);
  json.map.merge_zones = [];
  const world = new CorridorWorld(options), hash = createHash("sha256");
  world.restoreFlow(json, { tick: 1, start_lane_id: "feeder", end_lane_id: "out", active: initialRows(row), pending: [] });
  for (let step = 0; step < 80; step++) hash.update(JSON.stringify(world.step({}).observation.agents));
  return hash.digest("hex");
}

test("oracle hook: testUncontrolledSeams false is the default world; true lifts the bare-junction caps", () => {
  const row = { approaches: ["feeder", "ramp"], mode: "exclusive", hold: 10, outLength: 70, vehicles: [["b", "feeder", 15, 8], ["c", "ramp", 20, 8]] };
  assert.equal(bareHash(row, { testUncontrolledSeams: false }), bareHash(row, {}));
  assert.notEqual(bareHash(row, { testUncontrolledSeams: true }), bareHash(row, {})); // b is no longer capped early by 1b-AM/AP for c
});

test("oracle: the capability it controls with is the engine's (4 m/s2 for a car on dry ground), never <= 0", () => {
  assert.ok(Math.abs(capabilityOf() - 4) < 1e-9, String(capabilityOf()));
});

test("oracle: the answer depends on physics only (merge mode and hold are rules)", () => {
  assert.equal(physicsKey(scene("grid:exclusive H=10 off=3 bf=28.5@3")), physicsKey(scene("grid:approach_following H=10 off=3 bf=28.5@3")));
});

test("oracle: agrees with the analyses (c-on2/unavoidable none; a seam-hold scene and C-OR2 overrun contact-free)", () => {
  assert.equal(searchScene(scene("c-on2/unavoidable")).status, "none");
  const seam = searchScene(scene("seam-hold/exclusive/H8/off1/bf25@1.5"));
  assert.equal(seam.status, "found");
  assert.equal(seam.complete, true);
  assert.equal(searchScene(scene("c-or2/overrun")).status, "found");
});

test("oracle: review Critical 1 example (grid exclusive H=10 off=3 bf=28.5@3): both cars proceeding is contact-free and completes; it keeps mu = 1e-6 but not 1.7", () => {
  const row = scene("grid:exclusive H=10 off=3 bf=28.5@3");
  const [free] = oracleMembers(row);
  assert.equal(free.label, "free");
  assert.deepEqual(playMember(row, free).contactFree, true);
  // spec rev 4, 4.2 and 12.5: with the rev-4 margin (1e-6 m, different lanes only) P/P stays the arbiter's member; a margin of the gap (1.7 m) would turn it into P/Y_B
  assert.equal(playMember(row, free, { mu: 1e-6 }).muClean, true);
  assert.equal(playMember(row, free, { mu: 1.7 }).muClean, false);
  const wide = searchScene(row, { family: "A", mu: 1.7 });
  assert.equal(wide.complete, true);
  assert.equal(wide.member, "b-feeder>c-ramp c-ramp:brake/b-feeder");
});

test("oracle: C-LV1 has no completing member (contact-free only as a stand-off)", () => {
  const result = searchScene(scene("c-lv1/exclusive"));
  assert.equal(result.status, "found");
  assert.equal(result.complete, false);
  assert.match(result.member, /^stand-off/);
});

test("oracle: the id-keyed results (corridor-merge-oracle-results.mjs) match a fresh search of F, A and A_mu (mu = 1e-6) for every core scene", () => {
  const code = result => result.status === "found" ? (result.complete ? "F" : "f") : result.status === "none" ? "n" : "u";
  const kind = result => result.status !== "found" ? "-" : /^partial stand-off/.test(result.member) ? "q" : /^stand-off/.test(result.member) ? "s" : "p";
  const seen = new Map();
  for (const row of corpusScenes({ tier: "core" })) {
    const key = physicsKey(row) + sigmaSignature(row); // family A's sigma depends on the mode's region rows and the hold
    if (!seen.has(key)) {
      const results = [searchScene(row, { family: "F" }), searchScene(row, { family: "A" }), searchScene(row, { family: "A", mu: 1e-6 })];
      seen.set(key, `${results.map(code).join("")}${results.map(kind).join("")}`);
    }
    const entry = seen.get(key);
    assert.equal(ORACLE_RESULTS.get(row.id), entry, row.id);
    assert.deepEqual(row.oracle, { F: entry[0], A: entry[1], A_mu: entry[2], kinds: entry.slice(3) }, row.id);
  }
});

test("oracle: every full-tier scene has exactly one result entry, bound to its id", () => {
  const ids = corpusScenes({ tier: "full" }).map(row => row.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual([...ORACLE_RESULTS.keys()].toSorted(), ids.toSorted());
});

test("oracle: family A is the arbiter's (rev 4: Y at sigma per target and approach when reachable, else Y_B; release on the whole predecessor set at clearance + gap; no SLOW, HOLD or LEAD)", () => {
  const braking = capabilityOf(), gap = corridorVehicleSpacing("car").gap_m;
  assert.deepEqual(FAMILIES.A.lead, [null]);
  assert.equal(FAMILIES.A.releaseGap, gap);
  assert.equal(FAMILIES.A.minOffset, 0);
  assert.equal(FAMILIES.A3.minOffset, 3);
  assert.equal(FAMILIES.A.yield, undefined); // no control grid: one control per yielder
  // rev 4.1 (Codex): mixed P / yield per order (tier 2's time-separated plans); in the corpus it changes no result, only the member found first in cross/*/tight
  assert.equal(FAMILIES.A.mixed, true);
  assert.equal(searchScene(scene("cross/exclusive/tight"), { family: "A" }).member, "b-feeder>c-ramp | d-ramp2>e-out1>b-feeder>c-ramp c-ramp:brake/b-feeder e-out1:P/d-ramp2");
  // single-target scenes (cross has its own test): a yielder's control is LINE(sigma) exactly when sigma is reachable at capability from the start state, else BRAKE (Y_B)
  for (const id of ["c-aq6/exclusive/hold10/bf29.99", "af3/exclusive", "i3/exclusive", "prefix-break/exclusive", "c-cd1/exclusive/17", "seam-hold/exclusive/H8/off1/bf25@1.5"]) {
    const row = scene(id);
    assert.equal(row.layout ?? "single", "single", id);
    const start = new Map(row.vehicles.map(([vehicle, lane, front, speed]) => [vehicle, { lane, front, speed }]));
    let checked = 0;
    for (const member of oracleMembers(row, "A")) {
      if (/stand-off|^free$/.test(member.label)) continue;
      for (const [vehicle, controls] of member.controls) for (const control of controls) {
        assert.ok(control.kind === "line" || control.kind === "brake", `${id} ${member.label}: ${JSON.stringify(control)}`);
        assert.ok(control.preds.some(pred => pred.j === control.j), `${id} ${member.label}: ${vehicle}'s predecessor set lacks ${control.j}`);
        assert.equal(control.releaseGap, gap);
        const body = start.get(vehicle), d = sigmaOffset(row, control.target, body.lane), room = control.seam - d - body.front;
        const reachable = room >= 0 && Math.max(0, body.speed - braking * 0.1) <= stationarySafeSpeed(room, braking, 0.1, 1e-9) + 1e-9;
        assert.equal(control.kind, reachable ? "line" : "brake", `${id} ${member.label}: ${vehicle}`);
        if (reachable) assert.equal(control.d, d);
        checked++;
      }
    }
    assert.ok(checked > 0, id);
  }
});

test("oracle: sigma is per target and approach from MZ-3 compileSafeLines (0.89 m before the seam for af3's feeder and cross's ramp2; L/2 elsewhere in the corpus)", () => {
  const half = corridorVehicleFootprint("car").length_m / 2;
  for (const mode of ["exclusive", "predictive_zipper", "approach_following"]) {
    assert.ok(Math.abs(sigmaOffset(scene(`af3/${mode}`), "out", "feeder") - 0.89) < 1e-6);
    assert.ok(Math.abs(sigmaOffset(scene(`cross/${mode}/tight`), "out2", "ramp2") - 0.89) < 1e-6);
    assert.ok(Math.abs(sigmaOffset(scene(`cross/${mode}/tight`), "out1", "ramp") - half) < 1e-6);
    assert.ok(Math.abs(sigmaOffset(scene(`c-cd1/${mode}/17`), "out", "ramp") - half) < 1e-6);
  }
  const result = searchScene(scene("af3/exclusive"), { family: "A" });
  assert.equal(result.member, "a-main>b-feeder b-feeder:line0.89/a-main");
  assert.equal(result.complete, true);
});

test("oracle, prefix-break (review I1): b-lead can stop before sigma and its follower b-follow cannot, so committed bodies are not a FIFO prefix; only the order with both feeder bodies first is contact-free", () => {
  const braking = capabilityOf();
  for (const mode of ["exclusive", "predictive_zipper", "approach_following"]) {
    const row = scene(`prefix-break/${mode}`);
    const committed = ([, lane, front, speed]) => {
      const room = 30 - sigmaOffset(row, "out", lane) - front;
      return !(room >= 0 && Math.max(0, speed - braking * 0.1) <= stationarySafeSpeed(room, braking, 0.1, 1e-9) + 1e-9);
    };
    const byId = new Map(row.vehicles.map(vehicle => [vehicle[0], vehicle]));
    assert.equal(committed(byId.get("b-lead")), false, mode);
    assert.equal(committed(byId.get("b-follow")), true, mode);
    const contactFree = [];
    for (const member of oracleMembers(row, "A")) if (!/stand-off/.test(member.label) && playMember(row, member).contactFree) contactFree.push(member.label);
    assert.deepEqual(contactFree, ["b-lead>b-follow>c-ramp c-ramp:line2.315/b-follow"], mode);
  }
});

test("oracle, A_mu (mu on bodies of different lanes only): c-on2/avoidable keeps 1e-6 and loses every member at 1.7; A_mu = A at 1e-6", () => {
  const row = scene("c-on2/avoidable");
  assert.equal(searchScene(row, { family: "A", mu: 1e-6 }).status, "found");
  assert.equal(searchScene(row, { family: "A", mu: 1.7 }).status, "none");
  // A_mu equals A on every scene of the full tier at 1e-6 (the generated results)
  for (const [id, entry] of ORACLE_RESULTS) assert.equal(entry[2] + entry[5], entry[1] + entry[4], id);
});

test("oracle: the two lost platoon witnesses (H=12 bf=29.6/5 b2=17.6/10 cf=17.9) are recovered by a partial stand-off in F and in A", () => {
  for (const mode of ["exclusive", "predictive_zipper"]) {
    const row = scene(`platoon:${mode} H=12 bf=29.6/5 b2=17.6/10 cf=17.9`);
    assert.equal(row.basis, "witness");
    for (const family of ["F", "A"]) {
      const result = searchScene(row, { family });
      assert.equal(result.status, "found", `${mode} ${family}`);
      assert.match(result.member, /^partial stand-off b2:brake c-ramp:brake$/);
    }
  }
});

test("oracle: c-cd1 at 17 m: no passing plan of A is contact-free; every contact-free member holds b-feeder and c-ramp for good (tier 3's all-B)", () => {
  const row = scene("c-cd1/exclusive/17");
  const free = [];
  for (const member of oracleMembers(row, "A")) if (playMember(row, member).contactFree) free.push(member.label);
  assert.ok(free.includes("stand-off b-feeder:brake b2:brake c-ramp:brake"), free.join("\n"));
  for (const label of free) {
    assert.match(label, /stand-off/, label);
    assert.match(label, /b-feeder:/, label);
    assert.match(label, /c-ramp:/, label);
  }
  // the three modes share the physics (the answer is mode-independent)
  for (const mode of ["predictive_zipper", "approach_following"]) assert.equal(physicsKey(scene(`c-cd1/${mode}/17`)), physicsKey(row));
});

test("oracle, two targets (cross): a found member is contact-free and completes, the all-free member is not, and a completing member's region-2 yielder stays behind its line until its predecessor clears", () => {
  const half = corridorVehicleFootprint("car").length_m / 2, gap = corridorVehicleSpacing("car").gap_m;
  for (const name of ["loose", "tight"]) {
    const row = scene(`cross/exclusive/${name}`);
    const members = [...oracleMembers(row, "A")];
    assert.equal(playMember(row, members[0]).contactFree, false, `${name}: free`);
    const result = searchScene(row, { family: "A" });
    assert.equal(result.status, "found", name);
    assert.equal(result.complete, true, name);
    // region 2 (target out2): the yielders on out1 (seam 15 m) and ramp2 (seam 30 m). Rev 4.1's mixed members can let the region-2 yielder proceed (tight: e-out1:P), so
    // the line check takes the first contact-free, completing member that yields in region 2
    const region2Of = member => [...member.controls].flatMap(([id, list]) => list.filter(control => control.target === "out2").map(control => ({ id, control })));
    const member = members.find(candidate => region2Of(candidate).length && !/stand-off/.test(candidate.label) && (({ contactFree, complete }) => contactFree && complete)(playMember(row, candidate)));
    assert.ok(member, `${name}: a completing member with a region-2 yielder`);
    const region2 = region2Of(member);
    const cleared = new Set();
    let checked = 0;
    playMember(row, member, { observe: (step, agents) => {
      for (const { id, control } of region2) {
        const self = agents.find(agent => agent.id === id), other = agents.find(agent => agent.id === control.j);
        if (!other || other.lane_id === "out2" && other.s_m - half >= gap) cleared.add(`${id}/${control.j}`);
        if (cleared.has(`${id}/${control.j}`) || !self || self.lane_id === "out2") continue;
        const seam = self.lane_id === "out1" ? 15 : self.lane_id === "ramp2" ? 30 : null;
        if (seam === null) continue; // still upstream of out1 (feeder or ramp): its region-2 line is further ahead
        assert.ok(self.s_m + half <= seam - control.d + 1e-6, `${name} step ${step}: ${id} front ${self.s_m + half} past ${seam - control.d} before ${control.j} cleared`);
        checked++;
      }
    } });
    assert.ok(checked > 0, `${name}: the region-2 line was exercised`);
  }
});

