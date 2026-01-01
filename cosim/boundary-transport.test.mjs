import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { InvalidBoundaryAction } from "../research/corridor-boundary.mjs";
import { SumoBoundarySession } from "./boundary-transport.mjs";
import { CMD, RESPONSE, TraciClient, VAR } from "./traci.mjs";

const simulation = tick => [{ response: RESPONSE.SIM, values: {
  [VAR.TIME]: tick * 0.1, [VAR.DEPARTED_IDS]: [], [VAR.ARRIVED_IDS]: [], [VAR.MIN_EXPECTED]: 0,
} }];

function harness({ advance, step, custody } = {}) {
  const counts = { sumo: 0, junction: 0 };
  const traci = {
    async step() { return advance ? advance(++counts.sumo) : simulation(++counts.sumo); },
    async get() { return "car"; },
  };
  const bridge = {
    step_s: 0.1,
    trips: new Map([["sumo:one", { sumo_id: "one" }]]),
    totals: { departed: 0, arrived: 0, removed: 0 },
    vehicles: new Map(),
    step(world, { observation }) {
      counts.junction++;
      const tick = observation.tick + 1;
      return step ? step(tick) : { action: { target_tick: tick },
        frame: { observation: { tick }, boundary: { requested: [], exited: [] } } };
    },
    record() { return { problems: [], active: 0, pending: 0 }; },
  };
  return { session: new SumoBoundarySession({ traci, bridge, world: {}, custody }), counts };
}

test("a rejected Junction action retries the acknowledged SUMO tick without a second SIMSTEP", async () => {
  let rejected = false;
  const { session, counts } = harness({ step(tick) {
    if (!rejected) {
      rejected = true;
      throw new InvalidBoundaryAction("controller action rejected");
    }
    return { action: { target_tick: tick }, frame: { observation: { tick }, boundary: { requested: [], exited: [] } } };
  } });
  await assert.rejects(session.stepJunction({ tick: 0 }), /awaiting SUMO/i);
  await session.advanceSumo(1);
  await assert.rejects(session.stepJunction({ tick: 0 }), InvalidBoundaryAction);
  await assert.rejects(session.advanceSumo(1), /already advanced/i);
  const { frame } = await session.stepJunction({ tick: 0 });
  assert.equal(frame.observation.tick, 1);
  await assert.rejects(session.stepJunction({ tick: 0 }), /expected tick 2/i);
  assert.deepEqual(counts, { sumo: 1, junction: 2 });
});

test("a concurrent caller cannot submit another SIMSTEP", async () => {
  let release;
  const { session, counts } = harness({ advance: tick => new Promise(resolve => { release = () => resolve(simulation(tick)); }) });
  const first = session.advanceSumo(1);
  try {
    await assert.rejects(session.advanceSumo(1), /in progress/i);
  } finally {
    release();
    await first;
  }
  assert.equal(counts.sumo, 1);
});

test("losing a SIMSTEP acknowledgement permanently stops that session", async () => {
  const disconnected = new Error("connection closed after advancing");
  const { session, counts } = harness({ advance() { throw disconnected; } });
  let terminal;
  await assert.rejects(session.advanceSumo(1), error => {
    terminal = error;
    return error.cause === disconnected && error.tick === 1 && error.stage === "SUMO advance" && error.lastCommittedTick === 0;
  });
  await assert.rejects(session.advanceSumo(1), error => error === terminal);
  await assert.rejects(session.stepJunction({ tick: 0 }), error => error === terminal);
  assert.deepEqual(counts, { sumo: 1, junction: 0 });
});

test("a SUMO reply carrying an unexpected clock cannot advance Junction", async () => {
  const { session, counts } = harness({ advance: tick => simulation(tick + 1) });
  await assert.rejects(session.advanceSumo(1), /unexpected SUMO clock/i);
  await assert.rejects(session.stepJunction({ tick: 0 }), /unexpected SUMO clock/i);
  assert.deepEqual(counts, { sumo: 1, junction: 0 });
});

test("a failure after Junction commits custody changes cannot cause either step to run twice", async () => {
  let removals = 0;
  const disconnected = new Error("connection closed after removing one");
  const custody = { async accept() { removals++; throw disconnected; } };
  const { session, counts } = harness({ custody, step(tick) {
    return { action: { target_tick: tick }, frame: { observation: { tick }, boundary: { requested: [{ id: "sumo:one" }], exited: [] } } };
  } });
  await session.advanceSumo(1);
  let terminal;
  await assert.rejects(session.stepJunction({ tick: 0 }), error => {
    terminal = error;
    return error.cause === disconnected && error.tick === 1 && error.stage === "ownership exchange";
  });
  await assert.rejects(session.stepJunction({ tick: 0 }), error => error === terminal);
  await assert.rejects(session.advanceSumo(2), error => error === terminal);
  assert.deepEqual(counts, { sumo: 1, junction: 1 });
  assert.equal(removals, 1);
});

test("only a drained one-way session can continue Junction without advancing SUMO", async () => {
  const { session, counts } = harness();
  await assert.rejects(session.stepJunction({ tick: 0 }, { sumoStopped: true }), /awaiting SUMO/i);
  await session.advanceSumo(1);
  await session.stepJunction({ tick: 0 });
  await session.stepJunction({ tick: 1 }, { sumoStopped: true });
  await assert.rejects(session.advanceSumo(3), /already stopped/i);
  assert.deepEqual(counts, { sumo: 1, junction: 2 });
});

for (const interrupt of ["late reply", "disconnect"]) {
  test(`TraCI prevents another command after a ${interrupt}`, {
    skip: process.env.TRAFSIM_LIVE_SUMO !== "1" && "Set TRAFSIM_LIVE_SUMO=1 to use the local loopback socket",
    timeout: 2_000,
  }, async () => {
    const commands = [];
    let socket;
    const server = createServer(peer => {
      socket = peer;
      let buffer = Buffer.alloc(0);
      peer.on("data", chunk => {
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length >= 4 && buffer.length >= buffer.readInt32BE()) {
          commands.push(buffer[5]);
          buffer = buffer.subarray(buffer.readInt32BE());
        }
        if (interrupt === "disconnect") peer.destroy();
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const client = new TraciClient({ requestTimeoutMs: 50 });
    try {
      await client.connect(server.address().port);
      const first = client.step(0.1);
      const fallback = delay(400, undefined, { ref: false }).then(() => { throw new Error("Test deadline elapsed"); });
      await assert.rejects(Promise.race([first, fallback]), interrupt === "late reply" ? /TraCI.*timed out/i : /TraCI connection closed/i);
      // Even if the reply eventually arrives, the request must not be used by a later command.
      if (interrupt === "late reply") socket.write(Buffer.from([0, 0, 0, 15, 7, CMD.SIMSTEP, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
      await assert.rejects(client.step(0.1), /TraCI.*(timed out|closed)/i);
      await assert.rejects(client.connect(server.address().port), /TraCI.*(timed out|closed)/i);
      assert.deepEqual(commands, [CMD.SIMSTEP]);
    } finally {
      socket?.destroy();
      await client.close().catch(() => {});
      await new Promise(resolve => server.close(resolve));
    }
  });
}
