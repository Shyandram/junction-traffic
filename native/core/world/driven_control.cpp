#include "world/driven_control.h"

#include "world/world.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>
#include <string>

namespace junction::world {
namespace {

constexpr double kSubstepS = 0.001;
constexpr double kJunctionWidthM = 3.5;  // ASSUMED: the width of a movement's path, which has none of its own
constexpr double kRouteBoundM = 5;  // ASSUMED: still on the route with the middle this near it (the next lane is)

struct Projection {
    double station = 0, offset = 0, z = 0, distance = std::numeric_limits<double>::infinity();
};

// The nearest point of the route between `from` and `to`: a local search, since a route may pass close to itself.
Projection project(const Route& route, double x, double y, double from, double to) {
    Projection best;
    for (const auto& part : route.parts) {
        if (part.end < from) continue;
        if (part.offset > to) break;
        for (const auto& span : part.segment->spans) {
            const double low = std::max(from, part.offset + span.offset), high = std::min(to, part.offset + span.end);
            const auto& [dx, dy, dz] = span.direction;
            const double planar = dx * dx + dy * dy;
            if (high < low || !(planar > 0)) continue;
            const double first = low - part.offset - span.offset, last = high - part.offset - span.offset;
            const double along = std::clamp(((x - span.start[0]) * dx + (y - span.start[1]) * dy) / planar, first, last);
            const double ex = x - span.start[0] - along * dx, ey = y - span.start[1] - along * dy;
            const double distance = std::hypot(ex, ey);
            if (distance < best.distance) {
                best = {part.offset + span.offset + along, (dx * ey - dy * ex) / std::sqrt(planar),
                    span.start[2] + along * dz, distance};
            }
        }
    }
    return best;
}

}  // namespace

DrivenBody driven_engage(const Scenario& scenario, const Agent& agent, const std::array<double, 3>& position, double yaw,
    double height_m) {
    const auto& physics = scenario.crash_physics;
    const auto spec = physics.specs.find(agent.type);
    if (!physics.present || spec == physics.specs.end()) {
        throw std::runtime_error("driven_control needs closed_loop.crash_physics with a specification for " + agent.type);
    }
    DrivenBody body;
    std::array<double, vehicle_input_stride> row{};
    std::size_t at = 0;
    row[at++] = 1;
    for (const double value : spec->second) row[at++] = value;
    at += 9;  // at rest on its springs, wheels straight
    for (const double value : {physics.mu_peak, physics.mu_slide, 0.0, 0.0, 0.0, 0.0}) row[at++] = value;
    for (const double value : {0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0}) row[at++] = value;  // pedals
    row[at++] = std::numeric_limits<double>::quiet_NaN();
    for (int corner = 0; corner < 4; ++corner) for (const double value : {0.0, 1.0, 0.0, 0.0}) row[at++] = value;
    body.vehicle.sync(row.data());
    body.pose = {position[0], position[1], position[2], yaw, agent.speed * std::cos(yaw), agent.speed * std::sin(yaw), 0, 0,
        agent.profile.length_m, agent.profile.width_m, height_m};
    return body;
}

Agent driven_advance(DrivenBody& body, const Scenario& scenario, const Agent& agent, double grip, double time) {
    const double dt = scenario.dt;
    body.vehicle.env.peak = scenario.crash_physics.mu_peak * grip;
    body.vehicle.env.slide = scenario.crash_physics.mu_slide * grip;
    body.vehicle.control = {0, body.control.steer_rad, body.control.throttle, body.control.brake, true, false, false};
    const int substeps = static_cast<int>(std::ceil(dt / kSubstepS - 1e-9));
    for (int step = 0; step < substeps; ++step) {
        body.vehicle.step(body.pose.data(), dt / substeps, time + step * (dt / substeps), true);
    }

    Agent updated = agent;
    FreePose free{body.pose[0], body.pose[1], body.pose[2], body.pose[3], body.pose[4], body.pose[5]};
    const double forward = free.vx * std::cos(free.yaw) + free.vy * std::sin(free.yaw);
    updated.speed = forward > 0 ? std::hypot(free.vx, free.vy) : 0.0;
    // On the route the station gains no more than the car moved (with a little for the inside of a bend). Off it, the station
    // is held where it left, and looked for again as far ahead as the car has driven since.
    const bool was_on = !agent.free_pose || agent.free_pose->on_route;
    const double travel = std::hypot(free.vx, free.vy) * dt, reach = 1.2 * travel + 0.2;
    const auto at = project(agent.route, free.x, free.y, std::max(0.0, agent.position - 2),
        std::min(agent.route.length, agent.position + (was_on ? reach : body.astray_m + travel + 10)));
    free.on_route = at.distance <= kRouteBoundM;
    free.rejoined = free.on_route && !was_on;
    body.astray_m = free.on_route ? 0 : body.astray_m + travel;
    if (free.on_route) {
        updated.position = std::max(agent.position, was_on ? std::min(at.station, agent.position + reach) : at.station);
        updated.lateral_offset_m = at.offset;
        body.pose[2] = free.z = at.z;
    }
    updated.lateral_velocity_mps = (updated.lateral_offset_m - agent.lateral_offset_m) / dt;
    updated.lateral.reset();
    updated.has_lane_change = updated.has_lane_change_intent = false;

    const auto& part = route_part_at(updated.route, updated.position);
    const bool lane = part.segment->location.kind == SegmentLocation::Kind::Lane;
    const auto width = lane ? scenario.network.lane_width(part.segment->location.lane_id) : std::nullopt;
    const double half_lane = width.value_or(kJunctionWidthM) / 2;
    const auto pose = pose_at(updated.route, updated.position, updated.speed, false);
    const double turned = free.yaw - pose.yaw_rad;
    const double across = std::abs(std::sin(turned)) * agent.profile.length_m / 2 + std::abs(std::cos(turned)) * agent.profile.width_m / 2;
    const double away = free.on_route ? at.distance : kRouteBoundM + across + half_lane;
    free.outside_lane = !lane || away + across > half_lane;
    free.left_lane = away - across > half_lane;
    free.along_mps = std::max(0.0, free.vx * std::cos(pose.yaw_rad) + free.vy * std::sin(pose.yaw_rad));
    updated.free_pose = free;
    return updated;
}

void driven_check(const Scenario& scenario, const StepActions& actions, bool engaged) {
    const std::string& driven = scenario.driven_id;
    for (const auto& [id, control] : actions.driven_controls) {
        if (driven.empty() || id != driven) throw std::runtime_error("driven_control is for only the --driven car, not " + id);
        if (!(control.throttle >= 0 && control.throttle <= 1 && control.brake >= 0 && control.brake <= 1) ||
            !std::isfinite(control.steer_rad)) {
            throw std::runtime_error("driven_control: throttle and brake are 0 to 1, steer_rad a number");
        }
    }
    if (!engaged && actions.driven_controls.empty()) return;
    if (actions.accelerations.count(driven) || actions.target_speeds.count(driven) || actions.speed_caps.count(driven) ||
        actions.lateral_targets.count(driven) || actions.lane_change_requests.count(driven)) {
        throw std::runtime_error("A car driven by its pedals takes no other action: " + driven);
    }
}

}  // namespace junction::world
