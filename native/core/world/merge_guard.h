#pragma once

#include "world/profile.h"
#include "world/route.h"

#include <string>
#include <unordered_map>
#include <vector>

namespace junction::world {

struct WorldEvent;

inline constexpr double kDefaultMergeOutletClearanceM = 4.0;

struct MergeZoneInput {
    std::string target_lane_id;
    std::vector<std::string> approach_lane_ids;
    double hold_distance_m = 0.0;
    double outlet_clearance_m = kDefaultMergeOutletClearanceM;
    std::unordered_map<std::string, std::unordered_map<std::string, double>> approach_hold_by_type_m;
};

struct MergeRegion {
    std::string target;
    double start = 0.0;
    double end = 0.0;
    std::string approach;
    double clearance = 0.0;
};

struct MergeOwner {
    std::string id;
};

using MergeOwners = std::unordered_map<std::string, MergeOwner>;

/** Exclusive merge-zone guard matching research/corridor-merge-guard.mjs (mode: "exclusive"). */
class MergeGuard {
public:
    void build(std::vector<MergeZoneInput> zones, const LaneNetwork& network);

    bool covers(const std::string& target) const { return clearances_.count(target) != 0; }
    bool empty() const noexcept { return by_lane_.empty(); }

    bool has_clearances() const noexcept { return !clearances_.empty(); }

    bool can_clear_merge_outlet(
        const Route& route, const VehicleProfile& profile, bool front_arrival = false) const;

    std::vector<MergeRegion> regions_for(const Route& route, const std::string& type) const;

    double room_ahead(
        const MergeOwners& owners,
        const Route& route,
        const std::string& type,
        const std::string& agent_id,
        double front,
        double horizon,
        bool phase_1b = false,
        std::string* target = nullptr) const;

    bool can_admit(
        const MergeOwners& owners,
        const Route& route,
        const std::string& type,
        double rear,
        double front) const;

    void reserve(
        MergeOwners& owners,
        const Route& route,
        const std::string& type,
        const std::string& agent_id,
        double rear,
        double front,
        double old_front,
        std::vector<WorldEvent>* events,
        bool phase_1b = false,
        bool overrun = false) const;

    bool touches_approach(const std::string& lane_id, double lane_length, double end_s) const;
    bool touches_target(const std::string& lane_id, double start_s) const;

private:
    struct LaneRegionSpec {
        std::string target;
        std::string approach;
        double hold = 0.0;
        double clearance = 0.0;
        std::unordered_map<std::string, double> hold_by_type;
    };

    std::unordered_map<std::string, std::vector<LaneRegionSpec>> by_lane_;
    std::unordered_map<std::string, double> clearances_;
    std::unordered_map<std::string, double> max_hold_by_approach_;
};

}  // namespace junction::world
