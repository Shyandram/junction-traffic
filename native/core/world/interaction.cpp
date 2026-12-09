#include "world/interaction.h"

#include "world/profile.h"

#include "yyjson.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>
#include <string_view>

namespace junction::world {
namespace detail {
std::array<std::uint8_t, 32> sha256_bytes(const std::uint8_t* data, std::size_t len) noexcept;
}
namespace {

double wrapped(double angle) { return std::atan2(std::sin(angle), std::cos(angle)); }

double planar_station(const Segment& segment, double station) {
    double planar = 0;
    for (const auto& span : segment.spans) {
        const double end = &span == &segment.spans.back() ? station : std::min(station, span.end);
        planar += (end - span.offset) * std::hypot(span.direction[0], span.direction[1]);
        if (station <= span.end) break;
    }
    return planar;
}

}  // namespace

InteractionConfig parse_interaction(yyjson_val* config) {
    if (!yyjson_is_obj(config)) throw std::runtime_error("closed_loop.interaction must be an object");
    const auto* version = yyjson_get_str(yyjson_obj_get(config, "version"));
    if (!version || std::string_view(version) != "g32-v1") {
        throw std::runtime_error("closed_loop.interaction.version must be g32-v1");
    }
    InteractionConfig result;
    const auto flag = [&](const char* name) {
        auto* value = yyjson_obj_get(config, name);
        if (value && !yyjson_is_bool(value)) throw std::runtime_error(std::string("Invalid interaction flag: ") + name);
        return value && yyjson_get_bool(value);
    };
    result.lateral = flag("lateral");
    result.reaction = flag("reaction");
    result.jerk = flag("jerk");
    result.intrusion = flag("intrusion");
    result.sidestep = flag("sidestep");
    if (auto* params = yyjson_obj_get(config, "params")) {
        if (!yyjson_is_obj(params)) throw std::runtime_error("interaction.params must be an object");
        const auto number = [&](const char* name, double& field) {
            if (auto* value = yyjson_obj_get(params, name)) {
                const double parsed = yyjson_get_num(value);
                if (!yyjson_is_num(value) || !std::isfinite(parsed) || parsed < 0) {
                    throw std::runtime_error(std::string("Invalid interaction parameter: ") + name);
                }
                field = parsed;
            }
        };
        if (auto* seed = yyjson_obj_get(params, "seed")) {
            if (!yyjson_is_sint(seed) && !(yyjson_is_uint(seed) && yyjson_get_uint(seed) <= INT64_MAX)) {
                throw std::runtime_error("interaction.params.seed must be a signed 64-bit integer");
            }
            result.seed = yyjson_get_sint(seed);
        }
        // The ten trait fields (centres and widths). v0.9 T12 (N-017): `by_type` may repeat any of them for one vehicle type; a type without a row, and
        // every field a row leaves out, keep the shared value, so a config without by_type is read exactly as before.
        const auto read_traits = [&](yyjson_val* source, ReactionParams& target) {
            const auto field = [&](const char* name, double& slot) {
                if (auto* value = yyjson_obj_get(source, name)) {
                    const double parsed = yyjson_get_num(value);
                    if (!yyjson_is_num(value) || !std::isfinite(parsed) || parsed < 0) {
                        throw std::runtime_error(std::string("Invalid interaction parameter: ") + name);
                    }
                    slot = parsed;
                }
            };
            field("reaction_time_median_s", target.reaction_time_median_s);
            field("reaction_time_log_sigma", target.reaction_time_log_sigma);
            field("brake_jerk_center_mps3", target.brake_jerk_center_mps3);
            field("brake_jerk_half_width_mps3", target.brake_jerk_half_width_mps3);
            field("prediction_horizon_center_s", target.prediction_horizon_center_s);
            field("prediction_horizon_half_width_s", target.prediction_horizon_half_width_s);
            field("intrusion_speed_center_mps", target.intrusion_speed_center_mps);
            field("intrusion_speed_half_width_mps", target.intrusion_speed_half_width_mps);
            field("sidestep_probability_center", target.sidestep_probability_center);
            field("sidestep_probability_half_width", target.sidestep_probability_half_width);
        };
        const auto check_traits = [&](const ReactionParams& traits, double distraction_probability) {
            if (traits.prediction_horizon_half_width_s > traits.prediction_horizon_center_s ||
                traits.intrusion_speed_half_width_mps > traits.intrusion_speed_center_mps ||
                traits.sidestep_probability_half_width > traits.sidestep_probability_center ||
                traits.sidestep_probability_center + traits.sidestep_probability_half_width > 1 ||
                distraction_probability > 1) {
                throw std::runtime_error("Invalid interaction intrusion or sidestep distribution");
            }
            if (traits.reaction_time_log_sigma > 10 || traits.brake_jerk_center_mps3 <= traits.brake_jerk_half_width_mps3) {
                throw std::runtime_error("Invalid interaction reaction-time or brake-jerk distribution");
            }
        };
        read_traits(params, result.params);
        number("unexpected_delay_s", result.unexpected_delay_s);
        number("distraction_probability", result.distraction_probability);
        number("intrusion_edge_noise_half_width_m", result.edge_noise_half_width_m);
        number("intrusion_speed_noise_half_width_mps", result.speed_noise_half_width_mps);
        check_traits(result.params, result.distraction_probability);
        if (auto* by_type = yyjson_obj_get(params, "by_type")) {
            if (!yyjson_is_obj(by_type)) throw std::runtime_error("interaction.params.by_type must map vehicle types to trait rows");
            std::size_t idx = 0, max = 0;
            yyjson_val *key = nullptr, *row = nullptr;
            yyjson_obj_foreach(by_type, idx, max, key, row) {
                const std::string type(yyjson_get_str(key), yyjson_get_len(key));
                if (!yyjson_is_obj(row) || !find_corridor_profile(type)) {
                    throw std::runtime_error("interaction.params.by_type needs an object row for a known vehicle type: " + type);
                }
                ReactionParams own = result.params;
                read_traits(row, own);
                check_traits(own, result.distraction_probability);
                result.params_by_type[type] = own;
            }
        }
        if (auto* overrides = yyjson_obj_get(params, "max_decel_override_mps2")) {
            if (!yyjson_is_obj(overrides)) {
                throw std::runtime_error("interaction.params.max_decel_override_mps2 must map agent IDs to capabilities");
            }
            std::size_t idx = 0, max = 0;
            yyjson_val *key = nullptr, *value = nullptr;
            yyjson_obj_foreach(overrides, idx, max, key, value) {
                const double capability = yyjson_get_num(value);
                if (!yyjson_get_len(key) || !yyjson_is_num(value) || !std::isfinite(capability) || capability <= 0 ||
                    !result.max_decel_override_mps2.emplace(yyjson_get_str(key), capability).second) {
                    throw std::runtime_error("Invalid or duplicate interaction braking override");
                }
            }
        }
    }
    return result;
}

double InteractionConfig::response_buffer(const ReactionTraits& traits, double braking, double fallback) const noexcept {
    const double ramp = jerk ? braking / (2 * traits.brake_jerk_mps3) : 0;
    return (reaction ? traits.reaction_time_s : fallback) + ramp;
}

double interaction_draw(std::string_view purpose, std::int64_t seed, std::string_view id, std::string_view source,
    DrawKeys keys) {
    if (keys == DrawKeys::Engine) {
        const char* engine_purpose = purpose == "distraction" ? "engine.corridor.interaction_distraction" :
            purpose == "intrusion-edge-noise" ? "engine.corridor.interaction_edge_noise" :
            purpose == "intrusion-speed-noise" ? "engine.corridor.interaction_speed_noise" :
            purpose == "in-lane-sidestep" ? "engine.corridor.interaction_sidestep" : nullptr;
        if (!engine_purpose) throw std::runtime_error("Unregistered interaction draw purpose");
        return engine_uniform(seed, engine_purpose, id, {EventKeyPart::of_text(source)});
    }
    const std::string key = std::string(purpose) + ':' + std::to_string(seed) + ':' +
        std::to_string(id.size()) + ':' + std::string(id) + ':' + std::string(source);
    const auto digest = detail::sha256_bytes(reinterpret_cast<const std::uint8_t*>(key.data()), key.size());
    std::uint64_t bits = 0;
    for (std::size_t i = 0; i < 6; ++i) bits = (bits << 8) | digest[i];
    return static_cast<double>(bits) / 0x1p48;
}

std::optional<IntrusionProjection> project_intrusion(const IntrusionActor& actor, const Segment& lane,
    double lane_half_width, double horizon_s, double observer_height) {
    const Span* closest = nullptr;
    double best = std::numeric_limits<double>::infinity(), station = 0;
    for (const auto& span : lane.spans) {
        const double dx = actor.position[0] - span.start[0], dy = actor.position[1] - span.start[1];
        const double scale = std::hypot(span.direction[0], span.direction[1]);
        if (scale <= 0) continue;
        const double local = (dx * span.direction[0] + dy * span.direction[1]) / (scale * scale);
        const double at = std::clamp(local, 0.0, span.end - span.offset);
        const double z = span.start[2] + at * span.direction[2];
        if (actor.position[2] >= z + observer_height || actor.position[2] + actor.height <= z) continue;
        const double distance = std::hypot(dx - at * span.direction[0], dy - at * span.direction[1]);
        if (distance < best) {
            best = distance;
            closest = &span;
            station = span.offset + local;
        }
    }
    if (!closest) return std::nullopt;

    const double lane_yaw = std::atan2(closest->direction[1], closest->direction[0]);
    const double dx = actor.position[0] - closest->start[0], dy = actor.position[1] - closest->start[1];
    const double lateral = -dx * std::sin(lane_yaw) + dy * std::cos(lane_yaw);
    const double heading = wrapped(actor.yaw - lane_yaw);
    const double c = std::abs(std::cos(heading)), s = std::abs(std::sin(heading));
    const double lateral_extent = (s * actor.length + c * actor.width) / 2;
    const double along_extent = (c * actor.length + s * actor.width) / 2 /
        std::hypot(closest->direction[0], closest->direction[1]);
    const bool in_lane = std::abs(lateral) <= lane_half_width;
    if (station + along_extent < 0 || station - along_extent > lane.length || (!in_lane && c < 0.7)) {
        return std::nullopt;
    }

    const double toward = lateral < 0 ? 1 : -1;
    const double inward_speed = toward * (-actor.velocity[0] * std::sin(lane_yaw) + actor.velocity[1] * std::cos(lane_yaw));
    const double speed = actor.velocity[0] * std::cos(lane_yaw) + actor.velocity[1] * std::sin(lane_yaw);
    const double current_edge = lane_half_width - std::abs(lateral) + lateral_extent;
    const double predicted = in_lane ? current_edge : predict_intruding_edge_with_slip(
        lane_half_width - std::abs(lateral), std::hypot(actor.velocity[0], actor.velocity[1]),
        toward * heading, toward * actor.yaw_rate, actor.length / 2, actor.width / 2, horizon_s,
        toward * (std::atan2(actor.velocity[1], actor.velocity[0]) - lane_yaw));

    return IntrusionProjection{station - along_extent + std::min(0.0, speed) * horizon_s,
        station + along_extent, speed, lateral - lateral_extent, lateral + lateral_extent,
        current_edge, predicted, inward_speed, in_lane};
}

void LateralState::advance(const RoutePart& part, double position, double target, double travel,
    double dt, double friction, std::optional<double> lane_width) {
    if (segment != part.segment) {
        segment = part.segment;
        std::vector<KinPoint> points;
        for (const auto& span : segment->spans) points.push_back({span.start[0], span.start[1]});
        const auto& last = segment->spans.back();
        points.push_back({last.start[0] + last.direction[0] * (last.end - last.offset),
            last.start[1] + last.direction[1] * (last.end - last.offset)});
        const double station = planar_station(*segment, position - part.offset);
        auto next_path = std::make_shared<KinPath>(points);
        if (path) {
            const auto rear = next_path->project(axle.x, axle.y, station - geometry.length, station + geometry.length);
            axle.s_r = rear.s;
            axle.e_r = rear.d;
            axle.theta_e = wrapped(axle.theta - rear.yaw);
        } else {
            axle = create_kin_state(geometry, *next_path, station, axle.d_out);
        }
        path = std::move(next_path);
    }

    // World stations are 3D lengths; the rear-axle reference is planar.
    const double local = position - part.offset;
    const double average_speed = (planar_station(*segment, local + travel) - planar_station(*segment, local)) / dt;
    // G26's offset gain and speed limits with heading feedback for the rear axle.
    const double cap = std::min(geometry.phi_max ? 1.5 : 1.0, geometry.ratio * average_speed);
    const double request = 1.1 * (target - axle.e_r);
    const double desired_heading = std::atan2(std::clamp(request, -cap, cap), average_speed);
    const double path_curvature = path->signed_curvature(axle.s_r);
    const double along = 1 - path_curvature * axle.e_r;
    const double feed_forward = along > 0 ? path_curvature * std::cos(axle.theta_e) / along
        : std::copysign(geometry.kappa_max, path_curvature);
    const double curvature = feed_forward + 4 * (desired_heading - axle.theta_e) / std::max(1.0, average_speed);
    const auto step = [&](double demand) {
        return kin_step(axle, geometry, *path, {average_speed, demand, dt, friction});
    };
    auto next = step(curvature);
    if (lane_width) {
        const auto swept_edge = [&](const KinState& candidate) {
            auto midpoint = candidate;
            midpoint.x = (axle.x + candidate.x) / 2;
            midpoint.y = (axle.y + candidate.y) / 2;
            midpoint.theta = (axle.theta + candidate.theta) / 2;
            midpoint.s_r = (axle.s_r + candidate.s_r) / 2;
            const auto end = outline_range(geometry, candidate, *path);
            const auto mid = outline_range(geometry, midpoint, *path);
            return std::max({end.hi, -end.lo, mid.hi, -mid.lo});
        };
        if (swept_edge(next) > *lane_width / 2 - 0.04) {
            const double recover_heading = std::atan2(std::clamp(-1.1 * axle.e_r, -cap, cap), average_speed);
            const auto recover = step(feed_forward + 4 * (recover_heading - axle.theta_e) / std::max(1.0, average_speed));
            if (swept_edge(recover) < swept_edge(next)) next = recover;
        }
    }
    axle = next;
    rate_limited = std::abs(request) > cap || std::abs(axle.kappa - curvature) > 1e-8;
}

double LateralState::station() const {
    double planar = axle.s_out;
    for (const auto& span : segment->spans) {
        const double scale = std::hypot(span.direction[0], span.direction[1]);
        const double length = scale * (span.end - span.offset);
        if (scale > 0 && (planar <= length || &span == &segment->spans.back())) {
            return span.offset + planar / scale;
        }
        planar -= length;
    }
    return segment->length;
}

void LateralState::apply_pose(Pose& pose) const {
    if (!path) return;
    pose.yaw_rad = wrapped(axle.theta);
    const double dx = std::cos(axle.theta), dy = std::sin(axle.theta);
    pose.position_m[0] = axle.x + geometry.centre * dx;
    pose.position_m[1] = axle.y + geometry.centre * dy;
    const double speed = std::hypot(pose.velocity_mps[0], pose.velocity_mps[1]);
    const double projected_speed = axle.v_r * std::cos(axle.theta_e);
    const double rear_speed = projected_speed > 0 ? speed * axle.v_r / projected_speed : speed;
    pose.velocity_mps[0] = rear_speed * (dx - geometry.centre * axle.kappa * dy);
    pose.velocity_mps[1] = rear_speed * (dy + geometry.centre * axle.kappa * dx);
}

}  // namespace junction::world
