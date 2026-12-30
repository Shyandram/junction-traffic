// The 「事故影響與熱點」 part of the replay charts (user 2026-12-24): the flow before the first accident beside the whole run, and where
// contacts recur. The counting is ../accident-accounting.js, the same the measuring scripts use.
import { createAccidentLog, hotspots, HOTSPOT_NOTE, INCIDENT_GAP_S } from "../accident-accounting.js";
import { el } from "./forms.js";

const num = (value, digits = 1) => (Number.isFinite(value) ? value.toFixed(digits) : "—");

export async function accidentData(source, { isCancelled = () => false, onProgress = null, chunk = 200 } = {}) {
  const log = createAccidentLog({ stepS: source.stepSeconds });
  const decoder = new TextDecoder();
  for (let i = 0; i < source.frames.length; i++) {
    const { line } = source.frames[i];
    log.observe(JSON.parse(typeof line === "string" ? line : decoder.decode(line)));
    if (i % chunk === chunk - 1) {
      onProgress?.(i + 1, source.frames.length);
      await new Promise(resolve => setTimeout(resolve, 0));
      if (isCancelled()) return null;
    }
  }
  const run = log.result(), map = source.scenes[0]?.map;
  // one run: a place met once is listed too, and its interval says how little that is
  return { run, hotspots: map ? hotspots([run], map, { least: 1, limit: 8 }) : [] };
}

export function accidentSection({ run, hotspots: spots }) {
  const section = el("section", { class: "mech-section", "aria-label": "Incident effects and hotspots" }, el("h3", {}, "Incident effects and hotspots"));
  const rows = [["Duration (s)", "seconds", 0], ["Completed trips", "served", 0], ["Trips per hour", "served_per_hour", 0], ["Mean travel time (s)", "travel_time_mean_s", 1],
    ["Mean stopped vehicles", "queue_mean", 1], ["Blocked time share", "blocked_time_share", 2], ["Crashes", "incidents", 0], ["Contact records", "touches", 0], ["Pairwise contacts", "contacts", 0]];
  section.append(el("table", { class: "mech-accidents" },
    el("tr", {}, el("th", {}, ""), el("th", {}, "Before incident"), el("th", {}, "Whole run")),
    rows.map(([name, key, digits]) => el("tr", {}, el("th", {}, name),
      el("td", {}, num(run.before_first_accident[key], digits)), el("td", {}, num(run.with_accidents[key], digits))))));
  section.append(el("p", { class: "hint", text: run.first_accident_s === null ? "No crashes recorded." :
    `First incident at ${num(run.first_accident_s)} s. The shorter baseline may include warm-up traffic. Recovery removals (vehicles not shown) · ${run.removed_by_recovery}. Minor contacts cleared · ${run.minor_contact_cleared}. Remaining casualties and wrecks · ${run.wrecks_left_at_end}.` }));
  section.append(el("p", { class: "hint", text: `Linked contacts count as one incident until a gap of ${INCIDENT_GAP_S} s (assumed). Hotspots count repeated contacts between the same pair separately after a gap of at least one second.` }));
  section.append(el("h4", {}, "Contact hotspots"), el("p", { class: "hint", text: HOTSPOT_NOTE }));
  if (!spots.length) section.append(el("p", { class: "mech-empty", role: "status", text: run.with_accidents.contacts ? "All contacts involved previously affected vehicles." : "No contacts recorded." }));
  for (const spot of spots) {
    const { geometry } = spot;
    section.append(el("h4", {}, `${spot.type_text} · ${geometry.spots.map(row => row.road ? `${row.road} (${row.kind})` : row.spot).join(" × ")}`),
      el("p", {}, `${spot.count} contacts / ${spot.vehicles_through} vehicles · per 1,000 vehicles · ${num(spot.per_1000)} (95% interval ${num(spot.per_1000_95[0])} to ${num(spot.per_1000_95[1])})`),
      el("ul", {}, geometry.findings.map(text => el("li", { text }))),
      el("p", { class: "hint", text: geometry.spots.map(row => `${row.spot} · Width ${num(row.lane_width_m, 2)} m (${row.width_source ?? "—"}), turn radius ${num(row.turn_radius_m)} m, next junction in ${row.length_to_next_junction_m ?? "—"} m${row.lane_drop ? ", reduced downstream capacity" : ""}${row.all_red_s !== undefined ? `, all-red ${row.all_red_s} s / clearance ${row.clearance_needed_s} s` : ""}`).join("；")
        + (geometry.conflict_angle_deg === null ? "" : ` · Conflict angle ${geometry.conflict_angle_deg}°`) + ". Sight distance was not calculated." }));
  }
  return section;
}
