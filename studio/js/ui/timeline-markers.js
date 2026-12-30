import { incidentTracker } from "../accident-accounting.js";
import { el } from "./forms.js";

const CONTACT = new Set(["contact", "rail_crossing_train_conflict"]);
const CLEARANCE = new Set(["vehicle_cleared", "wreck_cleared", "lane_reopened", "road_incident_cleared", "signal_fault_cleared"]);
const KEY_TYPES = new Set([...CONTACT, ...CLEARANCE, "vehicle_disabled", "lane_closed", "road_incident_applied", "signal_fault_started"]);
const MAX_BUCKETS = 36;

export function eventMarkerGroups(events, start, end) {
  if (!(end > start)) return [];
  const rows = new Map();
  for (const event of events) {
    if (event.incidentRepeat || !KEY_TYPES.has(event.raw?.type) || !Number.isFinite(event.time) || event.time < start || event.time > end) continue;
    const position = (event.time - start) / (end - start);
    const bucket = Math.round(position * MAX_BUCKETS);
    const band = CONTACT.has(event.raw.type) ? 0 : 1;
    const key = bucket * 2 + band;
    const previous = rows.get(key);
    // Keep reopening or clearance distinct from collision even in short, dense sequences.
    if (!previous || CLEARANCE.has(event.raw.type) && !CLEARANCE.has(previous.event.raw.type)) {
      rows.set(key, { event, position, band, count: (previous?.count ?? 0) + 1 });
    } else previous.count++;
  }
  return [...rows.entries()].sort(([a], [b]) => a - b).map(([, row]) => row);
}
// v0.8: one mark per live change of a core sandbox run ({ time, label }), positioned by the same rule as event marks.
export function controlMarkGroups(marks, start, end) {
  if (!(end > start)) return [];
  return (marks ?? []).filter(mark => Number.isFinite(mark.time) && mark.time >= start && mark.time <= end)
    .map(mark => ({ mark, position: (mark.time - start) / (end - start) }));
}

export class TimelineMarkers {
  constructor(host, focus) {
    this.host = host;
    this.focus = focus;
  }

  update(source, { start, end }, relative) {
    const events = source.events ?? [];
    const tracker = incidentTracker(events);
    const seekable = source.capabilities.seek;
    // Update a moving sandbox window once per second rather than replacing focused buttons every frame.
    const windowKey = source.kind === "sandbox" ? `${Math.floor(start)} ${Math.ceil(end)}` : `${start} ${end} ${relative}`;
    let state = this.previous;
    if (state?.source !== source || state.events !== events || state.first !== events[0] || state.scanned > events.length || state.merges !== tracker.merges) {
      state = this.previous = { source, events, first: events[0], scanned: 0, markers: [], merges: tracker.merges };
    }
    const previousSize = state.markers.length;
    for (let i = state.scanned; seekable && i < events.length; i++) {
      if (KEY_TYPES.has(events[i].raw?.type)) state.markers.push(events[i]);
    }
    state.scanned = events.length;
    const controlMarks = source.controlMarks ?? [];
    if (state.windowKey === windowKey && previousSize === state.markers.length && state.controlCount === controlMarks.length) return;
    state.windowKey = windowKey;
    state.controlCount = controlMarks.length;
    const groups = seekable ? eventMarkerGroups(state.markers, start, end) : [];
    const previouslyFocused = this.host.contains(document.activeElement) ? document.activeElement.dataset.marker : null;
    const nodes = groups.map(({ event, position, band, count }) => {
      const label = `${(event.time - (relative ? start : 0)).toFixed(1)} 秒，${event.label}${count > 1 ? `，附近共 ${count} 筆事件` : ""}`;
      return el("button", { type: "button", class: `timeline-marker ${event.category}`,
        style: `--marker-at:${position * 100}%;--marker-band:${band}`,
        dataset: { marker: `${event.time}:${event.raw.type}` }, title: label, "aria-label": label, onclick: () => this.focus(event) });
    });
    const controlNodes = controlMarkGroups(controlMarks, start, end).map(({ mark, position }) => {
      const label = `${(mark.time - (relative ? start : 0)).toFixed(1)} 秒，你改了${mark.label || "設定"}`;
      return el("span", { class: "timeline-marker control", role: "img", style: `--marker-at:${position * 100}%;--marker-band:2`, title: label, "aria-label": label });
    });
    this.host.replaceChildren(...nodes, ...controlNodes);
    this.host.hidden = nodes.length + controlNodes.length === 0;
    if (previouslyFocused) (nodes.find(node => node.dataset.marker === previouslyFocused) ?? document.querySelector("#scrubber"))?.focus();
  }
}
