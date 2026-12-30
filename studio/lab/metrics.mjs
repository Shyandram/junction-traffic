// Metric adapters: turn core stdout, replay JSONL and result-json files into { name, value, unit, source } rows.
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { createAccidentLog } from "../js/accident-accounting.js";

export const IDENTITY_KEYS = ["condition", "variant", "capacity", "mode", "case", "id", "name"];
export const MAX_METRICS = 5000;
const RESULT_SCHEMA = "junction-result-v1";

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isLabel = (v) => typeof v === "string" || (typeof v === "number" && Number.isFinite(v));
const join = (path, segment) => (path ? `${path}.${segment}` : segment);

// First identity key present on every element with distinct scalar values; null means label by index.
function identityKey(items) {
  if (items.length === 0 || !items.every(isPlainObject)) return null;
  return IDENTITY_KEYS.find((key) => {
    const seen = new Set();
    for (const item of items) {
      if (!Object.hasOwn(item, key) || !isLabel(item[key])) return false;
      seen.add(String(item[key]));
    }
    return seen.size === items.length;
  }) ?? null;
}

// Keep finite numbers and booleans (as 0/1); strings such as hashes carry no measurement.
export function flattenNumeric(value) {
  const metrics = [];
  let truncated = false;

  // Returns false once the cap is hit so every caller unwinds without more work.
  function push(name, v) {
    if (metrics.length >= MAX_METRICS) { truncated = true; return false; }
    metrics.push({ name, value: v });
    return true;
  }

  function walk(node, path, skipKey) {
    if (typeof node === "boolean") return !path || push(path, node ? 1 : 0);
    if (typeof node === "number") return !path || !Number.isFinite(node) || push(path, node);
    if (Array.isArray(node)) {
      const key = identityKey(node);
      for (let i = 0; i < node.length; i++) {
        const ok = key === null
          ? walk(node[i], `${path}[${i}]`)
          : walk(node[i], join(path, `${key}=${node[i][key]}`), key);
        if (!ok) return false;
      }
      return true;
    }
    if (isPlainObject(node)) {
      for (const [k, v] of Object.entries(node)) {
        if (k === skipKey) continue;
        if (!walk(v, join(path, k))) return false;
      }
    }
    return true;
  }

  walk(value, "");
  return { metrics, truncated };
}

const MAX_JSON_CANDIDATES = 200;

// End offset (exclusive) of the JSON value opening at `start`, or -1 if the text ends first.
// Tracks string literals and escapes so braces inside strings do not count.
function valueEnd(text, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{" || c === "[") depth++;
    else if ((c === "}" || c === "]") && --depth === 0) return i + 1;
  }
  return -1;
}

// The core prints progress lines before its final JSON document and may print a summary after it,
// so take the last column-0 `{`/`[` that opens a complete document. Bounded so a killed run's noisy
// stdout cannot stall the server.
export function lastJson(text) {
  if (typeof text !== "string") return null;
  const parseDocument = (source) => {
    try {
      const parsed = JSON.parse(source);
      return parsed !== null && typeof parsed === "object" ? parsed : undefined;
    } catch { return undefined; }
  };
  const whole = parseDocument(text);
  if (whole !== undefined) return whole;
  const starts = [];
  for (let at = 0; at < text.length;) {
    if (text[at] === "{" || text[at] === "[") starts.push(at);
    const next = text.indexOf("\n", at);
    if (next === -1) break;
    at = next + 1;
  }
  for (let k = starts.length - 1, tried = 0; k >= 0 && tried < MAX_JSON_CANDIDATES; k--, tried++) {
    const end = valueEnd(text, starts[k]);
    if (end === -1) continue;
    const parsed = parseDocument(text.slice(starts[k], end));
    if (parsed !== undefined) return parsed;
  }
  return null;
}

export function tagMetrics(list, source) {
  return list.map(({ name, value }) => ({ name, value, unit: null, source }));
}

// Streams the file: recordings can be large, and only counters are kept. Unparsable lines are skipped and their
// count passed to onSkipped, so a caller can warn that the counts may be short.
export async function replayMetrics(path, { onSkipped } = {}) {
  const events = new Map();
  const seenType = new Map();   // agent id -> type
  let finalAgents = 0;
  let firstNs = null;
  let lastNs = null;
  let frames = 0;
  let skipped = 0;
  // What became of the vehicles, counted as the Studio's replay results count it.
  let log = createAccidentLog(), logged = false;
  const asked = new Set(), spawned = new Set(), left = new Set();
  const lines = createInterface({ input: createReadStream(path, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { skipped++; continue; }
    if (isPlainObject(row) && row.type === "scene" && row.manifest?.step_ns > 0) log = createAccidentLog({ stepS: row.manifest.step_ns / 1e9 });
    if (!isPlainObject(row) || row.type !== "frame" || !isPlainObject(row.observation)) continue;
    frames++;
    const { agents, time_ns: ns } = row.observation;
    if (Number.isFinite(ns)) { firstNs ??= ns; lastNs = ns; }
    const list = Array.isArray(agents) ? agents.filter((a) => isPlainObject(a) && a.id != null) : [];
    finalAgents = list.length;
    for (const agent of list) {
      if (!seenType.has(agent.id)) seenType.set(agent.id, typeof agent.type === "string" ? agent.type : "unknown");
    }
    for (const event of Array.isArray(row.events) ? row.events : []) {
      const type = isPlainObject(event) && typeof event.type === "string" ? event.type : "unknown";
      events.set(type, (events.get(type) ?? 0) + 1);
      if (type === "arrival_requested") asked.add(event.agent_id);
      else if (type === "spawn") spawned.add(event.agent_id);
      else if (type === "despawn" && event.reason === "route_completed") left.add(event.agent_id);
    }
    if (Number.isFinite(row.observation.tick)) {
      logged = true;
      log.observe({ observation: { ...row.observation, agents: list }, events: (Array.isArray(row.events) ? row.events : []).filter(isPlainObject) });
    }
  }
  if (skipped) onSkipped?.(skipped);
  if (frames === 0) return [];
  const byType = new Map();
  for (const type of seenType.values()) byType.set(type, (byType.get(type) ?? 0) + 1);
  const row = (name, value, unit = "count") => ({ name, value, unit, source: "replay" });
  const sorted = (map) => [...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const out = [
    ...sorted(events).map(([type, n]) => row(`events.${type}`, n)),
    row("agents.seen", seenType.size),
    ...sorted(byType).map(([type, n]) => row(`agents.seen.${type}`, n)),
    row("agents.final", finalAgents),
  ];
  // only a recording that numbers its steps says enough for these
  if (logged) {
    const flow = log.result();
    out.push(row("flow.finished", [...left].filter(id => seenType.has(id) && seenType.get(id) !== "pedestrian").length),
      ...(asked.size ? [row("flow.not_entered", [...asked].filter(id => !spawned.has(id)).length)] : []),
      row("flow.stuck_at_end", flow.stuck_at_end), row("flow.incidents", flow.with_accidents.incidents));
  }
  if (firstNs !== null) out.push(row("duration_s", (lastNs - firstNs) / 1e9, "s"));
  return out;
}

// Strict on purpose: a core that claims the schema but writes a bad value must fail the run, not be guessed at.
export async function readResultMetrics(path) {
  let doc;
  try { doc = JSON.parse(await readFile(path, "utf8")); } catch (error) {
    throw new Error(`無法讀取 result-json：${error.message}`);
  }
  if (!isPlainObject(doc) || doc.schema !== RESULT_SCHEMA) throw new Error(`result-json 的 schema 不是 ${RESULT_SCHEMA}`);
  if (!Array.isArray(doc.metrics)) throw new Error("result-json 缺少 metrics 陣列");
  const names = new Set();
  return doc.metrics.map((m, i) => {
    if (!isPlainObject(m) || typeof m.name !== "string" || m.name === "") throw new Error(`result-json metrics[${i}] 缺少名稱`);
    if (typeof m.value !== "number" || !Number.isFinite(m.value)) throw new Error(`result-json 量測值 ${m.name} 不是有限數值`);
    if (m.unit != null && typeof m.unit !== "string") throw new Error(`result-json 量測值 ${m.name} 的單位不是字串`);
    if (names.has(m.name)) throw new Error(`result-json 量測值名稱重複：${m.name}`);
    names.add(m.name);
    return { name: m.name, value: m.value, unit: m.unit ?? null, source: "result-json" };
  });
}
