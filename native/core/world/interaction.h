#pragma once

#include "world/kinematics.h"
#include "world/reaction.h"
#include "world/route.h"

#include <map>
#include <memory>
#include <string>
#include <unordered_map>
#include <unordered_set>

struct yyjson_val;

namespace junction::world {

struct InteractionConfig {
    bool lateral = false;
    bool reaction = false;
    bool jerk = false;
    bool intrusion = false;
    bool sidestep = false;
    double distraction_probability = 0;
    double edge_noise_half_width_m = 0;
    double speed_noise_half_width_mps = 0;
    std::int64_t seed = 0;
    DrawKeys keys = DrawKeys::Legacy;  // set by the scenario loader (closed_loop.stream_keys)
    ReactionParams params;
    // v0.9 T12 (N-017): per-vehicle-type rows of the same widths and centres (interaction.params.by_type). Empty = the shared `params` for everyone.
    std::map<std::string, ReactionParams> params_by_type;
    const ReactionParams& params_for(const std::string& type) const {
        const auto found = params_by_type.find(type);
        return found == params_by_type.end() ? params : found->second;
    }
    // R3(a) fallback. The unfitted prior for the unexpected-event shift is zero.
    double unexpected_delay_s = 0;
    std::unordered_map<std::string, double> max_decel_override_mps2;

    bool perception() const noexcept { return longitudinal() || intrusion || sidestep; }
    bool longitudinal() const noexcept { return reaction || jerk; }
    double response_buffer(const ReactionTraits& traits, double braking, double fallback = 0) const noexcept;
};

InteractionConfig parse_interaction(yyjson_val* config);

struct PendingResponse {
    std::int64_t due_ns;
    bool perceived = false;
};

struct ReactionState {
    ReactionTraits traits;
    double brake_mps2 = 0;
    std::unordered_map<std::string, PendingResponse> pending;
    std::unordered_set<std::string> detected_intrusions;
};

struct IntrusionActor {
    std::string id;
    Vec3 position;
    Vec3 velocity;
    double yaw;
    double yaw_rate;
    double length;
    double width;
    double height;
    double braking;
    bool scripted_traffic;
};

struct IntrusionProjection {
    double rear;
    double front;
    double speed;
    double min_lateral;
    double max_lateral;
    double current_edge;
    double predicted_edge;
    double inward_speed;
    bool in_lane;
};

std::optional<IntrusionProjection> project_intrusion(const IntrusionActor& actor, const Segment& lane,
    double lane_half_width, double horizon_s, double observer_height);

// Legacy: "purpose:seed:len(id):id:source". Engine: engine.corridor.interaction_{distraction,edge_noise,speed_noise,sidestep}, subject `id`,
// event key [source] (engine_streams.h).
double interaction_draw(std::string_view purpose, std::int64_t seed, std::string_view id, std::string_view source,
    DrawKeys keys = DrawKeys::Legacy);

struct SidestepState {
    std::string hazard;
    double offset;
};

// State belongs to the traffic agent, independent of physics ownership.
struct LateralState {
    KinGeometry geometry;
    KinState axle;
    std::shared_ptr<const KinPath> path;
    const Segment* segment = nullptr;
    bool rate_limited = false;

    void advance(const RoutePart& part, double position, double target, double travel,
        double dt, double friction, std::optional<double> lane_width = std::nullopt);
    double station() const;
    void apply_pose(Pose& pose) const;
};

}  // namespace junction::world
