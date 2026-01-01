import { parseArgs } from "node:util";

import { requireValid } from "./road-map.mjs";
import { comparePingshanReplay, runPingshanReplay } from "./rail-pingshan-replay.mjs";

export function evaluateRailStop({ speed_mps, distance_m, delay_s, deceleration_mps2 }) {
  requireValid(Number.isFinite(speed_mps) && speed_mps > 0, "Expected positive speed_mps");
  requireValid(Number.isFinite(distance_m) && distance_m > 0, "Expected positive distance_m");
  requireValid(Number.isFinite(delay_s) && delay_s >= 0, "Expected nonnegative delay_s");
  requireValid(Number.isFinite(deceleration_mps2) && deceleration_mps2 > 0,
    "Expected positive deceleration_mps2");

  const brakingDistanceAvailable = distance_m - speed_mps * delay_s;
  const speedSquared = speed_mps ** 2;
  const stop_distance_m = speed_mps * delay_s + speedSquared / (2 * deceleration_mps2);
  const stop_margin_m = distance_m - stop_distance_m;
  // Roundoff at the crossing must not be reported as clearance.
  const atCrossing = Math.abs(stop_margin_m) <= Number.EPSILON * 4 * Math.max(distance_m, stop_distance_m);
  const stop_status = atCrossing ? "at_crossing" : stop_margin_m > 0 ? "before_crossing" : "beyond_crossing";
  let crossing_speed_mps = null;
  if (stop_status === "at_crossing") crossing_speed_mps = 0;
  if (stop_status === "beyond_crossing") {
    crossing_speed_mps = Math.sqrt(Math.max(0, speedSquared - 2 * deceleration_mps2 * Math.max(0, brakingDistanceAvailable)));
  }
  return {
    delay_s, deceleration_mps2, stop_distance_m, stop_margin_m, stop_status, crossing_speed_mps,
    required_deceleration_mps2: brakingDistanceAvailable > 0 ? speedSquared / (2 * brakingDistanceAvailable) : null,
  };
}

export function auditPingshanBraking() {
  const { reference, variants, step_ns } = comparePingshanReplay({ detection: true });
  const alert = variants.find(row => row.variant === "detector-train");
  requireValid(alert?.detection.alert_lead_s > 0, "Expected a west-track alert before train entry");
  const { train_approach: approach } = reference;
  const delays = [0, 1, 2];
  const decelerations = [0.8, 1.2, 1.6];
  const references = [{
    id: "simulated_train_alert",
    track_id: reference.observed_track_id,
    first_alert_tick: alert.detection.first_train_alert_tick,
    train_entered_tick: alert.observed_ticks.train_entered,
    unbraked_lead_s: alert.detection.alert_lead_s,
    speed_kmh: approach.near_approach_tcms_speed_kmh,
    distance_m: approach.near_approach_tcms_speed_kmh / 3.6 * alert.detection.alert_lead_s,
    distance_basis: "constant_speed_times_simulated_alert_lead",
  }, {
    id: "reported_camera_first_visibility",
    observed_at: approach.visual_first_seen_at,
    speed_kmh: approach.visual_second_tcms_speed_kmh,
    distance_m: approach.visual_first_seen_approx_distance_m,
    distance_basis: "approximate_distance_in_report",
  }];
  return {
    case_id: reference.case_id, source_url: reference.source_url, train_approach_observations: approach, step_ns,
    assumptions: {
      response: "constant speed during total delay, then constant effective deceleration",
      delay_s: delays, deceleration_mps2: decelerations, parameter_basis: "hypothetical sensitivity grid",
    },
    references: references.map(row => ({ ...row, results: delays.flatMap(delay_s =>
      decelerations.map(deceleration_mps2 => evaluateRailStop({
        speed_mps: row.speed_kmh / 3.6, distance_m: row.distance_m, delay_s, deceleration_mps2,
      }))) })),
  };
}

export function sweepPingshanDetectorTiming() {
  const { case_id, source_url, step_ns, train_approach_observations } = auditPingshanBraking();
  const speed_kmh = train_approach_observations.near_approach_tcms_speed_kmh;
  const speed_mps = speed_kmh / 3.6;
  const deceleration_mps2 = 1.2;
  const delays = [0, 0.25, 0.5, 1];
  const periods = [1, 5, 10, 20, 150].map(period_ticks => {
    const phases = Array.from({ length: period_ticks }, (_, phase_ticks) => {
      const { detection } = runPingshanReplay("detector-train", { period_ticks, phase_ticks });
      const { first_train_alert_tick, alert_lead_s } = detection;
      return { phase_ticks, first_train_alert_tick, alert_lead_s };
    });
    const leads = phases.flatMap(row => row.alert_lead_s === null ? [] : [row.alert_lead_s]);
    return {
      period_ticks, period_s: period_ticks * step_ns / 1e9, phases,
      phases_without_alert: period_ticks - leads.length,
      lead_range_s: leads.length ? [Math.min(...leads), Math.max(...leads)] : null,
      braking: delays.map(delay_s => {
        const stops = leads.map(lead => evaluateRailStop({ speed_mps, distance_m: lead * speed_mps, delay_s, deceleration_mps2 }));
        return { delay_s, phases_stopping_before_crossing: stops.filter(row => row.stop_status === "before_crossing").length };
      }),
    };
  });
  return {
    case_id, source_url, step_ns, speed_kmh, deceleration_mps2,
    distance_basis: "constant_speed_times_simulated_alert_lead", periods,
  };
}

export function comparePingshanConfirmation() {
  const { case_id, source_url, step_ns, train_approach_observations } = auditPingshanBraking();
  const speed_kmh = train_approach_observations.near_approach_tcms_speed_kmh;
  const speed_mps = speed_kmh / 3.6;
  const period_ticks = 10;
  const transient_occupancy_ticks = 10;
  const cases = [1, 3, 4].map(confirmation_samples => {
    const config = { period_ticks, confirmation_samples };
    const { detection: persistent } = runPingshanReplay("detector-train", config);
    const { detection: transient } = runPingshanReplay("detector-train", {
      ...config, occupancy_duration_ticks: transient_occupancy_ticks,
    });
    const braking = evaluateRailStop({
      speed_mps, distance_m: persistent.alert_lead_s * speed_mps, delay_s: 0, deceleration_mps2: 1.2,
    });
    return { confirmation_samples, persistent, transient, braking };
  });
  return {
    case_id, source_url, step_ns, speed_kmh, period_ticks, transient_occupancy_ticks,
    distance_basis: "constant_speed_times_simulated_alert_lead", cases,
  };
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { sweep: { type: "boolean" }, confirmation: { type: "boolean" } } });
  requireValid(!(values.sweep && values.confirmation), "Choose --sweep or --confirmation");
  const report = values.sweep ? sweepPingshanDetectorTiming() :
    values.confirmation ? comparePingshanConfirmation() : auditPingshanBraking();
  console.log(JSON.stringify(report, null, 2));
}
