// Carrying on a finished run of an imported place so that a lane can be closed while it goes (design:
// docs/superpowers/specs/2026-12-24-place-lane-closure-design.md). A core session is opened on a copy of the run's own package, run on
// to the moment on screen, and then steps as the sandbox does (/core-sandbox/<id>/step). Every change is recorded beside the package.
import { randomBytes } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { derivePackage } from "./place-closures.mjs";
import { findRunPackage } from "./place-run.mjs";

const refuse = (message, status = 400) => Object.assign(new Error(message), { status });
const exists = path => stat(path).then(() => true, () => false);

// The package of a replay and why it cannot be carried on, or its manifest.
export async function placePackage(runs, name) {
  const directory = await findRunPackage(runs, name);
  if (!directory) return { reason: "找不到這份重播的匯入套件，所以不能接續模擬。" };
  const manifest = await readFile(join(directory, "manifest.json"), "utf8").then(JSON.parse).catch(() => null);
  if (!manifest) return { reason: "匯入套件讀不到 manifest。" };
  const closed = manifest.closed_loop ?? {};
  if (closed.boundary_exchange || await exists(join(directory, "actions.jsonl")) || await exists(join(directory, "physics-sidecar.jsonl"))) {
    return { reason: "這是舊格式的套件（帶逐步邊界紀錄），不能接續模擬。請重新匯入這個地點。" };
  }
  if (closed.behaviour?.start_response || closed.behaviour_set) return { reason: "這個套件用了核心不能和即時調整併用的行為設定，不能接續模擬。" };
  return { directory, manifest };
}

export function createPlaceLive({ runs, manager }) {
  const jobs = new Map();
  const sessions = new Map(); // session id -> { closed: Set of lanes, record, file, writing }

  function start({ run, tick }) {
    if (typeof run !== "string" || !/^[A-Za-z0-9._-]+\.jsonl$/u.test(run)) throw refuse("重播名稱無效。");
    if (!Number.isInteger(tick) || tick < 0) throw refuse("時間點必須是非負整數 tick。");
    const id = randomBytes(8).toString("hex");
    const abort = new AbortController();
    const job = { id, status: "running", tick: 0, target: tick, abort, opened: null, error: null };
    jobs.set(id, job);
    open(job, run, tick).then(opened => { job.status = "done"; job.opened = opened; }, error => { job.status = "failed"; job.error = error.message; });
    return { jobId: id };
  }

  async function open(job, run, tick) {
    const found = await placePackage(runs, run);
    if (found.reason) throw refuse(found.reason);
    if (tick >= found.manifest.duration_ticks) throw refuse("這一刻已經是模擬的結尾。");
    const live = join(found.directory, "live");
    if (!await exists(join(live, "manifest.json"))) await derivePackage(found.directory, live);
    const opened = await manager.open({ packageDir: live, skipTo: tick, signal: job.abort.signal, onProgress: at => { job.tick = at; },
      onClose: () => sessions.delete(opened?.id) });
    const file = join(found.directory, `closures-${opened.id}.json`);
    sessions.set(opened.id, { closed: new Set(opened.frame.observation?.closed_lane_ids ?? []), lanes: new Set(opened.scene.map.lanes.map(lane => lane.id)),
      file, record: { run, package: "live", ticks: found.manifest.duration_ticks, changes: [] }, writing: Promise.resolve() });
    return opened;
  }

  function job(id) {
    const found = jobs.get(id);
    if (!found) throw refuse("找不到這項接續工作。", 404);
    const { status, tick, target, error, opened } = found;
    if (status !== "running") jobs.delete(id);
    return { status, tick, target, ...(error && { error }), ...(status === "done" && { opened }) };
  }

  function cancel(id) {
    jobs.get(id)?.abort.abort();
    return { cancelled: true };
  }

  // Close or open one lane at the next step of the session; recorded with the tick the core took it.
  function change(sessionId, body) {
    const session = sessions.get(sessionId);
    if (!session) throw refuse("找不到這個接續中的工作階段。", 404);
    const close = body.close ?? null, open = body.open ?? null;
    const lane = close ?? open;
    if ((close === null) === (open === null) || !session.lanes.has(lane)) throw refuse("要封閉或重新開放哪一條車道？");
    if (close !== null && session.closed.has(lane)) throw refuse("這條車道已經封閉。");
    if (open !== null && !session.closed.has(lane)) throw refuse("這條車道沒有封閉。");
    const action = close !== null ? "close" : "open";
    const queued = manager.queueControls(sessionId, { controls: [{ kind: "lane_closures", [action]: [lane] }], kinds: ["lane_closures"],
      label: `${close !== null ? "封閉" : "重新開放"}車道`, onApplied: tick => {
        session.record.changes.push({ tick, [action]: [lane] });
        session.writing = session.writing.then(() => writeFile(session.file, `${JSON.stringify(session.record, null, 2)}\n`)).catch(() => {});
      } });
    if (close !== null) session.closed.add(lane); else session.closed.delete(lane);
    return { queued: true, ...queued, label: close !== null ? "封閉車道" : "重新開放車道" };
  }

  const flush = () => Promise.all([...sessions.values()].map(session => session.writing));

  return { start, job, cancel, change, flush };
}
