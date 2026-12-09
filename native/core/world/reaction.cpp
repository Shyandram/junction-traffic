#include "world/reaction.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <limits>
#include <string>

namespace junction::world {
namespace detail {
// Shared with the existing lane-change willingness draw.
std::array<std::uint8_t, 32> sha256_bytes(const std::uint8_t* data, std::size_t len) noexcept;
}
namespace {

constexpr double kPi = 3.14159265358979323846;

std::array<std::uint8_t, 32> trait_digest(std::string_view purpose, std::int64_t seed,
    std::string_view vehicle_id) {
    std::string key(purpose);
    key += ':';
    key += std::to_string(seed);
    key += ':';
    key += vehicle_id;
    return detail::sha256_bytes(reinterpret_cast<const std::uint8_t*>(key.data()), key.size());
}

double unit_draw(const std::uint8_t* bytes) noexcept {
    // Match the lane-change draw's 48-bit resolution.
    std::uint64_t value = 0;
    for (std::size_t i = 0; i < 6; ++i) {
        value = (value << 8) | bytes[i];
    }
    return static_cast<double>(value) / 0x1p48;
}

}  // namespace

ReactionTraits sample_reaction_traits(std::int64_t seed, std::string_view vehicle_id,
    const ReactionParams& params, DrawKeys keys) {
    if (keys == DrawKeys::Engine) {
        // Box-Muller from two draws of one purpose; 1-U keeps the logarithm defined (u is in (0, 1) already).
        const double normal = std::sqrt(-2.0 * std::log1p(-engine_uniform(seed, "engine.corridor.reaction_time", vehicle_id,
            {EventKeyPart::of_count(0)}))) * std::cos(2.0 * kPi * engine_uniform(seed, "engine.corridor.reaction_time", vehicle_id,
            {EventKeyPart::of_count(1)}));
        const auto uniform = [&](std::string_view purpose, double center, double half_width) {
            return center + half_width * (2.0 * engine_uniform(seed, purpose, vehicle_id) - 1.0);
        };
        return {
            params.reaction_time_median_s * std::exp(params.reaction_time_log_sigma * normal),
            uniform("engine.corridor.reaction_brake_jerk", params.brake_jerk_center_mps3, params.brake_jerk_half_width_mps3),
            uniform("engine.corridor.reaction_intrusion_horizon", params.prediction_horizon_center_s, params.prediction_horizon_half_width_s),
            uniform("engine.corridor.reaction_intrusion_speed", params.intrusion_speed_center_mps, params.intrusion_speed_half_width_mps),
            uniform("engine.corridor.reaction_sidestep_probability", params.sidestep_probability_center, params.sidestep_probability_half_width),
        };
    }
    const auto timing = trait_digest("reaction-time", seed, vehicle_id);
    // Box-Muller. Using 1-U keeps the logarithm defined for every digest.
    const double normal = std::sqrt(-2.0 * std::log1p(-unit_draw(timing.data()))) *
        std::cos(2.0 * kPi * unit_draw(timing.data() + 6));
    const auto uniform = [&](std::string_view purpose, double center, double half_width) {
        const auto digest = trait_digest(purpose, seed, vehicle_id);
        return center + half_width * (2.0 * unit_draw(digest.data()) - 1.0);
    };
    return {
        params.reaction_time_median_s * std::exp(params.reaction_time_log_sigma * normal),
        uniform("brake-jerk", params.brake_jerk_center_mps3, params.brake_jerk_half_width_mps3),
        uniform("intrusion-horizon", params.prediction_horizon_center_s, params.prediction_horizon_half_width_s),
        uniform("intrusion-speed", params.intrusion_speed_center_mps, params.intrusion_speed_half_width_mps),
        uniform("sidestep-probability", params.sidestep_probability_center, params.sidestep_probability_half_width),
    };
}

double adjust_reaction_delay(double base_delay_s, bool exogenous, bool unexpected,
    double unexpected_delay_s) noexcept {
    return base_delay_s + (exogenous && unexpected ? unexpected_delay_s : 0.0);
}

std::int64_t perception_due_ns(std::int64_t event_at_ns, double delay_s) noexcept {
    constexpr auto max_ns = std::numeric_limits<std::int64_t>::max();
    const double delay_ns = std::round(delay_s * 1e9);
    if (!(delay_ns > 0.0)) return event_at_ns;
    if (delay_ns >= static_cast<double>(max_ns)) return max_ns;
    const auto rounded_ns = static_cast<std::int64_t>(delay_ns);
    return event_at_ns > max_ns - rounded_ns ? max_ns : event_at_ns + rounded_ns;
}

std::vector<std::size_t> due_perceptions(const std::vector<std::int64_t>& due_times_ns,
    std::int64_t now_ns) {
    std::vector<std::size_t> ready;
    for (std::size_t index = 0; index < due_times_ns.size(); ++index) {
        if (due_times_ns[index] <= now_ns) ready.push_back(index);
    }
    std::stable_sort(ready.begin(), ready.end(), [&](std::size_t a, std::size_t b) {
        return due_times_ns[a] < due_times_ns[b];
    });
    return ready;
}

BrakeRampStep advance_brake_ramp(double speed_mps, double current_brake_mps2,
    double requested_brake_mps2, double capacity_mps2, double jerk_mps3, double elapsed_s) noexcept {
    const double target = std::min(requested_brake_mps2, capacity_mps2);
    const double initial_brake = std::min(current_brake_mps2, target);
    const double ramp_s = jerk_mps3 > 0.0 ? std::min(elapsed_s, (target - initial_brake) / jerk_mps3) : 0.0;
    const double final_brake = std::min(target, initial_brake + jerk_mps3 * ramp_s);

    // Integrate the ramp first. Clip motion if its quadratic speed reaches zero.
    const double speed_after_ramp = speed_mps - (initial_brake + 0.5 * jerk_mps3 * ramp_s) * ramp_s;
    const auto ramp_distance = [&](double t) {
        return t * (speed_mps - t * (0.5 * initial_brake + jerk_mps3 * t / 6.0));
    };
    if (speed_mps == 0.0) return {final_brake, 0.0, 0.0};
    if (speed_after_ramp <= 0.0) {
        const double stop_s = 2.0 * speed_mps /
            (initial_brake + std::sqrt(initial_brake * initial_brake + 2.0 * jerk_mps3 * speed_mps));
        return {final_brake, 0.0, ramp_distance(stop_s)};
    }

    const double hold_s = elapsed_s - ramp_s;
    const double stop_s = final_brake > 0.0 ? speed_after_ramp / final_brake : std::numeric_limits<double>::infinity();
    const double motion_s = std::min(hold_s, stop_s);
    const double next_speed = hold_s >= stop_s ? 0.0 : std::max(0.0, speed_after_ramp - final_brake * motion_s);
    const double hold_distance = (speed_after_ramp + next_speed) * 0.5 * motion_s;
    return {final_brake, next_speed, ramp_distance(ramp_s) + hold_distance};
}

double predict_intruding_edge_with_slip(double center_offset_m, double speed_mps, double heading_rad,
    double yaw_rate_radps, double half_length_m, double half_width_m, double horizon_s, double travel_heading_rad) noexcept {
    const double slip = travel_heading_rad - heading_rad;
    const double turn = yaw_rate_radps * horizon_s;
    const auto edge_at = [&](double t, double x, double y) {
        const double half_turn = yaw_rate_radps * t / 2.0;
        const double sinc = half_turn == 0.0 ? 1.0 : std::sin(half_turn) / half_turn;
        const double lateral_motion = speed_mps * t * sinc * std::sin(travel_heading_rad + half_turn);
        const double heading = heading_rad + 2.0 * half_turn;
        return center_offset_m + lateral_motion + x * std::sin(heading) + y * std::cos(heading);
    };

    double edge = -std::numeric_limits<double>::infinity();
    for (double x : {-half_length_m, half_length_m}) {
        for (double y : {-half_width_m, half_width_m}) {
            edge = std::max({edge, edge_at(0.0, x, y), edge_at(horizon_s, x, y)});
            if (turn == 0.0) continue;

            // Corner velocity is A*sin(heading) + B*cos(heading). Find its
            // first positive-to-negative zero along the direction of turning.
            const double a = speed_mps * std::cos(slip) - yaw_rate_radps * y;
            const double b = speed_mps * std::sin(slip) + yaw_rate_radps * x;
            const double phase = std::atan2(-b, a);
            const double maximum = yaw_rate_radps > 0.0 ? phase + kPi : phase;
            const double direction = std::copysign(1.0, yaw_rate_radps);
            double sweep = std::fmod(direction * (maximum - heading_rad), 2.0 * kPi);
            if (sweep < 0.0) sweep += 2.0 * kPi;
            if (sweep < std::abs(turn)) {
                edge = std::max(edge, edge_at(sweep / std::abs(yaw_rate_radps), x, y));
            }
        }
    }
    return edge;
}

double predict_intruding_edge(double center_offset_m, double speed_mps, double heading_rad,
    double yaw_rate_radps, double half_length_m, double half_width_m, double horizon_s) noexcept {
    return predict_intruding_edge_with_slip(center_offset_m, speed_mps, heading_rad, yaw_rate_radps,
        half_length_m, half_width_m, horizon_s, heading_rad);
}

bool detects_lateral_intrusion(double predicted_edge_m, double inward_speed_mps,
    double speed_threshold_mps, double edge_noise_m, double speed_noise_mps) noexcept {
    return predicted_edge_m + edge_noise_m > 0.0 && inward_speed_mps + speed_noise_mps > speed_threshold_mps;
}

bool choose_in_lane_sidestep(double stopping_distance_m, double gap_m, double required_shift_m,
    double available_shift_m, double willingness_probability, double willingness_draw,
    double hazard_inward_speed_mps, double inward_limit_mps) noexcept {
    return hazard_inward_speed_mps <= inward_limit_mps && stopping_distance_m > gap_m && required_shift_m > 0.0 &&
        available_shift_m >= required_shift_m && willingness_draw < willingness_probability;
}

}  // namespace junction::world
