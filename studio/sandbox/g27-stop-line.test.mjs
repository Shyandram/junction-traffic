// G27 phase 1b Task 3: the sandbox stop-line double count (inventory S-85, Ruling R16). A junction stop line passes
// through a vertex of the route polyline, so path.crossings hits both segments and route() listed the line twice; the
// second copy has no movement. "pre-g27" keeps that; "off" merges the hits of one line. Every world states
// settings.behaviourLegacy explicitly.
import assert from "node:assert/strict";
import test from "node:test";

import { DT, SandboxWorld } from "./engine.js";
import { driverProfile } from "./profiles.js";
import { SCENARIOS, settingsFor } from "./scenarios.js";

const JUNCTION = SCENARIOS.find(item => item.id === "junction");
const world = (legacy, settings = {}) =>
  new SandboxWorld(JUNCTION, settingsFor(JUNCTION, { seed: 7, maxFrames: 0, behaviourLegacy: legacy, ...settings }));
// The distinct demand routes of the junction scene (84 route options, 12 distinct routes).
const routesOf = w => [...new Map(w.demand.flatMap(entry => (Array.isArray(entry.route[0]) ? entry.route : [entry.route]))
  .map(ids => [ids.join(">"), ids])).values()].map(ids => w.route(ids));
const realStops = route => route.stops.filter(stop => !stop.virtual);

test("legacy junction routes list the stop line twice at s = 106.8", t => {
  const routes = routesOf(world("pre-g27"));
  assert.equal(routes.length, 12);
  const pairs = new Set();
  for (const route of routes) {
    const stops = realStops(route);
    assert.equal(stops.length, 2, route.key);
    assert.equal(stops[0].id, stops[1].id, route.key);
    for (const stop of stops) assert.ok(Math.abs(stop.s - 106.8) < 1e-9, `${route.key} s ${stop.s}`);
    assert.equal(stops.filter(stop => stop.movement).length, 1, route.key);
    pairs.add(JSON.stringify([stops[0].s, stops[1].s, stops[1].s - stops[0].s]));
  }
  t.diagnostic(`stop pairs [s0, s1, s1 - s0]: ${[...pairs].join(" ")}`);
});

// One car runs the red line of a route whose group is red now and for the next 10 s.
function redCrossing(legacy) {
  const w = world(legacy, { demandScale: 0, pedestrianScale: 0 });
  const route = routesOf(w).find(item => {
    const group = realStops(item)[0].group;
    return w.signalState[group] === "red" && w.signals[group].cycle[0][0] === "red" && w.signals[group].cycle[0][1] > 10;
  });
  assert.ok(route, "a route on red");
  const stop = realStops(route)[0];
  const profile = { ...driverProfile("car", w.settings, w.rng), ignoresRed: true };
  w.spawnAgent("car", route, profile, 8, null);
  const car = [...w.agents.values()].at(-1);
  car.s = stop.s - car.length / 2 - 12; // test fixture, not a model value: the front 12 m short of the line
  Object.assign(car, route.path.offsetPose(car.s, car.d));
  const events = [];
  const violationsBefore = w.stats.violations;
  for (let i = 0; i < Math.round(6 / DT); i++) events.push(...w.step({ observe: false }).events);
  assert.ok(car.s + car.length / 2 > stop.s + 1, "the car crossed the line");
  return { events: events.filter(e => e.type === "red_light_violation" && e.agent_id === car.id), violations: w.stats.violations - violationsBefore };
}

test("legacy counts a red crossing twice", () => {
  const legacy = redCrossing("pre-g27");
  assert.equal(legacy.events.length, 2);
  assert.equal(legacy.violations, 2);
  const fixed = redCrossing("off");
  assert.equal(fixed.events.length, 1);
  assert.equal(fixed.violations, 1);
});

// Turn-on-red at the junction (setting of the G26 batch-A review, g26-impl sdd batch-A-review.md:156-160): seed 7,
// rules.junctions.J1.turnOnRed, 900 s. For every driver who made the turn-on-red full stop, the state of the lamp when
// its front crosses that stop line.
function turnOnRed(legacy) {
  const w = world(legacy, { rules: { junctions: { J1: { turnOnRed: true } } } });
  const stopped = new Map(); // agent id -> stop line id
  const crossed = { red: 0, other: 0 };
  const fronts = new Map();
  for (let i = 0; i < Math.round(900 / DT); i++) {
    const { events } = w.step({ observe: false });
    for (const e of events) if (e.type === "stop_sign_full_stop" && e.turn_on_red) stopped.set(e.agent_id, e.stop_line_id);
    for (const [id, stopId] of stopped) {
      const agent = w.agents.get(id);
      if (!agent) { stopped.delete(id); continue; }
      const stop = agent.route.stops.find(item => item.id === stopId);
      const front = agent.s + agent.length / 2;
      const before = fronts.get(id) ?? front;
      fronts.set(id, front);
      if (before < stop.s && front >= stop.s) {
        if (w.controlFor(stop.group, stop.lane)?.state === "red") crossed.red++; else crossed.other++;
        stopped.delete(id);
      }
    }
  }
  return crossed;
}

test("legacy turn-on-red stoppers all cross on green; deduplicated, the reported share returns", t => {
  const legacy = turnOnRed("pre-g27");
  t.diagnostic(`pre-g27: ${JSON.stringify(legacy)}`);
  assert.equal(legacy.red, 0);
  assert.equal(legacy.other, 19);
  const fixed = turnOnRed("off");
  t.diagnostic(`off: ${JSON.stringify(fixed)}`);
  assert.ok(fixed.red >= 1, JSON.stringify(fixed));
});

test("off routes list each stop line once, carrying the movement", () => {
  for (const route of routesOf(world("off"))) {
    const stops = realStops(route);
    assert.equal(stops.length, 1, route.key);
    assert.ok(stops[0].movement, route.key);
    assert.ok(Math.abs(stops[0].s - 106.8) < 1e-9, route.key);
  }
});
