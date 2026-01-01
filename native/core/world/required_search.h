#pragma once

// closed_loop.required_successor_transfer_routes (v0.4 / G12, rules register V-02, plan Task 6): a required lane transfer that is
// reached after ordinary successor lanes. required_entry (lane_change.cpp) only expands the transfers of the lane a vehicle starts on;
// this search runs where it finds nothing. Spec: docs/superpowers/research/2026-11-28-g12-f1-results/required-transfer-successors.md.
// The key is absent by default; without it the loader and the planner are byte for byte what they were.

#include "world/lane_change.h"
#include "world/route.h"

#include <cstddef>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

struct yyjson_val;

namespace junction::world {

// Computational bounds, not model values: [assumption], register V-02 and constants register (F1 C-188 measurement).
inline constexpr std::size_t kSuccessorSearchBudget = 4096;
inline constexpr std::size_t kSuccessorScenarioBudget = 32768;

// A cut: a lane that a required-transfer route may not enter before its last ordinary segment (F1-R9). Shape as F1 writes it.
struct SuccessorCut {
    std::string lane_id;
    double station_m = 0.0;
    std::string kind;
};

struct SuccessorOption {
    bool enabled = false;
    std::vector<SuccessorCut> cuts;
};

// The manifest value is a boolean or { "cuts": [{ lane_id, station_m, kind }] }. Throws std::runtime_error naming the key.
SuccessorOption parse_successor_option(yyjson_val* value);

// "; <kind> cut at <station> on <lane> makes <end> unreachable from <start> by transfers", appended to the planning error.
std::string successor_cut_note(const SuccessorCut& cut, const std::string& start, const std::string& end);

struct SuccessorPlan {
    std::shared_ptr<const RequiredTransferNode> transfer;  // null: no plan
    std::vector<std::string> initial_lane_ids;             // the ordinary route up to the first transfer's source lane
    const SuccessorCut* cut = nullptr;                      // set when a cut made the destination unreachable
};

class SuccessorPlanner {
public:
    // Throws when a cut names a lane that is not in the map.
    SuccessorPlanner(SuccessorOption option, const std::vector<LaneInput>& lanes);

    // F1-R9 for a chain required_entry found: the first transfer target in a cut lane, or null.
    const SuccessorCut* cut_in_chain(const std::shared_ptr<const RequiredTransferNode>& chain) const;

    // Search order: a route with no transfer is not searched here (find_route did that), then fewer transfers, then fixed successor
    // order and zone order. Reachability pruning from the destination comes first. At most LaneChangeSystem::required_max_transfers().
    // Budgets: kSuccessorSearchBudget per search and kSuccessorScenarioBudget over the planner's life; exhausting one throws
    // std::runtime_error "REQUIRED_SUCCESSOR_ROUTE_PLANNING_LIMIT: ..." with the counts. Equal inputs give one cached search.
    SuccessorPlan plan(
        const LaneChangeSystem& changes, const LaneNetwork& network, const std::string& start, const std::string& end,
        const VehicleProfile& profile, double cruise, bool has_entry_front, double entry_front, double dt,
        const std::function<bool(const Route&)>& route_allowed);

    std::size_t scenario_units() const noexcept { return scenario_units_; }

private:
    struct Lane {
        std::vector<std::string> successors;
        std::unordered_set<std::string> allowed_types;
    };
    SuccessorPlan search(
        const LaneChangeSystem& changes, const LaneNetwork& network, const std::string& start, const std::string& end,
        const VehicleProfile& profile, double cruise, double center, double dt,
        const std::function<bool(const Route&)>& route_allowed);
    const std::unordered_set<std::string>& reaches(
        const LaneChangeSystem& changes, const std::string& end, const std::string& type);

    std::unordered_map<std::string, Lane> lanes_;
    std::vector<std::string> lane_order_;
    std::unordered_map<std::string, SuccessorCut> cuts_;
    std::unordered_map<std::string, SuccessorPlan> plans_;
    std::unordered_map<std::string, std::unordered_set<std::string>> reachable_;
    std::size_t scenario_units_ = 0;
};

}  // namespace junction::world
