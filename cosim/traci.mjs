// Minimal TraCI client for SUMO (no Python, no dependencies).
// Covers what the boundary bridge needs: version, step, subscriptions to
// vehicle and traffic light variables, a few getters, and close.
// Protocol: https://sumo.dlr.de/docs/TraCI/Protocol.html (big-endian).

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, Socket } from "node:net";
import { resolve } from "node:path";

export const CMD = {
  GETVERSION: 0x00, SIMSTEP: 0x02, CLOSE: 0x7f,
  GET_VEHICLE: 0xa4, GET_TL: 0xa2, GET_SIM: 0xab, GET_LANE: 0xa3, GET_PERSON: 0xae,
  SET_VEHICLE: 0xc4, SET_ROUTE: 0xc6, SET_SIM: 0xcb, SET_PERSON: 0xce,
  SUBSCRIBE_VEHICLE: 0xd4, SUBSCRIBE_TL: 0xd2, SUBSCRIBE_SIM: 0xdb,
};
export const RESPONSE = { VEHICLE: 0xe4, TL: 0xe2, SIM: 0xeb };
export const VAR = {
  ID_LIST: 0x00, SPEED: 0x40, MAXSPEED: 0x41, POSITION: 0x42, ANGLE: 0x43, LENGTH: 0x44,
  VEHICLECLASS: 0x49, WIDTH: 0x4d, TYPE: 0x4f, ROAD_ID: 0x50, LANE_ID: 0x51, LANE_INDEX: 0x52,
  EDGES: 0x54, LANEPOSITION: 0x56, SPEED_FACTOR: 0x5e, TIME: 0x66, ROUTE_INDEX: 0x69,
  DISTANCE: 0x84, DEPARTED_IDS: 0x74, ARRIVED_IDS: 0x7a, MIN_EXPECTED: 0x7d, ALLOWED_SPEED: 0xb7, LATERAL_LANE_POSITION: 0xb8, HEIGHT: 0xbc,
  DEPARTED_PERSON_IDS: 0x25, ARRIVED_PERSON_IDS: 0x27, PERSON_STAGE: 0xc0, PERSON_STAGES_REMAINING: 0xc2,
  TL_RED_YELLOW_GREEN_STATE: 0x20, TL_CONTROLLED_LINKS: 0x27,
};
const TYPE = { POSITION2D: 0x01, POSITION3D: 0x03, UBYTE: 0x07, BYTE: 0x08, INTEGER: 0x09, DOUBLE: 0x0b,
  STRING: 0x0c, STRINGLIST: 0x0e, COMPOUND: 0x0f, COLOR: 0x11 };

class Writer {
  #parts = [];
  ubyte(value) { const buffer = Buffer.alloc(1); buffer.writeUInt8(value); this.#parts.push(buffer); return this; }
  int(value) { const buffer = Buffer.alloc(4); buffer.writeInt32BE(value); this.#parts.push(buffer); return this; }
  double(value) { const buffer = Buffer.alloc(8); buffer.writeDoubleBE(value); this.#parts.push(buffer); return this; }
  string(value) { const bytes = Buffer.from(value, "utf8"); this.int(bytes.length); this.#parts.push(bytes); return this; }
  bytes() { return Buffer.concat(this.#parts); }
}

class Reader {
  constructor(buffer, offset = 0) { this.buffer = buffer; this.offset = offset; }
  get done() { return this.offset >= this.buffer.length; }
  ubyte() { return this.buffer.readUInt8(this.offset++); }
  byte() { return this.buffer.readInt8(this.offset++); }
  int() { const value = this.buffer.readInt32BE(this.offset); this.offset += 4; return value; }
  double() { const value = this.buffer.readDoubleBE(this.offset); this.offset += 8; return value; }
  string() {
    const length = this.int();
    const value = this.buffer.toString("utf8", this.offset, this.offset + length);
    this.offset += length;
    return value;
  }
  stringList() { return Array.from({ length: this.int() }, () => this.string()); }
  typed() {
    const type = this.ubyte();
    switch (type) {
      case TYPE.POSITION2D: return [this.double(), this.double()];
      case TYPE.POSITION3D: return [this.double(), this.double(), this.double()];
      case TYPE.UBYTE: return this.ubyte();
      case TYPE.BYTE: return this.byte();
      case TYPE.INTEGER: return this.int();
      case TYPE.DOUBLE: return this.double();
      case TYPE.STRING: return this.string();
      case TYPE.STRINGLIST: return this.stringList();
      case TYPE.COLOR: return [this.ubyte(), this.ubyte(), this.ubyte(), this.ubyte()];
      case TYPE.COMPOUND: return Array.from({ length: this.int() }, () => this.typed());
      default: throw new Error(`Unsupported TraCI type 0x${type.toString(16)}`);
    }
  }
  /** A command header: returns { id, end } where end is the offset after the command. */
  command() {
    const start = this.offset;
    let length = this.ubyte();
    if (length === 0) length = this.int();
    const id = this.ubyte();
    return { id, end: start + length };
  }
}

function command(id, content = Buffer.alloc(0)) {
  const short = 2 + content.length;
  if (short <= 255) return Buffer.concat([Buffer.from([short, id]), content]);
  const header = Buffer.alloc(6);
  header.writeUInt8(0, 0);
  header.writeInt32BE(6 + content.length, 1);
  header.writeUInt8(id, 5);
  return Buffer.concat([header, content]);
}

export class TraciError extends Error {}

export class TraciConnectionError extends TraciError {}

export async function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

export class TraciClient {
  #socket;
  #chunks = [];
  #buffered = 0;
  #waiters = [];
  #closed = false;
  #failure;
  #requestTimeoutMs;
  #connectTimeoutMs;
  #launchConfig;
  #simulationVariables;
  process = null;
  stderr = "";

  constructor({ requestTimeoutMs = 30_000, connectTimeoutMs = 1_000 } = {}) {
    for (const [label, value] of Object.entries({ requestTimeoutMs, connectTimeoutMs })) {
      if (!Number.isInteger(value) || value < 1 || value > 2 ** 31 - 1) throw new RangeError(`Invalid TraCI ${label}`);
    }
    this.#requestTimeoutMs = requestTimeoutMs;
    this.#connectTimeoutMs = connectTimeoutMs;
  }

  /** Start SUMO with --remote-port and connect to it. */
  static async launch(sumo, args, { cwd, retries = 60, requestTimeoutMs, connectTimeoutMs, pinRoute = false, routeSha256 } = {}) {
    const client = new TraciClient({ requestTimeoutMs, connectTimeoutMs });
    const port = await freePort();
    const fixedArgs = [...args];
    let route;
    if (pinRoute) {
      const flags = fixedArgs.flatMap((arg, index) => arg === "--route-files" || arg === "-r" ? [index] : []);
      const file = flags.length === 1 ? fixedArgs[flags[0] + 1] : undefined;
      if (!cwd || typeof file !== "string" || !file || file.includes(",")) throw new TraciError("Route pinning requires one explicit SUMO route file");
      const routePath = resolve(cwd, file);
      const digest = createHash("sha256").update(await readFile(routePath)).digest("hex");
      if (routeSha256 !== undefined && digest !== routeSha256) throw new TraciError("SUMO route file differs from the checkpoint launch digest");
      route = { pinRoute, routePath, routeSha256: digest };
    }
    client.#launchConfig = { sumo, args: fixedArgs, cwd, retries, requestTimeoutMs, connectTimeoutMs, ...route };
    const child = spawn(sumo, [...fixedArgs, "--remote-port", String(port)], { cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    client.process = child;
    child.stdout.on("data", chunk => { client.stderr += chunk; });
    child.stderr.on("data", chunk => { client.stderr += chunk; });
    let spawnFailure;
    child.once("error", error => { spawnFailure = error; });
    for (let attempt = 0; attempt < retries; attempt++) {
      if (spawnFailure) throw new TraciConnectionError(`Could not launch SUMO: ${spawnFailure.message}`, { cause: spawnFailure });
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new TraciConnectionError(`SUMO exited (${child.exitCode ?? child.signalCode}) before TraCI connected:\n${client.stderr}`);
      }
      try {
        await client.connect(port);
        return client;
      } catch {
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
    child.kill();
    throw new TraciConnectionError(`Could not connect to SUMO on port ${port}:\n${client.stderr}`);
  }

  connect(port, host = "127.0.0.1") {
    if (this.#closed || this.#socket) return Promise.reject(this.#failure ?? new TraciConnectionError("A TraCI client cannot reopen its connection"));
    return new Promise((resolve, reject) => {
      const socket = new Socket();
      socket.setNoDelay(true);
      const fail = error => {
        clearTimeout(timer);
        socket.destroy();
        reject(error);
      };
      const timer = setTimeout(() => fail(new TraciConnectionError("TraCI connection attempt timed out")), this.#connectTimeoutMs);
      socket.once("error", fail);
      socket.connect(port, host, () => {
        clearTimeout(timer);
        socket.removeListener("error", fail);
        socket.on("error", error => this.#fail(new TraciConnectionError(`TraCI socket error: ${error.message}`, { cause: error })));
        socket.on("close", () => this.#fail(new TraciConnectionError("TraCI connection closed")));
        socket.on("data", chunk => this.#receive(chunk));
        this.#socket = socket;
        resolve();
      });
    });
  }

  assertConnected() {
    if (this.#closed || !this.#socket || this.#socket.destroyed || this.process?.exitCode != null || this.process?.signalCode != null) {
      throw this.#failure ?? new TraciConnectionError("TraCI connection is closed");
    }
  }

  #fail(error) {
    if (this.#failure) return;
    this.#failure = error;
    this.#closed = true;
    for (const waiter of this.#waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.#socket?.destroy();
  }

  #receive(chunk) {
    this.#chunks.push(chunk);
    this.#buffered += chunk.length;
    while (this.#waiters.length && this.#buffered >= 4) {
      const head = this.#chunks.length === 1 ? this.#chunks[0] : Buffer.concat(this.#chunks);
      this.#chunks = [head];
      const length = head.readInt32BE(0);
      if (length < 4) return this.#fail(new TraciConnectionError("Invalid TraCI message length"));
      if (head.length < length) return;
      const message = head.subarray(4, length);
      const rest = head.subarray(length);
      this.#chunks = rest.length ? [rest] : [];
      this.#buffered = rest.length;
      const { resolve, timer } = this.#waiters.shift();
      clearTimeout(timer);
      resolve(message);
    }
  }

  /** Send one message with one or more commands; returns a Reader positioned after the status of the first command. */
  async #request(commands) {
    this.assertConnected();
    const body = Buffer.concat(commands);
    const header = Buffer.alloc(4);
    header.writeInt32BE(4 + body.length);
    const reply = new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.#fail(new TraciConnectionError(`TraCI reply timed out after ${this.#requestTimeoutMs} ms`)),
        this.#requestTimeoutMs);
      this.#waiters.push({ resolve, reject, timer });
    });
    this.#socket.write(Buffer.concat([header, body]));
    return new Reader(await reply);
  }

  static #status(reader, expected) {
    const { id, end } = reader.command();
    const result = reader.ubyte();
    const description = reader.string();
    reader.offset = end;
    if (id !== expected) throw new TraciError(`TraCI status for 0x${id.toString(16)}, expected 0x${expected.toString(16)}`);
    if (result !== 0x00) throw new TraciError(`TraCI command 0x${expected.toString(16)} failed: ${description}`);
  }

  async version() {
    const reader = await this.#request([command(CMD.GETVERSION)]);
    TraciClient.#status(reader, CMD.GETVERSION);
    const { end } = reader.command();
    const api = reader.int();
    const name = reader.string();
    reader.offset = end;
    return { api, name };
  }

  static #subscriptionResponses(reader) {
    const results = [];
    for (let count = reader.int(); count > 0; count--) {
      const { id, end } = reader.command();
      const objectId = reader.string();
      const values = {};
      for (let variables = reader.ubyte(); variables > 0; variables--) {
        const variable = reader.ubyte();
        const status = reader.ubyte();
        const value = reader.typed();
        if (status !== 0x00) throw new TraciError(`Subscription ${objectId} variable 0x${variable.toString(16)}: ${value}`);
        values[variable] = value;
      }
      reader.offset = end;
      results.push({ response: id, id: objectId, values });
    }
    return results;
  }

  /** Advance SUMO to `time` seconds and return the subscription results. */
  async step(time = 0) {
    const reader = await this.#request([command(CMD.SIMSTEP, new Writer().double(time).bytes())]);
    TraciClient.#status(reader, CMD.SIMSTEP);
    return TraciClient.#subscriptionResponses(reader);
  }

  async #subscribe(cmd, objectId, variables, begin = 0, end = 1e15) {
    const content = new Writer().double(begin).double(end).string(objectId).ubyte(variables.length);
    for (const variable of variables) content.ubyte(variable);
    const reader = await this.#request([command(cmd, content.bytes())]);
    TraciClient.#status(reader, cmd);
    if (reader.done) return null;
    // The reply carries the current values, in the same layout as a step's subscription result.
    const { end: stop } = reader.command();
    reader.string();
    const values = {};
    for (let count = reader.ubyte(); count > 0; count--) {
      const variable = reader.ubyte();
      const status = reader.ubyte();
      const value = reader.typed();
      if (status !== 0x00) throw new TraciError(`Subscription ${objectId} variable 0x${variable.toString(16)}: ${value}`);
      values[variable] = value;
    }
    reader.offset = stop;
    return values;
  }

  subscribeVehicle(id, variables) { return this.#subscribe(CMD.SUBSCRIBE_VEHICLE, id, variables); }
  subscribeTrafficLight(id, variables) { return this.#subscribe(CMD.SUBSCRIBE_TL, id, variables); }
  async subscribeSimulation(variables) {
    const values = await this.#subscribe(CMD.SUBSCRIBE_SIM, "", variables);
    this.#simulationVariables = [...variables];
    return values;
  }

  get(cmd, variable, objectId = "") { return this.#get(cmd, variable, objectId); }

  async #get(cmd, variable, objectId, parameters = Buffer.alloc(0)) {
    const content = Buffer.concat([new Writer().ubyte(variable).string(objectId).bytes(), parameters]);
    const reader = await this.#request([command(cmd, content)]);
    TraciClient.#status(reader, cmd);
    const { end } = reader.command();
    reader.ubyte();
    reader.string();
    const value = reader.typed();
    reader.offset = end;
    return value;
  }

  async #set(cmd, variable, id, payload) {
    const body = Buffer.concat([new Writer().ubyte(variable).string(id).bytes(), payload.bytes()]);
    const reader = await this.#request([command(cmd, body)]);
    TraciClient.#status(reader, cmd);
  }

  async removeVehicle(id) {
    await this.#subscribe(CMD.SUBSCRIBE_VEHICLE, id, []);
    // SUMO's TraCI removal notification must not be counted as a destination arrival.
    await this.#set(CMD.SET_VEHICLE, 0x81, id, new Writer().ubyte(TYPE.BYTE).ubyte(3));
  }

  async addRoute(id, edges) {
    const payload = new Writer().ubyte(TYPE.STRINGLIST).int(edges.length);
    for (const edge of edges) payload.string(edge);
    await this.#set(CMD.SET_ROUTE, 0x80, id, payload);
  }

  async addVehicle(id, { route_id, type_id, lane, station_m, speed_mps, speed_factor, depart_s }) {
    const payload = new Writer().ubyte(TYPE.COMPOUND).int(14);
    for (const value of [route_id, type_id, depart_s === undefined ? "now" : depart_s.toFixed(6), String(lane), String(station_m), String(speed_mps),
      "current", "max", "current", "", "", ""]) payload.ubyte(TYPE.STRING).string(value);
    payload.ubyte(TYPE.INTEGER).int(0).ubyte(TYPE.INTEGER).int(0);
    await this.#set(CMD.SET_VEHICLE, 0x85, id, payload);
    await this.setVehicleSpeedFactor(id, speed_factor);
  }

  async setVehicleSpeedFactor(id, speed_factor) {
    await this.#set(CMD.SET_VEHICLE, VAR.SPEED_FACTOR, id, new Writer().ubyte(TYPE.DOUBLE).double(speed_factor));
  }

  async setVehicleSpeed(id, speed_mps) {
    await this.#set(CMD.SET_VEHICLE, VAR.SPEED, id, new Writer().ubyte(TYPE.DOUBLE).double(speed_mps));
  }

  async getPersonStage(id, index = 0, { details = false } = {}) {
    const stage = await this.#get(CMD.GET_PERSON, VAR.PERSON_STAGE, id, new Writer().ubyte(TYPE.INTEGER).int(index).bytes());
    if (!Array.isArray(stage) || stage.length !== 13) throw new TraciError(`Invalid TraCI person stage: ${id}`);
    const [type, vehicle_type, line, destination_stop_id, edges, travel_time_s, cost, length_m, intended, departure_time_s,
      departure_pos_m, arrival_pos_m, description] = stage;
    return { type, destination_stop_id, edges, departure_pos_m, arrival_pos_m,
      ...(details && { vehicle_type, line, travel_time_s, cost, length_m, intended, departure_time_s, description }) };
  }

  get launchConfig() { return this.#launchConfig && structuredClone(this.#launchConfig); }
  get simulationVariables() { return this.#simulationVariables && [...this.#simulationVariables]; }

  saveState(file) { return this.#set(CMD.SET_SIM, 0x95, "", new Writer().ubyte(TYPE.STRING).string(file)); }

  async removePerson(id) {
    await this.#set(CMD.SET_PERSON, 0x81, id, new Writer().ubyte(TYPE.BYTE).ubyte(3));
  }

  async addWalkingPerson(id, { type_id, edges, depart_pos_m, arrival_pos_m, speed_mps, continuation = [] }) {
    if (!Array.isArray(continuation) || continuation.some(stage => stage?.kind !== "walk" && stage?.kind !== "wait")) {
      throw new TraciError(`Unsupported pedestrian continuation for ${id}`);
    }
    const add = new Writer().ubyte(TYPE.COMPOUND).int(4).ubyte(TYPE.STRING).string(type_id)
      .ubyte(TYPE.STRING).string(edges[0]).ubyte(TYPE.DOUBLE).double(-3).ubyte(TYPE.DOUBLE).double(depart_pos_m);
    await this.#set(CMD.SET_PERSON, 0x80, id, add);
    await this.#appendPersonWalk(id, { edges, arrival_pos_m, speed_mps });
    for (const stage of continuation) {
      if (stage.kind === "wait") {
        const wait = new Writer().ubyte(TYPE.COMPOUND).int(4).ubyte(TYPE.INTEGER).int(1)
          .ubyte(TYPE.DOUBLE).double(stage.duration_s).ubyte(TYPE.STRING).string(stage.activity).ubyte(TYPE.STRING).string("");
        await this.#set(CMD.SET_PERSON, 0xc4, id, wait);
      } else await this.#appendPersonWalk(id, stage);
    }
  }

  async #appendPersonWalk(id, { edges, arrival_pos_m, duration_s = -1, speed_mps = -1 }) {
    const walk = new Writer().ubyte(TYPE.COMPOUND).int(6).ubyte(TYPE.INTEGER).int(2).ubyte(TYPE.STRINGLIST).int(edges.length);
    for (const edge of edges) walk.string(edge);
    walk.ubyte(TYPE.DOUBLE).double(arrival_pos_m).ubyte(TYPE.DOUBLE).double(duration_s).ubyte(TYPE.DOUBLE).double(speed_mps)
      .ubyte(TYPE.STRING).string("");
    await this.#set(CMD.SET_PERSON, 0xc4, id, walk);
  }

  async close() {
    try {
      // Skip only the CLOSE request on a dropped connection; still release the socket and the child process.
      if (!this.#closed && this.#socket && !this.#socket.destroyed) {
        const reader = await this.#request([command(CMD.CLOSE)]);
        TraciClient.#status(reader, CMD.CLOSE);
      }
    } finally {
      this.#closed = true;
      this.#socket?.destroy();
      if (this.process && this.process.exitCode === null && this.process.signalCode === null) {
        await new Promise(resolve => {
          const timer = setTimeout(() => { this.process.kill(); resolve(); }, 5000);
          this.process.once("exit", () => { clearTimeout(timer); resolve(); });
        });
      }
    }
  }
}
