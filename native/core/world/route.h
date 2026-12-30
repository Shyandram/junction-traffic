#pragma once

#include "world/profile.h"

#include <array>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

namespace junction::world {

using Vec3 = std::array<double, 3>;

enum class RoutingMode {
    LaneCount,
    Distance,
    FreeFlowTime,
};

struct Span {
    Vec3 start{};
    Vec3 direction{};
    double offset = 0.0;
    double end = 0.0;
};

struct SegmentLocation {
    enum class Kind { Lane, Movement, Connector };
    Kind kind = Kind::Lane;
    std::string lane_id;
    std::string movement_id;
    std::string from_lane_id;
    std::string to_lane_id;
};

struct Segment {
    std::size_t key = 0;
    std::vector<Span> spans;
    double length = 0.0;
    SegmentLocation location;
    bool has_speed_limit = false;
    double speed_limit_mps = 0.0;
    // Tangent-continuous curved movement paths only (movement curve_min_radius_m); empty and 0 otherwise.
    std::vector<double> vertex_yaw;  // one per span end, spans.size() + 1
    double curve_radius = 0.0;       // tightest radius of the path
    double turn_radius = 0.0;        // radius of the turn a driver makes of it (turn_speed.cpp), never under curve_radius
    bool curve_left = false;
    bool curve_right = false;
    // Connectors leaving one lane together: by the other one, how far this path (with its own exit lane) is from it, sampled every
    // return_step_m: `nearest` it still comes at or past each station, `furthest` it has been up to it. Worked out on build.
    struct Apart { std::vector<double> nearest, furthest; };
    std::unordered_map<const Segment*, Apart> apart_from;
};

constexpr double return_step_m = 0.25;

struct RoutePart {
    const Segment* segment = nullptr;
    double offset = 0.0;
    double end = 0.0;
};

struct RouteTransition {
    std::string next_lane;
    double entry = 0.0;
    double exit = 0.0;
    std::string movement_id;
    std::vector<std::size_t> scheduled_turns;
};

struct Route {
    std::vector<RoutePart> parts;
    double length = 0.0;
    std::vector<RouteTransition> transitions;
    std::vector<std::string> lane_ids;
    bool has_movement_speed_limits = false;
    bool has_curves = false;
};

struct Pose {
    SegmentLocation location;
    double s_m = 0.0;
    Vec3 position_m{};
    double yaw_rad = 0.0;
    double pitch_rad = 0.0;
    Vec3 velocity_mps{};
};

struct LaneInput {
    std::string id;
    std::vector<Vec3> centerline_m;
    std::vector<std::string> successors;
    std::unordered_set<std::string> allowed_types;
    bool has_speed_limit = false;
    double speed_limit_mps = 0.0;
    std::unordered_map<std::string, double> speed_limit_by_type_mps;  // closed_loop.freeway.class_speed_limits (V-09)
    bool has_width = false;
    double width_m = 0.0;
};

struct MovementInput {
    std::string id;
    std::string incoming_lane_id;
    std::string outgoing_lane_id;
    std::vector<Vec3> path_m;
    bool has_speed_limit = false;
    double speed_limit_mps = 0.0;
    double curve_min_radius_m = 0.0;  // > 0: path_m is tangent to both lanes and curves this tightly
};

struct SegmentProjectionInfo {
    const Segment* segment = nullptr;
    double half_width = 1.75;
};

struct TurnWindow {
    int64_t tick;
    int64_t until_tick;
};

struct TurnRestriction {
    bool only = false;
    std::vector<std::unordered_set<std::string>> lane_groups;
    std::unordered_set<std::string> applies_to;
    std::unordered_set<std::string> exceptions;
    std::vector<TurnWindow> windows;
};

/** Validated 3D lane network supporting route finding and polyline route geometry. */
class LaneNetwork {
public:
    void build(std::vector<LaneInput> lanes, std::vector<MovementInput> movements, RoutingMode routing,
               std::vector<TurnRestriction> restrictions = {},
               const std::vector<VehicleProfile>& class_sizes = corridor_profiles());  // the widest a lane must hold

    bool has_lane(const std::string& id) const;
    double lane_length(const std::string& id) const;
    std::optional<double> lane_width(const std::string& id) const;
    const Segment* lane_segment(const std::string& id) const;
    // The connectors that leave a lane, by the lane each joins.
    const std::unordered_map<std::string, std::unique_ptr<Segment>>& connectors_from(const std::string& id) const { return lanes_.at(id).links; }
    const std::vector<SegmentProjectionInfo>& projection_segments() const noexcept { return projection_segments_; }
    std::optional<std::vector<std::string>> find_route(
        const std::string& start_id,
        const std::string& end_id,
        const std::string& agent_type,
        const std::unordered_set<std::string>* excluded_lanes = nullptr,
        const std::vector<std::string>& prefix_lanes = {},
        const std::unordered_map<std::string, double>* delays = nullptr) const;
    double route_cost(const std::vector<std::string>& lanes,
        const std::unordered_map<std::string,double>& delays) const;
    bool allows_route(const std::vector<std::string>& lane_ids, const std::string& type) const;
    void set_lane_types(const std::string& id, std::unordered_set<std::string> types);  // v0.8 live controls: routes found later see them
    Route build_route(const std::vector<std::string>& lane_ids) const;
    bool has_scheduled_turns() const noexcept { return !scheduled_turn_indices_.empty(); }
    bool turn_restricted(const RouteTransition& transition, const std::string& agent_type, int64_t tick) const;

private:
    struct LaneNode {
        LaneInput input;
        std::unique_ptr<Segment> segment;
        double speed = 50.0 / 3.6;
        double cost = 0.0;
        std::unordered_map<std::string, std::unique_ptr<Segment>> links;
        std::unordered_map<std::string, double> link_costs;
    };

    // Each pair tracks a restriction and the index of its next lane group.
    using TurnProgress = std::vector<std::pair<std::size_t, std::size_t>>;
    bool advance_static_turns(TurnProgress& progress, const std::string& lane, const std::string& type) const;
    std::optional<TurnProgress> route_state(const std::vector<std::string>& lanes, const std::string& type) const;

    RoutingMode routing_ = RoutingMode::LaneCount;
    std::unordered_map<std::string, LaneNode> lanes_;
    std::vector<SegmentProjectionInfo> projection_segments_;
    std::vector<TurnRestriction> turn_restrictions_;
    std::vector<std::size_t> scheduled_turn_indices_;
    std::unordered_map<std::string, std::vector<std::size_t>> static_turn_starts_;
};

const RoutePart& route_part_at(const Route& route, double position);
Pose pose_at(const Route& route, double position, double speed, bool include_pitch = false);

/**
 * A body held `offset` metres left of a curved movement path covers (1 - curvature * offset) metres of ground per metre of
 * station. These convert station distances to ground distances and back along the route; straight sections and lanes are 1:1.
 */
double ground_between(const Route& route, double from, double to, double offset) noexcept;
double station_after(const Route& route, double from, double ground, double offset) noexcept;

template <typename Fn>
void visit_route_sections(const Route& route, double from, double to, Fn&& fn) {
    if (route.parts.empty()) return;
    std::size_t low = 0;
    std::size_t high = route.parts.size() - 1;
    while (low < high) {
        const std::size_t mid = low + (high - low) / 2;
        if (from < route.parts[mid].end) high = mid;
        else low = mid + 1;
    }
    for (std::size_t idx = low; idx < route.parts.size(); ++idx) {
        const RoutePart& part = route.parts[idx];
        if (part.offset > to) break;
        fn(part);
    }
}

}  // namespace junction::world
