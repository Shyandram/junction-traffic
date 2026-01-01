// T1 harness for the flagger (G19 Task 4; directors.test.mjs and the director-t1*/stress test files).
// Task 4 rulings: every seed runs under the automatic flagger and under trafficControl "none". Contacts with a body in
// the zone are classed: between the two directions, with the obstruction (anything static), within one direction.
// Hard gates per run: 0 contacts between directions, 0 attentive violations, 0 bad releases (a non-empty batch, or the served
// side still in the zone, at a release), 0 steps with both directions in the zone (fix round 4 ruling: a step made so
// solely by the body of a violator that crossed after the other side's release is reported with that violation, as
// violatorInZone, while bad releases are 0; any other such step is a director failure), 0 simultaneous_go_steps, both
// sides served, the longest gap between releases ≤ LIVENESS_S, and each side's longest wait with demand (from the
// end of its last go, or the start, to its next go) ≤ LIVENESS_S. Service (fix round 2 ruling): per side, the longest
// interval between that side's zone entries (a front crossing its entry line) while it has demand ≤ LIVENESS_S, and
// no dead go phase: every go with demand at its start has at least one entry of its side before the next go, unless
// it was closed by force or a wreck stood in the zone. Fix round 3 invariants: no go closes before min_go_s unless by
// force (shortGo), and no side is released that already meets its own close condition (releasedClosing).
// Approach contacts (Tasks 5+6 fix round 1 ruling): contacts between the two directions with no body in the zone and a
// party within detect_m short of its own stop position (on its approach, front not past its entry line): a driver
// stranded out of its lane on the far side's run-out is part of the conflict the flagger controls. Reported per run
// and gated like the classes below.
// Contacts against "none" (fix round 4 ruling): gated on the total over the six seed sets (T1_SETS), obstruction,
// same-direction and approach each separately, the flagger's total ≤ none's; per-set counts of 0–3 are noise and are only reported.
// Each set test pins its per-set counts to fixtures/director-t1-contacts.json (the runs are deterministic), and
// directors.test.mjs gates the total over that file, so the summed check needs no second run of the sets.
// Distraction (fix round 2 ruling): a violation is distracted when its driver was inside a distraction episode (the
// engine freezes its acceleration, engine.js distractedUntil) at any time within the stop horizon before the crossing,
// [t − (reaction + v/stopBrake + 1 s), t] with v the speed at the crossing and stopBrake the director's stop
// deceleration (directors.js); the rest are attentive and gated at 0. Distracted violations are reported, with the
// red-lamp crossings by drivers distracted within the same horizon (redLampRun, junction scene) for scale.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stopBrake } from "../directors.js";
import { DT, SandboxWorld } from "../engine.js";
import { SCENARIOS, settingsFor } from "../scenarios.js";

// max_go_s 45 s plus clearing the 94 m zone at a 1 m/s crawl, rounded up to 120 s → 165 s [derived].
export const LIVENESS_S = 165;
export const TUNING_SEEDS = [1, 2, 3, 5, 7, 11];
export const HELD_OUT_SEEDS = [4, 6, 8, 9, 10, 12, 13, 14];
// The six seed sets of the T1 gates: [seeds, settings, seconds]. Their tests: directors.test.mjs (tuning, tuningCalm),
// director-t1-held-out*.test.mjs, director-t1-stress*.test.mjs.
export const T1_SETS = {
  tuning: [TUNING_SEEDS, {}, 600],
  tuningCalm: [TUNING_SEEDS, { distractionRate: 0 }, 600],
  heldout: [HELD_OUT_SEEDS, {}, 600],
  heldoutCalm: [HELD_OUT_SEEDS, { distractionRate: 0 }, 600],
  stress1200: [TUNING_SEEDS, { eastRate: 1200, westRate: 1200 }, 900],
  stress1500_600: [TUNING_SEEDS, { eastRate: 1500, westRate: 600 }, 900],
};
export const CONTACTS_FIXTURE = new URL("../fixtures/director-t1-contacts.json", import.meta.url);
// G27 1b: the fixture's top-level sets are the "pre-g27" pins; its "g27-1b" block holds the same sets under "off".
export const pinnedContacts = (legacy = "pre-g27") => {
  const { "g27-1b": off, ...pre } = JSON.parse(readFileSync(CONTACTS_FIXTURE, "utf8"));
  if (legacy === "pre-g27") return pre;
  if (legacy === "off") return off;
  throw new Error(`pinnedContacts takes "pre-g27" or "off", got ${JSON.stringify(legacy)}`);
};

// Known failures (G27 1b Task 3, user decision 1, 2026-11-28; census-task-3.md "Known failures", K3-L1): under "off" these
// runs fail the liveness gates through the latent stalled-borrow lock at the obstruction (task-3-diagnosis.md §1, "Movers at
// dca344e" §1). Only their liveness gates are excused, and only under "off"; the safety gates stay hard for them, every
// other run keeps every gate, and a listed run that passes its liveness gates fails the set (the list must stay exact).
export const KNOWN_LIVENESS_OFF = Object.freeze({ heldout: Object.freeze([8]), heldoutCalm: Object.freeze([8]), stress1200: Object.freeze([3]) });

const SCENE = SCENARIOS.find(item => item.id === "obstacle");
const JUNCTION = SCENARIOS.find(item => item.id === "junction");

// The stop horizon before a crossing at speed v (fix round 2 ruling): reaction + v / stopBrake + 1 s [選擇, ruled].
export const stopHorizon = (agent, limits) => (agent.profile?.reaction ?? 0) + agent.v / stopBrake(agent, limits) + 1;

// Whether a driver crossing at `time` was distracted at any moment of [time − horizon, time]. Episodes start at or
// before now and each new one ends later than the last, so one overlaps that window exactly when the latest one ends
// after its start.
export const distractedWithin = (agent, time, horizon) => (agent?.distractedUntil ?? 0) > time - horizon;
const distractedAtCrossing = (w, agent) => !!agent &&
  distractedWithin(agent, w.time, stopHorizon(agent, w.physics ? w.driverLimits(agent) : null));
// One step's bodies in the zone ({ id, side }): "director" when both directions are in it without the excused violators,
// "violation" when only an excused violator's body makes it so, else null (fix round 4 ruling).
export function bothInZoneKind(bodies, excused) {
  if (new Set(bodies.map(body => body.side)).size < 2) return null;
  return new Set(bodies.filter(body => !excused.has(body.id)).map(body => body.side)).size < 2 ? "violation" : "director";
}

// A violator is excused when it crossed after the other side's release (that side released at `releasedAt`, still
// go or closing at the crossing).
export const excusedCrossing = (crossedAt, releasedAt) => releasedAt !== null && releasedAt <= crossedAt;

const world = (settings, options = {}) => new SandboxWorld(SCENE, settingsFor(SCENE, { seed: 7, maxFrames: 0, ...settings }), options);

// Within detect_m short of its own stop position, its front not past its entry line.
export function onApproach(zone, agent) {
  const g = zone.geometry(agent.route), front = agent.s + agent.length / 2;
  return !!g && front <= g.entryS && g.stopS - front <= zone.params.detect_m;
}

// The class of one contact event against `zone` (t1Run's classes; also T2's report-only counts): "approach" (between
// the two directions, no body in the zone, a party on its approach), "obstruction" (a body in the zone, a static party),
// "opposing" (a body in the zone, the two directions), "same" (a body in the zone, one direction), or null (elsewhere).
export function contactClass(w, zone, e) {
  const parties = e.agent_ids.map(id => w.agents.get(id));
  const movers = parties.filter(a => a && !a.static);
  if (!movers.some(a => zone.bodyInZone(a))) {
    return movers.length === parties.length && new Set(movers.map(a => zone.sideOf(a))).size > 1 && movers.some(a => onApproach(zone, a))
      ? "approach" : null;
  }
  if (parties.some(a => !a || a.static)) return "obstruction";
  return new Set(movers.map(a => zone.sideOf(a))).size > 1 ? "opposing" : "same";
}

// The zone of the automatic flagger of the obstacle scene for `seed`: the run's own under "flagger", else that of an
// empty reference world (the same geometry), so "none" runs are classed against the same zone.
export function t1Zone(w, seed, trafficControl) {
  return trafficControl === "flagger" ? w.directors.get("auto-east-166")
    : world({ trafficControl: "flagger", eastRate: 0, westRate: 0, seed, behaviourLegacy: w.settings.behaviourLegacy }).directors.get("auto-east-166");
}

// `options` (optional) is passed to the SandboxWorld constructor, e.g. { lateralArm: "diagnostic" } (G26 g26-residuals.mjs t1 --arm).
export function t1Run(seed, trafficControl, extra = {}, seconds = 600, options = {}) {
  const w = world({ eastRate: 900, westRate: 900, fidelity: "detailed", ...extra, seed, trafficControl }, options);
  const zone = t1Zone(w, seed, trafficControl);
  const out = { opposing: 0, approach: 0, obstruction: 0, same: 0, violations: 0, distractedViolations: 0, distractedContacts: 0,
    badReleases: 0, bothInZone: 0, violatorInZone: 0, longest: 0, longestWait: { A: 0, B: 0 }, longestBetweenEntries: { A: 0, B: 0 },
    deadGo: 0, deadGoAt: [], shortGo: 0, releasedClosing: 0, through: { A: 0, B: 0 } };
  let wasGo = false;
  let lastGo = 0;
  const excused = new Set(); // violators that crossed after the other side's release
  const fronts = new Map(), rears = new Map();
  const entrySince = { A: 0, B: 0 }; // the side's last zone entry, or the last moment it had no demand
  let go = null; // the go phase under way: { side, at, entries, demand, wreck }
  const endGo = reason => {
    if (go && go.demand && !go.entries && reason !== "forced" && !go.wreck) { out.deadGo++; out.deadGoAt.push([go.side, +go.at.toFixed(2), reason]); }
  };
  const waitingSince = { A: null, B: null }; // when the side last stopped being served while it had demand
  for (let i = 0; i < seconds / DT; i++) {
    const { events } = w.step({ observe: false });
    for (const e of events) {
      if (e.type === "director_violation") {
        out.violations++;
        const agent = w.agents.get(e.agent_id);
        const other = zone.sideOf(agent) === "A" ? "B" : "A";
        const released = zone.side === other && (zone.state === "go" || zone.state === "closing") ? zone.goSince : null;
        if (excusedCrossing(w.time, released)) excused.add(e.agent_id);
        if (distractedAtCrossing(w, agent)) out.distractedViolations++;
      }
      if (e.type !== "contact") continue;
      const kind = contactClass(w, zone, e);
      if (!kind) continue;
      out[kind]++;
      if (kind === "approach") continue;
      if (e.agent_ids.some(id => { const a = w.agents.get(id); return a && !a.static && a.distractedUntil > w.time; })) out.distractedContacts++;
    }
    // Zone entries (a front crossing its entry line) and completions (a tail past its exit line), per side.
    const entered = { A: false, B: false };
    for (const a of w.agents.values()) {
      if (a.static) continue;
      const g = zone.geometry(a.route);
      if (!g) continue;
      const front = a.s + a.length / 2, rear = a.s - a.length / 2;
      const before = fronts.get(a.id), rearBefore = rears.get(a.id);
      if (before !== undefined && before <= g.entryS && front > g.entryS) entered[g.side] = true;
      if (rearBefore !== undefined && rearBefore <= g.exitS && rear > g.exitS) out.through[g.side]++;
      fronts.set(a.id, front); rears.set(a.id, rear);
    }
    if (trafficControl !== "flagger") continue;
    const inZone = side => [...w.agents.values()].some(a => !a.static && zone.sideOf(a) === side && zone.bodyInZone(a));
    const phase = events.find(e => e.type === "single_lane_phase" && e.permitted_side);
    if (zone.state === "go") {
      if (!wasGo && phase && zone.closesAtOnce(phase.permitted_side)) out.releasedClosing++;
      wasGo = true;
    } else if (wasGo) {
      wasGo = false;
      if (zone.reason !== "forced" && w.time - zone.goSince < zone.params.min_go_s - 1e-9) out.shortGo++;
    }
    if (phase) {
      endGo(phase.reason);
      go = { side: phase.permitted_side, at: w.time, entries: 0, demand: zone.demand(phase.permitted_side), wreck: false };
    }
    if (go) { if (entered[go.side]) go.entries++; if (!go.wreck && zone.wreckInZone()) go.wreck = true; }
    for (const side of ["A", "B"]) {
      if (entered[side] || !zone.demand(side)) entrySince[side] = w.time;
      out.longestBetweenEntries[side] = Math.max(out.longestBetweenEntries[side], w.time - entrySince[side]);
    }
    if (phase) {
      if (zone.platoon.size || inZone(phase.permitted_side === "A" ? "B" : "A")) out.badReleases++;
      out.longest = Math.max(out.longest, w.time - lastGo); lastGo = w.time;
    }
    const kind = bothInZoneKind([...w.agents.values()].filter(a => !a.static && zone.bodyInZone(a)).map(a => ({ id: a.id, side: zone.sideOf(a) })), excused);
    if (kind === "director") out.bothInZone++;
    else if (kind === "violation") out.violatorInZone++;
    for (const side of ["A", "B"]) {
      const served = zone.state === "go" && zone.side === side;
      if (served || !zone.demand(side)) {
        if (waitingSince[side] !== null) out.longestWait[side] = Math.max(out.longestWait[side], w.time - waitingSince[side]);
        waitingSince[side] = null;
      } else waitingSince[side] ??= w.time;
    }
  }
  if (trafficControl === "flagger") {
    // Excused only while every release was clean.
    if (out.badReleases) { out.bothInZone += out.violatorInZone; out.violatorInZone = 0; }
    out.longest = Math.max(out.longest, w.time - lastGo);
    for (const side of ["A", "B"]) if (waitingSince[side] !== null) out.longestWait[side] = Math.max(out.longestWait[side], w.time - waitingSince[side]);
    out.metrics = w.metrics().directors["auto-east-166"];
  }
  return out;
}

// Runs one seed set under one setting, asserts the per-run gates, and returns the summary (for the report, with the
// set's contact counts under the flagger and under "none").
// `knownLiveness` (G27 1b): seeds whose liveness gates are a listed known failure (KNOWN_LIVENESS_OFF); their safety gates
// and invariants stay hard, and each must still fail liveness.
export function t1Check(seeds, extra = {}, seconds = 600, { knownLiveness = [] } = {}) {
  const sum = { flagger: { obstruction: 0, same: 0, approach: 0, distractedContacts: 0, violations: 0, distractedViolations: 0 },
    none: { obstruction: 0, same: 0, approach: 0, distractedContacts: 0 }, longest: 0, longestWait: 0, longestBetweenEntries: 0,
    approachBySeed: {} };
  for (const seed of seeds) {
    const f = t1Run(seed, "flagger", extra, seconds), n = t1Run(seed, "none", extra, seconds);
    const tag = `seed ${seed} ${JSON.stringify(extra)} ${JSON.stringify({ ...f, metrics: undefined })}`;
    assert.equal(f.opposing, 0, tag); assert.equal(f.violations - f.distractedViolations, 0, tag); assert.equal(f.badReleases, 0, tag);
    assert.equal(f.bothInZone, 0, tag); assert.equal(f.metrics.simultaneous_go_steps, 0, tag);
    assert.equal(f.shortGo, 0, tag); assert.equal(f.releasedClosing, 0, tag);
    // Liveness: both sides served, the longest gap between releases, each side's longest wait and gap between entries,
    // no dead go.
    const live = f.metrics.throughput_A > 0 && f.metrics.throughput_B > 0 && f.longest <= LIVENESS_S &&
      Math.max(f.longestWait.A, f.longestWait.B) <= LIVENESS_S && Math.max(f.longestBetweenEntries.A, f.longestBetweenEntries.B) <= LIVENESS_S &&
      f.deadGo === 0;
    if (knownLiveness.includes(seed)) {
      assert.ok(!live, `seed ${seed} is listed as a known liveness failure (KNOWN_LIVENESS_OFF, census-task-3.md K3-L1) but passed its liveness gates: remove it from the list. ${tag}`);
      sum.knownLiveness = [...(sum.knownLiveness ?? []), seed];
    } else {
      assert.ok(f.metrics.throughput_A > 0 && f.metrics.throughput_B > 0, tag); assert.ok(f.longest <= LIVENESS_S, tag);
      assert.ok(Math.max(f.longestWait.A, f.longestWait.B) <= LIVENESS_S, tag);
      assert.ok(Math.max(f.longestBetweenEntries.A, f.longestBetweenEntries.B) <= LIVENESS_S, tag);
      assert.equal(f.deadGo, 0, tag);
    }
    for (const key of CONTACT_CLASSES) { sum.flagger[key] += f[key]; sum.none[key] += n[key]; }
    sum.approachBySeed[seed] = { flagger: f.approach, none: n.approach };
    sum.flagger.distractedContacts += f.distractedContacts; sum.flagger.distractedViolations += f.distractedViolations;
    sum.flagger.violations += f.violations;
    sum.none.distractedContacts += n.distractedContacts;
    sum.longest = Math.max(sum.longest, f.longest);
    sum.longestWait = Math.max(sum.longestWait, f.longestWait.A, f.longestWait.B);
    sum.longestBetweenEntries = Math.max(sum.longestBetweenEntries, f.longestBetweenEntries.A, f.longestBetweenEntries.B);
  }
  return sum;
}

// The contact classes gated against "none" over the six sets.
export const CONTACT_CLASSES = ["obstruction", "same", "approach"];

// A set's contact counts, in the fixture's shape.
export const contactsOf = sum => Object.fromEntries(["flagger", "none"].map(arm =>
  [arm, Object.fromEntries(CONTACT_CLASSES.map(key => [key, sum[arm][key]]))]));

// Runs one of T1_SETS with the per-run gates and checks its contact counts against the pinned ones: a change in the
// counts means the fixture (and the summed gate over it) must be regenerated from this diagnostic, not that it failed.
// `legacy` (G27 1b): "pre-g27" runs the set under that flag against the top-level pins; "off" against the "g27-1b" block,
// with the KNOWN_LIVENESS_OFF runs of the set excused from the liveness gates only.
export function t1Set(id, legacy) {
  if (legacy !== "pre-g27" && legacy !== "off") throw new Error(`t1Set needs legacy "pre-g27" or "off", got ${JSON.stringify(legacy)}`);
  const [seeds, extra, seconds] = T1_SETS[id];
  const sum = t1Check(seeds, { ...extra, behaviourLegacy: legacy }, seconds, { knownLiveness: legacy === "off" ? KNOWN_LIVENESS_OFF[id] ?? [] : [] });
  assert.deepEqual(contactsOf(sum), pinnedContacts(legacy)[id],
    `set ${id} (${legacy}): contacts differ from fixtures/director-t1-contacts.json; update the entry to ${JSON.stringify(contactsOf(sum))} and rerun the summed gate`);
  return sum;
}

// The contacts gate (fix round 4 ruling; approach added in Tasks 5+6 fix round 1): over all six sets, each class
// separately, flagger ≤ none.
export function contactsTotal(pinned) {
  const total = Object.fromEntries(["flagger", "none"].map(arm => [arm, Object.fromEntries(CONTACT_CLASSES.map(key => [key, 0]))]));
  for (const id of Object.keys(T1_SETS)) {
    assert.ok(pinned[id], `set ${id} missing from the contacts fixture`);
    for (const arm of ["flagger", "none"]) for (const key of CONTACT_CLASSES) {
      assert.ok(Number.isInteger(pinned[id][arm][key]), `set ${id} ${arm} ${key} missing from the contacts fixture`);
      total[arm][key] += pinned[id][arm][key];
    }
  }
  return total;
}

// Red-lamp crossings on the signalized junction scene (engine red_light_violation), split by whether the driver was
// distracted within the same stop horizon before the crossing: the reference for the distracted director violations.
export function redLampRun(seed, extra = {}, seconds = 600) {
  const w = new SandboxWorld(JUNCTION, settingsFor(JUNCTION, { seed, maxFrames: 0, fidelity: "detailed", ...extra }));
  const out = { red: 0, distracted: 0 };
  for (let i = 0; i < seconds / DT; i++) {
    const { events } = w.step({ observe: false });
    for (const e of events) {
      if (e.type !== "red_light_violation") continue;
      out.red++;
      if (distractedAtCrossing(w, w.agents.get(e.agent_id))) out.distracted++;
    }
  }
  return out;
}
