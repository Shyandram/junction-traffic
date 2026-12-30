#include "world/world.h"
#include "world/driven_report.h"

#include "articulation_contact.h"
#include "body.h"
#include "broad_phase.h"
#include "contact.h"
#include "damage.h"
#include "longitudinal.h"
#include "physics_return.h"
#include "roadside_projection.h"
#include "sweep.h"
#include "traffic_control.h"
#include "world/behaviour/parameter_set.h"
#include "world/behaviour/comfort.h"
#include "world/behaviour/start_response.h"
#include "world/behaviour/yellow_decision.h"
#include "world/behaviour/stop_setback.h"

#include <algorithm>
#include <array>
#include <map>
#include <set>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <limits>
#include <numeric>
#include <stdexcept>
#include <string_view>
#include <tuple>
#include <unordered_map>
#include <unordered_set>
#include <utility>

namespace junction::world {
namespace detail {
// Defined in lane_change.cpp; the STOP rolling-willingness draw hashes with it.
std::array<std::uint8_t, 32> sha256_bytes(const std::uint8_t* data, std::size_t len) noexcept;
}
namespace {

constexpr double kTolerance = 1e-8;
constexpr double kWalkerSize = 0.5;
constexpr double kWalkerHeight = 1.5;
constexpr double kRestSnapMps = 0.1;
constexpr double kDryBrakingLimitMps2 = 0.92 * 9.81;
constexpr int kBatchOverrun = 2048;
constexpr int kBatchGapIntrusion = 4096;

double braking_capability(const VehicleProfile& profile, bool phase_1b, double grip = 1) noexcept {
    return grip * (phase_1b ? std::min(profile.braking_mps2, kDryBrakingLimitMps2) : profile.braking_mps2);
}

double scripted_braking_capability(const Scenario& scenario, const Agent& agent, double grip, bool braking_command) {
    if (braking_command && agent.type == "car") {
        const auto& overrides = scenario.interaction.max_decel_override_mps2;
        if (const auto found = overrides.find(agent.id); found != overrides.end()) {
            return std::min(found->second, kDryBrakingLimitMps2) * grip;
        }
    }
    return braking_capability(agent.profile, scenario.phase_1b, grip);
}

// `own` carries a per-vehicle headway (V6-06, K-114): it replaces the scenario's full-speed value; the low-speed end is clamped to it.
double leader_headway(const Scenario& scenario, double speed, const VehicleProfile* own = nullptr) {
    if (!scenario.has_leader_braking) return 0;
    const double high = own && own->leader_headway_s > 0 ? own->leader_headway_s : scenario.leader_headway_s;
    if (speed >= scenario.full_headway_speed_mps) return high;
    const double low = std::min(scenario.low_speed_headway_s, high);
    const double fraction = speed / scenario.full_headway_speed_mps;
    return low + (high - low) *
        fraction * fraction * (3 - 2 * fraction);
}

double admission_grip(const Scenario& scenario, const ArrivalRequest& req, double center, int64_t tick) {
    return scenario.has_weather ? scenario.weather.driving_at(pose_at(req.route, center, 0).position_m, tick).grip : 1;
}

constexpr double kDemandSpeedTolerance = 1e-9;
constexpr int kMaxToleratedTouchTicks = 5;
// record_only: a recorded pair must be apart this long before a new touch is another encounter (assumed; separation makes touches flicker).
constexpr double kContactApartS = 1.0;

using MovementReservations = std::unordered_map<std::size_t, std::unordered_set<std::string>>;

SignalStateSnapshot signal_state_at(const Scenario& scenario, const std::string& group_id, int64_t tick) {
    if (auto it = scenario.signal_cycles.find(group_id); it != scenario.signal_cycles.end()) {
        const auto& cycle = it->second;
        if (cycle.timed) {  // green, amber or walk clearance, red, red with amber: the rows of expandSignalCycles (signal-timeline.mjs)
            const int64_t green = cycle.green_until_tick - cycle.green_from_tick;
            int64_t into = (tick - cycle.green_from_tick) % cycle.cycle_ticks;
            if (into < 0) into += cycle.cycle_ticks;
            const int64_t edges[] = {0, green, green + cycle.yellow_ticks, cycle.cycle_ticks - cycle.red_yellow_ticks, cycle.cycle_ticks};
            const char* const shown[] = {"green", "yellow", "red", "red_yellow"};
            int part = 0;
            while (into >= edges[part + 1]) ++part;
            return {group_id, shown[part], true, std::max(int64_t{0}, tick - into + edges[part]),
                std::min(tick - into + edges[part + 1], scenario.duration_ticks + 1), cycle.source};
        }
        const int64_t phase = tick % cycle.cycle_ticks;
        const int64_t start = tick - phase;
        const bool green = phase >= cycle.green_from_tick && phase < cycle.green_until_tick;
        int64_t from = start + cycle.green_from_tick;
        int64_t until = start + cycle.green_until_tick;
        if (phase < cycle.green_from_tick) {
            until = from;
            from = std::max(int64_t{0}, start - cycle.cycle_ticks + cycle.green_until_tick);
        } else if (!green) {
            from = until;
            until = start + cycle.cycle_ticks + cycle.green_from_tick;
        }
        return {group_id, green ? "green" : "red", true, from,
            std::min(until, scenario.duration_ticks + 1), cycle.source};
    }
    auto it = scenario.signal_intervals.find(group_id);
    if (it != scenario.signal_intervals.end()) {
        const auto& rows = it->second;
        auto found = std::lower_bound(
            rows.begin(), rows.end(), tick,
            [](const SignalInterval& row, int64_t t) { return row.until_tick <= t; });
        if (found != rows.end() && found->tick <= tick) {
            return SignalStateSnapshot{group_id, found->state, true, found->tick, found->until_tick, found->source};
        }
    }
    return SignalStateSnapshot{group_id, "unknown", false, 0, 0, {}};
}

class OwnerRegistry {
public:
    double key_for(const std::string& id) {
        auto it = keys_.find(id);
        if (it != keys_.end()) return it->second;
        const double key = static_cast<double>(keys_.size());
        keys_.emplace(id, key);
        return key;
    }

    std::string id_for(double key) const {
        for (const auto& [id, value] : keys_) if (value == key) return id;
        return {};
    }

    void clear() noexcept { keys_.clear(); }

private:
    std::unordered_map<std::string, double> keys_;
};

double braking_distance(double speed, double braking, double dt) noexcept {
    const double reduction = braking * dt;
    const double steps = std::floor(speed / reduction);
    return std::max(0.0, dt * steps * (speed - reduction * (steps + 1.0) / 2.0));
}

// v0.9 T12 (D32): the vehicle's desired-speed factor (closed_loop.behaviour_set), 1 without one. It scales the cruise speed of the arrival (set once
// where the arrival is built) and the posted lane limits (road_speed_limit); every other cap (incident, rail, junction movement, sight, curve, capability) stays hard.
double speed_scale(const VehicleProfile& profile) noexcept { return profile.desired_speed_factor > 0 ? profile.desired_speed_factor : 1.0; }

struct RoadLimit {
    double from;
    double until;
    double cap;
};

using RoadLimits = std::unordered_map<std::string, std::vector<RoadLimit>>;

double road_speed_limit(
    const std::unordered_map<std::string, double>& posted_limits,
    const Route& route,
    double rear,
    double front,
    double cruise,
    double braking,
    double dt, const RoadLimits* limits = nullptr, double posted_scale = 1.0,
    double grip = 1.0, double offset = 0.0) {
    if (posted_limits.empty() && !route.has_movement_speed_limits && (!limits || limits->empty())) {
        return std::numeric_limits<double>::infinity();
    }
    const double braking_step = braking * dt;
    const double horizon = cruise * dt + (cruise * cruise) / (2.0 * braking);
    double result = std::numeric_limits<double>::infinity();
    visit_route_sections(route, rear, front + horizon, [&](const RoutePart& part) {
        const Segment* seg = part.segment;
        double cap = std::numeric_limits<double>::infinity();
        bool has_cap = false;
        if (seg->location.kind == SegmentLocation::Kind::Lane) {
            auto it = posted_limits.find(seg->location.lane_id);
            if (it != posted_limits.end()) {
                cap = it->second * posted_scale;  // v0.9 T12 (D32): the vehicle's speed factor scales the posted lane limit; 1.0 leaves the bits as they were
                has_cap = true;
            }
        } else if (seg->has_speed_limit) {
            cap = seg->speed_limit_mps;
            has_cap = true;
        }
        if (seg->curve_radius > 0) {
            // Tyre grip bounds v^2 / R (physics, not a comfort rule). A body offset towards the centre turns on a smaller radius.
            const bool inward = (offset > 0 && seg->curve_left) || (offset < 0 && seg->curve_right);
            const double radius = std::max(seg->curve_radius - (inward ? std::abs(offset) : 0.0), seg->curve_radius / 4);
            cap = std::min(cap, std::sqrt(kDryBrakingLimitMps2 * grip * radius));
            has_cap = true;
        }
        if (limits && seg->location.kind == SegmentLocation::Kind::Lane) {
            const auto found = limits->find(seg->location.lane_id);
            if (found != limits->end()) for (const auto& limit : found->second) {
                const double start = part.offset + limit.from;
                if (limit.cap >= cruise || std::min(part.end, part.offset + limit.until) <= rear || start > front + horizon) continue;
                const double gap = std::max(0.0, start - front);
                const double approach = std::hypot(braking_step, limit.cap, std::sqrt(2.0 * braking * gap)) - braking_step;
                result = std::min(result, std::max(limit.cap, approach));
            }
        }
        if (!has_cap) return;
        const double start = part.offset;
        const double limit_end = seg->location.kind == SegmentLocation::Kind::Lane
            ? std::numeric_limits<double>::infinity()
            : part.offset + seg->length;
        if (cap >= cruise || std::min(part.end, limit_end) <= rear || start > front + horizon) return;
        const double gap = std::max(0.0, start - front);
        const double approach = std::hypot(braking_step, cap, std::sqrt(2.0 * braking * gap)) - braking_step;
        result = std::min(result, std::max(cap, approach));
    });
    return result;
}

struct LateralBounds {
    double min = std::numeric_limits<double>::quiet_NaN();
    double max = std::numeric_limits<double>::quiet_NaN();
    double clearance = 0;
};

// Signed curvature (left positive) of the movement path at a station of one of its segments; 0 on a straight lane.
double curvature_at(const Segment& segment, double station) {
    if (segment.vertex_yaw.empty()) return 0;
    std::size_t i = 0;
    while (i + 1 < segment.spans.size() && segment.spans[i].end <= station) ++i;
    const Span& span = segment.spans[i];
    const double limit = 1.0 / segment.curve_radius;
    return std::clamp(std::remainder(segment.vertex_yaw[i + 1] - segment.vertex_yaw[i], 2 * std::acos(-1.0)) / (span.end - span.offset), -limit, limit);
}

// Whether the point of `path` at station s is within `apart` of the line of `other` (plan view; both leave the same point).
bool paths_within(const Segment& path, const Segment& other, double s, double apart) {
    std::size_t i = 0;
    while (i + 1 < path.spans.size() && path.spans[i].end <= s) ++i;
    const Span& at = path.spans[i];
    const double along = std::clamp(s - at.offset, 0.0, at.end - at.offset); // span directions are unit vectors
    const double x = at.start[0] + at.direction[0] * along, y = at.start[1] + at.direction[1] * along;
    return std::any_of(other.spans.begin(), other.spans.end(), [&](const Span& span) {
        const double dx = span.direction[0], dy = span.direction[1], n = dx * dx + dy * dy;
        const double t = n > 0 ? std::clamp(((x - span.start[0]) * dx + (y - span.start[1]) * dy) / n, 0.0, span.end - span.offset) : 0.0;
        return std::hypot(x - span.start[0] - t * dx, y - span.start[1] - t * dy) < apart;
    });
}

LateralBounds lateral_bounds(const Scenario& scenario, double width, double before, double after) {
    if (scenario.lane_filtering.empty() && scenario.emergency_passages.empty()) return {};
    return {std::min(before, after) - width / 2, std::max(before, after) + width / 2, 0};
}

void reserve_footprint(
    RoadOccupancyIndex& occupied,
    SegmentIntervalsMap& meta,
    OwnerRegistry& owners,
    const std::string& id,
    const std::string& type,
    const Route& route,
    double start,
    double end,
    bool track_leader,
    double speed,
    double braking,
    double gap = 0.0,
    double cruise = 0.0,
    double accel = 0.0,
    double comfort_braking = 0.0,
    LateralBounds lateral = {}) {
    const double owner = owners.key_for(id);
    const unsigned leader_code = leader_class_code(type);
    const double speed_val = std::isfinite(speed) ? speed : std::numeric_limits<double>::quiet_NaN();
    visit_route_sections(route, start, end, [&](const RoutePart& part) {
        const double from = std::max(start, part.offset) - part.offset;
        const double until = std::min(end, part.end) - part.offset;
        if (until <= from) return;
        const double row[road_interval_stride]{
            static_cast<double>(part.segment->key),
            owner,
            from,
            until,
            lateral.min,
            lateral.max,
            0.0,
            static_cast<double>(leader_code),
            speed_val,
        };
        occupied.reserve(row, 1);
        // The last positional value is `inward_speed_mps` (not is_car): kept as it was so the output with motorcycle_lateral off is unchanged.
        OccupancyIntervalInfo info{
            id, from, until, track_leader, speed, braking, gap, cruise, accel, comfort_braking,
            false, false, false, false, lateral.min, lateral.max, type == "car"
        };
        info.leader_code = static_cast<unsigned char>(leader_code);
        meta[part.segment->key].push_back(std::move(info));
    });
}

// Where a point is seen from a path: how far from it, and how far to its left (negative: to its right).
std::pair<double, double> seen_from(const Segment& path, double x, double y) {
    double distance = std::numeric_limits<double>::infinity(), left = 0;
    for (const Span& span : path.spans) {
        const double dx = span.direction[0], dy = span.direction[1], n = dx * dx + dy * dy;
        const double px = x - span.start[0], py = y - span.start[1];
        const double t = n > 0 ? std::clamp((px * dx + py * dy) / n, 0.0, span.end - span.offset) : 0.0;
        const double away = std::hypot(px - t * dx, py - t * dy);
        if (away < distance) { distance = away; left = dx * py - dy * px; }
    }
    return {distance, left};
}

// The station of `path` nearest to a point in plan.
double station_nearest(const Segment& path, double x, double y) {
    double distance = std::numeric_limits<double>::infinity(), station = 0;
    for (const Span& span : path.spans) {
        const double dx = span.direction[0], dy = span.direction[1], n = dx * dx + dy * dy;
        const double px = x - span.start[0], py = y - span.start[1];
        const double t = n > 0 ? std::clamp((px * dx + py * dy) / n, 0.0, span.end - span.offset) : 0.0;
        const double away = std::hypot(px - t * dx, py - t * dy);
        if (away < distance) { distance = away; station = span.offset + t; }
    }
    return station;
}

Pose compute_agent_pose(const Agent& agent, bool include_pitch);

// The point of a body `ahead` metres before its middle and `left` metres to its left. A body is one rigid box turned as its middle is:
// on a bend its ends are not on its path.
std::array<double, 2> body_point(const Pose& middle, double ahead, double left) {
    const double c = std::cos(middle.yaw_rad), s = std::sin(middle.yaw_rad);
    return {middle.position_m[0] + c * ahead - s * left, middle.position_m[1] + s * ahead + c * left};
}

// A body that has entered one of the connectors leaving a lane together still lies in the others' paths until they part, so a car taking
// another one follows it there as it would on the lane: a diverge is following, not a conflict, and nothing else sees it (Oxford, peak,
// 8.7 m/s into a queued car). Parted: the centrelines are this body's half width and a car's apart (the widest car: 1.78 m of profile.h, or wider in
// closed_loop.vehicle_variants; assumed follower).
// One whose path parts and then comes back (a turner that first swings the other way) is followed until it has come back for the last
// time: the car behind does not take his swing for a clear way (Hsinchu). The swing makes his path the longer one, so once out he is
// laid on the other path where he is beside it, not at his own distance from the fork.
// The other path is the connector and the exit lane it leads into: a branch often parts only a car's length or more down the road, past
// the end of a short connector (Hammersmith, 4.5 m), and a body standing there is still in the way.
// Only where one of the two is a curved movement path, as imported junctions have them (the same gate as the curve band): hand-built
// scenes keep their pinned streams, and keep this gap.
void reserve_fork(RoadOccupancyIndex& occupied, SegmentIntervalsMap& meta, OwnerRegistry& owners, const LaneNetwork& network,
    const Agent& agent, bool track_leader, double braking, double comfort, LateralBounds lateral, double car_width) {
    const double half = agent.profile.length_m / 2, apart = (agent.profile.width_m + car_width) / 2;
    const double rear = agent.position - half, front = agent.position + half;
    const auto& parts = agent.route.parts;
    for (std::size_t i = 1; i < parts.size() && parts[i].offset < front; ++i) {
        const RoutePart& part = parts[i];
        if (part.segment->location.kind == SegmentLocation::Kind::Lane) continue;
        const double from = std::max(0.0, rear - part.offset), until = front - part.offset; // along the others' paths, from the fork
        const Pose tail = pose_at(agent.route, part.offset + from, 0.0);
        for (const auto& [to, sibling] : network.connectors_from(parts[i - 1].segment->location.lane_id)) {
            if (sibling.get() == part.segment || (part.segment->curve_radius <= 0 && sibling->curve_radius <= 0)) continue;
            const Segment* onward = network.lane_segment(to); // the sibling's exit lane
            // gone out beyond `apart` and near again from here on
            bool parted = false, returns = false;
            if (const auto found = part.segment->apart_from.find(sibling.get()); found != part.segment->apart_from.end()) {
                const auto& [nearest, furthest] = found->second;
                const auto below = static_cast<std::size_t>(from / return_step_m), above = static_cast<std::size_t>(std::ceil(from / return_step_m));
                parted = below < furthest.size() && furthest[below] >= apart;
                returns = parted && above < nearest.size() && nearest[above] < apart;
            }
            const double laid = returns ? std::min(from, station_nearest(*sibling, tail.position_m[0], tail.position_m[1])) : from;
            const double reach = std::min(until - (from - laid), sibling->length + onward->length); // stations run on into the exit lane
            if (reach <= laid) continue;
            std::size_t at = i; // the body's rear end may be past this connector already, on a short link
            while (at + 1 < parts.size() && parts[at].end <= part.offset + from) ++at;
            LateralBounds seen = lateral;
            // Where the body is, not at its offset beside the other path: both its ends are seen from it.
            const auto end_seen = [&](double s) {
                const auto [x, y] = body_point(compute_agent_pose(agent, false), s - agent.position, 0);
                const auto on = seen_from(*sibling, x, y), past = seen_from(*onward, x, y);
                return past.first < on.first ? past : on;
            };
            if (agent.lateral_offset_m == 0) {
                const double own = part.offset + from - parts[at].offset;
                if (!returns && !paths_within(*parts[at].segment, *sibling, own, apart) &&
                    !paths_within(*parts[at].segment, *onward, own, apart)) continue;
                // One out to the side on the other path meets him there; one in the middle of it follows him, as before.
                if (std::isfinite(lateral.min)) for (const double s : {part.offset + from, front}) {
                    const double across = end_seen(s).second;
                    seen.min = std::min(seen.min, across - agent.profile.width_m / 2);
                    seen.max = std::max(seen.max, across + agent.profile.width_m / 2);
                }
            } else {
                const auto behind = end_seen(part.offset + from), ahead = end_seen(front);
                if (behind.first < apart) {
                    seen.min = std::min(behind.second, ahead.second) - agent.profile.width_m / 2;
                    seen.max = std::max(behind.second, ahead.second) + agent.profile.width_m / 2;
                } else if (!returns) continue;  // one out to the side who will be back is followed as on his own line
            }
            const auto lay = [&](const Segment& on, double first, double last) {
                if (last <= first) return;
                const double row[road_interval_stride]{static_cast<double>(on.key), static_cast<double>(owners.key_for(agent.id)), first, last,
                    seen.min, seen.max, 0.0, static_cast<double>(leader_class_code(agent.type)), agent.speed};
                occupied.reserve(row, 1);
                OccupancyIntervalInfo info{agent.id, first, last, track_leader, agent.speed, braking, agent.profile.gap_m, agent.cruise_mps,
                    agent.profile.acceleration_mps2, comfort, false, false, false, false, seen.min, seen.max, agent.type == "car"};
                info.leader_code = static_cast<unsigned char>(leader_class_code(agent.type));
                meta[on.key].push_back(std::move(info));
            };
            lay(*sibling, laid, std::min(reach, sibling->length));
            lay(*onward, std::max(0.0, laid - sibling->length), reach - sibling->length);
        }
    }
}

// The same before a fork that lies outside the area: two lanes nothing leads into that start at one spot. A body still within a car's
// reach of the other lane's line lies on it as well (same measure as above), so it is followed there, and nobody enters into it.
void reserve_entry_fork(RoadOccupancyIndex& occupied, SegmentIntervalsMap& meta, OwnerRegistry& owners, const Scenario& scenario,
    const std::string& id, const std::string& type, const Route& route, double rear, double front, double width, bool track_leader,
    double speed, double braking, double gap, double cruise, double accel, double comfort, LateralBounds lateral) {
    if (scenario.entry_forks.empty()) return;
    const RoutePart& first = route.parts.front();
    if (first.segment->location.kind != SegmentLocation::Kind::Lane || rear >= first.end) return;
    const auto found = scenario.entry_forks.find(first.segment->location.lane_id);
    if (found == scenario.entry_forks.end()) return;
    for (const auto& [other, shift] : found->second) {
        const Segment* sibling = scenario.network.lane_segment(other);
        if (!paths_within(*first.segment, *sibling, std::max(0.0, rear), (width + scenario.vehicle_variants.car_width_m) / 2)) continue;
        const double from = std::max(0.0, rear + shift), until = std::min(front + shift, sibling->length);
        if (until <= from) continue;
        const double row[road_interval_stride]{static_cast<double>(sibling->key), static_cast<double>(owners.key_for(id)), from, until,
            lateral.min, lateral.max, 0.0, static_cast<double>(leader_class_code(type)), speed};
        occupied.reserve(row, 1);
        OccupancyIntervalInfo info{id, from, until, track_leader, speed, braking, gap, cruise, accel, comfort, false, false, false, false,
            lateral.min, lateral.max, type == "car"};
        info.leader_code = static_cast<unsigned char>(leader_class_code(type));
        meta[sibling->key].push_back(std::move(info));
    }
}

// Two connectors that join one lane (declared conflicting) hold two cars only when one could not stop for the other's right of way. Then the
// one further from the lane follows the other into it, which the conflict gate, asked only at the line, cannot say: first come, ties by id
// (G27 D36, U9; docs/scenario-step-v0.md). Art. 98's through-lane priority and taking turns are not applied here. Each body is laid on the
// other connector at its own distance from the lane, and only while a car that is behind it is on that connector.
using Joining = std::unordered_map<const Segment*, std::pair<double, std::string>>;  // connector -> the furthest (distance to go, id) on it

template <typename Fn>
void visit_joins(const Scenario& scenario, const Agent& agent, Fn&& fn) {
    const double half = agent.profile.length_m / 2, rear = agent.position - half, front = agent.position + half;
    for (const auto& part : agent.route.parts) {
        if (part.offset >= front) break;
        if (part.end <= rear || part.segment->location.kind != SegmentLocation::Kind::Movement) continue;
        const auto found = scenario.permit_by_movement.find(part.segment->location.movement_id);
        if (found != scenario.permit_by_movement.end() && !scenario.permits[found->second].joins.empty()) {
            fn(part, scenario.permits[found->second].joins, part.end - front, rear - part.offset);
        }
    }
}

void reserve_join(RoadOccupancyIndex& occupied, SegmentIntervalsMap& meta, OwnerRegistry& owners, const Scenario& scenario,
    const Joining& joining, const Agent& agent, bool track_leader, double braking, double comfort, LateralBounds lateral) {
    visit_joins(scenario, agent, [&](const RoutePart& part, const std::vector<const Segment*>& joins, double to_go, double rear) {
        for (const Segment* other : joins) {
            const auto behind = joining.find(other);
            if (behind == joining.end() || behind->second <= std::make_pair(to_go, agent.id)) continue;
            const double from = std::max(0.0, other->length - part.segment->length + rear), end = std::min(other->length, other->length - to_go);
            if (end <= from) continue;
            const double row[road_interval_stride]{static_cast<double>(other->key), static_cast<double>(owners.key_for(agent.id)), from, end,
                lateral.min, lateral.max, 0.0, static_cast<double>(leader_class_code(agent.type)), agent.speed};
            occupied.reserve(row, 1);
            OccupancyIntervalInfo info{agent.id, from, end, track_leader, agent.speed, braking, agent.profile.gap_m, agent.cruise_mps,
                agent.profile.acceleration_mps2, comfort, false, false, false, false, lateral.min, lateral.max, agent.type == "car"};
            info.leader_code = static_cast<unsigned char>(leader_class_code(agent.type));
            meta[other->key].push_back(std::move(info));
        }
    });
}

void reserve_projected_obstacle(
    RoadOccupancyIndex& occupied,
    SegmentIntervalsMap& meta,
    OwnerRegistry& owners,
    const std::string& id,
    const std::string& type,
    std::size_t seg_key,
    double from,
    double until,
    bool is_disabled_vehicle,
    bool is_road_object,
    bool is_roadside_stop = false, LateralBounds lateral = {}, bool is_road_incident = false,
    const Agent* moving = nullptr) {
    if (until <= from) return;
    const double owner = owners.key_for(id);
    const unsigned leader_code = type == "car" || !is_roadside_stop ? leader_class_code(type) : 0;  // a parked vehicle is no passable leader unless a car, as before
    const double row[road_interval_stride]{
        static_cast<double>(seg_key),
        owner,
        from,
        until,
        lateral.min,
        lateral.max,
        0.0,
        static_cast<double>(leader_code),
        moving ? moving->speed : 0.0,
    };
    occupied.reserve(row, 1);
    const double braking = moving ? moving->profile.braking_mps2 : 0.0;
    OccupancyIntervalInfo info{
        id, from, until, moving != nullptr, moving ? moving->speed : 0.0, braking,
        moving ? moving->profile.gap_m : 0.0, moving ? moving->cruise_mps : 0.0,
        moving ? moving->profile.acceleration_mps2 : 0.0, std::min(2.0, braking),
        is_disabled_vehicle, is_road_object,
        is_roadside_stop, is_road_incident, lateral.min, lateral.max, type == "car",
        type == "pedestrian" && !is_disabled_vehicle
    };
    info.leader_code = static_cast<unsigned char>(leader_code);
    meta[seg_key].push_back(std::move(info));
}

void occupy_lane_change(
    RoadOccupancyIndex& occupied,
    SegmentIntervalsMap& meta,
    OwnerRegistry& owners,
    const Agent& agent,
    double position,
    bool track_leader,
    bool phase_1b = false) {
    const ActiveLaneChange& lc = agent.lane_change;
    const double rear = agent.position - lc.radius;
    const double front = position + lc.radius;
    const double braking = braking_capability(agent.profile, phase_1b);
    const double comfort = std::min(2.0, braking);
    reserve_footprint(
        occupied, meta, owners, agent.id, agent.type, agent.route, rear, front,
        track_leader, agent.speed, braking, agent.profile.gap_m,
        agent.cruise_mps, agent.profile.acceleration_mps2, comfort);
    const double target_rear = LaneChangeSystem::target_position(lc, agent.position) - lc.radius;
    const double target_front = LaneChangeSystem::target_position(lc, position) + lc.radius;
    reserve_footprint(
        occupied, meta, owners, agent.id, agent.type, lc.route, target_rear, target_front,
        track_leader, agent.speed * lc.zone->max_ratio, braking, agent.profile.gap_m,
        agent.cruise_mps, agent.profile.acceleration_mps2, comfort);
}

struct RoomResult {
    double room = std::numeric_limits<double>::infinity();
    double raw = std::numeric_limits<double>::infinity();
    OccupancyIntervalInfo leader{};
    bool has_leader = false;
    bool known_traffic = false;
};

RoomResult query_room_ahead(
    const RoadOccupancyIndex& occupied,
    const SegmentIntervalsMap& meta,
    OwnerRegistry& owners,
    const Route& route,
    const std::string& id,
    double front,
    double horizon,
    double gap, LateralBounds lateral = {}, const std::vector<double>& ignored = {},
    const std::vector<double>& replaced_on_lanes = {}) {
    std::vector<double> sections, predicted_sections;
    visit_route_sections(route, front, front + horizon + gap, [&](const RoutePart& part) {
        if (meta.find(part.segment->key) == meta.end()) return;
        auto& rows = !replaced_on_lanes.empty() && part.segment->location.kind == SegmentLocation::Kind::Lane
            ? predicted_sections : sections;
        rows.insert(rows.end(), {static_cast<double>(part.segment->key), part.offset,
            lateral.min, lateral.max, lateral.clearance, 0.0, std::numeric_limits<double>::infinity()});
    });
    const auto query = [&](const std::vector<double>& rows, const std::vector<double>& hidden) {
        RoomResult out;
        if (rows.empty()) return out;
        const auto nearest = occupied.nearest_route(rows.data(), rows.size() / road_query_stride,
            nullptr, 0, owners.key_for(id), front, gap, kTolerance, hidden.data(), hidden.size());
        out.room = std::max(0.0, nearest.room);
        out.raw = nearest.raw;
        if (nearest.section_index >= 0 && nearest.interval_index >= 0) {
            const auto key = static_cast<std::size_t>(rows[static_cast<std::size_t>(nearest.section_index) * road_query_stride]);
            const auto& intervals = meta.at(key);
            if (static_cast<std::size_t>(nearest.interval_index) < intervals.size()) {
                out.has_leader = true;
                out.leader = intervals[static_cast<std::size_t>(nearest.interval_index)];
            }
        }
        return out;
    };
    RoomResult result = query(sections, ignored);
    if (!predicted_sections.empty()) {
        auto hidden = ignored;
        hidden.insert(hidden.end(), replaced_on_lanes.begin(), replaced_on_lanes.end());
        auto on_lanes = query(predicted_sections, hidden);
        if (on_lanes.raw < result.raw) result = std::move(on_lanes);
    }
    return result;
}

bool has_admission_space(
    const RoadOccupancyIndex& occupied,
    const SegmentIntervalsMap& meta,
    const Route& route,
    double rear,
    double front,
    double gap) {
    std::vector<double> sections;
    const double absent = std::numeric_limits<double>::quiet_NaN();
    visit_route_sections(route, std::max(0.0, rear - gap), front + gap, [&](const RoutePart& part) {
        if (meta.find(part.segment->key) == meta.end()) return;
        sections.push_back(static_cast<double>(part.segment->key));
        sections.push_back(part.offset);
        sections.push_back(absent);
        sections.push_back(absent);
        sections.push_back(0.0);
        sections.push_back(0.0);
        sections.push_back(std::numeric_limits<double>::infinity()); // Visible limit
    });
    if (sections.empty()) return true;
    return !occupied.route_admission_blocked(
        sections.data(), sections.size() / road_query_stride, rear, front, gap, kTolerance);
}

using SignalStates = std::unordered_map<std::string, SignalStateSnapshot>;

bool junction_active(const Scenario& scenario, const MovementPermit& permit, const SignalStates& signals) {
    if (permit.junction < 0) return false;
    const auto& junction = scenario.junctions[permit.junction];
    return std::all_of(junction.signals.begin(), junction.signals.end(), [&](const auto& id) {
        const auto signal = signals.find(id);
        return signal != signals.end() && signal->second.state == "off";
    });
}

bool junction_requires_stop(const MovementPermit& permit) {
    return std::any_of(permit.priorities.begin(), permit.priorities.end(), [](const auto& p) { return p.requires_stop; });
}

bool signal_proceeds(const std::string& signal);
std::string control_signal(const SignalStates& signals, const MovementPermit& permit);

struct ApproachHead {
    const Agent* agent;
    const MovementPermit* permit;
    double gap;
    double eta;
};

RailSnapshot rail_at(const RailCrossing& crossing,int64_t tick) {
    RailSnapshot result{crossing.id,"open",{}};
    bool warning = false, recovery = false;
    for (const auto& train : crossing.trains) {
        warning |= train.warning <= tick && tick < train.enter;
        recovery |= train.exit <= tick && tick < train.reopen;
        if (train.enter <= tick && tick < train.exit) result.trains.push_back(train.id);
    }
    if (!result.trains.empty()) result.phase = "occupied";
    else if (warning) result.phase = "warning";
    else if (recovery) result.phase = "recovery";
    std::sort(result.trains.begin(),result.trains.end());
    return result;
}

struct PassageOrder {
    const EmergencyPassage* passage;
    const Agent* responder;
    bool responder_side;
};

struct ControlPlan {
    // behaviour.full_exit: by the priority movement, who gives way to it, is on his way and can no longer stop short of his line.
    std::unordered_map<std::size_t, std::string> gone;
    std::unordered_map<std::string,std::size_t> emergency_red;
    std::unordered_set<std::string> emergency_stop_priority;
    std::unordered_map<std::string,PassageOrder> emergency_orders;
    std::vector<RailSnapshot> rail_crossings;
    int64_t tick = 0;
    std::unordered_map<std::string, std::size_t> yields;
    std::unordered_map<std::string, std::string> yield_to;  // wait-graph trace only: the first head an agent in yields gives way to
    std::vector<std::string> junction_winners;
    std::vector<bool> junction_alternating;
    std::vector<std::vector<ApproachHead>> priority_approaches;
    std::unordered_map<std::string,std::string> through_held;  // short_link "wait-unless-through-both-v1": agent -> the movement it waits before
    std::vector<std::string> all_way_winners;
    std::vector<std::vector<bool>> waiting_slots;
    std::unordered_set<std::string> waiting_exit_holds;
    std::unordered_set<std::string> closed_lanes;
    std::vector<int> single_lane_permission;
    RoadLimits road_limits;
    std::unordered_set<std::size_t> blocked_crossings;
    const std::unordered_map<std::string, std::vector<WalkerHold>>* walker_gates = nullptr;  // walker_priority.h
    std::unordered_set<std::string> exogenous_sources;
    std::vector<IntrusionActor> intrusion_actors;
    std::vector<double> intrusion_owners;
    behaviour::StartState* start_state = nullptr;  // v0.9 T11: set when closed_loop.behaviour.start_response is on
    const behaviour::YellowState* yellow_state = nullptr;  // v0.9 T12: set when closed_loop.behaviour.yellow_decision is on
    std::unordered_set<std::string> left_enter;  // left_wait: may drive past the approach line into his box
    std::unordered_map<std::string, double> abreast_hold;  // closed_loop.abreast_turn: id -> where its front stops
    std::unordered_map<std::string, std::string> abreast_for;  // the same: id -> the one it lets go first (wait-graph trace only)
    std::unordered_map<std::string, std::size_t> drop_wait;  // lane drop: id -> the movement it waits before, the other's turn
    std::unordered_map<std::string, std::size_t> drop_go;    // lane drop: id of the giving-way lane's front -> whom it need not wait for
    std::unordered_set<std::size_t> centre_clearing;  // centre_wait: movements that wait for a turner still in the junction
    std::unordered_map<std::string, const Agent*> by_id;  // behaviour.yield_at_crossing: where each one holding a path is
};

bool has_stopped(const Agent* agent, const MovementPermit& permit, double dt) {
    return agent && agent->stopped_movement == permit.movement_id && agent->stopped_ticks > 0 &&
        agent->stopped_ticks * dt + kTolerance >= permit.min_stop_s;
}

// The time to cover `gap` m: at cruise or gaining it; with closed_loop.behaviour.turn_speed, slowed for the turns on the way.
double approach_eta(const Scenario& scenario, const Agent& agent, double gap) {
    const double a = agent.profile.acceleration_mps2;
    const double cruise = std::max(agent.speed, agent.cruise_mps);
    if (!scenario.turn_speed.side_mps2.empty()) {
        const double turning = scenario.turn_speed.eta(agent.type, agent.route, agent.position + agent.profile.length_m / 2,
            agent.profile.length_m, gap, agent.speed, cruise, a, behaviour::preferred_braking(
                braking_capability(agent.profile, scenario.phase_1b), agent.profile.comfort_decel_mps2, 1.0), agent.lateral_offset_m);
        if (turning >= 0) return turning;
    }
    const double reaching_cruise = (cruise * cruise - agent.speed * agent.speed) / (2 * a);
    return gap <= reaching_cruise
        ? (std::sqrt(agent.speed * agent.speed + 2 * a * gap) - agent.speed) / a
        : (cruise - agent.speed) / a + (gap - reaching_cruise) / cruise;
}

// closed_loop.behaviour.short_link (wait-before-first-junction-v1; 道路交通安全規則 art. 102 para. 1 item 13, Highway Code rule 176, both written
// for signalled junctions and applied to the others by the user's extension): a car about to enter a junction whose exit it cannot wait on
// clear of the next one goes only when there is room for it beyond the last such junction. Space only: no light or give-way there is asked.
// The length `tr` asks for from `start`, or 0 where the rule does not apply (also to a car already on such a link: it has nowhere to wait).
double short_link_room(const Scenario& scenario, const Route& route, const RouteTransition& tr, double start, double length_m) {
    const auto& links = scenario.short_links;
    if (links.empty() || !links.count(tr.next_lane) || links.count(route.lane_ids[&tr - route.transitions.data()])) return 0;
    const RouteTransition* far = &tr;
    while (far + 1 != route.transitions.data() + route.transitions.size() && links.count(far->next_lane)) ++far;
    return far->exit + length_m - start;
}

// v10: the room is asked for in the vehicle's own lateral band (derived zones only): a rider that keeps its offset into the junction, and a
// car beside it, are not each other's queue ahead (an abreast pair starts on its own signal and leader, not on the vehicle beside it)
LateralBounds own_band(const Scenario& scenario, const Agent* agent) {
    LateralBounds band;
    if (agent && scenario.moto_lateral != MotoLateralMode::Off) {
        band = lateral_bounds(scenario, agent->profile.width_m, agent->lateral_offset_m, agent->lateral_offset_m);
        band.clearance = kMotoBandClearance;
    }
    return band;
}

bool waits_for_second(const std::unordered_map<std::string,std::string>& held, const std::string& agent_id, const std::string& movement_id) {
    const auto found = held.find(agent_id);
    return found != held.end() && found->second == movement_id;
}

// Whether the short-link rule holds `agent` before `tr`: it is then not on its way, and nobody gives way to it.
bool short_link_held(const Scenario& scenario, const RoadOccupancyIndex& occupied, const SegmentIntervalsMap& meta, OwnerRegistry& owners,
    const Agent& agent, const RouteTransition& tr,
    const std::unordered_map<std::string,std::string>& through_held) {
    if (waits_for_second(through_held, agent.id, tr.movement_id)) return true;
    const double required = short_link_room(scenario, agent.route, tr, tr.entry, agent.profile.length_m);
    return required > 0 && query_room_ahead(occupied, meta, owners, agent.route, agent.id, tr.entry, required, agent.profile.gap_m,
        own_band(scenario, &agent)).room < required - kTolerance;
}

// A rider out to one side of his line lies in a neighbouring connector as well, and has those in a neighbouring connector within his own
// width, whether or not the two paths are declared to meet. Where one of two is such a rider, the body in the junction is laid on the
// other's path where it really is, and seen as anyone ahead is: a query passes over whatever ends behind the nose that asks, so of two
// beside each other the one whose nose is ahead goes on. "Neighbouring" is not a limit: whoever lies across a path is there for everybody
// on it, also one who crosses, and seen by all on that path.
void reserve_beside(RoadOccupancyIndex& occupied, SegmentIntervalsMap& meta, OwnerRegistry& owners, const Scenario& scenario,
    const std::vector<Agent>& agents, bool track_leader) {
    if (scenario.moto_lateral == MotoLateralMode::Off) return;
    // the connector a body is on or comes to next, as its place among the route's parts; 0 for none
    const auto next_connector = [](const Agent& agent) -> std::size_t {
        const double rear = agent.position - agent.profile.length_m / 2;
        for (std::size_t i = 1; i < agent.route.parts.size(); ++i) {
            const RoutePart& part = agent.route.parts[i];
            if (part.end > rear && part.segment->location.kind != SegmentLocation::Kind::Lane) return i;
        }
        return 0;
    };
    const auto aside = [](const Agent& agent) { return agent.type == "motorcycle" && agent.lateral_offset_m != 0; };
    for (const auto& body : agents) {
        if (body.has_lane_change || body.lateral) continue;
        const std::size_t at = next_connector(body);
        const double half = body.profile.length_m / 2;
        if (at == 0 || body.route.parts[at].offset >= body.position + half) continue;  // not in a junction
        const RoutePart& on = body.route.parts[at];
        Pose middle;
        bool placed = false;
        struct Seen { double from, end, min, max; bool laid; };
        std::map<std::size_t, Seen> paths;  // where it lies on each path looked at, by segment key
        for (const auto& other : agents) {
            if (other.id == body.id || !(aside(body) || aside(other))) continue;
            const std::size_t i = next_connector(other);
            if (i == 0) continue;
            const RoutePart& part = other.route.parts[i];
            // its own path and the others leaving its lane are reserved already
            if (part.segment == on.segment || other.route.parts[i - 1].segment == body.route.parts[at - 1].segment) continue;
            auto found = paths.find(part.segment->key);
            if (found == paths.end()) {
                if (!placed) middle = compute_agent_pose(body, false), placed = true;
                // its four corners: for a body lying across the path, its width runs along the path and not across it
                constexpr double none = std::numeric_limits<double>::infinity();
                double from = none, end = -none, min = none, max = -none;
                for (const double ahead : {-half, half}) for (const double side : {-body.profile.width_m / 2, body.profile.width_m / 2}) {
                    const auto [x, y] = body_point(middle, ahead, side);
                    const double station = station_nearest(*part.segment, x, y);
                    const auto at = seen_from(*part.segment, x, y);
                    const double across = at.second < 0 ? -at.first : at.first;
                    from = std::min(from, station), end = std::max(end, station), min = std::min(min, across), max = std::max(max, across);
                }
                found = paths.emplace(part.segment->key, Seen{from, end, min, max, false}).first;
            }
            Seen& seen = found->second;
            const auto [from, end, min, max, laid] = seen;
            const LateralBounds band = own_band(scenario, &other);
            if (laid || end <= from || std::isnan(band.min) || max + band.clearance <= band.min + kTolerance ||
                min - band.clearance >= band.max - kTolerance) continue;
            seen.laid = true;
            const double along = std::max(0.0, body.speed * std::cos(middle.yaw_rad - pose_at(other.route, part.offset + (from + end) / 2, 0.0).yaw_rad));
            const double braking = body.profile.braking_mps2, comfort = std::min(2.0, braking);
            const double row[road_interval_stride]{static_cast<double>(part.segment->key), static_cast<double>(owners.key_for(body.id)), from,
                end, min, max, 0.0, static_cast<double>(leader_class_code(body.type)), along};
            occupied.reserve(row, 1);
            OccupancyIntervalInfo info{body.id, from, end, track_leader, along, braking, body.profile.gap_m, body.cruise_mps,
                body.profile.acceleration_mps2, comfort, false, false, false, false, min, max, body.type == "car"};
            info.leader_code = static_cast<unsigned char>(leader_class_code(body.type));
            meta[part.segment->key].push_back(std::move(info));
        }
    }
}

// behaviour.full_exit: whether `agent` stands before `tr` because its exit is full (the gate's downstream_queue), so that he is
// not on his way, as before a short link. A driver rule, off unless the package says so (at lights the importer does, approved
// 2026-12-25; article 102 para. 1 item 13 keeps him out of the junction). One still moving may follow a leader that clears.
bool exit_full(const Scenario& scenario, const RoadOccupancyIndex& occupied, const SegmentIntervalsMap& meta, OwnerRegistry& owners,
    const Agent& agent, const RouteTransition& tr, const MovementPermit& permit) {
    if (!(permit.signal_group_id.empty() ? scenario.full_exit_unlit : scenario.full_exit_at_lights) || agent.speed > kTolerance)
        return false;
    const double start = permit.concurrent_followers ? tr.exit : tr.entry;
    const double required = permit.concurrent_followers ? agent.profile.length_m : tr.exit + agent.profile.length_m - tr.entry +
        (permit.rail >= 0 ? scenario.rail_crossings[permit.rail].exit_buffer : 0);
    return query_room_ahead(occupied, meta, owners, agent.route, agent.id, start, required, agent.profile.gap_m,
        own_band(scenario, &agent)).room < required - kTolerance;
}

// Whether somebody short of the junction `tr` enters keeps him from it: not one who is moving and turns off before it.
bool queued_ahead(const std::vector<Agent>& agents, const Agent& agent, const RouteTransition& tr, const RoomResult& room, double gap) {
    if (room.room >= gap-kTolerance) return false;
    if (!room.has_leader) return true;
    const auto ahead = std::find_if(agents.begin(),agents.end(),[&](const Agent& other) { return other.id == room.leader.id && other.id != agent.id; });
    return ahead == agents.end() || ahead->speed <= kTolerance || std::any_of(ahead->route.transitions.begin(),ahead->route.transitions.end(),
        [&](const auto& other) { return other.movement_id == tr.movement_id; });
}

ControlPlan plan_junctions(const Scenario& scenario, const SignalStates& signals,
    const std::vector<Agent>& agents, const RoadOccupancyIndex& occupied, const SegmentIntervalsMap& meta, OwnerRegistry& owners,
    const std::unordered_map<std::size_t,int64_t>& last_pass, const std::vector<bool>& alternating,
    const std::unordered_map<std::string,std::string>& through_held) {
    if (scenario.junctions.empty()) return {};
    struct Queue { int64_t count = 0; int64_t slow = 0; };
    std::map<std::pair<int,int>,Queue> queues;
    std::vector<ApproachHead> heads, observers;  // observers: an approach past its next control, seen but never held, selected or queued
    std::vector<ApproachHead> beyond;  // behaviour.yield_approach: next controls past the look-ahead, for those still on their way
    double upstream = 0;  // how far an approach is seen across uncontrolled joins and other controls (the importer's junctions only)
    for (const auto& junction : scenario.junctions) if (junction.take_turns) upstream = std::max(upstream, junction.lookahead_m);
    double longest = 0;  // behaviour.yield_approach: the longest any approach within the look-ahead needs to reach its line
    if (scenario.yield_due_at_arrival) for (const auto& agent : agents) {
        const double front = agent.position + agent.profile.length_m / 2;
        for (const auto& tr : agent.route.transitions) {
            if (tr.entry + kTolerance < front) continue;
            const auto found = scenario.permit_by_movement.find(tr.movement_id);
            if (found == scenario.permit_by_movement.end()) continue;
            const double gap = std::max(0.0, tr.entry - front);
            if (scenario.permits[found->second].junction >= 0 && gap <= upstream) longest = std::max(longest, approach_eta(scenario, agent, gap));
            break;
        }
    }
    for (const auto& agent : agents) {
        if (agent.free_pose && !agent.free_pose->on_route) continue;
        const double front = agent.position + agent.profile.length_m / 2;
        const double sight = upstream ? upstream + agent.speed * longest : 0;  // one on his way is looked for that much farther off
        bool headed = false;
        for (const auto& tr : agent.route.transitions) {
            if (tr.entry + kTolerance < front) continue;
            const double gap = std::max(0.0, tr.entry - front);
            const auto found = scenario.permit_by_movement.find(tr.movement_id);
            if (found == scenario.permit_by_movement.end()) {
                if (!upstream || tr.entry - front > sight) break;
                continue;
            }
            const auto& permit = scenario.permits[found->second];
            if (!junction_active(scenario, permit, signals)) {
                // A signed or lane-merge yield, or a green: the main-road vehicle drives on to the junction behind it.
                if (!upstream || gap > sight ||
                    (!permit.signal_group_id.empty() && !signal_proceeds(control_signal(signals, permit)))) break;
                continue;
            }
            const auto& junction = scenario.junctions[permit.junction];
            const bool far = gap > junction.lookahead_m;
            // With the switch, one past the look-ahead is noted whether or not he still has a junction to pass before it.
            if ((far && !scenario.yield_due_at_arrival) || (!far && headed && !junction.take_turns)) break;
            if (!headed && !far && junction.alternation_minimum && gap <= junction.alternation_distance) {
                auto& queue = queues[{permit.junction,permit.junction_approach}];
                ++queue.count;
                if (agent.speed <= junction.alternation_speed) ++queue.slow;
            }
            if (queued_ahead(agents,agent,tr,query_room_ahead(occupied, meta, owners, agent.route, agent.id, front, gap, 0, own_band(scenario, &agent)),gap) ||
                short_link_held(scenario, occupied, meta, owners, agent, tr, through_held)) break;
            if (far) {
                if (agent.speed > kTolerance) beyond.push_back({&agent, &permit, gap, approach_eta(scenario, agent, gap)});
                break;
            }
            (headed ? observers : heads).push_back({&agent, &permit, gap, approach_eta(scenario, agent, gap)});
            headed = true;
            if (!upstream) break;
        }
    }

    ControlPlan plan;
    auto& holds = plan.yields;
    plan.junction_winners.resize(scenario.junctions.size());
    plan.junction_alternating.resize(scenario.junctions.size());
    std::vector<double> modes(scenario.junctions.size()), selected(scenario.junctions.size());
    std::vector<int> competing(scenario.junctions.size());
    for (const auto& [key,queue] : queues) {
        const auto group = key.first;
        const auto min = scenario.junctions[group].alternation_minimum;
        if ((alternating[group] && queue.count > 0) || queue.slow >= min) ++competing[group];
    }
    for (std::size_t i = 0; i < modes.size(); ++i) {
        plan.junction_alternating[i] = competing[i] >= 2;
        modes[i] = plan.junction_alternating[i] ? 1.0 : 0.0;
    }
    std::vector<double> rows, ids, blockers;
    for (const auto& head : heads) {
        const std::size_t first = blockers.size();
        // behaviour.yield_approach: the other's gap counts from when he reaches his line.
        const double own = scenario.yield_due_at_arrival ? head.eta : 0;
        const double due = scenario.junctions[head.permit->junction].min_gap_s + own;
        for (std::size_t i = 0; i < heads.size(); ++i) {
            const auto& other = heads[i];
            if (other.eta >= due) continue;
            if (std::any_of(head.permit->priorities.begin(), head.permit->priorities.end(),
                [&](const auto& p) { return p.permit_key == other.permit->key; })) blockers.push_back(i);
        }
        // One standing at the control before (or held there) is not coming. -1: no release by turns can clear a vehicle that is.
        for (const auto& other : observers) {
            if (other.agent == head.agent || other.agent->speed <= kTolerance || other.eta >= due) continue;
            if (std::any_of(head.permit->priorities.begin(), head.permit->priorities.end(),
                [&](const auto& p) { return p.permit_key == other.permit->key; })) blockers.push_back(-1);
        }
        for (const auto& other : beyond) {
            const auto gives_way = [](const MovementPermit& a, const MovementPermit& b) {
                return std::any_of(a.priorities.begin(), a.priorities.end(), [&](const auto& p) { return p.permit_key == b.key; });
            };
            // Only one with priority over him: of two who both give way, neither is asked from so far.
            if (other.eta < due && other.gap <= scenario.junctions[head.permit->junction].lookahead_m + other.agent->speed * own &&
                gives_way(*head.permit, *other.permit) && !gives_way(*other.permit, *head.permit)) blockers.push_back(-1);
        }
        if (blockers.size() > first) {
            holds.emplace(head.agent->id, head.permit->key);
            if (blockers[first] >= 0) plan.yield_to.emplace(head.agent->id, heads[static_cast<std::size_t>(blockers[first])].agent->id);
        }
        const auto& junction = scenario.junctions[head.permit->junction];
        const auto previous = last_pass.find(head.permit->key);
        rows.insert(rows.end(), {static_cast<double>(head.permit->junction), static_cast<double>(head.agent->request_tick),
            head.gap, static_cast<double>(head.gap <= 0.05 && head.agent->speed <= kTolerance),
            static_cast<double>(head.gap <= junction.alternation_distance),
            previous == last_pass.end() ? -1 : static_cast<double>(previous->second),
            static_cast<double>(ids.size()), static_cast<double>(head.agent->id.size()),
            static_cast<double>(first), static_cast<double>(blockers.size() - first)});
        for (unsigned char c : head.agent->id) ids.push_back(c);
    }
    if (!heads.empty() && (!holds.empty() || std::any_of(modes.begin(),modes.end(),[](double value){ return value != 0; }))) {
        junction::select_unsignalized_releases(rows.data(), heads.size(), modes.data(), modes.size(),
            ids.data(), blockers.data(), selected.data());
        for (std::size_t group = 0; group < selected.size(); ++group) {
            if (selected[group] < 0) continue;
            const auto& id = heads[static_cast<std::size_t>(selected[group])].agent->id;
            holds.erase(id);
            if (modes[group]) plan.junction_winners[group] = id;
        }
    }
    return plan;
}

bool signal_proceeds(const std::string& signal);

// yield_rules[].lane_drop_turns: while both lanes queue, one by one in turn (道路交通安全規則 art. 98 para. 1 item 4); otherwise
// the give-way rule alone. "Queue" is the test signed for unsignalized junctions (G27 D37, appendix B; N-039): within
// min(18 m, look-ahead) of the line, at least 2 vehicles at 1 m/s or less, on each lane; once on, while each has a vehicle there.
// The turn does not hold the other lane when its own front cannot go and the other's can.
void plan_lane_drops(ControlPlan& plan, const Scenario& scenario, const SignalStates& signals, const std::vector<Agent>& agents,
    const RoadOccupancyIndex& occupied, const SegmentIntervalsMap& meta, OwnerRegistry& owners, std::vector<LaneDropState>& states,
    int64_t tick) {
    constexpr double kQueueDistance = 18, kQueueSpeed = 1;
    constexpr int kQueueMinimum = 2;
    for (std::size_t k = 0; k < scenario.lane_drops.size(); ++k) {
        const auto& drop = scenario.lane_drops[k];
        auto& state = states[k];
        const MovementPermit* permits[2] = {&scenario.permits[drop.through], &scenario.permits[drop.merging]};
        const double reach = std::min(kQueueDistance, permits[1]->yield->lookahead);
        struct Side { int count = 0, slow = 0; const Agent* head = nullptr; const RouteTransition* tr = nullptr; double gap = 0; } sides[2];
        for (const auto& agent : agents) {
            if (agent.free_pose && !agent.free_pose->on_route) continue;
            const double front = agent.position + agent.profile.length_m / 2;
            for (const auto& tr : agent.route.transitions) {
                for (int side = 0; side < 2; ++side) {
                    // the one that was at the front is past the line: that lane has had its turn
                    if (tr.movement_id == permits[side]->movement_id && agent.id == state.head[side] &&
                        tr.entry + kTolerance < front) state.last[side] = tick;
                }
                if (tr.entry + kTolerance < front) continue;
                const auto found = scenario.permit_by_movement.find(tr.movement_id);
                if (found == scenario.permit_by_movement.end()) continue;
                const double gap = std::max(0.0, tr.entry - front);
                for (int side = 0; side < 2; ++side) {
                    if (found->second != permits[side]->key || gap > reach) continue;
                    auto& queue = sides[side];
                    ++queue.count;
                    if (agent.speed <= kQueueSpeed) ++queue.slow;
                    if (!queue.head || gap < queue.gap) { queue.head = &agent; queue.tr = &tr; queue.gap = gap; }
                }
                break;
            }
        }
        bool competing[2];
        for (int side = 0; side < 2; ++side) {
            competing[side] = (state.alternating && sides[side].count > 0) || sides[side].slow >= kQueueMinimum;
            state.head[side] = sides[side].head ? sides[side].head->id : std::string();
        }
        state.alternating = competing[0] && competing[1];
        if (!state.alternating) continue;
        const auto blocked = [&](int side) {
            const Agent& agent = *sides[side].head;
            const auto& tr = *sides[side].tr;
            const auto& permit = *permits[side];
            const double front = agent.position + agent.profile.length_m / 2, gap = sides[side].gap;
            if (agent.failure || plan.blocked_crossings.count(permit.key) || plan.yields.count(agent.id) ||
                (!permit.signal_group_id.empty() && !signal_proceeds(control_signal(signals, permit)))) return true;
            if (queued_ahead(agents, agent, tr, query_room_ahead(occupied, meta, owners, agent.route, agent.id, front, gap, 0,
                    own_band(scenario, &agent)), gap)) return true;
            const double required = tr.exit + agent.profile.length_m - tr.entry;
            return query_room_ahead(occupied, meta, owners, agent.route, agent.id, tr.entry, required, agent.profile.gap_m,
                own_band(scenario, &agent)).room < required - kTolerance;
        };
        int turn = state.last[0] <= state.last[1] ? 0 : 1;
        if (blocked(turn) && !blocked(1 - turn)) turn = 1 - turn;
        plan.drop_wait.emplace(sides[1 - turn].head->id, permits[1 - turn]->key);
        if (turn == 1) plan.drop_go.emplace(sides[1].head->id, permits[1]->key);
    }
}

bool signal_proceeds(const std::string& signal) {
    return signal == "green" || signal == "permissive_green" || signal == "flashing_yellow" || signal == "flashing_red";
}

// JSON.stringify of a string (RFC 8259 escapes as ECMAScript writes them), for the draw's hash text.
void append_json_string(std::string& out, const std::string& text) {
    static constexpr char kHex[] = "0123456789abcdef";
    out += '"';
    for (const unsigned char c : text) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\b': out += "\\b"; break;
            case '\f': out += "\\f"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) { out += "\\u00"; out += kHex[c >> 4]; out += kHex[c & 15]; }
                else out += static_cast<char>(c);
        }
    }
    out += '"';
}

// The driver's rolling willingness, the same draw as research/corridor-stop-controls.mjs:71-73:
//   behaviour_legacy "pre-g27" (JS `legacy`): sha256(JSON.stringify(["corridor-stop-compliance-v1", seed, agent.id])).readUInt32LE() / 2**32
//   default "off": engineUniform(stream, "engine.corridor.stop_compliance", agent.id, []), i.e. uniformFromDigest of
//   sha256(JSON.stringify(["g27-engine-streams-v1", seed, purpose, agent.id, []])) (the behaviour library: engine-streams.js:12 and
//   :76-78, streams.js:30-36); willing = fraction < probability (corridor-stop-controls.mjs:73).
// Both are pure functions of (seed, agent id), so the draw order is irrelevant, as in JS.
bool willing_to_roll(const StopCompliance& config,const Agent& agent,bool phase_1b) {
    const auto probability = config.probabilities.find(agent.type);
    if (probability == config.probabilities.end()) return false;
    double fraction;
    if (phase_1b) {
        fraction = engine_uniform(config.seed,"engine.corridor.stop_compliance",agent.id);
    } else {
        std::string text = "[\"corridor-stop-compliance-v1\"," + std::to_string(config.seed) + ",";
        append_json_string(text,agent.id);
        text += "]";
        const auto digest = detail::sha256_bytes(reinterpret_cast<const std::uint8_t*>(text.data()),text.size());
        const std::uint64_t word = std::uint64_t(digest[0]) | (std::uint64_t(digest[1]) << 8) | (std::uint64_t(digest[2]) << 16) | (std::uint64_t(digest[3]) << 24);
        fraction = static_cast<double>(word) / 4294967296.0;
    }
    return fraction < probability->second;
}

bool rolling_control(const MovementPermit& permit,const StopCompliance& config,const Agent& agent,bool flashing) {
    return (!permit.stop_control_id.empty() || flashing) && permit.junction < 0 && permit.rail < 0 &&
        permit.single_lane < 0 && (permit.all_way_stop < 0 || (config.all_way && agent.response_role.empty())) &&
        !agent.has_lane_change && agent.lateral_offset_m == 0;
}

// GB red with amber "also means STOP" (Traffic Signs Manual ch. 6, 6.1.1): every rule reads it as red; observations keep the name.
std::string rule_state(const std::string& state) {
    return state == "red_yellow" ? std::string("red") : state;
}

bool can_turn_on_red(const MovementPermit& permit,const SignalStates& signals,int64_t tick) {
    if (!permit.right_on_red || !permit.right_on_red->permitted) return false;
    const auto signal = signals.find(permit.signal_group_id);
    if (signal == signals.end() || rule_state(signal->second.state) != "red" || !signal->second.fault_id.empty() ||
        !signal->second.fail_safe_id.empty() || signal->second.source == "emergency_signal_preemption" ||
        signal->second.source == "rail_signal_preemption") return false;
    return std::none_of(permit.right_on_red->prohibited.begin(),permit.right_on_red->prohibited.end(),
        [&](const auto& row){ return row.first <= tick && tick < row.second; });
}

std::string control_signal(const SignalStates& signals, const MovementPermit& permit) {
    const auto found = signals.find(permit.signal_group_id);
    return found == signals.end() ? "unknown" : rule_state(found->second.state);
}

// short_link "wait-unless-through-both-v1" (user approved 2026-12-24): besides the room, a car enters the first junction only if it can also go
// straight through each junction the short link leads to: the light there is green now and until it has cleared it, and nobody it gives way to
// there will be in that junction, or due within its gap, when it gets there, by the core's own approach_eta, gap times and look-aheads. A movement that must stop there anyway is not
// asked. Returns agent -> the movement it waits before. Read before planning, so that nobody gives way to a car that waits.
std::unordered_map<std::string,std::string> through_holds(const Scenario& scenario, const SignalStates& signals, const std::vector<Agent>& agents,
    int64_t tick) {
    std::unordered_map<std::string,std::string> held;
    if (!scenario.short_link_through) return held;
    const auto permit_of = [&](const RouteTransition& tr) -> const MovementPermit* {
        const auto found = scenario.permit_by_movement.find(tr.movement_id);
        return found == scenario.permit_by_movement.end() ? nullptr : &scenario.permits[found->second];
    };
    const auto ahead = [](const Agent& agent) {
        const double front = agent.position + agent.profile.length_m / 2;
        return std::find_if(agent.route.transitions.begin(), agent.route.transitions.end(),
            [&](const auto& tr) { return tr.entry + kTolerance >= front; });
    };
    // Who is on the way to each movement: a car's next one only, and one that stands, or waits at a red, is not coming.
    // Movement reservations and conflict_keys are not read here.
    struct Due { const Agent* agent; double gap, clear; };  // to its junction, and to have left it
    std::vector<std::vector<Due>> due(scenario.permits.size());
    for (const auto& agent : agents) {
        const auto tr = ahead(agent);
        const double nose = agent.position + agent.profile.length_m / 2;
        for (auto in = agent.route.transitions.begin(); in != tr; ++in) {  // one still inside a junction is there, standing or not
            if (in->exit <= nose - agent.profile.length_m) continue;
            if (const auto* permit = permit_of(*in)) due[permit->key].push_back({&agent, 0,
                agent.speed <= kTolerance ? std::numeric_limits<double>::infinity() : in->exit + agent.profile.length_m - nose});
        }
        if (agent.speed <= kTolerance || tr == agent.route.transitions.end()) continue;
        const auto* permit = permit_of(*tr);
        if (!permit || (!permit->signal_group_id.empty() && !signal_proceeds(control_signal(signals, *permit)))) continue;
        const double front = agent.position + agent.profile.length_m / 2;
        due[permit->key].push_back({&agent, std::max(0.0, tr->entry - front), tr->exit + agent.profile.length_m - front});
    }
    for (const auto& agent : agents) {
        const auto first = ahead(agent);
        if (first == agent.route.transitions.end() ||
            short_link_room(scenario, agent.route, *first, first->entry, agent.profile.length_m) <= 0) continue;
        const double front = agent.position + agent.profile.length_m / 2;
        for (auto tr = first + 1; tr != agent.route.transitions.end() &&
                scenario.short_links.count(agent.route.lane_ids[tr - agent.route.transitions.begin()]); ++tr) {
            const auto* permit = permit_of(*tr);
            if (!permit) continue;
            const auto signal = control_signal(signals, *permit);
            const bool active = junction_active(scenario, *permit, signals);
            if (!permit->stop_control_id.empty() || permit->all_way_stop >= 0 || signal == "flashing_red" ||
                (active && junction_requires_stop(*permit))) continue;
            bool blocked = false;
            if (!permit->signal_group_id.empty()) {
                const auto clear = tick + static_cast<int64_t>(std::ceil(approach_eta(scenario, agent, tr->exit + agent.profile.length_m - front) / scenario.dt));
                const auto state = signals.find(permit->signal_group_id);
                blocked = !signal_proceeds(signal) || (state->second.until_tick <= scenario.duration_ticks && clear > state->second.until_tick);
            }
            const double arrival = approach_eta(scenario, agent, std::max(0.0, tr->entry - front));
            const auto coming = [&](std::size_t key, double lookahead, double gap) {
                return std::any_of(due[key].begin(), due[key].end(), [&](const Due& other) {
                    return other.agent != &agent && other.gap <= lookahead && approach_eta(scenario, *other.agent, other.gap) < arrival + gap &&
                        approach_eta(scenario, *other.agent, other.clear) > arrival; });  // one that has left by then is no longer there
            };
            if (permit->yield && (permit->yield->signal.empty() || permit->yield->signal == signal)) {
                for (const auto key : permit->yield->priorities) blocked = blocked || coming(key, permit->yield->lookahead, permit->yield->gap);
            }
            if (active) {
                const auto& junction = scenario.junctions[permit->junction];
                for (const auto& p : permit->priorities) blocked = blocked || coming(p.permit_key, junction.lookahead_m, junction.min_gap_s);
            }
            if (blocked) { held.emplace(agent.id, first->movement_id); break; }
        }
    }
    return held;
}

DrivingWeather driving_weather(const Scenario& scenario, const Agent& agent, int64_t tick);

// A vehicle's own approach on a route, given to gate_ahead only where the front is the real one (R25).
struct Approach {
    double front;
    double speed;
    double capability;
};

// R25 (behaviour/yellow_decision.h, cannot-stop-goes-v1): the light is yellow and the vehicle cannot stop before the line, so the signal does not hold it.
bool yellow_goes(const Scenario& scenario, const SignalStates& signals, const MovementPermit& permit, double entry, const Approach& approach) {
    return scenario.yellow_decision && scenario.yellow_decision->cannot_stop_goes && !permit.signal_group_id.empty() &&
        control_signal(signals, permit) == "yellow" &&
        behaviour::cannot_stop(std::max(0.0, entry - approach.front), approach.speed, approach.capability, scenario.dt);
}

// left_wait (設置規則 §184): who may drive past the approach line into his waiting box, and who in one has had the arrow. A box
// takes as many as stand wholly in it, counted from the front of the queue whether they have reached it or not; they go in on the
// through green, when the arrow follows it. One who cannot stop at the approach line when that green turns amber goes in too.
// Whoever is past the approach line without having been sent in went by the arrow (or its amber) and is not stopped again.
// centre_wait (a box with no through group): they go in on their own green, or an amber they cannot stop for, when the road past
// the junction takes all of them; nobody past the approach line is held by that light again. What he gives way to is judged at
// the waiting line by the gates of the stop line.
void plan_left_boxes(ControlPlan& plan, const Scenario& scenario, const SignalStates& signals, std::vector<Agent>& agents,
    const RoadOccupancyIndex& occupied, const SegmentIntervalsMap& meta, OwnerRegistry& owners, int64_t tick) {
    constexpr double kChangeS = 15;  // the arrow of the same cycle: green within this after the through green (ASSUMED)
    struct Due { double to; Agent* agent; const MovementPermit* permit; double exit; };
    std::vector<std::vector<Due>> queue(scenario.left_boxes.size());
    for (auto& agent : agents) {
        const double front = agent.position + agent.profile.length_m / 2;
        if (front > agent.left_sent + kTolerance) agent.left_sent = -1;
        if (front > agent.left_released + kTolerance) agent.left_released = -1;
        for (const auto& tr : agent.route.transitions) {
            const auto found = scenario.permit_by_movement.find(tr.movement_id);
            if (tr.movement_id.empty() || found == scenario.permit_by_movement.end()) continue;
            const auto& permit = scenario.permits[found->second];
            if (permit.left_box < 0 || tr.entry + scenario.left_boxes[permit.left_box].line + kTolerance < front) continue;
            queue[permit.left_box].push_back({tr.entry - front, &agent, &permit, tr.exit});
            break;
        }
    }
    for (std::size_t i = 0; i < queue.size(); ++i) {
        const auto& box = scenario.left_boxes[i];
        std::sort(queue[i].begin(), queue[i].end(), [](const Due& a, const Due& b) { return a.to < b.to; });
        double used = 0;
        for (const auto& [to, agent, permit, exit] : queue[i]) {
            const bool arrow = signal_proceeds(control_signal(signals, *permit));
            const double line = agent->position + agent->profile.length_m / 2 + to + box.line;
            used += (used > 0 ? agent->profile.gap_m : 0) + agent->profile.length_m;
            if (to < -kTolerance) {
                // His own light has ended and he has not left the centre yet: whoever would cross his way waits for him. Not the
                // streams of his own green, which he gives way to or takes turns with.
                if (!arrow && box.through_group.empty()) {
                    for (const auto key : permit->conflict_keys) {
                        if (scenario.permits[key].signal_group_id != permit->signal_group_id) plan.centre_clearing.insert(key);
                    }
                }
                if (arrow || box.through_group.empty() || std::abs(agent->left_sent - line) > kTolerance) agent->left_released = line;
                continue;
            }
            agent->left_sent = -1;  // behind the approach line, what he was told a tick ago no longer counts
            const bool fits = used <= box.line - box.from + kTolerance;
            if (box.through_group.empty()) {
                const auto own = control_signal(signals, *permit);
                if (fits && (arrow || (own == "yellow" && behaviour::cannot_stop(std::max(0.0, to), agent->speed,
                        braking_capability(agent->profile, scenario.phase_1b), scenario.dt))) &&
                    query_room_ahead(occupied, meta, owners, agent->route, agent->id, exit, used, agent->profile.gap_m,
                        own_band(scenario, agent)).room >= used - kTolerance) {
                    plan.left_enter.insert(agent->id);
                }
                continue;
            }
            const auto through = signals.find(box.through_group);
            if (arrow || !fits || through == signals.end()) continue;
            const bool green = through->second.state == "green";
            if (!green && !(through->second.state == "yellow" && behaviour::cannot_stop(std::max(0.0, to), agent->speed,
                    braking_capability(agent->profile, scenario.phase_1b), scenario.dt))) continue;
            const int64_t end = green ? through->second.until_tick : through->second.tick;
            for (int64_t after = 0; after * scenario.dt <= kChangeS; ++after) {
                if (signal_state_at(scenario, permit->signal_group_id, end + after).state == "green") {
                    plan.left_enter.insert(agent->id);
                    agent->left_sent = line;
                    break;
                }
            }
        }
    }
}

// Whether a vehicle on this movement neither stops nor gives way for the junction itself. `yellow`: he goes through it.
bool goes_through(const Scenario& scenario, const SignalStates& signals, const MovementPermit& permit, bool yellow) {
    const auto signal = control_signal(signals, permit);
    if (!permit.signal_group_id.empty() && !signal_proceeds(signal) && !yellow) return false;
    if (signal == "flashing_red" || !permit.stop_control_id.empty() || permit.all_way_stop >= 0) return false;
    if (permit.yield && (permit.yield->signal.empty() || permit.yield->signal == signal)) return false;
    return !junction_active(scenario, permit, signals) || permit.priorities.empty();
}

void plan_yield_approaches(ControlPlan& plan, const Scenario& scenario, const SignalStates& signals,
    const std::vector<Agent>& agents, const RoadOccupancyIndex& occupied, const SegmentIntervalsMap& meta,
    OwnerRegistry& owners) {
    if (!scenario.has_yield_rules) return;
    std::vector<double> lookahead(scenario.permits.size());
    std::vector<double> circulating(scenario.permits.size());
    double roundabout = 0;
    for (const auto& permit : scenario.permits) {
        if (!permit.yield) continue;
        const auto& rule = *permit.yield;
        for (const auto key : rule.priorities) {
            lookahead[key] = std::max(lookahead[key],rule.lookahead);
            if (rule.roundabout) {
                roundabout = std::max(roundabout,rule.lookahead);
                circulating[key] = std::max(circulating[key],rule.lookahead);
            }
        }
    }
    plan.priority_approaches.resize(scenario.permits.size());
    // behaviour.yield_approach: the longest any who gives way to each needs to reach his line; the other is looked for that
    // much farther off.
    std::vector<double> arriving(scenario.permits.size());
    double longest = 0;
    if (scenario.yield_due_at_arrival) for (const auto& agent : agents) {
        const double front = agent.position + agent.profile.length_m/2;
        for (const auto& tr : agent.route.transitions) {
            if (tr.entry + kTolerance < front) continue;
            const auto found = scenario.permit_by_movement.find(tr.movement_id);
            if (found == scenario.permit_by_movement.end()) continue;
            const auto& rule = scenario.permits[found->second].yield;
            const double gap = std::max(0.0,tr.entry-front);
            if (rule && rule->signal.empty() && gap <= rule->lookahead) {
                const double eta = approach_eta(scenario, agent,gap);
                for (const auto key : rule->priorities) arriving[key] = std::max(arriving[key],eta);
                longest = std::max(longest,eta);
            }
            break;
        }
    }
    // behaviour.full_exit drops one standing before a full exit from those who are coming, and whoever gives way to him goes. Should
    // the exit then free with that one too close to stop, the released one has to let him by (gate_controls).
    if (scenario.full_exit_unlit || scenario.full_exit_at_lights) for (const auto& agent : agents) {
        if (agent.speed <= kTolerance) continue;
        const double front = agent.position + agent.profile.length_m/2;
        for (const auto& tr : agent.route.transitions) {
            if (tr.entry + kTolerance < front) continue;
            const auto found = scenario.permit_by_movement.find(tr.movement_id);
            if (found == scenario.permit_by_movement.end()) continue;
            const auto& permit = scenario.permits[found->second];
            const double braking = braking_capability(agent.profile,scenario.phase_1b,driving_weather(scenario,agent,plan.tick).grip);
            if (permit.yield && braking_distance(agent.speed,
                    behaviour::preferred_braking(braking,agent.profile.comfort_decel_mps2,1.0),scenario.dt) > tr.entry-front+kTolerance &&
                (permit.signal_group_id.empty() || signal_proceeds(control_signal(signals,permit)) ||
                    (scenario.yellow_decision && yellow_goes(scenario,signals,permit,tr.entry,{front,agent.speed,braking})))) {
                for (const auto key : permit.yield->priorities) plan.gone.emplace(key,agent.id);
            }
            break;
        }
    }
    const double farthest = *std::max_element(lookahead.begin(), lookahead.end());
    for (const auto& agent : agents) {
        if (agent.free_pose && !agent.free_pose->on_route) continue;
        const double front = agent.position + agent.profile.length_m/2;
        bool next = true;
        for (const auto& tr : agent.route.transitions) {
            if (tr.entry + kTolerance < front) continue;
            const auto found = scenario.permit_by_movement.find(tr.movement_id);
            const double gap = std::max(0.0,tr.entry-front);
            const bool ring = roundabout > 0 && scenario.roundabout_lanes.count(tr.next_lane) &&
                scenario.roundabout_lanes.count(agent.route.lane_ids[&tr - agent.route.transitions.data()]);
            // A join without a permit is no junction: a lane split along his way hides nobody within the look-ahead.
            if (next && !ring && found == scenario.permit_by_movement.end() && gap <= farthest + agent.speed*longest) continue;
            const double reach = found == scenario.permit_by_movement.end() ? 0 : agent.speed*arriving[found->second];
            // behaviour.yield_sight: nor does a junction by name that he goes through; one who must wait there is not yet coming.
            const bool through = scenario.yield_sight_past_junctions && next && !ring && found != scenario.permit_by_movement.end() &&
                gap <= farthest && goes_through(scenario, signals, scenario.permits[found->second], scenario.yellow_decision &&
                    yellow_goes(scenario, signals, scenario.permits[found->second], tr.entry, {front, agent.speed,
                        braking_capability(agent.profile, scenario.phase_1b, driving_weather(scenario, agent, plan.tick).grip)}));
            if ((!next && !ring) || gap > (ring ? roundabout : found == scenario.permit_by_movement.end() ?
                0 : lookahead[found->second]) + reach) {
                if (through) continue;
                break;
            }
            if (found != scenario.permit_by_movement.end()) {
                const auto& permit = scenario.permits[found->second];
                // a priority vehicle that goes through its yellow is still coming
                if (!permit.signal_group_id.empty() && !signal_proceeds(control_signal(signals,permit)) && !(scenario.yellow_decision &&
                    yellow_goes(scenario,signals,permit,tr.entry,{front,agent.speed,
                        braking_capability(agent.profile,scenario.phase_1b,driving_weather(scenario,agent,plan.tick).grip)}))) break;
                const double distance = next ? lookahead[permit.key] : circulating[permit.key];
                if (distance > 0 && gap <= distance + reach &&
                    // in his own band: a rider he passes beside is no queue ahead of him
                    !queued_ahead(agents,agent,tr,query_room_ahead(occupied,meta,owners,agent.route,agent.id,front,gap,0,own_band(scenario,&agent)),gap) &&
                    !short_link_held(scenario,occupied,meta,owners,agent,tr,plan.through_held) &&
                    !exit_full(scenario,occupied,meta,owners,agent,tr,permit)) {
                    plan.priority_approaches[permit.key].push_back({&agent,&permit,gap,approach_eta(scenario, agent,gap)});
                }
            }
            if (through) continue;
            next = false;
            if (!ring) break;
        }
    }
}

std::optional<std::pair<double, double>> joint_single_lane_span(const JointSingleLaneControl& group,
    int direction, const Route& route) {
    const auto& moves = group.movements[direction];
    const auto entry = std::find_if(route.transitions.begin(), route.transitions.end(),
        [&](const auto& tr) { return tr.movement_id == moves.front(); });
    if (static_cast<std::size_t>(route.transitions.end() - entry) < moves.size() ||
        !std::equal(moves.begin(), moves.end(), entry, [](const auto& id, const auto& tr) { return id == tr.movement_id; })) {
        return std::nullopt;
    }
    return std::make_pair(entry->entry - group.setback[direction],
        (entry + moves.size() - 1)->exit + group.clearance[direction]);
}

struct GateResult {
    double gap = std::numeric_limits<double>::infinity();
    std::string reason;
    std::string light;  // v0.9 batch 4: the signal state at the moment, set with reason "signal"
    std::string blocker;  // who the gate waits for, where one vehicle can be named; read only by the wait-graph trace
    // The transition of the agent's route whose control holds, set by gate_ahead (null: no gate of one transition). It points into
    // that route. Read only for the driven car's wait.
    const RouteTransition* at = nullptr;
    GateResult(double g = std::numeric_limits<double>::infinity(), std::string r = {}, std::string l = {}, std::string b = {})
        : gap(g), reason(std::move(r)), light(std::move(l)), blocker(std::move(b)) {}
};

void plan_pullover(Agent& agent, const Scenario& scenario, double cap,
    const std::unordered_set<std::string>& closed, const std::vector<Agent>& agents) {
    VehicleFailure failure;
    failure.state = "braking_in_lane";
    if (cap > 0 && !agent.has_lane_change && agent.lateral_offset_m == 0) {
        const auto& part = route_part_at(agent.route,agent.position);
        const auto& lane = part.segment->location.lane_id;
        const auto at = std::find(agent.route.lane_ids.begin(),agent.route.lane_ids.end(),lane);
        const double front = agent.position + agent.profile.length_m/2;
        if (at != agent.route.lane_ids.end() && front <= part.end + kTolerance) {
            for (const auto& refuge : scenario.refuges) {
                if (refuge.entry != lane || closed.count(refuge.lane) || refuge.stop_front < agent.profile.length_m ||
                    scenario.network.lane_width(refuge.lane).value_or(0) < agent.profile.width_m) continue;
                if (std::any_of(agents.begin(),agents.end(),[&](const auto& other) {
                    return other.id != agent.id && ((other.failure && other.failure->refuge == refuge.lane) ||
                        route_part_at(other.route,other.position).segment->location.lane_id == refuge.lane);
                })) continue;
                std::vector<std::string> lanes(agent.route.lane_ids.begin(),std::next(at));
                lanes.push_back(refuge.lane);
                if (!scenario.network.allows_route(lanes,agent.type)) continue;
                auto route = scenario.network.build_route(lanes);
                const double stop = route.parts.back().offset + refuge.stop_front;
                const double braking = braking_capability(agent.profile,scenario.phase_1b);
                if (stop - front < agent.speed*scenario.dt + agent.speed*agent.speed/(2*braking)) continue;
                agent.route = std::move(route);
                failure.state = "seeking_refuge";
                failure.cap = cap;
                failure.refuge = refuge.lane;
                failure.pullover = refuge.id;
                failure.stop_front = stop;
                break;
            }
        }
    }
    agent.failure = std::move(failure);
    agent.required_transfer.reset();
    agent.has_lane_change_intent = false;
}

bool repair_pullover(Agent& agent, const Scenario& scenario, const std::unordered_set<std::string>& closed) {
    const auto& part = route_part_at(agent.route,agent.position);
    const auto& lane = part.segment->location.lane_id;
    if (lane.empty() || closed.count(lane)) return false;
    const auto position = std::find(agent.route.lane_ids.begin(),agent.route.lane_ids.end(),lane);
    std::vector<std::string> ids(agent.route.lane_ids.begin(),position);
    const auto tail = scenario.network.find_route(lane,agent.destination,agent.type,&closed,ids);
    if (!tail) return false;
    ids.insert(ids.end(),tail->begin(),tail->end());
    if (!scenario.network.allows_route(ids,agent.type)) return false;
    auto route = scenario.network.build_route(ids);
    if (scenario.merge_guard && !scenario.merge_guard->can_clear_merge_outlet(route,agent.profile)) return false;
    agent.route = std::move(route);
    return true;
}

std::optional<Route> detour(const Scenario& scenario, const Route& route, std::size_t lane_index,
    const std::string& type, const VehicleProfile& profile, const std::unordered_set<std::string>& closed) {
    const auto current = route.lane_ids.begin()+lane_index;
    if (closed.empty() || closed.count(*current) ||
        std::none_of(std::next(current),route.lane_ids.end(),[&](const auto& lane){ return closed.count(lane); })) {
        return std::nullopt;
    }
    std::vector<std::string> prefix(route.lane_ids.begin(),current);
    auto excluded = closed;
    excluded.insert(prefix.begin(),prefix.end());
    const auto tail = scenario.network.find_route(*current,route.lane_ids.back(),type,&excluded,prefix);
    if (!tail) return std::nullopt;
    prefix.insert(prefix.end(),tail->begin(),tail->end());
    auto changed = scenario.network.build_route(prefix);
    if (scenario.merge_guard && !scenario.merge_guard->can_clear_merge_outlet(changed,profile)) return std::nullopt;
    return changed;
}

double path_conflict_gap(const Scenario& scenario, const Route& route, const std::string& agent,
    double front, double horizon, const SegmentIntervalsMap& meta, std::string* blocker = nullptr) {
    double nearest = std::numeric_limits<double>::infinity();
    for (const auto& group : scenario.path_conflicts) {
        for (const auto& path : group) {
            double line = std::numeric_limits<double>::infinity();
            bool matches = false;
            for (const auto& span : path) {
                const auto part = std::find_if(route.parts.begin(),route.parts.end(),
                    [&](const auto& p) { return p.segment->key == span.segment; });
                if (part == route.parts.end()) {
                    matches = false;
                    break;
                }
                matches = true;
                line = std::min(line,part->offset+span.start);
            }
            if (!matches || line + kTolerance < front || line > front+horizon) continue;
            bool occupied = false;
            for (const auto& other : group) {
                if (&other == &path) continue;
                for (const auto& span : other) {
                    const auto rows = meta.find(span.segment);
                    if (rows == meta.end()) continue;
                    for (const auto& row : rows->second) {
                        if (row.id == agent || row.until <= span.start+kTolerance || row.from >= span.end-kTolerance) continue;
                        occupied = true;
                        if (blocker) *blocker = row.id;
                        break;
                    }
                }
            }
            if (occupied) nearest = std::min(nearest,std::max(0.0,line-front));
        }
    }
    return nearest;
}

void reserve_emergency_peer(RoadOccupancyIndex& occupied, SegmentIntervalsMap& meta, OwnerRegistry& owners,
    const Scenario& scenario, const Agent& agent, double position, double offset) {
    if (scenario.emergency_passages.empty()) return;
    const auto& part = route_part_at(agent.route,agent.position);
    const auto found = scenario.emergency_passages.find(part.segment->location.lane_id);
    if (found == scenario.emergency_passages.end() || found->second.adjacent.empty()) return;
    const auto& passage = found->second;
    const auto bounds = lateral_bounds(scenario,agent.profile.width_m,agent.lateral_offset_m,offset);
    const double peer_width = scenario.network.lane_width(passage.adjacent).value();
    if (bounds.max <= passage.offset-peer_width/2 || bounds.min >= passage.offset+peer_width/2) return;
    const auto* peer = scenario.network.lane_segment(passage.adjacent);
    const double half = agent.profile.length_m/2;
    const double from = agent.position-part.offset+passage.station_shift-half;
    const double until = position-part.offset+passage.station_shift+half;
    if (until > 0 && from < peer->length) reserve_projected_obstacle(occupied,meta,owners,agent.id,agent.type,
        peer->key,std::max(0.0,from),std::min(peer->length,until),false,false,false,
        {bounds.min-passage.offset,bounds.max-passage.offset,0});
}


// v0.9 T11 (D28; research/corridor-world.mjs signalSetbackGate, C-13 and C-14): a vehicle held by a red or yellow signal stops `setback` short of
// its stop line, where setback is its drawn distance capped at the comfortable stop (min(drawn, seen - v^2 / (2 b))). The gate is the distance to
// that line while the front is upstream of it and within the horizon; past it the ordinary stop-line gate applies. It holds only where the ordinary
// signal gate of gate_ahead would hold (same exceptions: right turn on red, an emergency vehicle's priority, a red entry window).
std::optional<GateResult> signal_setback_gate(const Scenario& scenario, const Route& route, const Agent& agent, const RouteTransition& tr,
    const MovementPermit& permit, const std::unordered_map<std::string, SignalStateSnapshot>& signal_states, const ControlPlan* plan,
    int64_t tick, double front, double horizon);

// closed_loop.abreast_turn (not signed off): two that leave one lane for a turn, or for different ways, may not do it side by side
// unless their paths, each with its side offset, stay their half widths and the clearance apart over the whole movement. Where they do
// not, the one behind (ties by id) holds its front a gap short of the other's rear, and so drops back and follows it. A hold of its
// own, seen by no third vehicle: agent id -> the route position its front stops at.
// With the model turning-yields-to-straight-v1, where one of the two goes straight and the other turns (art. 102 para. 1 item 7), the
// turning one gives way also when it is ahead: it waits at the start of its movement, if it can still stop there.
void abreast_holds(ControlPlan& plan, const Scenario& scenario, const std::vector<Agent>& agents) {
    auto& holds = plan.abreast_hold;
    struct At { const Agent* agent; const RoutePart* movement; double along; };  // along: its centre from the movement's start
    std::unordered_map<std::string, std::vector<At>> by_lane;
    for (const auto& agent : agents) {
        const auto& parts = agent.route.parts;
        const double rear = agent.position - agent.profile.length_m / 2;
        for (std::size_t i = 1; i < parts.size(); ++i) {
            if (parts[i].segment->location.kind == SegmentLocation::Kind::Lane || parts[i].end <= rear) continue;
            // near enough to matter: within its own stop by comfortable braking and a length. ASSUMED reach.
            const double reach = agent.speed * agent.speed / 4.0 + agent.profile.length_m;
            if (parts[i].offset - agent.position <= reach && parts[i - 1].segment->location.kind == SegmentLocation::Kind::Lane) {
                by_lane[parts[i - 1].segment->location.lane_id].push_back({&agent, &parts[i], agent.position - parts[i].offset});
            }
            break;
        }
    }
    const auto beside = [](const Agent& agent, const RoutePart& part, double s) {
        const Pose pose = pose_at(agent.route, part.offset + s, 0.0);
        return std::array<double, 2>{pose.position_m[0] - std::sin(pose.yaw_rad) * agent.lateral_offset_m,
            pose.position_m[1] + std::cos(pose.yaw_rad) * agent.lateral_offset_m};
    };
    // ASSUMED: a movement turns when its heading changes by more than 30 degrees.
    constexpr double half_turn = 3.14159265358979323846;
    const auto turns = [](const At& at) {
        const auto& route = at.agent->route;
        const double from = at.movement->offset, to = from + at.movement->segment->length;
        return std::abs(std::remainder(pose_at(route, to, 0.0).yaw_rad - pose_at(route, from, 0.0).yaw_rad, 2 * half_turn)) > half_turn / 6;
    };
    // A step of travel and 0.1 m over: the gate brakes in whole steps, and one braking for this hold must not drop out of it.
    const auto stops_before = [&scenario](const At& at) {
        const Agent& agent = *at.agent;
        return agent.position + agent.profile.length_m / 2 + agent.speed * agent.speed / (2 * agent.profile.braking_mps2) <=
            at.movement->offset + agent.speed * scenario.dt + 0.1;
    };
    for (const auto& [lane, rows] : by_lane) {
        for (const auto& behind : rows) {
            for (const auto& ahead : rows) {
                const Agent &b = *behind.agent, &a = *ahead.agent;
                if (&a == &b || ahead.along < behind.along || (ahead.along == behind.along && a.id > b.id)) continue;
                // In line, one behind the other, neither crosses the other's side: the lane must have room between them.
                const bool turner_ahead = scenario.abreast_turning_yields && turns(ahead) && !turns(behind) && stops_before(ahead) &&
                    std::abs(a.lateral_offset_m - b.lateral_offset_m) >= (a.profile.width_m + b.profile.width_m) / 2;
                const At &yields = turner_ahead ? ahead : behind, &goes = turner_ahead ? behind : ahead;
                const Agent& first = *goes.agent;
                // Not for one that stands for anything but the light: it may be standing for this one, and both would wait for good.
                if (first.speed <= kTolerance && !first.wait.empty() && first.wait != "signal") continue;
                if (behind.movement->segment == ahead.movement->segment && behind.movement->segment->curve_radius <= 0) continue;
                const double apart = (a.profile.width_m + b.profile.width_m) / 2 + *scenario.abreast_clearance_m;
                const double length = std::min(behind.movement->segment->length, ahead.movement->segment->length);
                bool close = false;
                for (double s = 0.0; !close && s <= length; s += 0.5) {
                    const auto p = beside(a, *ahead.movement, s), q = beside(b, *behind.movement, s);
                    close = std::hypot(p[0] - q[0], p[1] - q[1]) < apart;
                }
                if (!close) continue;
                // One wholly behind the other with no room beside it is in line, not abreast: ordinary following has it.
                if (ahead.along - behind.along >= (a.profile.length_m + b.profile.length_m) / 2 &&
                    std::abs(a.lateral_offset_m - b.lateral_offset_m) < (a.profile.width_m + b.profile.width_m) / 2) continue;
                const double limit = turner_ahead ? yields.movement->offset
                    : behind.movement->offset + ahead.along - a.profile.length_m / 2 - b.profile.gap_m;
                const auto [held, fresh] = holds.try_emplace(yields.agent->id, limit);
                if (fresh || limit < held->second) {
                    held->second = limit;
                    plan.abreast_for[yields.agent->id] = first.id;
                }
            }
        }
    }
}

// closed_loop.abreast_turn.model behind-yields-swept-v1 (NOT SIGNED OFF): the same rule as abreast_holds, the one behind makes room, but
// worked out on the bodies and the places they come to. Each body, as the rigid box it is, is moved along its own path with its side
// offset. Where the two come nearer than the clearance, and nearer than they are now, only one can be at a time: the one whose front is
// behind (ties by id) stops short of that place until the other is through it, unless only the other can still stop. Up to there he
// may go on beside him, but does not draw ahead of him, so one who waits there is not passed by one car after another.
void swept_holds(ControlPlan& plan, const Scenario& scenario, const std::vector<Agent>& agents) {
    constexpr double step = 0.25;    // sampling of the paths, not a model value
    constexpr double closer = 0.01;  // how much nearer than now counts as coming nearer: above the chords' own error at this step
    struct Box { double x, y, c, s; };
    struct At {
        const Agent* agent;
        const RoutePart* movement;
        double front;              // from the movement's start
        std::vector<Box> boxes;    // the body from where it is on, every `step`, until its rear is through the movement
        std::size_t own = 0;       // the first of them past its own reach
        bool near = false;         // the movement is within its reach
    };
    std::unordered_map<std::string, std::vector<At>> by_lane;
    for (const auto& agent : agents) {
        if (agent.has_lane_change || agent.free_pose) continue;
        const auto& parts = agent.route.parts;
        const double half = agent.profile.length_m / 2, rear = agent.position - half;
        for (std::size_t i = 1; i < parts.size(); ++i) {
            if (parts[i].segment->location.kind == SegmentLocation::Kind::Lane || parts[i].end <= rear) continue;
            // near enough to matter: within its own stop by comfortable braking and a length. ASSUMED reach, as abreast_holds.
            const double reach = agent.speed * agent.speed / 4.0 + agent.profile.length_m;
            if (parts[i - 1].segment->location.kind == SegmentLocation::Kind::Lane) {
                by_lane[parts[i - 1].segment->location.lane_id].push_back({&agent, &parts[i], agent.position + half - parts[i].offset, {},
                    static_cast<std::size_t>(std::ceil(reach / step)) + 1, parts[i].offset - agent.position <= reach});
            }
            break;
        }
    }
    const auto place = [](At& at) {
        if (!at.boxes.empty()) return;
        const Agent& agent = *at.agent;
        const double last = std::min(agent.route.length, at.movement->end + agent.profile.length_m / 2);
        for (double s = agent.position; ; s += step) {
            const Pose pose = pose_at(agent.route, std::min(s, last), 0.0);
            const auto middle = body_point(pose, 0, agent.lateral_offset_m);
            at.boxes.push_back({middle[0], middle[1], std::cos(pose.yaw_rad), std::sin(pose.yaw_rad)});
            if (s >= last) break;
        }
    };
    // Separating axes: the widest gap between two boxes along any of their sides' directions, negative where they overlap.
    const auto between = [](const Box& a, const VehicleProfile& p, const Box& b, const VehicleProfile& q) {
        const double dx = b.x - a.x, dy = b.y - a.y, along = std::abs(a.c * b.c + a.s * b.s), across = std::abs(a.c * b.s - a.s * b.c);
        const double l = p.length_m / 2, w = p.width_m / 2, L = q.length_m / 2, W = q.width_m / 2;
        return std::max({std::abs(dx * a.c + dy * a.s) - (l + L * along + W * across), std::abs(dy * a.c - dx * a.s) - (w + L * across + W * along),
            std::abs(dx * b.c + dy * b.s) - (L + l * along + w * across), std::abs(dy * b.c - dx * b.s) - (W + l * across + w * along)});
    };
    // One who stands for anything but this rule cannot go yet (the light, those coming the other way): only the
    // place he stands in counts, not where he will go. One who stands for this rule does count, or one car after another passes him.
    const auto kept = [](const Agent& agent) {
        return agent.speed <= kTolerance && !agent.wait.empty() && agent.wait != "abreast_turn";
    };
    // How far `at` can go before he is nearer than `apart` to some place the other still comes through; nothing within his reach: infinity.
    const auto clear_way = [&](const At& at, const At& other, double apart) {
        const std::size_t places = kept(*other.agent) ? 1 : other.boxes.size();
        for (std::size_t i = 0; i < std::min(at.boxes.size(), at.own); ++i) {
            for (std::size_t j = 0; j < places; ++j) {
                if (between(at.boxes[i], at.agent->profile, other.boxes[j], other.agent->profile) < apart) return i == 0 ? -1.0 : (i - 1) * step;
            }
        }
        return std::numeric_limits<double>::infinity();
    };
    const auto stop = [&scenario](const Agent& agent) {  // the way a stop takes, begun in the next step
        return agent.speed * scenario.dt + agent.speed * agent.speed / (2 * agent.profile.braking_mps2);
    };
    for (auto& [lane, rows] : by_lane) {
        for (auto& behind : rows) {
            for (auto& ahead : rows) {
                const Agent &b = *behind.agent, &a = *ahead.agent;
                if (&a == &b || ahead.front < behind.front || (ahead.front == behind.front && a.id > b.id)) continue;
                // One of the two is enough: a turning car's rear swings back over one who stands beside it well short of the line.
                if (!ahead.near && !behind.near) continue;
                if (ahead.front - a.profile.length_m >= behind.front) continue;  // wholly ahead: following has it
                const bool same = behind.movement->segment == ahead.movement->segment;
                if (same && behind.movement->segment->curve_radius <= 0) continue;
                // no room beside each other: in line
                if (std::abs(a.lateral_offset_m - b.lateral_offset_m) < (a.profile.width_m + b.profile.width_m) / 2) continue;
                place(behind);
                place(ahead);
                const double now = between(behind.boxes.front(), b.profile, ahead.boxes.front(), a.profile);
                if (now <= 0) continue;
                const double apart = std::min(*scenario.abreast_clearance_m, now - closer);
                const double way = clear_way(behind, ahead, apart);
                if (std::isinf(way)) continue;
                bool turned = false;
                if (way < stop(b)) {
                    const double his = clear_way(ahead, behind, apart);
                    turned = std::isfinite(his) && his >= stop(a);
                }
                const At &waits = turned ? ahead : behind, &goes = turned ? behind : ahead;
                double limit = waits.movement->offset + waits.front;  // where his front is
                if (turned) limit += clear_way(ahead, behind, apart);
                else limit += std::min(std::max(0.0, way), goes.front - waits.front + goes.agent->speed * goes.agent->speed / (2 * goes.agent->profile.braking_mps2));
                const auto [held, fresh] = plan.abreast_hold.try_emplace(waits.agent->id, limit);
                if (fresh || limit < held->second) {
                    held->second = limit;
                    plan.abreast_for[waits.agent->id] = goes.agent->id;
                }
            }
        }
    }
}

// behaviour.yield_at_crossing: where a turner at a light and one he gives way to (`key`) cross, or nothing where the option is off or
// their paths only merge or never meet (then the rule without the option holds).
std::optional<CrossingStretch> crossing_of(const Scenario& scenario, const MovementPermit& permit, std::size_t key,
    const Agent& mine, const Agent& other) {
    if (!scenario.crossing || !permit.yield || permit.signal_group_id.empty() || permit.yield->roundabout || permit.yield->shoulder ||
        !std::count(permit.yield->priorities.begin(), permit.yield->priorities.end(), key)) return std::nullopt;
    const double clearance = 0.15;  // m each way, the core's lateral clearance between bodies
    return scenario.crossing->stretch(permit.key, key, (mine.profile.width_m + other.profile.width_m) / 2 +
        std::abs(mine.lateral_offset_m) + std::abs(other.lateral_offset_m) + clearance);
}

// Whether the rear of one who holds the movement `key` is past the crossing.
bool past_crossing(const Scenario& scenario, const Agent& other, std::size_t key, const CrossingStretch& at) {
    for (const auto& tr : other.route.transitions) {
        const auto found = scenario.permit_by_movement.find(tr.movement_id);
        if (tr.movement_id.empty() || found == scenario.permit_by_movement.end() || scenario.permits[found->second].key != key) continue;
        const double rear = other.position - other.profile.length_m / 2 - tr.entry;
        if (other.position + other.profile.length_m / 2 > tr.entry) return rear > at.other_out;
    }
    return false;
}

// The one of the movement `key` that the turner `agent` still waits for, "" when none, nothing when the option does not apply.
// One who holds the movement blocks until his rear is past the crossing. One who is coming blocks when he can be at the crossing
// sooner than the signed gap after the turner gets there, or before the turner has left it: both times from approach_eta.
std::optional<std::string> crossing_blocker(const Scenario& scenario, const ControlPlan& plan, const MovementPermit& permit,
    std::size_t key, const Agent& agent, const RouteTransition& tr, double front, const std::unordered_set<std::string>* holders) {
    if (!crossing_of(scenario, permit, key, agent, agent)) return std::nullopt;
    const auto& rule = *permit.yield;
    if (holders) {
        for (const auto& owner : *holders) {
            if (owner == agent.id) continue;
            const auto known = plan.by_id.find(owner);
            const auto at = known == plan.by_id.end() ? std::nullopt : crossing_of(scenario, permit, key, agent, *known->second);
            if (!at || !past_crossing(scenario, *known->second, key, *at)) return owner;
        }
    }
    if (plan.priority_approaches.empty()) return std::string{};
    for (const auto& approach : plan.priority_approaches[key]) {
        const Agent& other = *approach.agent;
        const auto at = crossing_of(scenario, permit, key, agent, other);
        if (other.id == agent.id || !at) continue;
        const double reach = approach_eta(scenario, agent, std::max(0.0, tr.entry + at->mine_in - front));
        const double clear = approach_eta(scenario, agent, std::max(0.0, tr.entry + at->mine_out + agent.profile.length_m - front));
        if (approach.gap <= rule.lookahead + other.speed * reach &&
            approach_eta(scenario, other, approach.gap + at->other_in) < std::max(rule.gap + reach, clear)) return other.id;
    }
    return std::string{};
}

GateResult gate_controls(
    const Route& route,
    const std::string& agent_id,
    const std::string& agent_type,
    double length_m,
    double gap_m,
    const Scenario& scenario,
    int64_t tick,
    const std::unordered_map<std::string, SignalStateSnapshot>& signal_states,
    const MovementReservations& movement_reservations,
    double front,
    double horizon,
    const RoadOccupancyIndex& occupied,
    const SegmentIntervalsMap& meta,
    OwnerRegistry& owners,
    bool entering,
    const Agent* agent,
    const ControlPlan* plan,
    const double* free_speed,
    const Approach* approach,
    const RouteTransition** at) {
    if (scenario.permits.empty() && !scenario.network.has_scheduled_turns() &&
        (!plan || plan->closed_lanes.empty())) return {};
    // walker_priority.h: the metres past this transition's entry at which this vehicle is held for walkers, or -1.
    const auto walker_hold = [&](const RouteTransition& tr) {
        if (!plan || !plan->walker_gates || tr.movement_id.empty()) return -1.0;
        const auto gates = plan->walker_gates->find(agent_id);
        const auto permit = scenario.permit_by_movement.find(tr.movement_id);
        if (gates == plan->walker_gates->end() || permit == scenario.permit_by_movement.end()) return -1.0;
        for (const auto& hold : gates->second) if (hold.permit == permit->second) return hold.offset;
        return -1.0;
    };
    // left_wait: where this vehicle stops for a transition: its waiting box's line when it is in the box or may go into it.
    const auto stop_line = [&](const RouteTransition& tr) {
        if (scenario.left_boxes.empty() || !plan || !agent || tr.movement_id.empty()) return tr.entry;
        const auto found = scenario.permit_by_movement.find(tr.movement_id);
        if (found == scenario.permit_by_movement.end() || scenario.permits[found->second].left_box < 0) return tr.entry;
        const double line = tr.entry + scenario.left_boxes[scenario.permits[found->second].left_box].line;
        const bool inside = front > tr.entry + kTolerance;
        return front <= line + kTolerance && (inside || plan->left_enter.count(agent_id)) ? line : tr.entry;
    };
    for (const auto& tr : route.transitions) {
        *at = &tr;  // every return below, up to the loop's end, is this transition's control
        const double wait = walker_hold(tr);
        const double line = stop_line(tr);
        const bool boxed = line > tr.entry;
        if (line + kTolerance < front) {
            // A turning vehicle inside the junction, short of the crosswalk it waits before.
            if (wait > 0 && tr.entry + wait + kTolerance >= front && tr.entry + wait <= front + horizon) {
                return {std::max(0.0, tr.entry + wait - front), "pedestrian_crossing"};
            }
            continue;
        }
        if (plan && tr.entry <= front + horizon && plan->closed_lanes.count(tr.next_lane)) {
            return {std::max(0.0, tr.entry - front), "closure"};
        }

        if (tr.entry <= front + horizon && scenario.network.turn_restricted(tr, agent_type, tick)) {
            return {std::max(0.0, tr.entry - front), "turn_restriction"};
        }
        if (tr.movement_id.empty()) continue;
        auto pit = scenario.permit_by_movement.find(tr.movement_id);
        if (pit == scenario.permit_by_movement.end()) continue;
        const MovementPermit& permit = scenario.permits[pit->second];
        if (permit.single_lane >= 0) {
            const auto& section = scenario.single_lanes[permit.single_lane];
            const double line = tr.entry - section.setback;
            const auto span = section.joint_control >= 0 ? joint_single_lane_span(
                scenario.joint_single_lanes[section.joint_control], section.joint_side[permit.single_lane_side], route) : std::nullopt;
            const double hold = span ? span->first : line;
            // v0.3 interaction: a car that the brake ramp carried past the hold line, and has not entered the section, keeps the hold (gap 0)
            // instead of losing the yield: it stops where it is while the other side has the permission. OFF keeps the old behaviour.
            // A car that already holds a reservation of the section is committed (the other side waits for its clearance): it does not hold.
            const auto held = movement_reservations.find(pit->second);
            const bool committed = held != movement_reservations.end() &&
                std::any_of(held->second.begin(), held->second.end(), [&](const auto& owner) { return owner == agent_id; });
            const bool crossed = plan && scenario.interaction.longitudinal() && hold + kTolerance < front && !committed;
            if (((hold <= front + horizon && hold + kTolerance >= front) || crossed) &&
                (!plan || plan->single_lane_permission[permit.single_lane] != permit.single_lane_side)) {
                return {std::max(0.0, hold - front), section.source == "uncontrolled" ? "single_lane_yield" : "single_lane_control"};
            }
        }
        // v0.9 T12 (D24): a vehicle that chose to go at the yellow onset is held by neither signal gate of this movement until its front crosses the line.
        const bool committed = (agent && plan && plan->yellow_state && plan->yellow_state->committed(agent->id, tr.movement_id)) ||
            (approach && yellow_goes(scenario, signal_states, permit, tr.entry, *approach));
        if (scenario.signal_stop && agent && !committed && !boxed) {  // v0.9 T11 (D28)
            if (const auto setback = signal_setback_gate(scenario, route, *agent, tr, permit, signal_states, plan, tick, front, horizon)) return *setback;
        }
        if (tr.entry > front + horizon) break;
        const double gap = std::max(0.0, line - front);
        if (plan && permit.rail >= 0 && plan->rail_crossings[permit.rail].phase != "open") {
            return {gap,"rail_crossing"};
        }
        if ((plan && plan->blocked_crossings.count(permit.key)) || wait == 0) return {gap, "pedestrian_crossing"};
        const auto signal = control_signal(signal_states,permit);
        // JS keeps the rolling plan as the gate only when the step's free speed does not exceed the rolling speed
        // (corridor-world.mjs:1893 and :2379, `freeSpeed <= stopPlan.rollSpeed + TOLERANCE`); the speed must be positive (corridor-stop-controls.mjs:77).
        const bool rolling = agent && scenario.stop_compliance && agent->speed > kTolerance &&
            (free_speed ? *free_speed : agent->speed) <= scenario.stop_compliance->roll_speed + kTolerance &&
            rolling_control(permit,*scenario.stop_compliance,*agent,signal == "flashing_red") &&
            willing_to_roll(*scenario.stop_compliance,*agent,scenario.phase_1b);
        const bool right_turn = plan && can_turn_on_red(permit,signal_states,plan->tick);
        if ((signal == "flashing_red" || right_turn) && !rolling && !has_stopped(agent,permit,scenario.dt)) return {gap,"stop_sign"};
        if (plan) {
            const auto wait = plan->drop_wait.find(agent_id);
            if (wait != plan->drop_wait.end() && wait->second == permit.key) return {gap, "junction_alternation"};
        }
        if (plan && agent && agent->speed <= kTolerance &&
            (permit.signal_group_id.empty() ? scenario.full_exit_unlit : scenario.full_exit_at_lights)) {
            const auto gone = plan->gone.find(permit.key);
            if (gone != plan->gone.end() && gone->second != agent_id) return {gap,"yield",{},gone->second};
        }
        if (plan && permit.yield && (permit.yield->signal.empty() || permit.yield->signal == signal)) {
            const auto& rule = *permit.yield;
            // behaviour.yield_approach: the other's gap counts from when he reaches his line, not from now.
            const double own = scenario.yield_due_at_arrival && agent && rule.signal.empty() ? approach_eta(scenario, *agent,gap) : 0;
            for (const auto key : rule.priorities) {
                const auto held = movement_reservations.find(key);
                if (agent && crossing_of(scenario, permit, key, *agent, *agent)) {
                    const auto who = crossing_blocker(scenario, *plan, permit, key, *agent, tr, front,
                        held == movement_reservations.end() ? nullptr : &held->second);
                    if (who && !who->empty()) return {gap,"yield",{},*who};
                    continue;
                }
                if (held != movement_reservations.end()) {
                    for (const auto& owner : held->second) if (owner != agent_id) return {gap,"yield",{},owner};
                }
                if (plan->priority_approaches.empty()) continue;
                // its turn at a lane drop: it does not wait for the one coming, only for one already in (above)
                if (const auto go = plan->drop_go.find(agent_id); go != plan->drop_go.end() && go->second == permit.key) continue;
                for (const auto& approach : plan->priority_approaches[key]) {
                    // with a turn speed the crossing is made from the line on, at the speed of the turn there
                    const double clearance = !rule.shoulder || !agent ? 0 : scenario.turn_speed.side_mps2.empty() ?
                        approach_eta(scenario, *agent, tr.exit-tr.entry+length_m) :
                        approach_eta(scenario, *agent, gap+tr.exit-tr.entry+length_m) - approach_eta(scenario, *agent, gap);
                    if (approach.agent->id != agent_id && approach.gap <= rule.lookahead + approach.agent->speed*own &&
                        approach.eta < rule.gap+own+clearance) {
                        return {gap,"yield",{},approach.agent->id};
                    }
                }
            }
        }
        if (!permit.stop_control_id.empty() && !rolling && !has_stopped(agent, permit, scenario.dt)) return {gap, "stop_sign"};
        if (plan && permit.all_way_stop >= 0 && plan->all_way_winners[permit.all_way_stop] != agent_id) {
            return {gap, "all_way_stop"};
        }
        if (junction_active(scenario, permit, signal_states)) {
            if (junction_requires_stop(permit) && !has_stopped(agent, permit, scenario.dt)) {
                return {gap, "junction_stop"};
            }
            if (plan) {
                if (plan->junction_alternating[permit.junction] &&
                    plan->junction_winners[permit.junction] != agent_id) return {gap,"junction_alternation"};
                const auto hold = plan->yields.find(agent_id);
                if (hold != plan->yields.end() && hold->second == permit.key) {
                    const auto to = plan->yield_to.find(agent_id);
                    return {gap, "yield", {}, to == plan->yield_to.end() ? std::string{} : to->second};
                }
            }
        } else if (!committed && !(boxed && agent && std::abs(agent->left_released - line) <= kTolerance) &&
            !permit.signal_group_id.empty() && !signal_proceeds(signal)) {
            const auto* window = agent && agent->red_entry ? &*agent->red_entry : nullptr;
            const auto priority = plan ? plan->emergency_red.find(agent_id) : decltype(plan->emergency_red)::const_iterator{};
            const bool emergency = plan && priority != plan->emergency_red.end() && priority->second == permit.key &&
                (signal == "red" || signal == "yellow");
            if (!right_turn && !emergency && !(signal == "red" && window && plan && window->movement == permit.movement_id &&
                window->tick <= plan->tick && plan->tick < window->until)) return {gap,"signal",signal};
        }
        if ((entering && !permit.conflict_keys.empty()) || (plan && plan->centre_clearing.count(permit.key))) {
            return {gap, "conflict"};
        }
        for (const std::size_t conflict_key : permit.conflict_keys) {
            auto res_it = movement_reservations.find(conflict_key);
            if (res_it == movement_reservations.end()) continue;
            for (const auto& owner : res_it->second) {
                if (owner != agent_id) {
                    // behaviour.yield_at_crossing: one he gives way to who is past the crossing is not in his way
                    if (plan && agent) {
                        const auto known = plan->by_id.find(owner);
                        const auto at = known == plan->by_id.end() ? std::nullopt : crossing_of(scenario, permit, conflict_key, *agent, *known->second);
                        if (at && past_crossing(scenario, *known->second, conflict_key, *at)) continue;
                    }
                    return {gap, "conflict", {}, owner};
                }
            }
        }
        // C-106: a concurrent-followers movement measures its receiving room from the exit (corridor-world.mjs:1104)
        const double start = permit.concurrent_followers ? tr.exit : line;
        double required = std::max(short_link_room(scenario, route, tr, start, length_m),
            permit.concurrent_followers ? length_m : tr.exit + length_m - tr.entry +
                (permit.rail >= 0 ? scenario.rail_crossings[permit.rail].exit_buffer : 0));
        // follow_in_junction: those of this movement already on their way through are followed, not waited out, so the room through
        // the junction is asked without them; everyone else still counts, one who turned off the same lane among them. Then there
        // must be room beyond the exit for each of them and for this one, so none that enters is left standing in the box.
        std::vector<double> followed;
        double promised = 0;
        if (scenario.follow_in_junction && !permit.concurrent_followers) {
            const auto held = movement_reservations.find(permit.key);
            if (held != movement_reservations.end()) {
                for (const auto& owner : held->second) {
                    if (owner == agent_id) continue;
                    followed.push_back(owners.key_for(owner));
                    const auto known = scenario.follow_lengths.find(owner);
                    promised += (known != scenario.follow_lengths.end() ? known->second : length_m) + gap_m;
                }
            }
        }
        RoomResult receiving = query_room_ahead(
            occupied, meta, owners, route, agent_id, start, required, gap_m, own_band(scenario, agent), followed);
        if (!followed.empty() && !(receiving.room < required - kTolerance)) {
            required = promised + length_m + (permit.rail >= 0 ? scenario.rail_crossings[permit.rail].exit_buffer : 0);
            // one of them partly out of the junction already is in `promised`: not met a second time standing at the exit
            receiving = query_room_ahead(
                occupied, meta, owners, route, agent_id, tr.exit, required, gap_m, own_band(scenario, agent), followed);
        }
        const double ahead = receiving.room;
        if (ahead < required - kTolerance || (plan && waits_for_second(plan->through_held, agent_id, permit.movement_id))) {
            return {gap, "downstream_queue", {}, receiving.has_leader ? receiving.leader.id : std::string{}};
        }
        if (wait > 0 && tr.entry + wait <= front + horizon) return {std::max(0.0, tr.entry + wait - front), "pedestrian_crossing"};
    }
    return {};
}

GateResult gate_ahead(
    const Route& route,
    const std::string& agent_id,
    const std::string& agent_type,
    double length_m,
    double gap_m,
    const Scenario& scenario,
    int64_t tick,
    const std::unordered_map<std::string, SignalStateSnapshot>& signal_states,
    const MovementReservations& movement_reservations,
    double front,
    double horizon,
    const RoadOccupancyIndex& occupied,
    const SegmentIntervalsMap& meta,
    OwnerRegistry& owners,
    bool entering,
    const Agent* agent = nullptr,
    const ControlPlan* plan = nullptr,
    const double* free_speed = nullptr,
    const Approach* approach = nullptr) {
    const RouteTransition* at = nullptr;
    GateResult result = gate_controls(route, agent_id, agent_type, length_m, gap_m, scenario, tick, signal_states, movement_reservations, front, horizon, occupied, meta, owners, entering, agent, plan, free_speed, approach, &at);
    if (!result.reason.empty()) result.at = at;
    if (plan) {
        if (const auto hold = plan->abreast_hold.find(agent_id); hold != plan->abreast_hold.end()) {
            const double room = std::max(0.0, hold->second - front);
            const auto other = plan->abreast_for.find(agent_id);
            if (room <= horizon && room < result.gap) result = {room, "abreast_turn", {}, other == plan->abreast_for.end() ? std::string{} : other->second};
        }
    }
    return result;
}

void select_all_way_winners(ControlPlan& plan, const Scenario& scenario, const SignalStates& signals,
    const std::vector<Agent>& agents, const MovementReservations& reservations,
    const RoadOccupancyIndex& occupied, const SegmentIntervalsMap& meta, OwnerRegistry& owners, int64_t tick) {
    if (scenario.all_way_stops.empty()) return;
    struct Candidate { const Agent* agent; const MovementPermit* permit; };
    std::vector<std::vector<Candidate>> groups(scenario.all_way_stops.size());
    for (const auto& agent : agents) {
        const double front = agent.position + agent.profile.length_m / 2;
        for (const auto& tr : agent.route.transitions) {
            if (tr.entry + kTolerance < front) continue;
            if (tr.entry - front > 0.05) break;
            const auto found = scenario.permit_by_movement.find(tr.movement_id);
            if (found == scenario.permit_by_movement.end()) break;
            const auto& permit = scenario.permits[found->second];
            if (permit.all_way_stop < 0 || !has_stopped(&agent, permit, scenario.dt)) break;
            if (gate_ahead(agent.route, agent.id, agent.type, agent.profile.length_m, agent.profile.gap_m, scenario, tick, signals,
                reservations, front, std::max(0.0, tr.entry - front), occupied, meta, owners, false, &agent).reason.empty()) {
                groups[permit.all_way_stop].push_back({&agent, &permit});
            }
            break;
        }
    }
    plan.all_way_winners.resize(groups.size());
    for (std::size_t i = 0; i < groups.size(); ++i) {
        const auto& group = groups[i];
        if (group.empty()) continue;
        std::vector<double> rows, ids;
        for (const auto& candidate : group) {
            const auto& agent = *candidate.agent;
            rows.insert(rows.end(), {static_cast<double>(agent.first_stop_tick),
                std::cos(candidate.permit->heading), std::sin(candidate.permit->heading),
                0, static_cast<double>(plan.emergency_stop_priority.count(agent.id)),
                static_cast<double>(ids.size()), static_cast<double>(agent.id.size())});
            for (unsigned char c : agent.id) ids.push_back(c);
        }
        const double size = group.size();
        double winner = 0;
        junction::select_all_way_heads(rows.data(), &size, 1, ids.data(), 1e-8, &winner);
        plan.all_way_winners[i] = group[static_cast<std::size_t>(winner)].agent->id;
    }
}

double target_control_room(
    const Route& route,
    const std::string& agent_id,
    const std::string& agent_type,
    const VehicleProfile& profile,
    const Scenario& scenario,
    const std::unordered_map<std::string, SignalStateSnapshot>& signal_states,
    const MovementReservations& movement_reservations,
    const MergeOwners& merge_owners,
    double front,
    double horizon,
    const RoadOccupancyIndex& occupied,
    const SegmentIntervalsMap& meta,
    OwnerRegistry& owners,
    bool entering,
    int64_t tick,
    const Approach* approach = nullptr) {
    const double gate = gate_ahead(
        route, agent_id, agent_type, profile.length_m, profile.gap_m, scenario, tick, signal_states,
        movement_reservations, front, horizon, occupied, meta, owners, entering, nullptr, nullptr, nullptr, approach).gap;
    const double merge = scenario.merge_guard
        ? scenario.merge_guard->room_ahead(merge_owners, route, agent_type, agent_id, front, horizon)
        : std::numeric_limits<double>::infinity();
    return std::min(gate, merge);
}

double required_transfer_room(const Agent& agent, double center) noexcept {
    if (agent.required_transfer && !agent.has_lane_change && !missed_exit_applies(agent)) {
        return std::max(0.0, agent.required_transfer->hold - center);
    }
    return std::numeric_limits<double>::infinity();
}

double required_transfer_room_req(const ArrivalRequest& req, double center) noexcept {
    if (req.required_transfer && !missed_exit_applies(req)) {
        return std::max(0.0, req.required_transfer->hold - center);
    }
    return std::numeric_limits<double>::infinity();
}

// v0.3 interaction: the response buffer (reaction time and brake ramp) of a car that is about to be admitted, from the same traits its driver
// samples (agent id and interaction seed). Zero without longitudinal interaction, so the OFF admission is untouched.
double admission_buffer(const Scenario& scenario, const ArrivalRequest& req, double braking) {
    const auto& interaction = scenario.interaction;
    if (!interaction.longitudinal()) return 0.0;
    return interaction.response_buffer(sample_reaction_traits(interaction.seed, req.id, interaction.params_for(req.type), interaction.keys), braking);
}

// The highest speed from which the car can stop within `room`. Without a buffer this is the instant-braking speed sqrt(2 b room); with one it is
// the driver's own stationary limit (longitudinal.cpp), so an admitted car is never faster than its driver would choose.
double admission_stop_speed(double room, double braking, double dt, double buffer) {
    return buffer > 0 ? stationary_safe_speed(room, braking, dt + buffer, kTolerance) : std::sqrt(2.0 * braking * room);
}

double queued_entry_speed(
    const ArrivalRequest& req,
    const Scenario& scenario,
    const std::unordered_map<std::string, SignalStateSnapshot>& signal_states,
    const MovementReservations& movement_reservations,
    const MergeOwners& merge_owners,
    double front,
    const RoadOccupancyIndex& occupied,
    const SegmentIntervalsMap& meta,
    OwnerRegistry& owners,
    double dt, int64_t tick) {
    const double entry_speed = req.entry_speed_mps;
    const double center = front - req.profile.length_m / 2.0;
    const double braking = braking_capability(req.profile, scenario.phase_1b, admission_grip(scenario, req, center, tick));
    const double horizon = entry_speed * dt + (entry_speed * entry_speed) / (2.0 * braking);
    const double ahead = query_room_ahead(occupied, meta, owners, req.route, req.id, front, horizon, req.profile.gap_m).room;
    const double transfer = required_transfer_room_req(req, center);
    const double gate = gate_ahead(
        req.route, req.id, req.type, req.profile.length_m, req.profile.gap_m, scenario, tick, signal_states,
        movement_reservations, front, horizon, occupied, meta, owners, true).gap;
    const double merge = scenario.merge_guard
        ? scenario.merge_guard->room_ahead(merge_owners, req.route, req.type, req.id, front, horizon)
        : std::numeric_limits<double>::infinity();
    const double room = std::min({horizon, ahead, transfer, gate, merge});
    if (room <= kTolerance) return 0.0;
    double speed = entry_speed;
    if (room != horizon) speed = 2.0 * room / (dt + std::sqrt(dt * dt + 2.0 * room / braking));
    // v0.3 interaction: the stationary constraints (gate, transfer, merge) also carry the response buffer; a leader keeps the plain bound.
    const double buffer = admission_buffer(scenario, req, braking);
    if (buffer > 0) speed = std::min(speed, stationary_safe_speed(std::min({transfer, gate, merge}), braking, dt + buffer, kTolerance));
    return speed;
}

// Whether a moving vehicle's swept path meets the newcomer before that vehicle can stop, defined with the boxes below.
bool met_before_stopping(const std::vector<Agent>& agents, const Scenario& scenario, const ArrivalRequest& req, double center, bool followed,
    std::string* who = nullptr);

// The next movement with a permit at or past `from`, and the distance to it; `yields`: the next one that gives way to somebody.
std::pair<const MovementPermit*, double> next_junction(const Scenario& scenario, const SignalStates& signals,
    const Route& route, double from, bool yields) {
    for (const auto& tr : route.transitions) {
        if (tr.entry + kTolerance < from) continue;
        const auto found = scenario.permit_by_movement.find(tr.movement_id);
        if (found == scenario.permit_by_movement.end()) continue;
        const auto& permit = scenario.permits[found->second];
        if (!yields || permit.yield || junction_active(scenario, permit, signals)) return {&permit, std::max(0.0, tr.entry - from)};
    }
    return {nullptr, 0.0};
}

// Whether the newcomer would appear ahead of one on his way onto its entry lane who could not follow it, by the car-following
// rule, braking no harder than he ordinarily does.
bool cuts_off_one_coming(const std::vector<Agent>& agents, const Scenario& scenario, const ArrivalRequest& req, double rear,
    double speed, double braking, std::string* who = nullptr) {
    for (const Agent& other : agents) {
        if (other.speed <= kTolerance) continue;
        const auto part = std::find_if(other.route.parts.begin(), other.route.parts.end(), [&](const RoutePart& p) {
            return p.segment->location.kind == SegmentLocation::Kind::Lane && p.segment->location.lane_id == req.start_lane_id;
        });
        if (part == other.route.parts.end() || other.position >= part->offset + req.profile.length_m / 2.0) continue; // not coming, or past it
        const double room = part->offset + rear - (other.position + other.profile.length_m / 2.0) - other.profile.gap_m;
        const double ordinary = behaviour::preferred_braking(braking_capability(other.profile, scenario.phase_1b),
            other.profile.comfort_decel_mps2, 1.0);
        if (room < 0.0 || other.speed > leader_braking_speed(room, speed, braking, ordinary, scenario.dt,
                leader_headway(scenario, other.speed, &other.profile)) + kDemandSpeedTolerance) {
            if (who) *who = other.id;
            return true;
        }
    }
    return false;
}

// Whether the newcomer would appear inside a gap already taken: a vehicle that has to give way to it, and can no longer stop
// before its own line by the braking it plans with, would find it due within that rule's gap. Nobody appears like that in the road;
// it waits outside.
bool takes_a_gap(const std::vector<Agent>& agents, const Scenario& scenario, const SignalStates& signals,
    const ArrivalRequest& req, double front, double speed, std::string* who = nullptr) {
    const auto [mine, distance] = next_junction(scenario, signals, req.route, front, false);
    if (!mine) return false;
    Agent newcomer;
    newcomer.speed = speed;
    newcomer.cruise_mps = req.cruise_mps;
    newcomer.profile = req.profile;
    if (!scenario.turn_speed.side_mps2.empty()) {
        newcomer.type = req.type;
        newcomer.route = req.route;
        newcomer.position = front - req.profile.length_m / 2.0;
    }
    const double due = approach_eta(scenario, newcomer, distance);
    for (const Agent& other : agents) {
        if (other.speed <= kTolerance) continue;
        const double front_of = other.position + other.profile.length_m / 2.0;
        const double stop = braking_distance(other.speed, behaviour::preferred_braking(braking_capability(other.profile, scenario.phase_1b),
            other.profile.comfort_decel_mps2, 1.0), scenario.dt);
        // every junction nearer than he can stop, not only the next: he has taken those gaps too
        for (double from = front_of; ; ) {
            const auto [theirs, gap] = next_junction(scenario, signals, other.route, from, true);
            if (!theirs || from + gap - front_of >= stop) break;
            from += gap + 2 * kTolerance;
            const auto within = [&](std::size_t key, double lookahead, double rule_gap) {
                return key == mine->key && distance <= lookahead && due < rule_gap;
            };
            if (theirs->yield && (theirs->yield->signal.empty() || theirs->yield->signal == control_signal(signals, *theirs)) &&
                std::any_of(theirs->yield->priorities.begin(), theirs->yield->priorities.end(),
                    [&](std::size_t key) { return within(key, theirs->yield->lookahead, theirs->yield->gap); })) {
                if (who) *who = other.id;
                return true;
            }
            if (junction_active(scenario, *theirs, signals)) {
                const auto& junction = scenario.junctions[theirs->junction];
                if (std::any_of(theirs->priorities.begin(), theirs->priorities.end(),
                        [&](const auto& p) { return within(p.permit_key, junction.lookahead_m, junction.min_gap_s); })) {
                    if (who) *who = other.id;
                    return true;
                }
            }
        }
    }
    return false;
}

bool try_admit_to_road(
    const ArrivalRequest& req,
    const Scenario& scenario,
    const std::unordered_map<std::string, SignalStateSnapshot>& signal_states,
    const MovementReservations& movement_reservations,
    MergeOwners& merge_owners,
    int64_t current_tick,
    RoadOccupancyIndex& occupied,
    SegmentIntervalsMap& meta,
    OwnerRegistry& owners,
    std::vector<Agent>& agents,
    std::vector<WorldEvent>& events,
    DrivenEntry* why = nullptr) {  // --driven: filled with what keeps it outside
    const auto held = [&](const char* reason, const std::string& vehicle = {}) {
        if (why) *why = {reason, vehicle, {}, {}};
        return false;
    };
    const double length = req.profile.length_m;
    const double front = req.has_entry_front ? req.entry_front_m : length;
    const double rear = front - length;
    const double center = front - length / 2.0;
    const double braking = braking_capability(req.profile, scenario.phase_1b,
        admission_grip(scenario, req, center, current_tick));

    if (scenario.merge_guard && !scenario.merge_guard->can_admit(merge_owners, req.route, req.type, rear, front)) {
        return held("entry_merge_reserved");
    }

    if (!has_admission_space(occupied, meta, req.route, rear, front, req.profile.gap_m)) {
        if (!why) return false;
        const RoomResult there = query_room_ahead(occupied, meta, owners, req.route, req.id, rear - req.profile.gap_m,
            front - rear + req.profile.gap_m, req.profile.gap_m);
        return held("entry_occupied", there.has_leader ? there.leader.id : std::string{});
    }

    const double requested = req.entry_speed_mps;
    const bool demand = scenario.demand_entry && !(scenario.adaptive_entry && current_tick > req.tick);
    double speed = (demand || scenario.oracle_entry || current_tick == req.tick) ? requested : 0.0;

    if (speed > 0.0) {
        if (!scenario.oracle_entry) {
            const double buffer = admission_buffer(scenario, req, braking);
            const double horizon = (speed * speed) / (2.0 * braking);
            double leader_safe = std::numeric_limits<double>::infinity();
            if (demand) {
                const double headway = leader_headway(scenario, speed, &req.profile);
                const double follow_horizon = horizon + speed * std::max(scenario.dt, headway);
                const RoomResult res = query_room_ahead(
                    occupied, meta, owners, req.route, req.id, front, follow_horizon, req.profile.gap_m);
                if (res.room < follow_horizon) {
                    leader_safe = (res.has_leader && res.leader.has_kinematics)
                        ? leader_braking_speed(
                            res.room, res.leader.speed_mps, res.leader.braking_mps2, braking, scenario.dt, headway)
                        : admission_stop_speed(res.room, braking, scenario.dt, buffer);
                }
            }
            const double leader_room = demand
                ? std::numeric_limits<double>::infinity()
                : query_room_ahead(occupied, meta, owners, req.route, req.id, front, horizon, req.profile.gap_m).room;
            const double transfer_room = required_transfer_room_req(req, center);
            const double gate_room = gate_ahead(
                req.route, req.id, req.type, req.profile.length_m, req.profile.gap_m, scenario, current_tick, signal_states,
                movement_reservations, front, horizon, occupied, meta, owners, true).gap;
            const double merge_room = scenario.merge_guard
                ? scenario.merge_guard->room_ahead(merge_owners, req.route, req.type, req.id, front, horizon)
                : std::numeric_limits<double>::infinity();
            const double stationary_room = std::min({transfer_room, gate_room, merge_room});
            const double spacing = std::min(leader_room, stationary_room);
            // v0.3 interaction: the gate, transfer and merge rooms are stationary constraints, so the admitted speed also leaves the room for the
            // response buffer (the driver's own stationary limit); the leader bound is unchanged. buffered is +infinity without a buffer.
            const double buffered = buffer > 0
                ? stationary_safe_speed(stationary_room, braking, scenario.dt + buffer, kTolerance)
                : std::numeric_limits<double>::infinity();
            if (demand) {
                const double stationary_safe = spacing < horizon
                    ? std::sqrt(2.0 * braking * spacing)
                    : std::numeric_limits<double>::infinity();
                if (std::min({leader_safe, stationary_safe, buffered}) < speed - kDemandSpeedTolerance) {
                    if (!why) return false;
                    const RoomResult near = query_room_ahead(occupied, meta, owners, req.route, req.id, front, 250, req.profile.gap_m);
                    return held("entry_no_room_to_stop", near.has_leader ? near.leader.id : std::string{});
                }
            } else {
                if (spacing < horizon) speed = std::sqrt(2.0 * braking * spacing);
                speed = std::min(speed, buffered);
            }
        }
    } else if (scenario.adaptive_entry && current_tick > req.tick && req.entry_speed_mps > 0.0) {
        speed = queued_entry_speed(
            req, scenario, signal_states, movement_reservations, merge_owners, front, occupied, meta, owners, scenario.dt, current_tick);
    }

    if (speed > 0.0 && !scenario.oracle_entry &&
        (scenario.any_posted_limits() || req.route.has_movement_speed_limits)) {
        const double limit = road_speed_limit(
            scenario.posted_for(req.type), req.route, rear, front, speed, braking, scenario.dt, nullptr, speed_scale(req.profile),
            req.route.has_curves ? admission_grip(scenario, req, (rear + front) / 2.0, current_tick) : 1.0);
        speed = std::min(speed, limit);
    }
    if (demand && speed < requested - kDemandSpeedTolerance) {
        return held("entry_speed_limit");
    }
    // Nobody arrives at a junction faster than normal braking can stop him there: a way cut short by the area's edge gives little room.
    if (scenario.entry_in_traffic && speed > 0.0 && !req.has_entry_front) {
        const auto [junction, distance] = next_junction(scenario, signal_states, req.route, front, false);
        const double preferred = behaviour::preferred_braking(braking, req.profile.comfort_decel_mps2, 1.0);
        if (junction) speed = std::min(speed, stationary_safe_speed(distance, preferred, scenario.dt, kTolerance));
    }

    // Room is measured along the newcomer's own route; a vehicle beside it on another path would not see it appear. It waits outside.
    // A request that names its place (entry_front_s_m: hand-built and replay scenes) is put there as asked.
    const bool moving = speed > kTolerance;
    std::string other;
    if ((!moving || scenario.entry_in_traffic) && !req.has_entry_front && met_before_stopping(agents, scenario, req, center, moving, &other)) {
        return held("entry_in_path", other);
    }

    if (!scenario.oracle_entry && !req.has_entry_front && takes_a_gap(agents, scenario, signal_states, req, front, speed, &other)) {
        return held("entry_gap", other);
    }
    // An entry lane a junction feeds: room on the lane says nothing of who is still coming through.
    if (!scenario.oracle_entry && !req.has_entry_front && cuts_off_one_coming(agents, scenario, req, rear, speed, braking, &other)) {
        return held("entry_cuts_off", other);
    }

    reserve_footprint(occupied, meta, owners, req.id, req.type, req.route, rear, front, false, speed, braking, 0, 0, 0, 0,
        lateral_bounds(scenario, req.profile.width_m, 0, 0));
    reserve_entry_fork(occupied, meta, owners, scenario, req.id, req.type, req.route, rear, front, req.profile.width_m, false, speed,
        braking, 0, 0, 0, 0, lateral_bounds(scenario, req.profile.width_m, 0, 0));
    if (scenario.merge_guard) {
        scenario.merge_guard->reserve(merge_owners, req.route, req.type, req.id, rear, front, rear, &events);
    }

    Agent agent;
    agent.id = req.id;
    agent.type = req.type;
    agent.request_tick = req.tick;
    agent.cruise_mps = req.cruise_mps;
    agent.profile = req.profile;
    agent.route = req.route;
    agent.explicit_route = req.explicit_route;
    agent.position = rear + length / 2.0;
    agent.speed = speed;
    agent.boundary_external = req.boundary_external;
    agent.transit_stops = req.transit_stops;
    agent.red_entry = req.red_entry;
    agent.parking = req.parking;
    agent.parking_exit = req.parking_exit;
    agent.response_role = req.response_role;
    agent.response_to = req.response_to;
    agent.destination = req.end_lane_id;
    agent.destination_group = req.destination_group;
    agent.missed_exit_destination = req.missed_exit_destination;
    agent.required_transfer = req.required_transfer;
    agents.push_back(std::move(agent));

    if (req.missed_at_entry) {
        WorldEvent ev;
        ev.type = "missed_exit";
        ev.agent_id = req.id;
        ev.requested_exit_lane_id = req.end_lane_id;
        ev.continuation_lane_id = req.missed_exit_destination;
        ev.reason = "no_entry_window";
        events.push_back(std::move(ev));
    }
    return true;
}

void record_section_entries(std::vector<WorldEvent>& events, const Agent& agent, double next_position) {
    visit_route_sections(agent.route, agent.position, next_position, [&](const RoutePart& part) {
        if (part.offset <= agent.position) return;
        const auto& loc = part.segment->location;
        if (loc.kind == SegmentLocation::Kind::Lane) {
            WorldEvent ev;
            ev.type = "lane_enter";
            ev.agent_id = agent.id;
            ev.has_location = true;
            ev.location = loc;
            events.push_back(std::move(ev));
        } else if (loc.kind == SegmentLocation::Kind::Movement) {
            WorldEvent ev;
            ev.type = "movement_enter";
            ev.agent_id = agent.id;
            ev.has_location = true;
            ev.location = loc;
            events.push_back(std::move(ev));
        }
    });
}

void reserve_crossings(
    const Scenario& scenario,
    MovementReservations& reservations,
    const Agent& agent,
    double position,
    double next_position,
    std::vector<WorldEvent>* events,
    const SignalStates* signals = nullptr, int64_t decision_tick = -1) {
    if (scenario.permits.empty()) return;
    const double half = agent.profile.length_m / 2.0;
    for (const auto& tr : agent.route.transitions) {
        if (tr.movement_id.empty()) continue;
        auto pit = scenario.permit_by_movement.find(tr.movement_id);
        if (pit == scenario.permit_by_movement.end()) continue;
        const MovementPermit& permit = scenario.permits[pit->second];
        double reservation_start = tr.entry, reservation_end = tr.exit;
        if (permit.rail >= 0) reservation_end += scenario.rail_crossings[permit.rail].exit_buffer;
        // left_wait: a vehicle in its box is not yet in the junction's conflicts; it passes the light at the box line.
        const double passes = permit.left_box < 0 ? tr.entry : tr.entry + scenario.left_boxes[permit.left_box].line;
        if (permit.left_box >= 0) reservation_start = passes;
        if (permit.single_lane >= 0) {
            const auto& section = scenario.single_lanes[permit.single_lane];
            reservation_start -= section.setback;
            reservation_end += section.exit_clearance;
        }
        if (next_position + half <= reservation_start + kTolerance || position - half >= reservation_end - kTolerance) continue;
        reservations[permit.key].insert(agent.id);
        if (events && next_position + half > passes + kTolerance && position + half <= passes + kTolerance) {
            WorldEvent ev;
            if (permit.single_lane >= 0) {
                const auto& section = scenario.single_lanes[permit.single_lane];
                ev.type = "single_lane_enter";
                ev.section_id = section.id;
                ev.joint_control_id = section.joint_id;
                ev.control_source = section.source;
            } else if (!permit.stop_control_id.empty()) {
                ev.type = "stop_sign_pass";
                ev.stop_control_id = permit.stop_control_id;
                if (permit.all_way_stop >= 0) ev.all_way_stop_id = scenario.all_way_stops[permit.all_way_stop];
            } else if (signals && junction_active(scenario, permit, *signals)) {
                ev.type = "junction_pass";
                ev.junction_id = scenario.junctions[permit.junction].id;
            } else if (!permit.signal_group_id.empty()) {
                ev.type = "signal_pass";
            } else if (permit.rail >= 0) {
                ev.type = "rail_crossing_enter";
                ev.rail_crossing = scenario.rail_crossings[permit.rail].id;
            } else if (permit.yield) {
                ev.type = "yield_pass";
            } else {
                continue;
            }
            ev.agent_id = agent.id;
            ev.movement_id = tr.movement_id;
            ev.signal_group_id = permit.signal_group_id;
            ev.stop_line_id = permit.stop_line_id;
            // A willing driver that crosses the line without a full stop (JS: agent.rollingStop?.control === control, corridor-world.mjs:1545):
            // its pass carries entry_source "rolling_stop" (:1546) and is followed by stop_sign_violation (:1549). The JS core also
            // reports it for a flashing-red line, whose control id is "flashing-red:<movement>" (corridor-controls.mjs:129).
            const bool flashing_stop = ev.type != "stop_sign_pass" && signals && control_signal(*signals,permit) == "flashing_red";
            const bool rolling_entry = (ev.type == "stop_sign_pass" || flashing_stop) && scenario.stop_compliance &&
                agent.compliance_movement == tr.movement_id &&
                agent.speed > kTolerance && (next_position-position)/scenario.dt <= scenario.stop_compliance->roll_speed+kTolerance &&
                !has_stopped(&agent,permit,scenario.dt) && willing_to_roll(*scenario.stop_compliance,agent,scenario.phase_1b);
            std::optional<WorldEvent> rolling_violation;
            if (rolling_entry) {
                WorldEvent rolled;
                rolled.type = "stop_sign_violation";
                rolled.agent_id = agent.id;
                rolled.movement_id = tr.movement_id;
                rolled.stop_control_id = flashing_stop ? "flashing-red:" + tr.movement_id : permit.stop_control_id;
                rolled.stop_line_id = permit.stop_line_id;
                if (flashing_stop) rolled.signal_group_id = permit.signal_group_id;
                rolled.agent_type = agent.type;
                if (permit.all_way_stop >= 0) rolled.all_way_stop_id = scenario.all_way_stops[permit.all_way_stop];
                rolled.has_speed_mps = true;
                rolled.speed_mps = (next_position - position) / scenario.dt;
                rolling_violation = std::move(rolled);
                if (ev.type == "stop_sign_pass") ev.entry_source = "rolling_stop";
            }
            bool violation = false;
            if (signals && ev.type == "signal_pass") {
                if (can_turn_on_red(permit,*signals,decision_tick) && has_stopped(&agent,permit,scenario.dt)) {
                    ev.entry_source = "right_turn_on_red";
                    ev.signal_state = "red";
                } else if (agent.red_entry && agent.red_entry->movement == permit.movement_id &&
                    agent.red_entry->tick <= decision_tick && decision_tick < agent.red_entry->until &&
                    control_signal(*signals,permit) == "red") {
                    ev.signal_state = "red";
                    violation = true;
                }
            }
            if (violation) {
                events->push_back(ev);
                ev.type = "vehicle_signal_violation";
                ev.agent_type = agent.type;
            }
            events->push_back(std::move(ev));
            if (rolling_violation) events->push_back(std::move(*rolling_violation));
        }
    }
}

void emit_despawn(std::vector<WorldEvent>& events, const Agent& agent) {
    WorldEvent ev;
    ev.type = "despawn";
    ev.agent_id = agent.id;
    ev.agent_type = agent.type;
    ev.reason = "route_completed";
    if (agent.destination_group) {
        ev.destination_group_id = agent.destination_group->id;
        ev.end_lane_id = agent.route.lane_ids.back();
    }
    events.push_back(std::move(ev));
}

void emit_boundary_despawn(std::vector<WorldEvent>& events, const Agent& agent) {
    const Pose pose = pose_at(agent.route, agent.route.length, agent.speed, false);
    WorldEvent ev;
    ev.type = "despawn";
    ev.agent_id = agent.id;
    ev.agent_type = agent.type;
    ev.reason = "boundary_transfer";
    ev.has_position = true;
    ev.position_m = pose.position_m;
    if (agent.destination_group) {
        ev.destination_group_id = agent.destination_group->id;
        ev.end_lane_id = agent.route.lane_ids.back();
    }
    if (agent.boundary_external) {
        ev.boundary_external = true;
        ev.lane_id = pose.location.lane_id;
        ev.has_s_m = true;
        ev.s_m = pose.s_m;
        ev.has_speed_mps = true;
        ev.speed_mps = agent.speed;
    }
    events.push_back(std::move(ev));
}

constexpr double kPi = 3.14159265358979323846;
constexpr double kContactRestitution = 0.2;
constexpr double kContactFriction = 0.3;
constexpr double kRestingContactSpeed = 0.25;
constexpr double kPostCrashDragMps2 = 5.0;
constexpr double kPostCrashYawDamp = 4.0;
constexpr int kPhysicsSubsteps = 10;

double wrap_angle(double angle) noexcept {
    return std::atan2(std::sin(angle), std::cos(angle));
}

const std::string& physics_type_for(const std::string& type) noexcept {
    static const std::string kTruck = "truck";
    if (type == "heavy_vehicle" || type == "articulated_vehicle") return kTruck;
    return type;
}

double physics_mass_for(const std::string& type) noexcept {
    const std::string& pt = physics_type_for(type);
    if (pt == "car") return 1275.0;
    if (pt == "van") return 2300.0;
    if (pt == "bus") return 12700.0;
    if (pt == "truck") return 9580.0;
    if (pt == "motorcycle") return 230.0;
    if (pt == "bicycle") return 95.0;
    return 1275.0;
}

struct StiffnessRow {
    double a;
    double b;
    double max_crush;
};

StiffnessRow stiffness_for(const std::string& type, int zone_idx) noexcept {
    const std::string& pt = physics_type_for(type);
    static const std::array<StiffnessRow, 4> kCar{{
        {77139.0, 1084956.0, 0.9}, {32000.0, 600000.0, 0.8},
        {15000.0, 380000.0, 0.45}, {15000.0, 380000.0, 0.45},
    }};
    static const std::array<StiffnessRow, 4> kBus{{
        {90000.0, 2600000.0, 0.8}, {70000.0, 1800000.0, 0.7},
        {40000.0, 1100000.0, 0.4}, {40000.0, 1100000.0, 0.4},
    }};
    static const std::array<StiffnessRow, 4> kTruck{{
        {85000.0, 2400000.0, 0.8}, {90000.0, 3000000.0, 0.5},
        {38000.0, 1000000.0, 0.4}, {38000.0, 1000000.0, 0.4},
    }};
    static const std::array<StiffnessRow, 4> kTwoWheeler{{
        {9000.0, 160000.0, 0.5}, {7000.0, 120000.0, 0.4},
        {5000.0, 90000.0, 0.3}, {5000.0, 90000.0, 0.3},
    }};
    if (pt == "bus") return kBus[static_cast<std::size_t>(zone_idx)];
    if (pt == "truck") return kTruck[static_cast<std::size_t>(zone_idx)];
    if (pt == "motorcycle" || pt == "bicycle") return kTwoWheeler[static_cast<std::size_t>(zone_idx)];
    return kCar[static_cast<std::size_t>(zone_idx)];
}

const char* zone_name(int zone_idx) noexcept {
    static const char* kNames[4] = {"front", "rear", "left", "right"};
    return kNames[zone_idx];
}

int impact_zone_idx(double bx, double by, double byaw, double blen, double bwid, double px, double py) noexcept {
    const double dx = px - bx;
    const double dy = py - by;
    const double c = std::cos(byaw);
    const double s = std::sin(byaw);
    const double lx = (dx * c + dy * s) / (blen * 0.5);
    const double ly = (-dx * s + dy * c) / (bwid * 0.5);
    if (std::abs(lx) >= std::abs(ly)) return lx >= 0.0 ? 0 : 1;
    return ly >= 0.0 ? 2 : 3;
}

std::string severity_of_dv(double dv) {
    if (dv < 2.8) return "minor";
    if (dv < 7.0) return "moderate";
    if (dv < 11.0) return "severe";
    return "critical";
}

// Crush or delta-v past which the vehicle cannot drive away.
template <class Damage> bool beyond_driving(const Damage& d) {
    return d.front > 0.15 || d.rear > 0.45 || d.left > 0.4 || d.right > 0.4 || d.max_delta_v_mps > 8.5;
}

// A rider is unprotected: injury cannot be excluded unless the core computed that he stayed on (CrashBodies::seated).
bool two_wheeler(const std::string& type) { return type == "motorcycle" || type == "bicycle"; }

double round_to(double val, double scale) noexcept {
    return std::round(val * scale) / scale;
}

struct ObbBox {
    double x = 0.0;
    double y = 0.0;
    double z = 0.0;
    double yaw = 0.0;
    double length = 0.0;
    double width = 0.0;
    double height = 1.5;
};

struct ObbOverlapResult {
    bool hit = false;
    PlaneVector normal{};
    Vec3 point{};
    double width = 0.0;
    double depth = 0.0;
};

ObbOverlapResult check_obb_overlap(const ObbBox& a, const ObbBox& b) noexcept {
    const double v_overlap = std::min(a.z + a.height, b.z + b.height) - std::max(a.z, b.z);
    if (v_overlap <= 0.0) return {};

    const double ca = std::cos(a.yaw), sa = std::sin(a.yaw);
    const double cb = std::cos(b.yaw), sb = std::sin(b.yaw);
    const double hla = a.length * 0.5, hwa = a.width * 0.5;
    const double hlb = b.length * 0.5, hwb = b.width * 0.5;
    const double dx = b.x - a.x, dy = b.y - a.y;
    const double ra = std::hypot(hla, hwa), rb = std::hypot(hlb, hwb);
    if (dx * dx + dy * dy >= (ra + rb) * (ra + rb)) return {};

    const auto extent = [](double ux, double uy, double hl, double hw, double nx, double ny) noexcept {
        return hl * std::abs(nx * ux + ny * uy) + hw * std::abs(ny * ux - nx * uy);
    };

    const std::array<PlaneVector, 4> axes{{
        {ca, sa}, {-sa, ca}, {cb, sb}, {-sb, cb}
    }};
    double best_depth = std::numeric_limits<double>::infinity();
    PlaneVector best_normal{1.0, 0.0};
    for (const auto& ax : axes) {
        const double proj_d = dx * ax.x + dy * ax.y;
        const PlaneVector n = proj_d < 0.0 ? PlaneVector{-ax.x, -ax.y} : ax;
        const double ea = extent(ca, sa, hla, hwa, n.x, n.y);
        const double eb = extent(cb, sb, hlb, hwb, n.x, n.y);
        const double depth = ea + eb - std::abs(proj_d);
        if (depth <= 1e-8) return {};
        if (depth < best_depth - 1e-9) {
            best_depth = depth;
            best_normal = n;
        }
    }

    const PlaneVector tangent{-best_normal.y, best_normal.x};
    const double ea_n = extent(ca, sa, hla, hwa, best_normal.x, best_normal.y);
    const double eb_n = extent(cb, sb, hlb, hwb, best_normal.x, best_normal.y);
    const double a_high_n = (a.x * best_normal.x + a.y * best_normal.y) + ea_n;
    const double b_low_n = (b.x * best_normal.x + b.y * best_normal.y) - eb_n;
    const double plane = 0.5 * (a_high_n + b_low_n);

    const auto support_span = [&](double cx, double cy, double ux, double uy, double hl, double hw, double side) noexcept {
        const double dn_x = best_normal.x * side, dn_y = best_normal.y * side;
        const double verts[4][2]{
            {cx + hl * ux + hw * uy, cy + hl * uy - hw * ux},
            {cx + hl * ux - hw * uy, cy + hl * uy + hw * ux},
            {cx - hl * ux - hw * uy, cy - hl * uy + hw * ux},
            {cx - hl * ux + hw * uy, cy - hl * uy - hw * ux},
        };
        double extreme = -std::numeric_limits<double>::infinity();
        for (const auto& v : verts) extreme = std::max(extreme, v[0] * dn_x + v[1] * dn_y);
        const double tol = 1e-6 * std::hypot(hl * 2.0, hw * 2.0);
        double lo = std::numeric_limits<double>::infinity();
        double hi = -std::numeric_limits<double>::infinity();
        for (const auto& v : verts) {
            if (extreme - (v[0] * dn_x + v[1] * dn_y) <= tol) {
                const double t = v[0] * tangent.x + v[1] * tangent.y;
                lo = std::min(lo, t);
                hi = std::max(hi, t);
            }
        }
        return std::pair<double, double>{lo, hi};
    };

    const auto [a_lo, a_hi] = support_span(a.x, a.y, ca, sa, hla, hwa, 1.0);
    const auto [b_lo, b_hi] = support_span(b.x, b.y, cb, sb, hlb, hwb, -1.0);
    double lo = std::max(a_lo, b_lo);
    double hi = std::min(a_hi, b_hi);
    if (lo > hi) lo = hi = 0.5 * (lo + hi);
    const double along = 0.5 * (lo + hi);
    const double cz = 0.5 * (std::max(a.z, b.z) + std::min(a.z + a.height, b.z + b.height));
    return ObbOverlapResult{
        true,
        best_normal,
        Vec3{plane * best_normal.x + along * tangent.x, plane * best_normal.y + along * tangent.y, cz},
        std::max(0.0, hi - lo),
        best_depth,
    };
}

std::string classify_contact_kind(
    const std::string& type_a, double yaw_a, bool static_a,
    const std::string& type_b, double yaw_b, bool static_b,
    PlaneVector normal) {
    if (type_a == "pedestrian" || type_b == "pedestrian") return "pedestrian";
    if (type_a == "object" || type_b == "object" || static_a || static_b) return "object";
    const double alignment = std::cos(yaw_a - yaw_b);
    const double along = std::abs(normal.x * std::cos(yaw_a) + normal.y * std::sin(yaw_a));
    if (along > 0.8 && alignment > 0.8) return "rear_end";
    if (along > 0.8 && alignment < -0.8) return "head_on";
    return "side";
}

void apply_contact_offset(const Agent& agent, Pose& pose) noexcept {
    pose.position_m[0] += agent.contact_offset_m[0];
    pose.position_m[1] += agent.contact_offset_m[1];
}

void apply_lateral_pose(const Agent& agent, Pose& base) {
    if (const auto& free = agent.free_pose) {
        base.position_m = {free->x, free->y, free->z};
        base.yaw_rad = free->yaw;
        base.velocity_mps = {free->vx, free->vy, 0};
        return;
    }
    if (agent.lateral) {
        agent.lateral->apply_pose(base);
        return;
    }
    if (agent.lateral_offset_m != 0 || agent.lateral_velocity_mps != 0) {
        const double x = -std::sin(base.yaw_rad), y = std::cos(base.yaw_rad);
        base.position_m[0] += x * agent.lateral_offset_m;
        base.position_m[1] += y * agent.lateral_offset_m;
        base.velocity_mps[0] += x * agent.lateral_velocity_mps;
        base.velocity_mps[1] += y * agent.lateral_velocity_mps;
    }
}

double waiting_ease(double u) {
    return u * u * u * (10 + u * (-15 + 6 * u));
}

double waiting_ease_rate(double u) {
    const double t = u * (1 - u);
    return 30 * t * t;
}

void apply_waiting_pose(const Agent& agent, Pose& pose) {
    if (agent.free_pose) return;
    if (agent.waiting_transfer) {
        const auto& state = *agent.waiting_transfer;
        const auto& spec = *state.spec;
        const double clock = state.elapsed / spec.duration;
        const double u = waiting_ease(clock);
        const double du = state.clock_rate * waiting_ease_rate(clock) / spec.duration;
        const double lateral = spec.across * waiting_ease(u);
        const double slope = spec.across * waiting_ease_rate(u);
        const Vec3 axis{-spec.forward[1], spec.forward[0], 0};
        Vec3 tangent{};
        for (std::size_t i = 0; i < pose.position_m.size(); ++i) {
            pose.position_m[i] = spec.start[i] + spec.along * u * spec.forward[i] + lateral * axis[i];
            tangent[i] = spec.along * spec.forward[i] + slope * axis[i];
            pose.velocity_mps[i] = du * tangent[i];
        }
        pose.yaw_rad = std::atan2(tangent[1], tangent[0]);
        return;
    }
    const auto& box = agent.waiting_area;
    if (!box.geometry || box.geometry->offset == 0) return;
    const double station = agent.position - box.center + box.geometry->station;
    const double radius = std::hypot(agent.profile.length_m, agent.profile.width_m) / 2;
    const double end = box.exit_line - box.center + box.geometry->station - radius;
    if (station <= radius || station >= end) return;
    const bool approaching = station <= box.geometry->station;
    const double length = approaching ? box.geometry->station - radius : end - box.geometry->station;
    const double u = (approaching ? station - radius : end - station) / length;
    const double offset = box.geometry->offset * waiting_ease(u);
    const double slope = (approaching ? 1 : -1) * box.geometry->offset * waiting_ease_rate(u) / length;
    pose.position_m[0] -= std::sin(pose.yaw_rad) * offset;
    pose.position_m[1] += std::cos(pose.yaw_rad) * offset;
    const double vx = pose.velocity_mps[0];
    pose.velocity_mps[0] -= pose.velocity_mps[1] * slope;
    pose.velocity_mps[1] += vx * slope;
    pose.yaw_rad += std::atan(slope);
}

const char* waiting_stage(WaitingAreaState::Stage stage) {
    switch (stage) {
        case WaitingAreaState::Entering: return "entering";
        case WaitingAreaState::Waiting: return "waiting";
        case WaitingAreaState::ExitApproach: return "exit_approach";
        case WaitingAreaState::Leaving: return "leaving";
        case WaitingAreaState::Transferring: return "transferring";
    }
    return "";
}

Pose compute_agent_pose(const Agent& agent, bool include_pitch = false) {
    Pose base = pose_at(agent.route, agent.position, agent.speed, include_pitch);
    if (agent.has_lane_change) {
        Pose out;
        LaneChangePoseInfo info;
        LaneChangeSystem::apply_pose(agent, base, out, info, include_pitch);
        base = std::move(out);
    }
    apply_lateral_pose(agent, base);
    apply_waiting_pose(agent, base);
    apply_contact_offset(agent, base);
    return base;
}

DrivingWeather driving_weather(const Scenario& scenario, const Agent& agent, int64_t tick) {
    auto conditions = scenario.has_weather ?
        scenario.weather.driving_at(compute_agent_pose(agent).position_m,tick) : DrivingWeather{};
    conditions.grip = std::min(conditions.grip,agent.surface_grip);
    return conditions;
}

std::optional<GateResult> signal_setback_gate(const Scenario& scenario, const Route& route, const Agent& agent, const RouteTransition& tr,
    const MovementPermit& permit, const std::unordered_map<std::string, SignalStateSnapshot>& signal_states, const ControlPlan* plan,
    int64_t tick, double front, double horizon) {
    if (permit.signal_group_id.empty()) return std::nullopt;
    const auto signal = control_signal(signal_states, permit);
    if (signal != "red" && signal != "yellow") return std::nullopt;
    const double drawn = scenario.signal_stop->setback(agent.id, agent.type, scenario.legacy_draws);
    if (!(drawn > 0)) return std::nullopt;
    const double grip = driving_weather(scenario, agent, tick).grip;
    const double braking = braking_capability(agent.profile, scenario.phase_1b, grip);
    // D15: the comfortable deceleration is the vehicle's own trait when one was drawn (closed_loop.behaviour_set), else the capability.
    const double comfortable = behaviour::preferred_braking(braking, agent.profile.comfort_decel_mps2, grip);  // T12: the same value the planner reads
    const double setback = behaviour::comfort_gated_setback(drawn, tr.entry - front, agent.speed, comfortable);
    if (!setback) return std::nullopt;
    const double target = std::max(route_part_at(route, std::max(0.0, tr.entry - kTolerance * 2)).offset, tr.entry - setback);
    if (!(front <= target + kTolerance && target <= front + horizon)) return std::nullopt;
    if (junction_active(scenario, permit, signal_states)) return std::nullopt;
    const bool right_turn = plan && can_turn_on_red(permit, signal_states, plan->tick);
    const auto priority = plan ? plan->emergency_red.find(agent.id) : decltype(plan->emergency_red)::const_iterator{};
    const bool emergency = plan && priority != plan->emergency_red.end() && priority->second == permit.key;
    const auto* window = agent.red_entry ? &*agent.red_entry : nullptr;
    if (right_turn || emergency ||
        (signal == "red" && window && plan && window->movement == permit.movement_id && window->tick <= plan->tick && plan->tick < window->until)) {
        return std::nullopt;
    }
    return GateResult{std::max(0.0, target - front), "signal", signal};
}

// Rejoin the planned path as the agent moves, without snapping a stopped agent back into overlap.
Pose end_traffic_pose(Agent& agent, const Pose& start) {
    Pose end = compute_agent_pose(agent);
    const double offset = std::hypot(agent.contact_offset_m[0], agent.contact_offset_m[1]);
    if (offset > 0.0) {
        const double travel = std::hypot(end.position_m[0] - start.position_m[0],
                                         end.position_m[1] - start.position_m[1]);
        const double fraction = std::min(1.0, travel / offset);
        for (std::size_t axis = 0; axis < agent.contact_offset_m.size(); ++axis) {
            const double recovery = agent.contact_offset_m[axis] * fraction;
            agent.contact_offset_m[axis] -= recovery;
            end.position_m[axis] -= recovery;
        }
    }
    return end;
}

struct ToleratedCondition {
    const char* name = nullptr;
    double follower_cap = std::numeric_limits<double>::infinity();
    bool hold_leader = false;
};

ToleratedCondition tolerated_condition(double follower_speed, double leader_speed, double front,
                                       double rear, double alignment, bool turned_at_vertex,
                                       bool leader_held, double depth, double normal_speed) noexcept {
    if (alignment <= -0.7 || (follower_speed > 1.5 && std::abs(front) >= 0.5)) return {};
    if (front >= 0.7 && rear > 0.0 && alignment > 0.7 && leader_speed <= 1.0 &&
        follower_speed <= 1.5 && depth <= 0.15 && normal_speed <= 1.0) {
        return {"creep_kiss", leader_speed};
    }
    if (std::abs(front) < 0.5 && std::abs(rear) < 0.5 && depth <= 0.20 && normal_speed <= 0.5) {
        return {"lateral_brush"};
    }
    const bool oblique = std::abs(front) < 0.7 || turned_at_vertex;
    if (oblique && follower_speed <= 1.5 && depth <= 0.35 && normal_speed <= 0.5) {
        return {"corner_graze", normal_speed > 0.0 ? leader_speed : std::numeric_limits<double>::infinity()};
    }
    if (oblique && leader_held && leader_speed <= 0.1 && follower_speed <= 1.5 &&
        depth <= 0.40 && normal_speed <= 0.8) {
        return {"standoff_crawl", 1.5, true};
    }
    return {};
}

double effective_height(const VehicleProfile& p) noexcept {
    return p.has_height ? p.height_m : 1.5;
}

ObbBox traffic_box(const Agent& agent, const Pose& pose) noexcept {
    return {pose.position_m[0], pose.position_m[1], pose.position_m[2], pose.yaw_rad,
            agent.profile.length_m, agent.profile.width_m, effective_height(agent.profile)};
}

// `followed`: the newcomer moves, so a vehicle whose path passes its entry lane follows it (or is followed) and is left to that.
bool met_before_stopping(const std::vector<Agent>& agents, const Scenario& scenario, const ArrivalRequest& req, double center, bool followed, std::string* who) {
    const Pose place = pose_at(req.route, center, 0.0);
    const ObbBox mine{place.position_m[0], place.position_m[1], place.position_m[2], place.yaw_rad,
                      req.profile.length_m, req.profile.width_m, effective_height(req.profile)};
    for (const Agent& other : agents) {
        if (other.speed <= kTolerance || (followed && std::find(other.route.lane_ids.begin(), other.route.lane_ids.end(),
                req.start_lane_id) != other.route.lane_ids.end())) continue;
        const double stop = other.speed * other.speed / (2.0 * braking_capability(other.profile, scenario.phase_1b)) + other.speed * scenario.dt;
        const Pose now = compute_agent_pose(other);
        const double reach = stop + (other.profile.length_m + req.profile.length_m) / 2.0 + req.profile.width_m;
        if (std::hypot(now.position_m[0] - mine.x, now.position_m[1] - mine.y) > reach) continue;
        const Pose on_path = pose_at(other.route, other.position, 0.0);
        for (double ahead = 0.0;; ahead += 0.5) {  // half a metre: under any vehicle's width
            const double along = std::min({ahead, stop, other.route.length - other.position});
            Pose pose = pose_at(other.route, other.position + along, 0.0);
            for (int i = 0; i < 3; ++i) pose.position_m[i] += now.position_m[i] - on_path.position_m[i];  // its offset from the path goes with it
            if (check_obb_overlap(traffic_box(other, pose), mine).hit) {
                if (who) *who = other.id;
                return true;
            }
            if (along < ahead) break;
        }
    }
    return false;
}

void separate_traffic_agent(Agent& agent, const Pose& end, bool exiting, double dx, double dy) {
    const double back = dx * std::cos(end.yaw_rad) + dy * std::sin(end.yaw_rad);
    const double station = agent.position + back;
    if (!exiting && !agent.has_lane_change && back < 0.0 && station >= 0.0 &&
        &route_part_at(agent.route, station) == &route_part_at(agent.route, agent.position)) {
        const Pose corrected = pose_at(agent.route, station, agent.speed);
        if (std::abs(wrap_angle(corrected.yaw_rad - end.yaw_rad)) <= kTolerance &&
            std::abs(corrected.position_m[2] - end.position_m[2]) <= kTolerance &&
            std::hypot(corrected.position_m[0] + agent.contact_offset_m[0] - end.position_m[0] - dx,
                       corrected.position_m[1] + agent.contact_offset_m[1] - end.position_m[1] - dy) <= kTolerance) {
            agent.position = station;
            return;
        }
    }
    agent.contact_offset_m[0] += dx;
    agent.contact_offset_m[1] += dy;
}

std::string leader_wait_reason(const OccupancyIntervalInfo* leader) {
    if (!leader) return "queue";
    if (leader->is_crosswalk_walker) return "pedestrian_crossing";
    if (leader->is_road_object) return "road_object";
    if (leader->is_roadside_stop) return "roadside_stop";
    if (leader->is_road_incident) return "road_incident";
    if (leader->is_disabled_vehicle) return "disabled_vehicle";
    return "queue";
}

struct ContactOperand {
    double room = std::numeric_limits<double>::infinity();
    std::string source;
    std::string reason;
    std::string instance;
    std::string other;
    bool physical = false;
    std::string event_type;
    bool exogenous = false;
    std::string light;  // batch 4: signal state on a red_overrun offer; empty elsewhere and under pre-g27

    void offer(double distance, const char* origin, const std::string& why, const std::string& key,
               const char* type, bool touches = false, const std::string& other_id = {}, const std::string& state = {}) {
        if (distance < room) *this = {distance, origin, why, key, other_id, touches, type, false, state};
    }
};

void offer_body(ContactOperand& contact, double distance, const OccupancyIntervalInfo* body) {
    const auto reason = leader_wait_reason(body);
    const char* type = reason == "road_incident" ? "road_incident_overrun" : reason == "road_object" ? "object_overrun" :
        reason == "pedestrian_crossing" ? "pedestrian_overrun" :
        reason == "disabled_vehicle" || reason == "roadside_stop" ? "stalled_vehicle_overrun" : "queue_overrun";
    const std::string id = body ? body->id : "";
    contact.offer(distance, "leaderWaitReason", reason, id, type, true, id);
}

void offer_gate(ContactOperand& contact, double distance, const std::string& reason,
                const std::string& movement, const std::string& light) {
    if (reason == "pedestrian_crossing") contact.offer(distance, "closedGate", reason, movement, "pedestrian_crossing_overrun");
    if (reason == "signal") contact.offer(distance, "closedGate", reason, movement, "red_overrun", false, {}, light);
    if (reason == "conflict") contact.offer(distance, "gateAhead", reason, movement, "conflict_overrun");
    if (reason == "downstream_queue") {
        contact.offer(distance, "canReceive", reason, movement, "downstream_queue_overrun");
    }
}

std::string next_gate_id(const Agent& agent) {
    const double front = agent.position + agent.profile.length_m / 2.0;
    for (const auto& transition : agent.route.transitions) {
        if (transition.entry + kTolerance >= front) {
            return transition.movement_id.empty() ? transition.next_lane : transition.movement_id;
        }
    }
    return "gate";
}

void record_longitudinal(Agent& updated, const Agent& agent, bool phase_1b, bool safety_brake,
                         bool overrun, bool gap_intrusion, double planned_speed, double room,
                         const std::string& reason, const ContactOperand& contact, double braking,
                         double dt, bool boundary_held, std::vector<WorldEvent>& events) {
    WorldEvent ev;
    if (phase_1b) {
        updated.longitudinal_started = true;
        updated.boundary_held = boundary_held;
        updated.overrun_constraint.clear();
        updated.infeasible_constraint.clear();
        if (!contact.event_type.empty()) {
            const auto key = contact.source + ":" + contact.reason + "#" + contact.instance;
            const bool cannot_stop = braking_distance(agent.speed, braking, dt) > contact.room + kTolerance;
            const bool new_constraint = !agent.longitudinal_started ||
                (contact.reason == "boundary_queue" && !agent.boundary_held);
            if (cannot_stop && (new_constraint || agent.infeasible_constraint == key)) {
                updated.infeasible_constraint = key;
            }
            if (overrun) {
                updated.overrun_constraint = key;
                if (key == agent.overrun_constraint) return;
                ev.type = contact.event_type;
                ev.reason = contact.reason;
                ev.overrun_source = contact.source;
                ev.constraint_id = contact.instance;
                ev.other_id = contact.other;
                ev.overrun_exogenous = contact.exogenous || !updated.infeasible_constraint.empty();
                ev.overrun_physical = contact.physical;
                ev.contact_room_m = contact.room;
                ev.light = contact.light;
            }
        }
        if (gap_intrusion) {
            ev.type = "gap_intrusion";
            ev.reason = reason;
            ev.planned_travel_m = planned_speed * dt;
            ev.allowed_travel_m = room;
        }
        if (ev.type.empty()) return;
    } else {
        if (!safety_brake) return;
        ev.type = "safety_brake";
        ev.reason = reason;
        ev.has_safety_brake = true;
        ev.planned_travel_m = planned_speed * dt;
        ev.allowed_travel_m = room;
    }
    ev.agent_id = agent.id;
    ev.agent_type = agent.type;
    if (!gap_intrusion) {
        const RoutePart& part = route_part_at(agent.route, agent.position);
        ev.has_location = true;
        ev.location = part.segment->location;
        ev.has_s_m = true;
        ev.s_m = agent.position - part.offset;
        ev.speed_before_mps = agent.speed;
        ev.braking_limit_mps2 = braking;
    }
    events.push_back(std::move(ev));
}

std::size_t reachable_waiting_slot(const std::vector<bool>& claims) {
    const auto last = std::find(claims.rbegin(), claims.rend(), true);
    return last == claims.rend() ? 0 : static_cast<std::size_t>(last.base() - claims.begin());
}

std::optional<Route> waiting_branch_route(const Scenario& scenario, const Agent& agent, std::size_t prefix_count,
    const WaitingArea& target, std::unordered_set<std::string> excluded = {}) {
    std::vector<std::string> prefix(agent.route.lane_ids.begin(), agent.route.lane_ids.begin() + prefix_count);
    prefix.push_back(target.approach_lane);
    prefix.push_back(target.holding_lane);
    if (!scenario.network.allows_route(prefix, agent.type)) return std::nullopt;
    excluded.insert(prefix.begin(), prefix.end());
    if (excluded.count(target.outlet_lane)) return std::nullopt;
    const auto tail = scenario.network.find_route(target.outlet_lane, agent.route.lane_ids.back(), agent.type, &excluded, prefix);
    if (!tail) return std::nullopt;
    prefix.insert(prefix.end(), tail->begin(), tail->end());
    auto route = scenario.network.build_route(prefix);
    if (scenario.merge_guard && !scenario.merge_guard->can_clear_merge_outlet(route, agent.profile)) return std::nullopt;
    return route;
}

bool route_interval_occupied(const Route& route, const SegmentIntervalsMap& meta, const std::string& own_id,
    double start, double end) {
    bool occupied = false;
    visit_route_sections(route, start, end, [&](const auto& part) {
        if (part.end <= start + kTolerance || part.offset >= end - kTolerance) return;
        const auto found = meta.find(part.segment->key);
        if (found != meta.end() && std::any_of(found->second.begin(), found->second.end(),
            [&](const auto& body) { return body.id != own_id; })) occupied = true;
    });
    return occupied;
}

void choose_waiting_queues(const Scenario& scenario, const ControlPlan& plan, const SegmentIntervalsMap& meta,
    std::vector<Agent>& agents, std::vector<WorldEvent>& events) {
    if (std::none_of(scenario.waiting_areas.begin(), scenario.waiting_areas.end(),
        [](const auto& area) { return !area.queue_choice_lane.empty(); })) return;
    struct Candidate {
        Agent* agent;
        std::size_t fork;
        std::size_t area;
        double distance;
    };
    std::vector<Candidate> candidates;
    std::vector<std::size_t> queued(scenario.waiting_areas.size());
    for (auto& agent : agents) {
        if (agent.waiting_area.area >= 0) {
            ++queued[agent.waiting_area.area];
            continue;
        }
        const auto& part = route_part_at(agent.route, agent.position);
        const auto& lanes = agent.route.lane_ids;
        const auto& transitions = agent.route.transitions;
        for (std::size_t i = 0; i < scenario.waiting_areas.size(); ++i) {
            const auto& area = scenario.waiting_areas[i];
            const auto holding = std::find(lanes.begin(), lanes.end(), area.holding_lane);
            if (area.queue_choice_lane.empty() || holding == lanes.end() || holding - lanes.begin() < 2) continue;
            const auto fork = static_cast<std::size_t>(holding - lanes.begin() - 2);
            if (lanes[fork] != area.queue_choice_lane) continue;
            if (agent.position >= transitions[fork].entry) {
                if (agent.position < transitions[fork + 2].exit) ++queued[i];
                break;
            }
            const double distance = transitions[fork].entry - agent.position - agent.profile.length_m / 2;
            if (part.segment->location.lane_id == area.queue_choice_lane) {
                if (agent.explicit_route || agent.has_lane_change || agent.required_transfer ||
                    !agent.road_incident_ids.empty() || std::abs(agent.lateral_offset_m) > kTolerance ||
                    agent.waiting_queue_choice == area.queue_choice_lane || distance < -kTolerance) {
                    ++queued[i];
                } else if (distance <= std::max(12.0, (agent.speed + agent.profile.acceleration_mps2 * scenario.dt) * scenario.dt)) {
                    candidates.push_back({&agent, fork, i, distance});
                }
            }
            break;
        }
    }
    std::stable_sort(candidates.begin(), candidates.end(), [](const auto& a, const auto& b) { return a.distance < b.distance; });
    for (const auto& entry : candidates) {
        auto& agent = *entry.agent;
        const auto& current = scenario.waiting_areas[entry.area];
        std::optional<Route> selected;
        std::size_t chosen = entry.area;
        std::tuple<bool, bool, double, bool> rank;
        for (std::size_t i = 0; i < scenario.waiting_areas.size(); ++i) {
            const auto& area = scenario.waiting_areas[i];
            if (area.id != current.id) continue;
            auto route = i == entry.area ? std::optional<Route>(agent.route) :
                waiting_branch_route(scenario, agent, entry.fork + 1, area);
            if (!route) continue;
            const double from = route->transitions[entry.fork].entry;
            const double to = entry.fork + 3 < route->transitions.size() ? route->transitions[entry.fork + 3].entry : route->length;
            const bool closed = plan.closed_lanes.count(area.approach_lane) || plan.closed_lanes.count(area.holding_lane) ||
                plan.closed_lanes.count(area.outlet_lane);
            const auto key = std::make_tuple(closed, route_interval_occupied(*route, meta, agent.id, from, to),
                static_cast<double>(queued[i]) / area.slots.size(), i != entry.area);
            if (!selected || key < rank) {
                rank = key;
                chosen = i;
                selected = std::move(route);
            }
        }
        if (!selected) continue;
        ++queued[chosen];
        agent.route = std::move(*selected);
        agent.waiting_queue_choice = current.queue_choice_lane;
        WorldEvent event;
        event.type = "waiting_area_channel_choice";
        event.agent_id = agent.id;
        event.waiting_area_id = current.id;
        event.channel_id = scenario.waiting_areas[chosen].channel;
        event.previous_channel_id = current.channel;
        event.decision_lane_id = current.queue_choice_lane;
        events.push_back(std::move(event));
    }
}

void waiting_transfer_event(const char* type, const Agent& agent, const WaitingTransfer& transfer, const Scenario& scenario,
    std::vector<WorldEvent>& events) {
    const auto& source = scenario.waiting_areas[transfer.source];
    const auto& target = scenario.waiting_areas[transfer.target];
    WorldEvent event;
    event.type = type;
    event.agent_id = agent.id;
    event.waiting_area_id = source.id;
    event.channel_id = source.channel;
    event.waiting_slot = source.slot_offset + transfer.source_slot;
    event.target_channel_id = target.channel;
    event.target_waiting_slot = target.slot_offset + transfer.target_slot;
    events.push_back(std::move(event));
}

void plan_waiting_transfers(const Scenario& scenario, ControlPlan& plan, RoadOccupancyIndex& occupied,
    SegmentIntervalsMap& meta, OwnerRegistry& owners, std::vector<Agent>& agents, std::vector<WorldEvent>& events) {
    if (scenario.waiting_transfers.empty()) return;
    std::unordered_set<std::string> group_claims;
    const auto reserve_lanes = [&](const Agent& agent, const WaitingTransfer& transfer) {
        for (auto index : {transfer.source, transfer.target}) {
            const auto* segment = scenario.network.lane_segment(scenario.waiting_areas[index].holding_lane);
            reserve_projected_obstacle(occupied, meta, owners, agent.id, agent.type, segment->key, 0, segment->length, false, false);
        }
    };
    std::vector<Agent*> waiting;
    for (auto& agent : agents) {
        const auto& box = agent.waiting_area;
        if (agent.waiting_transfer) {
            reserve_lanes(agent, *agent.waiting_transfer->spec);
            group_claims.insert(scenario.waiting_areas[box.area].id);
        } else if (box.area >= 0 && box.stage == WaitingAreaState::Waiting && agent.speed <= kTolerance &&
            std::abs(box.center - agent.position) <= kTolerance && !agent.destination_group && !agent.boundary_external &&
            !agent.has_lane_change && !agent.required_transfer && agent.road_incident_ids.empty()) {
            waiting.push_back(&agent);
        }
    }
    std::sort(waiting.begin(), waiting.end(), [](auto a, auto b) {
        return std::tie(a->request_tick, a->id) < std::tie(b->request_tick, b->id);
    });
    const auto branch_blocked = [&](const WaitingArea& area, const Agent& agent) {
        if (plan.closed_lanes.count(area.outlet_lane)) return true;
        const auto route = scenario.network.build_route({area.holding_lane, area.outlet_lane});
        return route_interval_occupied(route, meta, agent.id, route.transitions.front().entry, route.length);
    };
    for (auto* agent : waiting) {
        const auto& box = agent->waiting_area;
        const auto& area = scenario.waiting_areas[box.area];
        if (group_claims.count(area.id) || !branch_blocked(area, *agent)) continue;
        const auto& slots = plan.waiting_slots[box.area];
        if (static_cast<std::size_t>(std::find(slots.begin(), slots.end(), true) - slots.begin()) != box.slot) continue;
        const auto approach = std::find(agent->route.lane_ids.begin(), agent->route.lane_ids.end(), area.approach_lane);
        if (approach == agent->route.lane_ids.begin() || approach == agent->route.lane_ids.end()) continue;
        const auto fork = static_cast<std::size_t>(approach - agent->route.lane_ids.begin());
        for (const auto& transfer : scenario.waiting_transfers) {
            if (static_cast<int>(transfer.source) != box.area || transfer.source_slot != box.slot ||
                reachable_waiting_slot(plan.waiting_slots[transfer.target]) != transfer.target_slot) continue;
            const auto& target = scenario.waiting_areas[transfer.target];
            if (branch_blocked(target, *agent) || plan.closed_lanes.count(target.holding_lane) ||
                plan.closed_lanes.count(area.holding_lane)) continue;
            const auto blocked = [&](const std::string& lane) {
                const auto found = meta.find(scenario.network.lane_segment(lane)->key);
                return found != meta.end() && std::any_of(found->second.begin(), found->second.end(),
                    [&](const auto& row) { return row.id != agent->id; });
            };
            if (blocked(area.holding_lane) || blocked(target.holding_lane)) continue;
            auto route = waiting_branch_route(scenario, *agent, fork, target, plan.closed_lanes);
            if (!route) continue;
            const auto& slot = target.slots[transfer.target_slot];
            WaitingAreaState next{static_cast<int>(transfer.target), transfer.target_slot,
                route->transitions[fork].exit + slot.station, route->transitions[fork + 1].entry,
                WaitingAreaState::Waiting, &slot};
            agent->waiting_transfer = WaitingTransferState{&transfer, std::move(*route), next};
            agent->waiting_area.stage = WaitingAreaState::Transferring;
            plan.waiting_slots[transfer.target][transfer.target_slot] = true;
            reserve_lanes(*agent, transfer);
            group_claims.insert(area.id);
            waiting_transfer_event("box_transfer_start", *agent, transfer, scenario, events);
            break;
        }
    }
}

Agent advance_waiting_transfer(const Agent& agent, const Scenario& scenario, const ControlPlan& plan,
    double cap, const SegmentIntervalsMap& meta, int64_t tick, std::vector<WorldEvent>& events) {
    Agent next = agent;
    auto& state = *next.waiting_transfer;
    const auto& spec = *state.spec;
    bool blocked = false;
    for (const auto area : {spec.source, spec.target}) {
        const auto& lane = scenario.waiting_areas[area].holding_lane;
        const auto found = meta.find(scenario.network.lane_segment(lane)->key);
        blocked |= plan.closed_lanes.count(lane) || (found != meta.end() &&
            std::any_of(found->second.begin(), found->second.end(), [&](const auto& row) {
                return row.id != agent.id && (row.is_disabled_vehicle || row.is_road_object || row.is_roadside_stop || row.is_road_incident);
            }));
    }
    const double clock = blocked ? 0 : std::min(1.0, cap / 1.2);
    const double braking = braking_capability(agent.profile, scenario.phase_1b, driving_weather(scenario, agent, tick).grip);
    state.clock_rate = scenario.phase_1b ?
        std::max(clock, state.clock_rate - braking * scenario.dt / 1.2) : clock;
    state.elapsed = std::min(spec.duration, state.elapsed + state.clock_rate * scenario.dt);
    if (state.elapsed >= spec.duration - kTolerance) {
        next.route = std::move(state.next_route);
        next.waiting_area = state.next_box;
        next.position = next.waiting_area.center;
        next.speed = 0;
        next.wait = "waiting_area_stop";
        next.wait_vehicle.clear();
        next.wait_movement.clear();
        next.wait_light.clear();
        waiting_transfer_event("box_transfer_end", next, spec, scenario, events);
        next.waiting_transfer.reset();
    } else {
        next.wait = blocked ? "waiting_area_transfer_blocked" : "";
        next.wait_vehicle.clear();
        next.wait_movement.clear();
        next.wait_light.clear();
        const auto velocity = compute_agent_pose(next).velocity_mps;
        next.speed = std::hypot(velocity[0], velocity[1]);
    }
    return next;
}

struct SeamDecision {
    double offset;
    double boundary_room;
    bool retreat;
    bool pinched;
};

bool seam_lateral_overlap(const OccupancyIntervalInfo& row, double min, double max, double clearance) {
    return !std::isfinite(row.min_lateral) || !std::isfinite(row.max_lateral) ||
        (row.min_lateral - clearance < max - kTolerance && row.max_lateral + clearance > min + kTolerance);
}

bool reaches_adjacent(const SeamFilteringZone& seam, const LateralBounds& bounds) {
    return seam.shift > 0 ? bounds.min + seam.shift < seam.adjacent_width / 2 - kTolerance :
        bounds.max + seam.shift > -seam.adjacent_width / 2 + kTolerance;
}

std::optional<SeamDecision> plan_seam_filter(const Agent& agent, const Scenario& scenario, const RoutePart& part,
    const FilteringInput& settings, const SeamFilteringZone& seam, const ControlPlan& plan, const RoadOccupancyIndex& occupied,
    const SegmentIntervalsMap& meta, double owner, double braking) {
    const double dt = scenario.dt;
    const double half_width = agent.profile.width_m / 2;
    const double half_length = agent.profile.length_m / 2;
    const double local = agent.position - part.offset;
    const double rear = local - half_length, front = local + half_length;
    const double old = agent.lateral_offset_m;
    const double side = settings.side * settings.lane_width / 2;
    const double margin = settings.open_end ? 0.0 : settings.return_margin;  // v10 D4: an open-ended zone keeps the offset to the stop line; a ride still starts a return margin short of it (room to stop at the gate)
    if (old == 0 && (half_width + settings.edge_clearance > seam.adjacent_width ||
        rear < settings.start || front >= settings.end - settings.return_margin)) return std::nullopt;
    const auto* peer = seam.adjacent_route.parts.front().segment;
    const auto any = [&](const Segment* segment, const auto& predicate) {
        const auto found = meta.find(segment->key);
        if (found == meta.end()) return false;
        const auto count = static_cast<std::size_t>(std::min(static_cast<double>(found->second.size()),
            occupied.visible_limit(segment->key, owner)));
        return std::any_of(found->second.begin(), found->second.begin() + count,
            [&](const auto& row) { return row.id != agent.id && predicate(row); });
    };
    const auto stopping = [&](double gap, double speed, double decel) {
        return gap + speed * std::max(dt, leader_headway(scenario, speed, &agent.profile)) + speed * speed / (2 * decel);
    };
    // v10: a gap of exactly the clearance does not pass (a 2.5 m heavy vehicle in a 3.5 m lane leaves the 1.0 m the rider needs and its tail swings in a turn)
    const double clearance = settings.lateral_clearance + (scenario.moto_lateral == MotoLateralMode::Off ? 0.0 : 2 * kTolerance);
    const double lookahead = std::max(settings.lookahead, agent.speed * dt + agent.speed * agent.speed / (2 * braking));
    const auto pinched_at = [&](const Segment* segment, double offset) {
        return any(segment, [&](const auto& row) {
            return seam_lateral_overlap(row, offset - half_width, offset + half_width, clearance) &&
                row.from < front + lookahead && (row.until > rear ||
                    (row.braking_mps2 > 0 && rear - row.until < stopping(row.gap_m, row.speed_mps, row.braking_mps2)));
        });
    };
    const bool pinched = pinched_at(part.segment, side) || pinched_at(peer, side + seam.shift);
    const bool leader = any(part.segment, [&](const auto& row) {
        return (scenario.moto_lateral == MotoLateralMode::Off ? row.is_car : accepts_leader(settings.leader_mask, row.leader_code)) && row.until >= rear && row.from <= front + settings.lookahead &&
            row.speed_mps + settings.speed_advantage < std::min(settings.max_speed, agent.cruise_mps);
    });
    const bool continuing = !agent.seam_retreat && !agent.required_transfer && !pinched && leader &&
        !(scenario.moto_lateral != MotoLateralMode::Off && agent.has_lane_change_intent) &&
        !plan.closed_lanes.count(part.segment->location.lane_id) && !plan.closed_lanes.count(seam.adjacent_lane) &&
        front < settings.end - margin;
    if (!continuing && old == 0) return std::nullopt;
    double target = continuing ? side : 0;
    const bool at_open_end = settings.open_end && old != 0 && front >= settings.end - kTolerance;
    if (at_open_end) target = old;  // v10 D4: at the end of an open zone the offset is held (eased back on the junction movement, D5)
    if (old == 0 && agent.speed > settings.max_speed) target = 0;
    const double increment = settings.max_lateral_speed * dt;
    if (old != 0 && target == 0) {
        const double next = std::copysign(std::max(0.0, std::abs(old) - increment), old);
        if (any(part.segment, [&](const auto& row) {
            if (seam_lateral_overlap(row, old - half_width, old + half_width, clearance) ||
                !seam_lateral_overlap(row, next - half_width, next + half_width, clearance)) return false;
            if (row.from >= front) return row.from - front < stopping(agent.profile.gap_m, agent.speed, braking) - kTolerance;
            // v10: a follower that stands still is not endangered by the rider returning in front of it (it waits behind, with a short standing gap), and a moving one
            // needs its standing gap and its braking distance (no time headway on top: a platoon at 2.5 m/s never left a rider at a lane end a gap to return into)
            if (scenario.moto_lateral == MotoLateralMode::Off) return row.braking_mps2 > 0 && row.until <= rear &&
                rear - row.until < stopping(row.gap_m, row.speed_mps, row.braking_mps2) - kTolerance;
            return row.braking_mps2 > 0 && row.until <= rear && row.speed_mps > kStandingSpeed &&
                rear - row.until < row.gap_m + row.speed_mps * row.speed_mps / (2 * row.braking_mps2) - kTolerance;
        })) target = old;
    }
    double offset = std::abs(target - old) <= increment ? target : old + std::copysign(increment, target - old);
    if (offset != old) {
        const LateralBounds lateral{std::min(old, offset) - half_width, std::max(old, offset) + half_width, clearance};
        const double predicted = front + (agent.speed + agent.profile.acceleration_mps2 * dt) * dt;
        // v10: a row that already overlaps the old position and lies on its far side (away from the centre) is no new conflict for a return (two riders that met at a
        // seam otherwise held each other for ever); a row on the centre side still blocks.
        const bool returning = scenario.moto_lateral != MotoLateralMode::Off && std::abs(offset) < std::abs(old);
        const auto beyond = [&](const auto& row, double shift) {
            return std::isfinite(row.min_lateral) && std::isfinite(row.max_lateral) && (old < 0 ? -1 : 1) * ((row.min_lateral + row.max_lateral) / 2 + shift - old) > 0;
        };
        const auto blocked = [&](const Segment* segment, double shift) {
            return any(segment, [&](const auto& row) {
                return row.until > rear + kTolerance && row.from < predicted - kTolerance &&
                    seam_lateral_overlap(row, lateral.min + shift, lateral.max + shift, clearance) &&
                    !(returning && beyond(row, shift) && seam_lateral_overlap(row, old - half_width + shift, old + half_width + shift, clearance));
            });
        };
        if (blocked(part.segment, 0) || (reaches_adjacent(seam, lateral) && blocked(peer, seam.shift))) offset = old;
    }
    // as filtering.cpp: a derived end gates nobody past it, nor a rider held abreast of another
    const bool yields = settings.derived && (front > settings.end + kTolerance ||
        (agent.speed <= 0.05 && any(part.segment, [&](const auto& row) {
            return row.until > rear && row.from < front && held_partner(row.leader_code, row.speed_mps, row.min_lateral, row.max_lateral, old);
        })));
    const double room = (old != 0 || offset != 0) && !settings.open_end && !yields ? std::max(0.0, settings.end - front) : std::numeric_limits<double>::infinity();  // v10 D4: an open zone has no end gate
    return SeamDecision{offset, room, old != 0 && !continuing && !at_open_end, pinched};
}

// v10 D8: the seam of the lane on the side `offset` points to (a lane has at most one zone per side); null when that side has no seam.
const SeamFilteringZone* seam_for_offset(const Scenario& scenario, const std::string& lane, double offset) {
    const auto first = scenario.seam_filtering.find(lane);
    if (first == scenario.seam_filtering.end()) return nullptr;
    if (scenario.seam_filtering_second.empty() || (offset < 0) == (scenario.lane_filtering.at(lane).side < 0)) return &first->second;
    const auto second = scenario.seam_filtering_second.find(lane);
    return second == scenario.seam_filtering_second.end() ? nullptr : &second->second;
}

void reserve_seam_filter(RoadOccupancyIndex& occupied, SegmentIntervalsMap& meta, OwnerRegistry& owners,
    const Scenario& scenario, const Agent& agent, double next_position, double next_offset) {
    if ((scenario.seam_filtering.empty() && scenario.moto_beside.empty()) || agent.has_lane_change ||
        (agent.lateral_offset_m == 0 && next_offset == 0)) return;
    const auto& part = route_part_at(agent.route, agent.position);
    const double side = agent.lateral_offset_m != 0 ? agent.lateral_offset_m : next_offset;
    const auto* found = seam_for_offset(scenario, part.segment->location.lane_id, side);
    if (!found && agent.type == "motorcycle") {  // a piece without a zone: the rider is in the lane beside it all the same
        const auto beside = scenario.moto_beside.find(part.segment->location.lane_id);
        if (beside != scenario.moto_beside.end()) {
            for (const auto& row : beside->second) if ((row.shift < 0) == (side > 0)) found = &row;
        }
    }
    if (!found) return;
    const auto& seam = *found;
    auto lateral = lateral_bounds(scenario, agent.profile.width_m, agent.lateral_offset_m, next_offset);
    if (!reaches_adjacent(seam, lateral)) return;
    lateral.min += seam.shift;
    lateral.max += seam.shift;
    const double half = agent.profile.length_m / 2;
    const double braking = braking_capability(agent.profile, scenario.phase_1b);
    reserve_footprint(occupied, meta, owners, agent.id, agent.type, seam.adjacent_route,
        agent.position - part.offset - half, next_position - part.offset + half, true,
        agent.speed, braking, agent.profile.gap_m, agent.cruise_mps, agent.profile.acceleration_mps2,
        std::min(2.0, braking), lateral);
}

struct IntrusionCandidate {
    const IntrusionActor* actor;
    IntrusionProjection projection;
    double raw_gap;
};

std::vector<IntrusionCandidate> intrusion_candidates(const Scenario& scenario, const Agent& agent,
    const ControlPlan& control, double front, double horizon) {
    std::vector<IntrusionCandidate> result;
    if (control.intrusion_actors.empty() || !agent.interaction_response) return result;
    const double prediction = agent.interaction_response->traits.prediction_horizon_s;
    visit_route_sections(agent.route, front, front + horizon + agent.profile.gap_m, [&](const RoutePart& part) {
        if (part.segment->location.kind != SegmentLocation::Kind::Lane) return;
        const double width = scenario.network.lane_width(part.segment->location.lane_id).value_or(3.5);
        for (const auto& actor : control.intrusion_actors) {
            if (actor.id == agent.id) continue;
            const auto projected = project_intrusion(actor, *part.segment, width / 2, prediction, effective_height(agent.profile));
            if (!projected || projected->predicted_edge + scenario.interaction.edge_noise_half_width_m <= 0) continue;
            const double gap = part.offset + projected->rear - front;
            if (part.offset + projected->front < front - kTolerance || gap > horizon + agent.profile.gap_m) continue;
            result.push_back({&actor, *projected, gap});
        }
    });
    return result;
}

std::vector<RoomResult> recognize_intrusions(const Scenario& scenario, const Agent& agent,
    ReactionState& response, const std::vector<IntrusionCandidate>& candidates, std::vector<WorldEvent>& events) {
    std::vector<RoomResult> leaders;
    std::unordered_set<std::string> still_intruding;
    const auto& config = scenario.interaction;
    for (const auto& entry : candidates) {
        const auto& actor = *entry.actor;
        const auto& projection = entry.projection;
        const bool seen = response.detected_intrusions.count(actor.id) != 0;
        double edge_noise = 0, speed_noise = 0;
        if (!projection.in_lane && config.distraction_probability > 0 &&
            interaction_draw("distraction", config.seed, agent.id, actor.id, config.keys) < config.distraction_probability) {
            edge_noise = (2 * interaction_draw("intrusion-edge-noise", config.seed, agent.id, actor.id, config.keys) - 1) *
                config.edge_noise_half_width_m;
            speed_noise = (2 * interaction_draw("intrusion-speed-noise", config.seed, agent.id, actor.id, config.keys) - 1) *
                config.speed_noise_half_width_mps;
        }
        const bool inbound = !projection.in_lane && detects_lateral_intrusion(projection.predicted_edge,
            projection.inward_speed, response.traits.intrusion_speed_threshold_mps, edge_noise, speed_noise);
        if (!projection.in_lane && !inbound && !(seen && projection.current_edge > 0)) continue;
        if (inbound || seen) still_intruding.insert(actor.id);
        if (inbound && !seen && response.detected_intrusions.insert(actor.id).second) {
            auto& event = events.emplace_back();
            event.type = "interaction_intrusion";
            event.agent_id = agent.id;
            event.other_id = actor.id;
            event.intrusion = projection;
        }
        const double speed = std::max(0.0, projection.speed);
        OccupancyIntervalInfo leader;
        leader.id = actor.id;
        leader.has_kinematics = true;
        leader.speed_mps = speed;
        leader.braking_mps2 = actor.braking;
        leader.inward_speed_mps = projection.inward_speed;
        const double extension = std::max(0.0, projection.predicted_edge - projection.current_edge);
        const bool on_left = projection.min_lateral + projection.max_lateral > 0;
        leader.min_lateral = projection.min_lateral - (on_left ? extension : 0);
        leader.max_lateral = projection.max_lateral + (on_left ? 0 : extension);
        leaders.push_back({std::max(0.0, entry.raw_gap - agent.profile.gap_m), entry.raw_gap,
            std::move(leader), true, actor.scripted_traffic && projection.in_lane && !seen});
    }
    response.detected_intrusions = std::move(still_intruding);
    return leaders;
}

void ensure_lateral_state(Agent& agent) {
    if (agent.lateral) return;
    const double ratio = agent.type == "motorcycle" ? 0.7 : 0.47;
    if (auto geometry = vehicle_geometry(agent.profile, agent.profile.length_m, agent.profile.width_m, ratio)) {
        LateralState steering{};
        steering.geometry = *geometry;
        steering.axle.d_out = agent.lateral_offset_m;
        agent.lateral = std::move(steering);
    }
}

std::optional<SidestepState> select_sidestep(const Agent& agent, const Scenario& scenario, const RoomResult& nearest,
    double braking, double response_buffer, const RoadOccupancyIndex& occupied, const SegmentIntervalsMap& meta,
    OwnerRegistry& owners, std::vector<WorldEvent>& events) {
    if (!agent.interaction_response || !agent.profile.rear_axle_donor || agent.has_lane_change ||
        agent.waiting_area.area >= 0 || agent.failure || !agent.emergency_passage.empty()) return std::nullopt;
    if (agent.lateral && !agent.sidestep) return std::nullopt;
    if (scenario.moto_lateral != MotoLateralMode::Off && !agent.lateral && agent.lateral_offset_m != 0) return std::nullopt;  // D6: a filtering offset is not a sidestep
    const auto& part = route_part_at(agent.route, agent.position);
    if (part.segment->location.kind != SegmentLocation::Kind::Lane) return std::nullopt;
    const auto lane_width = scenario.network.lane_width(part.segment->location.lane_id);
    if (!lane_width) return std::nullopt;
    const double half = agent.profile.width_m / 2;
    const double front = agent.position + agent.profile.length_m / 2;
    // Retain the offset until the rear bumper clears the hazard.
    if (agent.sidestep) {
        const auto rows = meta.find(part.segment->key);
        const double rear = agent.position - agent.profile.length_m / 2 - part.offset;
        if (rows != meta.end() && std::any_of(rows->second.begin(), rows->second.end(), [&](const auto& row) {
            return row.id == agent.sidestep->hazard && row.until >= rear - kTolerance;
        })) return agent.sidestep;
    }
    if (!nearest.has_leader || !std::isfinite(nearest.leader.min_lateral) ||
        !std::isfinite(nearest.leader.max_lateral) || agent.speed < 0.5) return std::nullopt;

    const double stop = agent.speed * (response_buffer + scenario.dt) + agent.speed * agent.speed / (2 * braking);
    const double lead_speed = nearest.leader.speed_mps;
    const double lead_brake = std::max(braking, nearest.leader.braking_mps2);
    const double closing_distance = std::max(0.0, stop - lead_speed * lead_speed / (2 * lead_brake));
    if (closing_distance <= nearest.raw) return std::nullopt;

    constexpr double margin = 0.12;
    const double limit = *lane_width / 2 - half - margin;
    const double left = nearest.leader.max_lateral + half + margin;
    const double right = nearest.leader.min_lateral - half - margin;
    const double draw = interaction_draw("in-lane-sidestep", scenario.interaction.seed, agent.id, nearest.leader.id, scenario.interaction.keys);
    const double probability = agent.interaction_response->traits.sidestep_probability;
    for (double target : left <= -right ? std::array{left, right} : std::array{right, left}) {
        const double shift = target - agent.lateral_offset_m;
        const double available = shift > 0 ? limit - agent.lateral_offset_m : limit + agent.lateral_offset_m;
        if (!choose_in_lane_sidestep(closing_distance, nearest.raw, std::abs(shift), available, probability, draw,
            nearest.leader.inward_speed_mps, agent.interaction_response->traits.intrusion_speed_threshold_mps)) continue;
        const double reach = std::max(0.0, nearest.raw) + agent.profile.length_m;
        const auto other = query_room_ahead(occupied, meta, owners, agent.route, agent.id, front, reach,
            agent.profile.gap_m, {target - half, target + half, 0}, {owners.key_for(nearest.leader.id)});
        if (other.raw <= reach) continue;

        auto& event = events.emplace_back();
        event.type = "interaction_sidestep";
        event.agent_id = agent.id;
        event.other_id = nearest.leader.id;
        return SidestepState{nearest.leader.id, target};
    }
    return std::nullopt;
}

bool perceived_source(ReactionState& response, const Scenario& scenario, int64_t tick,
    const std::string& driver, const std::string& source, std::vector<WorldEvent>& events) {
    const int64_t now = tick * scenario.step_ns;
    const auto& config = scenario.interaction;
    const double delay = adjust_reaction_delay(response.traits.reaction_time_s, true, true, config.unexpected_delay_s);
    auto& pending = response.pending.try_emplace(source, PendingResponse{perception_due_ns(now, delay)}).first->second;
    if (now < pending.due_ns) return false;
    if (!pending.perceived) {
        pending.perceived = true;
        auto& event = events.emplace_back();
        event.type = "interaction_perceived";
        event.agent_id = driver;
        event.other_id = source;
    }
    return true;
}

// Counts how long `agent`, standing within `max_gap` before a line it must stop at, has stood there.
void note_stop(Agent& updated, const Agent& agent, const Scenario& scenario, const SignalStates& signal_states,
    int64_t decision_tick, std::vector<WorldEvent>& events, double max_gap) {
    const double half = agent.profile.length_m / 2.0, dt = scenario.dt;
    for (const auto& tr : agent.route.transitions) {
        const double gap = tr.entry - agent.position - half;
        if (gap < -kTolerance) continue;
        if (gap > max_gap) break;
        const auto found = scenario.permit_by_movement.find(tr.movement_id);
        if (found == scenario.permit_by_movement.end()) break;
        const auto& permit = scenario.permits[found->second];
        const bool junction_stop = junction_active(scenario, permit, signal_states) && junction_requires_stop(permit);
        const auto signal = control_signal(signal_states,permit);
        const bool right_turn = can_turn_on_red(permit,signal_states,decision_tick);
        if (!junction_stop && permit.stop_control_id.empty() && signal != "flashing_red" && !right_turn) break;
        if (has_stopped(&agent, permit, dt)) break;
        if (updated.stopped_movement != tr.movement_id) {
            updated.stopped_movement = tr.movement_id;
            updated.stopped_ticks = 0;
            updated.first_stop_tick = decision_tick + 1;
        }
        ++updated.stopped_ticks;
        if (has_stopped(&updated, permit, dt)) {
            WorldEvent event;
            event.type = junction_stop ? "junction_stop" : right_turn ? "right_turn_on_red_full_stop" : "stop_sign_full_stop";
            event.agent_id = agent.id;
            event.movement_id = tr.movement_id;
            event.stop_control_id = permit.stop_control_id;
            if (junction_stop) event.junction_id = scenario.junctions[permit.junction].id;
            event.stop_line_id = permit.stop_line_id;
            event.stopped_ticks = updated.stopped_ticks;
            events.push_back(std::move(event));
        }
        break;
    }
}

Agent advance_scalar_agent(
    const Agent& agent,
    const Scenario& scenario,
    const std::unordered_map<std::string, SignalStateSnapshot>& signal_states,
    RoadOccupancyIndex& occupied,
    SegmentIntervalsMap& meta,
    OwnerRegistry& owners,
    MergeOwners& merge_owners,
    const MergeOwners& merge_start_owners,
    MovementReservations& movement_reservations,
    int64_t decision_tick,
    std::vector<WorldEvent>& events,
    ControlPlan& control_plan,
    double requested_cap = std::numeric_limits<double>::infinity(),
    int64_t* receiving_slots_counter = nullptr,
    bool external_boundary = false,
    bool* out_boundary_exit = nullptr,
    bool scripted_lateral = false) {
    const double dt = scenario.dt;
    const double inf = std::numeric_limits<double>::infinity();
    const double half = agent.profile.length_m / 2.0;
    const double envelope = agent.has_lane_change ? agent.lane_change.radius : half;
    const auto weather = driving_weather(scenario, agent, decision_tick);
    const double braking = braking_capability(agent.profile, scenario.phase_1b, weather.grip);
    auto response = agent.interaction_response;
    const auto& interaction = scenario.interaction;
    const double safety_buffer = response ? interaction.response_buffer(response->traits, braking) : 0;

    const double lc_limit = LaneChangeSystem::speed_limit(
        agent.has_lane_change ? &agent.lane_change : nullptr, agent.position, braking, dt);
    const double intent_limit = (agent.has_lane_change_intent && agent.lane_change_intent.has_approach_speed_limit)
        ? agent.lane_change_intent.approach_speed_limit
        : inf;
    const double lateral_speed_limit = std::max(std::min(lc_limit, intent_limit), agent.speed - braking * dt);

    const double ratio = agent.has_lane_change ? agent.lane_change.zone->max_ratio : 1.0;
    const double cruise = ratio > 1.0
        ? std::max(agent.speed - braking * dt, agent.cruise_mps / ratio)
        : agent.cruise_mps;

    double road_cap = road_speed_limit(
        scenario.posted_for(agent.type), agent.route, agent.position - envelope, agent.position + envelope,
        std::max(cruise, agent.speed), braking, dt, &control_plan.road_limits, speed_scale(agent.profile),
        weather.grip, agent.lateral_offset_m);
    if (!scenario.turn_speed.side_mps2.empty()) road_cap = std::min(road_cap, scenario.turn_speed.cap(agent.type, agent.route,
        agent.position - envelope, agent.position + envelope, std::max(cruise, agent.speed),
        behaviour::preferred_braking(braking, agent.profile.comfort_decel_mps2, weather.grip), dt, agent.lateral_offset_m));
    if (agent.has_lane_change &&
        (scenario.any_posted_limits() || agent.lane_change.route.has_movement_speed_limits || !control_plan.road_limits.empty())) {
        const double target = LaneChangeSystem::target_position(agent.lane_change, agent.position);
        const double target_cap = road_speed_limit(
            scenario.posted_for(agent.type), agent.lane_change.route, target - envelope, target + envelope,
            std::max(cruise, agent.speed) * ratio, braking * ratio, dt, &control_plan.road_limits, speed_scale(agent.profile),
            weather.grip, agent.lateral_offset_m) / ratio;
        road_cap = std::min(road_cap, target_cap);
    }

    double filter_offset = agent.lateral_offset_m;
    double filter_gate = inf;
    double filter_cap = inf;
    double filter_clearance = 0;
    bool filter_passed = false;
    std::string filter_leader;
    std::optional<SeamDecision> seam_decision;
    const SeamFilteringZone* seam_zone = nullptr;
    const RoutePart* seam_part = nullptr;
    // v10: a lane has one zone per side (D8); `moto_on` is every behaviour of the motorcycle lateral default (D3 return guard, D5 ease, D6, D7).
    const bool moto_on = scenario.moto_lateral != MotoLateralMode::Off;
    if (agent.type == "motorcycle" && !agent.has_lane_change && !scenario.lane_filtering.empty() && !(moto_on && agent.lateral)) {
        const auto& part = route_part_at(agent.route, agent.position);
        const auto& lane = part.segment->location.lane_id;
        const double old_offset = agent.lateral_offset_m;
        const bool leaving = moto_on && (agent.has_lane_change_intent || agent.required_transfer);  // D7: no new filtering, ease back
        // D3: before the offset changes, the rows that become overlapped must leave room to stop (the in-lane twin of plan_seam_filter's check; also applied to a move out)
        const auto guard = [&](const FilteringInput& zone, double owner, double& offset) {
            if (!moto_on || offset == old_offset || meta.find(part.segment->key) == meta.end()) return;
            const auto& rows = meta.at(part.segment->key);
            const auto count = static_cast<std::size_t>(std::min(static_cast<double>(rows.size()), occupied.visible_limit(part.segment->key, owner)));
            const double local = agent.position - part.offset;
            const auto stopping = [&](double gap, double speed, double decel) {
                return gap + speed * std::max(dt, leader_headway(scenario, speed, &agent.profile)) + speed * speed / (2 * decel);
            };
            if (return_blocked(rows.data(), count, agent.id, {old_offset, offset, agent.profile.width_m / 2, local - half, local + half,
                zone.lateral_clearance, agent.profile.gap_m, agent.speed, braking}, stopping)) offset = old_offset;
        };
        const auto run = [&](const FilteringInput& zone, const SeamFilteringZone* seam, bool ease) {
            const double owner = owners.key_for(agent.id);
            const double tracked = agent.filter_leader.empty() || leaving || ease ? -1 : owners.key_for(agent.filter_leader);
            auto config = zone;
            config.station = agent.position - part.offset;
            config.length = agent.profile.length_m;
            config.width = agent.profile.width_m;
            config.speed = agent.speed;
            config.cruise = agent.cruise_mps;
            config.offset = old_offset;
            config.dt = dt;
            filter_offset = 0; filter_gate = filter_cap = inf; filter_passed = false; filter_leader.clear(); seam_decision.reset();
            seam_zone = seam;
            seam_part = &part;
            if (seam) {
                seam_decision = plan_seam_filter(agent, scenario, part, config, *seam_zone, control_plan, occupied, meta, owner, braking);
                filter_offset = seam_decision ? seam_decision->offset : 0;
                filter_cap = seam_decision ? config.max_speed : inf;
            } else {
                double result[filtering_result_size]{};
                occupied.choose_motorcycle_filtering(part.segment->key, owner, tracked, config, result);
                guard(config, owner, result[0]);
                filter_offset = result[0];
                if (result[1] >= 0) filter_leader = owners.id_for(result[1]);
                filter_passed = result[2] != 0;
                filter_gate = result[3];
                filter_cap = result[4];
            }
            filter_clearance = config.lateral_clearance;
        };
        bool covered = false;
        for (int slot = 0; slot < 2 && !(leaving && old_offset == 0); ++slot) {
            const auto& zones = slot ? scenario.lane_filtering_second : scenario.lane_filtering;
            const auto filter = zones.find(lane);
            if (filter == zones.end() || (old_offset != 0 && (old_offset < 0) != (filter->second.side < 0))) continue;
            const auto& seams = slot ? scenario.seam_filtering_second : scenario.seam_filtering;
            const auto seam = seams.find(lane);
            covered = true;
            run(filter->second, seam == seams.end() ? nullptr : &seam->second, false);
            if (filter_offset != 0 || old_offset != 0) break;
        }
        // D5: no zone covers the rider on this side (a junction movement, a lane without a zone): ease the offset back at the lateral speed limit
        if (!covered && moto_on && old_offset != 0 && agent.emergency_passage.empty() && !control_plan.emergency_orders.count(agent.id)) {
            // The rows of the previous segment are out of this query: hold the offset until the whole body is on this segment.
            if (agent.position - half < part.offset) filter_cap = ease_zone().max_speed;
            else run(ease_zone(), nullptr, true);
        }
        // follow_in_junction: vehicles come out of a junction beside and behind one another. Those still on the piece just left are not
        // among the rows of this one, so a change of offset, however it was chosen, is asked of them there.
        if (scenario.follow_in_junction && moto_on && filter_offset != old_offset) {
            const RoutePart* left = nullptr;
            for (const auto& before : agent.route.parts) if (before.offset < part.offset && (!left || before.offset > left->offset)) left = &before;
            if (left && meta.find(left->segment->key) != meta.end()) {
                const auto& back = meta.at(left->segment->key);
                const auto there = static_cast<std::size_t>(std::min(static_cast<double>(back.size()), occupied.visible_limit(left->segment->key, owners.key_for(agent.id))));
                const double behind = agent.position - left->offset;
                const auto stopping = [&](double gap, double speed, double decel) {
                    return gap + speed * std::max(dt, leader_headway(scenario, speed, &agent.profile)) + speed * speed / (2 * decel);
                };
                if (return_blocked(back.data(), there, agent.id, {old_offset, filter_offset, agent.profile.width_m / 2, behind - half, behind + half,
                    filter_clearance, agent.profile.gap_m, agent.speed, braking, true}, stopping)) filter_offset = old_offset;
            }
        }
        // And asked of the pieces ahead that he could not stop short of: the guards above see only the rows of the piece he is on, and a
        // rider who comes back to the middle of a connector meets what stands on the lane after it.
        if (moto_on && filter_offset != old_offset) {
            const double front = agent.position + half;
            const auto stopping = [&](double gap, double speed, double decel) {
                return gap + speed * std::max(dt, leader_headway(scenario, speed, &agent.profile)) + speed * speed / (2 * decel);
            };
            const double reach = front + stopping(agent.profile.gap_m, agent.speed, braking);
            for (const auto& after : agent.route.parts) {
                if (after.offset <= part.offset || after.offset >= reach || meta.find(after.segment->key) == meta.end()) continue;
                const auto& rows = meta.at(after.segment->key);
                const auto count = static_cast<std::size_t>(std::min(static_cast<double>(rows.size()), occupied.visible_limit(after.segment->key, owners.key_for(agent.id))));
                if (return_blocked(rows.data(), count, agent.id, {old_offset, filter_offset, agent.profile.width_m / 2, agent.position - half - after.offset,
                    front - after.offset, filter_clearance, agent.profile.gap_m, agent.speed, braking, true}, stopping)) filter_offset = old_offset;
            }
        }
    }

    const auto order = control_plan.emergency_orders.find(agent.id);
    const auto& emergency_part = route_part_at(agent.route,agent.position);
    const auto passage_spec = scenario.emergency_passages.find(emergency_part.segment->location.lane_id);
    const bool emergency_motion = (!agent.emergency_passage.empty() || order != control_plan.emergency_orders.end()) &&
        passage_spec != scenario.emergency_passages.end();
    if (emergency_motion) {
        const auto& passage = passage_spec->second;
        const double station = agent.position-emergency_part.offset;
        double target = 0;
        if (order != control_plan.emergency_orders.end()) {
            target = passage.adjacent.empty() ? (passage.width-agent.profile.width_m)*0.5*
                (order->second.responder_side ? -1 : 1) : 0.63*passage.offset;
            if (!order->second.responder_side) filter_cap = std::min(filter_cap,4.0);
        }
        if (std::abs(agent.lateral_offset_m-target) > kTolerance) {
            const auto room = [&](const Segment* segment,double center) {
                const auto intervals = meta.find(segment->key);
                if (intervals == meta.end()) return true;
                const double reach = half + std::max(1.5,agent.speed*dt*3);
                return std::none_of(intervals->second.begin(),intervals->second.end(),[&](const auto& row) {
                    return row.id != agent.id && row.until > center-reach && row.from < center+reach;
                });
            };
            const bool clear = target != 0 && !passage.adjacent.empty() ?
                !control_plan.closed_lanes.count(passage.adjacent) &&
                    room(scenario.network.lane_segment(passage.adjacent),station+passage.station_shift) :
                target != 0 || room(emergency_part.segment,station);
            filter_offset = clear ? agent.lateral_offset_m + std::clamp(target-agent.lateral_offset_m,-0.9*dt,0.9*dt) :
                agent.lateral_offset_m;
            if (std::abs(filter_offset) < kTolerance) filter_offset = 0;
        }
    }
    double cap_limit = std::isinf(requested_cap) ? inf : requested_cap / ratio;
    std::string compliance_movement;
    if (scenario.stop_compliance) {
        const auto& config = *scenario.stop_compliance;
        const double front = agent.position+half;
        for (const auto& tr : agent.route.transitions) {
            const double gap = tr.entry-front;
            if (gap < -kTolerance) continue;
            if (gap > config.approach || !config.probabilities.count(agent.type)) break;
            const auto key = scenario.permit_by_movement.find(tr.movement_id);
            if (key == scenario.permit_by_movement.end()) break;
            const auto& permit = scenario.permits[key->second];
            if (!rolling_control(permit,config,agent,control_signal(signal_states,permit) == "flashing_red")) break;
            compliance_movement = tr.movement_id;
            const bool willing = willing_to_roll(config,agent,scenario.phase_1b);
            if (willing && agent.speed > kTolerance && !has_stopped(&agent,permit,dt)) {
                const double step_braking = braking*dt;
                cap_limit = std::min(cap_limit,std::max(config.roll_speed,std::sqrt(step_braking*step_braking +
                    config.roll_speed*config.roll_speed+2*braking*std::max(gap,0.0))-step_braking));
            }
            if (agent.compliance_movement != compliance_movement) {
                auto& event = events.emplace_back();
                event.type = "stop_sign_compliance_decision";
                event.agent_id = agent.id;
                event.agent_type = agent.type;
                event.movement_id = tr.movement_id;
                event.stop_control_id = permit.stop_control_id;
                event.stop_line_id = permit.stop_line_id;
                event.compliance_decision = willing ? "rolling_stop" : "full_stop";
            }
            break;
        }
    }
    if (!scenario.rail_crossings.empty()) {
        for (const auto& tr : agent.route.transitions) {
            const auto key = scenario.permit_by_movement.find(tr.movement_id);
            if (key == scenario.permit_by_movement.end()) continue;
            const auto& permit = scenario.permits[key->second];
            if (permit.rail < 0) continue;
            const double gap = tr.entry - (agent.position + half);
            const auto& crossing = scenario.rail_crossings[permit.rail];
            if (gap >= -kTolerance && gap <= 25) cap_limit = std::min(cap_limit,crossing.approach_speed);
        }
    }
    const double free_speed = std::min({
        cruise,
        agent.speed + agent.profile.acceleration_mps2 * weather.grip * dt,
        weather_visibility_limit(weather.sight, agent.speed, braking, dt),
        lateral_speed_limit,
        std::max(agent.speed - braking * dt, road_cap),
        std::max(agent.speed - braking * dt, std::min(cap_limit, filter_cap)),
    });
    // v0.9 T12 (D15; corridor-world.mjs :1867, :2317): the planner brakes at the comfortable deceleration of the vehicle when it has a trait, so it looks as far
    // ahead as that stop needs. Without a trait preferred == braking and the expressions are the ones before.
    const double preferred = behaviour::preferred_braking(braking, agent.profile.comfort_decel_mps2, weather.grip);
    const double horizon = free_speed * dt + (free_speed * free_speed) / (2.0 * preferred) + free_speed * safety_buffer;
    const double normal_headway = leader_headway(scenario, agent.speed, &agent.profile);
    const double headway = std::max(normal_headway, safety_buffer);
    const double following_horizon = scenario.has_leader_braking
        ? horizon + free_speed * (response ? std::max(0.0, headway - dt - safety_buffer) : headway - dt) : horizon;

    auto lateral = lateral_bounds(scenario, agent.profile.width_m, agent.lateral_offset_m, filter_offset);
    lateral.clearance = filter_clearance;
    // Leave a space for a rider returning from the edge before the zone ends.
    if (agent.type != "motorcycle" && !scenario.lane_filtering.empty()) {
        const auto& part = route_part_at(agent.route, agent.position);
        for (const auto* zones : {&scenario.lane_filtering, &scenario.lane_filtering_second}) {
            const auto filter = zones->find(part.segment->location.lane_id);
            if (filter == zones->end() || filter->second.derived) continue;  // N-082 is a rule of the hand-written zones: on a derived one it turned a car entering the window into a leader at negative room for a rider already beside it
            const auto& config = filter->second;
            const double front = agent.position + half - part.offset;
            if (front >= config.end - config.return_margin - config.lookahead && front <= config.end) {
                lateral = {-config.lane_width / 2, config.lane_width / 2, 0};
            }
        }
    }
    // On a curve the outer corners of a rigid body reach further from the path than half its width: the band ahead takes them in, so a
    // rider standing where only a corner passes is seen (geometry of the box on an arc; offsets are positive to the left).
    if (agent.type != "motorcycle" && std::isfinite(lateral.min)) {
        const auto& part = route_part_at(agent.route, agent.position);
        const double curvature = curvature_at(*part.segment, agent.position - part.offset);
        if (curvature != 0) {
            const double reach = std::hypot(1 / std::abs(curvature) + agent.profile.width_m / 2, half) - 1 / std::abs(curvature) - agent.profile.width_m / 2;
            (curvature > 0 ? lateral.min : lateral.max) -= curvature > 0 ? reach : -reach;
        }
    }
    const double front = agent.position + envelope;
    const double half_width = agent.profile.width_m / 2;
    const LateralBounds body_width{agent.lateral_offset_m - half_width, agent.lateral_offset_m + half_width, 0};
    // A sidestep adds a lateral offset to braking; it never narrows the strip that braking is planned on (that released the brake
    // for a few ticks while the hazard was still crossing and restarted the jerk ramp).
    // follow_in_junction: whoever of one's own movement is in the junction and wholly ahead is followed, wherever it rides across the
    // lane: room left beside it is no way past. One already alongside is not (it would be a leader at negative room).
    const auto follow_own = [&](RoomResult found) {
        if (!scenario.follow_in_junction) return found;
        std::unordered_set<std::string> own;
        for (const auto& tr : agent.route.transitions) {
            if (tr.movement_id.empty() || tr.exit + half < agent.position || tr.entry > front + following_horizon) continue;
            const auto permit = scenario.permit_by_movement.find(tr.movement_id);
            if (permit == scenario.permit_by_movement.end()) continue;
            const auto held = movement_reservations.find(scenario.permits[permit->second].key);
            if (held == movement_reservations.end()) continue;
            for (const auto& owner : held->second) if (owner != agent.id) own.insert(owner);
        }
        if (own.empty()) return found;
        std::vector<double> passed_over;
        for (;;) {
            const auto whole = query_room_ahead(occupied, meta, owners, agent.route, agent.id, front,
                following_horizon, agent.profile.gap_m, {}, passed_over);
            if (!whole.has_leader || whole.raw >= found.raw) return found;
            if (whole.raw >= -kTolerance && own.count(whole.leader.id)) return whole;
            passed_over.push_back(owners.key_for(whole.leader.id));
        }
    };
    const RoomResult physical_nearest = follow_own(query_room_ahead(occupied, meta, owners, agent.route, agent.id, front,
        following_horizon, agent.profile.gap_m, interaction.intrusion || interaction.sidestep ? body_width : lateral));
    std::vector<RoomResult> intrusions;
    if (interaction.intrusion && response) {
        intrusions = recognize_intrusions(scenario, agent, *response,
            intrusion_candidates(scenario, agent, control_plan, front, following_horizon), events);
    }
    std::vector<double> ignored;
    const auto ahead = [&] {
        auto nearest = query_room_ahead(occupied, meta, owners, agent.route, agent.id, front,
            following_horizon, agent.profile.gap_m, lateral, ignored, control_plan.intrusion_owners);
        for (const auto& candidate : intrusions) {
            if (candidate.raw >= nearest.raw) continue;
            if (std::isfinite(lateral.min) && (lateral.min >= candidate.leader.max_lateral ||
                lateral.max <= candidate.leader.min_lateral)) continue;
            nearest = candidate;
        }
        return follow_own(nearest);
    };
    RoomResult nearest = interaction.intrusion || interaction.sidestep ? ahead() : physical_nearest;
    bool delayed = false;
    if (interaction.reaction && response) {
        const int64_t now = decision_tick * scenario.step_ns;
        for (auto it = response->pending.begin(); it != response->pending.end();) {
            // An event can outlast the action row that injected it.
            const bool done = it->second.perceived || (now >= it->second.due_ns && it->first != nearest.leader.id);
            if (done && !control_plan.exogenous_sources.count(it->first)) it = response->pending.erase(it);
            else ++it;
        }
        while (nearest.has_leader && !nearest.known_traffic &&
            (control_plan.exogenous_sources.count(nearest.leader.id) || response->pending.count(nearest.leader.id)) &&
            !perceived_source(*response, scenario, decision_tick, agent.id, nearest.leader.id, events)) {
            delayed = true;
            ignored.push_back(owners.key_for(nearest.leader.id));
            intrusions.erase(std::remove_if(intrusions.begin(), intrusions.end(), [&](const auto& row) {
                return row.leader.id == nearest.leader.id;
            }), intrusions.end());
            nearest = ahead();
        }
    }
    const double spacing = nearest.room;
    double seam_room = seam_decision ? seam_decision->boundary_room : inf;
    if (seam_decision && reaches_adjacent(*seam_zone, lateral)) {
        auto peer = lateral;
        peer.min += seam_zone->shift;
        peer.max += seam_zone->shift;
        const double front = agent.position - seam_part->offset + half;
        const auto ahead = query_room_ahead(occupied, meta, owners, seam_zone->adjacent_route, agent.id,
            front, following_horizon, agent.profile.gap_m, peer);
        seam_room = std::min(seam_room, ahead.room);
    }

    double target_spacing = inf;
    if (agent.has_lane_change) {
        const Route& target_route = agent.lane_change.route;
        const double target_front = LaneChangeSystem::target_position(agent.lane_change, agent.position) + envelope;
        const double target_horizon = horizon * ratio;
        // R25 on the target path: its own front, and speed and capability at the vehicle's station (corridor-world.mjs, rulings C-R25a, C-R25b)
        const double local_ratio = agent.lane_change.zone->ratio_at(agent.position - agent.lane_change.source_offset);
        const Approach target_approach{target_front - envelope + half, agent.speed * local_ratio, braking * local_ratio};
        const double target_ahead = query_room_ahead(
            occupied, meta, owners, target_route, agent.id, target_front, target_horizon, agent.profile.gap_m).room;
        const double target_ctrl = target_control_room(
            target_route, agent.id, agent.type, agent.profile, scenario, signal_states,
            movement_reservations, merge_owners, target_front, target_horizon, occupied, meta, owners, false, decision_tick, &target_approach);
        target_spacing = std::min(target_ahead, target_ctrl) / ratio;
    }

    const Approach approach{agent.position + half, agent.speed, braking};
    const GateResult gate = gate_ahead(
        agent.route, agent.id, agent.type, agent.profile.length_m, agent.profile.gap_m, scenario, decision_tick, signal_states,
        movement_reservations, agent.position + half, horizon, occupied, meta, owners, false, &agent, &control_plan, &free_speed, &approach);
    auto box = agent.waiting_area;
    double box_entry = inf;
    double box_gap = inf;
    std::string box_reason;
    std::string entry_movement, entry_signal;
    if (!scenario.waiting_areas.empty() && box.area < 0) {
        for (const auto& tr : agent.route.transitions) {
            if (tr.entry + kTolerance < agent.position + half) continue;
            const auto found = scenario.permit_by_movement.find(tr.movement_id);
            if (found == scenario.permit_by_movement.end()) continue;
            const auto& permit = scenario.permits[found->second];
            if (permit.waiting_area < 0) continue;
            const auto& area = scenario.waiting_areas[permit.waiting_area];
            const auto exit = std::find_if(agent.route.transitions.begin(), agent.route.transitions.end(),
                [&](const auto& transition) { return transition.movement_id == area.exit_movement; });
            if (exit == agent.route.transitions.end()) break;
            const auto& claims = control_plan.waiting_slots[permit.waiting_area];
            const auto slot = reachable_waiting_slot(claims);
            box_entry = tr.entry;
            entry_movement = tr.movement_id;
            entry_signal = permit.signal_group_id;
            if (slot >= claims.size()) {
                box_gap = std::max(0.0, tr.entry - agent.position - half);
                box_reason = "waiting_area_full";
                break;
            }
            box = {permit.waiting_area, slot, tr.exit + area.slots[slot].station, exit->entry,
                WaitingAreaState::Entering, &area.slots[slot]};
            break;
        }
    }
    if (box.area >= 0 && box.stage == WaitingAreaState::Entering) {
        box_gap = std::max(0.0, box.center - agent.position);
        box_reason = "waiting_area_stop";
    } else if (box.area >= 0 && box.stage == WaitingAreaState::Waiting) {
        const auto& area = scenario.waiting_areas[box.area];
        const auto sig = signal_states.find(area.exit_signal);
        const bool green = sig != signal_states.end() && sig->second.state == "green";
        if (area.requires_new_green && !box.exit_was_non_green && green) {
            box_gap = 0;
            box_reason = "waiting_area_next_green";
        } else {
            box.exit_was_non_green |= !green;
            const auto exit = gate_ahead(agent.route, agent.id, agent.type, agent.profile.length_m, agent.profile.gap_m, scenario, decision_tick, signal_states,
                movement_reservations, box.exit_line, 0, occupied, meta, owners, false, &agent, &control_plan);
            if (!exit.reason.empty() || control_plan.waiting_exit_holds.count(agent.id)) {
                box_gap = 0;
                box_reason = exit.reason.empty() ? "conflict" : exit.reason;
            }
        }
    }
    std::string merge_target;
    const double merge_gap = scenario.merge_guard
        ? scenario.merge_guard->room_ahead(scenario.phase_1b ? merge_start_owners : merge_owners,
              agent.route, agent.type, agent.id, agent.position + half, horizon, scenario.phase_1b, &merge_target)
        : inf;
    const double transfer_room = required_transfer_room(agent, agent.position);
    const double boundary_gap = (agent.parking || (external_boundary && receiving_slots_counter != nullptr && *receiving_slots_counter == 0))
        ? std::max(0.0, agent.route.length - half - agent.position)
        : inf;

    const double path_gap = path_conflict_gap(scenario,agent.route,agent.id,agent.position+half,horizon,meta);
    const bool leaving_stop = agent.transit_ready >= 0 && decision_tick+1 >= agent.transit_ready;
    const auto next_stop = agent.transit_index+static_cast<std::size_t>(leaving_stop);
    const double transit_gap = next_stop < agent.transit_stops.size() ?
        std::max(0.0,agent.transit_stops[next_stop].position-agent.position) : inf;
    double failure_gap = inf;
    if (agent.failure) {
        const double stop_front = agent.required_transfer ? agent.route.length :
            agent.failure->stop_front.value_or(agent.route.length);
        failure_gap = std::max(0.0, stop_front - agent.position - half);
    }
    // The nearest leader may ride past someone who stands in this one's own way (a rider at the edge of the lane), and he is then the
    // nearest only once it has gone by him, which can be too late to stop. So the first standing body beyond the moving ones is asked
    // for too, and counts when the nearest leader passes beside it.
    double standing_room = inf;
    if (scenario.moto_lateral != MotoLateralMode::Off && scenario.has_leader_braking && nearest.has_leader && nearest.leader.has_kinematics &&
        nearest.leader.speed_mps > kTolerance) {
        auto passed = ignored;
        passed.push_back(owners.key_for(nearest.leader.id));
        for (;;) {
            const auto found = query_room_ahead(occupied, meta, owners, agent.route, agent.id, front, following_horizon,
                agent.profile.gap_m, lateral, passed, control_plan.intrusion_owners);
            if (!found.has_leader) break;
            if (found.leader.speed_mps > kTolerance) { passed.push_back(owners.key_for(found.leader.id)); continue; }
            if (nearest.leader.max_lateral + kMotoBandClearance <= found.leader.min_lateral + kTolerance ||
                nearest.leader.min_lateral - kMotoBandClearance >= found.leader.max_lateral - kTolerance) standing_room = found.room;
            break;
        }
    }
    const double stationary_room = std::min({gate.gap, boundary_gap, merge_gap, target_spacing, transfer_room, filter_gate,
        box_gap, seam_room, path_gap, failure_gap, transit_gap, standing_room});
    const double room = std::min(spacing, stationary_room);

    std::string reason = leader_wait_reason(nearest.has_leader ? &nearest.leader : nullptr);
    if (gate.gap <= spacing && !gate.reason.empty()) reason = gate.reason;
    if (boundary_gap != inf && boundary_gap == room) reason = agent.parking ? "parking_gate" : "boundary_queue";
    if (merge_gap != inf && merge_gap == room) reason = "merge_queue";
    if (target_spacing != inf && target_spacing == room) reason = "lane_change_target";
    if (transfer_room != inf && transfer_room == room) reason = "required_lane_change";
    if (filter_gate != inf && filter_gate == room) reason = "filter_return";
    if (seam_room != inf && seam_room == room) reason = "motorcycle_seam_clearance";
    if (box_gap != inf && box_gap == room) reason = box_reason;
    if (path_gap != inf && path_gap == room) reason = "path_conflict";
    if (failure_gap != inf && failure_gap == room) reason = "vehicle_failure";
    if (transit_gap != inf && transit_gap == room) reason = "transit_stop";

    const bool moving_leader =
        scenario.has_leader_braking && nearest.has_leader && nearest.leader.has_kinematics;
    const double stopping_room = moving_leader ? stationary_room : room;
    double limit = external_boundary || agent.parking ?
        std::max(agent.position, agent.route.length-half) : agent.route.length;
    if (agent.failure && agent.failure->stop_front) limit = std::min(limit,*agent.failure->stop_front-half);
    if (next_stop < agent.transit_stops.size()) limit = std::min(limit,agent.transit_stops[next_stop].position);

    ContactOperand contact;
    if (scenario.phase_1b) {
        if (physical_nearest.has_leader) {
            const auto& leader = physical_nearest.leader;
            const double leader_travel = scenario.has_leader_braking && leader.has_kinematics
                ? std::max(0.0, leader.speed_mps - leader.braking_mps2 * dt) * dt : 0.0;
            offer_body(contact, std::max(0.0, physical_nearest.raw + leader_travel), &leader);
        }
        if (gate.gap < contact.room) offer_gate(contact, gate.gap, gate.reason, next_gate_id(agent), scenario.legacy_draws ? std::string() : gate.light);
        contact.offer(boundary_gap, "room", "boundary_queue", "route_end", "boundary_overrun", true);
        contact.offer(merge_gap, "room", "merge_queue", merge_target, "merge_overrun");
        contact.offer(target_spacing, "room", "lane_change_target", agent.id, "lane_change_target_overrun", true);
        contact.offer(transfer_room, "room", "required_lane_change", agent.id, "required_lane_change_overrun");
        contact.offer(seam_room, "room", "motorcycle_seam_clearance", agent.id, "seam_clearance_overrun", true);
    }

    contact.exogenous = control_plan.exogenous_sources.count(contact.instance) != 0 ||
        (response && response->pending.count(contact.instance) != 0);
    // An offset body on a curved path: the planner works in ground metres, the route in stations (see ground_between).
    // Vehicles with rear-axle lateral state already integrate their station from ground travel.
    const bool offset_curve = agent.route.has_curves && agent.lateral_offset_m != 0 && !agent.lateral && !agent.has_lane_change;
    const auto ground = [&](double distance) {
        return offset_curve && std::isfinite(distance)
            ? ground_between(agent.route, agent.position, agent.position + distance, agent.lateral_offset_m) : distance;
    };
    auto step_res = advance_longitudinal_vehicle({
        agent.speed,
        free_speed,
        ground(room),
        ground(stopping_room),
        braking,
        preferred,
        dt,
        kTolerance,
        inf,
        spacing,
        moving_leader ? nearest.leader.speed_mps : 0.0,
        moving_leader ? nearest.leader.braking_mps2 : 0.0,
        moving_leader ? headway : 0.0,
        agent.position,
        offset_curve ? agent.position + ground(limit - agent.position) : limit,
        scenario.phase_1b ? kRestSnapMps : 0.0,
        scenario.phase_1b || interaction.longitudinal() ? 1 : 0,
        !delayed || !contact.exogenous ? ground(contact.room) : inf,
        safety_buffer,
        response && interaction.jerk ? response->traits.brake_jerk_mps3 : 0.0,
        response ? response->brake_mps2 : 0.0,
    });
    if (offset_curve) {
        for (double* position : {&step_res.next_position, &step_res.held_position}) {
            *position = station_after(agent.route, agent.position, *position - agent.position, agent.lateral_offset_m);
        }
    }
    // v0.9 T11 (D29; corridor-world.mjs asksStartResponse): a vehicle that would start this step stays at rest while its start response lasts.
    bool start_held = false;
    if (control_plan.start_state && !step_res.rest_held &&
        (step_res.next_speed > kTolerance ||
         (!(step_res.safety_brake || step_res.overrun || step_res.gap_intrusion) && step_res.planned_speed > kTolerance)) &&
        control_plan.start_state->hold(scenario, agent, decision_tick, signal_states, events)) {
        start_held = true;
        step_res.next_speed = 0;
        step_res.next_position = step_res.held_position;
    }
    if (delayed && contact.exogenous && step_res.next_position - agent.position > contact.room + kTolerance) {
        step_res.overrun = true;
        step_res.gap_intrusion = false;
    }

    Agent updated = agent;
    if (interaction.sidestep && !scripted_lateral) {
        updated.sidestep = select_sidestep(agent, scenario, nearest, braking, safety_buffer,
            occupied, meta, owners, events);
    } else {
        updated.sidestep.reset();
    }
    if (response) {
        // A sidestep decision must not restart the jerk ramp: while one is active or just chosen the brake level decays at the
        // jerk rate instead of dropping to zero when the hazard momentarily leaves the planning strip.
        const double previous_brake = response->brake_mps2;
        response->brake_mps2 = step_res.applied_brake_mps2;
        if ((agent.sidestep || updated.sidestep) && interaction.jerk) {
            response->brake_mps2 = std::max(response->brake_mps2, previous_brake - response->traits.brake_jerk_mps3 * dt);
        }
        updated.interaction_response = std::move(response);
    }
    record_longitudinal(updated, agent, scenario.phase_1b, step_res.safety_brake, step_res.overrun,
        step_res.gap_intrusion, step_res.planned_speed, room, reason, contact, braking, dt,
        boundary_gap != inf, events);

    if (agent.has_lane_change) {
        occupy_lane_change(occupied, meta, owners, agent, step_res.next_position, false, scenario.phase_1b);
    } else if (!agent.lateral && !updated.sidestep) {
        reserve_footprint(
            occupied, meta, owners, agent.id, agent.type, agent.route,
            agent.position - half, step_res.next_position + half, false, scenario.lane_filtering.empty() ? 0.0 : step_res.next_speed, 0.0, 0, 0, 0, 0, lateral);
    }

    reserve_seam_filter(occupied, meta, owners, scenario, agent, step_res.next_position, filter_offset);
    if (emergency_motion) reserve_emergency_peer(occupied,meta,owners,scenario,agent,step_res.next_position,filter_offset);

    if (scenario.merge_guard) {
        scenario.merge_guard->reserve(
            merge_owners, agent.route, agent.type, agent.id,
            agent.position - half, step_res.next_position + half, agent.position + half, &events, scenario.phase_1b, step_res.overrun);
    }
    reserve_crossings(scenario, movement_reservations, agent, agent.position, step_res.next_position, &events, &signal_states, decision_tick);
    record_section_entries(events, agent, step_res.next_position);

    if (out_boundary_exit) {
        *out_boundary_exit = false;
        if (external_boundary && receiving_slots_counter != nullptr && *receiving_slots_counter > 0 &&
            step_res.next_position + half >= agent.route.length - kTolerance) {
            --(*receiving_slots_counter);
            *out_boundary_exit = true;
        }
    }

    if ((!scenario.junctions.empty() || !agent.stopped_movement.empty() || gate.reason == "stop_sign") &&
        agent.speed <= kTolerance && step_res.next_speed <= kTolerance) {
        note_stop(updated, agent, scenario, signal_states, decision_tick, events, 0.05);
    }
    if (box.area >= 0) {
        const auto& area = scenario.waiting_areas[box.area];
        auto box_event = [&](const char* type, const std::string& movement = {}, const std::string& signal = {}) {
            WorldEvent event;
            event.type = type;
            event.agent_id = agent.id;
            event.waiting_area_id = area.id;
            event.waiting_slot = area.slot_offset + box.slot;
            event.channel_id = area.channel;
            event.movement_id = movement;
            event.signal_group_id = signal;
            events.push_back(std::move(event));
        };
        const double next_front = step_res.next_position + half;
        if (agent.waiting_area.area < 0 && next_front <= box_entry + kTolerance) box = {};
        if (box.area >= 0) {
            if (agent.waiting_area.area < 0) {
                control_plan.waiting_slots[box.area][box.slot] = true;
                box_event("box_reserved", entry_movement, entry_signal);
            }
            if (box.stage == WaitingAreaState::Entering && step_res.next_position >= box.center - kTolerance &&
                step_res.next_speed <= kTolerance) {
                box.stage = WaitingAreaState::Waiting;
                box_event("box_enter");
            } else if (box.stage == WaitingAreaState::Waiting && step_res.next_position > box.center + kTolerance) {
                box.stage = WaitingAreaState::ExitApproach;
            }
            if (box.stage == WaitingAreaState::ExitApproach && next_front > box.exit_line + kTolerance) {
                box.stage = WaitingAreaState::Leaving;
                box_event("box_release", area.exit_movement, area.exit_signal);
            }
            if (box.stage == WaitingAreaState::Leaving && step_res.next_position - half >= box.exit_line - kTolerance) {
                box_event("box_clear");
                box = {};
            }
        }
    }
    updated.waiting_area = box;
    updated.compliance_movement = std::move(compliance_movement);
    auto filter_event = [&](const char* type, const std::string& other = {}) {
        WorldEvent event;
        event.type = type;
        event.agent_id = agent.id;
        event.filter_agent_id = other;
        events.push_back(std::move(event));
    };
    if (emergency_motion) {
        if (order != control_plan.emergency_orders.end() && filter_offset != 0 && agent.emergency_passage.empty()) {
            const auto& request = order->second;
            updated.emergency_passage = request.passage->id;
            updated.emergency_responder = request.responder->id;
            auto& event = events.emplace_back();
            event.type = "emergency_passage_start";
            event.agent_id = agent.id;
            event.emergency_agent_id = updated.emergency_responder;
            event.emergency_passage = updated.emergency_passage;
        } else if (filter_offset == 0 && !agent.emergency_passage.empty()) {
            auto& event = events.emplace_back();
            event.type = "emergency_passage_end";
            event.agent_id = agent.id;
            event.emergency_agent_id = agent.emergency_responder;
            event.emergency_passage = agent.emergency_passage;
            updated.emergency_passage.clear();
            updated.emergency_responder.clear();
        }
    }
    if (!emergency_motion && agent.lateral_offset_m == 0 && filter_offset != 0) {
        filter_event(seam_decision ? "seam_filter_start" : "filter_start", filter_leader);
    }
    if (seam_decision) {
        if (seam_decision->retreat && !agent.seam_retreat) {
            filter_event("seam_filter_retreat");
            events.back().reason = seam_decision->pinched ? "pinched" : "return";
        }
        const double edge = scenario.lane_filtering.at(seam_part->segment->location.lane_id).lane_width / 2;
        const double half_width = agent.profile.width_m / 2;
        if (std::abs(agent.lateral_offset_m) + half_width > edge + kTolerance &&
            std::abs(filter_offset) + half_width <= edge + kTolerance) filter_event("seam_filter_clear");
    }
    updated.seam_retreat = seam_decision && filter_offset != 0 && seam_decision->retreat;
    if (filter_passed) filter_event("filter_pass", agent.filter_leader);
    if (!emergency_motion && agent.lateral_offset_m != 0 && filter_offset == 0) filter_event("filter_end");
    updated.lateral_offset_m = filter_offset;
    updated.lateral_velocity_mps = (filter_offset - agent.lateral_offset_m) / dt;
    updated.filter_leader = std::move(filter_leader);
    updated.position = step_res.next_position;
    updated.speed = step_res.next_speed;
    if (agent.transit_index < agent.transit_stops.size()) {
        const auto& call = agent.transit_stops[agent.transit_index];
        const auto emit = [&](const char* type) -> WorldEvent& {
            auto& event = events.emplace_back();
            event.type = type;
            event.agent_id = agent.id;
            event.agent_type = agent.type;
            event.transit_stop = call.stop->id;
            event.lane_id = call.stop->lane;
            return event;
        };
        if (agent.transit_ready < 0 && updated.speed == 0 && std::abs(updated.position-call.position) <= kTolerance) {
            updated.transit_ready = decision_tick+1+call.stop->dwell;
            auto& event = emit("transit_stop_arrive");
            event.transit_ready = updated.transit_ready;
            event.transit_dwell = call.stop->dwell;
        } else if (leaving_stop && updated.position > agent.position) {
            auto& event = emit("transit_stop_depart");
            event.transit_ready = updated.transit_ready;
            updated.transit_ready = -1;
            ++updated.transit_index;
        }
    }
    updated.wait = start_held ? "queue_start_response" : (step_res.next_speed == 0.0 && !std::isinf(room)) ? reason : std::string{};
    updated.wait_vehicle.clear();
    updated.wait_movement.clear();
    updated.wait_light.clear();
    if (agent.id != scenario.driven_id) {
        // nobody reads whom it waits for
    } else if (!updated.wait.empty() && !start_held) {
        if (!gate.reason.empty() && reason == gate.reason) {
            updated.wait_vehicle = gate.blocker;
            if (gate.at) updated.wait_movement = gate.at->movement_id.empty() ? gate.at->next_lane : gate.at->movement_id;
            updated.wait_light = gate.light;
        } else if (reason == "merge_queue") {
            const auto holder = merge_owners.find(merge_target);
            if (holder != merge_owners.end() && holder->second.id != agent.id) updated.wait_vehicle = holder->second.id;
        } else if (nearest.has_leader && reason == leader_wait_reason(&nearest.leader)) {
            updated.wait_vehicle = nearest.leader.id;
        }
    } else if (start_held && nearest.has_leader) {
        updated.wait_vehicle = nearest.leader.id;
    }
    LaneChangeSystem::finish_step(updated, decision_tick, events, agent.position);
    return updated;
}

Agent advance_controlled_agent(
    const Agent& agent,
    const Scenario& scenario,
    bool has_accel,
    double accel_cmd,
    bool has_target_speed,
    double target_speed_cmd,
    RoadOccupancyIndex& occupied,
    SegmentIntervalsMap& meta,
    OwnerRegistry& owners,
    MergeOwners& merge_owners,
    MovementReservations& movement_reservations,
    int64_t decision_tick,
    std::vector<WorldEvent>& events,
    double arbiter_cap,
    int64_t* receiving_slots_counter,
    bool external_boundary,
    bool* out_boundary_exit,
    const Agent* moved = nullptr) {  // the --driven car already moved by its own vehicle: no command, no cap
    const double dt = scenario.dt;
    const bool braking_command = has_accel && accel_cmd < 0;
    const double braking = scripted_braking_capability(scenario, agent,
        driving_weather(scenario, agent, decision_tick).grip, braking_command);
    const bool override = braking_command && agent.type == "car" &&
        scenario.interaction.max_decel_override_mps2.count(agent.id) != 0;
    const double half = agent.profile.length_m / 2.0;
    double next_speed = agent.speed;
    if (has_accel) {
        const double accel = scenario.phase_1b || override
            ? std::max(accel_cmd, -braking) : accel_cmd;
        next_speed = std::max(0.0, agent.speed + accel * dt);
    } else if (has_target_speed) {
        const double min_spd = std::max(0.0, agent.speed - braking * dt);
        const double max_spd = agent.speed + agent.profile.acceleration_mps2 * dt;
        next_speed = std::clamp(target_speed_cmd, min_spd, max_spd);
    }
    if (std::isfinite(arbiter_cap)) {
        const double floor = std::max(0.0, agent.speed - braking * dt);
        next_speed = std::min(next_speed, std::max(floor, arbiter_cap));
    }
    const double limit = external_boundary ? std::max(agent.position, agent.route.length - half) : agent.route.length;
    const bool offset_curve = agent.route.has_curves && agent.lateral_offset_m != 0 && !agent.lateral && !agent.has_lane_change;
    if (moved) next_speed = moved->speed;
    const double next_position = moved ? moved->position : std::min(limit, offset_curve
        ? station_after(agent.route, agent.position, next_speed * dt, agent.lateral_offset_m)
        : agent.position + next_speed * dt);

    if (agent.has_lane_change) {
        occupy_lane_change(occupied, meta, owners, agent, next_position, false);
    } else if (!agent.lateral && !(moved && moved->free_pose->left_lane)) {
        reserve_footprint(
            occupied, meta, owners, agent.id, agent.type, agent.route,
            agent.position - half, next_position + half, false, 0.0, 0.0);
    }
    const bool astray = moved && !moved->free_pose->on_route;
    if (scenario.merge_guard && !astray) {
        scenario.merge_guard->reserve(
            merge_owners, agent.route, agent.type, agent.id,
            agent.position - half, next_position + half, agent.position + half, &events, scenario.phase_1b);
    }
    if (!astray) {
        reserve_crossings(scenario, movement_reservations, agent, agent.position, next_position, &events);
        record_section_entries(events, agent, next_position);
    }

    if (out_boundary_exit) {
        *out_boundary_exit = false;
        if (external_boundary && !astray && receiving_slots_counter != nullptr && *receiving_slots_counter > 0 &&
            next_position + half >= agent.route.length - kTolerance) {
            --(*receiving_slots_counter);
            *out_boundary_exit = true;
        }
    }

    Agent updated = moved ? *moved : agent;
    updated.position = next_position;
    updated.speed = next_speed;
    if (scenario.interaction.jerk && updated.interaction_response) {
        updated.interaction_response->brake_mps2 = std::max(0.0, (agent.speed - next_speed) / dt);
    }
    updated.wait.clear();
    LaneChangeSystem::finish_step(updated, decision_tick, events, agent.position);
    return updated;
}

// The --driven car by its own vehicle. Nothing brakes it for a light, a sign or a give-way line: passing one is an event.
Agent advance_driven_agent(DrivenBody& body, const Agent& agent, const Scenario& scenario, const SignalStates& signal_states,
    RoadOccupancyIndex& occupied, SegmentIntervalsMap& meta, OwnerRegistry& owners, MergeOwners& merge_owners,
    MovementReservations& movement_reservations, int64_t decision_tick, std::vector<WorldEvent>& events,
    const ControlPlan& plan, int64_t* receiving_slots_counter, bool external_boundary, bool* out_boundary_exit) {
    constexpr double kStopReachM = 3, kStandingMps = 0.1;  // ASSUMED: where and how slow counts as a driver's full stop
    const auto moved = driven_advance(body, scenario, agent,
        driving_weather(scenario, agent, decision_tick).grip, decision_tick * scenario.dt);
    const double half = agent.profile.length_m / 2.0, front = agent.position + half;
    const bool passing = moved.free_pose->on_route && !moved.free_pose->rejoined;
    for (const auto& tr : agent.route.transitions) {
        if (!passing) break;
        if (tr.entry + kTolerance < front) continue;
        if (moved.position + half <= tr.entry + kTolerance) break;
        const auto found = scenario.permit_by_movement.find(tr.movement_id);
        if (found == scenario.permit_by_movement.end()) continue;
        const auto& permit = scenario.permits[found->second];
        const auto signal = control_signal(signal_states, permit);
        const auto gate = gate_ahead(agent.route, agent.id, agent.type, agent.profile.length_m, agent.profile.gap_m, scenario,
            decision_tick, signal_states, movement_reservations, front, tr.entry - front + 1, occupied, meta, owners, false,
            &agent, &plan);
        const bool stopped = has_stopped(&agent, permit, scenario.dt);
        const bool must_stop = !permit.stop_control_id.empty() || signal == "flashing_red" ||
            (junction_active(scenario, permit, signal_states) && junction_requires_stop(permit));
        const char* type = nullptr;
        if (!permit.signal_group_id.empty() && signal == "red" &&
            !(can_turn_on_red(permit, signal_states, decision_tick) && stopped)) type = "vehicle_signal_violation";
        else if (must_stop && !stopped) type = "stop_sign_violation";
        else if (gate.gap <= tr.entry - front + 0.05 &&
            (gate.reason == "yield" || gate.reason == "conflict" || gate.reason == "junction_alternation")) type = "right_of_way_violation";
        if (!type) continue;
        WorldEvent event;
        event.type = type;
        event.agent_id = agent.id;
        event.agent_type = agent.type;
        event.movement_id = tr.movement_id;
        event.stop_line_id = permit.stop_line_id;
        event.signal_group_id = permit.signal_group_id;
        if (event.type == "right_of_way_violation") event.reason = gate.reason;
        event.has_speed_mps = true;
        event.speed_mps = moved.speed;
        events.push_back(std::move(event));
    }
    Agent from = agent;
    if (moved.free_pose->rejoined) from.position = moved.position;
    auto updated = advance_controlled_agent(from, scenario, false, 0.0, false, 0.0, occupied, meta, owners, merge_owners,
        movement_reservations, decision_tick, events, std::numeric_limits<double>::infinity(), receiving_slots_counter,
        external_boundary, out_boundary_exit, &moved);
    if (updated.speed <= kStandingMps) note_stop(updated, agent, scenario, signal_states, decision_tick, events, kStopReachM);
    return updated;
}

Pose crosswalk_pose(const Crosswalk& crossing, int direction, double position, double speed = 0) {
    const auto& start = direction == 1 ? crossing.start : crossing.end;
    const auto& end = direction == 1 ? crossing.end : crossing.start;
    Pose pose;
    pose.yaw_rad = std::atan2(end[1] - start[1], end[0] - start[0]);
    for (std::size_t axis = 0; axis < start.size(); ++axis) {
        const double tangent = (end[axis] - start[axis]) / crossing.length;
        pose.position_m[axis] = start[axis] + position * tangent;
        pose.velocity_mps[axis] = speed * tangent;
    }
    return pose;
}

// A walker leaves room for traffic already occupying its path at step start.
double walker_body_limit(const Crosswalk& crossing, int direction, double from, double to,
    const std::vector<ObbBox>& vehicle_bodies) {
    if (vehicle_bodies.empty() || to <= from) return to;
    const auto touches = [&](double station) {
        const Pose pose = crosswalk_pose(crossing, direction, station);
        const auto& p = pose.position_m;
        const ObbBox body{p[0], p[1], p[2], pose.yaw_rad, kWalkerSize, kWalkerSize, kWalkerHeight};
        return std::any_of(vehicle_bodies.begin(), vehicle_bodies.end(), [&](ObbBox vehicle) {
            // The crossing uses the same vertical clearance on either side of the walker's base.
            vehicle.height = kWalkerHeight;
            return check_obb_overlap(body, vehicle).hit;
        });
    };
    if (touches(from)) return from;
    constexpr int samples = 10;
    double low = from;
    for (int sample = 1; sample <= samples; ++sample) {
        double high = from + (to - from) * sample / samples;
        if (!touches(high)) {
            low = high;
            continue;
        }
        for (int iteration = 0; iteration < 40; ++iteration) {
            const double middle = (low + high) / 2;
            if (touches(middle)) high = middle;
            else low = middle;
        }
        return low;
    }
    return to;
}

}  // namespace

// A waiting walker's place in the queue (walker_footway.cpp): behind the crosswalk's entry, beside its mouth.
Pose World::kerb_pose(const Crosswalk& crossing, const Walker& walker) const {
    Pose pose = crosswalk_pose(crossing, walker.leg().direction, 0);
    const double c = std::cos(pose.yaw_rad), s = std::sin(pose.yaw_rad);
    // Not yet given a place (it joined this step): behind the kerb all the same.
    const double behind = std::max(walker.queue_back, crossing.kerb_room[walker.leg().direction > 0 ? 0 : 1][3]);
    pose.position_m[0] += -behind * c - walker.queue_lateral * s;
    pose.position_m[1] += -behind * s + walker.queue_lateral * c;
    return pose;
}

WorldEvent& World::pedestrian_event(const char* type, const Walker& walker, std::vector<WorldEvent>& events) const {
    WorldEvent event;
    event.type = type;
    event.agent_id = walker.request->id;
    event.agent_type = "pedestrian";
    if (walker.stage < walker.request->stages.size() && walker.leg().crossing) {
        event.crosswalk_id = scenario_->crosswalks[*walker.leg().crossing].id;
    }
    events.push_back(std::move(event));
    return events.back();
}

bool World::has_refuge_space(const std::string& pedestrian, const std::string& refuge) const {
    if (refuge.empty()) return true;
    const auto current = pedestrian_refuge_reservations_.find(pedestrian);
    if (current != pedestrian_refuge_reservations_.end() && current->second == refuge) return true;
    const auto capacity = std::find_if(scenario_->pedestrian_refuges.begin(), scenario_->pedestrian_refuges.end(),
        [&](const auto& row) { return row.first == refuge; });
    const auto occupied = std::count_if(pedestrian_refuge_reservations_.begin(), pedestrian_refuge_reservations_.end(),
        [&](const auto& row) { return row.second == refuge; });
    return occupied < capacity->second;
}

void World::reserve_refuge(const std::string& pedestrian, const std::string& refuge) {
    if (refuge.empty()) pedestrian_refuge_reservations_.erase(pedestrian);
    else pedestrian_refuge_reservations_[pedestrian] = refuge;
}

void World::begin_pedestrian_stage(Walker walker, std::vector<WorldEvent>& events) {
    const auto& id = walker.request->id;
    if (walker.stage == walker.request->stages.size()) {
        reserve_refuge(id, {});
        pedestrian_event("despawn", walker, events).reason = "route_completed";
        return;
    }
    const auto& stage = walker.leg();
    walker.position = 0;
    walker.speed = 0;
    walker.report_red_entry = false;
    walker.waits_for_refuge = !has_refuge_space(id, stage.entry_refuge);
    if (walker.waits_for_refuge) {
        sidewalk_walkers_.push_back(walker);
    } else if (stage.crossing) {
        if (!stage.entry_refuge.empty()) reserve_refuge(id, stage.entry_refuge);
        crosswalk_state_[*stage.crossing].pending.push_back(walker);
    } else {
        reserve_refuge(id, stage.entry_refuge);
        walker.speed = walker.request->speed;
        sidewalk_walkers_.push_back(walker);
    }
}

std::unordered_set<std::size_t> World::advance_crosswalks(
    int64_t next_tick, const MovementReservations& reservations, std::vector<WorldEvent>& events) {
    const auto& requests = scenario_->pedestrians;
    std::vector<const PedestrianRequest*> new_itineraries;
    std::vector<Walker> finished_crossings;
    while (pedestrian_cursor_ < requests.size() && requests[pedestrian_cursor_].tick == next_tick) {
        const auto& request = requests[pedestrian_cursor_++];
        if (request.itinerary) {
            new_itineraries.push_back(&request);
        } else {
            Walker walker{&request};
            crosswalk_state_[*walker.leg().crossing].pending.push_back(walker);
            pedestrian_event("pedestrian_requested", walker, events);
        }
    }
    constexpr double half_body = kWalkerSize / 2;
    std::vector<ObbBox> vehicle_bodies;
    if (scenario_->phase_1b && std::any_of(crosswalk_state_.begin(), crosswalk_state_.end(),
        [](const auto& state) { return state.walker.request; })) {
        vehicle_bodies.reserve(agents_.size());
        for (const auto& agent : agents_) {
            vehicle_bodies.push_back(traffic_box(agent, compute_agent_pose(agent, false)));
        }
    }
    // V7-01: the crowd checks vehicle bodies whether or not phase_1b is on (the legacy sweep above is phase_1b only).
    std::vector<ObbBox> crowd_bodies;
    std::vector<CrowdObstacle> crowd_obstacles;
    if (crowd_.on() && crowd_.any()) {
        for (const auto& agent : agents_) {
            const Pose pose = compute_agent_pose(agent, false);
            crowd_bodies.push_back(traffic_box(agent, pose));
            crowd_obstacles.push_back({&agent.id, pose.position_m[0], pose.position_m[1], pose.yaw_rad,
                agent.profile.length_m, agent.profile.width_m});
        }
    }
    const auto crowd_hits = [&](double x, double y, double z, double yaw) {
        const ObbBox body{x, y, z, yaw, kWalkerSize, kWalkerSize, kWalkerHeight};
        return std::any_of(crowd_bodies.begin(), crowd_bodies.end(), [&](ObbBox vehicle) {
            vehicle.height = kWalkerHeight;
            return check_obb_overlap(body, vehicle).hit;
        });
    };
    std::unordered_set<std::size_t> blocked;
    const auto vehicle_reserved = [&](std::size_t key) {
        const auto found = reservations.find(key);
        return found != reservations.end() && !found->second.empty();
    };
    for (std::size_t i = 0; i < crosswalk_state_.size(); ++i) {
        auto& state = crosswalk_state_[i];
        const auto& crossing = scenario_->crosswalks[i];
        const auto signal = signal_states_.find(crossing.signal);
        std::string signal_state = signal == signal_states_.end() ? "unknown" : rule_state(signal->second.state);
        // A walk group's clearance (cyclic v2) admits nobody, exactly as the red it replaces did (a red runner's window included).
        const auto walk_cycle = scenario_->signal_cycles.find(crossing.signal);
        if (signal_state == "yellow" && walk_cycle != scenario_->signal_cycles.end() && walk_cycle->second.walk_clearance) signal_state = "red";
        if (crowd_.on()) {
            step_crowd_crossing(i, next_tick, signal_state, reservations, crowd_obstacles, crowd_hits, blocked, finished_crossings, events);
            continue;
        }
        const auto band_range = [&](const CrosswalkBand& band, int direction) {
            return direction == 1 ? std::make_pair(band.start, band.end)
                : std::make_pair(crossing.length - band.end, crossing.length - band.start);
        };
        const auto intersects = [&](double from, double to, double start, double end) {
            return to + half_body > start + kTolerance && from - half_body < end - kTolerance;
        };
        auto protect_bands = [&](Walker& walker, double from, double to) {
            std::vector<std::string> movements;
            for (const auto& band : crossing.bands) {
                const auto [start, end] = band_range(band, walker.leg().direction);
                if (!intersects(from, to, start, end)) continue;
                blocked.insert(band.permit);
                if (walker.report_red_entry) movements.push_back(scenario_->permits[band.permit].movement_id);
            }
            if (!movements.empty()) {
                auto& event = pedestrian_event("pedestrian_conflict_entry", walker, events);
                event.movement_ids = std::move(movements);
                event.signal_group_id = crossing.signal;
                event.signal_state = signal_state;
                walker.report_red_entry = false;
            }
        };
        if (state.walker.request) {
            auto& walker = state.walker;
            const double from = walker.position;
            double to = std::min(crossing.length, from + walker.request->speed * scenario_->dt);
            for (const auto& band : crossing.bands) {
                const auto [start, end] = band_range(band, walker.leg().direction);
                if (vehicle_reserved(band.permit) && from + half_body <= start + kTolerance &&
                    intersects(from, to, start, end)) to = std::min(to, std::max(from, start - half_body));
            }
            blocked.insert(crossing.whole_movements.begin(), crossing.whole_movements.end());
            to = walker_body_limit(crossing, walker.leg().direction, from, to, vehicle_bodies);
            protect_bands(walker, from, to);
            walker.position = to;
            walker.speed = (to - from) / scenario_->dt;
            if (to >= crossing.length - kTolerance) {
                if (walker.request->itinerary) pedestrian_event("pedestrian_crosswalk_exit", walker, events);
                else pedestrian_event("despawn", walker, events).reason = "crosswalk_cleared";
                finished_crossings.push_back(walker);
                walker = {};
            }
            continue;
        }
        auto waiting = std::find_if(state.pending.begin(), state.pending.end(), [&](const auto& walker) {
            const auto& stage = walker.leg();
            const auto& id = walker.request->id;
            return (crossing.signal.empty() || signal_state == "green" ||
                    (signal_state == "red" && next_tick < walker.request->red_until)) &&
                has_refuge_space(id, stage.entry_refuge) && has_refuge_space(id, stage.destination_refuge);
        });
        if (waiting == state.pending.end() ||
            std::any_of(crossing.whole_movements.begin(), crossing.whole_movements.end(), vehicle_reserved)) continue;
        const auto& stage = waiting->leg();
        const bool entry_blocked = std::any_of(crossing.bands.begin(), crossing.bands.end(), [&](const auto& band) {
            const auto [start, end] = band_range(band, stage.direction);
            return vehicle_reserved(band.permit) && intersects(0, 0, start, end);
        });
        if (entry_blocked || yield_holds(i, *waiting, next_tick, events)) continue;  // V7-02
        const bool red = signal_state == "red";
        state.walker = *waiting;
        yield_admitted(i, state.walker, events);
        state.walker.report_red_entry = red;
        state.pending.erase(waiting);
        blocked.insert(crossing.whole_movements.begin(), crossing.whole_movements.end());
        reserve_refuge(state.walker.request->id, stage.destination_refuge);
        pedestrian_event(state.walker.request->itinerary ? "pedestrian_crosswalk_enter" : "spawn", state.walker, events);
        if (red) {
            auto& event = pedestrian_event("pedestrian_signal_violation", state.walker, events);
            event.signal_group_id = crossing.signal;
            event.signal_state = signal_state;
        }
        protect_bands(state.walker, 0, 0);
    }
    if (yield_.on()) yield_step(events);  // V7-02
    auto sidewalks = std::move(sidewalk_walkers_);
    sidewalk_walkers_.clear();
    if (scenario_->pedestrian_footway) footway_step(sidewalks);
    for (auto walker : sidewalks) {
        if (walker.waits_for_refuge) {
            begin_pedestrian_stage(walker, events);
            continue;
        }
        double end = walker.leg().sidewalk.length;
        if (scenario_->pedestrian_footway && walker.stage + 1 < walker.request->stages.size()) {
            // The queue at a kerb may stand behind the crosswalk's end: join it from there, not out on the road and back.
            const auto& next = walker.request->stages[walker.stage + 1];
            if (next.crossing) end = std::max(0.0, end - scenario_->crosswalks[*next.crossing].kerb_room[next.direction > 0 ? 0 : 1][3]);
        }
        if (!scenario_->pedestrian_footway) {
            const double from = walker.position;
            walker.position = std::min(end, from + walker.request->speed * scenario_->dt);
            walker.speed = (walker.position - from) / scenario_->dt;
        }
        if (walker.position >= end - kTolerance) {
            ++walker.stage;
            begin_pedestrian_stage(walker, events);
        } else {
            sidewalk_walkers_.push_back(walker);
        }
    }
    for (const auto* request : new_itineraries) {
        pending_itineraries_.push_back(request);
        auto& event = pedestrian_event("pedestrian_requested", Walker{request}, events);
        event.crosswalk_id.clear();
    }
    for (auto i = pending_itineraries_.begin(); i != pending_itineraries_.end();) {
        Walker walker{*i};
        if (!has_refuge_space(walker.request->id, walker.leg().entry_refuge)) {
            ++i;
            continue;
        }
        pedestrian_event("spawn", walker, events).crosswalk_id.clear();
        begin_pedestrian_stage(walker, events);
        i = pending_itineraries_.erase(i);
    }
    for (auto walker : finished_crossings) {
        if (walker.request->itinerary) {
            ++walker.stage;
            begin_pedestrian_stage(walker, events);
        } else {
            reserve_refuge(walker.request->id, {});
        }
    }
    return blocked;
}

Observation World::reset(const Scenario& scenario) {
    bare_junction_ = {};
    merge_arbiter_.reset();
    merge_speed_levels_.clear();
    replay_merge_plan_ = false;
    scenario_ = &scenario;
    junction_last_pass_.clear();
    junction_alternating_.assign(scenario.junctions.size(),false);
    lane_drop_states_.assign(scenario.lane_drops.size(),{});
    single_lane_state_.assign(scenario.single_lanes.size(), {});
    joint_single_lane_state_.assign(scenario.joint_single_lanes.size(), {});
    tick_ = 0;
    cursor_ = 0;
    queue_order_.clear();
    queues_.clear();
    pending_.clear();
    parking_.assign(scenario.parking_facilities.size(),{});
    for (std::size_t i = 0; i < parking_.size(); ++i) parking_[i].parked = scenario.initial_parking[i];
    perception_ = {};
    emergency_signals_.clear();
    emergency_priority_.clear();
    if (scenario.emergency_response) emergency_priority_.resize(scenario.emergency_response->controllers.size());
    emergency_warnings_.clear();
    for (const auto& type : scenario.pending_types) {
        pending_.emplace(type, 0);
    }
    agents_.clear();
    reserved_ids_.clear();
    external_variants_.clear();
    dynamic_requests_.clear();
    physics_actors_.clear();
    physics_objects_.clear();
    accidents_.clear();
    self_cleared_.clear();
    crash_ = {};
    driven_body_.reset();
    tolerated_touch_streaks_.clear();
    contacted_ids_.clear();
    meetings_.clear();
    open_contacts_.clear();
    start_state_.reset();  // v0.9 T11
    yellow_state_.reset();  // v0.9 T12
    if (scenario.external_flow) {
        for (const auto& req : scenario.requests) {
            reserved_ids_.insert(req.id);
        }
    }
    build_projection_tables();
    crosswalk_state_.assign(scenario.crosswalks.size(), {});
    crowd_.reset(scenario.pedestrian_crowd, scenario.crosswalks.size());
    yield_.reset(scenario.pedestrian_yield);
    priority_.reset();
    shown_.clear();
    pedestrian_cursor_ = 0;
    sidewalk_walkers_.clear();
    pending_itineraries_.clear();
    pedestrian_refuge_reservations_.clear();
    for (const auto& facility : parking_) {
        for (const auto& stay : facility.parked) reserved_ids_.insert(stay.request->id);
    }
    for (const auto& pedestrian : scenario.pedestrians) reserved_ids_.insert(pedestrian.id);
    road_incidents_.clear();
    surface_patches_.clear();
    closed_lane_ids_.clear();
    roadside_occupancy_.clear();
    for (const auto& stop : scenario.roadside_stops) {
        std::vector<std::string> lanes;
        roadside_occupancy_.emplace_back();
        project_box(stop.pose.position_m, stop.pose.yaw_rad, stop.profile.length_m, stop.profile.width_m,
            effective_height(stop.profile), roadside_occupancy_.back(), lanes);
        reserved_ids_.insert(stop.id);
    }
    refresh_signals();
    active_restrictions_ = scenario.lane_changes
        ? scenario.lane_changes->restrictions_at(tick_)
        : ActiveRestrictions{};
    return observe();
}

void World::build_projection_tables() {
    proj_spans_.clear();
    proj_segments_.clear();
    proj_seg_ptrs_.clear();
    if (!scenario_) return;
    const auto& segs = scenario_->network.projection_segments();
    proj_segments_.reserve(segs.size() * roadside_segment_stride);
    proj_seg_ptrs_.reserve(segs.size());
    std::size_t next_span = 0;
    for (const auto& info : segs) {
        const Segment* seg = info.segment;
        proj_seg_ptrs_.push_back(seg);
        proj_segments_.push_back(static_cast<double>(next_span));
        proj_segments_.push_back(static_cast<double>(seg->spans.size()));
        proj_segments_.push_back(seg->length);
        proj_segments_.push_back(info.half_width);
        proj_segments_.push_back(3.9);
        proj_segments_.push_back(0.0);
        proj_segments_.push_back(0.0);
        for (const auto& sp : seg->spans) {
            const double planar = std::hypot(sp.direction[0], sp.direction[1]);
            proj_spans_.push_back(sp.start[0]);
            proj_spans_.push_back(sp.start[1]);
            proj_spans_.push_back(sp.start[2]);
            proj_spans_.push_back(sp.direction[0]);
            proj_spans_.push_back(sp.direction[1]);
            proj_spans_.push_back(sp.direction[2]);
            proj_spans_.push_back(planar);
            proj_spans_.push_back(sp.offset);
            proj_spans_.push_back(sp.end);
            ++next_span;
        }
    }
}

void World::project_box(
    const Vec3& pos, double yaw, double length, double width, double height,
    std::vector<ProjectedRoadInterval>& out_occupied,
    std::vector<std::string>& out_lanes) const {
    out_occupied.clear();
    out_lanes.clear();
    if (proj_seg_ptrs_.empty()) return;
    const double box[roadside_box_stride]{
        pos[0], pos[1], std::cos(yaw), std::sin(yaw),
        length * 0.5, width * 0.5, pos[2], pos[2] + height,
    };
    const auto hits = junction::project_roadside_occupancy(
        proj_spans_.data(), proj_segments_.data(), proj_seg_ptrs_.size(), box, 1);
    std::unordered_set<std::string> seen_lanes;
    for (const auto& hit : hits) {
        const Segment* seg = proj_seg_ptrs_[hit.segment];
        out_occupied.push_back(ProjectedRoadInterval{seg->key, hit.from, hit.until, hit.min_lateral, hit.max_lateral});
        if (seg->location.kind == SegmentLocation::Kind::Lane) {
            if (seen_lanes.insert(seg->location.lane_id).second) {
                out_lanes.push_back(seg->location.lane_id);
            }
        }
    }
}

std::vector<RoadsideProjection> World::project_swept_box(
    const Vec3& from_pos, double from_yaw,
    const Vec3& to_pos, double to_yaw,
    double length, double width, double height) const {
    if (proj_seg_ptrs_.empty()) return {};
    const double dx = to_pos[0] - from_pos[0];
    const double dy = to_pos[1] - from_pos[1];
    const double dz = to_pos[2] - from_pos[2];
    const double dist = std::hypot(dx, dy, dz);
    const double dyaw = wrap_angle(to_yaw - from_yaw);
    const std::size_t count = std::min<std::size_t>(32, std::max<std::size_t>({
        1,
        static_cast<std::size_t>(std::ceil(dist / 2.0)),
        static_cast<std::size_t>(std::ceil(std::abs(dyaw) / (kPi / 12.0))),
    }));
    const double half_travel_x = dx / (2.0 * static_cast<double>(count));
    const double half_travel_y = dy / (2.0 * static_cast<double>(count));
    const double half_travel_z = dz / (2.0 * static_cast<double>(count));
    const double rot_radius = std::hypot(length * 0.5, width * 0.5, height);
    const double rot_pad = std::abs(dyaw) / (2.0 * static_cast<double>(count)) * rot_radius;

    std::vector<double> boxes;
    boxes.reserve(count * roadside_box_stride);
    for (std::size_t i = 0; i < count; ++i) {
        const double t = (static_cast<double>(i) + 0.5) / static_cast<double>(count);
        const double x = from_pos[0] + t * dx;
        const double y = from_pos[1] + t * dy;
        const double z = from_pos[2] + t * dz;
        const double yaw = from_yaw + t * dyaw;
        const double ux = std::cos(yaw), uy = std::sin(yaw);
        const double hl = length * 0.5 + std::abs(half_travel_x * ux + half_travel_y * uy) + rot_pad;
        const double hw = width * 0.5 + std::abs(half_travel_y * ux - half_travel_x * uy) + rot_pad;
        const double vpad = std::abs(half_travel_z) + rot_pad;
        boxes.push_back(x);
        boxes.push_back(y);
        boxes.push_back(ux);
        boxes.push_back(uy);
        boxes.push_back(hl);
        boxes.push_back(hw);
        boxes.push_back(z - vpad);
        boxes.push_back(z + height + vpad);
    }
    return junction::project_roadside_occupancy(
        proj_spans_.data(), proj_segments_.data(), proj_seg_ptrs_.size(), boxes.data(), count);
}

std::vector<std::string> World::project_swept_lanes(
    const Vec3& from_pos, double from_yaw,
    const Vec3& to_pos, double to_yaw,
    double length, double width, double height, std::vector<ProjectedRoadInterval>* intervals) const {
    const auto hits = project_swept_box(from_pos, from_yaw, to_pos, to_yaw, length, width, height);
    std::vector<std::string> lanes;
    std::unordered_set<std::string> seen;
    for (const auto& hit : hits) {
        const Segment* seg = proj_seg_ptrs_[hit.segment];
        if (intervals) intervals->push_back({seg->key, hit.from, hit.until, hit.min_lateral, hit.max_lateral});
        if (seg->location.kind == SegmentLocation::Kind::Lane && seen.insert(seg->location.lane_id).second) {
            lanes.push_back(seg->location.lane_id);
        }
    }
    return lanes;
}

void World::refresh_signals(const std::unordered_map<std::string, std::string>* external_overrides) {
    signal_states_ = signals_at(tick_, external_overrides);
}

// The signal states of `tick`: the scenario's plan with faults, fail-safe fallbacks and the external overrides (v0.9 T11: factored out of refresh_signals).
std::unordered_map<std::string, SignalStateSnapshot> World::signals_at(
    int64_t tick, const std::unordered_map<std::string, std::string>* external_overrides) const {
    std::unordered_map<std::string, SignalStateSnapshot> signals;
    if (!scenario_) return signals;
    for (const auto& group : scenario_->signal_groups) {
        if (external_overrides) {
            auto ov_it = external_overrides->find(group.id);
            if (ov_it != external_overrides->end()) {
                signals.emplace(group.id, SignalStateSnapshot{
                    group.id, ov_it->second, true, tick, tick + 1, "external"
                });
                continue;
            }
        }
        auto signal = signal_state_at(*scenario_,group.id,tick);
        for (const auto& fault : scenario_->signal_faults) {
            if (fault.group != group.id || tick < fault.from || tick >= fault.until) continue;
            signal.commanded = signal.state;
            signal.state = fault.state;
            signal.fault_id = fault.id;
            signal.source = "signal_fault";
            signal.has_interval = true;
            signal.tick = fault.from;
            signal.until_tick = fault.until;
            break;
        }
        for (const auto& fallback : scenario_->signal_fallbacks) {
            if (tick < fallback.from || tick >= fallback.until) continue;
            const auto display = fallback.displays.find(group.id);
            if (display == fallback.displays.end()) continue;
            if (signal.commanded.empty()) signal.commanded = signal.state;
            signal.state = display->second;
            signal.fail_safe_id = fallback.id;
            signal.source = "signal_fail_safe";
            signal.has_interval = true;
            signal.tick = fallback.from;
            signal.until_tick = fallback.until;
            break;
        }
        signals.emplace(group.id,std::move(signal));
    }
    return signals;
}

void World::advance_external_pedestrians(const StepActions& actions, int64_t tick, std::vector<WorldEvent>& events) {
    const auto& physics = actions.physics;
    if (actions.pedestrian_incidents.empty() && physics.pedestrians.empty() && physics.cleared_pedestrians.empty()) return;
    const auto find_person = [&](const std::string& id) {
        return std::find_if(physics_actors_.begin(), physics_actors_.end(),
            [&](const auto& actor) { return actor.type == "pedestrian" && actor.id == id; });
    };
    for (const auto& id : physics.cleared_pedestrians) {
        auto person = find_person(id);
        if (person == physics_actors_.end()) throw std::runtime_error("Unknown physics pedestrian: " + id);
        auto& ev = events.emplace_back();
        ev.type = "pedestrian_physics_cleared";
        ev.agent_id = id;
        ev.has_position = true;
        ev.position_m = person->position_m;
        physics_actors_.erase(person);
    }
    const auto move = [&](const ExternalPedestrianInput& row, bool incident) {
        if (!incident && CrashPhysics::ragdolling(crash_, row.id)) return;  // the physics world owns the pose of a ragdoll (V6-01)
        auto person = find_person(row.id);
        const bool fresh = person == physics_actors_.end();
        if (incident && (!fresh || reserved_ids_.count(row.id))) {
            throw std::runtime_error("Duplicate incident pedestrian: " + row.id);
        }
        if (fresh) {
            bool walking = false;
            const auto same = [&](const auto& w) { return w.request && w.request->id == row.id; };
            for (auto& crosswalk : crosswalk_state_) {
                if (same(crosswalk.walker)) {
                    crosswalk.walker = {};
                    walking = true;
                }
                const auto end = std::remove_if(crosswalk.pending.begin(), crosswalk.pending.end(), same);
                walking |= end != crosswalk.pending.end();
                crosswalk.pending.erase(end, crosswalk.pending.end());
            }
            const auto end = std::remove_if(sidewalk_walkers_.begin(), sidewalk_walkers_.end(), same);
            walking |= end != sidewalk_walkers_.end();
            sidewalk_walkers_.erase(end, sidewalk_walkers_.end());
            if (walking) pedestrian_refuge_reservations_.erase(row.id);
            if (!walking && reserved_ids_.count(row.id)) throw std::runtime_error("Duplicate physics pedestrian: " + row.id);
            reserved_ids_.insert(row.id);
            physics_actors_.emplace_back();
            person = std::prev(physics_actors_.end());
            person->id = row.id;
            person->type = "pedestrian";
            person->request_tick = tick;
            person->profile.length_m = 0.5;
            person->profile.width_m = 0.5;
            person->profile.height_m = 1.7;
            person->profile.has_height = true;
            person->mass_kg = 75;
        }
        const bool settled = !row.moving && (fresh || person->moving);
        person->position_m = row.position;
        person->velocity_mps = row.velocity;
        person->yaw_rad = row.yaw;
        person->pitch_rad = row.pitch;
        person->roll_rad = row.roll;
        person->moving = row.moving;
        if (!row.source_vehicle_id.empty()) person->source_vehicle_id = row.source_vehicle_id;
        if (row.bounds) person->body_bounds = row.bounds;
        Vec3 origin = row.position;
        double length = person->profile.length_m, width = person->profile.width_m, height = person->profile.height_m;
        if (person->body_bounds) {
            const auto& [min, max] = *person->body_bounds;
            const double x = (min[0] + max[0]) / 2, y = (min[1] + max[1]) / 2;
            origin[0] += x * std::cos(row.yaw) - y * std::sin(row.yaw);
            origin[1] += x * std::sin(row.yaw) + y * std::cos(row.yaw);
            origin[2] += min[2];
            length = max[0] - min[0];
            width = max[1] - min[1];
            height = max[2] - min[2];
        }
        project_box(origin, row.yaw, length, width, height, person->occupied, person->blocked_lane_ids);
        if (incident || row.moving || settled) {
            auto& ev = events.emplace_back();
            ev.type = incident ? "pedestrian_incident_arrival" : settled ? "pedestrian_physics_settled" : "pedestrian_physics_motion";
            ev.agent_id = row.id;
            ev.has_position = true;
            ev.position_m = row.position;
            ev.blocked_lane_ids = person->blocked_lane_ids;
        }
    };
    for (const auto& row : actions.pedestrian_incidents) move(row, true);
    std::unordered_set<std::string> revised;
    for (const auto& row : physics.pedestrians) {
        if (!revised.insert(row.id).second) throw std::runtime_error("Duplicate pedestrian pose: " + row.id);
        move(row, false);
    }
}

void World::apply_emergency_signals(int64_t tick) {
    for (const auto& phase : emergency_priority_) {
        for (const auto& [group,display] : phase.displays) {
            auto& signal = signal_states_.at(group);
            signal.commanded = signal.state;
            signal.state = display;
            signal.source = "emergency_signal_preemption";
            signal.has_interval = true;
            signal.tick = phase.started;
            signal.until_tick = tick+1;
        }
    }
}

void World::advance_emergency(const StepActions& actions, const std::vector<ArrivalRequest>& incoming,
    int64_t tick, std::vector<WorldEvent>& events) {
    if (!scenario_->emergency_response) {
        if (!actions.emergency_signals.empty()) throw std::runtime_error("Emergency signals require emergency response");
        return;
    }
    const auto& config = *scenario_->emergency_response;
    std::map<std::string, std::string> roles;
    for (const auto& agent : agents_) roles.emplace(agent.id, agent.response_role);
    for (const auto& request : incoming) roles.emplace(request.id, request.response_role);
    for (const auto& request : dynamic_requests_) {
        if (!request.response_role.empty() && !roles.count(request.id)) {
            const auto queue = queues_.find(request.start_lane_id);
            if (queue != queues_.end() &&
                std::find(queue->second.requests.begin(), queue->second.requests.end(), &request) != queue->second.requests.end()) {
                roles.emplace(request.id, request.response_role);
            }
        }
    }
    std::unordered_set<std::string> updated;
    for (const auto& signal : actions.emergency_signals) {
        const auto role = roles.find(signal.agent_id);
        if (role == roles.end() || !emergency_response_role(role->second) || !updated.insert(signal.agent_id).second) {
            throw std::runtime_error("Invalid emergency signal: " + signal.agent_id);
        }
    }
    for (auto it = emergency_signals_.begin(); it != emergency_signals_.end();) {
        if (!roles.count(it->first)) it = emergency_signals_.erase(it);
        else ++it;
    }
    for (const auto& signal : actions.emergency_signals) {
        const auto old = emergency_signals_.find(signal.agent_id);
        if (old == emergency_signals_.end() || old->second.active != signal.active ||
            old->second.siren != signal.siren || old->second.lights != signal.lights) {
            auto& event = events.emplace_back();
            event.type = "emergency_signal_changed";
            event.emergency_signal = signal;
        }
        emergency_signals_[signal.agent_id] = signal;
    }
    decltype(emergency_warnings_) warnings;
    for (const auto& source : agents_) {
        const auto signal = emergency_signals_.find(source.id);
        if (signal == emergency_signals_.end() || !signal->second.active) continue;
        const auto source_pose = pose_at(source.route, source.position, source.speed, false);
        for (const auto& driver : agents_) {
            const auto own = emergency_signals_.find(driver.id);
            if (driver.id == source.id || (own != emergency_signals_.end() && own->second.active)) continue;
            const auto settings = config.drivers.find(driver.id);
            const auto& profile = settings == config.drivers.end() ? config.fallback : settings->second;
            const auto pose = pose_at(driver.route, driver.position, driver.speed, false);
            const double dx = source_pose.position_m[0] - pose.position_m[0];
            const double dy = source_pose.position_m[1] - pose.position_m[1];
            const double dz = source_pose.position_m[2] - pose.position_m[2];
            const double distance = std::hypot(dx, dy, dz);
            const bool heard = signal->second.siren && profile.hearing && config.auditory_range > 0 &&
                distance <= config.auditory_range && std::abs(dz) <= 2;
            const bool seen = signal->second.lights && profile.vision && config.visual_range > 0 &&
                distance <= config.visual_range && dx * std::cos(pose.yaw_rad) + dy * std::sin(pose.yaw_rad) >= 0;
            if (!heard && !seen) continue;
            const auto key = std::make_pair(driver.id, source.id);
            const auto old = emergency_warnings_.find(key);
            const int64_t noticed = old == emergency_warnings_.end() ? tick : old->second.noticed_tick;
            const bool ready = profile.complies && signal->second.siren && tick - noticed >= profile.reaction_ticks;
            warnings.emplace(key, Warning{noticed, ready});
            const auto emit = [&](const char* kind) {
                auto& ev = events.emplace_back();
                ev.type = kind;
                ev.agent_id = driver.id;
                ev.emergency_agent_id = source.id;
                ev.noticed_tick = noticed;
                ev.ready_tick = profile.complies ? noticed + profile.reaction_ticks : -1;
                ev.heard = heard;
                ev.seen = seen;
                ev.complies = profile.complies;
            };
            if (old == emergency_warnings_.end()) emit("emergency_warning_noticed");
            if (ready && (old == emergency_warnings_.end() || !old->second.ready)) emit("emergency_driver_ready");
        }
    }
    for (const auto& [key, warning] : emergency_warnings_) {
        if (warnings.count(key)) continue;
        auto& ev = events.emplace_back();
        ev.type = "emergency_warning_cleared";
        ev.agent_id = key.first;
        ev.emergency_agent_id = key.second;
    }
    emergency_warnings_ = std::move(warnings);
}

void World::queue_arrival(const ArrivalRequest& request, std::vector<WorldEvent>& events) {
    if (!scenario_->crash_physics.front_planforms.empty()) {
        scenario_->crash_physics.front_planform(request.id, request.type, request.profile.length_m, request.profile.width_m,
            effective_height(request.profile));
    }
    auto it = queues_.find(request.start_lane_id);
    if (it == queues_.end()) {
        queue_order_.push_back(request.start_lane_id);
        it = queues_.emplace(request.start_lane_id, ArrivalQueue{}).first;
    }
    it->second.requests.push_back(&request);
    pending_[request.type]++;

    WorldEvent ev;
    ev.type = "arrival_requested";
    ev.agent_id = request.id;
    ev.agent_type = request.type;
    events.push_back(std::move(ev));
}

const std::string* World::body_variant(const std::string& id) const {
    for (const auto* given : {&scenario_->body_variants, &external_variants_}) {
        if (const auto at = given->find(id); at != given->end()) return &at->second;
    }
    return nullptr;
}

ArrivalRequest World::prepare_external_arrival(const ExternalArrivalInput& in, int64_t tick) const {
    if (in.id.empty() || reserved_ids_.count(in.id) > 0) {
        throw std::runtime_error("Duplicate external arrival ID: " + in.id);
    }
    if (in.has_tick && in.tick != tick) {
        throw std::runtime_error("External arrival " + in.id + " must use the next tick");
    }
    const VehicleProfile* base_profile = find_corridor_profile(in.type);
    if (!base_profile) {
        throw std::runtime_error("Unsupported corridor vehicle type: " + in.type);
    }
    ArrivalRequest req;
    req.id = in.id;
    req.type = in.type;
    req.tick = in.has_original_request_tick ? in.original_request_tick : tick;
    req.start_lane_id = in.start_lane_id;
    req.end_lane_id = in.end_lane_id;
    req.cruise_mps = in.desired_mps;
    req.profile = *base_profile;
    const bool listed = scenario_->vehicle_variants.apply(in.variant, req.profile, "external arrival " + in.id);
    if (scenario_->behaviour_set) scenario_->behaviour_set->apply(req.profile, req.id, req.type, scenario_->dt);  // v0.9 T10
    req.boundary_external = scenario_->synchronous_boundary;
    req.response_role = in.response_role;
    req.response_to = in.response_to;
    if ((!req.response_role.empty() && !valid_response_role(req.response_role)) ||
        (req.response_role.empty() && !req.response_to.empty())) {
        throw std::runtime_error("Invalid response vehicle assignment: " + in.id);
    }
    if (in.has_length) {
        if (!std::isfinite(in.length_m) || in.length_m <= 0.0) {
            throw std::runtime_error("Invalid external vehicle dimensions: " + in.id);
        }
        // A listed model says itself whether it is long; otherwise longer than the class is long.
        if (!listed) req.profile.long_vehicle = req.profile.long_vehicle || in.length_m > req.profile.length_m;
        req.profile.length_m = in.length_m;
    }
    if (in.has_width) {
        if (!std::isfinite(in.width_m) || in.width_m <= 0.0) {
            throw std::runtime_error("Invalid external vehicle dimensions: " + in.id);
        }
        req.profile.width_m = in.width_m;
    }
    if (in.has_height) {
        if (!std::isfinite(in.height_m) || in.height_m <= 0.0) {
            throw std::runtime_error("Invalid external vehicle dimensions: " + in.id);
        }
        req.profile.has_height = true;
        req.profile.height_m = in.height_m;
    }
    if (!std::isfinite(req.cruise_mps) || req.cruise_mps <= 0.0) {
        throw std::runtime_error("Invalid external arrival speed: " + in.id);
    }
    if (!in.missed_exit_end_lane_id.empty()) {
        req.missed_exit_destination = in.missed_exit_end_lane_id;
    }
    req.has_entry_front = in.has_entry_front;
    req.entry_front_m = in.entry_front_s_m;
    req.entry_speed_mps = in.entry_speed_mps;
    if (req.entry_speed_mps < 0.0 || req.entry_speed_mps > req.cruise_mps) {
        throw std::runtime_error("Invalid entry speed for " + req.id);
    }

    apply_desired_speed_factor(req);  // v0.9 T12 (D32)
    resolve_arrival_route(*scenario_, req, in.route_lane_ids);
    req.explicit_route = !in.route_lane_ids.empty();
    if (req.has_entry_front) {
        if (!std::isfinite(req.entry_front_m) || req.entry_front_m < req.profile.length_m ||
            req.entry_front_m > req.route.parts.front().segment->length) {
            throw std::runtime_error("Invalid entry front position for " + req.id);
        }
    }
    if (in.red_entry) {
        const auto& window = *in.red_entry;
        const auto permit = scenario_->permit_by_movement.find(window.movement);
        if (window.tick < 0 || window.until <= window.tick || permit == scenario_->permit_by_movement.end() ||
            scenario_->permits[permit->second].signal_group_id.empty() ||
            std::none_of(req.route.transitions.begin(),req.route.transitions.end(),
                [&](const auto& tr){ return tr.movement_id == window.movement; })) {
            throw std::runtime_error("Invalid external red-entry window: " + req.id);
        }
        req.red_entry = window;
    }
    resolve_transit_stops(*scenario_,req,in.transit_stops);
    return req;
}

namespace {

bool supports_flow_checkpoint(const Scenario& scenario) {
    return scenario.external_flow && !scenario.synchronous_boundary && scenario.requests.empty() &&
        scenario.permits.empty() && scenario.pedestrians.empty() && scenario.roadside_stops.empty() &&
        scenario.parking_facilities.empty() && scenario.lane_filtering.empty() && scenario.emergency_passages.empty() &&
        !scenario.emergency_response && !scenario.perception.sensors_configured && !scenario.perception.visibility_configured &&
        scenario.destination_groups.empty() && (!scenario.lane_changes || scenario.lane_changes->empty()) &&
        (!scenario.merge_guard || scenario.merge_guard->empty()) && !scenario.congestion_routing;
}

}  // namespace

FlowCheckpoint World::checkpoint_flow() const {
    if (!scenario_ || !supports_flow_checkpoint(*scenario_) || !physics_actors_.empty() || !physics_objects_.empty() ||
        !road_incidents_.empty() || !surface_patches_.empty() || !open_contacts_.empty()) throw std::runtime_error("World cannot checkpoint corridor flow");
    FlowCheckpoint flow;
    flow.tick = tick_;
    for (const auto& agent : agents_) {
        const auto& part = route_part_at(agent.route,agent.position);
        if (part.segment->location.lane_id.empty() || agent.failure || agent.has_lane_change ||
            agent.transit_index < agent.transit_stops.size()) throw std::runtime_error("Vehicle cannot checkpoint: " + agent.id);
        auto& row = flow.active.emplace_back();
        row.request.id = agent.id;
        row.request.type = agent.type;
        if (const auto* variant = body_variant(agent.id)) row.request.variant = *variant;
        row.request.tick = agent.request_tick;
        row.request.start_lane_id = agent.route.lane_ids.front();
        row.request.end_lane_id = agent.route.lane_ids.back();
        row.request.route_lane_ids = agent.route.lane_ids;
        row.request.desired_mps = agent.cruise_mps;
        row.request.has_length = row.request.has_width = true;
        row.request.length_m = agent.profile.length_m;
        row.request.width_m = agent.profile.width_m;
        row.request.has_height = agent.profile.has_height;
        row.request.height_m = agent.profile.height_m;
        row.request.response_role = agent.response_role;
        row.request.response_to = agent.response_to;
        row.lane = part.segment->location.lane_id;
        row.station = agent.position-part.offset;
        row.speed = agent.speed;
        row.wait = agent.wait;
    }
    for (const auto& lane : queue_order_) {
        const auto& queue = queues_.at(lane);
        for (std::size_t i = queue.head; i < queue.requests.size(); ++i) {
            const auto& request = *queue.requests[i];
            auto& row = flow.pending.emplace_back();
            row.id = request.id;
            row.type = request.type;
            if (const auto* variant = body_variant(request.id)) row.variant = *variant;
            row.tick = request.tick;
            row.start_lane_id = request.start_lane_id;
            row.end_lane_id = request.end_lane_id;
            row.route_lane_ids = request.route.lane_ids;
            row.desired_mps = request.cruise_mps;
            row.has_entry_front = request.has_entry_front;
            row.entry_front_s_m = request.entry_front_m;
            row.entry_speed_mps = request.entry_speed_mps;
            row.has_length = row.has_width = true;
            row.length_m = request.profile.length_m;
            row.width_m = request.profile.width_m;
            row.has_height = request.profile.has_height;
            row.height_m = request.profile.height_m;
            row.response_role = request.response_role;
            row.response_to = request.response_to;
        }
    }
    return flow;
}

Observation World::restore_flow(const Scenario& scenario,const FlowCheckpoint& flow) {
    if (!supports_flow_checkpoint(scenario) || flow.tick < 0 || flow.tick > scenario.duration_ticks) {
        throw std::runtime_error("Invalid corridor flow restore scenario or tick");
    }
    World restored;
    restored.reset(scenario);
    restored.tick_ = flow.tick;
    restored.refresh_signals();
    for (const auto& closure : scenario.lane_closures) {
        if (closure.tick <= flow.tick && flow.tick < closure.until_tick) restored.closed_lane_ids_.push_back(closure.lane);
    }
    std::sort(restored.closed_lane_ids_.begin(),restored.closed_lane_ids_.end());
    restored.closed_lane_ids_.erase(std::unique(restored.closed_lane_ids_.begin(),restored.closed_lane_ids_.end()),
        restored.closed_lane_ids_.end());
    const auto prepare = [&](ExternalArrivalInput row) {
        if (row.id.empty() || restored.reserved_ids_.count(row.id) || row.tick < 1 || row.tick > flow.tick) {
            throw std::runtime_error("Invalid corridor flow request: " + row.id);
        }
        row.has_tick = false;
        row.original_request_tick = row.tick;
        row.has_original_request_tick = true;
        auto request = restored.prepare_external_arrival(row,flow.tick);
        restored.reserved_ids_.insert(request.id);
        if (!row.variant.empty()) restored.external_variants_[row.id] = row.variant;
        return request;
    };
    std::vector<ObbBox> occupied;
    for (const auto& row : flow.active) {
        auto request = prepare(row.request);
        auto part = std::find_if(request.route.parts.begin(),request.route.parts.end(),
            [&](const auto& component){ return component.segment->location.lane_id == row.lane; });
        if (part == request.route.parts.end() && row.request.route_lane_ids.empty()) {
            const auto prefix = scenario.network.find_route(request.start_lane_id,row.lane,request.type);
            if (prefix) {
                std::vector<std::string> lanes(prefix->begin(),std::prev(prefix->end()));
                const std::unordered_set<std::string> excluded(lanes.begin(),lanes.end());
                if (auto tail = scenario.network.find_route(row.lane,request.end_lane_id,request.type,&excluded,lanes)) {
                    lanes.insert(lanes.end(),tail->begin(),tail->end());
                    request.route = scenario.network.build_route(lanes);
                    part = std::find_if(request.route.parts.begin(),request.route.parts.end(),
                        [&](const auto& component){ return component.segment->location.lane_id == row.lane; });
                }
            }
        }
        if (part == request.route.parts.end() || !std::isfinite(row.station) || row.station < 0 ||
            row.station >= part->segment->length || !std::isfinite(row.speed) || row.speed < 0 || row.speed > request.cruise_mps) {
            throw std::runtime_error("Invalid restored flow pose: " + request.id);
        }
        Agent agent;
        agent.id = request.id;
        agent.type = request.type;
        agent.request_tick = request.tick;
        agent.profile = request.profile;
        agent.cruise_mps = request.cruise_mps;
        agent.position = part->offset+row.station;
        agent.speed = row.speed;
        agent.wait = row.wait;
        agent.destination = request.end_lane_id;
        agent.route = std::move(request.route);
        agent.response_role = request.response_role;
        agent.response_to = request.response_to;
        const double half = agent.profile.length_m/2;
        if (agent.position < half-kTolerance || agent.position+half > agent.route.length+kTolerance) {
            throw std::runtime_error("Invalid restored flow footprint: " + agent.id);
        }
        const auto pose = compute_agent_pose(agent);
        const ObbBox box{pose.position_m[0],pose.position_m[1],pose.position_m[2],pose.yaw_rad,
            agent.profile.length_m,agent.profile.width_m,effective_height(agent.profile)};
        for (const auto& other : occupied) {
            const auto overlap = check_obb_overlap(box,other);
            if (overlap.hit && overlap.depth > kTolerance) throw std::runtime_error("Overlapping restored flow: " + agent.id);
        }
        occupied.push_back(box);
        restored.agents_.push_back(std::move(agent));
    }
    std::vector<WorldEvent> ignored;
    for (const auto& row : flow.pending) {
        restored.dynamic_requests_.push_back(prepare(row));
        restored.queue_arrival(restored.dynamic_requests_.back(),ignored);
    }
    *this = std::move(restored);
    return observe();
}

World World::fork() const {
    World copy = *this;
    // Arrival queues reference immutable scenario requests and this world's
    // owned external requests. Rebind only the latter to the copied deque.
    std::unordered_map<const ArrivalRequest*, const ArrivalRequest*> requests;
    for (std::size_t i = 0; i < dynamic_requests_.size(); ++i) {
        requests.emplace(&dynamic_requests_[i], &copy.dynamic_requests_[i]);
    }
    for (auto& [lane, queue] : copy.queues_) {
        for (auto*& request : queue.requests) {
            if (const auto it = requests.find(request); it != requests.end()) request = it->second;
        }
    }
    return copy;
}

World World::fork_for_lookahead() const {
    World copy = fork();
    copy.replay_merge_plan_ = true;
    return copy;
}

bool World::merge_held_rest(const MergeArbitrationZone& zone, const StepActions& actions) const {
    // Audit the whole fork as the dependency closure. Only time-independent
    // road state and stable external zero-speed levels can certify rest.
    if (scenario_->synchronous_boundary || scenario_->has_weather || !scenario_->signal_groups.empty() ||
        !scenario_->single_lanes.empty() || !scenario_->crosswalks.empty() || !scenario_->pedestrians.empty() ||
        !scenario_->waiting_areas.empty() || !scenario_->lane_closures.empty() || !scenario_->lane_filtering.empty() ||
        !scenario_->junctions.empty() || !scenario_->roadside_stops.empty() ||
        (scenario_->lane_changes && !scenario_->lane_changes->empty()) ||
        !physics_actors_.empty() || !physics_objects_.empty() || !road_incidents_.empty() ||
        cursor_ != scenario_->requests.size() || !actions.arrivals.empty() ||
        !actions.accelerations.empty() || !actions.target_speeds.empty()) return false;
    if (std::any_of(pending_.begin(), pending_.end(), [](const auto& item) { return item.second != 0; })) return false;
    for (const auto& agent : agents_) {
        const auto level = actions.speed_caps.find(agent.id);
        if (agent.speed > 1e-6 || level == actions.speed_caps.end() || level->second != 0) return false;
        const double half = agent.profile.length_m / 2;
        for (const auto& part : agent.route.parts) {
            const auto line = zone.safe_lines.find(part.segment->location.lane_id);
            if (line != zone.safe_lines.end() && agent.position + half >= part.offset &&
                agent.position - half < part.end && agent.position + half > part.offset + line->second + kTolerance) {
                return false;
            }
        }
    }
    return !agents_.empty();
}

MergeArbiter::Verification World::verify_merge_plan(const MergeArbitrationZone& config,
    const MergeArbiter::Locks& locks, const StepActions& actions, int& budget, bool revalidate) const {
    using Endpoint = MergeArbiter::Endpoint;
    if (budget <= 0 || actions.physics.present) return {};
    World shadow = fork_for_lookahead();
    shadow.merge_arbiter_.install(config.zone.target_lane_id, locks, {Endpoint::Clear, 0});
    StepActions levels = actions;
    levels.controls.clear();  // v0.8: the main step already applied them
    levels.arrivals.clear();
    levels.lane_change_requests.clear();
    levels.lateral_targets.clear();
    const auto rejected = [&](const StepResult& frame, const World& after, bool probe) {
        for (const auto& [pair, open] : after.open_contacts_) {  // record_only writes an encounter once; a plan still may not hold it
            if (open.last == after.tick_ - 1 && (probe || locks.count(pair[0]) != 0 || locks.count(pair[1]) != 0)) return true;
        }
        for (const auto& event : frame.events) {
            const bool overrun = !event.overrun_source.empty();
            if (probe && (event.is_contact || overrun || event.type == "tolerated_touch")) return true;
            if (overrun && event.overrun_physical && !event.overrun_exogenous && locks.count(event.agent_id) != 0) return true;
            if ((event.is_contact || event.type == "tolerated_touch") &&
                std::any_of(event.agent_ids.begin(), event.agent_ids.end(),
                    [&](const auto& id) { return locks.count(id) != 0; })) return true;
        }
        return false;
    };
    const auto cleared = [&](const Agent& agent) {
        for (const auto& part : agent.route.parts) {
            if (part.segment->location.lane_id == config.zone.target_lane_id) {
                return agent.position - agent.profile.length_m / 2 >= part.offset + agent.profile.gap_m - kTolerance;
            }
        }
        return true;
    };
    const auto fixed_point = [&] {
        if (budget <= 0 || shadow.done() || !shadow.merge_held_rest(config, levels)) return false;
        World probe = shadow.fork();
        if (levels.has_target_tick) levels.target_tick = probe.tick_ + 1;
        --budget;
        const auto frame = probe.step(levels);
        if (rejected(frame, probe, true) || !frame.events.empty() || probe.agents_.size() != shadow.agents_.size() ||
            !probe.merge_arbiter_.same_locks(shadow.merge_arbiter_)) return false;
        for (std::size_t i = 0; i < probe.agents_.size(); ++i) {
            const auto state = [](const Agent& a) {
                return std::tie(a.id, a.position, a.speed, a.wait, a.longitudinal_started, a.boundary_held,
                    a.stopped_movement, a.stopped_ticks, a.first_stop_tick, a.overrun_constraint, a.infeasible_constraint);
            };
            if (state(probe.agents_[i]) != state(shadow.agents_[i])) return false;
        }
        return true;
    };
    if (revalidate) return fixed_point() ? MergeArbiter::Verification{Endpoint::HeldRest, tick_} : MergeArbiter::Verification{};

    const int64_t horizon = static_cast<int64_t>(std::ceil(30 / scenario_->dt));
    for (int64_t k = 0; k <= horizon; ++k) {
        if (std::none_of(shadow.agents_.begin(), shadow.agents_.end(),
            [&](const auto& agent) { return locks.count(agent.id) != 0 && !cleared(agent); })) {
            return {Endpoint::Clear, shadow.tick_};
        }
        if ((k > 0 || actions.arrivals.empty()) && fixed_point()) return {Endpoint::HeldRest, shadow.tick_};
        if (k == horizon || budget <= 0 || shadow.done()) break;
        if (levels.has_target_tick) levels.target_tick = shadow.tick_ + 1;
        --budget;
        const auto frame = shadow.step(k == 0 ? actions : levels);
        if (rejected(frame, shadow, false)) break;
        if (std::any_of(shadow.merge_arbiter_.members().begin(), shadow.merge_arbiter_.members().end(),
            [&](const auto& id) { return locks.count(id) == 0 && std::any_of(shadow.agents_.begin(), shadow.agents_.end(),
                [&](const auto& agent) { return agent.id == id && !cleared(agent); }); })) break;
    }
    return {};
}

// W-01: remove traffic agents by id, no vehicle behaviour changes. The ids stay in reserved_ids_ (never reused). Lane occupancy, merge
// ownership and the arbitration locks are rebuilt each step from agents_, so removing the row frees them; only the cached plan is dropped.
void World::retire(const std::vector<std::string>& ids, std::vector<WorldEvent>& events) {
    std::unordered_set<std::string> active;
    for (const auto& agent : agents_) active.insert(agent.id);
    std::unordered_set<std::string> physics;
    for (const auto& actor : physics_actors_) physics.insert(actor.id);
    const auto errors = validate_retire(ids, [&](const std::string& id) { return active.count(id) > 0; },
        [&](const std::string& id) { return physics.count(id) > 0; });
    if (!errors.empty()) throw std::runtime_error(errors.front());
    const std::unordered_set<std::string> gone(ids.begin(), ids.end());
    for (const auto& id : ids) {
        const auto found = std::find_if(agents_.begin(), agents_.end(), [&](const Agent& a) { return a.id == id; });
        const auto pose = compute_agent_pose(*found);
        auto& event = events.emplace_back();
        event.type = "retire";
        event.agent_id = id;
        event.lane_id = pose.location.lane_id;
        event.has_s_m = !event.lane_id.empty();
        event.s_m = pose.s_m;
    }
    agents_.erase(std::remove_if(agents_.begin(), agents_.end(), [&](const Agent& a) { return gone.count(a.id) > 0; }), agents_.end());
    merge_arbiter_.invalidate();
}

StepResult World::step() {
    return step(StepActions{});
}

StepResult World::step(const StepActions& actions_in) {
    // Controls addressed to agents that are no longer under traffic control (crashed into physics,
    // despawned, or not yet spawned) are dropped with an action_ignored event instead of aborting.
    StepActions actions = actions_in;
    std::vector<std::pair<std::string, std::string>> ignored_controls;
    if (!scenario_ || tick_ >= scenario_->duration_ticks) {
        throw std::runtime_error("Call reset before stepping the corridor");
    }

    DrivenReport::gate(*this, actions);  // closed_loop.interaction.lateral, or the car of --driven alone
    for (const auto& [id, target] : actions.lateral_targets) {
        if (!std::isfinite(target)) throw std::runtime_error("Invalid lateral target for " + id);
    }

    const int64_t next_tick = tick_ + 1;
    const double dt = scenario_->dt;
    const double inf = std::numeric_limits<double>::infinity();
    const double absent = std::numeric_limits<double>::quiet_NaN();

    if (actions.has_target_tick && actions.target_tick != next_tick) {
        throw std::runtime_error("Expected synchronous boundary target_tick " + std::to_string(next_tick));
    }
    if (scenario_->synchronous_boundary && !actions.has_target_tick) {
        throw std::runtime_error("Expected synchronous boundary target_tick " + std::to_string(next_tick));
    }
    if (actions.has_receiving_slots && actions.has_receiving_groups) {
        throw std::runtime_error("Use either receiving slots or receiving groups");
    }
    if (actions.has_receiving_slots && actions.receiving_slots < 0) {
        throw std::runtime_error("Invalid receiving slots");
    }

    std::vector<WorldEvent> arbitration_events;
    if (!actions.controls.empty()) {  // v0.8: applied once, here; lookahead forks must never see them (they share the Scenario)
        LiveControls::apply(*this, next_tick, actions.controls, arbitration_events);
        actions.controls.clear();
    }
    if (!actions.retire.empty()) {  // W-01
        if (!scenario_->long_run.retire) throw std::runtime_error("retire: closed_loop.long_run.retire is off");
        retire(actions.retire, arbitration_events);
    }
    std::unordered_map<std::string, double> arbiter_caps;
    if (scenario_->use_merge_arbitration) {
        if (!replay_merge_plan_ && (merge_speed_levels_ != actions.speed_caps || !actions.arrivals.empty() ||
            !actions.accelerations.empty() || !actions.target_speeds.empty() || !actions.lane_change_requests.empty() ||
            !actions.lateral_targets.empty() || !actions.signals.empty() || actions.physics.present || actions.has_receiving_slots || actions.has_receiving_groups)) {
            merge_arbiter_.invalidate();
        }
        merge_speed_levels_ = actions.speed_caps;
        int budget = 2400;
        MergeArbiter::Verify verify;
        if (!replay_merge_plan_) {
            verify = [&](const auto& zone, const auto& locks, bool revalidate) {
                const auto result = verify_merge_plan(zone, locks, actions, budget, revalidate);
                if (!revalidate && result.endpoint != MergeArbiter::Endpoint::Unknown) {
                    WorldEvent event;
                    event.type = "merge_arbitration_plan";
                    event.lane_id = zone.zone.target_lane_id;
                    event.reason = result.endpoint == MergeArbiter::Endpoint::Clear ? "clear" : "held_rest";
                    arbitration_events.push_back(std::move(event));
                }
                return result;
            };
        }
        arbiter_caps = merge_arbiter_.caps(scenario_->arbitrated_zones, agents_, dt, tick_, verify);
    }

    // Validate external signals if synchronous boundary specifies external_signal_group_ids
    if (scenario_->synchronous_boundary && !scenario_->external_signal_group_ids.empty()) {
        if (actions.signals.size() != scenario_->external_signal_group_ids.size()) {
            throw std::runtime_error("Expected one valid state for each external signal group");
        }
        for (const auto& gid : scenario_->external_signal_group_ids) {
            auto it = actions.signals.find(gid);
            if (it == actions.signals.end()) {
                throw std::runtime_error("Expected one valid state for each external signal group");
            }
            const std::string& st = it->second;
            if (st != "red" && st != "red_yellow" && st != "yellow" && st != "green" && st != "unknown") {
                throw std::runtime_error("Expected one valid state for each external signal group");
            }
        }
    } else if (!actions.signals.empty()) {
        std::unordered_set<std::string> known_groups;
        for (const auto& g : scenario_->signal_groups) known_groups.insert(g.id);
        for (const auto& [gid, st] : actions.signals) {
            if (known_groups.count(gid) == 0 ||
                (st != "red" && st != "red_yellow" && st != "yellow" && st != "green" && st != "unknown")) {
                throw std::runtime_error("Invalid external signal override: " + gid);
            }
        }
    }

    // Validate receiving_groups
    std::vector<int64_t> receiving_slot_pool;
    std::unordered_map<std::string, std::size_t> receiving_key_by_agent;
    const bool has_receiving = actions.has_receiving_slots || actions.has_receiving_groups;
    if (has_receiving) {
        constexpr int64_t kMaxSafeSlots = 9007199254740991LL;
        receiving_slot_pool.push_back(actions.has_receiving_slots ? actions.receiving_slots : kMaxSafeSlots);
        receiving_slot_pool.push_back(0);
        if (actions.has_receiving_groups) {
            std::unordered_set<std::string> seen_groups;
            for (const auto& grp : actions.receiving_groups) {
                if (grp.id.empty() || !seen_groups.insert(grp.id).second || grp.slots < 0 || grp.agent_ids.empty()) {
                    throw std::runtime_error("Invalid or duplicate receiving group");
                }
                const std::size_t idx = receiving_slot_pool.size();
                receiving_slot_pool.push_back(grp.slots);
                for (const auto& aid : grp.agent_ids) {
                    if (aid.empty() || !receiving_key_by_agent.emplace(aid, idx).second) {
                        throw std::runtime_error("Invalid or duplicate receiving group agent");
                    }
                }
            }
        }
    }

    // Prepare external arrivals
    std::vector<ArrivalRequest> incoming_requests;
    std::unordered_set<std::string> incoming_ids;
    if (!actions.arrivals.empty()) {
        if (!scenario_->external_flow && !scenario_->synchronous_boundary) {
            throw std::runtime_error("External arrivals require external_flow or synchronous boundary");
        }
        incoming_requests.reserve(actions.arrivals.size());
        for (const auto& in : actions.arrivals) {
            if (!incoming_ids.insert(in.id).second) {
                throw std::runtime_error("Duplicate external arrival ID: " + in.id);
            }
            incoming_requests.push_back(prepare_external_arrival(in, next_tick));
        }
        for (const auto& id : incoming_ids) {
            reserved_ids_.insert(id);
        }
        for (const auto& in : actions.arrivals) if (!in.variant.empty()) external_variants_[in.id] = in.variant;
    }

    // Index active agents
    std::unordered_map<std::string, std::size_t> active_index_by_id;
    active_index_by_id.reserve(agents_.size());
    for (std::size_t i = 0; i < agents_.size(); ++i) {
        active_index_by_id.emplace(agents_[i].id, i);
    }

    {
        auto drop_inactive = [&](auto& controls, const char* kind) {
            for (auto it = controls.begin(); it != controls.end();) {
                if (active_index_by_id.count(it->first) == 0) {
                    ignored_controls.emplace_back(it->first, kind);
                    it = controls.erase(it);
                } else {
                    ++it;
                }
            }
        };
        drop_inactive(actions.speed_caps, "speed_cap");
        drop_inactive(actions.accelerations, "acceleration");
        drop_inactive(actions.target_speeds, "target_speed");
        drop_inactive(actions.lane_change_requests, "lane_change_request");
        drop_inactive(actions.lateral_targets, "lateral_target");
    }
    for (const auto& [id, cap] : actions.speed_caps) {
        if (active_index_by_id.count(id) == 0 || !std::isfinite(cap) || cap < 0.0) {
            throw std::runtime_error("Speed cap requires an active traffic vehicle: " + id);
        }
    }
    for (const auto& [id, acc] : actions.accelerations) {
        if (active_index_by_id.count(id) == 0 || !std::isfinite(acc)) {
            throw std::runtime_error("Acceleration control requires an active traffic vehicle: " + id);
        }
        if (actions.target_speeds.count(id) > 0 || actions.speed_caps.count(id) > 0) {
            throw std::runtime_error("Conflicting longitudinal controls for agent: " + id);
        }
    }
    for (const auto& [id, spd] : actions.target_speeds) {
        if (active_index_by_id.count(id) == 0 || !std::isfinite(spd) || spd < 0.0) {
            throw std::runtime_error("Target speed requires an active traffic vehicle: " + id);
        }
        if (actions.speed_caps.count(id) > 0) {
            throw std::runtime_error("Conflicting longitudinal controls for agent: " + id);
        }
    }
    for (const auto& [id, _zone] : actions.lane_change_requests) {
        if (active_index_by_id.count(id) == 0) {
            throw std::runtime_error("Lane-change request requires an active vehicle without a conflicting fault command: " + id);
        }
    }

    std::vector<WorldEvent> events = std::move(arbitration_events);
    advance_emergency(actions, incoming_requests, next_tick, events);
    if (!actions.physics.surface_patches.empty() || !actions.physics.cleared_surface_patches.empty()) {
        auto patches = surface_patches_;
        std::unordered_set<std::string> seen;
        const auto emit = [&](const char* type, const SurfacePatch& patch) {
            auto& event = events.emplace_back();
            event.type = type;
            event.surface_patch = patch;
        };
        for (const auto& patch : actions.physics.surface_patches) {
            if (!seen.insert(patch.id).second) throw std::runtime_error("Duplicate surface patch: " + patch.id);
            patches[patch.id] = patch;
            emit("surface_patch_started",patch);
        }
        for (const auto& id : actions.physics.cleared_surface_patches) {
            const auto found = patches.find(id);
            if (!seen.insert(id).second || found == patches.end()) throw std::runtime_error("Unknown surface patch: " + id);
            emit("surface_patch_cleared",found->second);
            patches.erase(found);
        }
        surface_patches_ = std::move(patches);
    }
    if (!surface_patches_.empty() || !actions.physics.cleared_surface_patches.empty()) {
        for (auto& agent : agents_) {
            const auto point = compute_agent_pose(agent).position_m;
            agent.surface_grip = 1;
            for (const auto& [id,patch] : surface_patches_) {
                bool inside = true;
                for (int axis = 0; axis < 3; ++axis) {
                    inside &= point[axis] >= patch.min[axis] && point[axis] <= patch.max[axis];
                }
                if (inside) agent.surface_grip = std::min(agent.surface_grip,patch.grip);
            }
        }
    }
    if (!actions.physics.road_incidents.empty() || !actions.physics.cleared_road_incidents.empty()) {
        auto next = road_incidents_;
        std::unordered_set<std::string> seen;
        for (const auto& incident : actions.physics.road_incidents) {
            static const std::unordered_set<std::string> kinds{
                "bridge_failure", "surface_failure", "obstruction", "landslide", "slope_movement", "rockfall", "debris_flow"};
            if (!seen.insert(incident.id).second || !kinds.count(incident.kind) || incident.lanes.empty() ||
                (incident.effect != "closed" && incident.effect != "reported" && incident.effect != "restricted") ||
                (incident.effect == "restricted" && incident.speed_limit <= 0)) {
                throw std::runtime_error("Invalid road incident: " + incident.id);
            }
            std::unordered_set<std::string> lanes;
            for (const auto& lane : incident.lanes) {
                if (!scenario_->network.has_lane(lane) || !lanes.insert(lane).second) {
                    throw std::runtime_error("Invalid road incident lane: " + lane);
                }
            }
            std::unordered_set<std::string> ranged;
            for (const auto& range : incident.ranges) {
                if (!lanes.count(range.lane) || !ranged.insert(range.lane).second || range.from < 0 ||
                    range.until <= range.from || range.until > scenario_->network.lane_length(range.lane)) {
                    throw std::runtime_error("Invalid road incident range: " + incident.id);
                }
            }
            WorldEvent ev;
            ev.type = "road_incident_applied";
            ev.road_incident = incident;
            ev.incident_updated = next.count(incident.id) > 0;
            events.push_back(std::move(ev));
            next.insert_or_assign(incident.id, incident);
        }
        for (const auto& id : actions.physics.cleared_road_incidents) {
            const auto it = next.find(id);
            if (it == next.end() || !seen.insert(id).second) throw std::runtime_error("Invalid road incident clearance: " + id);
            WorldEvent ev;
            ev.type = "road_incident_cleared";
            ev.road_incident = it->second;
            events.push_back(std::move(ev));
            next.erase(it);
        }
        road_incidents_ = std::move(next);
    }

    for (const auto& [id, kind] : ignored_controls) {
        WorldEvent ev;
        ev.type = "action_ignored";
        ev.agent_id = id;
        ev.reason = std::string(kind) + ": agent is not under traffic control";
        events.push_back(std::move(ev));
    }
    advance_external_pedestrians(actions, next_tick, events);
    std::unordered_set<std::string> returned_ids;
    std::vector<BoundaryRemovedEntry> boundary_removed;
    const auto leave_road = [&](const PhysicsActor& pa, const char* why, const char* reason) {
        WorldEvent ev1;
        ev1.type = "vehicle_cleared";
        ev1.agent_id = pa.id;
        ev1.has_position = true;
        ev1.position_m = pa.position_m;
        ev1.blocked_lane_ids = pa.blocked_lane_ids;
        ev1.reason = why;
        events.push_back(std::move(ev1));

        WorldEvent ev2;
        ev2.type = "despawn";
        ev2.agent_id = pa.id;
        ev2.agent_type = pa.type;
        ev2.reason = reason;
        ev2.boundary_external = pa.boundary_external;
        events.push_back(std::move(ev2));

        if (pa.boundary_external) boundary_removed.push_back(BoundaryRemovedEntry{pa.id, next_tick, reason});
    };

    if (scenario_->contact_record_only && (actions.physics.present || !actions.pedestrian_incidents.empty())) {
        throw std::runtime_error("closed_loop.contact_consequences record_only cannot be combined with external physics or incidents");
    }

    // External physics feed & return (simplified corridor-physics-feed.mjs / return / objects)
    {
        const bool has_external_moving_actor = std::any_of(
            physics_actors_.begin(), physics_actors_.end(),
            [](const PhysicsActor& pa) { return pa.type != "pedestrian" && !pa.internal_physics && pa.moving; });
        if (actions.physics.present || has_external_moving_actor) {
            const auto& phys = actions.physics;
            if (phys.contact_time_basis != "prior-step" && phys.contact_time_basis != "target-step") {
                throw std::runtime_error("Invalid external physics contact time basis");
            }
            const int64_t until_ns = (phys.contact_time_basis == "target-step" ? next_tick : tick_) * scenario_->step_ns;
            const int64_t from_ns = std::max<int64_t>(0, until_ns - scenario_->step_ns);

            std::unordered_map<std::string, std::size_t> phys_by_id;
            for (std::size_t i = 0; i < physics_actors_.size(); ++i) {
                phys_by_id.emplace(physics_actors_[i].id, i);
            }
            std::unordered_map<std::string, std::size_t> obj_by_id;
            for (std::size_t i = 0; i < physics_objects_.size(); ++i) {
                obj_by_id.emplace(physics_objects_[i].id, i);
            }

            std::unordered_set<std::string> clear_ids;
            for (const auto& id : phys.cleared) {
                if (self_cleared_.erase(id)) continue;  // already gone by minor_contact_clearance; once only
                if (!clear_ids.insert(id).second || phys_by_id.count(id) == 0) {
                    throw std::runtime_error("Invalid or duplicate disabled vehicle clearance");
                }
            }
            std::unordered_set<std::string> obj_clear_ids;
            for (const auto& id : phys.cleared_objects) {
                if (!obj_clear_ids.insert(id).second || obj_by_id.count(id) == 0) {
                    throw std::runtime_error("Invalid physics object clearance: " + id);
                }
            }
            std::unordered_set<std::string> return_ids;
            for (const auto& r : phys.returned) {
                if (!return_ids.insert(r.agent_id).second || clear_ids.count(r.agent_id) > 0) {
                    throw std::runtime_error("Invalid or conflicting physics return");
                }
                auto pit = phys_by_id.find(r.agent_id);
                if (pit == phys_by_id.end() || physics_actors_[pit->second].moving || !physics_actors_[pit->second].has_trip ||
                    !physics_actors_[pit->second].tow_vehicle_id.empty()) {
                    throw std::runtime_error("Physics return requires a settled, uncoupled traffic vehicle: " + r.agent_id);
                }
            }

            std::unordered_set<std::string> revised_ids;
            std::unordered_set<std::string> to_disable;
            auto check_pose_entry = [&](const ExternalPhysicsPoseInput& row, bool moving_pose) {
                if (return_ids.count(row.agent_id) > 0) {
                    throw std::runtime_error("Physics return conflicts with a pose update: " + row.agent_id);
                }
                if (!revised_ids.insert(row.agent_id).second || clear_ids.count(row.agent_id) > 0) {
                    throw std::runtime_error("Unknown, settled or duplicate vehicle in external physics input");
                }
                const bool is_active = active_index_by_id.count(row.agent_id) > 0;
                auto pit = phys_by_id.find(row.agent_id);
                const bool was_moving = pit != phys_by_id.end() && physics_actors_[pit->second].moving;
                const bool attaching = moving_pose && !row.tow_vehicle_id.empty() &&
                    pit != phys_by_id.end() && !was_moving;
                if (!row.tow_vehicle_id.empty() && !attaching &&
                    (pit == phys_by_id.end() || physics_actors_[pit->second].tow_vehicle_id != row.tow_vehicle_id)) {
                    throw std::runtime_error("Invalid tow initiation or carrier change: " + row.agent_id);
                }
                if (!is_active && !was_moving && !attaching && (!moving_pose || pit == phys_by_id.end())) {
                    throw std::runtime_error("Unknown, settled or duplicate vehicle in external physics input");
                }
                if (is_active) to_disable.insert(row.agent_id);
            };
            for (const auto& row : phys.moving) check_pose_entry(row, true);
            for (const auto& row : phys.disabled) check_pose_entry(row, false);
            std::unordered_map<std::string, const ExternalPhysicsPoseInput*> moving_rows;
            for (const auto& row : phys.moving) moving_rows.emplace(row.agent_id, &row);
            std::unordered_set<std::string> carriers;
            for (const auto& row : phys.moving) {
                if (row.tow_vehicle_id.empty()) continue;
                const auto carrier = moving_rows.find(row.tow_vehicle_id);
                const auto active = active_index_by_id.find(row.tow_vehicle_id);
                const auto prior = phys_by_id.find(row.tow_vehicle_id);
                const auto role = active != active_index_by_id.end() ? agents_[active->second].response_role :
                    prior != phys_by_id.end() ? physics_actors_[prior->second].response_role : std::string{};
                if (row.agent_id == row.tow_vehicle_id || carrier == moving_rows.end() ||
                    !carrier->second->tow_vehicle_id.empty() || role != "tow_truck" ||
                    !carriers.insert(row.tow_vehicle_id).second) {
                    throw std::runtime_error("Invalid tow carrier: " + row.tow_vehicle_id);
                }
            }

            for (const auto& [id, pa_idx] : phys_by_id) {
                const auto& pa = physics_actors_[pa_idx];
                if (pa.type != "pedestrian" && !pa.internal_physics && pa.moving && revised_ids.count(id) == 0 && clear_ids.count(id) == 0) {
                    throw std::runtime_error("Missing moving physics pose for " + id);
                }
            }
            for (const auto& id : to_disable) {
                if (actions.speed_caps.count(id) > 0) {
                    throw std::runtime_error("Speed cap conflicts with physics takeover: " + id);
                }
                if (actions.lane_change_requests.count(id) > 0) {
                    throw std::runtime_error("Lane-change request conflicts with physics takeover: " + id);
                }
                if (actions.accelerations.count(id) > 0 || actions.target_speeds.count(id) > 0) {
                    throw std::runtime_error("Action conflicts with physics takeover: " + id);
                }
            }

            for (const auto& fault : phys.recorded_faults) {
                if (active_index_by_id.count(fault.agent) == 0 && phys_by_id.count(fault.agent) == 0) {
                    throw std::runtime_error("Unknown recorded fault vehicle: " + fault.agent);
                }
                auto& event = events.emplace_back();
                event.type = "vehicle_fault";
                event.agent_id = fault.agent;
                event.recorded_fault = fault;
            }

            // Emit external contacts
            for (const auto& c : phys.contacts) {
                if (c.agent_ids[0].empty() || c.agent_ids[1].empty() || c.agent_ids[0] == c.agent_ids[1] ||
                    c.contact_time_ns < from_ns || c.contact_time_ns > until_ns) {
                    throw std::runtime_error("Invalid external physics contact participants, pose, speed or preceding time interval");
                }
                WorldEvent ev;
                ev.type = "contact";
                ev.is_contact = true;
                ev.source = "external_physics";
                ev.agent_ids = c.agent_ids;
                ev.has_position = true;
                ev.position_m = c.position_m;
                ev.contact_time_ns = c.contact_time_ns;
                ev.kind = c.kind;
                ev.relative_speed_mps = c.relative_speed_mps;
                if (c.has_normal) {
                    ev.has_normal_xy = true;
                    ev.normal_xy = c.normal_xy;
                }
                ev.severity = c.severity;
                ev.has_closing_speed = c.has_closing_speed;
                ev.closing_speed_mps = c.closing_speed_mps;
                ev.has_normal_impulse = c.has_normal_impulse;
                ev.normal_impulse_ns = c.normal_impulse_ns;
                ev.has_tangent_impulse = c.has_tangent_impulse;
                ev.tangent_impulse_ns = c.tangent_impulse_ns;
                ev.has_dissipated_energy = c.has_dissipated_energy;
                ev.dissipated_energy_j = c.dissipated_energy_j;
                ev.has_contact_damage = c.has_damage;
                ev.contact_damage = c.damage;
                events.push_back(std::move(ev));

                if (scenario_->phase_1b && c.kind == "pedestrian") {
                    RoadIncident incident;
                    const auto [first, second] = std::minmax(c.agent_ids[0], c.agent_ids[1]);
                    incident.id = "contact:" + scenario_->id +
                        ":" + first + "|" + second + "@" + std::to_string(next_tick);
                    incident.kind = "obstruction";
                    std::map<std::string, RoadIncidentRange> ranges;
                    const auto add = [&](const std::string& lane, double from, double until) {
                        if (lane.empty() || until <= from) return;
                        auto [at, fresh] = ranges.emplace(lane, RoadIncidentRange{lane, from, until});
                        if (!fresh) {
                            at->second.from = std::min(at->second.from, from);
                            at->second.until = std::max(at->second.until, until);
                        }
                    };
                    for (const auto& id : c.agent_ids) {
                        const auto index = active_index_by_id.find(id);
                        if (index != active_index_by_id.end()) {
                            const auto& car = agents_[index->second];
                            const double half = car.profile.length_m / 2;
                            visit_route_sections(car.route, car.position - half, car.position + half, [&](const auto& part) {
                                add(part.segment->location.lane_id, std::max(0.0, car.position - half - part.offset),
                                    std::min(part.segment->length, car.position + half - part.offset));
                            });
                        }
                        const auto physical = phys_by_id.find(id);
                        if (physical != phys_by_id.end()) {
                            for (const auto& interval : physics_actors_[physical->second].occupied) {
                                const auto segment = std::find_if(proj_seg_ptrs_.begin(), proj_seg_ptrs_.end(),
                                    [&](const auto* part) { return part->key == interval.seg_key; });
                                if (segment != proj_seg_ptrs_.end()) add((*segment)->location.lane_id, interval.from, interval.until);
                            }
                        }
                    }
                    for (const auto& [lane, range] : ranges) {
                        incident.lanes.push_back(lane);
                        incident.ranges.push_back(range);
                    }
                    if (!incident.lanes.empty() && road_incidents_.emplace(incident.id, incident).second) {
                        auto& event = events.emplace_back();
                        event.type = "road_incident";
                        event.road_incident = std::move(incident);
                    }
                }
            }

            // Clear objects
            if (!obj_clear_ids.empty()) {
                std::vector<PhysicsObject> kept;
                for (auto& obj : physics_objects_) {
                    if (obj_clear_ids.count(obj.id) > 0) {
                        WorldEvent ev;
                        ev.type = "physics_object_cleared";
                        ev.object_id = obj.id;
                        ev.has_position = true;
                        ev.position_m = obj.position_m;
                        events.push_back(std::move(ev));
                    } else {
                        kept.push_back(std::move(obj));
                    }
                }
                physics_objects_ = std::move(kept);
            }

            // Clear vehicles
            if (!clear_ids.empty()) {
                std::vector<PhysicsActor> kept;
                for (auto& pa : physics_actors_) {
                    if (clear_ids.count(pa.id) > 0) {
                        leave_road(pa, "", "disabled_vehicle_cleared");
                    } else {
                        kept.push_back(std::move(pa));
                    }
                }
                physics_actors_ = std::move(kept);
            }

            // Rebuild index after clears
            phys_by_id.clear();
            for (std::size_t i = 0; i < physics_actors_.size(); ++i) phys_by_id.emplace(physics_actors_[i].id, i);

            auto apply_pose = [&](const ExternalPhysicsPoseInput& row, bool moving_pose) {
                const bool takeover = active_index_by_id.count(row.agent_id) > 0;
                PhysicsActor pa;
                Vec3 prev_pos = row.position_m;
                double prev_yaw = row.yaw_rad;
                bool has_prev = false;
                if (takeover) {
                    const Agent& ag = agents_[active_index_by_id.at(row.agent_id)];
                    const Pose p = compute_agent_pose(ag, false);
                    prev_pos = p.position_m;
                    prev_yaw = p.yaw_rad;
                    has_prev = moving_pose;
                    pa.id = ag.id;
                    pa.type = ag.type;
                    pa.response_role = ag.response_role;
                    pa.response_to = ag.response_to;
                    pa.request_tick = ag.request_tick;
                    pa.profile = ag.profile;
                    pa.cruise_mps = ag.cruise_mps;
                    pa.destination = ag.destination;
                    pa.destination_group = ag.destination_group;
                    pa.route = ag.route;
                    pa.has_trip = true;
                    pa.boundary_external = ag.boundary_external;
                    pa.mass_kg = scenario_->crash_physics.mass_for(ag.id, physics_mass_for(ag.type));
                    pa.inertia_kg_m2 = pa.mass_kg * (ag.profile.length_m * ag.profile.length_m + ag.profile.width_m * ag.profile.width_m) / 12.0;
                } else {
                    pa = physics_actors_[phys_by_id.at(row.agent_id)];
                    prev_pos = pa.position_m;
                    prev_yaw = pa.yaw_rad;
                    has_prev = true;
                }
                pa.internal_physics = false;
                pa.moving = moving_pose;
                if (!moving_pose) pa.tow_vehicle_id.clear();
                else if (!row.tow_vehicle_id.empty()) pa.tow_vehicle_id = row.tow_vehicle_id;
                pa.position_m = row.position_m;
                pa.yaw_rad = row.yaw_rad;
                pa.pitch_rad = row.pitch_rad;
                pa.roll_rad = row.roll_rad;
                pa.velocity_mps = moving_pose && row.has_velocity ? row.velocity_mps : Vec3{0.0, 0.0, 0.0};
                pa.yaw_rate_rad_s = moving_pose && row.has_yaw_rate ? row.yaw_rate_rad_s : 0.0;
                if (row.failed_components) pa.failed_components = *row.failed_components;
                if (row.has_damage) {
                    pa.damage.front = row.front;
                    pa.damage.rear = row.rear;
                    pa.damage.left = row.left;
                    pa.damage.right = row.right;
                    if (row.has_crush) {
                        pa.damage.crush_front = row.crush_front;
                        pa.damage.crush_rear = row.crush_rear;
                        pa.damage.crush_left = row.crush_left;
                        pa.damage.crush_right = row.crush_right;
                    }
                    pa.damage.disabled = moving_pose ? row.damage_disabled : true;
                    pa.damage.severity = row.severity.empty() ? "none" : row.severity;
                    pa.damage.max_delta_v_mps = row.max_delta_v_mps;
                    pa.damage.impacts = std::max<int64_t>(pa.damage.impacts, 1);
                } else if (!moving_pose) {
                    pa.damage.disabled = true;
                }
                const double h = effective_height(pa.profile);
                project_box(pa.position_m, pa.yaw_rad, pa.profile.length_m, pa.profile.width_m, h, pa.occupied, pa.blocked_lane_ids);

                WorldEvent ev;
                ev.type = moving_pose ? "vehicle_physics_motion" : "vehicle_disabled";
                ev.agent_id = pa.id;
                ev.agent_type = pa.type;
                ev.has_position = true;
                ev.position_m = pa.position_m;
                if (!pa.blocked_lane_ids.empty()) ev.lane_id = pa.blocked_lane_ids.front();
                ev.blocked_lane_ids = pa.blocked_lane_ids;
                if (moving_pose) {
                    ev.has_velocity = true;
                    ev.velocity_mps = pa.velocity_mps;
                    ev.has_takeover = true;
                    ev.takeover = takeover;
                }
                if (has_prev) {
                    ev.swept_blocked_lane_ids = project_swept_lanes(
                        prev_pos, prev_yaw, pa.position_m, pa.yaw_rad,
                        pa.profile.length_m, pa.profile.width_m, h);
                }
                events.push_back(std::move(ev));

                if (takeover) {
                    phys_by_id.emplace(pa.id, physics_actors_.size());
                    physics_actors_.push_back(std::move(pa));
                } else {
                    physics_actors_[phys_by_id.at(pa.id)] = std::move(pa);
                }
            };
            for (const auto& row : phys.moving) apply_pose(row, true);
            for (const auto& row : phys.disabled) apply_pose(row, false);

            if (!to_disable.empty()) {
                std::vector<Agent> kept;
                kept.reserve(agents_.size());
                for (auto& ag : agents_) {
                    if (to_disable.count(ag.id) == 0) kept.push_back(std::move(ag));
                }
                agents_ = std::move(kept);
                active_index_by_id.clear();
                for (std::size_t i = 0; i < agents_.size(); ++i) active_index_by_id.emplace(agents_[i].id, i);
            }

            // Physics objects
            obj_by_id.clear();
            for (std::size_t i = 0; i < physics_objects_.size(); ++i) obj_by_id.emplace(physics_objects_[i].id, i);
            for (const auto& row : phys.objects) {
                if (row.id.empty() || row.length_m <= 0.0 || row.width_m <= 0.0 || row.height_m <= 0.0) {
                    throw std::runtime_error("Invalid physics object dimensions: " + row.id);
                }
                if (scenario_->crash_physics.front_planforms.count(row.id)) {
                    throw std::runtime_error("closed_loop.crash_physics: front_planform." + row.id +
                        ": expected a hooded car, SUV or van effect kind");
                }
                auto oit = obj_by_id.find(row.id);
                const bool existing = oit != obj_by_id.end();
                if (existing && (physics_objects_[oit->second].pole_released || physics_objects_[oit->second].guardrail_origin)) continue;
                if (!existing) {
                    if (reserved_ids_.count(row.id) > 0 || incoming_ids.count(row.id) > 0) {
                        throw std::runtime_error("Duplicate physics object ID: " + row.id);
                    }
                    reserved_ids_.insert(row.id);
                }
                PhysicsObject obj;
                if (existing) obj = physics_objects_[oit->second];
                const Vec3 prev_pos = existing ? obj.position_m : row.position_m;
                const double prev_yaw = existing ? obj.yaw_rad : row.yaw_rad;
                obj.id = row.id;
                obj.kind = row.kind;
                obj.moving = row.physics_state == "moving";
                obj.position_m = row.position_m;
                obj.velocity_mps = row.velocity_mps;
                obj.yaw_rad = row.yaw_rad;
                obj.pitch_rad = row.pitch_rad;
                obj.roll_rad = row.roll_rad;
                obj.length_m = row.length_m;
                obj.width_m = row.width_m;
                obj.height_m = row.height_m;
                obj.has_mass = row.has_mass;
                obj.mass_kg = row.mass_kg;
                const auto& breakaway = scenario_->crash_physics.breakaway_poles;
                const auto support = breakaway.find(obj.id);
                if (support != breakaway.end()) {
                    const double inertia = obj.mass_kg * (obj.length_m * obj.length_m + obj.width_m * obj.width_m) / 12;
                    if (obj.kind != "pole" || row.physics_state != "settled" || row.velocity_mps != Vec3{} ||
                        !obj.has_mass || obj.mass_kg <= 0 || !std::isfinite(1 / obj.mass_kg) || !(inertia > 0) ||
                        !std::isfinite(inertia) || !std::isfinite(1 / inertia)) {
                        throw std::runtime_error("breakaway_poles." + obj.id + ": expected a settled pole with finite positive mass and inertia");
                    }
                    obj.inertia_kg_m2 = inertia;
                    if (support->second.damage_work_fraction > 0 && !obj.pole_remaining_work_j) {
                        obj.pole_remaining_work_j = support->second.release_work_j;
                    }
                    if (support->second.fall) {
                        if (support->second.ground_z && *support->second.ground_z > obj.position_m[2]) {
                            throw std::runtime_error("breakaway_poles." + obj.id + ".ground_z_m: expected elevation at or below the pole base");
                        }
                        if (support->second.slipbase_size) {
                            const double clearance = obj.position_m[2] - *support->second.ground_z;
                            if (!(clearance > 0 && std::isfinite(clearance))) {
                                throw std::runtime_error("breakaway_poles." + obj.id + ".slipbase_size_m: expected the pole base above the road");
                            }
                        }
                        if (support->second.tip_diameter && (obj.length_m != obj.width_m || *support->second.tip_diameter > obj.length_m)) {
                            throw std::runtime_error("breakaway_poles." + obj.id + ".tip_diameter_m: expected equal base diameters at least as large as the tip");
                        }
                        const double transverse_x = obj.mass_kg * (obj.width_m * obj.width_m + obj.height_m * obj.height_m) / 12;
                        const double transverse_y = obj.mass_kg * (obj.length_m * obj.length_m + obj.height_m * obj.height_m) / 12;
                        if (obj.pitch_rad != 0 || obj.roll_rad != 0 || !std::isfinite(obj.position_m[2] + obj.height_m / 2) ||
                            !std::isfinite(transverse_x) || !std::isfinite(transverse_y) ||
                            !std::isfinite(1 / transverse_x) || !std::isfinite(1 / transverse_y)) {
                            throw std::runtime_error("breakaway_poles." + obj.id + ".fall: expected an upright pole with finite transverse inertia");
                        }
                        if (support->second.upper_plate && support->second.upper_plate->size_m[2] >= obj.height_m) {
                            throw std::runtime_error("breakaway_poles." + obj.id + ".slipbase_upper_plate: plate must be thinner than the pole height");
                        }
                        if (!support->second.attachments.empty() || support->second.anchored_spatial_contacts || support->second.upper_plate) {
                            try {
                                PoleFall verified(obj.position_m, obj.yaw_rad, {obj.length_m, obj.width_m, obj.height_m}, obj.mass_kg,
                                    0, support->second.ground_z, 0, support->second.tip_diameter, support->second.attachments, support->second.upper_plate);
                                if (support->second.anchored_spatial_contacts) {
                                    if (!verified.spatial_contacts()) verified.enable_spatial_contacts(support->second.attachments);
                                    obj.anchored_pole = std::move(verified);
                                }
                            } catch (const std::invalid_argument& error) {
                                throw std::runtime_error("breakaway_poles." + obj.id + ".attachments: " + error.what());
                            }
                        }
                    }
                }
                if (scenario_->crash_physics.guardrails.count(obj.id)) {
                    if (obj.kind != "guardrail" || row.physics_state != "settled" || row.velocity_mps != Vec3{} || obj.length_m <= obj.width_m) {
                        throw std::runtime_error("guardrail_deflection." + obj.id + ": expected a settled guardrail longer than it is wide");
                    }
                    obj.guardrail_origin = obj.position_m;
                    obj.guardrail_installation_yaw = obj.yaw_rad;
                }
                obj.source_agent_id = row.source_agent_id;
                obj.source_component_id = row.source_component_id;
                project_box(obj.position_m, obj.yaw_rad, obj.length_m, obj.width_m, obj.height_m, obj.occupied, obj.blocked_lane_ids);

                WorldEvent ev;
                ev.type = existing ? "physics_object_motion" : "physics_object_spawned";
                ev.object_id = obj.id;
                ev.kind = obj.kind;
                ev.physics_state = obj.moving ? "moving" : "settled";
                ev.has_position = true;
                ev.position_m = obj.position_m;
                ev.blocked_lane_ids = obj.blocked_lane_ids;
                if (existing) {
                    ev.swept_blocked_lane_ids = project_swept_lanes(
                        prev_pos, prev_yaw, obj.position_m, obj.yaw_rad, obj.length_m, obj.width_m, obj.height_m);
                }
                events.push_back(std::move(ev));

                if (existing) physics_objects_[oit->second] = std::move(obj);
                else {
                    obj_by_id.emplace(obj.id, physics_objects_.size());
                    physics_objects_.push_back(std::move(obj));
                }
            }

            // Physics returns (using check_return_geometry and find_physics_overlap kernels)
            if (!phys.returned.empty()) {
                for (const auto& r : phys.returned) {
                    const auto pa_idx = phys_by_id.at(r.agent_id);
                    const PhysicsActor& pa = physics_actors_[pa_idx];
                    if (!scenario_->network.has_lane(r.lane_id)) {
                        throw std::runtime_error("Unknown physics return lane: " + r.lane_id);
                    }
                    const auto lw = scenario_->network.lane_width(r.lane_id);
                    if (lw.has_value() && *lw < pa.profile.width_m) {
                        throw std::runtime_error("Physics return requires an open lane of sufficient width and a known trip: " + r.agent_id);
                    }
                    const Route approach = scenario_->network.build_route({r.lane_id});
                    std::vector<double> spans_buf;
                    for (const auto& rp : approach.parts) {
                        for (const auto& sp : rp.segment->spans) {
                            spans_buf.push_back(sp.start[0]);
                            spans_buf.push_back(sp.start[1]);
                            spans_buf.push_back(sp.start[2]);
                            spans_buf.push_back(sp.direction[0]);
                            spans_buf.push_back(sp.direction[1]);
                            spans_buf.push_back(sp.direction[2]);
                            spans_buf.push_back(rp.offset);
                            spans_buf.push_back(sp.offset);
                            spans_buf.push_back(sp.end);
                            spans_buf.push_back(std::atan2(sp.direction[1], sp.direction[0]));
                            spans_buf.push_back(std::atan2(sp.direction[2], std::hypot(sp.direction[0], sp.direction[1])));
                        }
                    }
                    const double fit[return_fit_size]{
                        r.s_m, approach.length, pa.profile.length_m,
                        pa.position_m[0], pa.position_m[1], pa.position_m[2],
                        pa.yaw_rad, pa.pitch_rad, pa.roll_rad,
                        pa.velocity_mps[0], pa.velocity_mps[1], pa.velocity_mps[2],
                        pa.yaw_rate_rad_s, 0.05, 0.02, 1e-8,
                    };
                    const ReturnFit fit_res = junction::check_return_geometry(
                        spans_buf.data(), spans_buf.size() / return_span_stride, fit);
                    if (fit_res == ReturnFit::outside) {
                        throw std::runtime_error("Physics return requires the full vehicle inside " + r.lane_id);
                    }
                    const Pose lane_pose = pose_at(approach, r.s_m, 0.0, true);
                    if (fit_res == ReturnFit::unaligned) {
                        throw std::runtime_error("Physics return requires stationary lane alignment: " + r.agent_id);
                    }
                    if (fit_res == ReturnFit::check_reference) {
                        const double pos_err = std::hypot(
                            lane_pose.position_m[0] - pa.position_m[0],
                            lane_pose.position_m[1] - pa.position_m[1],
                            lane_pose.position_m[2] - pa.position_m[2]);
                        const double yaw_err = std::abs(wrap_angle(lane_pose.yaw_rad - pa.yaw_rad));
                        const double pitch_err = std::abs(lane_pose.pitch_rad - pa.pitch_rad);
                        const double spd = std::hypot(pa.velocity_mps[0], pa.velocity_mps[1], pa.velocity_mps[2]);
                        if (pos_err > 0.05 || yaw_err > 0.02 || pitch_err > 0.02 ||
                            std::abs(pa.roll_rad) > 0.02 || spd > 1e-8 || std::abs(pa.yaw_rate_rad_s) > 1e-8) {
                            throw std::runtime_error("Physics return requires stationary lane alignment: " + r.agent_id);
                        }
                    }

                    auto cont_route = find_destination_route(
                        scenario_->network, r.lane_id, pa.destination, pa.destination_group, pa.type, nullptr,
                        [&](const Route& cand) {
                            return !scenario_->merge_guard || scenario_->merge_guard->can_clear_merge_outlet(cand, pa.profile);
                        });
                    if (!cont_route) {
                        throw std::runtime_error("Physics return requires an open continuation: " + r.agent_id);
                    }

                    // Overlap check via find_physics_overlap
                    std::vector<double> others;
                    const auto push_fp = [&](double x, double y, double yaw, double len, double wid, double z, double h) {
                        const double hl = len * 0.5, hw = wid * 0.5;
                        others.push_back(x);
                        others.push_back(y);
                        others.push_back(std::cos(yaw));
                        others.push_back(std::sin(yaw));
                        others.push_back(hl);
                        others.push_back(hw);
                        others.push_back(std::hypot(hl, hw));
                        others.push_back(z);
                        others.push_back(z + h);
                    };
                    for (const auto& ag : agents_) {
                        const Pose ap = compute_agent_pose(ag, false);
                        push_fp(ap.position_m[0], ap.position_m[1], ap.yaw_rad,
                                ag.profile.length_m, ag.profile.width_m, ap.position_m[2], effective_height(ag.profile));
                    }
                    for (const auto& other : physics_actors_) {
                        if (other.id == r.agent_id || return_ids.count(other.id) > 0) continue;
                        push_fp(other.position_m[0], other.position_m[1], other.yaw_rad,
                                other.profile.length_m, other.profile.width_m, other.position_m[2], effective_height(other.profile));
                    }
                    for (const auto& obj : physics_objects_) {
                        push_fp(obj.position_m[0], obj.position_m[1], obj.yaw_rad,
                                obj.length_m, obj.width_m, obj.position_m[2], obj.height_m);
                    }
                    const double hl = pa.profile.length_m * 0.5, hw = pa.profile.width_m * 0.5;
                    const double placement[return_footprint_stride]{
                        lane_pose.position_m[0], lane_pose.position_m[1],
                        std::cos(lane_pose.yaw_rad), std::sin(lane_pose.yaw_rad),
                        hl, hw, std::hypot(hl, hw),
                        lane_pose.position_m[2], lane_pose.position_m[2] + effective_height(pa.profile),
                    };
                    const std::size_t n_others = others.size() / return_footprint_stride;
                    if (n_others > 0 && junction::find_physics_overlap(placement, others.data(), n_others) < n_others) {
                        throw std::runtime_error("Physics return footprint overlaps another actor: " + r.agent_id);
                    }

                    Agent restored;
                    restored.id = pa.id;
                    restored.type = pa.type;
                    restored.request_tick = pa.request_tick;
                    restored.cruise_mps = pa.cruise_mps;
                    restored.profile = pa.profile;
                    restored.route = std::move(*cont_route);
                    restored.position = r.s_m;
                    restored.speed = 0.0;
                    restored.boundary_external = pa.boundary_external;
                    restored.response_role = pa.response_role;
                    restored.response_to = pa.response_to;
                    restored.destination = pa.destination;
                    restored.destination_group = pa.destination_group;
                    agents_.push_back(std::move(restored));
                    returned_ids.insert(pa.id);

                    WorldEvent ev;
                    ev.type = "vehicle_physics_return";
                    ev.agent_id = pa.id;
                    ev.lane_id = r.lane_id;
                    ev.has_s_m = true;
                    ev.s_m = r.s_m;
                    ev.has_position = true;
                    ev.position_m = lane_pose.position_m;
                    ev.end_lane_id = agents_.back().route.lane_ids.back();
                    events.push_back(std::move(ev));
                }

                std::vector<PhysicsActor> kept;
                for (auto& pa : physics_actors_) {
                    if (return_ids.count(pa.id) == 0) kept.push_back(std::move(pa));
                }
                physics_actors_ = std::move(kept);
            }
        }
    }

    // closed_loop.wreck_clearance: what is known of every wreck, latched before either rule takes a party away (behaviour/wreck_clearance.h)
    const auto* recovery = scenario_->wreck_clearance ? &*scenario_->wreck_clearance : nullptr;
    const double recovery_step_s = scenario_->step_ns / 1e9;
    const auto moves_itself = [&](const PhysicsActor& pa) {  // the rule below takes it: can drive, nobody can be hurt
        if (scenario_->minor_contact_after_ticks <= 0 || !pa.accident) return false;
        const Accident& row = accidents_[pa.accident - 1];
        return !row.stays && row.unproven.empty() && !beyond_driving(pa.damage) && !pa.guardrail_wheels.detached;
    };
    const auto record_of = [&](PhysicsActor& pa) -> behaviour::WreckRecord& { return pa.accident ? accidents_[pa.accident - 1].recovery : pa.lone; };
    if (recovery) {
        for (auto& pa : physics_actors_) {
            // what a feed put there stays the feed's, and so does a vehicle on a tow
            if (!pa.internal_physics || !pa.tow_vehicle_id.empty()) continue;
            auto& record = record_of(pa);
            if (record.founder.empty()) record.founder = pa.id;
            const bool person = pa.type == "pedestrian" || crash_.bodies.fell(pa.id);
            record.person_down |= person;
            record.injury |= person || severity_of_dv(pa.damage.max_delta_v_mps) != "minor" || (two_wheeler(pa.type) && !crash_.bodies.seated(pa.id));
            record.heavy |= pa.type == "bus" || pa.type == "heavy_vehicle" || pa.type == "articulated_vehicle";
            if (!pa.moving && record.first_stop < 0) record.first_stop = tick_;
            pa.awaits_recovery = !pa.moving && !moves_itself(pa);
        }
    }

    // closed_loop.minor_contact_clearance: nobody can be hurt and the vehicle can drive, so it is moved off the road after a while
    // (道路交通事故處理辦法 art. 3 para. 1 item 4, para. 2; 道路交通管理處罰條例 art. 62 para. 2). Vehicles linked by contacts are one
    // accident: it is judged, and timed, as a whole. After the feed, so a feed clearance on the same tick wins.
    if (const int64_t after = scenario_->minor_contact_after_ticks; after > 0 && !accidents_.empty()) {
        std::vector<char> moving(accidents_.size(), 0);
        for (const auto& pa : physics_actors_) if (pa.accident) moving[pa.accident - 1] |= pa.moving || pa.stopped_tick < 0;
        std::vector<PhysicsActor> kept;
        for (auto& pa : physics_actors_) {
            const Accident* row = pa.accident ? &accidents_[pa.accident - 1] : nullptr;
            // can drive: the existing disabling limits, and all wheels on
            if (!row || row->stays || !row->unproven.empty() || moving[pa.accident - 1] || next_tick - row->last_stop < after || beyond_driving(pa.damage) || pa.guardrail_wheels.detached) {
                kept.push_back(std::move(pa));
                continue;
            }
            leave_road(pa, "minor_contact_cleared", "minor_contact_cleared");
            self_cleared_.insert(pa.id);
            crash_.dynamics.erase(pa.id);
            crash_.articulated.erase(pa.id);
        }
        physics_actors_ = std::move(kept);
    }

    if (recovery) {
        std::vector<PhysicsActor> kept;
        std::set<std::string> taken;
        for (auto& pa : physics_actors_) {
            const std::int64_t due = pa.awaits_recovery ? behaviour::wreck_due_tick(*recovery, record_of(pa), recovery_step_s) : -1;
            if (due < 0 || next_tick < due) {
                kept.push_back(std::move(pa));
                continue;
            }
            leave_road(pa, "removed_by_recovery", "removed_by_recovery");
            events[events.size() - 2].recovery_class = behaviour::wreck_class(record_of(pa));
            self_cleared_.insert(pa.id);
            taken.insert(pa.id);
            crash_.dynamics.erase(pa.id);
            crash_.articulated.erase(pa.id);  // its rider and body leave the computation with it (CrashBodies::step)
        }
        physics_actors_ = std::move(kept);
        if (!taken.empty()) {  // and what broke off it is swept up
            physics_objects_.erase(std::remove_if(physics_objects_.begin(), physics_objects_.end(), [&](const PhysicsObject& object) {
                return object.loose_wheel && taken.count(object.source_agent_id) > 0;
            }), physics_objects_.end());
        }
    }

    std::vector<AppliedActionEntry> applied;
    applied.reserve(agents_.size());

    RoadOccupancyIndex occupied;
    SegmentIntervalsMap meta;
    OwnerRegistry owners;
    // record_only pairs that touched last tick (RULES.md 7): the one ahead does not count the one behind as a body ahead, and in line the
    // one behind also waits (a zero speed cap, reached at no more than its braking) until they are apart, as for any body with no room.
    std::unordered_set<std::string> held_behind;
    std::set<std::pair<std::string, std::string>> unseen;  // {ahead, behind}, for the unsigned-junction planner
    for (const auto& [pair, open] : open_contacts_) {
        if (open.last != tick_ - 1 || open.follower.empty()) continue;
        const auto& ahead = pair[open.follower == pair[0] ? 1 : 0];
        occupied.ignore(owners.key_for(ahead), owners.key_for(open.follower));
        unseen.emplace(ahead, open.follower);
        if (open.in_line) held_behind.insert(open.follower);
    }
    MergeOwners merge_owners;
    MovementReservations movement_reservations;

    RoadLimits incident_limits;
    std::unordered_map<std::size_t, std::vector<std::pair<std::string, RoadLimit>>> incident_blocks;
    std::vector<std::string> closed_lanes;
    std::unordered_set<std::string> scheduled_closed;
    for (const auto& closure : scenario_->lane_closures) {
        if (closure.tick <= tick_ && tick_ < closure.until_tick) {
            closed_lanes.push_back(closure.lane);
            scheduled_closed.insert(closure.lane);
        }
    }
    for (const auto& [id, incident] : road_incidents_) {
        if (incident.effect == "reported") continue;
        for (const auto& lane : incident.lanes) {
            const auto* segment = scenario_->network.lane_segment(lane);
            const auto range = std::find_if(incident.ranges.begin(), incident.ranges.end(),
                [&](const auto& row) { return row.lane == lane; });
            const RoadLimit limit{range == incident.ranges.end() ? 0 : range->from,
                range == incident.ranges.end() ? segment->length : range->until, incident.speed_limit};
            if (incident.effect == "restricted") {
                incident_limits[lane].push_back(limit);
            } else {
                incident_blocks[segment->key].emplace_back(id, limit);
                if (limit.from == 0 && limit.until == segment->length) closed_lanes.push_back(lane);
            }
        }
    }
    std::sort(closed_lanes.begin(), closed_lanes.end());
    closed_lanes.erase(std::unique(closed_lanes.begin(), closed_lanes.end()), closed_lanes.end());
    auto emit_closure = [&](const char* type, const std::string& lane) {
        WorldEvent ev;
        ev.type = type;
        ev.lane_id = lane;
        events.push_back(std::move(ev));
    };
    for (const auto& lane : closed_lane_ids_) {
        if (!std::binary_search(closed_lanes.begin(), closed_lanes.end(), lane)) emit_closure("lane_reopened", lane);
    }
    for (const auto& lane : closed_lanes) {
        if (!std::binary_search(closed_lane_ids_.begin(), closed_lane_ids_.end(), lane)) emit_closure("lane_closed", lane);
    }
    closed_lane_ids_ = std::move(closed_lanes);
    const auto& congestion = scenario_->congestion_routing;
    const bool sample_congestion = congestion && tick_%congestion->interval == 0;
    std::unordered_map<std::string,double> delays;
    if (sample_congestion) {
        for (const auto& agent : agents_) {
            if (agent.parking || agent.waiting_area.area >= 0) continue;
            const auto& lane = route_part_at(agent.route,agent.position).segment->location.lane_id;
            if (!lane.empty()) delays[lane] += congestion->headway*std::max(0.0,1-agent.speed/agent.cruise_mps);
        }
    }
    if (!scheduled_closed.empty() || !delays.empty()) {
        for (auto& agent : agents_) {
            if (agent.has_lane_change || agent.lateral_offset_m != 0 || agent.waiting_area.area >= 0 ||
                agent.required_transfer || agent.explicit_route || agent.parking ||
                agent.transit_index < agent.transit_stops.size()) continue;
            const double front = agent.position + agent.profile.length_m/2;
            const auto& part = route_part_at(agent.route,agent.position);
            const auto& lane = part.segment->location.lane_id;
            const auto current = std::find(agent.route.lane_ids.begin(),agent.route.lane_ids.end(),lane);
            if (current == agent.route.lane_ids.end() || front > part.end + kTolerance) continue;
            const auto index = static_cast<std::size_t>(current-agent.route.lane_ids.begin());
            auto replacement = detour(*scenario_,agent.route,index,agent.type,agent.profile,scheduled_closed);
            double saving = 0;
            if (!replacement && !delays.empty() && (agent.last_congestion_reroute < 0 ||
                tick_-agent.last_congestion_reroute >= congestion->cooldown)) {
                const std::vector<std::string> existing(current,agent.route.lane_ids.end());
                std::vector<std::string> lanes(agent.route.lane_ids.begin(),current);
                auto excluded = scheduled_closed;
                excluded.insert(lanes.begin(),lanes.end());
                if (const auto alternate = scenario_->network.find_route(lane,existing.back(),agent.type,&excluded,lanes,&delays);
                    alternate && *alternate != existing) {
                    saving = scenario_->network.route_cost(existing,delays)-scenario_->network.route_cost(*alternate,delays);
                    if (saving >= congestion->saving) {
                        lanes.insert(lanes.end(),alternate->begin(),alternate->end());
                        auto candidate = scenario_->network.build_route(lanes);
                        if (!scenario_->merge_guard || scenario_->merge_guard->can_clear_merge_outlet(candidate,agent.profile)) {
                            replacement = std::move(candidate);
                            agent.last_congestion_reroute = tick_;
                        }
                    }
                }
            }
            if (!replacement) continue;
            auto& event = events.emplace_back();
            event.type = "route_changed";
            event.agent_id = agent.id;
            event.route_from_lane_id = lane;
            event.route_destination_lane_id = replacement->lane_ids.back();
            event.route_previous_next_lane_id = agent.route.lane_ids[index+1];
            event.route_next_lane_id = replacement->lane_ids[index+1];
            event.reason = saving > 0 ? "congestion" : "closure";
            event.route_saving_s = saving;
            agent.route = std::move(*replacement);
        }
    }
    if (!actions.vehicle_failures.empty() || !actions.vehicle_repairs.empty() ||
        std::any_of(agents_.begin(),agents_.end(),[](const auto& agent){ return agent.failure.has_value(); })) {
        for (const auto& [id,cap] : actions.vehicle_failures) {
            const auto found = active_index_by_id.find(id);
            if (found == active_index_by_id.end() || agents_[found->second].failure || agents_[found->second].parking ||
                !std::isfinite(cap) || cap < 0) throw std::runtime_error("Invalid vehicle failure: " + id);
        }
        std::unordered_set<std::string> repairs;
        for (const auto& id : actions.vehicle_repairs) {
            const auto found = active_index_by_id.find(id);
            if (found == active_index_by_id.end() || !repairs.insert(id).second || !agents_[found->second].failure ||
                agents_[found->second].failure->state != "awaiting_recovery") {
                throw std::runtime_error("Invalid vehicle repair: " + id);
            }
        }
        const auto emit = [&](const char* type,const Agent& agent) {
            auto& event = events.emplace_back();
            event.type = type;
            event.agent_id = agent.id;
            event.failure = agent.failure;
            const auto pose = compute_agent_pose(agent);
            event.lane_id = pose.location.lane_id;
            event.has_s_m = !event.lane_id.empty();
            event.s_m = pose.s_m;
        };
        for (auto& agent : agents_) {
            const auto failure = actions.vehicle_failures.find(agent.id);
            if (failure != actions.vehicle_failures.end()) {
                if (agent.transit_index < agent.transit_stops.size()) {
                    auto& event = events.emplace_back();
                    event.type = "transit_service_interrupted";
                    event.agent_id = agent.id;
                    event.agent_type = agent.type;
                    event.reason = "vehicle_failure";
                    for (std::size_t i = agent.transit_index; i < agent.transit_stops.size(); ++i) {
                        event.remaining_transit_stops.push_back(agent.transit_stops[i].stop->id);
                    }
                    agent.transit_stops.clear();
                    agent.transit_index = 0;
                    agent.transit_ready = -1;
                }
                plan_pullover(agent,*scenario_,failure->second,scheduled_closed,agents_);
                emit("vehicle_failure",agent);
            }
            if (repairs.count(agent.id)) {
                agent.failure->state = "awaiting_route";
                emit("vehicle_repair",agent);
            }
            if (agent.failure && agent.failure->state == "awaiting_route" &&
                repair_pullover(agent,*scenario_,scheduled_closed)) {
                emit("vehicle_reentry",agent);
                agent.failure.reset();
            }
        }
    }
    auto reserve_incidents = [&] {
        for (const auto& [segment, blocks] : incident_blocks) {
            for (const auto& [id, limit] : blocks) {
                reserve_projected_obstacle(occupied, meta, owners, id, "incident", segment, limit.from, limit.until,
                    false, false, false, {}, true);
            }
        }
    };
    reserve_incidents();
    for (auto& agent : agents_) {
        if (incident_blocks.empty() && agent.road_incident_ids.empty()) continue;
        std::vector<std::string> exposed;
        auto scan = [&](const Route& route, double position, double extent) {
            const double rear = position - extent, front = position + extent;
            visit_route_sections(route, rear, front, [&](const RoutePart& part) {
                const auto found = incident_blocks.find(part.segment->key);
                if (found == incident_blocks.end()) return;
                for (const auto& [id, limit] : found->second) {
                    if (std::min(front, part.offset + limit.until) - std::max(rear, part.offset + limit.from) > kTolerance) {
                        exposed.push_back(id);
                    }
                }
            });
        };
        const double extent = agent.has_lane_change ? agent.lane_change.radius : agent.profile.length_m / 2;
        scan(agent.route, agent.position, extent);
        if (agent.has_lane_change) scan(agent.lane_change.route, LaneChangeSystem::target_position(agent.lane_change, agent.position), extent);
        std::sort(exposed.begin(), exposed.end());
        exposed.erase(std::unique(exposed.begin(), exposed.end()), exposed.end());
        WorldEvent ev;
        ev.type = "road_incident_exposure";
        ev.agent_id = agent.id;
        for (const auto& id : exposed) {
            if (!std::binary_search(agent.road_incident_ids.begin(), agent.road_incident_ids.end(), id)) ev.road_incident_ids.push_back(id);
        }
        if (!ev.road_incident_ids.empty()) events.push_back(std::move(ev));
        agent.road_incident_ids = std::move(exposed);
    }

    auto reserve_roadside = [&](int64_t tick) {
        for (std::size_t i = 0; i < scenario_->roadside_stops.size(); ++i) {
            const auto& stop = scenario_->roadside_stops[i];
            if (stop.clear_tick > 0 && stop.clear_tick <= tick) continue;
            for (const auto& iv : roadside_occupancy_[i]) {
                reserve_projected_obstacle(occupied, meta, owners, stop.id, stop.type, iv.seg_key, iv.from, iv.until,
                    false, false, true, {iv.min_lateral, iv.max_lateral, 0});
            }
        }
    };
    reserve_roadside(tick_);
    for (const auto& stop : scenario_->roadside_stops) {
        if (stop.clear_tick <= 0 || stop.clear_tick != tick_) continue;
        WorldEvent event;
        event.type = "roadside_stop_cleared";
        event.agent_id = stop.id;
        event.agent_type = stop.type;
        event.lane_id = stop.pose.location.lane_id;
        event.roadside_stop_kind = stop.kind;
        events.push_back(std::move(event));
    }

    const bool has_lane_changes = scenario_->lane_changes && !scenario_->lane_changes->empty();
    const bool track_leader = scenario_->has_leader_braking || has_lane_changes;
    const auto& interaction = scenario_->interaction;
    std::unordered_set<std::string> exogenous_sources;
    const auto scripted_brake = [&](const Agent& agent) {
        const auto command = actions.accelerations.find(agent.id);
        return command != actions.accelerations.end() && command->second < 0;
    };
    if (interaction.perception()) {
        for (auto& agent : agents_) {
            if (!agent.interaction_response) {
                agent.interaction_response = ReactionState{sample_reaction_traits(interaction.seed, agent.id, interaction.params_for(agent.type), interaction.keys), 0, {}, {}};
            }
            const auto cap = actions.speed_caps.find(agent.id);
            const auto target = actions.target_speeds.find(agent.id);
            if (scripted_brake(agent) || agent.failure || !agent.road_incident_ids.empty() ||
                (cap != actions.speed_caps.end() && cap->second < agent.speed) ||
                (target != actions.target_speeds.end() && target->second < agent.speed)) {
                exogenous_sources.insert(agent.id);
            }
        }
        for (const auto& actor : physics_actors_) exogenous_sources.insert(actor.id);
        for (const auto& object : physics_objects_) exogenous_sources.insert(object.id);
        for (const auto& [segment, blocks] : incident_blocks) {
            for (const auto& [id, limit] : blocks) exogenous_sources.insert(id);
        }
    }
    std::vector<IntrusionActor> intrusion_actors;
    std::vector<double> intrusion_owners;
    if (interaction.intrusion) {
        const auto add = [&](IntrusionActor actor) {
            exogenous_sources.insert(actor.id);
            intrusion_owners.push_back(owners.key_for(actor.id));
            intrusion_actors.push_back(std::move(actor));
        };
        for (const auto& actor : physics_actors_) {
            if (!actor.moving || actor.type == "pedestrian") continue;
            add({actor.id, actor.position_m, actor.velocity_mps, actor.yaw_rad, actor.yaw_rate_rad_s,
                actor.profile.length_m, actor.profile.width_m, effective_height(actor.profile), actor.profile.braking_mps2, false});
        }
        for (const auto& agent : agents_) {
            if (!agent.lateral || agent.sidestep) continue;
            const auto pose = compute_agent_pose(agent);
            const auto& axle = agent.lateral->axle;
            const double braking = scripted_braking_capability(*scenario_, agent,
                driving_weather(*scenario_, agent, tick_).grip, scripted_brake(agent));
            add({agent.id, pose.position_m, pose.velocity_mps, pose.yaw_rad, axle.v_r * axle.kappa,
                agent.profile.length_m, agent.profile.width_m, effective_height(agent.profile), braking, true});
        }
    }
    const auto speed_along = [&](const ProjectedRoadInterval& iv, double vx, double vy) {
        for (const auto& info : scenario_->network.projection_segments()) {
            if (info.segment->key != iv.seg_key) continue;
            const double middle = (iv.from + iv.until) / 2;
            for (const auto& span : info.segment->spans) {
                if (span.end < middle && &span != &info.segment->spans.back()) continue;
                const double planar = std::hypot(span.direction[0], span.direction[1]);
                return planar > 0 ? std::max(0.0, (vx * span.direction[0] + vy * span.direction[1]) / planar) : 0.0;
            }
        }
        return 0.0;
    };
    const auto reserve_lateral = [&](const Agent& agent, const Pose& start, const Pose& end,
            const std::unordered_set<std::size_t>* not_on = nullptr) {
        std::vector<ProjectedRoadInterval> intervals;
        project_swept_lanes(start.position_m, start.yaw_rad, end.position_m, end.yaw_rad,
            agent.profile.length_m, agent.profile.width_m, effective_height(agent.profile), &intervals);
        // The driven car may go any way: what a lane's traffic has ahead of it moves only as fast as it goes that lane's way, so
        // one that comes the other way or crosses is to them a standing one.
        std::optional<Agent> seen;
        if (agent.free_pose) seen = agent;
        for (const auto& iv : intervals) {
            if (not_on && not_on->count(iv.seg_key)) continue;
            if (seen) seen->speed = speed_along(iv, agent.free_pose->vx, agent.free_pose->vy);
            reserve_projected_obstacle(occupied, meta, owners, agent.id, agent.type, iv.seg_key, iv.from, iv.until,
                false, false, false, {iv.min_lateral, iv.max_lateral, 0}, false, seen ? &*seen : &agent);
        }
    };
    // Standing inside a junction for whatever reason (walkers, a blocked exit, a breakdown) or held there for walkers (on the holds of
    // the last tick, walker_priority.h), and from then on until out of it. A wreck is projected as a physics actor, below.
    const auto stuck_inside = [&](const Agent& agent) {
        const auto held = priority_.gates.find(agent.id);
        const bool standing = agent.speed <= kTolerance || priority_.in_junction.count(agent.id) > 0;
        const bool turners = !scenario_->left_boxes.empty();  // centre_wait: one short of the centre is in the way from the start
        if (held == priority_.gates.end() && !standing && !turners) return false;
        const double half = agent.profile.length_m / 2.0;
        for (const auto& tr : agent.route.transitions) {
            if (tr.movement_id.empty() || tr.entry + kTolerance >= agent.position + half || tr.exit <= agent.position - half) continue;
            // A junction's movement has a permit (something to give way to, or a light); a way's mere join is just road.
            const auto permit = scenario_->permit_by_movement.find(tr.movement_id);
            if (permit == scenario_->permit_by_movement.end()) continue;
            const int box = scenario_->permits[permit->second].left_box;
            const bool centre = box >= 0 && scenario_->left_boxes[box].through_group.empty() &&
                agent.position + half <= tr.entry + scenario_->left_boxes[box].line + kTolerance;
            if (standing || centre || (held != priority_.gates.end() && std::any_of(held->second.begin(), held->second.end(),
                    [&](const WalkerHold& hold) { return hold.offset > 0 && hold.permit == permit->second; }))) {
                priority_.in_junction.insert(agent.id);
                return true;
            }
        }
        priority_.in_junction.erase(agent.id);
        return false;
    };
    // centre_wait: who waits short of his line leaves the paths of those he gives way to open. The importer puts the place clear of
    // them by the bodies' width; a path is taken by a whole lane's width, and he and the one he waits for would hold each other.
    const auto kept_open = [&](const Agent& agent) {
        std::unordered_set<std::size_t> keys;
        const double half = agent.profile.length_m / 2.0;
        for (const auto& tr : agent.route.transitions) {
            const auto found = scenario_->permit_by_movement.find(tr.movement_id);
            if (tr.movement_id.empty() || found == scenario_->permit_by_movement.end()) continue;
            const auto& permit = scenario_->permits[found->second];
            if (permit.left_box < 0 || !permit.yield || !scenario_->left_boxes[permit.left_box].through_group.empty() ||
                agent.position + half <= tr.entry + kTolerance ||
                agent.position + half > tr.entry + scenario_->left_boxes[permit.left_box].line + kTolerance) continue;
            for (const Segment* seg : proj_seg_ptrs_) {
                if (seg->location.movement_id.empty()) continue;
                for (const auto key : permit.yield->priorities) {
                    if (scenario_->permits[key].movement_id == seg->location.movement_id) keys.insert(seg->key);
                }
            }
        }
        return keys;
    };
    Joining joining;
    for (const auto& agent : agents_) {
        visit_joins(*scenario_, agent, [&](const RoutePart& part, const std::vector<const Segment*>&, double to_go, double) {
            auto [at, first] = joining.try_emplace(part.segment, to_go, agent.id);
            if (!first) at->second = std::max(at->second, std::make_pair(to_go, agent.id));
        });
    }
    for (const auto& agent : agents_) {
        const double half = agent.profile.length_m / 2.0;
        const double braking = !interaction.max_decel_override_mps2.empty() && scripted_brake(agent)
            ? scripted_braking_capability(*scenario_, agent, driving_weather(*scenario_, agent, tick_).grip, true)
            : agent.profile.braking_mps2;
        const double comfort = std::min(2.0, braking);
        if (agent.has_lane_change) {
            occupy_lane_change(occupied, meta, owners, agent, agent.position, track_leader, scenario_->phase_1b);
        } else if (agent.lateral || (agent.free_pose && agent.free_pose->left_lane)) {
            const auto pose = compute_agent_pose(agent);
            reserve_lateral(agent, pose, pose);
        } else {
            reserve_footprint(
                occupied, meta, owners, agent.id, agent.type, agent.route,
                agent.position - half, agent.position + half,
                track_leader, agent.free_pose ? agent.free_pose->along_mps : agent.speed, braking, agent.profile.gap_m,
                agent.cruise_mps, agent.profile.acceleration_mps2, comfort,
                lateral_bounds(*scenario_, agent.profile.width_m, agent.lateral_offset_m, agent.lateral_offset_m));
            reserve_fork(occupied, meta, owners, scenario_->network, agent, track_leader, braking, comfort,
                lateral_bounds(*scenario_, agent.profile.width_m, agent.lateral_offset_m, agent.lateral_offset_m),
                scenario_->vehicle_variants.car_width_m);
            reserve_entry_fork(occupied, meta, owners, *scenario_, agent.id, agent.type, agent.route, agent.position - half,
                agent.position + half, agent.profile.width_m, track_leader, agent.speed, braking, agent.profile.gap_m, agent.cruise_mps,
                agent.profile.acceleration_mps2, comfort,
                lateral_bounds(*scenario_, agent.profile.width_m, agent.lateral_offset_m, agent.lateral_offset_m));
            const auto open = scenario_->left_boxes.empty() ? std::unordered_set<std::size_t>{} : kept_open(agent);
            // A vehicle stuck inside a junction is an obstacle to every path its body covers, not only to those the map lists as
            // conflicting with its movement: they follow it or wait.
            if (stuck_inside(agent) || (agent.free_pose && agent.free_pose->outside_lane)) {
                const auto pose = compute_agent_pose(agent);
                reserve_lateral(agent, pose, pose, &open);
            }
            // one who waits short of the centre is not yet merging into his exit
            if (open.empty()) reserve_join(occupied, meta, owners, *scenario_, joining, agent, track_leader, braking, comfort,
                lateral_bounds(*scenario_, agent.profile.width_m, agent.lateral_offset_m, agent.lateral_offset_m));
        }
        if (agent.free_pose && !agent.free_pose->on_route) continue;  // nothing of its route is taken
        if (scenario_->merge_guard) {
            scenario_->merge_guard->reserve(
                merge_owners, agent.route, agent.type, agent.id,
                agent.position - half, agent.position + half, agent.position + half, nullptr, scenario_->phase_1b);
        }
        reserve_seam_filter(occupied, meta, owners, *scenario_, agent, agent.position, agent.lateral_offset_m);
        if (!agent.emergency_passage.empty()) {
            reserve_emergency_peer(occupied,meta,owners,*scenario_,agent,agent.position,agent.lateral_offset_m);
        }
        reserve_crossings(*scenario_, movement_reservations, agent, agent.position, agent.position, nullptr);
    }
    reserve_beside(occupied, meta, owners, *scenario_, agents_, track_leader);
    for (const auto& pa : physics_actors_) {
        for (const auto& iv : pa.occupied) {
            const LateralBounds shape = interaction.intrusion || interaction.sidestep
                ? LateralBounds{iv.min_lateral, iv.max_lateral, 0} : LateralBounds{};
            reserve_projected_obstacle(occupied, meta, owners, pa.id, pa.type, iv.seg_key, iv.from, iv.until, true, false, false, shape);
        }
    }
    for (const auto& obj : physics_objects_) {
        for (const auto& iv : obj.occupied) {
            const LateralBounds shape = interaction.sidestep ? LateralBounds{iv.min_lateral, iv.max_lateral, 0} : LateralBounds{};
            reserve_projected_obstacle(occupied, meta, owners, obj.id, "object", iv.seg_key, iv.from, iv.until, false, true, false, shape);
        }
    }

    std::vector<Pose> start_poses;
    start_poses.reserve(agents_.size());
    for (const auto& agent : agents_) {
        start_poses.push_back(compute_agent_pose(agent, false));
    }
    if (scenario_->start_response) {  // v0.9 T11 (D29): the start response sees the frame of tick_ and the signals of the next tick (a green onset opens a window)
        start_state_.observe(*scenario_, agents_, start_poses, tick_, signal_states_,
            signals_at(tick_ + 1, actions.signals.empty() ? nullptr : &actions.signals), events);
    }

    if (scenario_->yellow_decision) {  // v0.9 T12 (D24): the yellow decision sees the frame of tick_ and the signals of tick_ (N-115 (a))
        yellow_state_.observe(*scenario_, agents_, tick_, signal_states_, [&](const Agent& agent) {
            return braking_capability(agent.profile, scenario_->phase_1b, driving_weather(*scenario_, agent, tick_).grip);
        }, events);
    }

    struct RequestOutcome {
        std::string zone_id;
        std::string status;
        std::string reason;
    };
    std::unordered_map<std::string, RequestOutcome> lc_outcomes;
    const ActiveRestrictions next_restrictions = scenario_->lane_changes
        ? scenario_->lane_changes->restrictions_at(tick_ + 1)
        : ActiveRestrictions{};

    const LaneChangeSystem* driven_zones = scenario_->driven_id.empty() ? nullptr : scenario_->driven_lane_changes.get();
    driven_offers_.clear();
    if (has_lane_changes || driven_zones) {
        if (scenario_->freeway.weave_priority && has_lane_changes) scenario_->weave.apply(agents_);  // V-07: a blocked through-lane waiter gives way to a waiting weave-lane vehicle
        for (auto& agent : agents_) {
            if (returned_ids.count(agent.id) > 0) continue;
            const bool own = driven_zones && agent.id == scenario_->driven_id;  // --driven: the zones made for it alone
            if (!has_lane_changes && !own) continue;
            const bool had_lc = agent.has_lane_change;
            auto req_it = actions.lane_change_requests.find(agent.id);
            const bool has_req = req_it != actions.lane_change_requests.end();
            const bool offset_hold = scenario_->moto_lateral != MotoLateralMode::Off && !agent.lateral && agent.lateral_offset_m != 0;  // D7
            if (!had_lc && (agent.lateral || actions.lateral_targets.count(agent.id) || offset_hold)) {
                if (has_req) lc_outcomes.emplace(agent.id, RequestOutcome{req_it->second, "deferred", offset_hold ? "lateral_offset" : "lateral_target"});
                if (own) {
                    const char* held = offset_hold ? "lateral_offset" : "lateral_target";
                    for (const LaneChangeSystem* zones : {driven_zones, static_cast<const LaneChangeSystem*>(scenario_->lane_changes.get())}) {
                        if (zones) DrivenReport::offer(driven_offers_, *zones, agent, scenario_->network, {}, {}, tick_, scenario_->dt, {}, held);
                    }
                }
                continue;
            }
            const ActiveRestrictions& planning_restrictions = has_req ? next_restrictions : active_restrictions_;

            LaneChangeCheckCallbacks checks;
            if (interaction.longitudinal()) {
                checks.response_buffer = [&](const std::string& id, double braking, double fallback) {
                    const auto found = std::find_if(agents_.begin(), agents_.end(),
                        [&](const Agent& candidate) { return candidate.id == id; });
                    return found != agents_.end() && found->interaction_response
                        ? interaction.response_buffer(found->interaction_response->traits, braking, fallback)
                        : fallback;
                };
            }
            checks.lane_closed = [&](const std::string& lane) {
                return std::binary_search(closed_lane_ids_.begin(), closed_lane_ids_.end(), lane);
            };
            checks.control_room = [&](const Route& r, double front, double horizon, double /*center*/) {
                return target_control_room(
                    r, agent.id, agent.type, agent.profile, *scenario_, signal_states_,
                    movement_reservations, merge_owners, front, horizon, occupied, meta, owners, true, tick_);
            };
            checks.progress_room = [&](const Route& r, const std::string& id, double gap,
                                       double front, double horizon, double center) {
                const double ahead = query_room_ahead(occupied, meta, owners, r, id, front, horizon, gap).room;
                const double ctrl = checks.control_room(r, front, horizon, center);
                return std::min(ahead, ctrl);
            };
            if (scenario_->freeway.required_room_relative) {  // V-14
                checks.progress_probe = [&](const Route& r, const std::string& id, double gap, double front, double horizon, double center) {
                    const RoomResult res = query_room_ahead(occupied, meta, owners, r, id, front, horizon, gap);
                    return ProgressProbe{res.room, checks.control_room(r, front, horizon, center), res.has_leader && res.leader.has_kinematics,
                                         res.leader.speed_mps, res.leader.braking_mps2};
                };
            }

            // --driven: say which changes would be taken, before anything of this tick is decided for the car.
            if (own && !had_lc) {
                DrivenReport::offer(driven_offers_, *driven_zones, agent, scenario_->network, meta, ActiveRestrictions{}, tick_, dt, checks, nullptr);
                if (scenario_->lane_changes) {
                    DrivenReport::offer(driven_offers_, *scenario_->lane_changes, agent, scenario_->network, meta, next_restrictions,
                                        tick_, dt, checks, nullptr);
                }
            }

            bool started_by_policy = false;
            if (has_req) {
                const bool mine = own && driven_zones->knows(req_it->second);
                const auto res = (mine || !scenario_->lane_changes ? driven_zones : scenario_->lane_changes.get())->plan_policy(
                    agent, req_it->second, scenario_->network, meta, mine ? ActiveRestrictions{} : planning_restrictions,
                    tick_, dt, checks, events);
                if (res.started) {
                    lc_outcomes.emplace(agent.id, RequestOutcome{req_it->second, "started", {}});
                    started_by_policy = true;
                } else {
                    lc_outcomes.emplace(agent.id, RequestOutcome{req_it->second, "deferred", res.defer_reason});
                }
            }
            if (!started_by_policy && has_lane_changes) {
                scenario_->lane_changes->plan(
                    agent, scenario_->network, meta, active_restrictions_,
                    tick_, dt, checks, events);
            }
            if (agent.has_lane_change && !had_lc) {
                occupy_lane_change(occupied, meta, owners, agent, agent.position, true);
            }
        }
    }

    MergeOwners merge_start_owners = merge_owners;
    if (scenario_->phase_1b && scenario_->merge_guard) {
        struct Contender {
            const Agent* agent;
            bool unstoppable;
            double distance;
        };
        std::unordered_map<std::string, Contender> contenders;
        for (const auto& agent : agents_) {
            const double front = agent.position + agent.profile.length_m / 2.0;
            const double next = std::min(agent.cruise_mps, agent.speed + agent.profile.acceleration_mps2 * dt);
            const double braking = braking_capability(agent.profile, true, driving_weather(*scenario_, agent, tick_).grip);
            const double reach = next * dt + braking_distance(next, braking, dt);
            for (const auto& region : scenario_->merge_guard->regions_for(agent.route, agent.type)) {
                if (region.start > front + reach + kTolerance) break;
                if (region.approach.empty() || front > region.start + kTolerance ||
                    merge_start_owners.count(region.target)) continue;
                const double distance = std::max(0.0, region.start - front);
                const bool unstoppable = braking_distance(agent.speed, braking, dt) > distance + kTolerance;
                auto [it, inserted] = contenders.emplace(region.target, Contender{&agent, unstoppable, distance});
                const auto& old = it->second;
                if (!inserted && (unstoppable != old.unstoppable ? unstoppable :
                    std::tie(distance, agent.request_tick, agent.id) <
                    std::tie(old.distance, old.agent->request_tick, old.agent->id))) {
                    it->second = {&agent, unstoppable, distance};
                }
            }
        }
        for (const auto& [target, contender] : contenders) {
            merge_start_owners.emplace(target, MergeOwner{contender.agent->id});
        }
    }

    struct SteppedAgent {
        Agent agent;
        Pose start_pose;
        Pose end_pose;
        bool exited = false;
        bool exit_boundary = false;
        bool collided = false;
    };
    std::vector<SteppedAgent> stepped;
    stepped.reserve(agents_.size());

    const bool need_endpoint_bodies = scenario_->endpoint_admission &&
        (!queues_.empty() || !incoming_requests.empty() ||
         (cursor_ < scenario_->requests.size() && scenario_->requests[cursor_].tick == tick_ + 1));

    auto is_controlled_longitudinal = [&](const Agent& a) {
        return returned_ids.count(a.id) > 0 ||
               actions.accelerations.count(a.id) > 0 ||
               actions.target_speeds.count(a.id) > 0;
    };
    const auto arbiter_cap_for = [&](const Agent& agent) -> std::optional<double> {
        const auto found = arbiter_caps.find(agent.id);
        return found == arbiter_caps.end() ? std::nullopt : std::optional<double>(found->second);
    };
    const auto driver_caps = perception_.advance(scenario_->perception, agents_, next_tick, events);
    BareJunctionDecision bare;
    const auto bare_cap_for = [&](const Agent& agent) {
        const auto found = bare.caps.find(agent.id);
        return found == bare.caps.end() ? inf : found->second;
    };
    // V-05: cooperative_yield caps (empty, and nothing computed, with the switch off).
    const YieldCaps yield_caps = scenario_->freeway.cooperative_yield ? compute_yield_caps(agents_, dt) : YieldCaps{};
    const auto yield_cap_for = [&](const Agent& agent) {
        const auto found = yield_caps.find(agent.id);
        return found == yield_caps.end() ? inf : found->second;
    };
    const auto motion_cap = [&](const Agent& agent) {
        const auto external = actions.speed_caps.find(agent.id);
        const auto driver = driver_caps.find(agent.id);
        // V-18: gap seeking drops back (never set with the key off)
        const double seek_cap = agent.has_lane_change_intent && agent.lane_change_intent.has_seek_cap && !agent.has_lane_change ? agent.lane_change_intent.seek_speed_cap : inf;
        return std::min({external == actions.speed_caps.end() ? inf : external->second, yield_cap_for(agent), seek_cap,
            arbiter_cap_for(agent).value_or(inf), bare_cap_for(agent), driver == driver_caps.end() ? inf : driver->second,
            agent.failure ? agent.failure->cap : inf, held_behind.count(agent.id) ? 0.0 : inf});
    };
    auto through_held = through_holds(*scenario_, signal_states_, agents_, tick_);
    auto control_plan = plan_junctions(*scenario_, signal_states_, agents_, occupied, meta, owners,
        junction_last_pass_,junction_alternating_,through_held);
    control_plan.through_held = std::move(through_held);
    control_plan.exogenous_sources = std::move(exogenous_sources);
    control_plan.intrusion_actors = std::move(intrusion_actors);
    control_plan.intrusion_owners = std::move(intrusion_owners);
    junction_alternating_ = control_plan.junction_alternating;
    control_plan.tick = tick_;
    if (scenario_->start_response) control_plan.start_state = &start_state_;  // v0.9 T11
    if (scenario_->yellow_decision) control_plan.yellow_state = &yellow_state_;  // v0.9 T12
    plan_yield_approaches(control_plan,*scenario_,signal_states_,agents_,occupied,meta,owners);
    if (scenario_->crossing) for (const auto& agent : agents_) control_plan.by_id.emplace(agent.id, &agent);
    if (!scenario_->lane_drops.empty()) plan_lane_drops(control_plan,*scenario_,signal_states_,agents_,occupied,meta,owners,
        lane_drop_states_,tick_);
    if (!scenario_->emergency_passages.empty() && !emergency_warnings_.empty()) {
        for (const auto& driver : agents_) {
            const auto& part = route_part_at(driver.route,driver.position);
            const auto& lane = part.segment->location.lane_id;
            const auto found = scenario_->emergency_passages.find(lane);
            if (found == scenario_->emergency_passages.end() || driver.has_lane_change || driver.failure) continue;
            const auto& passage = found->second;
            const double station = driver.position-part.offset;
            if (station < passage.from || station > passage.until-10) continue;
            for (const auto& responder : agents_) {
                const auto warning = emergency_warnings_.find({driver.id,responder.id});
                if (warning == emergency_warnings_.end() || !warning->second.ready || responder.failure) continue;
                const auto& source = route_part_at(responder.route,responder.position);
                const double difference = station-(responder.position-source.offset);
                if (source.segment != part.segment || difference < -6 || difference > 45) continue;
                if (difference < 0 && driver.emergency_passage.empty()) continue;
                if (passage.adjacent.empty()) {
                    if (passage.width < driver.profile.width_m+responder.profile.width_m+0.35) continue;
                    control_plan.emergency_orders.emplace(responder.id,PassageOrder{&passage,&responder,true});
                }
                control_plan.emergency_orders.emplace(driver.id,PassageOrder{&passage,&responder,false});
                break;
            }
        }
    }
    for (const auto& crossing : scenario_->rail_crossings) {
        auto before = rail_at(crossing,tick_);
        auto now = rail_at(crossing,next_tick);
        if (before.phase != now.phase) {
            auto& event = events.emplace_back();
            event.type = "rail_crossing_phase";
            event.rail_crossing = crossing.id;
            event.rail_phase = now.phase;
        }
        for (const auto& train : crossing.trains) {
            if (train.enter != next_tick) continue;
            auto& event = events.emplace_back();
            event.type = "rail_crossing_train_enter";
            event.rail_crossing = crossing.id;
            event.train_id = train.id;
        }
        control_plan.rail_crossings.push_back(std::move(now));
    }
    control_plan.road_limits = std::move(incident_limits);
    control_plan.closed_lanes = std::move(scheduled_closed);
    if (scenario_->abreast_swept) swept_holds(control_plan, *scenario_, agents_);
    else if (scenario_->abreast_clearance_m) abreast_holds(control_plan, *scenario_, agents_);
    if (scenario_->emergency_response && !emergency_signals_.empty()) {
        const auto& config = *scenario_->emergency_response;
        for (const auto& agent : agents_) {
            const auto sign = emergency_signals_.find(agent.id);
            if (sign == emergency_signals_.end() || !sign->second.active ||
                !sign->second.lights || !sign->second.siren || agent.failure) continue;
            if (config.all_way_priority) control_plan.emergency_stop_priority.insert(agent.id);
            const double front = agent.position+agent.profile.length_m/2;
            for (const auto& tr : agent.route.transitions) {
                if (tr.entry+kTolerance < front) continue;
                if (tr.entry-front > config.auditory_range) break;
                const auto key = scenario_->permit_by_movement.find(tr.movement_id);
                if (key == scenario_->permit_by_movement.end()) break;
                const auto& permit = scenario_->permits[key->second];
                const bool managed = std::any_of(config.controllers.begin(),config.controllers.end(),[&](const auto& controller) {
                    return std::find(controller.groups.begin(),controller.groups.end(),permit.signal_group_id) != controller.groups.end();
                });
                const auto signal = signal_states_.find(permit.signal_group_id);
                if (!managed && signal != signal_states_.end() && signal->second.fail_safe_id.empty() &&
                    signal->second.fault_id.empty() && (config.preemption || rule_state(signal->second.state) == "red")) {
                    control_plan.emergency_red.emplace(agent.id,permit.key);
                }
                break;
            }
        }
    }
    if (!emergency_priority_.empty()) {
        const auto& controllers = scenario_->emergency_response->controllers;
        const auto requests = [&](const EmergencyController& controller,const std::string& specific) -> EmergencySignalPhase {
            for (const auto& agent : agents_) {
                const auto signal = emergency_signals_.find(agent.id);
                if ((!specific.empty() && agent.id != specific) || signal == emergency_signals_.end() ||
                    !signal->second.active || !signal->second.lights || !signal->second.siren || agent.failure) continue;
                const double front = agent.position + agent.profile.length_m/2;
                for (const auto& tr : agent.route.transitions) {
                    if (tr.exit+agent.profile.length_m+kTolerance < front) continue;
                    if (tr.entry-front > scenario_->emergency_response->auditory_range) break;
                    const auto found = scenario_->permit_by_movement.find(tr.movement_id);
                    if (found == scenario_->permit_by_movement.end()) break;
                    const auto& permit = scenario_->permits[found->second];
                    if (std::find(controller.groups.begin(),controller.groups.end(),permit.signal_group_id) != controller.groups.end()) {
                        return {controller.id,agent.id,tr.movement_id,permit.signal_group_id,{},0,{}};
                    }
                    break;
                }
            }
            return {};
        };
        for (std::size_t i = 0; i < controllers.size(); ++i) {
            const auto& controller = controllers[i];
            auto& state = emergency_priority_[i];
            const auto request = requests(controller,state.agent);
            const auto previous = state.phase;
            const auto set_phase = [&](const char* phase) {
                state.phase = phase;
                state.started = next_tick;
                state.displays.clear();
                for (const auto& group : controller.groups) state.displays[group] = "red";
            };
            if (state.phase.empty() && !request.agent.empty()) {
                state = request;
                set_phase("yellow");
                bool yellow = false;
                for (const auto& group : controller.groups) {
                    const auto details = std::find_if(scenario_->signal_groups.begin(),scenario_->signal_groups.end(),
                        [&](const auto& row){ return row.id == group; });
                    if (details != scenario_->signal_groups.end() && !details->movement_ids.empty() &&
                        rule_state(signal_states_.at(group).state) != "red") {
                        state.displays[group] = "yellow";
                        yellow = true;
                    }
                }
                if (!yellow) set_phase("all_red");
            } else if (state.phase == "yellow" && next_tick-state.started >= controller.yellow) {
                set_phase("all_red");
            } else if (state.phase == "release_yellow" && next_tick-state.started >= controller.yellow) {
                set_phase("recovery_all_red");
            } else if (state.phase == "granted" && request.agent.empty()) {
                set_phase("release_yellow");
                state.displays[state.group] = "yellow";
            } else if (state.phase == "all_red" || state.phase == "recovery_all_red") {
                const bool grant = state.phase == "all_red" && !request.agent.empty();
                const auto limit = grant ? controller.clearance : controller.recovery;
                const auto managed = [&](const std::string& group) {
                    return std::find(controller.groups.begin(),controller.groups.end(),group) != controller.groups.end();
                };
                bool occupied = false;
                for (const auto& [key,owners] : movement_reservations) {
                    occupied |= !owners.empty() && managed(scenario_->permits[key].signal_group_id);
                }
                for (std::size_t crossing = 0; crossing < scenario_->crosswalks.size(); ++crossing) {
                    occupied |= crosswalk_state_[crossing].walker.request && managed(scenario_->crosswalks[crossing].signal);
                    occupied |= crowd_.occupies(crossing) && managed(scenario_->crosswalks[crossing].signal);
                }
                if (!occupied && next_tick-state.started >= limit) {
                    if (grant) {
                        set_phase("granted");
                        state.displays[state.group] = "green";
                    } else state = {};
                }
            }
            if (state.phase != previous) {
                auto& event = events.emplace_back();
                event.type = "emergency_signal_priority_phase";
                event.emergency_priority = state;
                if (state.phase.empty()) {
                    event.emergency_priority->id = controller.id;
                    event.emergency_priority->phase = "normal";
                    event.emergency_priority->started = next_tick;
                }
            }
        }
        apply_emergency_signals(next_tick);
    }
    std::vector<Walker> previous_walkers;
    if (scenario_->phase_1b) {
        previous_walkers.reserve(crosswalk_state_.size());
        for (const auto& state : crosswalk_state_) previous_walkers.push_back(state.walker);
    }
    priority_.gates.clear();
    control_plan.blocked_crossings = advance_crosswalks(next_tick, movement_reservations, events);
    control_plan.walker_gates = &priority_.gates;
    // Scenario walkers are stationary leaders along the road axis, even as they move across it.
    for (std::size_t i = 0; i < previous_walkers.size(); ++i) {
        const auto& walker = crosswalk_state_[i].walker;
        if (!walker.request) continue;
        const auto& previous = previous_walkers[i];
        const auto& crossing = scenario_->crosswalks[i];
        const int direction = walker.leg().direction;
        const auto to = crosswalk_pose(crossing, direction, walker.position);
        const auto from = previous.request == walker.request && previous.stage == walker.stage
            ? crosswalk_pose(crossing, direction, previous.position) : to;
        for (const auto& hit : project_swept_box(from.position_m, from.yaw_rad, to.position_m, to.yaw_rad,
                 kWalkerSize, kWalkerSize, kWalkerHeight)) {
            reserve_projected_obstacle(occupied, meta, owners, walker.request->id, "pedestrian",
                proj_seg_ptrs_[hit.segment]->key, hit.from, hit.until, false, false, false,
                {hit.min_lateral, hit.max_lateral, 0});
        }
    }
    for (std::size_t i = 0; scenario_->phase_1b && crowd_.on() && i < scenario_->crosswalks.size(); ++i) {  // V7-01: the crowd's walkers
        for (const auto& walker : crowd_.walkers(i)) {
            const auto to = crowd_.pose(scenario_->crosswalks[i], walker);
            const auto from = crowd_.pose(scenario_->crosswalks[i], walker, true);
            for (const auto& hit : project_swept_box(from.position_m, from.yaw_rad, to.position_m, to.yaw_rad,
                     kWalkerSize, kWalkerSize, kWalkerHeight)) {
                reserve_projected_obstacle(occupied, meta, owners, walker.request->id, "pedestrian",
                    proj_seg_ptrs_[hit.segment]->key, hit.from, hit.until, false, false, false,
                    {hit.min_lateral, hit.max_lateral, 0});
            }
        }
    }
    const double no_eta = std::numeric_limits<double>::infinity();
    control_plan.single_lane_permission.resize(scenario_->single_lanes.size(), -1);
    const auto plan_section = [&](SingleLaneState& state, const std::array<double, 2>& eta, int busy,
        bool uncontrolled, int uphill, int64_t max_convoy, int64_t clearance_ticks, int response = 0) {
        int ready = 0;
        for (int side = 0; side < 2; ++side) {
            if (std::isfinite(eta[side])) {
                ready |= 1 << side;
                if (state.ready_since[side] < 0) state.ready_since[side] = tick_;
            } else {
                state.ready_since[side] = -1;
            }
        }
        const double row[single_lane_input_stride]{
            static_cast<double>(ready), static_cast<double>(busy), static_cast<double>(response), static_cast<double>(uphill),
            static_cast<double>(state.last_served), static_cast<double>(uncontrolled),
            static_cast<double>(state.committed), static_cast<double>(max_convoy), static_cast<double>(state.occupied),
            state.last_clear, static_cast<double>(clearance_ticks), state.ready_since[0], state.ready_since[1], eta[0], eta[1],
        };
        double result[single_lane_output_stride]{};
        junction::plan_single_lane_sections(row, 1, tick_, result);
        state.permission = static_cast<int>(result[0]);
        state.last_clear = result[2];
        state.occupied = busy != 0;
        if (result[3] != 0) state.committed = 0;
    };
    const auto approach = [&](const Agent& agent, double gap, double lookahead, double& eta) {
        if (gap < -kTolerance || gap > lookahead) return;
        const double front = agent.position + agent.profile.length_m / 2;
        if (query_room_ahead(occupied, meta, owners, agent.route, agent.id, front, std::max(0.0, gap), 0).room < gap - kTolerance) return;
        eta = std::min(eta, approach_eta(*scenario_, agent, std::max(0.0, gap)));
    };
    const auto publish_phase = [&](std::size_t index, int previous, int permission) {
        const auto& section = scenario_->single_lanes[index];
        control_plan.single_lane_permission[index] = permission;
        if (previous == permission) return;
        WorldEvent event;
        event.type = "single_lane_phase";
        event.section_id = section.id;
        event.joint_control_id = section.joint_id;
        event.control_source = section.source;
        if (permission >= 0) event.movement_id = section.movements[permission];
        events.push_back(std::move(event));
    };
    for (std::size_t i = 0; i < scenario_->single_lanes.size(); ++i) {
        const auto& section = scenario_->single_lanes[i];
        if (section.joint_control >= 0) continue;
        auto& state = single_lane_state_[i];
        std::array<double, 2> eta{no_eta, no_eta};
        std::array<std::vector<const Agent*>, 2> heads;
        for (const auto& agent : agents_) {
            const double front = agent.position + agent.profile.length_m / 2;
            for (const auto& tr : agent.route.transitions) {
                const int side = tr.movement_id == section.movements[0] ? 0 : tr.movement_id == section.movements[1] ? 1 : -1;
                if (side < 0) continue;
                double arrival = no_eta;
                // v0.3 interaction: a car past the hold line that has not entered the section still asks for the permission (it holds there, see gate_ahead).
                const double to_line = tr.entry - section.setback - front;
                const bool crossed = interaction.longitudinal() && to_line < -kTolerance && front <= tr.entry + kTolerance;
                approach(agent, crossed ? 0.0 : to_line, section.lookahead, arrival);
                eta[side] = std::min(eta[side], arrival);
                if (!section.response_roles.empty() && std::isfinite(arrival)) heads[side].push_back(&agent);
            }
        }
        int busy = 0;
        for (int side = 0; side < 2; ++side) {
            const auto found = movement_reservations.find(scenario_->permit_by_movement.at(section.movements[side]));
            if (found != movement_reservations.end() && !found->second.empty()) busy |= 1 << side;
        }
        const int previous = state.permission;
        int response = 0;
        for (int side = 0; side < 2; ++side) {
            for (const auto* head : heads[side]) {
                if (std::find(section.response_roles.begin(), section.response_roles.end(), head->response_role) ==
                    section.response_roles.end()) continue;
                if (section.source == "uncontrolled") {
                    const auto signal = emergency_signals_.find(head->id);
                    if (signal == emergency_signals_.end() || !signal->second.active ||
                        !signal->second.siren || !signal->second.lights || heads[1 - side].empty()) continue;
                    const bool ready = std::all_of(heads[1 - side].begin(), heads[1 - side].end(), [&](const auto* other) {
                        const auto warning = emergency_warnings_.find({other->id, head->id});
                        return warning != emergency_warnings_.end() && warning->second.ready;
                    });
                    if (!ready) continue;
                }
                response |= 1 << side;
                break;
            }
        }
        plan_section(state, eta, busy, section.source == "uncontrolled", section.uphill,
            section.max_convoy, section.clearance_ticks, response);
        publish_phase(i, previous, state.permission);
    }
    for (std::size_t i = 0; i < scenario_->joint_single_lanes.size(); ++i) {
        const auto& group = scenario_->joint_single_lanes[i];
        auto& state = joint_single_lane_state_[i];
        std::array<double, 2> eta{no_eta, no_eta};
        int busy = 0;
        for (int side = 0; side < 2; ++side) {
            for (const auto& agent : agents_) {
                const auto span = joint_single_lane_span(group, side, agent.route);
                if (!span) continue;
                const double half = agent.profile.length_m / 2;
                const double front = agent.position + half;
                if (front > span->first + kTolerance && agent.position - half < span->second - kTolerance) busy |= 1 << side;
                approach(agent, span->first - front, group.lookahead[side], eta[side]);
            }
        }
        const int previous = state.permission;
        plan_section(state, eta, busy, true, group.uphill, group.max_convoy, group.clearance_ticks);
        for (std::size_t j = 0; j < scenario_->single_lanes.size(); ++j) {
            const auto& section = scenario_->single_lanes[j];
            if (section.joint_control != static_cast<int>(i)) continue;
            const auto local = [&](int side) {
                return side < 0 ? -1 : section.joint_side[0] == side ? 0 : 1;
            };
            publish_phase(j, local(previous), local(state.permission));
        }
    }

    select_all_way_winners(control_plan, *scenario_, signal_states_, agents_, movement_reservations, occupied, meta, owners, tick_);
    if (!scenario_->left_boxes.empty()) plan_left_boxes(control_plan, *scenario_, signal_states_, agents_, occupied, meta, owners, tick_);
    for (const auto& area : scenario_->waiting_areas) control_plan.waiting_slots.emplace_back(area.slots.size());
    for (const auto& agent : agents_) {
        const auto& box = agent.waiting_area;
        if (box.area >= 0) control_plan.waiting_slots[box.area][box.slot] = true;
    }
    for (const auto& agent : agents_) {
        if (!agent.waiting_transfer) continue;
        const auto& next = agent.waiting_transfer->next_box;
        control_plan.waiting_slots[next.area][next.slot] = true;
    }
    choose_waiting_queues(*scenario_, control_plan, meta, agents_, events);
    plan_waiting_transfers(*scenario_, control_plan, occupied, meta, owners, agents_, events);
    if (scenario_->phase_1b && !scenario_->waiting_areas.empty()) {
        std::unordered_set<std::string> open;
        for (const auto& agent : agents_) {
            const auto& box = agent.waiting_area;
            if (box.area < 0 || box.stage != WaitingAreaState::Waiting) continue;
            const auto& area = scenario_->waiting_areas[box.area];
            if (area.requires_new_green && !box.exit_was_non_green) continue;
            const auto gate = gate_ahead(agent.route, agent.id, agent.type, agent.profile.length_m, agent.profile.gap_m, *scenario_, tick_, signal_states_,
                movement_reservations, box.exit_line, 0, occupied, meta, owners, false, &agent, &control_plan);
            if (gate.reason.empty()) open.insert(agent.id);
        }
        for (const auto& agent : agents_) {
            if (!open.count(agent.id)) continue;
            const auto& area = scenario_->waiting_areas[agent.waiting_area.area];
            const auto& conflicts = scenario_->permits[scenario_->permit_by_movement.at(area.exit_movement)].conflict_keys;
            for (const auto& other : agents_) {
                const auto& box = other.waiting_area;
                if (box.area < 0 || &other == &agent || box.stage == WaitingAreaState::Entering || box.stage == WaitingAreaState::Transferring) continue;
                const auto& other_area = scenario_->waiting_areas[box.area];
                const auto key = scenario_->permit_by_movement.at(other_area.exit_movement);
                if (std::find(conflicts.begin(), conflicts.end(), key) == conflicts.end()) continue;
                if (box.stage != WaitingAreaState::Waiting || (open.count(other.id) &&
                    std::tie(other.request_tick, other.id) < std::tie(agent.request_tick, agent.id))) {
                    control_plan.waiting_exit_holds.insert(agent.id);
                    break;
                }
            }
        }
    }
    if (!scenario_->bare_junction_exits.empty()) {
        const auto braking_for = [&](const Agent& agent) {
            return braking_capability(agent.profile, true, driving_weather(*scenario_, agent, tick_).grip);
        };
        bare = bare_junction_.plan(*scenario_, agents_, control_plan.closed_lanes, braking_for,
            [&](const Agent& agent, double horizon) -> std::optional<BareJunctionLeader> {
                const double headway = leader_headway(*scenario_, inf, &agent.profile);
                const double front = agent.position + agent.profile.length_m / 2;
                const auto room = query_room_ahead(occupied, meta, owners, agent.route, agent.id,
                    front, horizon + headway * agent.cruise_mps, agent.profile.gap_m);
                if (!room.has_leader) return std::nullopt;
                return BareJunctionLeader{room.raw, room.leader.id, braking_for(agent), headway};
            }, events, unseen);
        for (const auto& [agent, entry] : bare.sweeps) {
            const double half = agent->profile.length_m / 2, front = agent->position + half;
            const double step = std::min(agent->cruise_mps, agent->speed + agent->profile.acceleration_mps2 * dt) * dt;
            const double travel = std::min(step, query_room_ahead(occupied, meta, owners, agent->route,
                agent->id, front, step, agent->profile.gap_m).room);
            if (front + travel <= entry + kTolerance) continue;
            reserve_footprint(occupied, meta, owners, agent->id, agent->type, agent->route,
                agent->position - half, agent->position + travel + half, track_leader, agent->speed,
                agent->profile.braking_mps2, agent->profile.gap_m, agent->cruise_mps,
                agent->profile.acceleration_mps2, std::min(2.0, agent->profile.braking_mps2),
                lateral_bounds(*scenario_, agent->profile.width_m, agent->lateral_offset_m, agent->lateral_offset_m));
        }
    }
    const bool has_stop_rules = std::any_of(scenario_->permits.begin(), scenario_->permits.end(),
        [](const auto& permit) { return !permit.stop_control_id.empty(); });
    const bool flashing_stop = std::any_of(signal_states_.begin(),signal_states_.end(),
        [](const auto& row) { return row.second.state == "flashing_red"; });
    const auto needs_interaction_scalar = [&](const Agent& a) {
        if (!a.interaction_response) return false;
        const auto& response = *a.interaction_response;
        if (response.brake_mps2 > 0 || !response.pending.empty() || a.has_lane_change) return true;
        if (interaction.jerk && (!a.route.transitions.empty() || has_receiving || a.speed > motion_cap(a) ||
            scenario_->any_posted_limits() || scenario_->has_weather)) return true;
        const double braking = braking_capability(a.profile, scenario_->phase_1b,
            driving_weather(*scenario_, a, tick_).grip);
        const double speed = std::max(a.speed, a.cruise_mps);
        const double horizon = speed * (dt + std::max(leader_headway(*scenario_, speed, &a.profile),
            interaction.response_buffer(response.traits, braking))) + speed * speed / (2 * braking);
        const auto ahead = query_room_ahead(occupied, meta, owners, a.route, a.id,
            a.position + a.profile.length_m / 2, horizon, a.profile.gap_m);
        if (ahead.has_leader && ahead.raw <= horizon + a.profile.gap_m) return true;
        return !intrusion_candidates(*scenario_, a, control_plan, a.position + a.profile.length_m / 2, horizon).empty();
    };
    auto can_batch = [&](const Agent& a) {
        if (a.lateral || actions.lateral_targets.count(a.id) || needs_interaction_scalar(a)) return false;
        if (a.id == scenario_->driven_id && (driven_body_ || !actions.driven_controls.empty())) return false;
        if (a.id == scenario_->driven_id && a.lateral_offset_m != 0 && !scenario_->interaction.lateral) return false;
        if (scenario_->signal_stop || scenario_->start_response || scenario_->yellow_decision || !scenario_->short_links.empty()) return false;  // v0.9 T11, T12: these live on the scalar path only
        if ((a.profile.comfort_decel_mps2 > 0 && a.profile.comfort_decel_mps2 < a.profile.braking_mps2) ||
            (a.profile.desired_speed_factor > 0 && a.profile.desired_speed_factor != 1.0 && scenario_->any_posted_limits())) return false;  // v0.9 T12: D15, D32 traits that change the plan
        if (!control_plan.emergency_red.empty() || !emergency_priority_.empty() || scenario_->has_yield_rules || flashing_stop || !scenario_->path_conflicts.empty() || !scenario_->rail_crossings.empty() || scenario_->follow_in_junction || a.parking || a.failure || a.transit_index < a.transit_stops.size() || scenario_->stop_compliance || a.red_entry || !scenario_->emergency_passages.empty()) return false;
        return scenario_->crosswalks.empty() && incident_blocks.empty() && control_plan.road_limits.empty() && control_plan.closed_lanes.empty() && scenario_->single_lanes.empty() && scenario_->waiting_areas.empty() && scenario_->left_boxes.empty() && scenario_->lane_filtering.empty() && scenario_->junctions.empty() && !has_stop_rules && !a.has_lane_change && !a.has_lane_change_intent && !a.required_transfer &&
               !is_controlled_longitudinal(a) && !(scenario_->phase_1b && scenario_->merge_guard && !scenario_->merge_guard->empty());
    };
    auto receiving_counter_for = [&](const Agent& a) -> int64_t* {
        if (!has_receiving) return nullptr;
        if (!a.boundary_external || !actions.has_receiving_groups) return &receiving_slot_pool[0];
        auto it = receiving_key_by_agent.find(a.id);
        return it == receiving_key_by_agent.end() ? &receiving_slot_pool[1] : &receiving_slot_pool[it->second];
    };
    auto receiving_key_for = [&](const Agent& a) -> double {
        if (!has_receiving) return -1.0;
        if (!a.boundary_external || !actions.has_receiving_groups) return 0.0;
        auto it = receiving_key_by_agent.find(a.id);
        return it == receiving_key_by_agent.end() ? 1.0 : static_cast<double>(it->second);
    };

    if (scenario_->phase_1b && !merge_arbiter_.members().empty()) {
        std::unordered_map<std::string, int64_t> request_ticks;
        for (const auto& agent : agents_) {
            request_ticks.emplace(agent.id, agent.request_tick);
            if (merge_arbiter_.members().count(agent.id) == 0) continue;
            occupied.add_step_start_reader(owners.key_for(agent.id));
            if (agent.has_lane_change || agent.waiting_area.area >= 0) continue;
            const double half = agent.profile.length_m / 2;
            const double braking = braking_capability(agent.profile, true, driving_weather(*scenario_, agent, tick_).grip);
            const double lower = std::max(0.0, agent.speed - braking * dt);
            const double upper = std::min(agent.cruise_mps, agent.speed + agent.profile.acceleration_mps2 * dt);
            const double travel = std::min(upper, std::max(lower, motion_cap(agent))) * dt;
            reserve_footprint(occupied, meta, owners, agent.id, agent.type, agent.route,
                agent.position - half, agent.position + half + travel, track_leader, lower, braking,
                agent.profile.gap_m, agent.cruise_mps, agent.profile.acceleration_mps2, std::min(2.0, braking),
                lateral_bounds(*scenario_, agent.profile.width_m, agent.lateral_offset_m, agent.lateral_offset_m));
        }
        for (auto& [segment, rows] : meta) {
            std::vector<std::size_t> order(rows.size());
            std::iota(order.begin(), order.end(), 0);
            std::stable_sort(order.begin(), order.end(), [&](auto i, auto j) {
                const auto& a = rows[i];
                const auto& b = rows[j];
                const auto key = [&](const auto& row) {
                    const auto found = request_ticks.find(row.id);
                    return std::tuple{row.from, found == request_ticks.end(),
                        found == request_ticks.end() ? int64_t{0} : found->second, std::string_view(row.id)};
                };
                return key(a) < key(b);
            });
            occupied.freeze_segment(segment, order);
            auto original = std::move(rows);
            rows.reserve(order.size());
            for (const auto index : order) rows.push_back(std::move(original[index]));
        }
    }

    std::size_t order = 0;
    while (order < agents_.size()) {
        if (!can_batch(agents_[order])) {
            Agent& agent = agents_[order];
            const Pose& start_p = start_poses[order];
            if (returned_ids.count(agent.id) > 0) {
                AppliedActionEntry entry;
                entry.agent_id = agent.id;
                entry.speed_mps = 0.0;
                entry.acceleration_mps2 = 0.0;
                entry.reason = "physics_return";
                applied.push_back(std::move(entry));
                stepped.push_back(SteppedAgent{agent, start_p, compute_agent_pose(agent, false), false, false, false});
                ++order;
                continue;
            }

            if (!agent.road_incident_ids.empty()) {
                Agent held = agent;
                held.speed = 0;
                held.lateral_velocity_mps = 0;
                held.wait = "road_failure";
                held.wait_vehicle.clear();
                held.wait_movement.clear();
                held.wait_light.clear();
                AppliedActionEntry entry;
                entry.agent_id = agent.id;
                entry.acceleration_mps2 = -agent.speed / dt;
                entry.reason = "road_failure_hold";
                applied.push_back(std::move(entry));
                stepped.push_back(SteppedAgent{std::move(held), start_p, start_p, false, false, false});
                ++order;
                continue;
            }

            const auto acc_it = actions.accelerations.find(agent.id);
            const auto tgt_it = actions.target_speeds.find(agent.id);
            const auto cap_it = actions.speed_caps.find(agent.id);
            const bool has_acc = acc_it != actions.accelerations.end();
            const bool has_tgt = tgt_it != actions.target_speeds.end();
            const bool has_cap = cap_it != actions.speed_caps.end();
            bool b_exit = false;
            int64_t* rec_ptr = receiving_counter_for(agent);

            const bool pedals = agent.id == scenario_->driven_id && (driven_body_ || !actions.driven_controls.empty());
            if (pedals) {
                if (const auto control = actions.driven_controls.find(agent.id); control != actions.driven_controls.end()) {
                    if (!driven_body_) {
                        const auto at = compute_agent_pose(agent);
                        driven_body_ = driven_engage(*scenario_, agent, at.position_m, at.yaw_rad, effective_height(agent.profile));
                    }
                    driven_body_->control = control->second;
                }
            }
            const auto lateral_target = actions.lateral_targets.find(agent.id);
            const bool can_steer = !pedals && !agent.has_lane_change && agent.waiting_area.area < 0 &&
                !agent.failure && agent.emergency_passage.empty();
            const bool scripted_lateral = lateral_target != actions.lateral_targets.end();
            // --driven without closed_loop.interaction.lateral: moved over within its lane (DrivenReport::hold), no lateral dynamics.
            const bool held = !pedals && !scenario_->interaction.lateral && agent.id == scenario_->driven_id;
            if (can_steer && scripted_lateral && !held) ensure_lateral_state(agent);
            Agent updated = pedals ? advance_driven_agent(*driven_body_, agent, *scenario_, signal_states_, occupied, meta, owners,
                    merge_owners, movement_reservations, tick_, events, control_plan, rec_ptr, has_receiving, &b_exit)
                : agent.waiting_transfer
                ? advance_waiting_transfer(agent, *scenario_, control_plan, motion_cap(agent), meta, tick_, events)
                : (has_acc || has_tgt) ? advance_controlled_agent(
                    agent, *scenario_, has_acc, has_acc ? acc_it->second : 0.0,
                    has_tgt, has_tgt ? tgt_it->second : 0.0,
                    occupied, meta, owners, merge_owners, movement_reservations, tick_, events,
                    std::min(arbiter_cap_for(agent).value_or(inf), bare_cap_for(agent)), rec_ptr, has_receiving, &b_exit)
                : advance_scalar_agent(
                    agent, *scenario_, signal_states_, occupied, meta, owners,
                    merge_owners, merge_start_owners, movement_reservations, tick_, events,
                    control_plan, motion_cap(agent), rec_ptr, has_receiving, &b_exit, scripted_lateral);

            if (can_steer && updated.sidestep) ensure_lateral_state(updated);
            if (updated.lateral) {
                const auto& part = route_part_at(agent.route, agent.position);
                double target = 0.0;
                if (can_steer && scripted_lateral) target = lateral_target->second;
                else if (can_steer && updated.sidestep) target = updated.sidestep->offset;
                const double travel = std::max(0.0, updated.position - agent.position);
                const auto weather = driving_weather(*scenario_, agent, tick_);
                const auto lane_width = !scripted_lateral && updated.sidestep &&
                    part.segment->location.kind == SegmentLocation::Kind::Lane
                    ? scenario_->network.lane_width(part.segment->location.lane_id) : std::nullopt;
                updated.lateral->advance(part, agent.position, target, travel, dt, weather.grip, lane_width);
                if (travel > 0 && updated.position < part.end - kTolerance) {
                    updated.position = std::clamp(part.offset + updated.lateral->station(), agent.position, part.end);
                }
                updated.lateral_offset_m = updated.lateral->axle.d_out;
                updated.lateral_velocity_mps = (updated.lateral_offset_m - agent.lateral_offset_m) / dt;
            }
            if (held && !updated.lateral) {
                DrivenReport::hold(*this, agent, updated, can_steer && scripted_lateral ? lateral_target->second : 0.0);
            }
            if (updated.lateral || (updated.free_pose && updated.free_pose->outside_lane)) {
                reserve_lateral(updated, start_p, compute_agent_pose(updated));
            }

            if (!single_lane_state_.empty()) {
                const double half = agent.profile.length_m / 2;
                for (const auto& tr : agent.route.transitions) {
                    if (tr.entry + kTolerance < agent.position + half) continue;
                    const auto found = scenario_->permit_by_movement.find(tr.movement_id);
                    if (found == scenario_->permit_by_movement.end()) continue;
                    const auto& permit = scenario_->permits[found->second];
                    if (permit.single_lane < 0) continue;
                    const auto& section = scenario_->single_lanes[permit.single_lane];
                    auto& state = section.joint_control < 0 ? single_lane_state_[permit.single_lane] :
                        joint_single_lane_state_[section.joint_control];
                    const int side = section.joint_control < 0 ? permit.single_lane_side : section.joint_side[permit.single_lane_side];
                    if (section.joint_control >= 0 &&
                        tr.movement_id != scenario_->joint_single_lanes[section.joint_control].movements[side].front()) continue;
                    const double line = tr.entry - section.setback;
                    if (agent.position + half <= line + kTolerance && updated.position + half > line + kTolerance) {
                        ++state.committed;
                        if (section.joint_control >= 0) state.occupied = true;
                    }
                    if (updated.position + half > tr.entry + kTolerance) {
                        state.last_served = side;
                        state.ready_since[side] = -1;
                    }
                }
            }

            AppliedActionEntry entry{
                agent.id,
                updated.speed,
                (updated.speed - agent.speed) / dt,
            };
            entry.arbiter_speed_cap_mps = arbiter_cap_for(agent);
            entry.interaction_scalar = needs_interaction_scalar(agent);
            if (lateral_target != actions.lateral_targets.end()) {
                entry.requested_lateral_offset_m = lateral_target->second;
                entry.lateral_offset_m = updated.lateral_offset_m;
                entry.lateral_rate_limited = can_steer && updated.lateral && updated.lateral->rate_limited;
                if ((!updated.lateral && !held) || !can_steer) entry.reason = "lateral_unavailable";
            } else if (updated.lateral && !updated.sidestep && std::abs(updated.lateral_offset_m) < 1e-6 &&
                std::abs(updated.lateral->axle.theta_e) < 1e-6 && std::abs(updated.lateral->axle.kappa) < 1e-6) {
                updated.lateral.reset();
                updated.lateral_offset_m = updated.lateral_velocity_mps = 0;
            }
            if (has_cap) {
                entry.has_requested_speed_cap = true;
                entry.requested_speed_cap_mps = cap_it->second;
            }
            if (has_acc) {
                entry.has_requested_acceleration = true;
                entry.requested_acceleration_mps2 = acc_it->second;
            }
            if (has_tgt) {
                entry.has_requested_target_speed = true;
                entry.requested_target_speed_mps = tgt_it->second;
            }
            auto out_it = lc_outcomes.find(agent.id);
            if (out_it != lc_outcomes.end()) {
                entry.has_lane_change_request = true;
                entry.lane_change_request_zone_id = out_it->second.zone_id;
                entry.lane_change_request_status = out_it->second.status;
                entry.lane_change_request_reason = out_it->second.reason;
            }
            applied.push_back(std::move(entry));

            const bool exited = b_exit || (!updated.parking && !updated.required_transfer && !has_receiving &&
                !(updated.free_pose && !updated.free_pose->on_route) && updated.position >= updated.route.length);
            const Pose end_p = end_traffic_pose(updated, start_p);
            stepped.push_back(SteppedAgent{std::move(updated), start_p, end_p, exited, b_exit, false});
            ++order;
            continue;
        }

        std::size_t run_end = order + 1;
        while (run_end < agents_.size() && can_batch(agents_[run_end])) {
            ++run_end;
        }
        const std::size_t count = run_end - order;

        struct SegmentLeaderRange {
            std::size_t start;
            std::size_t count;
        };
        std::unordered_map<std::size_t, SegmentLeaderRange> segment_ranges;
        std::unordered_map<std::size_t, std::pair<std::size_t, std::size_t>> conflict_ranges;
        std::unordered_map<std::string, std::size_t> merge_keys;
        std::vector<double> parts;
        std::vector<double> leaders;
        std::vector<double> gates;
        std::vector<double> movement_owners;
        std::vector<double> conflicts;
        std::vector<double> reservations;
        std::vector<double> merges;
        std::vector<double> merge_states;
        std::vector<std::string> gate_reasons(count, "queue");
        std::vector<std::string> gate_lights(count);
        std::string driven_gate;  // the movement the driven car's light or turn ban stands at
        std::vector<double> jobs(count * centered_job_stride, 0.0);
        std::size_t sweep_capacity = 0;

        if (!scenario_->permits.empty()) {
            std::unordered_set<std::string> batch_ids;
            batch_ids.reserve(count);
            for (std::size_t k = 0; k < count; ++k) {
                const Agent& agent = agents_[order + k];
                batch_ids.insert(agent.id);
                const double half = agent.profile.length_m / 2.0;
                const double rear = agent.position - half;
                const double front = agent.position + half;
                for (const auto& tr : agent.route.transitions) {
                    if (front <= tr.entry + kTolerance) break;
                    if (tr.movement_id.empty() || rear >= tr.exit - kTolerance) continue;
                    auto pit = scenario_->permit_by_movement.find(tr.movement_id);
                    if (pit == scenario_->permit_by_movement.end()) continue;
                    movement_owners.push_back(static_cast<double>(scenario_->permits[pit->second].key));
                    movement_owners.push_back(owners.key_for(agent.id));
                    movement_owners.push_back(agent.position - tr.entry);
                    movement_owners.push_back(-1.0);
                    movement_owners.push_back(-1.0);
                }
            }
            for (const auto& [mov_key, res_owners] : movement_reservations) {
                for (const auto& owner_id : res_owners) {
                    if (batch_ids.count(owner_id) > 0) continue;
                    movement_owners.push_back(static_cast<double>(mov_key));
                    movement_owners.push_back(owners.key_for(owner_id));
                    movement_owners.push_back(-inf);
                    movement_owners.push_back(-1.0);
                    movement_owners.push_back(-1.0);
                }
            }
        }

        for (std::size_t k = 0; k < count; ++k) {
            const Agent& agent = agents_[order + k];
            const std::size_t part_start = parts.size() / centered_part_stride;

            for (const auto& rp : agent.route.parts) {
                const std::size_t seg_key = rp.segment->key;
                auto range_it = segment_ranges.find(seg_key);
                if (range_it == segment_ranges.end()) {
                    const std::size_t leader_start = leaders.size() / 2;
                    auto meta_it = meta.find(seg_key);
                    const std::size_t seg_count = meta_it == meta.end() ? 0 : meta_it->second.size();
                    if (meta_it != meta.end()) {
                        for (const auto& m : meta_it->second) {
                            leaders.push_back(m.speed_mps);
                            leaders.push_back((scenario_->has_leader_braking && m.has_kinematics) ? m.braking_mps2 : absent);
                        }
                    }
                    range_it = segment_ranges.emplace(seg_key, SegmentLeaderRange{leader_start, seg_count}).first;
                }
                parts.push_back(static_cast<double>(seg_key));
                parts.push_back(rp.offset);
                parts.push_back(rp.end);
                parts.push_back(static_cast<double>(range_it->second.start));
                parts.push_back(static_cast<double>(range_it->second.count));
                parts.push_back(absent);
                parts.push_back(occupied.visible_limit(seg_key, owners.key_for(agent.id))); // VisibleLimit
            }

            const double half = agent.profile.length_m / 2.0;
            const double front = agent.position + half;
            const auto weather = driving_weather(*scenario_, agent, tick_);
            const double braking = braking_capability(agent.profile, scenario_->phase_1b, weather.grip);
            double road_cap = road_speed_limit(
                scenario_->posted_for(agent.type),
                agent.route,
                agent.position - half,
                front,
                std::max(agent.cruise_mps, agent.speed),
                braking,
                dt, nullptr, 1.0, weather.grip, agent.lateral_offset_m);
            if (!scenario_->turn_speed.side_mps2.empty()) road_cap = std::min(road_cap, scenario_->turn_speed.cap(agent.type, agent.route,
                agent.position - half, front, std::max(agent.cruise_mps, agent.speed),
                behaviour::preferred_braking(braking, agent.profile.comfort_decel_mps2, weather.grip), dt, agent.lateral_offset_m));
            const double requested_cap = motion_cap(agent);
            const double min_speed = agent.speed - braking * dt;
            const double free_speed = std::min({
                agent.cruise_mps,
                agent.speed + agent.profile.acceleration_mps2 * weather.grip * dt,
                weather_visibility_limit(weather.sight, agent.speed, braking, dt),
                std::max(min_speed, road_cap),
                std::max(min_speed, requested_cap),
            });
            const double horizon = free_speed * dt + (free_speed * free_speed) / (2.0 * braking);
            const double headway = leader_headway(*scenario_, agent.speed, &agent.profile);

            double gate_gap = inf;
            const std::size_t gate_start = gates.size() / centered_gate_stride;
            std::size_t gate_count = 0;
            const std::size_t reservation_start = reservations.size() / centered_reservation_stride;
            std::size_t reservation_count = 0;

            if (!scenario_->permits.empty() || scenario_->network.has_scheduled_turns()) {
                for (const auto& tr : agent.route.transitions) {
                    if (tr.entry + kTolerance < front) continue;
                    if (tr.entry > front + horizon) break;
                    if (scenario_->network.turn_restricted(tr, agent.type, tick_)) {
                        gate_gap = std::max(0.0, tr.entry - front);
                        gate_reasons[k] = "turn_restriction";
                        if (agent.id == scenario_->driven_id) driven_gate = tr.movement_id.empty() ? tr.next_lane : tr.movement_id;
                        break;
                    }
                    if (tr.movement_id.empty()) continue;
                    auto pit = scenario_->permit_by_movement.find(tr.movement_id);
                    if (pit == scenario_->permit_by_movement.end()) continue;
                    const MovementPermit& permit = scenario_->permits[pit->second];
                    auto sig_it = signal_states_.find(permit.signal_group_id);
                    if (sig_it == signal_states_.end() || !signal_proceeds(sig_it->second.state)) {
                        gate_gap = std::max(0.0, tr.entry - front);
                        gate_reasons[k] = "signal";
                        gate_lights[k] = sig_it == signal_states_.end() ? "unknown" : rule_state(sig_it->second.state);
                        if (agent.id == scenario_->driven_id) driven_gate = tr.movement_id;
                        break;
                    }
                    auto conf_it = conflict_ranges.find(permit.key);
                    if (conf_it == conflict_ranges.end()) {
                        const std::size_t first = conflicts.size() / centered_conflict_stride;
                        for (const std::size_t other_key : permit.conflict_keys) {
                            conflicts.push_back(static_cast<double>(other_key));
                            conflicts.push_back(inf);
                        }
                        conf_it = conflict_ranges.emplace(
                            permit.key, std::make_pair(first, permit.conflict_keys.size())).first;
                    }
                    gates.push_back(tr.entry);
                    gates.push_back(tr.exit);
                    gates.push_back(permit.concurrent_followers ? tr.exit : tr.entry);  // C-106: CheckStart, as corridor-world.mjs:1759
                    gates.push_back(permit.concurrent_followers ? agent.profile.length_m : tr.exit + agent.profile.length_m - tr.entry);
                    gates.push_back(static_cast<double>(permit.key));
                    gates.push_back(static_cast<double>(conf_it->second.first));
                    gates.push_back(static_cast<double>(conf_it->second.second));
                    gates.push_back(-1.0);
                    gates.push_back(0.0);
                    gates.push_back(0.0);
                    ++gate_count;
                }

                const bool has_controlled = std::any_of(
                    agent.route.transitions.begin(), agent.route.transitions.end(),
                    [&](const RouteTransition& tr) {
                        return !tr.movement_id.empty() && scenario_->permit_by_movement.count(tr.movement_id) > 0;
                    });
                if (has_controlled) {
                    reservation_count = agent.route.transitions.size();
                    for (const auto& tr : agent.route.transitions) {
                        auto pit = tr.movement_id.empty()
                            ? scenario_->permit_by_movement.end()
                            : scenario_->permit_by_movement.find(tr.movement_id);
                        const double mov_key = pit == scenario_->permit_by_movement.end()
                            ? -1.0
                            : static_cast<double>(scenario_->permits[pit->second].key);
                        reservations.push_back(tr.entry);
                        reservations.push_back(tr.exit);
                        reservations.push_back(tr.entry);
                        reservations.push_back(mov_key);
                        reservations.push_back(0.0);
                    }
                }
            }

            const std::size_t merge_start = merges.size() / centered_merge_stride;
            std::size_t merge_count = 0;
            if (scenario_->merge_guard && !scenario_->merge_guard->empty()) {
                const double merge_until = std::max(front + horizon, agent.position + free_speed * dt + half) + kTolerance;
                for (const auto& region : scenario_->merge_guard->regions_for(agent.route, agent.type)) {
                    if (region.start > merge_until) break;
                    if (agent.position - half >= region.end - kTolerance) continue;
                    auto mk_it = merge_keys.find(region.target);
                    std::size_t mk = 0;
                    if (mk_it == merge_keys.end()) {
                        mk = merge_keys.size();
                        merge_keys.emplace(region.target, mk);
                        auto mo_it = merge_owners.find(region.target);
                        merge_states.push_back(mo_it == merge_owners.end() ? -1.0 : owners.key_for(mo_it->second.id));
                        merge_states.push_back(-1.0);
                        merge_states.push_back(0.0);
                        merge_states.push_back(-1.0); // MergeOwnerRank
                        merge_states.push_back(0.0);  // MergeOwnerOverran
                        merge_states.push_back(-1.0); // MergeStartWinner
                        merge_states.push_back(-1.0); // StartWinnerSource
                    } else {
                        mk = mk_it->second;
                    }
                    merges.push_back(static_cast<double>(mk));
                    merges.push_back(region.start);
                    merges.push_back(region.end);
                    merges.push_back(-1.0);
                    merges.push_back(0.0);
                    merges.push_back(inf);  // MergeRank
                    merges.push_back(0.0);  // MergeStartHeld
                    merges.push_back(-1.0); // MergeSeamLine
                    ++merge_count;
                }
            }

            double* job = jobs.data() + k * centered_job_stride;
            job[0] = static_cast<double>(part_start);
            job[1] = static_cast<double>(agent.route.parts.size());
            job[2] = owners.key_for(agent.id);
            job[3] = agent.position;
            job[4] = half;
            job[5] = agent.profile.gap_m;
            job[6] = agent.speed;
            job[7] = free_speed;
            job[8] = braking;
            job[9] = braking;
            job[10] = headway;
            job[11] = has_receiving ? std::max(agent.position, agent.route.length - half) : agent.route.length;
            job[12] = receiving_key_for(agent);
            job[13] = gate_gap;
            job[14] = static_cast<double>(gate_start);
            job[15] = static_cast<double>(gate_count);
            job[16] = static_cast<double>(reservation_start);
            job[17] = static_cast<double>(reservation_count);
            job[18] = agent.profile.length_m + agent.profile.gap_m;
            job[19] = 0.0; // PathStart
            job[20] = 0.0; // PathCount
            job[21] = static_cast<double>(merge_start);
            job[22] = static_cast<double>(merge_count);
            job[23] = inf;
            job[24] = agent.profile.width_m / 2.0;
            job[25] = agent.type == "car" ? 1.0 : 0.0;
            job[26] = inf;
            job[27] = 0.0;
            job[28] = scenario_->phase_1b ? kRestSnapMps : 0.0; // RestSnap
            job[29] = scenario_->phase_1b ? 1.0 : 0.0; // Mode
            job[30] = inf; // ContactRoom
            job[31] = 0.0; // AheadReserve
            job[32] = occupied.reads_step_start(job[2]) ? 1.0 : 0.0; // Member

            sweep_capacity += agent.route.parts.size();
        }

        std::vector<double> receiving_doubles(receiving_slot_pool.begin(), receiving_slot_pool.end());
        std::vector<double> results(count * centered_result_stride, 0.0);
        std::vector<double> sweeps(sweep_capacity * centered_sweep_stride, 0.0);
        occupied.advance_centered_batch(
            parts.data(),
            jobs.data(),
            count,
            leaders.empty() ? nullptr : leaders.data(),
            receiving_doubles.empty() ? nullptr : receiving_doubles.data(),
            gates.empty() ? nullptr : gates.data(),
            movement_owners.empty() ? nullptr : movement_owners.data(),
            movement_owners.size() / centered_owner_stride,
            conflicts.empty() ? nullptr : conflicts.data(),
            reservations.empty() ? nullptr : reservations.data(),
            nullptr,
            nullptr,
            merges.empty() ? nullptr : merges.data(),
            merge_states.empty() ? nullptr : merge_states.data(),
            dt,
            kTolerance,
            results.data(),
            sweeps.data());
        for (std::size_t ri = 0; ri < receiving_slot_pool.size(); ++ri) {
            receiving_slot_pool[ri] = static_cast<int64_t>(receiving_doubles[ri]);
        }

        for (std::size_t k = 0; k < count; ++k) {
            const Agent& agent = agents_[order + k];
            const Pose& start_p = start_poses[order + k];
            const double* res = results.data() + k * centered_result_stride;
            const double next_speed = res[0];
            const double next_position = res[1];
            const double planned_speed = res[2];
            const double room = res[3];
            const bool safety_brake = res[4] != 0.0;
            const int leader_part = static_cast<int>(res[5]);
            const int leader_index = static_cast<int>(res[6]);
            const auto sweep_start = static_cast<std::size_t>(res[7]);
            const auto sweep_count = static_cast<std::size_t>(res[8]);
            const auto flags = static_cast<int>(res[9]);
            const double gate_flag = res[11];
            const double contact_room = res[12];
            const int contact_winner = static_cast<int>(res[13]);
            const int contact_index = static_cast<int>(res[14]);
            const bool boundary_exit = (flags & 2) != 0;

            const OccupancyIntervalInfo* leader = nullptr;
            if (leader_part >= 0 && leader_index >= 0) {
                const auto it = meta.find(agent.route.parts[leader_part].segment->key);
                if (it != meta.end() && static_cast<std::size_t>(leader_index) < it->second.size()) {
                    leader = &it->second[leader_index];
                }
            }
            // (copied here: `leader` points into `meta`, which grows below)
            const bool own = agent.id == scenario_->driven_id;  // whom it waits for is read for the driven car alone
            const std::string leader_id = own && leader ? leader->id : std::string{};
            std::string reason = leader_wait_reason(leader);
            if ((flags & 64) != 0) reason = "merge_queue";
            else if ((flags & 16) != 0) reason = "conflict";
            else if ((flags & 8) != 0) reason = "downstream_queue";
            else if ((flags & 4) != 0) reason = gate_reasons[k];
            else if ((flags & 1) != 0) reason = "boundary_queue";

            Agent updated = agent;
            ContactOperand contact;
            const double* job = jobs.data() + k * centered_job_stride;
            if (scenario_->phase_1b) {
                if (contact_winner == 1) offer_body(contact, contact_room, leader);
                if (contact_winner == 2) {
                    std::string movement = next_gate_id(agent);
                    if (contact_index >= 0) {
                        const auto gate_row = static_cast<std::size_t>(job[14]) + contact_index;
                        movement = scenario_->permits[static_cast<std::size_t>(gates[gate_row * centered_gate_stride + 4])].movement_id;
                    }
                    offer_gate(contact, contact_room,
                        gate_flag == 16 ? "conflict" : gate_flag == 8 ? "downstream_queue" : gate_reasons[k], movement,
                        scenario_->legacy_draws ? std::string() : gate_lights[k]);
                }
                if (contact_winner == 3) {
                    contact.offer(contact_room, "room", "boundary_queue", "route_end", "boundary_overrun", true);
                }
            }
            record_longitudinal(updated, agent, scenario_->phase_1b, safety_brake, (flags & kBatchOverrun) != 0,
                (flags & kBatchGapIntrusion) != 0, planned_speed, room, reason, contact, job[8], dt,
                job[12] >= 0 && receiving_doubles[static_cast<std::size_t>(job[12])] == 0, events);

            for (std::size_t s = 0; s < sweep_count; ++s) {
                const double* sweep = sweeps.data() + (sweep_start + s) * centered_sweep_stride;
                const auto part_idx = static_cast<std::size_t>(sweep[0]);
                const std::size_t seg_key = agent.route.parts[part_idx].segment->key;
                meta[seg_key].push_back(scenario_->phase_1b
                    ? OccupancyIntervalInfo{agent.id, sweep[1], sweep[2]} : OccupancyIntervalInfo{});
            }

            const double half = agent.profile.length_m / 2.0;
            if (scenario_->merge_guard) {
                scenario_->merge_guard->reserve(
                    merge_owners, agent.route, agent.type, agent.id,
                    agent.position - half, next_position + half, agent.position + half, &events);
            }
            reserve_crossings(*scenario_, movement_reservations, agent, agent.position, next_position, &events);
            record_section_entries(events, agent, next_position);

            AppliedActionEntry entry{
                agent.id,
                next_speed,
                (next_speed - agent.speed) / dt,
            };
            entry.arbiter_speed_cap_mps = arbiter_cap_for(agent);
            auto cap_it = actions.speed_caps.find(agent.id);
            if (cap_it != actions.speed_caps.end()) {
                entry.has_requested_speed_cap = true;
                entry.requested_speed_cap_mps = cap_it->second;
            }
            auto out_it = lc_outcomes.find(agent.id);
            if (out_it != lc_outcomes.end()) {
                entry.has_lane_change_request = true;
                entry.lane_change_request_zone_id = out_it->second.zone_id;
                entry.lane_change_request_status = out_it->second.status;
                entry.lane_change_request_reason = out_it->second.reason;
            }
            applied.push_back(std::move(entry));

            updated.position = next_position;
            updated.speed = next_speed;
            updated.wait = (next_speed == 0.0 && !std::isinf(room)) ? reason : std::string{};
            updated.wait_vehicle.clear();
            updated.wait_movement.clear();
            updated.wait_light.clear();
            if (own && !updated.wait.empty()) {
                if ((flags & (4 | 8 | 16)) != 0) {
                    // The gate that held: the kernel's row for a crossing or a full exit, else the one found above for the light or ban.
                    if ((flags & (8 | 16)) != 0) {
                        if (contact_winner == 2 && contact_index >= 0) {  // else another limit sits at the same place: not guessed
                        const auto gate_row = static_cast<std::size_t>(jobs[k * centered_job_stride + 14]) + contact_index;
                            updated.wait_movement = scenario_->permits[static_cast<std::size_t>(gates[gate_row * centered_gate_stride + 4])].movement_id;
                        }
                    } else {
                        updated.wait_movement = driven_gate;
                    }
                    updated.wait_light = gate_lights[k];
                } else if ((flags & (1 | 64)) == 0) {
                    updated.wait_vehicle = leader_id;
                }
            }

            const bool exited = boundary_exit || (!has_receiving && next_position >= updated.route.length);
            const Pose end_p = end_traffic_pose(updated, start_p);
            stepped.push_back(SteppedAgent{std::move(updated), start_p, end_p, exited, boundary_exit, false});
        }
        order = run_end;
    }

    // Contact detection between agents (broad_phase + sweep_convex + oriented-box overlap) and physics handoff
    {
        auto init_crush_faces = [](PhysicsActor& pa) {
            for (int f = 0; f < 4; ++f) {
                const double half_span = (f < 2 ? pa.profile.width_m : pa.profile.length_m) * 0.5;
                pa.crush_faces[static_cast<std::size_t>(f)].assign(
                    crush_header_size + 164 * crush_station_stride, 0.0);
                auto& pkt = pa.crush_faces[static_cast<std::size_t>(f)];
                pkt[0] = 2.0;
                pkt[1] = 0.0;
                pkt[2] = -half_span;
                pkt[5] = half_span;
            }
        };

        auto promote_stepped_at = [&](std::size_t s_idx, double t_into_step) -> std::size_t {
            SteppedAgent& st = stepped[s_idx];
            st.collided = true;
            st.exited = false;
            const double dx = st.end_pose.position_m[0] - st.start_pose.position_m[0];
            const double dy = st.end_pose.position_m[1] - st.start_pose.position_m[1];
            const double dz = st.end_pose.position_m[2] - st.start_pose.position_m[2];
            const double dyaw = wrap_angle(st.end_pose.yaw_rad - st.start_pose.yaw_rad);
            const double vx = dx / dt;
            const double vy = dy / dt;
            const double yr = dyaw / dt;
            const double frac = dt > 0.0 ? std::clamp(t_into_step / dt, 0.0, 1.0) : 0.0;

            PhysicsActor pa;
            pa.id = st.agent.id;
            pa.type = st.agent.type;
            pa.request_tick = st.agent.request_tick;
            pa.profile = st.agent.profile;
            pa.cruise_mps = st.agent.cruise_mps;
            pa.destination = st.agent.destination;
            pa.destination_group = st.agent.destination_group;
            pa.route = st.agent.route;
            pa.has_trip = true;
            pa.boundary_external = st.agent.boundary_external;
            pa.response_role = st.agent.response_role;
            pa.response_to = st.agent.response_to;
            pa.position_m = Vec3{
                st.start_pose.position_m[0] + frac * dx,
                st.start_pose.position_m[1] + frac * dy,
                st.start_pose.position_m[2] + frac * dz,
            };
            pa.yaw_rad = wrap_angle(st.start_pose.yaw_rad + frac * dyaw);
            pa.velocity_mps = Vec3{vx, vy, 0.0};
            pa.yaw_rate_rad_s = yr;
            pa.mass_kg = scenario_->crash_physics.mass_for(pa.id, physics_mass_for(pa.type));
            pa.inertia_kg_m2 = pa.mass_kg * (pa.profile.length_m * pa.profile.length_m + pa.profile.width_m * pa.profile.width_m) / 12.0;
            pa.internal_physics = true;
            pa.moving = true;
            pa.takeover_pending = true;
            init_crush_faces(pa);
            physics_actors_.push_back(std::move(pa));
            return physics_actors_.size() - 1;
        };

        std::vector<bool> phys_active_at_start(physics_actors_.size(), false);
        std::vector<Vec3> phys_start_pos(physics_actors_.size());
        std::vector<double> phys_start_yaw(physics_actors_.size(), 0.0);
        for (std::size_t i = 0; i < physics_actors_.size(); ++i) {
            phys_start_pos[i] = physics_actors_[i].position_m;
            phys_start_yaw[i] = physics_actors_[i].yaw_rad;
            phys_active_at_start[i] = physics_actors_[i].internal_physics && physics_actors_[i].moving;
        }

        struct ToleratedPair {
            std::size_t follower;
            std::size_t leader;
            ToleratedCondition condition;
            double depth;
        };
        std::vector<ToleratedPair> tolerated_pairs;
        std::vector<WorldEvent> escalated_contacts;
        std::vector<std::pair<std::string, std::string>> touched;  // pairs that met this step, for minor_contact_clearance
        // A vehicle taken from traffic on a meeting is stopped by it, but the impulse step reports only closing speeds from kRestingContactSpeed
        // up. The meeting is kept here and written only if the vehicle is stopped without any contact of its own.
        const auto met = [&](const std::array<std::string, 2>& ids, const std::string& type_a, double yaw_a, const std::string& type_b, double yaw_b,
                             bool b_static, PlaneVector axis, const Vec3& at, double time_s, const PlaneVector& relative) {
            WorldEvent ev;
            ev.type = "contact";
            ev.is_contact = true;
            ev.agent_ids = {ids[0], ids[1]};
            ev.has_position = true;
            ev.position_m = at;
            ev.has_normal_xy = true;
            ev.normal_xy = {axis.x, axis.y};
            ev.kind = classify_contact_kind(type_a, yaw_a, false, type_b, yaw_b, b_static, axis);
            ev.contact_time_ns = tick_ * scenario_->step_ns + static_cast<int64_t>(std::llround(time_s * 1e9));
            ev.relative_speed_mps = std::hypot(relative.x, relative.y);
            ev.has_closing_speed = true;
            ev.closing_speed_mps = std::max(0.0, relative.x * axis.x + relative.y * axis.y);
            for (const auto& id : ids) meetings_.try_emplace(id, ev);
        };
        decltype(tolerated_touch_streaks_) current_streaks;
        const auto& rail_runs = scenario_->crash_physics.guardrail_runs;
        const bool objects_changed = !actions.physics.objects.empty() || !actions.physics.cleared_objects.empty();
        bool needs_native_step = objects_changed && std::any_of(rail_runs.begin(), rail_runs.end(), [&](const GuardrailRun& run) {
            if (!run.continuous_profile && !run.dynamics) return false;
            return std::any_of(run.sections.begin(), run.sections.end(), [&](const std::string& id) {
                return std::find(actions.physics.cleared_objects.begin(), actions.physics.cleared_objects.end(), id) !=
                    actions.physics.cleared_objects.end() || std::any_of(actions.physics.objects.begin(), actions.physics.objects.end(),
                        [&](const auto& object) { return object.id == id; });
            });
        });
        const auto& post_specs = scenario_->crash_physics.guardrail_posts;
        const auto& post_vehicles = scenario_->crash_physics.guardrail_vehicle_geometry;
        if (!needs_native_step && !stepped.empty() && !post_vehicles.empty() && !post_specs.empty()) {
            struct PostFootprint { PlaneVector center; double radius; };
            std::vector<PostFootprint> posts;
            for (const auto& object : physics_objects_) {
                const auto post = post_specs.find(object.id);
                if (!object.guardrail_origin || post == post_specs.end() || !post->second.geometry) continue;
                const auto& shape = *post->second.geometry;
                if (object.guardrail_post_failed && (shape.stump_height <= 0 || object.guardrail_stump_failed)) continue;
                const auto ref = shape.weak_axis_contact ? shape.weak_axis_contact->reference_height : std::nullopt;
                const auto depth = shape.weak_axis_contact ? shape.weak_axis_contact->soil_pivot_depth : std::nullopt;
                if (depth && !object.guardrail_post_failed) {
                    const auto base = shape.base_position(*object.guardrail_origin, object.guardrail_installation_yaw);
                    posts.push_back({{base[0], base[1]}, shape.height + *depth + std::hypot(shape.length, shape.width) / 2});
                    continue;
                }
                const double scale = ref && !object.guardrail_post_failed ? shape.height / (2 * *ref) : 1;
                const auto& motion = object.guardrail_post_direct_motion;
                const auto base = shape.base_position(*object.guardrail_origin, object.guardrail_installation_yaw,
                    object.guardrail_post_failed ? 0 : scale * motion.weak.displacement,
                    object.guardrail_post_failed ? 0 : scale * motion.strong.displacement);
                const double padding = ref && !object.guardrail_post_failed ?
                    scale * std::hypot(motion.weak.displacement, motion.strong.displacement) : 0;
                posts.push_back({{base[0], base[1]}, std::hypot(shape.length, shape.width) / 2 + padding});
            }
            needs_native_step = !posts.empty() && std::any_of(stepped.begin(), stepped.end(), [&](const SteppedAgent& row) {
                const auto vehicle = post_vehicles.find(row.agent.id);
                if (vehicle == post_vehicles.end() || row.collided) return false;
                const auto& shape = vehicle->second;
                const auto& profile = row.agent.profile;
                const double reach = std::hypot((profile.length_m + shape.wheel_diameter) / 2 +
                        scenario_->crash_physics.rear_outset(row.agent.id),
                    (profile.width_m + shape.wheel_width) / 2, shape.chassis_follow_suspension ? effective_height(profile) : 0);
                const auto& start = row.start_pose.position_m;
                const auto& end = row.end_pose.position_m;
                const PlaneVector step{end[0] - start[0], end[1] - start[1]};
                const double distance_squared = step.x * step.x + step.y * step.y;
                return std::any_of(posts.begin(), posts.end(), [&](const PostFootprint& post) {
                    const double x = post.center.x - start[0], y = post.center.y - start[1];
                    const double fraction = distance_squared > 0
                        ? std::clamp((x * step.x + y * step.y) / distance_squared, 0.0, 1.0) : 0;
                    return std::hypot(x - fraction * step.x, y - fraction * step.y) <= reach + post.radius;
                });
            });
        }
        const auto& articulation_specs = scenario_->crash_physics.articulations;
        const bool guided_articulation = !articulation_specs.empty() && std::any_of(stepped.begin(), stepped.end(),
            [&](const SteppedAgent& row) { return articulation_specs.count(row.agent.id) != 0; });
        const bool articulated_obstruction = !stepped.empty() && !crash_.articulated.empty() &&
            std::any_of(physics_actors_.begin(), physics_actors_.end(),
                [&](const PhysicsActor& row) { return crash_.articulated.count(row.id) != 0; });

        // Broad-phase candidate pairs across stepped traffic agents, physics actors, and physics objects
        const std::size_t n_step = stepped.size();
        const std::size_t n_phys = physics_actors_.size();
        const std::size_t n_obj = physics_objects_.size();
        const std::size_t total_bp = n_step + n_phys + n_obj;
        if (total_bp >= 2) {
            std::vector<double> bp_rows(total_bp * broad_phase_input_stride, 0.0);
            for (std::size_t i = 0; i < n_step; ++i) {
                const auto& st = stepped[i];
                const double speed = std::hypot(
                    st.end_pose.position_m[0] - st.start_pose.position_m[0],
                    st.end_pose.position_m[1] - st.start_pose.position_m[1]) / dt;
                const double r = std::hypot(st.agent.profile.length_m, st.agent.profile.width_m) * 0.5 + speed * dt + 0.1 +
                    scenario_->crash_physics.rear_outset(st.agent.id);
                double* row = bp_rows.data() + i * broad_phase_input_stride;
                row[0] = st.start_pose.position_m[0];
                row[1] = st.start_pose.position_m[1];
                row[2] = st.start_pose.position_m[2];
                row[3] = effective_height(st.agent.profile);
                row[4] = 0.0;
                row[5] = r;
                row[6] = 0.0;
                row[7] = -1.0;
            }
            for (std::size_t i = 0; i < n_phys; ++i) {
                const auto& pa = physics_actors_[i];
                const double speed = std::hypot(pa.velocity_mps[0], pa.velocity_mps[1]);
                const double r = std::hypot(pa.profile.length_m, pa.profile.width_m) * 0.5 + speed * dt + 0.1 +
                    scenario_->crash_physics.rear_outset(pa.id);
                double* row = bp_rows.data() + (n_step + i) * broad_phase_input_stride;
                row[0] = pa.position_m[0];
                row[1] = pa.position_m[1];
                row[2] = pa.position_m[2];
                row[3] = effective_height(pa.profile);
                row[4] = 0.0;
                row[5] = r;
                row[6] = pa.moving ? 0.0 : 1.0;
                row[7] = -1.0;
            }
            for (std::size_t i = 0; i < n_obj; ++i) {
                const auto& obj = physics_objects_[i];
                double* row = bp_rows.data() + (n_step + n_phys + i) * broad_phase_input_stride;
                if (obj.pole_fall || obj.anchored_pole || obj.guardrail_profile) {
                    const auto shape = obj.pole_fall ? obj.pole_fall->footprint() :
                        obj.anchored_pole ? obj.anchored_pole->footprint() :
                        guardrail_envelope(*obj.guardrail_profile, obj.yaw_rad, obj.height_m);
                    const double rotation = obj.pole_fall ? obj.pole_fall->angular_sweep_speed() * dt : 0;
                    const double radius = std::hypot(shape.length, shape.width) / 2 + std::hypot(shape.vx, shape.vy) * dt + rotation + 0.1;
                    const double bounds[]{shape.x, shape.y, shape.z - rotation, shape.height + 2 * rotation, shape.vz, radius,
                        obj.moving ? 0.0 : 1.0, -1};
                    std::copy(std::begin(bounds), std::end(bounds), row);
                    continue;
                }
                const double speed = std::hypot(obj.velocity_mps[0], obj.velocity_mps[1]);
                const double r = std::hypot(obj.length_m, obj.width_m) * 0.5 + speed * dt + 0.1;
                row[0] = obj.position_m[0];
                row[1] = obj.position_m[1];
                row[2] = obj.position_m[2];
                row[3] = obj.height_m;
                row[4] = 0.0;
                row[5] = r;
                row[6] = obj.moving ? 0.0 : 1.0;
                row[7] = -1.0;
            }

            const std::vector<std::uint32_t> pairs = junction::collect_candidate_pairs(bp_rows.data(), total_bp, 12.0);
            std::vector<std::array<double, 8>> shortened_outlines;
            if (scenario_->crash_physics.permanent_campbell_crush) {
                shortened_outlines.resize(n_phys);
                for (std::size_t i = 0; i < n_phys; ++i) {
                    const auto& pa = physics_actors_[i];
                    if (pa.permanent_crush.applied()) {
                        shortened_outlines[i] = pa.permanent_crush.envelope(pa.profile.width_m).outline(
                            pa.profile.length_m + 2 * scenario_->crash_physics.rear_outset(pa.id), pa.profile.width_m);
                    }
                }
            }
            auto make_sweep_body = [&](std::size_t idx) -> SweepBody {
                if (idx < n_step) {
                    const auto& st = stepped[idx];
                    return SweepBody{
                        st.start_pose.position_m[0], st.start_pose.position_m[1], st.start_pose.position_m[2],
                        st.start_pose.yaw_rad,
                        (st.end_pose.position_m[0] - st.start_pose.position_m[0]) / dt,
                        (st.end_pose.position_m[1] - st.start_pose.position_m[1]) / dt,
                        (st.end_pose.position_m[2] - st.start_pose.position_m[2]) / dt,
                        wrap_angle(st.end_pose.yaw_rad - st.start_pose.yaw_rad) / dt,
                        st.agent.profile.length_m + 2 * scenario_->crash_physics.rear_outset(st.agent.id), st.agent.profile.width_m,
                        effective_height(st.agent.profile), false, nullptr, 0,
                    };
                }
                if (idx < n_step + n_phys) {
                    const auto& pa = physics_actors_[idx - n_step];
                    const bool shortened = pa.permanent_crush.applied();
                    return SweepBody{
                        pa.position_m[0], pa.position_m[1], pa.position_m[2], pa.yaw_rad,
                        pa.velocity_mps[0], pa.velocity_mps[1], 0.0, pa.yaw_rate_rad_s,
                        pa.profile.length_m + 2 * scenario_->crash_physics.rear_outset(pa.id), pa.profile.width_m,
                        effective_height(pa.profile), shortened, shortened ? shortened_outlines[idx - n_step].data() : nullptr, shortened ? 4U : 0U,
                    };
                }
                const auto& obj = physics_objects_[idx - n_step - n_phys];
                if (obj.pole_fall) return obj.pole_fall->footprint();
                if (obj.guardrail_profile) return guardrail_envelope(*obj.guardrail_profile, obj.yaw_rad, obj.height_m);
                const Vec3 velocity = obj.guardrail_origin && !obj.guardrail_released ? Vec3{} : obj.velocity_mps;
                const auto& supports = scenario_->crash_physics.breakaway_poles;
                const auto support = supports.find(obj.id);
                const double tip = !obj.moving && support != supports.end() ? support->second.tip_diameter.value_or(0) : 0;
                return SweepBody{
                    obj.position_m[0], obj.position_m[1], obj.position_m[2], obj.yaw_rad,
                    velocity[0], velocity[1], 0.0, obj.guardrail_released ? obj.yaw_rate_rad_s : 0.0,
                    obj.length_m, obj.width_m, obj.height_m,
                    false, nullptr, 0, nullptr, tip,
                };
            };
            auto make_end_obb = [&](std::size_t idx) -> ObbBox {
                if (idx < n_step) {
                    const auto& st = stepped[idx];
                    return traffic_box(st.agent, st.end_pose);
                }
                if (idx < n_step + n_phys) {
                    const auto& pa = physics_actors_[idx - n_step];
                    if (pa.permanent_crush.applied()) {
                        const auto envelope = pa.permanent_crush.envelope(pa.profile.width_m);
                        const double shift = envelope.center_offset();
                        return ObbBox{pa.position_m[0] + std::cos(pa.yaw_rad) * shift, pa.position_m[1] + std::sin(pa.yaw_rad) * shift,
                            pa.position_m[2], pa.yaw_rad, envelope.length_after(pa.profile.length_m),
                            pa.profile.width_m, effective_height(pa.profile)};
                    }
                    return ObbBox{pa.position_m[0], pa.position_m[1], pa.position_m[2],
                                  pa.yaw_rad, pa.profile.length_m, pa.profile.width_m, effective_height(pa.profile)};
                }
                const auto& obj = physics_objects_[idx - n_step - n_phys];
                if (obj.pole_fall || obj.guardrail_profile) {
                    const auto shape = obj.pole_fall ? obj.pole_fall->footprint() :
                        guardrail_envelope(*obj.guardrail_profile, obj.yaw_rad, obj.height_m);
                    return ObbBox{shape.x, shape.y, shape.z, shape.yaw, shape.length, shape.width, shape.height};
                }
                if (obj.guardrail_released) {
                    return ObbBox{obj.position_m[0] + dt * obj.velocity_mps[0], obj.position_m[1] + dt * obj.velocity_mps[1],
                        obj.position_m[2], obj.yaw_rad + dt * obj.yaw_rate_rad_s, obj.length_m, obj.width_m, obj.height_m};
                }
                return ObbBox{obj.position_m[0], obj.position_m[1], obj.position_m[2],
                              obj.yaw_rad, obj.length_m, obj.width_m, obj.height_m};
            };
            const auto apply_planform = [&](std::size_t i, SweepBody& body, FrontPlanform::Outline& outline,
                std::vector<FrontSweepBand>& bands, SpatialFrontHull& hull, SpatialHullPieces& pieces, bool& requests_spatial) {
                const auto& config = scenario_->crash_physics;
                if (i >= n_step + n_phys) return false;
                const bool guided = i < n_step;
                const auto crush = guided ? LongitudinalCrush{} : physics_actors_[i - n_step].permanent_crush;
                if (config.front_planforms.empty() && !crush.localized) return false;
                const auto& id = guided ? stepped[i].agent.id : physics_actors_[i - n_step].id;
                const auto& type = guided ? stepped[i].agent.type : physics_actors_[i - n_step].type;
                const auto* planform = config.front_planform(id, type, body.length, body.width, body.height);
                if (!planform) {
                    bands = localized_box_bands(body.length, body.width, body.height, crush);
                    if (bands.empty()) return false;
                    body.front_bands = &bands;
                    pieces = make_spatial_crush(body, crush);
                    return true;
                }
                outline = planform->base.outline(body.length, body.width, crush.envelope(body.width));
                body.outline = outline.data();
                body.vertex_count = outline.size() / 2;
                body.use_outline_centroid = false;
                bands = front_sweep_bands(planform->base, planform->bands, body.length, body.width, body.height, crush);
                if (!bands.empty()) body.front_bands = &bands;
                if (planform->spatial_hull) {
                    pieces = make_spatial_crush(body, crush, &planform->base, &planform->bands);
                    if (pieces.empty()) hull = make_spatial_front(body, planform->bands.size());
                    requests_spatial = !hull.points.empty() || !pieces.empty();
                }
                return true;
            };
            const auto move_to_end = [&](std::size_t i, SweepBody shape) {
                if (i < n_step) {
                    const auto& end = stepped[i].end_pose;
                    shape.x = end.position_m[0];
                    shape.y = end.position_m[1];
                    shape.z = end.position_m[2];
                    shape.yaw = end.yaw_rad;
                }
                return shape;
            };
            const auto curved_overlap = [](const SweepBody& a, const SweepBody& b) -> ObbOverlapResult {
                SweepResult hit{};
                if (!overlap_shape(a, {}, b, {}, hit) || hit.depth <= kTolerance) return {};
                shape_contact_point(a, {}, b, {}, hit);
                return {true, hit.normal, {hit.x, hit.y, hit.z}, hit.width, hit.depth};
            };

            std::vector<std::size_t> stepped_to_promote;
            std::unordered_set<std::size_t> promoted_set;
            for (std::size_t p = 0; p < pairs.size(); p += 3) {
                const std::size_t a = pairs[p];
                const std::size_t b = pairs[p + 1];
                const std::uint32_t gate = pairs[p + 2];
                if (gate == 0 || a == b) continue;  // a hash collision of two cells pairs a long body with itself
                const bool a_is_ext = (a >= n_step && a < n_step + n_phys && !physics_actors_[a - n_step].internal_physics) || (a >= n_step + n_phys);
                const bool b_is_ext = (b >= n_step && b < n_step + n_phys && !physics_actors_[b - n_step].internal_physics) || (b >= n_step + n_phys);
                if (a_is_ext && b_is_ext) continue;
                const auto articulated = [&](std::size_t i) {
                    if (i < n_step) return articulation_specs.count(stepped[i].agent.id) != 0;
                    return i < n_step + n_phys && articulation_specs.count(physics_actors_[i - n_step].id) != 0;
                };
                if (!articulation_specs.empty() && (articulated(a) || articulated(b))) continue;

                SweepBody sba = make_sweep_body(a), sbb = make_sweep_body(b);
                if (a < n_step && b >= n_step + n_phys) {
                    const auto& config = scenario_->crash_physics;
                    const auto& id = stepped[a].agent.id;
                    const auto& rail = physics_objects_[b - n_step - n_phys];
                    const auto geometry = config.guardrail_vehicle_geometry.find(id);
                    if (rail.guardrail_origin && geometry != config.guardrail_vehicle_geometry.end() &&
                        geometry->second.released_beam_contacts && config.front_planforms.count(id)) {
                        const bool supported = !rail.guardrail_released && geometry->second.wheel_assembly &&
                            geometry->second.wheel_assembly->unsprung_vertical &&
                            std::any_of(config.guardrail_runs.begin(), config.guardrail_runs.end(), [&](const auto& run) {
                                return run.dynamics && run.dynamics->supported_beam_contacts &&
                                    std::find(run.sections.begin(), run.sections.end(), rail.id) != run.sections.end();
                            });
                        if (supported || rail.guardrail_roll || rail.guardrail_span_roll) {
                            // The traffic gate hands off a conservative envelope. The sprung
                            // shell and tyre geometry decide whether any contact actually occurs.
                            SweepResult possible{};
                            if (junction::sweep_convex(sba, sbb, dt, 1e-6, possible) ||
                                check_obb_overlap(make_end_obb(a), make_end_obb(b)).hit) needs_native_step = true;
                            continue;
                        }
                    }
                }
                FrontPlanform::Outline outline_a, outline_b;
                std::vector<FrontSweepBand> bands_a, bands_b;
                SpatialFrontHull hull_a, hull_b;
                SpatialHullPieces pieces_a, pieces_b;
                bool spatial_a = false, spatial_b = false;
                const bool curved_a = apply_planform(a, sba, outline_a, bands_a, hull_a, pieces_a, spatial_a);
                const bool curved_b = apply_planform(b, sbb, outline_b, bands_b, hull_b, pieces_b, spatial_b);
                const bool profiled_pair = curved_a || curved_b || sba.upright_pole_tip_diameter > 0 || sbb.upright_pole_tip_diameter > 0;
                const auto* anchored_pole = b >= n_step + n_phys && physics_objects_[b - n_step - n_phys].anchored_pole
                    ? &*physics_objects_[b - n_step - n_phys].anchored_pole : nullptr;
                const auto spatial_participant = [&](std::size_t i, bool curved, bool convex_or_crushed) {
                    if (curved) return convex_or_crushed;
                    if (i >= n_step + n_phys) {
                        const auto& object = physics_objects_[i - n_step - n_phys];
                        return object.anchored_pole || (object.kind != "pole" && object.kind != "guardrail");
                    }
                    const auto& type = i < n_step ? stepped[i].agent.type : physics_actors_[i - n_step].type;
                    const auto& kinds = scenario_->crash_physics.effect_kinds;
                    const auto it = kinds.find(type);
                    return it != kinds.end() && it->second < 5;
                };
                const bool spatial = (spatial_a || spatial_b || anchored_pole) && spatial_participant(a, curved_a, spatial_a || !pieces_a.empty()) &&
                    spatial_participant(b, curved_b, spatial_b || !pieces_b.empty());
                const auto spatial_shape = [](const SweepBody& body, const SpatialFrontHull& hull, const SpatialHullPieces& pieces) {
                    return SpatialContactShape{body, std::nullopt, std::nullopt, nullptr, std::nullopt,
                        hull.points.empty() ? nullptr : &hull, std::nullopt, pieces.empty() ? nullptr : &pieces};
                };
                const auto second_shape = [&](const SweepBody& body) {
                    if (!anchored_pole) return spatial_shape(body, hull_b, pieces_b);
                    auto shape = anchored_pole->spatial_shape();
                    shape.fixed_pose = true;
                    return shape;
                };
                const auto profile_overlap = [&](const SweepBody& first, const SweepBody& second) -> ObbOverlapResult {
                    if (!spatial) return curved_overlap(first, second);
                    SweepResult hit{};
                    if (!overlap_spatial_boxes(spatial_shape(first, hull_a, pieces_a), second_shape(second), hit) ||
                        hit.depth <= kTolerance) return {};
                    return {true, hit.normal, {hit.x, hit.y, hit.z}, hit.width, hit.depth};
                };
                SweepResult sr{};
                const bool swept_hit = spatial ? sweep_spatial_boxes(spatial_shape(sba, hull_a, pieces_a), second_shape(sbb), dt, sr) :
                    junction::sweep_convex(sba, sbb, dt, 1e-6, sr);
                ObbOverlapResult end_overlap{};
                if (b < n_step || !swept_hit) {
                    end_overlap = profiled_pair || (spatial && anchored_pole) ? profile_overlap(move_to_end(a, sba), move_to_end(b, sbb)) :
                        check_obb_overlap(make_end_obb(a), make_end_obb(b));
                }
                if (!swept_hit && !end_overlap.hit) continue;

                if (b >= n_step + n_phys) {
                    const auto& object = physics_objects_[b - n_step - n_phys];
                    if (object.guardrail_origin || object.pole_fall || (spatial && anchored_pole)) {
                        needs_native_step = true;
                        continue;
                    }
                }
                const bool record_only = scenario_->contact_record_only;  // no physics actors or objects exist then: every pair is traffic
                if (record_only || (a < n_step && b < n_step && stepped[a].agent.type != "pedestrian" &&
                    stepped[b].agent.type != "pedestrian")) {
                    const auto& first = stepped[a];
                    const auto& second = stepped[b];
                    const auto start_overlap = profiled_pair ? profile_overlap(sba, sbb) :
                        check_obb_overlap(traffic_box(first.agent, first.start_pose), traffic_box(second.agent, second.start_pose));
                    const double depth = std::max({sr.depth, start_overlap.depth, end_overlap.depth});
                    const PlaneVector axis = end_overlap.hit ? end_overlap.normal : sr.normal;
                    const double yaw_a = end_overlap.hit ? first.end_pose.yaw_rad : sba.yaw + sr.time * sba.yaw_rate;
                    const double yaw_b = end_overlap.hit ? second.end_pose.yaw_rad : sbb.yaw + sr.time * sbb.yaw_rate;
                    const double along_a = axis.x * std::cos(yaw_a) + axis.y * std::sin(yaw_a);
                    const double along_b = axis.x * std::cos(yaw_b) + axis.y * std::sin(yaw_b);
                    const double motion_a = sba.vx * axis.x + sba.vy * axis.y;
                    const double motion_b = sbb.vx * axis.x + sbb.vy * axis.y;
                    const double normal_speed = motion_a - motion_b;

                    // In an aligned pair the rear vehicle follows even if the front one is pulling away.
                    const double alignment = std::cos(yaw_a - yaw_b);
                    const bool aligned = alignment > 0.7 && std::abs(along_a) >= 0.7 && std::abs(along_b) >= 0.7;
                    const bool reverse = aligned ? along_a < 0.0 : -motion_b > motion_a + kTolerance;
                    const std::size_t f = reverse ? b : a;
                    const std::size_t l = reverse ? a : b;
                    const auto& follower = stepped[f].agent;
                    const auto& leader = stepped[l].agent;
                    const auto cap = actions.speed_caps.find(leader.id);
                    const auto target = actions.target_speeds.find(leader.id);
                    const bool held = (cap != actions.speed_caps.end() && cap->second == 0.0) ||
                        (target != actions.target_speeds.end() && target->second == 0.0) ||
                        leader.wait == "merge_queue" || leader.wait == "conflict";
                    const bool turned = std::abs(wrap_angle(
                        pose_at(follower.route, follower.position, 0.0).yaw_rad -
                        pose_at(agents_[f].route, agents_[f].position, 0.0).yaw_rad)) > kTolerance;
                    const auto condition = tolerated_condition(follower.speed, leader.speed,
                        reverse ? -along_b : along_a, reverse ? -along_a : along_b,
                        alignment, turned, held, depth, normal_speed);
                    if (condition.name || record_only) {
                        std::array<std::string, 2> key{first.agent.id, second.agent.id};
                        if (key[1] < key[0]) std::swap(key[0], key[1]);
                        const auto encounter = record_only ? open_contacts_.find(key) : open_contacts_.end();
                        const bool open = encounter != open_contacts_.end();
                        const auto previous = tolerated_touch_streaks_.find(key);
                        const int streak = previous == tolerated_touch_streaks_.end() ? 1 : previous->second + 1;
                        WorldEvent ev;
                        ev.agent_ids = {follower.id, leader.id};
                        if (condition.name && !open && streak <= kMaxToleratedTouchTicks) {
                            current_streaks.emplace(std::move(key), streak);
                            tolerated_pairs.push_back({f, l, condition, end_overlap.depth});
                            ev.type = "tolerated_touch";
                            ev.condition = condition.name;
                            ev.penetration_m = depth;
                            ev.normal_speed_mps = normal_speed;
                            events.push_back(std::move(ev));
                            continue;
                        }

                        // The rigid-body solver can settle a very slow pair without emitting an impulse event.
                        ev.type = "contact";
                        ev.is_contact = true;
                        ev.has_position = true;
                        ev.position_m = swept_hit ? Vec3{sr.x, sr.y, sr.z} : end_overlap.point;
                        ev.has_normal_xy = true;
                        ev.normal_xy = reverse ? std::array<double, 2>{-axis.x, -axis.y}
                                               : std::array<double, 2>{axis.x, axis.y};
                        ev.kind = classify_contact_kind(first.agent.type, yaw_a, false,
                                                        second.agent.type, yaw_b, false, axis);
                        ev.contact_time_ns = tick_ * scenario_->step_ns +
                            static_cast<int64_t>(std::llround((swept_hit ? sr.time : dt) * 1e9));
                        ev.relative_speed_mps = std::hypot(sba.vx - sbb.vx, sba.vy - sbb.vy);
                        ev.has_closing_speed = true;
                        ev.closing_speed_mps = std::max(0.0, normal_speed);
                        if (!record_only) {
                            escalated_contacts.push_back(std::move(ev));
                        } else {
                            // Nothing is pushed or capped here. The first touch fixes one order for the encounter; from the next tick the one ahead
                            // does not see the one behind, so they never wait for each other. Head-on pairs have no order.
                            std::string behind = open ? encounter->second.follower : std::string{};
                            bool in_line = open && encounter->second.in_line;
                            if (!open && alignment > -0.7) {
                                // Behind along the mean heading at the start of the tick, not by the overlap axis, which flips on deep or
                                // narrow pairs; exactly level, the later id is behind (assumed).
                                const auto& p = first.start_pose;
                                const auto& q = second.start_pose;
                                const double dx = q.position_m[0] - p.position_m[0], dy = q.position_m[1] - p.position_m[1];
                                const double hx = std::cos(p.yaw_rad) + std::cos(q.yaw_rad), hy = std::sin(p.yaw_rad) + std::sin(q.yaw_rad);
                                const double along = (dx * hx + dy * hy) / std::hypot(hx, hy);
                                behind = along > kTolerance || (along >= -kTolerance && second.agent.id < first.agent.id) ? first.agent.id : second.agent.id;
                                // In line: one lane, or offset under a quarter of the summed widths (assumed).
                                const double across = dy * std::cos(p.yaw_rad) - dx * std::sin(p.yaw_rad);
                                in_line = alignment > 0.7 && ((!p.location.lane_id.empty() && p.location.lane_id == q.location.lane_id) ||
                                    std::abs(across) < (first.agent.profile.width_m + second.agent.profile.width_m) / 4.0);
                            }
                            open_contacts_[key] = {tick_, behind, in_line};
                            if (!open) {
                                const bool second_behind = in_line && behind == second.agent.id;
                                if (second_behind) ev.agent_ids = {second.agent.id, first.agent.id};  // rear one first
                                else if (in_line) ev.agent_ids = {first.agent.id, second.agent.id};
                                ev.no_consequence = true;
                                const auto& at = second_behind ? second : first;
                                ev.lane_id = at.end_pose.location.lane_id;  // the place; empty inside a junction, where the position says it
                                escalated_contacts.push_back(std::move(ev));
                            }
                            continue;
                        }
                    }
                }

                if (profiled_pair) {
                    needs_native_step = true;
                    continue;
                }
                const auto body_id = [&](std::size_t i) -> const std::string& {
                    return i < n_step ? stepped[i].agent.id : i < n_step + n_phys ? physics_actors_[i - n_step].id : physics_objects_[i - n_step - n_phys].id;
                };
                touched.emplace_back(body_id(a), body_id(b));
                if (a < n_step || b < n_step) {
                    const auto body_type = [&](std::size_t i) -> std::string {
                        return i < n_step ? stepped[i].agent.type : i < n_step + n_phys ? physics_actors_[i - n_step].type : "object";
                    };
                    met({body_id(a), body_id(b)}, body_type(a), sba.yaw, body_type(b), sbb.yaw, b >= n_step + n_phys,
                        end_overlap.hit ? end_overlap.normal : sr.normal, swept_hit ? Vec3{sr.x, sr.y, sr.z} : end_overlap.point,
                        swept_hit ? sr.time : dt, {sba.vx - sbb.vx, sba.vy - sbb.vy});
                }
                if (a < n_step && promoted_set.insert(a).second) stepped_to_promote.push_back(a);
                if (b < n_step && promoted_set.insert(b).second) stepped_to_promote.push_back(b);
                if (a >= n_step && a < n_step + n_phys && physics_actors_[a - n_step].internal_physics) {
                    physics_actors_[a - n_step].moving = true;
                }
                if (b >= n_step && b < n_step + n_phys && physics_actors_[b - n_step].internal_physics) {
                    physics_actors_[b - n_step].moving = true;
                }
            }
            for (const std::size_t s_idx : stepped_to_promote) {
                const std::size_t pa_idx = promote_stepped_at(s_idx, 0.0);
                phys_start_pos.push_back(physics_actors_[pa_idx].position_m);
                phys_start_yaw.push_back(physics_actors_[pa_idx].yaw_rad);
                phys_active_at_start.push_back(true);
            }
        }
        tolerated_touch_streaks_ = std::move(current_streaks);
        const int64_t apart_ticks = std::max<int64_t>(1, std::llround(kContactApartS / dt));
        for (auto it = open_contacts_.begin(); it != open_contacts_.end();) {
            it = tick_ - it->second.last >= apart_ticks ? open_contacts_.erase(it) : std::next(it);
        }

        // Run substepped rigid-body physics and damage for all active internal physics actors
        const bool any_internal_moving = std::any_of(
            physics_actors_.begin(), physics_actors_.end(),
            [](const PhysicsActor& pa) { return pa.internal_physics && pa.moving; });
        if (any_internal_moving || crash_.live || needs_native_step || guided_articulation || articulated_obstruction) {
            const double h = dt / static_cast<double>(kPhysicsSubsteps);
            const int64_t step_origin_ns = tick_ * scenario_->step_ns;

            if (scenario_->crash_physics.present) {  // V6-01 world-v1: one PhysicsWorld step replaces the substep loop below
                std::vector<char> tolerated(stepped.size(), 0);
                for (const auto& pair : tolerated_pairs) tolerated[pair.follower] = tolerated[pair.leader] = 1;
                std::vector<CrashStepped> candidates;
                for (std::size_t i = 0; i < stepped.size(); ++i) {
                    candidates.push_back({&stepped[i].agent, &stepped[i].start_pose, &stepped[i].end_pose, stepped[i].collided || tolerated[i] != 0});
                }
                const CrashHooks hooks{
                    [](const std::string& type) { return physics_mass_for(type); },
                    [](const std::string& type, int zone) { const auto row = stiffness_for(type, zone); return std::array<double, 3>{row.a, row.b, row.max_crush}; },
                    [](double delta_v) { return severity_of_dv(delta_v); },
                    [](const VehicleProfile& profile) { return effective_height(profile); },
                    kContactRestitution, kContactFriction, kPhysicsSubsteps};
                CrashPhysics::step(*this, scenario_->crash_physics, crash_, candidates, dt, step_origin_ns, hooks, [&](std::size_t i) {
                    const std::size_t at = promote_stepped_at(i, 0.0);
                    phys_start_pos.push_back(physics_actors_[at].position_m);
                    phys_start_yaw.push_back(physics_actors_[at].yaw_rad);
                    phys_active_at_start.push_back(true);
                    return at;
                }, events);
            }
            for (int sub = 0; sub < (scenario_->crash_physics.present ? 0 : kPhysicsSubsteps); ++sub) {
                const double sub_start_t = static_cast<double>(sub) * h;
                double remaining = h;
                double elapsed_sub = 0.0;

                for (int toi_iter = 0; toi_iter < 16 && remaining > 1e-9; ++toi_iter) {
                    bool found_hit = false;
                    double best_toi = remaining + 1e-9;
                    std::size_t best_a = 0;
                    std::size_t best_b = 0;
                    bool b_is_stepped = false;
                    bool b_is_object = false;
                    SweepResult best_sr{};

                    const std::size_t cur_phys_count = physics_actors_.size();
                    for (std::size_t i = 0; i < cur_phys_count; ++i) {
                        const PhysicsActor& pa = physics_actors_[i];
                        if (!pa.internal_physics || !pa.moving) continue;
                        const SweepBody sba{
                            pa.position_m[0], pa.position_m[1], pa.position_m[2], pa.yaw_rad,
                            pa.velocity_mps[0], pa.velocity_mps[1], 0.0, pa.yaw_rate_rad_s,
                            pa.profile.length_m, pa.profile.width_m, effective_height(pa.profile),
                            false, nullptr, 0,
                        };
                        for (std::size_t j = 0; j < cur_phys_count; ++j) {
                            if (j == i) continue;
                            const PhysicsActor& pb = physics_actors_[j];
                            if (pb.internal_physics && pb.moving && j < i) continue;
                            const SweepBody sbb{
                                pb.position_m[0], pb.position_m[1], pb.position_m[2], pb.yaw_rad,
                                pb.velocity_mps[0], pb.velocity_mps[1], 0.0, pb.yaw_rate_rad_s,
                                pb.profile.length_m, pb.profile.width_m, effective_height(pb.profile),
                                false, nullptr, 0,
                            };
                            SweepResult sr{};
                            if (junction::sweep_convex(sba, sbb, remaining, 1e-6, sr) && sr.time < best_toi) {
                                found_hit = true;
                                best_toi = sr.time;
                                best_a = i;
                                best_b = j;
                                b_is_stepped = false;
                                b_is_object = false;
                                best_sr = sr;
                            }
                        }
                        for (std::size_t s_idx = 0; s_idx < stepped.size(); ++s_idx) {
                            const auto& st = stepped[s_idx];
                            if (st.collided) continue;
                            const double t_global = sub_start_t + elapsed_sub;
                            const double frac = dt > 0.0 ? std::clamp(t_global / dt, 0.0, 1.0) : 0.0;
                            const double dx = st.end_pose.position_m[0] - st.start_pose.position_m[0];
                            const double dy = st.end_pose.position_m[1] - st.start_pose.position_m[1];
                            const double dz = st.end_pose.position_m[2] - st.start_pose.position_m[2];
                            const double dyaw = wrap_angle(st.end_pose.yaw_rad - st.start_pose.yaw_rad);
                            const SweepBody sbb{
                                st.start_pose.position_m[0] + frac * dx,
                                st.start_pose.position_m[1] + frac * dy,
                                st.start_pose.position_m[2] + frac * dz,
                                wrap_angle(st.start_pose.yaw_rad + frac * dyaw),
                                dx / dt, dy / dt, dz / dt, dyaw / dt,
                                st.agent.profile.length_m, st.agent.profile.width_m, effective_height(st.agent.profile),
                                false, nullptr, 0,
                            };
                            SweepResult sr{};
                            if (junction::sweep_convex(sba, sbb, remaining, 1e-6, sr) && sr.time < best_toi) {
                                found_hit = true;
                                best_toi = sr.time;
                                best_a = i;
                                best_b = s_idx;
                                b_is_stepped = true;
                                b_is_object = false;
                                best_sr = sr;
                            }
                        }
                        for (std::size_t o_idx = 0; o_idx < physics_objects_.size(); ++o_idx) {
                            const auto& obj = physics_objects_[o_idx];
                            const SweepBody sbb{
                                obj.position_m[0], obj.position_m[1], obj.position_m[2], obj.yaw_rad,
                                obj.velocity_mps[0], obj.velocity_mps[1], 0.0, 0.0,
                                obj.length_m, obj.width_m, obj.height_m,
                                false, nullptr, 0,
                            };
                            SweepResult sr{};
                            if (junction::sweep_convex(sba, sbb, remaining, 1e-6, sr) && sr.time < best_toi) {
                                found_hit = true;
                                best_toi = sr.time;
                                best_a = i;
                                best_b = o_idx;
                                b_is_stepped = false;
                                b_is_object = true;
                                best_sr = sr;
                            }
                        }
                    }

                    const double adv_t = found_hit ? std::max(0.0, std::min(remaining, best_toi)) : remaining;
                    if (adv_t > 0.0) {
                        std::vector<std::size_t> moving_indices;
                        std::vector<double> rb_states;
                        for (std::size_t i = 0; i < physics_actors_.size(); ++i) {
                            const auto& pa = physics_actors_[i];
                            if (!pa.internal_physics || !pa.moving) continue;
                            moving_indices.push_back(i);
                            rb_states.push_back(pa.position_m[0]);
                            rb_states.push_back(pa.position_m[1]);
                            rb_states.push_back(pa.position_m[2]);
                            rb_states.push_back(pa.yaw_rad);
                            rb_states.push_back(pa.velocity_mps[0]);
                            rb_states.push_back(pa.velocity_mps[1]);
                            rb_states.push_back(0.0);
                            rb_states.push_back(pa.yaw_rate_rad_s);
                        }
                        if (!moving_indices.empty()) {
                            junction::advance_rigid_bodies(rb_states.data(), moving_indices.size(), adv_t);
                            for (std::size_t k = 0; k < moving_indices.size(); ++k) {
                                auto& pa = physics_actors_[moving_indices[k]];
                                const double* r = rb_states.data() + k * rigid_body_stride;
                                pa.position_m[0] = r[0];
                                pa.position_m[1] = r[1];
                                pa.position_m[2] = r[2];
                                pa.yaw_rad = wrap_angle(r[3]);
                            }
                        }
                        elapsed_sub += adv_t;
                        remaining -= adv_t;
                    }

                    if (!found_hit) break;

                    std::size_t phys_b = best_b;
                    if (b_is_stepped) {
                        phys_b = promote_stepped_at(best_b, sub_start_t + elapsed_sub);
                        phys_start_pos.push_back(physics_actors_[phys_b].position_m);
                        phys_start_yaw.push_back(physics_actors_[phys_b].yaw_rad);
                        phys_active_at_start.push_back(true);
                        const PhysicsActor& hitter = physics_actors_[best_a];
                        const PhysicsActor& taken = physics_actors_[phys_b];
                        met({hitter.id, taken.id}, hitter.type, hitter.yaw_rad, taken.type, taken.yaw_rad, false, best_sr.normal,
                            {best_sr.x, best_sr.y, best_sr.z}, sub_start_t + elapsed_sub,
                            {hitter.velocity_mps[0] - taken.velocity_mps[0], hitter.velocity_mps[1] - taken.velocity_mps[1]});
                    }

                    PhysicsActor& pa = physics_actors_[best_a];
                    const double pa_vx0 = pa.velocity_mps[0];
                    const double pa_vy0 = pa.velocity_mps[1];
                    const ContactBody cb_a{
                        {pa.position_m[0], pa.position_m[1]},
                        {pa.velocity_mps[0], pa.velocity_mps[1]},
                        pa.yaw_rate_rad_s,
                        1.0 / pa.mass_kg,
                        1.0 / pa.inertia_kg_m2,
                    };

                    ContactBody cb_b{};
                    std::string b_id, b_type;
                    double b_yaw = 0.0;
                    bool b_static = false;
                    if (b_is_object) {
                        const PhysicsObject& obj = physics_objects_[best_b];
                        b_id = obj.id;
                        b_type = "object";
                        b_yaw = obj.yaw_rad;
                        b_static = true;
                        cb_b = ContactBody{{obj.position_m[0], obj.position_m[1]}, {0.0, 0.0}, 0.0, 0.0, 0.0};
                    } else {
                        PhysicsActor& pb = physics_actors_[phys_b];
                        b_id = pb.id;
                        b_type = pb.type;
                        b_yaw = pb.yaw_rad;
                        b_static = !pb.internal_physics && !pb.moving;
                        cb_b = ContactBody{
                            {pb.position_m[0], pb.position_m[1]},
                            {pb.velocity_mps[0], pb.velocity_mps[1]},
                            pb.yaw_rate_rad_s,
                            b_static ? 0.0 : 1.0 / pb.mass_kg,
                            b_static ? 0.0 : 1.0 / pb.inertia_kg_m2,
                        };
                    }

                    const double rel_speed = std::hypot(pa_vx0 - cb_b.velocity.x, pa_vy0 - cb_b.velocity.y);
                    const ContactResult cr = junction::solve_contact_impulse(
                        cb_a, cb_b, {best_sr.x, best_sr.y}, best_sr.normal, kContactRestitution, kContactFriction);
                    if (cr.applied) {
                        touched.emplace_back(pa.id, b_id);
                        pa.velocity_mps[0] = cr.first.velocity.x;
                        pa.velocity_mps[1] = cr.first.velocity.y;
                        pa.yaw_rate_rad_s = cr.first.yaw_rate;
                        if (!b_is_object && !b_static) {
                            PhysicsActor& pb = physics_actors_[phys_b];
                            pb.velocity_mps[0] = cr.second.velocity.x;
                            pb.velocity_mps[1] = cr.second.velocity.y;
                            pb.yaw_rate_rad_s = cr.second.yaw_rate;
                            if (pb.internal_physics) pb.moving = true;
                        }
                        if (cr.closing_speed >= kRestingContactSpeed) {
                            const double eff_w = std::clamp(best_sr.width > 0.0 ? best_sr.width : 0.6, 0.3, 1.8);
                            const double j_mag = std::hypot(cr.normal_impulse, cr.tangent_impulse);

                            auto apply_crush = [&](PhysicsActor* actor, double softness_self, double softness_other) -> ExternalPhysicsContactDamage {
                                if (!actor || !actor->internal_physics) return {};
                                const int z_idx = impact_zone_idx(
                                    actor->position_m[0], actor->position_m[1], actor->yaw_rad,
                                    actor->profile.length_m, actor->profile.width_m, best_sr.x, best_sr.y);
                                const StiffnessRow coeff = stiffness_for(actor->type, z_idx);
                                const double total_soft = softness_self + softness_other;
                                const double share = total_soft > 0.0 ? softness_self / total_soft : 1.0;
                                const double energy = std::max(0.0, cr.dissipated_energy * share);

                                double* e_ptr = z_idx == 0 ? &actor->damage.energy_front
                                    : z_idx == 1 ? &actor->damage.energy_rear
                                    : z_idx == 2 ? &actor->damage.energy_left : &actor->damage.energy_right;
                                double* we_ptr = z_idx == 0 ? &actor->damage.width_energy_front
                                    : z_idx == 1 ? &actor->damage.width_energy_rear
                                    : z_idx == 2 ? &actor->damage.width_energy_left : &actor->damage.width_energy_right;
                                double* c_ptr = z_idx == 0 ? &actor->damage.crush_front
                                    : z_idx == 1 ? &actor->damage.crush_rear
                                    : z_idx == 2 ? &actor->damage.crush_left : &actor->damage.crush_right;
                                double* f_ptr = z_idx == 0 ? &actor->damage.front
                                    : z_idx == 1 ? &actor->damage.rear
                                    : z_idx == 2 ? &actor->damage.left : &actor->damage.right;

                                const double before = *c_ptr;
                                *e_ptr += energy;
                                *we_ptr += energy * eff_w;
                                const double w_eff = *e_ptr > 0.0 ? (*we_ptr / *e_ptr) : eff_w;
                                const double raw_crush = (*e_ptr > 0.0 && w_eff > 0.0)
                                    ? std::max(0.0, (std::sqrt(2.0 * coeff.b * (*e_ptr) / w_eff) - coeff.a) / coeff.b)
                                    : 0.0;
                                const double crush = std::min(coeff.max_crush, std::max(before, raw_crush));
                                const double depth = crush - before;
                                *c_ptr = crush;
                                *f_ptr = std::min(1.0, crush / coeff.max_crush);

                                const double dv = j_mag / actor->mass_kg;
                                actor->damage.max_delta_v_mps = std::max(actor->damage.max_delta_v_mps, dv);
                                actor->damage.impacts += 1;
                                actor->damage.severity = severity_of_dv(actor->damage.max_delta_v_mps);
                                const bool was_disabled = actor->damage.disabled;
                                actor->damage.disabled = was_disabled || beyond_driving(actor->damage);

                                // Update native structural crush kernel
                                const double dx_c = best_sr.x - actor->position_m[0];
                                const double dy_c = best_sr.y - actor->position_m[1];
                                const double ca = std::cos(actor->yaw_rad), sa = std::sin(actor->yaw_rad);
                                const double local_coord = z_idx < 2 ? (-dx_c * sa + dy_c * ca) : (dx_c * ca + dy_c * sa);
                                auto& pkt = actor->crush_faces[static_cast<std::size_t>(z_idx)];
                                if (pkt.size() >= crush_header_size + 2 * crush_station_stride) {
                                    const auto cnt = static_cast<std::size_t>(pkt[0]);
                                    junction::deposit_structural_crush(
                                        pkt.data(), cnt,
                                        CrushImpact{local_coord, eff_w * 0.5, energy / eff_w, coeff.a, coeff.b, coeff.max_crush});
                                }

                                ExternalPhysicsContactDamage out;
                                out.present = true;
                                out.zone = zone_name(z_idx);
                                out.crush_m = depth;
                                out.energy_j = energy;
                                out.delta_v_mps = dv;
                                out.disabled = actor->damage.disabled;
                                out.has_newly_disabled = true;
                                out.newly_disabled = actor->damage.disabled && !was_disabled;
                                return out;
                            };

                            const int za = impact_zone_idx(
                                pa.position_m[0], pa.position_m[1], pa.yaw_rad,
                                pa.profile.length_m, pa.profile.width_m, best_sr.x, best_sr.y);
                            const double soft_a = 1.0 / stiffness_for(pa.type, za).b;
                            double soft_b = 0.0;
                            PhysicsActor* pb_ptr = (b_is_object || b_static) ? nullptr : &physics_actors_[phys_b];
                            if (pb_ptr) {
                                const int zb = impact_zone_idx(
                                    pb_ptr->position_m[0], pb_ptr->position_m[1], pb_ptr->yaw_rad,
                                    pb_ptr->profile.length_m, pb_ptr->profile.width_m, best_sr.x, best_sr.y);
                                soft_b = 1.0 / stiffness_for(pb_ptr->type, zb).b;
                            }
                            const ExternalPhysicsContactDamage dmg_a = apply_crush(&pa, soft_a, soft_b);
                            const ExternalPhysicsContactDamage dmg_b = apply_crush(pb_ptr, soft_b, soft_a);

                            WorldEvent cev;
                            cev.type = "contact";
                            cev.is_contact = true;
                            cev.agent_ids = {pa.id, b_id};
                            cev.has_position = true;
                            cev.position_m = Vec3{best_sr.x, best_sr.y, best_sr.z};
                            const double n_len = std::hypot(best_sr.normal.x, best_sr.normal.y);
                            if (n_len > 0.0) {
                                cev.has_normal_xy = true;
                                cev.normal_xy = {best_sr.normal.x / n_len, best_sr.normal.y / n_len};
                            }
                            cev.kind = classify_contact_kind(pa.type, pa.yaw_rad, false, b_type, b_yaw, b_static, best_sr.normal);
                            cev.contact_time_ns = step_origin_ns + static_cast<int64_t>(std::llround((sub_start_t + elapsed_sub) * 1e9));
                            cev.relative_speed_mps = rel_speed;
                            cev.has_closing_speed = true;
                            cev.closing_speed_mps = cr.closing_speed;
                            cev.has_normal_impulse = true;
                            cev.normal_impulse_ns = cr.normal_impulse;
                            cev.has_tangent_impulse = true;
                            cev.tangent_impulse_ns = cr.tangent_impulse;
                            cev.has_dissipated_energy = true;
                            cev.dissipated_energy_j = cr.dissipated_energy;
                            const double max_dv = std::max(dmg_a.delta_v_mps, dmg_b.delta_v_mps);
                            if (max_dv > 0.0) cev.severity = severity_of_dv(max_dv);
                            cev.has_contact_damage = true;
                            cev.contact_damage = {dmg_a, dmg_b};
                            events.push_back(std::move(cev));
                        }
                    } else {
                        // Slight nudge past grazing contact so loop makes progress
                        remaining = std::max(0.0, remaining - 1e-4);
                        elapsed_sub += 1e-4;
                    }
                }

                // Positional overlap separation between physics actors
                for (std::size_t i = 0; i < physics_actors_.size(); ++i) {
                    for (std::size_t j = i + 1; j < physics_actors_.size(); ++j) {
                        PhysicsActor& a = physics_actors_[i];
                        PhysicsActor& b = physics_actors_[j];
                        if (!a.internal_physics && !b.internal_physics) continue;
                        const ObbBox ba{a.position_m[0], a.position_m[1], a.position_m[2], a.yaw_rad,
                                        a.profile.length_m, a.profile.width_m, effective_height(a.profile)};
                        const ObbBox bb{b.position_m[0], b.position_m[1], b.position_m[2], b.yaw_rad,
                                        b.profile.length_m, b.profile.width_m, effective_height(b.profile)};
                        const ObbOverlapResult ov = check_obb_overlap(ba, bb);
                        if (!ov.hit || ov.depth < 0.005) continue;
                        const double inv_a = a.internal_physics ? 1.0 / a.mass_kg : 0.0;
                        const double inv_b = b.internal_physics ? 1.0 / b.mass_kg : 0.0;
                        const double total_inv = inv_a + inv_b;
                        if (total_inv <= 0.0) continue;
                        const double corr = (ov.depth - 0.004) * 0.8;
                        a.position_m[0] -= ov.normal.x * corr * inv_a / total_inv;
                        a.position_m[1] -= ov.normal.y * corr * inv_a / total_inv;
                        b.position_m[0] += ov.normal.x * corr * inv_b / total_inv;
                        b.position_m[1] += ov.normal.y * corr * inv_b / total_inv;
                        const ContactBody cb_a{{a.position_m[0], a.position_m[1]}, {a.velocity_mps[0], a.velocity_mps[1]},
                                               a.yaw_rate_rad_s, inv_a, a.internal_physics ? 1.0 / a.inertia_kg_m2 : 0.0};
                        const ContactBody cb_b{{b.position_m[0], b.position_m[1]}, {b.velocity_mps[0], b.velocity_mps[1]},
                                               b.yaw_rate_rad_s, inv_b, b.internal_physics ? 1.0 / b.inertia_kg_m2 : 0.0};
                        const ContactResult sep_cr = junction::solve_contact_impulse(
                            cb_a, cb_b, {ov.point[0], ov.point[1]}, ov.normal, 0.0, kContactFriction);
                        if (sep_cr.applied) {
                            if (a.internal_physics) {
                                a.velocity_mps[0] = sep_cr.first.velocity.x;
                                a.velocity_mps[1] = sep_cr.first.velocity.y;
                                a.yaw_rate_rad_s = sep_cr.first.yaw_rate;
                            }
                            if (b.internal_physics) {
                                b.velocity_mps[0] = sep_cr.second.velocity.x;
                                b.velocity_mps[1] = sep_cr.second.velocity.y;
                                b.yaw_rate_rad_s = sep_cr.second.yaw_rate;
                            }
                        }
                    }
                }

                // Surface / post-crash braking drag to rest
                for (auto& pa : physics_actors_) {
                    if (!pa.internal_physics || !pa.moving) continue;
                    const double spd = std::hypot(pa.velocity_mps[0], pa.velocity_mps[1]);
                    if (spd > 0.0) {
                        const double scale = std::max(0.0, 1.0 - kPostCrashDragMps2 * h / spd);
                        pa.velocity_mps[0] *= scale;
                        pa.velocity_mps[1] *= scale;
                    }
                    pa.yaw_rate_rad_s *= std::exp(-kPostCrashYawDamp * h);
                    if (std::hypot(pa.velocity_mps[0], pa.velocity_mps[1]) <= 0.05 && std::abs(pa.yaw_rate_rad_s) <= 0.02) {
                        pa.velocity_mps[0] = 0.0;
                        pa.velocity_mps[1] = 0.0;
                        pa.yaw_rate_rad_s = 0.0;
                    }
                }
            }

            // Project final footprints and emit vehicle_physics_motion / vehicle_disabled events
            for (std::size_t i = 0; i < physics_actors_.size(); ++i) {
                PhysicsActor& pa = physics_actors_[i];
                if (!pa.internal_physics) continue;
                const bool was_active = i < phys_active_at_start.size() && phys_active_at_start[i];
                if (!was_active && !pa.takeover_pending && !pa.moving) continue;

                const double h_m = effective_height(pa.profile);
                const auto crash_envelope = pa.permanent_crush.envelope(pa.profile.width_m);
                const double shift = crash_envelope.center_offset();
                auto envelope_center = pa.position_m;
                if (shift != 0.0) {
                    envelope_center[0] += std::cos(pa.yaw_rad) * shift;
                    envelope_center[1] += std::sin(pa.yaw_rad) * shift;
                }
                const auto articulated = crash_.articulated.find(pa.id);
                SweepBody front_hull{envelope_center[0], envelope_center[1], envelope_center[2], pa.yaw_rad,
                    0, 0, 0, 0, crash_envelope.length_after(pa.profile.length_m), pa.profile.width_m, h_m, false, nullptr, 0};
                bool pitched_hull = false;
                if (articulated != crash_.articulated.end()) {
                    const auto& front = articulated->second.tractor;
                    if (front.suspension && front.suspension->collision_floor) {
                        pitched_hull = true;
                        const auto outline = pa.permanent_crush.outline(front.length, front.width);
                        front_hull = tractor_pitch_footprint({front.position[0], front.position[1], front.position[2], front.yaw,
                            0, 0, 0, 0, front.length, front.width, front.height, false, outline.data(), outline.size() / 2}, *front.suspension);
                    }
                }
                project_box({front_hull.x, front_hull.y, front_hull.z}, front_hull.yaw, front_hull.length, front_hull.width,
                            front_hull.height, pa.occupied, pa.blocked_lane_ids);
                bool stopped = std::hypot(pa.velocity_mps[0], pa.velocity_mps[1]) == 0.0 && pa.yaw_rate_rad_s == 0.0;
                if (pa.suspension_heave) {
                    const auto& heave = *pa.suspension_heave;
                    stopped &= std::abs(heave.displacement) < 0.0001 && std::abs(heave.rate) < 0.0001 &&
                        std::abs(pa.pitch_rad) < 0.0001 && std::abs(pa.roll_rad) < 0.0001;
                }
                if (pa.guardrail_wheels.unsprung) {
                    const auto& wheels = *pa.guardrail_wheels.unsprung;
                    for (unsigned i = 0; i < wheels.size(); ++i) {
                        if (pa.guardrail_wheels.detached & (1u << i)) continue;
                        stopped &= wheels[i].displacement < 0.0001 && std::abs(wheels[i].rate) < 0.0001;
                    }
                }
                if (pa.guardrail_wheels.spin) {
                    const auto& wheels = *pa.guardrail_wheels.spin;
                    for (unsigned i = 0; i < wheels.size(); ++i) {
                        if (pa.guardrail_wheels.detached & (1u << i)) continue;
                        stopped &= std::abs(wheels[i].rate) < 0.05;
                    }
                }
                if (articulated != crash_.articulated.end()) {
                    const auto& rear = articulated->second.trailer;
                    decltype(pa.occupied) occupied;
                    std::vector<std::string> blocked;
                    SweepBody hull{rear.position[0], rear.position[1], rear.position[2], rear.yaw,
                        0, 0, 0, 0, rear.length, rear.width, rear.height, false, nullptr, 0};
                    if (rear.roll) hull = trailer_roll_footprint(hull, *rear.roll);
                    project_box({hull.x, hull.y, hull.z}, hull.yaw, hull.length, hull.width, hull.height, occupied, blocked);
                    pa.occupied.insert(pa.occupied.end(), occupied.begin(), occupied.end());
                    pa.blocked_lane_ids.insert(pa.blocked_lane_ids.end(), blocked.begin(), blocked.end());
                    std::sort(pa.blocked_lane_ids.begin(), pa.blocked_lane_ids.end());
                    pa.blocked_lane_ids.erase(std::unique(pa.blocked_lane_ids.begin(), pa.blocked_lane_ids.end()), pa.blocked_lane_ids.end());
                    stopped = stopped && rear.velocity == Vec3{} && rear.yaw_rate == 0.0 && !articulated->second.suspension_moving;
                }
                if (stopped) {
                    pa.moving = false;
                    if (pa.stopped_tick < 0) pa.stopped_tick = next_tick;
                    pa.damage.disabled = true;
                    WorldEvent ev;
                    ev.type = "vehicle_disabled";
                    ev.agent_id = pa.id;
                    ev.agent_type = pa.type;
                    ev.has_position = true;
                    ev.position_m = pa.position_m;
                    if (!pa.blocked_lane_ids.empty()) ev.lane_id = pa.blocked_lane_ids.front();
                    ev.blocked_lane_ids = pa.blocked_lane_ids;
                    events.push_back(std::move(ev));
                } else {
                    pa.moving = true;
                    pa.stopped_tick = -1;
                    WorldEvent ev;
                    ev.type = "vehicle_physics_motion";
                    ev.agent_id = pa.id;
                    ev.agent_type = pa.type;
                    ev.has_position = true;
                    ev.position_m = pa.position_m;
                    if (!pa.blocked_lane_ids.empty()) ev.lane_id = pa.blocked_lane_ids.front();
                    ev.blocked_lane_ids = pa.blocked_lane_ids;
                    ev.has_velocity = true;
                    ev.velocity_mps = pa.velocity_mps;
                    ev.has_takeover = true;
                    ev.takeover = pa.takeover_pending;
                    if (i < phys_start_pos.size()) {
                        ev.swept_blocked_lane_ids = project_swept_lanes(
                            phys_start_pos[i], phys_start_yaw[i], pitched_hull ? Vec3{front_hull.x, front_hull.y, front_hull.z} : pa.position_m, pa.yaw_rad,
                            std::max(pa.profile.length_m, front_hull.length), front_hull.width, std::max(h_m, front_hull.height));
                    }
                    events.push_back(std::move(ev));
                }
                pa.takeover_pending = false;
            }
        }

        for (auto& ev : escalated_contacts) {
            const bool reported = std::any_of(events.begin(), events.end(), [&](const WorldEvent& other) {
                return other.is_contact && (other.agent_ids == ev.agent_ids ||
                    (other.agent_ids[0] == ev.agent_ids[1] && other.agent_ids[1] == ev.agent_ids[0]));
            });
            if (!reported && !crash_.bodies.down(ev.agent_ids[0]) && !crash_.bodies.down(ev.agent_ids[1])) events.push_back(std::move(ev));
        }

        const auto note_contacts = [&](const WorldEvent& ev) {
            if (ev.is_contact) contacted_ids_.insert(ev.agent_ids.begin(), ev.agent_ids.end());
        };
        for (const auto& ev : events) note_contacts(ev);
        for (std::size_t i = 0, end = events.size(); i < end; ++i) {
            if (events[i].type != "vehicle_disabled" || contacted_ids_.count(events[i].agent_id)) continue;
            const auto meeting = meetings_.find(events[i].agent_id);
            if (meeting == meetings_.end()) continue;
            note_contacts(meeting->second);
            events.push_back(meeting->second);
        }

        if (scenario_->minor_contact_after_ticks > 0 || scenario_->wreck_clearance) {  // every new contact makes one accident of the two and starts the time again
            for (const auto& ev : events) if (ev.is_contact) touched.emplace_back(ev.agent_ids[0], ev.agent_ids[1]);
            const auto actor = [&](const std::string& id) {
                const auto at = std::find_if(physics_actors_.begin(), physics_actors_.end(), [&](const PhysicsActor& row) { return row.id == id; });
                return at == physics_actors_.end() ? nullptr : &*at;
            };
            for (const auto& [first, second] : touched) {
                for (const auto& [id, other] : {std::pair{first, second}, std::pair{second, first}}) {
                    PhysicsActor* pa = actor(id);
                    if (!pa) continue;
                    if (!pa->accident) {
                        accidents_.emplace_back();
                        pa->accident = accidents_.size();
                    }
                    pa->stopped_tick = pa->moving ? -1 : next_tick;
                    Accident& row = accidents_[pa->accident - 1];
                    if (scenario_->wreck_clearance && !pa->lone.founder.empty()) {
                        behaviour::merge_wrecks(*scenario_->wreck_clearance, row.recovery, pa->lone, scenario_->step_ns / 1e9);
                        pa->lone = {};
                    }
                    if (PhysicsActor* hit = actor(other)) {
                        if (const std::size_t old = hit->accident; old && old != pa->accident) {  // two accidents become one
                            row.stays |= accidents_[old - 1].stays;
                            row.unproven.insert(accidents_[old - 1].unproven.begin(), accidents_[old - 1].unproven.end());
                            row.last_stop = std::max(row.last_stop, accidents_[old - 1].last_stop);
                            if (scenario_->wreck_clearance) {
                                behaviour::merge_wrecks(*scenario_->wreck_clearance, row.recovery, accidents_[old - 1].recovery, scenario_->step_ns / 1e9);
                            }
                            for (auto& member : physics_actors_) if (member.accident == old) member.accident = pa->accident;
                        }
                        hit->accident = pa->accident;
                    } else if (std::none_of(physics_objects_.begin(), physics_objects_.end(), [&](const PhysicsObject& o) { return o.id == other; })) {
                        row.stays = true;  // an unknown partner (not a placed object) could be anyone
                    }
                }
            }
            // noted while they are here, so it holds after one is taken away. "minor" is the existing delta-v class (severity_of_dv): above it
            // an occupant may be hurt; of a vehicle held by the physics side the core knows no injury
            for (const auto& pa : physics_actors_) {
                if (!pa.accident) continue;
                Accident& row = accidents_[pa.accident - 1];
                // a struck walker or a fallen rider latches; a rider with no record blocks until the core computes one, and his name stays
                // on the accident if he is taken away first
                row.stays |= !pa.internal_physics || pa.type == "pedestrian" || crash_.bodies.fell(pa.id) || severity_of_dv(pa.damage.max_delta_v_mps) != "minor";
                if (two_wheeler(pa.type)) {
                    if (crash_.bodies.seated(pa.id)) row.unproven.erase(pa.id);
                    else row.unproven.insert(pa.id);
                }
                row.last_stop = std::max(row.last_stop, pa.stopped_tick);
            }
        }

        if (!tolerated_pairs.empty()) {
            // Resolve end-of-tick overlaps without changing the sweeps used by the rigid-body solver.
            // Each agent's total correction is bounded by its deepest tolerated end overlap.
            std::vector<double> remaining_correction(n_step, 0.0);
            for (const auto& pair : tolerated_pairs) {
                auto& limit = remaining_correction[pair.follower];
                limit = std::max(limit, pair.depth);
            }
            auto cap_speed = [&](std::size_t index, double cap) {
                Agent& agent = stepped[index].agent;
                if (agent.speed <= cap) return;
                agent.speed = cap;
                applied[index].speed_mps = cap;
                applied[index].acceleration_mps2 = (cap - agents_[index].speed) / dt;
            };
            // V7-03 moving-only: still at both ends of the tick, judged before any cap_speed, is never displaced.
            std::vector<char> still(n_step, 0);
            if (scenario_->touch_moving_only) {
                for (std::size_t i = 0; i < n_step; ++i) still[i] = agents_[i].speed <= kTolerance && stepped[i].agent.speed <= kTolerance;
            }
            for (const auto& pair : tolerated_pairs) {
                auto& follower = stepped[pair.follower];
                auto& leader = stepped[pair.leader];
                if (follower.collided || leader.collided) continue;
                cap_speed(pair.follower, pair.condition.follower_cap);
                if (pair.condition.hold_leader) cap_speed(pair.leader, 0.0);
                if (still[pair.follower] && still[pair.leader]) continue;

                const auto overlap = check_obb_overlap(traffic_box(follower.agent, follower.end_pose),
                                                       traffic_box(leader.agent, leader.end_pose));
                auto& remaining = remaining_correction[pair.follower];
                const double correction = std::min({overlap.depth, pair.depth, remaining});
                if (correction <= 0.0) continue;
                const bool push_leader = still[pair.follower];
                auto& mover = push_leader ? leader : follower;
                const double sign = push_leader ? 1.0 : -1.0;
                separate_traffic_agent(mover.agent, mover.end_pose, mover.exited, sign * overlap.normal.x * correction,
                                       sign * overlap.normal.y * correction);
                remaining -= correction;
                mover.end_pose = compute_agent_pose(mover.agent);
            }
        }
    }

    std::vector<Agent> next_agents;
    next_agents.reserve(stepped.size());
    std::vector<Agent> admission_bodies;
    std::vector<BoundaryExitedEntry> boundary_exited;
    for (auto& st : stepped) {
        if (st.collided) continue;
        if (need_endpoint_bodies) {
            admission_bodies.push_back(st.agent);
        }
        if (st.agent.failure && st.agent.speed <= kTolerance &&
            (st.agent.failure->state == "braking_in_lane" || (st.agent.failure->state == "seeking_refuge" &&
                st.agent.failure->stop_front.value_or(std::numeric_limits<double>::infinity()) <=
                    st.agent.position + st.agent.profile.length_m/2 + kTolerance))) {
            st.agent.failure->state = "awaiting_recovery";
            st.agent.failure->cap = 0;
            auto& event = events.emplace_back();
            event.type = "vehicle_failure_stop";
            event.agent_id = st.agent.id;
            event.failure = st.agent.failure;
            event.lane_id = st.end_pose.location.lane_id;
            event.has_s_m = !event.lane_id.empty();
            event.s_m = st.end_pose.s_m;
        }
        if (!st.exited) {
            next_agents.push_back(std::move(st.agent));
        } else if (st.exit_boundary) {
            emit_boundary_despawn(events, st.agent);
            if (st.agent.boundary_external) {
                const Pose p = pose_at(st.agent.route, st.agent.route.length, st.agent.speed, false);
                boundary_exited.push_back(BoundaryExitedEntry{
                    st.agent.id, next_tick, p.location.lane_id, p.s_m, st.agent.speed, p.position_m
                });
            }
        } else {
            emit_despawn(events, st.agent);
        }
    }

    const int64_t decision_tick = tick_++;
    if (scenario_->lane_changes && scenario_->lane_changes->has_restrictions()) {
        LaneChangeSystem::emit_restriction_changes(active_restrictions_, next_restrictions, events);
        active_restrictions_ = next_restrictions;
    }
    // Wait-graph trace (debug): with JUNCTION_WAIT_GRAPH set, one line per second to stderr for every standing vehicle with
    // whom each of its holds names. Read only; the frame stream is the same with and without it.
    static const bool wait_graph = std::getenv("JUNCTION_WAIT_GRAPH") != nullptr;
    if (wait_graph && next_tick % 10 == 0) {
        for (const auto& agent : next_agents) {
            if (agent.speed >= 0.5) continue;  // the measure's own threshold of standing
            const double half = agent.profile.length_m / 2, front = agent.position + half;
            const GateResult gate = gate_ahead(agent.route, agent.id, agent.type, agent.profile.length_m, agent.profile.gap_m,
                *scenario_, decision_tick, signal_states_, movement_reservations, front, 60, occupied, meta, owners, false, &agent, &control_plan);
            const RoomResult ahead = query_room_ahead(occupied, meta, owners, agent.route, agent.id, front, 60, agent.profile.gap_m,
                lateral_bounds(*scenario_, agent.profile.width_m, agent.lateral_offset_m, agent.lateral_offset_m));
            std::string merge_owner, merge_target, path_owner;
            if (scenario_->merge_guard) {
                const double room = scenario_->merge_guard->room_ahead(merge_owners, agent.route, agent.type, agent.id, front, 60, false, &merge_target);
                const auto held = merge_owners.find(merge_target);
                if (room < 60 && held != merge_owners.end()) merge_owner = held->second.id;
            }
            path_conflict_gap(*scenario_, agent.route, agent.id, front, 60, meta, &path_owner);
            const auto dash = [](const std::string& text) { return text.empty() ? "-" : text.c_str(); };
            std::fprintf(stderr, "W %lld %s %s %s %.2f %s %.2f %s %.2f %s %s\n", static_cast<long long>(next_tick), agent.id.c_str(),
                dash(agent.wait), dash(gate.reason), std::isinf(gate.gap) ? -1 : gate.gap, dash(gate.blocker),
                std::isinf(ahead.room) ? -1 : ahead.room, dash(ahead.has_leader ? ahead.leader.id : std::string{}),
                agent.position, dash(merge_owner), dash(path_owner));
        }
    }

    agents_ = std::move(next_agents);
    refresh_signals(actions.signals.empty() ? nullptr : &actions.signals);
    apply_emergency_signals(tick_);
    for (const auto& fault : scenario_->signal_faults) {
        if (fault.from != tick_ && fault.until != tick_) continue;
        auto& event = events.emplace_back();
        event.type = fault.from == tick_ ? "signal_fault_started" : "signal_fault_cleared";
        event.signal_fault = fault;
    }
    for (const auto& fallback : scenario_->signal_fallbacks) {
        if (fallback.from != tick_ && (!fallback.recovery || fallback.until != tick_)) continue;
        auto& event = events.emplace_back();
        event.type = "signal_fail_safe_phase";
        event.fail_safe_id = fallback.id;
        event.fail_safe_phase = fallback.from != tick_ ? "normal" : fallback.recovery ? "recovery_all_red" : "fallback";
        if (fallback.from == tick_) event.display_overrides = fallback.displays;
    }

    if (need_endpoint_bodies) {
        occupied.reset();
        meta.clear();
        owners.clear();
        reserve_incidents();
        reserve_roadside(tick_);
        for (const auto& body : admission_bodies) {
            if (body.lateral) {
                const auto pose = compute_agent_pose(body);
                reserve_lateral(body, pose, pose);
                continue;
            }
            const double half = body.profile.length_m / 2.0;
            reserve_footprint(
                occupied, meta, owners, body.id, body.type, body.route,
                body.position - half, body.position + half,
                track_leader, body.speed, body.profile.braking_mps2, 0, 0, 0, 0,
                lateral_bounds(*scenario_, body.profile.width_m, body.lateral_offset_m, body.lateral_offset_m));
            reserve_entry_fork(occupied, meta, owners, *scenario_, body.id, body.type, body.route, body.position - half,
                body.position + half, body.profile.width_m, track_leader, body.speed, body.profile.braking_mps2, 0, 0, 0, 0,
                lateral_bounds(*scenario_, body.profile.width_m, body.lateral_offset_m, body.lateral_offset_m));
        }
        for (const auto& pa : physics_actors_) {
            for (const auto& iv : pa.occupied) {
                reserve_projected_obstacle(occupied, meta, owners, pa.id, pa.type, iv.seg_key, iv.from, iv.until, true, false);
            }
        }
        for (const auto& obj : physics_objects_) {
            for (const auto& iv : obj.occupied) {
                reserve_projected_obstacle(occupied, meta, owners, obj.id, "object", iv.seg_key, iv.from, iv.until, false, true);
            }
        }
    } else {
        for (const auto& pa : physics_actors_) {
            if (!pa.internal_physics) continue;
            for (const auto& iv : pa.occupied) {
                reserve_projected_obstacle(occupied, meta, owners, pa.id, pa.type, iv.seg_key, iv.from, iv.until, true, false);
            }
        }
    }

    if (!parking_.empty()) {
        const auto parking_event = [&](const char* type, std::size_t index, const ArrivalRequest& request) {
            auto& event = events.emplace_back();
            event.type = type;
            event.agent_id = request.id;
            event.agent_type = request.type;
            event.parking_facility = scenario_->parking_facilities[index].id;
        };
        for (std::size_t i = 0; i < parking_.size(); ++i) {
            auto& lot = parking_[i];
            const auto& facility = scenario_->parking_facilities[i];
            auto ready = lot.entering.begin();
            while (ready != lot.entering.end() && ready->ready <= tick_) {
                parking_event("parking_parked",i,*ready->request);
                lot.parked.push_back({ready->request,std::max(ready->ready+ready->dwell,ready->release)});
                ++ready;
            }
            lot.entering.erase(lot.entering.begin(),ready);
            for (auto gate = lot.exiting.begin(); gate != lot.exiting.end();) {
                if (tick_ == gate->ready) parking_event("parking_exit_service_end",i,*gate->request);
                if (tick_ < gate->ready || !try_admit_to_road(*gate->request,*scenario_,signal_states_,movement_reservations,
                    merge_owners,tick_,occupied,meta,owners,agents_,events)) {
                    ++gate;
                    continue;
                }
                parking_event("parking_exit",i,*gate->request);
                gate = lot.exiting.erase(gate);
            }
            while (lot.exiting.size() < static_cast<std::size_t>(facility.exit_gates) && !lot.parked.empty()) {
                auto earliest = std::min_element(lot.parked.begin(),lot.parked.end(),
                    [](const auto& a,const auto& b){ return a.ready < b.ready; });
                if (earliest->ready > tick_) break;
                parking_event("parking_exit_start",i,*earliest->request);
                lot.exiting.push_back({earliest->request,tick_+facility.exit_time});
                lot.parked.erase(earliest);
            }
        }
        const auto entered = std::remove_if(agents_.begin(),agents_.end(),[&](Agent& agent) {
            if (!agent.parking || agent.speed != 0 ||
                agent.position + agent.profile.length_m/2 < agent.route.length - kTolerance) return false;
            const auto& trip = *agent.parking;
            auto& lot = parking_[trip.facility];
            const auto& facility = scenario_->parking_facilities[trip.facility];
            if (lot.parked.size()+lot.entering.size() >= static_cast<std::size_t>(facility.capacity)) {
                agent.wait = "parking_full";
                return false;
            }
            if (lot.entering.size() >= static_cast<std::size_t>(facility.entry_gates)) {
                agent.wait = "parking_gate";
                return false;
            }
            lot.entering.push_back({trip.departure,tick_+facility.entry_time,trip.dwell,trip.release});
            parking_event("parking_entry_start",trip.facility,*trip.departure);
            return true;
        });
        agents_.erase(entered,agents_.end());
    }

    while (cursor_ < scenario_->requests.size() && scenario_->requests[cursor_].tick == tick_) {
        queue_arrival(scenario_->requests[cursor_++], events);
    }
    if (live_.active) LiveControls::release(*this, tick_, events);  // v0.8
    for (auto& ext_req : incoming_requests) {
        dynamic_requests_.push_back(std::move(ext_req));
        queue_arrival(dynamic_requests_.back(), events);
    }

    driven_entry_ = {};
    std::string driven_behind;  // the entrance where it queues behind others
    if (!scenario_->driven_id.empty()) {
        // behind others who wait to come in at the same place
        for (const auto& [entrance, q] : queues_) {
            for (std::size_t i = q.head + 1; i < q.requests.size(); ++i) {
                if (q.requests[i]->id != scenario_->driven_id) continue;
                driven_entry_ = {"entry_queue", q.requests[q.head]->id, {}, {}};
                driven_behind = entrance;
            }
        }
    }
    std::unordered_set<std::string> spawned_ids;
    std::vector<std::string> remaining_queues;
    remaining_queues.reserve(queue_order_.size());
    for (const auto& entrance : queue_order_) {
        auto q_it = queues_.find(entrance);
        if (q_it == queues_.end()) continue;
        ArrivalQueue& q = q_it->second;
        const ArrivalRequest& queued = *q.requests[q.head];
        if (control_plan.closed_lanes.count(queued.start_lane_id)) {
            remaining_queues.push_back(entrance);
            continue;
        }
        std::optional<ArrivalRequest> alternate;
        if (!queued.explicit_route && !queued.required_transfer && !queued.parking && queued.transit_stops.empty()) {
            if (auto route = detour(*scenario_,queued.route,0,queued.type,queued.profile,control_plan.closed_lanes)) {
                alternate = queued;
                alternate->route = std::move(*route);
            }
        }
        const ArrivalRequest& req = alternate ? *alternate : queued;
        DrivenEntry first;
        const bool ahead_of_driven = entrance == driven_behind;
        if (!try_admit_to_road(
                req, *scenario_, signal_states_, movement_reservations, merge_owners,
                tick_, occupied, meta, owners, agents_, events,
                req.id == scenario_->driven_id ? &driven_entry_ : ahead_of_driven ? &first : nullptr)) {
            if (ahead_of_driven) {
                driven_entry_.first_reason = first.reason;
                driven_entry_.first_vehicle_id = first.vehicle_id;
            }
            remaining_queues.push_back(entrance);
            continue;
        }
        q.head++;
        pending_[req.type]--;
        spawned_ids.insert(req.id);

        WorldEvent ev;
        ev.type = "spawn";
        ev.agent_id = req.id;
        ev.agent_type = req.type;
        ev.has_request_tick = true;
        ev.request_tick = req.tick;
        ev.boundary_external = req.boundary_external;
        events.push_back(std::move(ev));

        if (q.head == q.requests.size()) {
            queues_.erase(q_it);
        } else {
            remaining_queues.push_back(entrance);
        }
    }
    queue_order_ = std::move(remaining_queues);

    for (auto& ev : events) {
        if (interaction.perception() && ev.is_contact) {
            const bool exogenous = std::any_of(ev.agent_ids.begin(), ev.agent_ids.end(), [&](const auto& id) {
                return control_plan.exogenous_sources.count(id) || actions.accelerations.count(id) ||
                    actions.target_speeds.count(id) || actions.lateral_targets.count(id);
            });
            ev.contact_onset = exogenous ? "exogenous" : "model";
        }
        if (ev.type == "junction_pass") {
            const auto key = scenario_->permit_by_movement.find(ev.movement_id);
            if (key != scenario_->permit_by_movement.end()) {
                const auto& permit = scenario_->permits[key->second];
                if (permit.junction >= 0 && scenario_->junctions[permit.junction].alternation_minimum) {
                    for (const auto& peer : scenario_->permits) {
                        if (peer.junction == permit.junction && peer.junction_approach == permit.junction_approach) {
                            junction_last_pass_[peer.key] = tick_;
                        }
                    }
                }
            }
        }
        ev.decision_tick = decision_tick;
        ev.tick = tick_;
    }

    const bool is_done = tick_ == scenario_->duration_ticks;
    StepResult result;
    result.observation = observe();
    result.events = std::move(events);
    result.applied_actions = std::move(applied);
    if (scenario_->synchronous_boundary) {
        result.boundary.active = true;
        for (const auto& in : actions.arrivals) {
            const bool entered = spawned_ids.count(in.id) > 0;
            result.boundary.requested.push_back(BoundaryRequestedEntry{in.id, entered ? "entered" : "queued"});
            if (entered) result.boundary.entered.push_back(in.id);
        }
        result.boundary.exited = std::move(boundary_exited);
        result.boundary.removed = std::move(boundary_removed);
    }
    result.done = is_done;
    if (is_done) {
        result.end_reason = "duration_reached";
    }
    return result;
}

void World::observe_pedestrians(Observation& obs) const {
    std::unordered_map<std::string, std::size_t> refuge_indexes;
    for (const auto& [id, capacity] : scenario_->pedestrian_refuges) {
        refuge_indexes.emplace(id, obs.refuge_occupancy.size());
        obs.refuge_occupancy.push_back({id, capacity, {}, {}, {}});
    }
    const auto occupancy = [&](const std::string& id) -> RefugeOccupancy& {
        return obs.refuge_occupancy[refuge_indexes.at(id)];
    };
    for (const auto& [pedestrian, refuge] : pedestrian_refuge_reservations_) {
        occupancy(refuge).reserved.push_back(pedestrian);
    }
    // pedestrian_footway only. Queue place, centre line and footway line are different places: the last published walker is
    // shown walking between them, at no more than twice its own speed, never jumping.
    const auto show = [&](double speed) {
        if (!scenario_->pedestrian_footway) return;
        auto& snap = obs.agents.back();
        auto [it, fresh] = shown_.try_emplace(snap.id, Shown{tick_, snap.pose.position_m[0], snap.pose.position_m[1]});
        auto& shown = it->second;
        if (fresh) return;
        const double dx = snap.pose.position_m[0] - shown.x, dy = snap.pose.position_m[1] - shown.y, far = std::hypot(dx, dy);
        const double most = 2 * speed * scenario_->dt * static_cast<double>(tick_ - shown.tick);
        const double part = far > most ? most / far : 1.0;
        shown = {tick_, shown.x + part * dx, shown.y + part * dy};
        snap.pose.position_m[0] = shown.x;
        snap.pose.position_m[1] = shown.y;
    };
    const auto publish = [&](const Walker& walker, bool curb) {
        const auto& stage = walker.leg();
        AgentSnapshot snap;
        snap.id = walker.request->id;
        snap.type = "pedestrian";
        snap.request_tick = walker.request->tick;
        snap.length_m = snap.width_m = kWalkerSize;
        if (stage.crossing) {
            const auto& crossing = scenario_->crosswalks[*stage.crossing];
            snap.crosswalk_id = crossing.id;
            snap.pose = crosswalk_pose(crossing, stage.direction, walker.position, walker.speed);
            if (curb && scenario_->pedestrian_footway) snap.pose = kerb_pose(crossing, walker);
        } else {
            snap.pose = scenario_->pedestrian_footway ? footway_pose(walker) : pose_at(stage.sidewalk, walker.position, walker.speed);
            snap.walk_link_id = snap.pose.location.lane_id;
            const auto found = scenario_->pedestrian_link_refuges.find(snap.walk_link_id);
            if (found != scenario_->pedestrian_link_refuges.end() && !walker.waits_for_refuge) snap.refuge_id = found->second;
        }
        if (const auto found = pedestrian_refuge_reservations_.find(snap.id); found != pedestrian_refuge_reservations_.end()) {
            snap.reserved_refuge_id = found->second;
            if (!curb && !walker.waits_for_refuge && stage.crossing && found->second == stage.destination_refuge) {
                occupancy(found->second).approaching.push_back(snap.id);
            }
        }
        if (curb) {
            snap.wait_reason = "crosswalk_entry";
            snap.refuge_id = stage.refuge_id;
            if (!has_refuge_space(snap.id, stage.destination_refuge)) snap.waiting_refuge_id = stage.destination_refuge;
        }
        if (walker.waits_for_refuge) snap.waiting_refuge_id = stage.entry_refuge;
        if (!snap.waiting_refuge_id.empty()) {
            snap.wait_reason = "refuge_full";
            occupancy(snap.waiting_refuge_id).waiting.push_back(snap.id);
        }
        obs.agents.push_back(std::move(snap));
    };
    int64_t pending = static_cast<int64_t>(pending_itineraries_.size());
    for (const auto& state : crosswalk_state_) {
        if (state.walker.request) {
            publish(state.walker, false);
            show(state.walker.request->speed);
        }
    }
    for (std::size_t i = 0; crowd_.on() && i < crosswalk_state_.size(); ++i) {  // V7-01: the crowd's walkers, with their lateral pose
        for (const auto& walker : crowd_.walkers(i)) {
            publish(Walker{walker.request, walker.stage, walker.along, walker.speed}, false);
            obs.agents.back().pose = crowd_.pose(scenario_->crosswalks[i], walker);
            show(walker.request->speed);
        }
    }
    for (const auto& walker : sidewalk_walkers_) {
        publish(walker, false);
        show(walker.request->speed);
    }
    for (const auto& state : crosswalk_state_) {
        for (const auto& walker : state.pending) {
            if (walker.request->itinerary) {
                publish(walker, true);
                show(walker.request->speed);
            } else {
                ++pending;
            }
        }
    }
    for (auto& refuge : obs.refuge_occupancy) {
        std::sort(refuge.reserved.begin(), refuge.reserved.end());
        std::sort(refuge.approaching.begin(), refuge.approaching.end());
        std::sort(refuge.waiting.begin(), refuge.waiting.end());
    }
    if (!crosswalk_state_.empty() || !scenario_->pedestrians.empty() || !obs.refuge_occupancy.empty()) {
        obs.pending.push_back({"pedestrian", pending});
    }
}

Observation World::observe() const {
    Observation obs;
    obs.tick = tick_;
    for (std::size_t i = 0; i < parking_.size(); ++i) {
        const auto& lot = parking_[i];
        const auto& facility = scenario_->parking_facilities[i];
        obs.parking.push_back({facility.id,facility.capacity,static_cast<int64_t>(lot.entering.size()),
            static_cast<int64_t>(lot.parked.size()),static_cast<int64_t>(lot.exiting.size()),
            std::count_if(lot.exiting.begin(),lot.exiting.end(),[&](const auto& gate){ return gate.ready <= tick_; })});
    }
    obs.time_ns = tick_ * scenario_->step_ns;
    obs.closed_lane_ids = closed_lane_ids_;
    for (const auto& fault : scenario_->signal_faults) {
        if (fault.from <= tick_ && tick_ < fault.until) obs.signal_faults.push_back(fault);
    }
    for (const auto& fallback : scenario_->signal_fallbacks) {
        if (fallback.from <= tick_ && tick_ < fallback.until) obs.signal_fallbacks.push_back(fallback);
    }
    for (const auto& crossing : scenario_->rail_crossings) obs.rail_crossings.push_back(rail_at(crossing,tick_));
    for (const auto& [id,patch] : surface_patches_) obs.surface_patches.push_back(patch);
    for (const auto& row : road_incidents_) obs.road_incidents.push_back(row.second);
    obs.signals.reserve(scenario_->signal_groups.size());
    for (const auto& group : scenario_->signal_groups) {
        auto it = signal_states_.find(group.id);
        if (it != signal_states_.end()) {
            obs.signals.push_back(it->second);
        } else {
            obs.signals.push_back(SignalStateSnapshot{group.id, "unknown", false, 0, 0, {}});
        }
    }
    if (scenario_->lane_changes && scenario_->lane_changes->has_restrictions()) {
        obs.has_lane_change_restrictions = true;
        obs.active_lane_change_restriction_ids = active_restrictions_.ordered_ids;
    }
    obs.has_emergency_response = scenario_->emergency_response.has_value();
    for (const auto& phase : emergency_priority_) if (!phase.phase.empty()) obs.emergency_priority.push_back(phase);
    for (const auto& [id, signal] : emergency_signals_) obs.emergency_signals.push_back(signal);
    obs.agents.reserve(agents_.size() + physics_actors_.size());
    std::vector<std::size_t> area_offsets;
    for (const auto& area : scenario_->waiting_areas) {
        auto& slots = obs.waiting_areas[area.id];
        area_offsets.push_back(slots.size());
        for (std::size_t i = 0; i < area.slots.size(); ++i) {
            slots.push_back({area.slot_offset + i, area.slots[i].position, area.channel, {}, {}});
        }
    }
    const auto claim = [&](const WaitingAreaState& box, const std::string& id, const char* stage) {
        auto& slot = obs.waiting_areas.at(scenario_->waiting_areas[box.area].id)[area_offsets[box.area] + box.slot];
        slot.agent = id;
        slot.stage = stage;
    };
    for (const auto& agent : agents_) {
        AgentSnapshot snap;
        snap.id = agent.id;
        snap.type = agent.type;
        if (agent.transit_ready >= 0 && agent.transit_index < agent.transit_stops.size()) {
            const auto& stop = *agent.transit_stops[agent.transit_index].stop;
            snap.transit_stop = stop.id;
            snap.transit_lane = stop.lane;
            snap.transit_ready = agent.transit_ready;
        }
        snap.emergency_passage = agent.emergency_passage;
        snap.emergency_responder = agent.emergency_responder;
        snap.failure = agent.failure;
        if (agent.parking || agent.parking_exit) {
            snap.parking_inbound = agent.parking.has_value();
            snap.parking_facility = scenario_->parking_facilities[agent.parking ? agent.parking->facility : *agent.parking_exit].id;
        }
        snap.response_role = agent.response_role;
        snap.response_to = agent.response_to;
        snap.request_tick = agent.request_tick;
        snap.wait_reason = agent.wait;
        snap.length_m = agent.profile.length_m;
        snap.width_m = agent.profile.width_m;
        snap.has_height = agent.profile.has_height;
        snap.height_m = agent.profile.height_m;
        const bool perceive_pitch = scenario_->perception.sensors_configured || scenario_->perception.visibility_configured;
        Pose base_pose = pose_at(agent.route, agent.position, agent.speed, perceive_pitch);
        if (agent.has_lane_change) {
            snap.has_lane_change = true;
            LaneChangeSystem::apply_pose(agent, base_pose, snap.pose, snap.lane_change, perceive_pitch);
        } else {
            snap.pose = std::move(base_pose);
        }
        if (agent.waiting_area.area >= 0) {
            const auto& box = agent.waiting_area;
            const auto& area = scenario_->waiting_areas[box.area];
            snap.waiting_area_id = area.id;
            snap.waiting_area_channel_id = area.channel;
            snap.waiting_area_stage = waiting_stage(box.stage);
            snap.waiting_slot = area.slot_offset + box.slot;
            claim(box, agent.id, waiting_stage(box.stage));
            if (agent.waiting_transfer) {
                const auto& target = agent.waiting_transfer->next_box;
                const auto& channel = scenario_->waiting_areas[target.area];
                snap.target_channel_id = channel.channel;
                snap.target_waiting_slot = channel.slot_offset + target.slot;
                claim(target, agent.id, "transferring");
            }
        }
        if (scenario_->vehicle_lights && agent.type != "bicycle") {
            const double front = agent.position + agent.profile.length_m / 2;
            for (const auto& step : agent.route.transitions) {
                if (step.exit <= agent.position || step.movement_id.empty()) continue;
                if (step.entry - front > 150) break;
                snap.route_ahead.emplace_back(step.movement_id, std::round(std::max(0.0, step.entry - front) * 100) / 100);
            }
            const auto& intent = agent.lane_change_intent;
            if (!agent.has_lane_change && agent.has_lane_change_intent && intent.announced &&
                snap.pose.location.kind == SegmentLocation::Kind::Lane && snap.pose.location.lane_id == intent.zone->from &&
                snap.pose.s_m < intent.zone->end) {
                snap.lane_change_target = intent.zone->to;
            }
        }
        apply_lateral_pose(agent, snap.pose);
        apply_waiting_pose(agent, snap.pose);
        if (agent.lateral || agent.lateral_offset_m != 0 || agent.lateral_velocity_mps != 0) snap.lateral_offset_m = agent.lateral_offset_m;
        apply_contact_offset(agent, snap.pose);
        if (agent.required_transfer) {
            snap.required_lane_change_zone_id = agent.required_transfer->zone->id;
        }
        if (agent.destination_group) {
            snap.has_destination_group = true;
            snap.destination_group_id = agent.destination_group->id;
            snap.preferred_end_lane_id = agent.destination;
            snap.assigned_end_lane_id = agent.route.lane_ids.back();
        }
        obs.agents.push_back(std::move(snap));
    }
    observe_pedestrians(obs);
    obs.has_weather = scenario_->has_weather;
    obs.ambient_weather = scenario_->weather.ambient_at(tick_);
    for (const auto& volume : scenario_->weather.volumes) {
        if (volume.tick <= tick_ && tick_ < volume.until_tick) obs.weather.push_back(volume);
    }
    for (const auto& stop : scenario_->roadside_stops) {
        if (stop.clear_tick > 0 && stop.clear_tick <= tick_) continue;
        AgentSnapshot snap;
        snap.id = stop.id;
        snap.type = stop.type;
        snap.length_m = stop.profile.length_m;
        snap.width_m = stop.profile.width_m;
        snap.has_height = true;
        snap.height_m = effective_height(stop.profile);
        snap.pose = stop.pose;
        snap.lateral_offset_m = stop.lateral_offset;
        snap.roadside_stop_kind = stop.kind;
        obs.agents.push_back(std::move(snap));
    }
    for (const auto& pa : physics_actors_) {
        AgentSnapshot snap;
        snap.id = pa.id;
        snap.type = pa.type;
        snap.failed_components = pa.failed_components;
        snap.source_vehicle_id = pa.source_vehicle_id;
        snap.body_bounds = pa.body_bounds;
        snap.crush_geometry = pa.permanent_crush;
        snap.tow_vehicle_id = pa.tow_vehicle_id;
        snap.response_role = pa.response_role;
        snap.response_to = pa.response_to;
        snap.request_tick = pa.request_tick;
        snap.wait_reason = pa.awaits_recovery && !pa.moving ? std::string("waiting_for_recovery") :
            pa.moving || pa.type == "pedestrian" ? std::string{} : std::string("vehicle_disabled");
        snap.length_m = pa.profile.length_m;
        snap.width_m = pa.profile.width_m;
        snap.has_height = true;
        snap.height_m = effective_height(pa.profile);
        snap.pose.position_m = pa.position_m;
        snap.pose.yaw_rad = pa.yaw_rad;
        snap.pose.velocity_mps = pa.velocity_mps;
        if (!pa.blocked_lane_ids.empty()) {
            snap.pose.location.kind = SegmentLocation::Kind::Lane;
            snap.pose.location.lane_id = pa.blocked_lane_ids.front();
        }
        snap.has_physics = true;
        snap.physics_state = pa.moving ? "moving" : "settled";
        snap.pitch_rad = pa.pitch_rad;
        snap.roll_rad = pa.roll_rad;
        snap.tyre_skid = pa.tyre_skid;
        snap.suspension_heave = pa.suspension_heave;
        snap.suspension_geometry = pa.suspension_geometry;
        snap.detached_wheel_mask = pa.guardrail_wheels.detached;
        snap.yaw_rate_rad_s = pa.yaw_rate_rad_s;
        snap.blocked_lane_ids = pa.blocked_lane_ids;
        if (pa.type != "pedestrian" && (pa.damage.impacts > 0 || !pa.moving || pa.damage.disabled)) {
            snap.damage.present = true;
            snap.damage.front = round_to(pa.damage.front, 1000.0);
            snap.damage.rear = round_to(pa.damage.rear, 1000.0);
            snap.damage.left = round_to(pa.damage.left, 1000.0);
            snap.damage.right = round_to(pa.damage.right, 1000.0);
            snap.damage.crush_front_m = round_to(pa.damage.crush_front, 1000.0);
            snap.damage.crush_rear_m = round_to(pa.damage.crush_rear, 1000.0);
            snap.damage.crush_left_m = round_to(pa.damage.crush_left, 1000.0);
            snap.damage.crush_right_m = round_to(pa.damage.crush_right, 1000.0);
            snap.damage.disabled = pa.moving ? pa.damage.disabled : true;
            snap.damage.severity = pa.damage.severity;
            snap.damage.max_delta_v_mps = round_to(pa.damage.max_delta_v_mps, 100.0);
        }
        obs.agents.push_back(std::move(snap));
    }
    if (!scenario_->body_variants.empty() || !external_variants_.empty()) for (auto& row : obs.agents) {
        if (const auto* variant = body_variant(row.id)) row.variant = *variant;
    }
    if (!scenario_->crash_physics.articulations.empty()) {
        for (auto& agent : obs.agents) {
            const auto found = crash_.articulated.find(agent.id);
            if (found != crash_.articulated.end()) {
                agent.articulation = found->second;
                continue;
            }
            const auto spec = scenario_->crash_physics.articulations.find(agent.id);
            if (agent.type != "articulated_vehicle" || agent.has_physics || spec == scenario_->crash_physics.articulations.end()) continue;
            const auto& cfg = spec->second;
            const auto& pose = agent.pose;
            const double shift = (agent.length_m - cfg.tractor_length) / 2;
            const ArticulatedBody tractor{{pose.position_m[0] + shift * std::cos(pose.yaw_rad),
                    pose.position_m[1] + shift * std::sin(pose.yaw_rad), pose.position_m[2]},
                pose.velocity_mps, pose.yaw_rad, 0, cfg.tractor_length, agent.width_m, agent.has_height ? agent.height_m : 1.5};
            const auto stop = cfg.hitch_angle_limit > 0 ?
                std::optional{ArticulationStopState{0, cfg.hitch_angle_limit, 0, false}} : std::nullopt;
            agent.articulation = ArticulatedVehicle{tractor, straight_trailer(cfg, tractor), stop};
        }
    }
    obs.physics_objects.reserve(physics_objects_.size());
    for (const auto& obj : physics_objects_) {
        PhysicsObjectSnapshot snap;
        snap.id = obj.id;
        snap.kind = obj.kind;
        snap.physics_state = obj.moving ? "moving" : "settled";
        snap.position_m = obj.position_m;
        snap.velocity_mps = obj.velocity_mps;
        snap.yaw_rad = obj.yaw_rad;
        snap.pitch_rad = obj.pitch_rad;
        snap.roll_rad = obj.roll_rad;
        snap.length_m = obj.length_m;
        snap.width_m = obj.width_m;
        snap.height_m = obj.height_m;
        snap.has_mass = obj.has_mass;
        snap.mass_kg = obj.mass_kg;
        snap.pole_released_contact = obj.pole_released_contact;
        snap.guardrail_profile = obj.guardrail_profile;
        const auto* rail_roll = obj.guardrail_roll ? &*obj.guardrail_roll : obj.guardrail_span_roll.get();
        if (rail_roll) {
            const auto& motion = rail_roll->motion;
            std::optional<double> touchdown;
            if (motion.uses_mapped_road()) {
                for (const auto time : {motion.base_ground_contact_s(), motion.tip_ground_contact_s(), motion.shaft_ground_contact_s()}) {
                    if (time && (!touchdown || *time < *touchdown)) touchdown = time;
                }
            }
            snap.guardrail_roll = PhysicsObjectSnapshot::GuardrailRoll{motion.center(), motion.angular_velocity(),
                motion.ground_impulse(), touchdown};
        }
        if (const auto& wheel = obj.released_wheel) {
            const auto& body = wheel->motion;
            const auto first = body.base_ground_contact_s(), second = body.tip_ground_contact_s();
            const auto ground = first && second ? std::optional{std::min(*first, *second)} : first ? first : second;
            snap.wheel_motion = PhysicsObjectSnapshot::WheelMotion{body.center(), body.angular_velocity(), body.orientation(),
                body.ground_impulse(), ground};
        }
        const auto support = scenario_->crash_physics.breakaway_poles.find(obj.id);
        if (support != scenario_->crash_physics.breakaway_poles.end()) {
            snap.tip_diameter_m = support->second.tip_diameter;
            snap.pole_slipbase_upper_plate = support->second.upper_plate;
            snap.pole_slipbase_clamps = support->second.slipbase_clamps;
            if (support->second.slipbase_size) {
                snap.pole_slipbase = obj.pole_fall ? obj.pole_fall->slipbase() :
                    std::optional{PoleSlipbase{obj.position_m, *support->second.slipbase_size,
                        *support->second.ground_z, obj.yaw_rad}};
            }
            for (const auto& attachment : support->second.attachments) {
                if (attachment.size_m) snap.pole_housings.push_back({attachment.position_m, *attachment.size_m});
                if (const auto& tube = attachment.tube) snap.pole_tubes.push_back({attachment.position_m, tube->axis_m, tube->diameter_m});
            }
            if (!snap.pole_housings.empty() || !snap.pole_tubes.empty() || snap.pole_slipbase_upper_plate) {
                snap.pole_orientation = obj.pole_fall ? obj.pole_fall->orientation() :
                    std::array{std::cos(obj.yaw_rad / 2), 0.0, 0.0, std::sin(obj.yaw_rad / 2)};
            }
        }
        if (obj.pole_fall) {
            const auto& fall = *obj.pole_fall;
            snap.pole_fall = PhysicsObjectSnapshot::FallenPole{fall.tip(), fall.ground_impulse()};
            const auto& compression = fall.ground_compression();
            if (compression) snap.pole_fall->ground_compression = PhysicsObjectSnapshot::FallenPole::GroundCompression{
                compression->compression, compression->peak_compression, compression->damping_work};
            if (const auto& bend = fall.bending()) {
                const auto& state = bend->state;
                snap.pole_orientation = fall.orientation();
                snap.pole_fall->angular_velocity_rad_s = fall.angular_velocity();
                const auto angle = [&](PlaneVector deflection) {
                    const double magnitude = std::hypot(deflection.x, deflection.y);
                    return std::atan2(magnitude, 1 - bend->linear * (1 - bend->linear) * magnitude * magnitude);
                };
                snap.pole_fall->bend = PhysicsObjectSnapshot::FallenPole::Bend{fall.bend_station(), bend->material.station_fraction,
                    angle(state.angle), angle(state.permanent), state.plastic_work};
            }
            if (fall.slipbase()) {
                snap.slipbase_clamp_history = fall.slipbase_clamp_history();
                snap.pole_fall->first_slipbase_contact_s = fall.first_slipbase_contact_s();
                snap.pole_fall->last_slipbase_contact_s = fall.last_slipbase_contact_s();
                snap.pole_fall->slipbase_normal_impulse_ns = fall.slipbase_impulse();
            }
            if (fall.has_attachment_mass()) {
                snap.pole_fall->center_of_mass_m = fall.center();
                snap.pole_fall->angular_velocity_rad_s = fall.angular_velocity();
            }
            if (fall.spatial_contacts() || compression || (support != scenario_->crash_physics.breakaway_poles.end() &&
                (support->second.ground_z || support->second.fall_lane_road))) {
                snap.pole_fall->base_ground_contact_s = fall.base_ground_contact_s();
                snap.pole_fall->tip_ground_contact_s = fall.tip_ground_contact_s();
                snap.pole_fall->shaft_ground_contact_s = fall.shaft_ground_contact_s();
                snap.pole_fall->attachment_ground_contact_s = fall.attachment_ground_contact_s();
            }
        }
        if (obj.pole_remaining_work_j) {
            const auto& support = scenario_->crash_physics.breakaway_poles.at(obj.id);
            snap.pole_support = PhysicsObjectSnapshot::PoleSupport{support.release_work_j, *obj.pole_remaining_work_j};
        }
        if (obj.guardrail_origin) {
            const auto& initial = *obj.guardrail_origin;
            const double yaw = obj.guardrail_installation_yaw;
            snap.guardrail_released = obj.guardrail_released;
            snap.guardrail_span_id = obj.guardrail_span_id;
            const auto post = scenario_->crash_physics.guardrail_posts.find(obj.id);
            if (post != scenario_->crash_physics.guardrail_posts.end()) {
                const bool retains_support = obj.guardrail_post_failed && !obj.guardrail_post_connector_failed &&
                    post->second.fractured_stiffness.has_value();
                snap.guardrail_post = PhysicsObjectSnapshot::GuardrailPost{initial, obj.guardrail_post_failed,
                    obj.guardrail_post_connector_failed, retains_support, obj.guardrail_stump_failed};
                snap.guardrail_post->cracks = obj.guardrail_post_cracks;
                if (post->second.force_displacement_curve) snap.guardrail_post->peak_deflection = obj.guardrail_post_peak_deflection;
                if (const auto& shape = post->second.geometry) {
                    const double height = obj.guardrail_stump_failed ? 0 : obj.guardrail_post_failed ? shape->stump_height : shape->height;
                    if (const auto& direct = shape->weak_axis_contact) {
                        snap.guardrail_post->direct_motion = obj.guardrail_post_direct_motion;
                        snap.guardrail_post->reference_height = direct->reference_height;
                    }
                    const auto reference = snap.guardrail_post->reference_height;
                    const auto& motion = obj.guardrail_post_direct_motion;
                    const double weak = obj.guardrail_post_failed ? 0 : motion.weak.displacement;
                    const double strong = obj.guardrail_post_failed ? 0 : motion.strong.displacement;
                    snap.guardrail_post->collision_geometry = PhysicsObjectSnapshot::GuardrailPost::CollisionGeometry{
                        shape->base_position(initial, yaw, reference ? 0 : weak, reference ? 0 : strong),
                        yaw, shape->length, shape->width, height};
                    if (reference && !obj.guardrail_post_failed) {
                        auto& collision = *snap.guardrail_post->collision_geometry;
                        if (const auto depth = shape->weak_axis_contact->soil_pivot_depth) {
                            collision.soil_pivot_depth = depth;
                            collision.lean_xy_per_m = guardrail_post_pivot(collision.base, yaw, motion, *reference, *depth).lean;
                        } else {
                            const double c = std::cos(yaw), s = std::sin(yaw);
                            collision.lean_xy_per_m = PlaneVector{
                                (c * weak - s * strong) / *reference, (s * weak + c * strong) / *reference};
                        }
                    }
                }
            }
            snap.guardrail_deflection_m = -(obj.position_m[0] - initial[0]) * std::sin(yaw) +
                (obj.position_m[1] - initial[1]) * std::cos(yaw);
            if (obj.guardrail_plastic_offset) {
                const auto& offset = *obj.guardrail_plastic_offset;
                snap.guardrail_plastic_offset_m = -offset.x * std::sin(yaw) + offset.y * std::cos(yaw);
            }
            snap.guardrail_next_joint_plastic = obj.guardrail_next_joint_plastic;
            snap.guardrail_next_joint_tension = obj.guardrail_next_joint_tension;
        }
        snap.source_agent_id = obj.source_agent_id;
        snap.source_component_id = obj.source_component_id;
        snap.blocked_lane_ids = obj.blocked_lane_ids;
        obs.physics_objects.push_back(std::move(snap));
    }
    if (scenario_->crash_physics.present) CrashPhysics::observe(*this, crash_, obs.riders, obs.ragdolls);
    obs.pending.reserve(scenario_->pending_types.size());
    for (const auto& type : scenario_->pending_types) {
        auto it = pending_.find(type);
        obs.pending.push_back(PendingCount{type, it == pending_.end() ? 0 : it->second});
    }
    if (scenario_->perception.sensors_configured || scenario_->perception.visibility_configured) {
        perception_.sample(scenario_->perception,scenario_->weather,obs);
    }
    return obs;
}

}  // namespace junction::world
