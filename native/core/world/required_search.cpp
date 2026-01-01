#include "world/required_search.h"

#include "yyjson.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <stdexcept>

namespace junction::world {

namespace {

constexpr const char* kKey = "closed_loop.required_successor_transfer_routes";
constexpr const char* kLimitCode = "REQUIRED_SUCCESSOR_ROUTE_PLANNING_LIMIT";

// A persistent list of the transfers chosen so far, so states that share a prefix share it.
struct StageLink {
    const CompiledLaneChangeZone* zone;
    Route source;  // the ordinary route driven before this transfer, ending on zone->from
    double hold;   // a station of `source`
    std::shared_ptr<const StageLink> previous;
};

struct State {
    std::string lane;
    double center;    // earliest lane-local centre station
    double cooldown;  // distance of cooldown left (m)
    std::vector<std::string> segment;           // lanes of the current ordinary segment
    std::unordered_set<std::string> visited;    // lanes used so far
    std::shared_ptr<const StageLink> stages;
};

std::string hex(double value) {
    char buffer[40];
    std::snprintf(buffer, sizeof buffer, "%a", value);
    return buffer;
}

}  // namespace

SuccessorOption parse_successor_option(yyjson_val* value) {
    SuccessorOption option;
    if (yyjson_is_bool(value)) {
        option.enabled = yyjson_get_bool(value);
        return option;
    }
    const std::string shape = std::string(kKey) + " must be a boolean or { cuts: [...] }";
    if (!yyjson_is_obj(value) || yyjson_obj_size(value) != 1) throw std::runtime_error(shape);
    yyjson_val* cuts = yyjson_obj_get(value, "cuts");
    if (!cuts || !yyjson_is_arr(cuts)) throw std::runtime_error(shape);
    option.enabled = true;
    std::size_t index = 0, count = 0;
    yyjson_val* row = nullptr;
    yyjson_arr_foreach(cuts, index, count, row) {
        yyjson_val* lane = yyjson_is_obj(row) ? yyjson_obj_get(row, "lane_id") : nullptr;
        yyjson_val* station = yyjson_is_obj(row) ? yyjson_obj_get(row, "station_m") : nullptr;
        yyjson_val* kind = yyjson_is_obj(row) ? yyjson_obj_get(row, "kind") : nullptr;
        if (!lane || !yyjson_is_str(lane) || !station || !yyjson_is_num(station) || !std::isfinite(yyjson_get_num(station)) ||
            !kind || !yyjson_is_str(kind) || yyjson_get_len(kind) == 0) {
            throw std::runtime_error(std::string(kKey) + " cuts need a known lane_id, a finite station_m and a kind");
        }
        option.cuts.push_back(SuccessorCut{
            std::string(yyjson_get_str(lane), yyjson_get_len(lane)), yyjson_get_num(station),
            std::string(yyjson_get_str(kind), yyjson_get_len(kind))});
    }
    return option;
}

std::string successor_cut_note(const SuccessorCut& cut, const std::string& start, const std::string& end) {
    char station[40];
    std::snprintf(station, sizeof station, "%g", cut.station_m);
    return "; " + cut.kind + " cut at " + station + " on " + cut.lane_id + " makes " + end + " unreachable from " + start + " by transfers";
}

SuccessorPlanner::SuccessorPlanner(SuccessorOption option, const std::vector<LaneInput>& lanes) {
    for (const auto& lane : lanes) {
        lanes_.emplace(lane.id, Lane{lane.successors, lane.allowed_types});
        lane_order_.push_back(lane.id);
    }
    for (auto& cut : option.cuts) {
        if (lanes_.count(cut.lane_id) == 0) {
            throw std::runtime_error(std::string(kKey) + " cuts need a known lane_id, a finite station_m and a kind");
        }
        cuts_.emplace(cut.lane_id, cut);  // the first cut of a lane wins
    }
}

const SuccessorCut* SuccessorPlanner::cut_in_chain(const std::shared_ptr<const RequiredTransferNode>& chain) const {
    for (const RequiredTransferNode* node = chain.get(); node; node = node->next.get()) {
        const auto it = cuts_.find(node->zone->to);
        if (it != cuts_.end()) return &it->second;
    }
    return nullptr;
}

// Lanes of `type` from which `end` can be reached over successors and untriggered zones of `type`: a necessary condition.
const std::unordered_set<std::string>& SuccessorPlanner::reaches(
    const LaneChangeSystem& changes, const std::string& end, const std::string& type) {
    const std::string key = type + '\n' + end;
    auto found = reachable_.find(key);
    if (found != reachable_.end()) return found->second;
    std::unordered_map<std::string, std::vector<std::string>> reverse;
    const auto allows = [&](const std::string& id) {
        const auto it = lanes_.find(id);
        return it != lanes_.end() && it->second.allowed_types.count(type) > 0;
    };
    for (const auto& id : lane_order_) {
        if (!allows(id)) continue;
        for (const auto& next : lanes_.at(id).successors) {
            if (allows(next)) reverse[next].push_back(id);
        }
        for (const CompiledLaneChangeZone* zone : changes.zones_from(id)) {
            if (zone->type == type && zone->trigger.empty()) reverse[zone->to].push_back(id);
        }
    }
    std::unordered_set<std::string> set{end};
    std::vector<std::string> queue{end};
    for (std::size_t i = 0; i < queue.size(); ++i) {
        const auto it = reverse.find(queue[i]);
        if (it == reverse.end()) continue;
        for (const auto& from : it->second) {
            if (set.insert(from).second) queue.push_back(from);
        }
    }
    return reachable_.emplace(key, std::move(set)).first->second;
}

SuccessorPlan SuccessorPlanner::plan(
    const LaneChangeSystem& changes, const LaneNetwork& network, const std::string& start, const std::string& end,
    const VehicleProfile& profile, double cruise, bool has_entry_front, double entry_front, double dt,
    const std::function<bool(const Route&)>& route_allowed) {
    const double center = (has_entry_front ? entry_front : profile.length_m) - profile.length_m * 0.5;
    // route_allowed reads the profile only through its length and long_vehicle; the zone window through length, width and type.
    const std::string key = start + '\n' + end + '\n' + profile.type + '\n' + hex(cruise) + '\n' + hex(center) + '\n' + hex(dt) + '\n' +
        hex(profile.length_m) + '\n' + hex(profile.width_m) + '\n' + (profile.long_vehicle ? "L" : "S");
    const auto cached = plans_.find(key);
    if (cached != plans_.end()) return cached->second;
    SuccessorPlan result = search(changes, network, start, end, profile, cruise, center, dt, route_allowed);
    plans_.emplace(key, result);
    return result;
}

SuccessorPlan SuccessorPlanner::search(
    const LaneChangeSystem& changes, const LaneNetwork& network, const std::string& start, const std::string& end,
    const VehicleProfile& profile, double cruise, double center, double dt,
    const std::function<bool(const Route&)>& route_allowed) {
    const auto& reach = reaches(changes, end, profile.type);
    const std::size_t max_transfers = LaneChangeSystem::required_max_transfers();
    const double cooldown_distance = cruise * LaneChangeSystem::required_cooldown_s();
    std::size_t units = 0;
    const auto spend = [&]() {
        const char* limit = units >= kSuccessorSearchBudget ? "search" : scenario_units_ >= kSuccessorScenarioBudget ? "scenario" : nullptr;
        if (limit) {
            throw std::runtime_error(
                std::string(kLimitCode) + ": " + start + " -> " + end + " exceeds the " + limit + " budget (search " + std::to_string(units) +
                " of " + std::to_string(kSuccessorSearchBudget) + ", scenario " + std::to_string(scenario_units_) + " of " +
                std::to_string(kSuccessorScenarioBudget) + " state units)");
        }
        ++units;
        ++scenario_units_;
    };
    const auto lane_length = [&](const std::string& id) { return network.build_route({id}).length; };
    const SuccessorCut* blocked = nullptr;
    const auto blocked_by = [&](const std::string& lane) {
        const auto it = cuts_.find(lane);
        if (it == cuts_.end()) return false;
        if (!blocked) blocked = &it->second;
        return true;
    };

    // A state is a lane, the earliest lane-local centre station, the cooldown distance left, the lanes of the current ordinary segment,
    // the lanes used so far and the transfers already chosen. States of one transfer count are visited in successor and zone order.
    std::vector<State> level;
    if (reach.count(start) > 0) level.push_back(State{start, center, 0.0, {start}, {start}, nullptr});
    for (std::size_t transfers = 0; transfers < max_transfers && !level.empty(); ++transfers) {
        std::vector<State> following;
        for (std::size_t i = 0; i < level.size(); ++i) {  // `level` grows while ordinary successors are appended
            const State state = level[i];
            spend();
            for (const CompiledLaneChangeZone* zone : changes.zones_from(state.lane)) {
                if (zone->type != profile.type || !zone->trigger.empty() || state.visited.count(zone->to) > 0 ||
                    reach.count(zone->to) == 0) continue;
                spend();
                if (blocked_by(zone->to)) continue;
                const auto window = LaneChangeSystem::required_window(*zone, profile, cruise, dt);
                const double enter_at = std::max(state.center + state.cooldown, zone->start + window.padding);
                if (window.hold < enter_at) continue;
                const Route source = network.build_route(state.segment);
                if (!route_allowed(source)) continue;
                double offset = 0.0;
                for (auto part = source.parts.rbegin(); part != source.parts.rend(); ++part) {
                    if (part->segment->location.kind == SegmentLocation::Kind::Lane && part->segment->location.lane_id == state.lane) {
                        offset = part->offset;
                        break;
                    }
                }
                const auto stages = std::make_shared<const StageLink>(StageLink{zone, source, window.hold + offset, state.stages});
                const auto final_ids = network.find_route(zone->to, end, profile.type, &state.visited);
                if (final_ids) {
                    const Route final_route = network.build_route(*final_ids);
                    if (route_allowed(final_route)) {
                        // The chain, built from the last transfer back. A transfer's route is the next transfer's ordinary route.
                        std::vector<const StageLink*> order;
                        for (const StageLink* link = stages.get(); link; link = link->previous.get()) order.push_back(link);
                        std::reverse(order.begin(), order.end());
                        std::shared_ptr<const RequiredTransferNode> head;
                        for (std::size_t k = order.size(); k > 0; --k) {
                            const StageLink& link = *order[k - 1];
                            RequiredTransferNode node{link.zone, k < order.size() ? order[k]->source : final_route, link.hold, head, true};
                            head = std::make_shared<RequiredTransferNode>(std::move(node));
                        }
                        return SuccessorPlan{head, order.front()->source.lane_ids, nullptr};
                    }
                }
                if (transfers + 1 >= max_transfers) continue;
                State next{zone->to, zone->target_at(enter_at + window.run), cooldown_distance, {zone->to}, state.visited, stages};
                next.visited.insert(zone->to);
                following.push_back(std::move(next));
            }
            for (const auto& next : lanes_.at(state.lane).successors) {
                if (state.visited.count(next) > 0 || reach.count(next) == 0) continue;
                spend();
                if (blocked_by(next)) continue;
                std::vector<std::string> segment = state.segment;
                segment.push_back(next);
                if (!network.allows_route(segment, profile.type)) continue;
                const double link_length = network.build_route({state.lane, next}).length - lane_length(state.lane) - lane_length(next);
                const double travelled = lane_length(state.lane) - state.center + link_length;
                State onward{next, 0.0, std::max(0.0, state.cooldown - travelled), std::move(segment), state.visited, state.stages};
                onward.visited.insert(next);
                level.push_back(std::move(onward));
            }
        }
        level = std::move(following);
    }
    return SuccessorPlan{nullptr, {}, blocked};
}

}  // namespace junction::world
