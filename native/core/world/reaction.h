#pragma once

#include <cstddef>
#include <cstdint>
#include <string_view>
#include <vector>

#include "world/engine_streams.h"

namespace junction::world {

// Unfitted priors for interaction.params. Uniform half-widths must keep the
// full range within the trait's domain (nonnegative, or [0, 1] for probability).
struct ReactionParams {
    double reaction_time_median_s = 0.4;  // UN R157 Annex 3 implementation reference
    double reaction_time_log_sigma = 0.25;  // [assumption] D54 lognormal width
    double brake_jerk_center_mps3 = 8.0;  // Markkula 2016 prior
    double brake_jerk_half_width_mps3 = 2.0;  // [assumption]
    double prediction_horizon_center_s = 0.5;  // [assumption]
    double prediction_horizon_half_width_s = 0.1;  // [assumption]
    double intrusion_speed_center_mps = 0.2;  // [assumption]
    double intrusion_speed_half_width_mps = 0.05;  // [assumption]
    double sidestep_probability_center = 0.15;  // [assumption]
    double sidestep_probability_half_width = 0.10;  // [assumption]
};

struct ReactionTraits {
    double reaction_time_s;
    double brake_jerk_mps3;
    double prediction_horizon_s;
    double intrusion_speed_threshold_mps;
    double sidestep_probability;
};

// `keys` Legacy (the default, what the JS binding and its tests expect) hashes "purpose:seed:vehicle". Engine hashes the D11 text of
// engine_streams.h with purposes engine.corridor.reaction_time (event keys [0] and [1], the two Box-Muller uniforms),
// reaction_brake_jerk, reaction_intrusion_horizon, reaction_intrusion_speed and reaction_sidestep_probability (event key []).
ReactionTraits sample_reaction_traits(std::int64_t seed, std::string_view vehicle_id,
    const ReactionParams& params = {}, DrawKeys keys = DrawKeys::Legacy);

// R3(a) fallback. The unexpected shift defaults to the neutral unfitted prior.
// The base delay and unexpected shift are nonnegative.
double adjust_reaction_delay(double base_delay_s, bool exogenous, bool unexpected,
    double unexpected_delay_s = 0.0) noexcept;

// Queue timestamps use integer simulation nanoseconds. Add the delay rounded
// to the nearest nanosecond, saturating at the largest representable time.
std::int64_t perception_due_ns(std::int64_t event_at_ns, double delay_s) noexcept;

// Return ready indices in due-time order, with insertion order breaking ties.
// The caller retains the queue and its corresponding event payloads.
std::vector<std::size_t> due_perceptions(const std::vector<std::int64_t>& due_times_ns,
    std::int64_t now_ns);

struct BrakeRampStep {
    double brake_mps2;
    double speed_mps;
    double distance_m;
};

// R4. All inputs are nonnegative. Brake force can release immediately and
// continues ramping while held at rest. Distance and speed stop at zero speed.
BrakeRampStep advance_brake_ramp(double speed_mps, double current_brake_mps2,
    double requested_brake_mps2, double capacity_mps2, double jerk_mps3, double elapsed_s) noexcept;

// R1. Return the maximum signed edge distance over [0, horizon_s] for a
// rectangular vehicle under constant speed and yaw rate. Use a local straight
// lane line, with positive offset and heading toward the lane being entered.
double predict_intruding_edge(double center_offset_m, double speed_mps, double heading_rad,
    double yaw_rate_radps, double half_length_m, double half_width_m, double horizon_s) noexcept;

// As above, with an independent travel direction for bodies that are sliding.
double predict_intruding_edge_with_slip(double center_offset_m, double speed_mps, double heading_rad,
    double yaw_rate_radps, double half_length_m, double half_width_m, double horizon_s, double travel_heading_rad) noexcept;

// R2. The caller can supply D52 noise offsets for edge position and inward speed.
bool detects_lateral_intrusion(double predicted_edge_m, double inward_speed_mps,
    double speed_threshold_mps, double edge_noise_m = 0.0, double speed_noise_mps = 0.0) noexcept;

// R5a. Clearances are for the same side of the lane. The caller supplies the
// required shift to clear the hazard and a willingness draw in [0, 1). A hazard still moving toward the
// observer's lane centre faster than inward_limit_mps is refused: an offset of the available size cannot clear a
// body that is still crossing, so the sidestep is only for a partial intrusion that holds or retreats.
bool choose_in_lane_sidestep(double stopping_distance_m, double gap_m, double required_shift_m,
    double available_shift_m, double willingness_probability, double willingness_draw,
    double hazard_inward_speed_mps, double inward_limit_mps) noexcept;

}  // namespace junction::world
