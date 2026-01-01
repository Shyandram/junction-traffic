#include "world/merge_guard.h"
#include "world/world.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>
#include <unordered_set>

namespace junction::world {
namespace {

constexpr double kTolerance = 1e-8;
constexpr double kEps = 1e-7;

bool overlaps_region(const MergeRegion& region, double rear, double front) noexcept {
    return front > region.start + kTolerance && rear < region.end - kTolerance;
}

}  // namespace

void MergeGuard::build(std::vector<MergeZoneInput> zones, const LaneNetwork& network) {
    by_lane_.clear();
    clearances_.clear();
    max_hold_by_approach_.clear();

    std::unordered_set<std::string> targets;
    for (const auto& zone : zones) {
        if (!network.has_lane(zone.target_lane_id)) {
            throw std::runtime_error("Unknown merge zone target lane: " + zone.target_lane_id);
        }
        if (!targets.insert(zone.target_lane_id).second) {
            throw std::runtime_error("Merge zone duplicate target lane: " + zone.target_lane_id);
        }
        if (zone.approach_lane_ids.size() < 2) {
            throw std::runtime_error("Expected distinct merge zone approach lanes for " + zone.target_lane_id);
        }
        std::unordered_set<std::string> seen_approaches;
        for (const auto& app : zone.approach_lane_ids) {
            if (!seen_approaches.insert(app).second) {
                throw std::runtime_error("Expected distinct merge zone approach lanes for " + zone.target_lane_id);
            }
        }
        if (!std::isfinite(zone.hold_distance_m) || zone.hold_distance_m <= 0.0) {
            throw std::runtime_error("Invalid merge zone hold distance for " + zone.target_lane_id);
        }
        if (!std::isfinite(zone.outlet_clearance_m) || zone.outlet_clearance_m <= 0.0 ||
            network.lane_length(zone.target_lane_id) < zone.outlet_clearance_m) {
            throw std::runtime_error("Insufficient or invalid merge zone clearance on " + zone.target_lane_id);
        }
        for (const auto& [lane_id, by_type] : zone.approach_hold_by_type_m) {
            if (seen_approaches.count(lane_id) == 0) {
                throw std::runtime_error("Invalid merge zone approach hold by vehicle type for " + zone.target_lane_id);
            }
            for (const auto& [type, dist] : by_type) {
                if (!std::isfinite(dist) || dist <= 0.0 || dist > zone.hold_distance_m) {
                    throw std::runtime_error("Invalid merge zone approach hold by vehicle type for " + zone.target_lane_id);
                }
            }
        }

        clearances_.emplace(zone.target_lane_id, zone.outlet_clearance_m);
        by_lane_[zone.target_lane_id].push_back(LaneRegionSpec{
            zone.target_lane_id, {}, 0.0, zone.outlet_clearance_m, {}
        });

        for (const auto& approach : zone.approach_lane_ids) {
            if (!network.has_lane(approach) || approach == zone.target_lane_id) {
                throw std::runtime_error("Invalid merge zone approach lane: " + approach);
            }
            Route pair_route;
            try {
                pair_route = network.build_route({approach, zone.target_lane_id});
            } catch (...) {
                throw std::runtime_error("Missing directed merge seam: " + approach + " -> " + zone.target_lane_id);
            }
            if (pair_route.transitions.empty() ||
                pair_route.transitions[0].entry != pair_route.transitions[0].exit) {
                throw std::runtime_error("Expected zero-length merge seam: " + approach + " -> " + zone.target_lane_id);
            }
            if (pair_route.transitions[0].entry < zone.hold_distance_m) {
                throw std::runtime_error("Merge zone hold distance exceeds approach " + approach);
            }
            auto hold_it = zone.approach_hold_by_type_m.find(approach);
            std::unordered_map<std::string, double> hold_by_type =
                hold_it == zone.approach_hold_by_type_m.end() ? std::unordered_map<std::string, double>{} : hold_it->second;
            by_lane_[approach].push_back(LaneRegionSpec{
                zone.target_lane_id, approach, zone.hold_distance_m, zone.outlet_clearance_m, std::move(hold_by_type)
            });
            auto& max_hold = max_hold_by_approach_[approach];
            max_hold = std::max(max_hold, zone.hold_distance_m);
        }
    }
}

bool MergeGuard::can_clear_merge_outlet(
    const Route& route, const VehicleProfile& profile, bool front_arrival) const {
    if (!profile.long_vehicle || clearances_.empty()) return true;
    const double tail = front_arrival ? profile.length_m : profile.length_m / 2.0;
    for (const auto& part : route.parts) {
        if (part.segment->location.kind != SegmentLocation::Kind::Lane) continue;
        auto it = clearances_.find(part.segment->location.lane_id);
        if (it == clearances_.end()) continue;
        if (route.length - part.offset < it->second + tail - kTolerance) {
            return false;
        }
    }
    return true;
}

std::vector<MergeRegion> MergeGuard::regions_for(const Route& route, const std::string& type) const {
    std::vector<MergeRegion> regions;
    if (by_lane_.empty()) return regions;
    std::unordered_map<std::string, std::string> next_lanes;
    next_lanes.reserve(route.transitions.size());
    for (std::size_t i = 0; i < route.transitions.size(); ++i) {
        next_lanes.emplace(route.lane_ids[i], route.transitions[i].next_lane);
    }
    for (const auto& part : route.parts) {
        if (part.segment->location.kind != SegmentLocation::Kind::Lane) continue;
        const std::string& lane = part.segment->location.lane_id;
        auto it = by_lane_.find(lane);
        if (it == by_lane_.end()) continue;
        for (const auto& spec : it->second) {
            if (!spec.approach.empty()) {
                auto next_it = next_lanes.find(lane);
                const std::string directed =
                    (next_it != next_lanes.end() && next_it->second == spec.target) ? spec.approach : std::string{};
                double distance = spec.hold;
                auto type_it = spec.hold_by_type.find(type);
                if (type_it != spec.hold_by_type.end()) {
                    distance = type_it->second;
                }
                regions.push_back(MergeRegion{
                    spec.target, part.end - distance, part.end, directed, spec.clearance
                });
            } else {
                regions.push_back(MergeRegion{
                    spec.target, part.offset, part.offset + spec.clearance, {}, spec.clearance
                });
            }
        }
    }
    std::stable_sort(regions.begin(), regions.end(),
        [](const MergeRegion& a, const MergeRegion& b) { return a.start < b.start; });
    return regions;
}

double MergeGuard::room_ahead(
    const MergeOwners& owners,
    const Route& route,
    const std::string& type,
    const std::string& agent_id,
    double front,
    double horizon, bool phase_1b, std::string* target) const {
    if (by_lane_.empty()) return std::numeric_limits<double>::infinity();
    for (const auto& region : regions_for(route, type)) {
        if (region.start > front + horizon) break;
        if (front < region.end - kTolerance && (!phase_1b || front <= region.start + kTolerance)) {
            auto it = owners.find(region.target);
            if (it != owners.end() && it->second.id != agent_id) {
                if (target) *target = region.target;
                return std::max(0.0, region.start - front);
            }
        }
    }
    return std::numeric_limits<double>::infinity();
}

bool MergeGuard::can_admit(
    const MergeOwners& owners,
    const Route& route,
    const std::string& type,
    double rear,
    double front) const {
    if (by_lane_.empty()) return true;
    for (const auto& region : regions_for(route, type)) {
        if (overlaps_region(region, rear, front) && owners.count(region.target) > 0) {
            return false;
        }
    }
    return true;
}

void MergeGuard::reserve(
    MergeOwners& owners,
    const Route& route,
    const std::string& type,
    const std::string& agent_id,
    double rear,
    double front,
    double old_front,
    std::vector<WorldEvent>* events, bool phase_1b, bool overrun) const {
    if (by_lane_.empty()) return;
    for (const auto& region : regions_for(route, type)) {
        if (front <= region.start + kTolerance) break;
        if (!overlaps_region(region, rear, front)) continue;
        auto it = owners.find(region.target);
        if (it != owners.end() && it->second.id != agent_id) {
            if (phase_1b) {
                if (overrun && old_front <= region.start + kTolerance) it->second.id = agent_id;
                continue;
            }
            throw std::runtime_error(
                "Overlapping merge zone footprints for " + region.target + ": " + it->second.id + ", " + agent_id);
        }
        if (it == owners.end()) {
            owners.emplace(region.target, MergeOwner{agent_id});
        }
        if (events && !region.approach.empty() && old_front <= region.start + kTolerance) {
            WorldEvent ev;
            ev.type = "merge_zone_enter";
            ev.agent_id = agent_id;
            ev.approach_lane_id = region.approach;
            ev.target_lane_id = region.target;
            events->push_back(std::move(ev));
        }
    }
}

bool MergeGuard::touches_approach(const std::string& lane_id, double lane_length, double end_s) const {
    auto it = max_hold_by_approach_.find(lane_id);
    if (it == max_hold_by_approach_.end()) return false;
    return end_s > lane_length - it->second + kEps;
}

bool MergeGuard::touches_target(const std::string& lane_id, double start_s) const {
    auto it = clearances_.find(lane_id);
    if (it == clearances_.end()) return false;
    return start_s < it->second - kEps;
}

}  // namespace junction::world
