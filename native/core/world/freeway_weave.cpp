#include "world/freeway_weave.h"

#include "world/world.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <unordered_set>

namespace junction::world {

namespace {

constexpr double kInf = std::numeric_limits<double>::infinity();

bool blocked_by_follower(const Agent& agent) {
    static const std::string kReason = "target_follower";
    return agent.lane_change_intent.has_blocked && agent.lane_change_intent.blocked_key.compare(0, kReason.size(), kReason) == 0;
}

// Already inside the relative-braking-v1 gap of its own leader: the nearest vehicle ahead on the same segment.
bool within_relative_braking(const Agent& follower, const std::vector<Agent>& agents, const Segment& segment, double center) {
    const Agent* lead = nullptr;
    double lead_center = kInf;
    for (const Agent& other : agents) {
        if (&other == &follower || other.route.parts.empty()) continue;
        const RoutePart& part = route_part_at(other.route, other.position);
        if (part.segment->key != segment.key) continue;
        const double c = other.position - part.offset;
        if (c > center && c < lead_center) { lead = &other; lead_center = c; }
    }
    if (!lead) return false;
    const double gap = (lead_center - lead->profile.length_m * 0.5) - (center + follower.profile.length_m * 0.5);
    return gap < relative_braking_gap_m(follower.speed, follower.profile.braking_mps2, lead->speed, lead->profile.braking_mps2, follower.profile.gap_m);
}

bool waiting_in_zone(const Agent& agent) {
    return agent.required_transfer && !agent.has_lane_change && agent.has_lane_change_intent &&
           agent.lane_change_intent.zone == agent.required_transfer->zone && agent.lane_change_intent.has_blocked;
}

}  // namespace

YieldCaps compute_yield_caps(const std::vector<Agent>& agents, double dt) {
    YieldCaps caps;
    for (const Agent& waiter : agents) {
        if (!waiting_in_zone(waiter) || !blocked_by_follower(waiter)) continue;
        const CompiledLaneChangeZone& zone = *waiter.required_transfer->zone;
        if (zone.yield_decel <= 0.0 || !zone.target_segment) continue;
        const RoutePart& own = route_part_at(waiter.route, waiter.position);
        if (own.segment->location.lane_id != zone.from) continue;
        const double target = zone.target_at(waiter.position - own.offset);
        const double window = zone.end - zone.start;  // the zone's own length behind the waiter's target point
        for (const Agent& follower : agents) {
            if (&follower == &waiter || follower.route.parts.empty()) continue;
            if (follower.required_transfer || follower.has_lane_change || follower.has_lane_change_intent) continue;
            const RoutePart& part = route_part_at(follower.route, follower.position);
            if (part.segment->key != zone.target_segment->key) continue;
            const double center = follower.position - part.offset;
            if (center >= target || target - center > window) continue;
            if (within_relative_braking(follower, agents, *part.segment, center)) continue;
            // Only a follower that can stop short of the waiter's body at the yield deceleration yields: it then rests at least its profile gap behind
            // the waiter, which is what a stopped waiter needs, so the yield cannot hold a follower in the waiter's way (probe doc section 4.5).
            const double room = (target - waiter.profile.length_m * 0.5) - (center + follower.profile.length_m * 0.5);
            if (room - follower.speed * follower.speed / (2.0 * zone.yield_decel) < follower.profile.gap_m) continue;
            // Several waiters: the smallest yield deceleration among them applies (the highest cap).
            const double cap = std::max(0.0, follower.speed - zone.yield_decel * dt);
            const auto [slot, fresh] = caps.try_emplace(follower.id, cap);
            if (!fresh) slot->second = std::max(slot->second, cap);
        }
    }
    return caps;
}

void WeavePriority::build(const FreewaySwitches& freeway, const std::vector<LaneChangeZoneInput>& zones, const std::vector<LaneInput>& lanes) {
    priority_zones_.clear();
    if (!freeway.weave_priority) return;
    std::unordered_map<std::string, double> limit;
    for (const auto& lane : lanes) if (lane.has_speed_limit) limit.emplace(lane.id, lane.speed_limit_mps);
    for (const auto& through_to_weave : zones) {
        if (!through_to_weave.trigger.empty() || through_to_weave.allowed_types.size() != 1) continue;
        const auto from = limit.find(through_to_weave.source_lane_id), to = limit.find(through_to_weave.target_lane_id);
        if (from == limit.end() || to == limit.end() || !(to->second < from->second)) continue;  // the target is the weave lane
        for (const auto& weave_to_through : zones) {
            if (weave_to_through.trigger.empty() && weave_to_through.allowed_types == through_to_weave.allowed_types &&
                weave_to_through.source_lane_id == through_to_weave.target_lane_id &&
                weave_to_through.target_lane_id == through_to_weave.source_lane_id) {
                priority_zones_[through_to_weave.id].push_back(weave_to_through.id);
            }
        }
    }
}

void WeavePriority::apply(std::vector<Agent>& agents) const {
    if (priority_zones_.empty()) return;
    std::unordered_set<std::string> waiting;  // priority zones with a blocked vehicle in them
    for (const Agent& agent : agents) if (waiting_in_zone(agent)) waiting.insert(agent.required_transfer->zone->id);
    if (waiting.empty()) return;
    for (Agent& agent : agents) {
        if (!waiting_in_zone(agent) || !agent.missed_exit_destination.empty()) continue;
        const auto found = priority_zones_.find(agent.required_transfer->zone->id);
        if (found == priority_zones_.end() || std::none_of(found->second.begin(), found->second.end(), [&](const auto& id) { return waiting.count(id) > 0; })) continue;
        agent.missed_exit_destination = route_part_at(agent.route, agent.position).segment->location.lane_id;  // the V-08 own-lane continuation
    }
}

}  // namespace junction::world
