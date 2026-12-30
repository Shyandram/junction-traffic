import { openReplayFile, openReplayUrl } from "../sources/replay.js";
import { runDisplayTitle, runOptionLabel } from "./run-label.js";
import { el } from "./forms.js";

const formatSeconds = seconds => `${seconds.toFixed(1)} s`;
const elapsed = source => source.time - source.duration.start;
const duration = source => source.duration.end - source.duration.start;
const hashOf = source => typeof source?.sha256 === "string" ? source.sha256.toLowerCase() : null;
const validPoint = point => Array.isArray(point) && point.length >= 2 && point.every(Number.isFinite);

function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])]));
}

function recordedSite({ manifest, map }) {
  const frames = [map.coordinate_frame, manifest?.coordinate_frame].filter(Boolean);
  const sources = [manifest?.source, map.import_metadata?.source].filter(source => /^(OpenStreetMap|OSM)$/i.test(source?.provider));
  const site = manifest?.site_id;
  const frame = frames[0] && JSON.stringify(ordered(frames[0]));
  const snapshot = hashOf(sources[0]);
  if (typeof site !== "string" || !site || !frames[0]?.axes || !/^[a-f0-9]{64}$/.test(snapshot ?? "")) return null;
  if (frames.some(item => JSON.stringify(ordered(item)) !== frame) ||
    sources.some(item => hashOf(item) !== snapshot)) return null;
  return { site, frame, snapshot };
}

function routeDefinitions({ manifest, map }) {
  const generation = manifest?.generation;
  if (generation?.version !== "site-osm-v1" || manifest.closed_loop?.model !== "lane-following-v1") return null;
  const routes = generation.routes ?? [generation.route];
  if (!Array.isArray(routes) || !routes.length || !Array.isArray(map.lanes)) return null;
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const arrivals = new Set(), completions = new Set();
  const transferExits = new Map();
  const demandRoutes = [];
  let entriesRecorded = true, exitsRecorded = true;
  const internalCrashBoundary = generation.traffic_profile === "crash" &&
    manifest.closed_loop.external_flow === true && manifest.closed_loop.boundary_exchange === "synchronous-v1";
  for (const route of routes) {
    const byType = Object.entries(route?.lane_ids_by_type ?? {}).sort(([a], [b]) => a.localeCompare(b));
    if (!byType.length) return null;
    for (const [type, path] of byType) {
      if (!Array.isArray(path) || !path.length) return null;
      const entry = lanes.get(path[0])?.centerline_m?.[0];
      const exit = lanes.get(path.at(-1))?.centerline_m?.at(-1);
      if (validPoint(entry)) arrivals.add(JSON.stringify([type, path[0], entry]));
      else entriesRecorded = false;
      if (validPoint(exit)) {
        completions.add(JSON.stringify([type, path.at(-1), exit]));
        if (internalCrashBoundary) {
          if (!transferExits.has(type)) transferExits.set(type, []);
          transferExits.get(type).push(exit);
        }
      } else exitsRecorded = false;
    }
    demandRoutes.push([route.desired_mps, byType]);
  }
  const profile = generation.traffic_profile ?? "single";
  return {
    arrivals: entriesRecorded ? JSON.stringify([...arrivals].sort()) : null,
    completions: exitsRecorded ? JSON.stringify([...completions].sort()) : null,
    transferExits,
    demand: Number.isSafeInteger(generation.trips) ? JSON.stringify([
      generation.trips, generation.vehicles_per_hour ?? (profile === "peak" ? "peak" : "regular"),
      generation.motorcycle_percent ?? (profile === "single" ? "single" : "mixed"), demandRoutes,
    ]) : null,
  };
}

function profileFor(source) {
  const scenes = source.scenes.map(scene => ({ site: recordedSite(scene), routes: routeDefinitions(scene),
    seed: scene.manifest?.generation?.seed ?? null }));
  const profile = scenes[0];
  if (!profile?.site || scenes.some(scene => JSON.stringify(scene.site) !== JSON.stringify(profile.site))) return null;
  for (const key of ["arrivals", "completions", "demand"]) {
    if (profile.routes && scenes.some(scene => scene.routes?.[key] !== profile.routes[key])) profile.routes[key] = null;
  }
  if (scenes.some(scene => scene.seed !== profile.seed)) profile.seed = null;
  return { ...profile, sceneRoutes: scenes.map(scene => scene.routes) };
}

function recordedTrips(source, profile) {
  const arrivals = new Map(), completions = new Map(), removals = new Map();
  if (!source.eventsRecorded) return { arrivals: null, completions: null };
  let completionReasonsRecorded = true;
  for (const { time, raw, frameIndex } of source.events) {
    if (!/^site-trip-[1-9]\d*$/.test(raw?.agent_id ?? "") || !Number.isFinite(time)) continue;
    if (raw.type !== "spawn" && raw.type !== "despawn" && raw.type !== "vehicle_cleared") continue;
    let completed = raw.type === "despawn" && raw.reason === "route_completed";
    if (raw.type === "despawn" && raw.reason === "boundary_transfer") {
      // Accident scenarios use synchronous flow to inject the crash vehicles. Internal transfers at
      // the declared route end are the same background destination as ordinary route completion.
      const sceneIndex = source.frames[frameIndex]?.sceneIndex;
      const exits = profile.sceneRoutes[sceneIndex]?.transferExits.get(raw.agent_type);
      const position = raw.position_m;
      completed = !raw.boundary_external && validPoint(position) && !!exits?.some(exit =>
        Math.hypot(exit[0] - position[0], exit[1] - position[1], (exit[2] ?? 0) - (position[2] ?? 0)) <= 1e-6);
      completionReasonsRecorded &&= completed;
    } else if (raw.type === "despawn" && !raw.reason) completionReasonsRecorded = false;
    const events = raw.type === "spawn" ? arrivals : completed ? completions : removals;
    events.set(raw.agent_id, Math.min(time, events.get(raw.agent_id) ?? Infinity));
  }
  const start = source.duration.start;
  const times = events => [...events].filter(([, time]) => time >= start).map(([, time]) => time - start).sort((a, b) => a - b);
  for (const [id, time] of completions) {
    if ((removals.get(id) ?? Infinity) <= time) completions.delete(id);
  }
  return { arrivals: times(arrivals), completions: completionReasonsRecorded ? times(completions) : null };
}

function countThrough(times, time) {
  let left = 0, right = times.length;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (times[middle] <= time + 1e-9) left = middle + 1;
    else right = middle;
  }
  return left;
}

export function compareReplays(a, b) {
  const profiles = [profileFor(a), profileFor(b)];
  if (!profiles.every(Boolean)) return { compatible: false, message: "重播缺少一致的場址、座標框架或 OSM 快照雜湊。" };
  const [first, second] = profiles;
  if (first.site.site !== second.site.site) return { compatible: false, message: "場址不同，無法共用地圖比較。" };
  if (first.site.frame !== second.site.frame) return { compatible: false, message: "座標框架不同，無法共用地圖比較。" };
  if (first.site.snapshot !== second.site.snapshot) return { compatible: false, message: "OSM 快照不同，無法共用地圖比較。" };
  const sharedDuration = Math.min(duration(a), duration(b));
  const trips = [recordedTrips(a, first), recordedTrips(b, second)];
  const bothDefined = key => first.routes?.[key] && first.routes[key] === second.routes?.[key] &&
    trips.every(events => events[key] !== null);
  const arrivalsComparable = bothDefined("arrivals");
  const completionsComparable = bothDefined("completions");
  const seeds = profiles.map(profile => profile.seed);
  return {
    compatible: true, sharedDuration, seeds,
    seedDiffers: seeds.every(seed => seed !== null) && seeds[0] !== seeds[1],
    demandDiffers: !!first.routes?.demand && !!second.routes?.demand && first.routes.demand !== second.routes.demand,
    demandKnown: !!first.routes?.demand && !!second.routes?.demand,
    countsAt(time) {
      const through = Math.max(0, Math.min(sharedDuration, time));
      return {
        arrivals: arrivalsComparable ? trips.map(events => countThrough(events.arrivals, through)) : null,
        completions: completionsComparable ? trips.map(events => countThrough(events.completions, through)) : null,
      };
    },
  };
}

// The counts run to where the replay is. At the start they are all zero, which looks like two empty runs.
export function clockText(time) {
  return time > 0 ? `統計至經過時間 ${formatSeconds(time)}`
    : "統計隨時間累計，目前在開頭：拖曳下面的時間。";
}

// The elapsed time the counts are read at. `state`: { at: the panel's own time, followed: the viewed replay's last seen }. A replay
// that has moved (played, or taken to a time by 查看) sets it; one only loaded, standing at its start, does not.
export function countingTime(state, { viewed, syncing, end }) {
  if (viewed !== null && viewed !== state.followed && (viewed > 0 || syncing)) state.at = viewed;
  state.followed = viewed;
  return Math.max(0, Math.min(end, state.at ?? end));
}

export function playbackForComparison(previous, next, sharedDuration) {
  const time = previous ? Math.max(0, Math.min(sharedDuration, elapsed(previous))) : 0;
  if (previous) next.setRate(previous.rate);
  next.seek(next.duration.start + time);
  if (previous?.playing && time < sharedDuration) next.play();
  else next.pause();
  return time;
}

export class ComparisonPanel {
  constructor(host, { currentSource, onView }) {
    this.currentSource = currentSource;
    this.onView = onView;
    this.runs = [];
    this.syncing = false;
    this.slots = ["A", "B"].map(label => this.makeSlot(label));
    this.status = el("p", { class: "comparison-status hint", role: "status" });
    this.clock = el("p", { class: "hint" });
    this.counting = { at: null, followed: null };
    this.slider = el("input", { type: "range", class: "comparison-time", min: "0", step: "0.1", "aria-label": "統計到哪個時間", oninput: event => {
      this.counting.at = Number(event.target.value);
      const viewed = this.syncing ? this.selectedSource() : null;
      if (viewed) {
        viewed.pause();
        viewed.seek(viewed.duration.start + this.counting.at);
        this.counting.followed = elapsed(viewed);
      }
      this.update();
    } });
    this.arrivals = el("p");
    this.completions = el("p");
    this.leave = el("button", { type: "button", text: "結束同步播放", hidden: true, onclick: () => {
      this.syncing = false;
      this.update();
    } });
    this.results = el("div", { class: "comparison-results" }, this.clock, this.slider, this.arrivals, this.completions);
    host.append(el("div", { class: "comparison-panel" },
      el("div", { class: "comparison-slots" }, this.slots.map(slot => slot.node)),
      el("div", { class: "comparison-controls", role: "group", "aria-label": "比較地圖" }, this.slots.map(slot => slot.view), this.leave),
      this.status, this.results));
    this.setRuns([]);
    this.refresh();
  }

  makeSlot(label) {
    const slot = { label, source: null, osm: null, request: 0, loading: false };
    slot.saved = el("select", { "aria-label": `${label} 組已儲存重播` });
    slot.open = el("button", { type: "button", text: `載入 ${label}`, disabled: true, onclick: () => {
      const run = this.runs.find(item => item.name === slot.saved.value);
      if (run) this.load(slot, progress => openReplayUrl(`/studio-api/runs/${encodeURIComponent(run.name)}`, run.name, progress), run.osm);
    } });
    slot.saved.addEventListener("change", () => { slot.open.disabled = !slot.saved.value; });
    slot.current = el("button", { type: "button", text: "使用目前重播", onclick: () => {
      const source = this.currentSource();
      if (source?.kind === "replay") this.load(slot, () => source, this.runs.find(run => run.name === source.name)?.osm);
    } });
    const file = el("input", { type: "file", accept: ".jsonl,.ndjson", "aria-label": `${label} 組本機 JSONL`, onchange: event => {
      const chosen = event.target.files[0];
      event.target.value = "";
      if (chosen) this.load(slot, progress => openReplayFile(chosen, progress));
    } });
    slot.view = el("button", { type: "button", text: `查看 ${label}`, "aria-pressed": "false", onclick: () => this.view(slot) });
    slot.info = el("p", { class: "hint", role: "status", text: "尚未載入重播。" });
    slot.node = el("fieldset", { class: "comparison-slot" }, el("legend", { text: `${label} 組` }),
      el("div", { class: "comparison-controls" }, slot.saved, slot.open),
      el("label", { class: "file-drop comparison-file" }, "選擇本機 JSONL", file), slot.current, slot.info);
    return slot;
  }

  // A saved run by its title; a file the reader chose by its own name.
  sourceTitle(source) {
    const run = this.runs.find(item => item.name === source.name);
    return run ? runDisplayTitle(run) : source.name;
  }

  setRuns(runs) {
    this.runs = runs ?? [];
    for (const slot of this.slots) {
      const value = slot.saved.value;
      slot.saved.replaceChildren(el("option", { value: "", text: this.runs.length ? "選擇已儲存的重播" : "沒有已儲存的重播" }),
        ...this.runs.map(run => el("option", { value: run.name, text: runOptionLabel(run), title: run.name })));
      slot.saved.value = this.runs.some(run => run.name === value) ? value : "";
      slot.saved.disabled = !this.runs.length;
      slot.open.disabled = !slot.saved.value;
    }
  }

  async load(slot, loadSource, osm = null) {
    const request = ++slot.request;
    slot.loading = true;
    slot.info.textContent = "讀取重播中…";
    this.refresh();
    try {
      const source = await loadSource((bytes, frames) => {
        if (request === slot.request) slot.info.textContent = `讀取中・${(bytes / 1048576).toFixed(1)} MB・${frames} 幀`;
      });
      if (request !== slot.request) return;
      slot.source = source;
      slot.osm = osm;
      slot.info.textContent = `${this.sourceTitle(source)}・結束於 ${formatSeconds(duration(source))}（經過時間）`;
    } catch (error) {
      if (request !== slot.request) return;
      const previous = slot.source ? `・仍使用 ${this.sourceTitle(slot.source)}` : "";
      slot.info.textContent = `無法載入：${error.message}${previous}`;
    } finally {
      if (request === slot.request) {
        slot.loading = false;
        this.refresh();
      }
    }
  }

  refresh() {
    const [a, b] = this.slots.map(slot => slot.source);
    this.counting = { at: null, followed: null };
    this.comparison = null;
    if (this.slots.some(slot => slot.loading)) this.status.textContent = "等待重播載入。";
    else if (!a || !b || a === b) this.status.textContent = "請載入兩份重播。";
    else {
      this.comparison = compareReplays(a, b);
      const { compatible, message, sharedDuration, seeds, seedDiffers, demandDiffers, demandKnown } = this.comparison;
      if (compatible) {
        const warnings = [
          seedDiffers && `種子不同（A ${seeds[0]}／B ${seeds[1]}）。`,
          seeds.includes(null) && "部分重播未記錄種子。",
          demandDiffers && "背景交通需求不同。",
          !demandKnown && "背景交通需求資料不足。",
        ].filter(Boolean);
        this.status.textContent = [`同一場址・共同範圍 0–${formatSeconds(sharedDuration)}。`, ...warnings].join(" ");
      } else this.status.textContent = message;
    }
    this.results.hidden = !this.comparison?.compatible;
    this.update();
  }

  view(slot) {
    if (!this.comparison?.compatible) return;
    const previous = this.selectedSource();
    if (slot.source === previous && this.syncing) return;
    this.syncing = true;
    playbackForComparison(previous, slot.source, this.comparison.sharedDuration);
    this.onView(slot.source, { osm: slot.osm, sameSite: !!previous });
    this.update();
  }

  selectedSource() {
    const active = this.currentSource();
    return this.slots.some(slot => slot.source === active) ? active : null;
  }

  viewBounds(source = this.selectedSource()) {
    if (!this.syncing || !source || !this.comparison?.compatible || !this.slots.some(slot => slot.source === source)) return null;
    const { start } = source.duration;
    return { start, end: start + this.comparison.sharedDuration };
  }

  update() {
    const active = this.currentSource();
    const available = this.comparison?.compatible ?? false;
    this.leave.hidden = !this.viewBounds(active);
    for (const slot of this.slots) {
      slot.current.disabled = active?.kind !== "replay" || this.slots.some(item => item.source === active);
      slot.view.disabled = !available;
      slot.view.setAttribute("aria-pressed", String(available && this.syncing && slot.source === active));
    }
    if (!available) return;

    const selected = this.selectedSource();
    const end = this.comparison.sharedDuration;
    const time = countingTime(this.counting, { viewed: selected ? elapsed(selected) : null, syncing: this.syncing, end });
    if (this.slider.max !== String(end)) this.slider.max = String(end);
    if (this.slider.value !== String(time)) this.slider.value = String(time);
    const { arrivals, completions } = this.comparison.countsAt(time);
    const countLabel = counts => counts ? `A ${counts[0]}／B ${counts[1]}` : "無法比較（缺少紀錄或定義不同）";
    for (const [node, text] of [
      [this.clock, clockText(time)],
      [this.arrivals, `背景車流入場　${countLabel(arrivals)}`],
      [this.completions, `背景車流完成旅次　${countLabel(completions)}`],
    ]) {
      if (node.textContent !== text) node.textContent = text;
    }
  }
}
