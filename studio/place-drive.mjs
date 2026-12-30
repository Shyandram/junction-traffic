// A person drives one car during a run at a real place (docs/superpowers/specs/2026-12-25-drive-real-places-design.md; the outside
// interface is port/). The place is the one a replay was cut from; the run is a port episode of it, one tick per control, in a worker
// (studio/place-drive-host.mjs). Studio server only: nothing of this is in the static export.
import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { PLACES } from "./js/places.js";
import { killTree } from "./lab/execute.mjs";
import { findRunPackage } from "./place-run.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const refuse = (message, status = 400) => Object.assign(new Error(message), { status });

export const MAX_DRIVES = 4;
export const IDLE_MS = 10 * 60_000; // a page that went away without saying so
export const LIMITS = Object.freeze({ speed_mps: 33.4, accel_min: -6, accel_max: 3, offset_m: 3.5, steer_rad: 0.6 });
export const TRAFFIC = ["none", "trips", "quiet", "normal", "peak"];
// ASSUMED: one radar at the front bumper, the shape of port/place.test.mjs.
const RADAR = { id: "front-radar", type: "radar", mount: { position_m: [2, 0, 0.6] }, period_ticks: 1, range_m: 100,
  half_fov_rad: 1, half_vertical_fov_rad: 0.2 };

// The place a package was cut from, as port/place.mjs takes it, or why it cannot be driven.
export function placeSpec(record, exists = path => existsSync(resolve(root, path))) {
  const settings = record?.settings, snapshot = record?.snapshot?.path;
  if (!settings || !snapshot) return { reason: "這份重播沒有地點紀錄，不能開車。" };
  if (settings.turn_calendar || settings.freeway_region) return { reason: "帶日曆管制或高速公路區域的匯入還不能開車。" };
  const origin = record.input?.parsed?.origin, half = settings.half_size_m;
  const original = record.snapshot.original_path ?? snapshot;
  // A listed place that is a stated rectangle is imported by those bounds; any other drawn region cannot be driven.
  const same = (a, b) => ["minlat", "minlon", "maxlat", "maxlon"].every(key => Math.abs(a?.[key] - b?.[key]) < 1e-6);
  const known = PLACES.find(place => place.snapshots[0]?.path === original &&
    (place.bounds ? same(place.bounds, settings.bounds) : !settings.bounds && place.halfSizeM === half));
  if (settings.bounds && !known) return { reason: "框選區域匯入的地點還不能開車；請用「地點」的方形範圍匯入。" };
  const traffic = TRAFFIC.includes(settings.demand?.level) ? settings.demand.level : "trips";
  const shared = { seed: Number.isSafeInteger(settings.seed) ? settings.seed : 1, traffic, pedestrians: settings.pedestrians || "none" };
  if (known) return { spec: { id: known.id, ...shared }, snapshot: original };
  if (!origin || !Number.isFinite(half)) return { reason: "這份重播沒有地點中心和範圍，不能開車。" };
  const surroundings = `${dirname(snapshot)}/surroundings.json`;
  return { snapshot, spec: { area: { lat: origin.lat, lon: origin.lon, half_size_m: half, snapshot,
    ...(exists(surroundings) && { surroundings }), ...(settings.drivingSide && { driving_side: settings.drivingSide }) }, ...shared } };
}

// Steering wheel and pedals: all three every tick, so that a released pedal is said to be 0 (the port holds what is not said).
function pedalsOf({ mode: _, steer_rad, throttle, brake, ...others }) {
  if (Object.keys(others).length) throw refuse("用方向盤與踏板開時，沒有換道和偏移指令。");
  if (!(typeof steer_rad === "number" && Math.abs(steer_rad) <= LIMITS.steer_rad)) throw refuse(`轉角需在 ±${LIMITS.steer_rad} rad 內。`);
  for (const value of [throttle, brake]) if (!(typeof value === "number" && value >= 0 && value <= 1)) throw refuse("油門和煞車需在 0～1。");
  return { steer_rad, throttle, brake };
}

// Who drives the coming tick, as the port's action. Out of range is refused, not clipped. Under "target" and "pedal" the core keeps no
// distance and stops at no light or sign for the car (native/core/world/world.cpp, advance_controlled_agent): the page says so.
export function actionOf(control) {
  if (control === null || typeof control !== "object") throw refuse("操控指令無效。");
  if (control.mode === "pedals") return pedalsOf(control);
  // A lane change and a place inside the lane go with any of the three: the core moves the car over, whoever holds the speed.
  const { offset_m: offset, lane_change: zone } = control;
  if (offset !== undefined && !(typeof offset === "number" && Math.abs(offset) <= LIMITS.offset_m)) throw refuse(`車道內偏移需在 ±${LIMITS.offset_m} 公尺內。`);
  if (zone !== undefined && !(typeof zone === "string" && zone && zone.length <= 300)) throw refuse("換道指令無效。");
  const aside = { ...(offset !== undefined && { lateral_target_m: offset }), ...(zone !== undefined && { lane_change_zone_id: zone }) };
  if (control.mode === "auto") return Object.keys(aside).length ? aside : null; // the core drives
  if (control.mode === "target") {
    const v = control.speed_mps;
    if (!(typeof v === "number" && v >= 0 && v <= LIMITS.speed_mps)) throw refuse(`目標速度需在 0～${LIMITS.speed_mps} m/s。`);
    return { target_speed_mps: v, ...aside };
  }
  if (control.mode === "pedal") {
    const a = control.accel_mps2;
    if (!(typeof a === "number" && a >= LIMITS.accel_min && a <= LIMITS.accel_max)) throw refuse(`加減速需在 ${LIMITS.accel_min}～${LIMITS.accel_max} m/s²。`);
    return { acceleration_mps2: a, ...aside };
  }
  throw refuse("操控模式無效。");
}

// One host process per drive. ask() resolves with its answer; close() lets it close its core, and kills the group if it does not.
export function startHost({ cliPath }) {
  const child = fork(fileURLToPath(new URL("./place-drive-host.mjs", import.meta.url)), [], {
    detached: true, stdio: ["ignore", "inherit", "inherit", "ipc"], env: { ...process.env, JUNCTION_DRIVE_CLI: cliPath } });
  const waiting = new Map();
  let next = 0, gone = false;
  const exited = new Promise(done => {
    const end = () => {
      gone = true;
      for (const { reject } of waiting.values()) reject(refuse("駕駛程序已結束。", 500));
      waiting.clear();
      done();
    };
    child.once("exit", end);
    child.once("error", end);
  });
  child.on("message", ({ id, progress, result, error }) => {
    const found = waiting.get(id);
    if (progress) return found?.onProgress?.(progress);
    waiting.delete(id);
    if (error === undefined) found?.resolve(result);
    else found?.reject(Object.assign(refuse(error, 422), { fromHost: true }));
  });
  return {
    pid: child.pid,
    exited,
    ask: (type, body, onProgress) => new Promise((resolvePromise, reject) => {
      if (gone) return reject(refuse("駕駛程序已結束。", 500));
      waiting.set(++next, { resolve: resolvePromise, reject, onProgress });
      child.send({ id: next, type, ...body }, error => error && reject(refuse("駕駛程序已結束。", 500)));
    }),
    close: () => {
      if (gone) return exited;
      child.send({ type: "close" }, () => {});
      const timer = setTimeout(() => killTree(child, "SIGKILL"), 2000); // a host busy in warm-up reads no message
      return exited.then(() => clearTimeout(timer));
    },
  };
}

const reason = message => /no car route/u.test(message) ? "這個入口到不了這個出口，請換一個。" : "這個地點目前無法準備駕駛。";

const LEVELS = ["route", "pedals"];

export function createPlaceDrive({ runs, coreCli, spawn = startHost, idleMs = IDLE_MS } = {}) {
  const drives = new Map(); // id -> { host, note, timer, busy }
  const jobs = new Map();
  const asking = new Set(); // hosts that only list entries and exits

  function host() {
    const cliPath = coreCli();
    if (!cliPath) throw refuse("找不到 C++ 核心（JUNCTION_CORE_CLI 沒有設定），不能開車。", 503);
    return spawn({ cliPath });
  }

  async function packagePlace(run) {
    if (typeof run !== "string" || !/^[A-Za-z0-9._-]+\.jsonl$/u.test(run)) throw refuse("重播名稱無效。");
    const directory = await findRunPackage(runs, run);
    if (!directory) return { reason: "找不到這份重播的匯入套件，所以不能開車。" };
    const record = await readFile(join(directory, "studio-run.json"), "utf8").then(JSON.parse).catch(() => null);
    return placeSpec(record);
  }

  async function available(run) {
    const found = await packagePlace(run);
    if (found.reason) return { reason: found.reason };
    return coreCli() ? { ok: true, traffic: found.spec.traffic } : { reason: "找不到 C++ 核心，不能開車。" };
  }

  // The ways of the place as the chosen traffic builds it: without traffic volumes its lanes are planned differently.
  async function ends({ run, traffic }) {
    const found = await packagePlace(run);
    if (found.reason) throw refuse(found.reason);
    if (traffic !== undefined && !TRAFFIC.includes(traffic)) throw refuse("車流量不在可選範圍。");
    if (asking.size >= MAX_DRIVES) throw refuse("同時準備的工作太多，請稍後再試。", 429);
    const one = host();
    asking.add(one);
    const timer = setTimeout(() => one.close(), 120_000);
    try {
      const spec = { ...found.spec, ...(traffic && { traffic }) };
      return { ...await one.ask("ends", { spec, snapshot: found.snapshot }), traffic: spec.traffic };
    } catch (error) {
      throw refuse(reason(error.message), 422);
    } finally {
      clearTimeout(timer);
      asking.delete(one);
      one.close();
    }
  }

  function close(id) {
    const drive = drives.get(id);
    if (!drive) return { closed: false };
    drives.delete(id);
    clearTimeout(drive.timer);
    drive.host.close();
    return { closed: true };
  }

  const touch = (id, drive) => {
    clearTimeout(drive.timer);
    drive.timer = setTimeout(() => close(id), idleMs);
    drive.timer.unref?.();
  };

  async function start({ run, entry, exit, traffic, radar, replaces, level = "route" }) {
    const found = await packagePlace(run);
    if (found.reason) throw refuse(found.reason);
    if (traffic !== undefined && !TRAFFIC.includes(traffic)) throw refuse("車流量不在可選範圍。");
    if (!LEVELS.includes(level)) throw refuse("操控方式無效。");
    for (const lane of [entry, exit]) if (lane !== undefined && (typeof lane !== "string" || lane.length > 200)) throw refuse("入口或出口無效。");
    if (typeof replaces === "string") close(replaces); // one run per page
    if (drives.size >= MAX_DRIVES) throw refuse("同時開車的工作階段已達上限。", 429);
    const spec = { ...found.spec, ...(entry && { entry }), ...(exit && { exit }), ...(traffic && { traffic }), visibility: true,
      ...(radar === true && { range_sensors: [RADAR] }) };
    const id = randomBytes(8).toString("hex");
    const drive = { host: host(), busy: false, level,
      note: { osm: found.snapshot, driven_by_hand: true, source_run: run, ...(level === "pedals" && { driven_with: "steering_and_pedals" }) } };
    drives.set(id, drive);
    drive.host.exited.then(() => close(id));
    const job = { status: "running" };
    jobs.set(id, job);
    drive.host.ask("start", { spec, level }, ([n, of, text]) => { job.step = { n, of, text }; }).then(
      opened => { touch(id, drive); Object.assign(job, { status: "done", opened: { id, ...opened, radar: radar === true, level } }); },
      error => { Object.assign(job, { status: "failed", error: reason(error.message) }); close(id); });
    return { jobId: id };
  }

  function job(id) {
    const found = jobs.get(id);
    if (!found) throw refuse("找不到這項準備工作。", 404);
    if (found.status !== "running") jobs.delete(id);
    return found;
  }

  const driveOf = id => {
    const drive = drives.get(id);
    if (!drive) throw refuse("找不到這趟駕駛（可能閒置太久已關閉）。", 404);
    touch(id, drive);
    return drive;
  };

  async function step(id, { control }) {
    const action = actionOf(control);
    const drive = driveOf(id);
    // Chosen at the start (the port's action level); the other kind of control is not this drive's.
    if ((control.mode === "pedals") !== (drive.level === "pedals")) throw refuse("操控方式在開始時決定，這趟不能換。");
    if (drive.busy) throw refuse("上一步還沒走完。", 409);
    drive.busy = true;
    try {
      return await drive.host.ask("step", { action });
    } catch (error) {
      // The core refused or died: the drive is over, what was driven can still be saved.
      if (error.fromHost) return { frame: null, obs: null, end: { reason: "engine_error" } };
      throw error;
    } finally {
      drive.busy = false;
    }
  }

  async function save(id) {
    const drive = driveOf(id);
    const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
    return drive.host.ask("save", { directory: runs, name: `${stamp.slice(0, 8)}-${stamp.slice(8)}-manual-drive-${id}.jsonl`, note: drive.note });
  }

  async function closeAll() {
    const all = [...drives.values()].map(drive => drive.host);
    [...drives.keys()].forEach(close);
    await Promise.all([...all, ...asking].map(one => one.close()));
  }
  return { available, ends, start, job, step, save, close, closeAll };
}
