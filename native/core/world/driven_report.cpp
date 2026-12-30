#include "world/driven_report.h"

#include "world/world.h"

#include <stdexcept>
#include <cstdlib>

#include "yyjson.h"
#include <algorithm>
#include <vector>
#include <cmath>

namespace junction::world {

void DrivenReport::offer(std::vector<DrivenOffer>& out, const LaneChangeSystem& zones, const Agent& agent, const LaneNetwork& network,
                         const SegmentIntervalsMap& occupied, const ActiveRestrictions& restrictions, int64_t tick, double dt,
                         const LaneChangeCheckCallbacks& checks, const char* held) {
    for (const CompiledLaneChangeZone* zone : zones.policy_zones(agent)) {
        DrivenOffer row{zone->id, false, held ? held : ""};
        for (const double ahead : {0.0, agent.speed * dt}) {
            if (held) break;
            Agent copy = agent;
            copy.position += ahead;
            std::vector<WorldEvent> events;
            const auto result = zones.plan_policy(copy, zone->id, network, occupied, restrictions, tick, dt, checks, events);
            row.accepted = result.started;
            if (!result.started) {
                // Gone from the list one tick on: the dashes end here.
                row.reason = result.defer_reason == "unavailable_zone" ? "no_room_left" : result.defer_reason;
                break;
            }
        }
        out.push_back(std::move(row));
    }
}

const Agent* DrivenReport::find(const World& world, const std::string& id) {
    for (const auto& agent : world.agents_) if (agent.id == id) return &agent;
    return nullptr;
}

const DrivenEntry& DrivenReport::entry(const World& world) { return world.driven_entry_; }
const std::vector<DrivenOffer>& DrivenReport::offers(const World& world) { return world.driven_offers_; }
const DrivenBody* DrivenReport::body(const World& world) { return world.driven_body_ ? &*world.driven_body_ : nullptr; }

std::vector<DrivenPermit> DrivenReport::permits(const Scenario& scenario, const Route& route) {
    std::vector<std::vector<std::size_t>> ahead;  // by permit key
    ahead.reserve(scenario.permits.size());
    for (const auto& permit : scenario.permits) {
        auto& keys = ahead.emplace_back();
        for (const auto& priority : permit.priorities) keys.push_back(priority.permit_key);
        if (permit.yield) keys.insert(keys.end(), permit.yield->priorities.begin(), permit.yield->priorities.end());
        std::sort(keys.begin(), keys.end());
        keys.erase(std::unique(keys.begin(), keys.end()), keys.end());
    }
    std::vector<DrivenPermit> out;
    for (const auto& step : route.transitions) {
        const auto at = scenario.permit_by_movement.find(step.movement_id);
        if (at == scenario.permit_by_movement.end()) continue;
        const MovementPermit& own = scenario.permits[at->second];
        DrivenPermit& row = out.emplace_back();
        row.movement_id = step.movement_id;
        for (const auto key : ahead[own.key]) row.yields_to.push_back(scenario.permits[key].movement_id);
        for (const auto& other : scenario.permits) {
            if (std::binary_search(ahead[other.key].begin(), ahead[other.key].end(), own.key)) row.yielded_to_by.push_back(other.movement_id);
        }
    }
    return out;
}

void DrivenReport::write(const World& world, const std::string& id, std::FILE* out) {
    auto* doc = yyjson_mut_doc_new(nullptr);
    auto* root = yyjson_mut_obj(doc);
    yyjson_mut_doc_set_root(doc, root);
    yyjson_mut_obj_add_str(doc, root, "type", "driven");
    yyjson_mut_obj_add_sint(doc, root, "tick", world.tick_);
    yyjson_mut_obj_add_strcpy(doc, root, "id", id.c_str());
    const Agent* found = find(world, id);
    yyjson_mut_obj_add_bool(doc, root, "on_road", found != nullptr);
    if (!found && !world.driven_entry_.reason.empty()) {
        auto* row = yyjson_mut_obj_add_obj(doc, root, "entry");
        yyjson_mut_obj_add_strcpy(doc, row, "reason", world.driven_entry_.reason.c_str());
        if (!world.driven_entry_.vehicle_id.empty()) yyjson_mut_obj_add_strcpy(doc, row, "vehicle_id", world.driven_entry_.vehicle_id.c_str());
        if (!world.driven_entry_.first_reason.empty()) yyjson_mut_obj_add_strcpy(doc, row, "first_reason", world.driven_entry_.first_reason.c_str());
        if (!world.driven_entry_.first_vehicle_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, row, "first_vehicle_id", world.driven_entry_.first_vehicle_id.c_str());
        }
    }
    if (found && !found->wait.empty()) {
        auto* row = yyjson_mut_obj_add_obj(doc, root, "wait");
        yyjson_mut_obj_add_strcpy(doc, row, "reason", found->wait.c_str());
        if (!found->wait_vehicle.empty()) yyjson_mut_obj_add_strcpy(doc, row, "vehicle_id", found->wait_vehicle.c_str());
        if (!found->wait_movement.empty()) yyjson_mut_obj_add_strcpy(doc, row, "movement_id", found->wait_movement.c_str());
        if (!found->wait_light.empty()) yyjson_mut_obj_add_strcpy(doc, row, "light", found->wait_light.c_str());
    }
    if (found) {
        // Stations are metres along the car's own route; `station_m` is the body centre.
        yyjson_mut_obj_add_real(doc, root, "station_m", found->position);
        if (found->free_pose && world.driven_body_) {
            yyjson_mut_obj_add_real(doc, root, "steer_rad", world.driven_body_->vehicle.steer);
            yyjson_mut_obj_add_bool(doc, root, "on_route", found->free_pose->on_route);
        }
        auto* offers = yyjson_mut_obj_add_arr(doc, root, "lane_change_offers");
        for (const auto& offer : world.driven_offers_) {
            auto* row = yyjson_mut_arr_add_obj(doc, offers);
            yyjson_mut_obj_add_strcpy(doc, row, "zone_id", offer.zone_id.c_str());
            yyjson_mut_obj_add_bool(doc, row, "accepted", offer.accepted);
            if (!offer.accepted) yyjson_mut_obj_add_strcpy(doc, row, "reason", offer.reason.c_str());
        }
        yyjson_mut_obj_add_real(doc, root, "length_m", found->profile.length_m);
        yyjson_mut_obj_add_real(doc, root, "route_length_m", found->route.length);
        auto* lanes = yyjson_mut_obj_add_arr(doc, root, "lane_ids");
        for (const auto& lane : found->route.lane_ids) yyjson_mut_arr_add_strcpy(doc, lanes, lane.c_str());
        auto* joins = yyjson_mut_obj_add_arr(doc, root, "transitions");
        for (const auto& step : found->route.transitions) {
            auto* row = yyjson_mut_arr_add_obj(doc, joins);
            yyjson_mut_obj_add_strcpy(doc, row, "next_lane_id", step.next_lane.c_str());
            yyjson_mut_obj_add_strcpy(doc, row, "movement_id", step.movement_id.c_str());
            yyjson_mut_obj_add_real(doc, row, "entry_m", step.entry);
            yyjson_mut_obj_add_real(doc, row, "exit_m", step.exit);
        }
        auto* rows = yyjson_mut_obj_add_arr(doc, root, "permits");
        for (const auto& permit : permits(*world.scenario_, found->route)) {
            auto* row = yyjson_mut_arr_add_obj(doc, rows);
            yyjson_mut_obj_add_strcpy(doc, row, "movement_id", permit.movement_id.c_str());
            auto* yields = yyjson_mut_obj_add_arr(doc, row, "yields_to");
            for (const auto& other : permit.yields_to) yyjson_mut_arr_add_strcpy(doc, yields, other.c_str());
            auto* given = yyjson_mut_obj_add_arr(doc, row, "yielded_to_by");
            for (const auto& other : permit.yielded_to_by) yyjson_mut_arr_add_strcpy(doc, given, other.c_str());
        }
    }
    std::size_t size = 0;
    char* text = yyjson_mut_write(doc, YYJSON_WRITE_NOFLAG, &size);
    yyjson_mut_doc_free(doc);
    if (!text) throw std::runtime_error("Failed to write the driven-car report");
    const bool written = std::fwrite(text, 1, size, out) == size && std::fputc('\n', out) != EOF;
    std::free(text);
    if (!written) throw std::runtime_error("Failed to write the driven-car report");
}

void DrivenReport::gate(const World& world, StepActions& actions) {
    const Scenario& scenario = *world.scenario_;
    const std::string& driven = scenario.driven_id;
    driven_check(scenario, actions, world.driven_body_.has_value());
    if (scenario.driven_lane_changes) {
        for (const auto& [id, zone] : actions.lane_change_requests) {
            if (id != driven && scenario.driven_lane_changes->knows(zone)) {
                throw std::runtime_error("Lane-change zone " + zone + " is for only the driven car, not " + id);
            }
        }
    }
    if (scenario.interaction.lateral) return;
    if (driven.empty()) {
        actions.lateral_targets.clear();
        return;
    }
    for (auto& [id, target] : actions.lateral_targets) {
        if (id != driven) throw std::runtime_error("lateral_target is for only the driven car, not " + id);
        for (const auto& agent : world.agents_) {
            if (agent.id != id || !std::isfinite(target)) continue;
            // Inside a junction there is no lane to stay in: the middle of the path.
            const auto& location = route_part_at(agent.route, agent.position).segment->location;
            const auto width = location.kind == SegmentLocation::Kind::Lane ? scenario.network.lane_width(location.lane_id) : std::nullopt;
            const double room = width ? std::max(0.0, (*width - agent.profile.width_m) / 2) : 0.0;
            target = std::clamp(target, -room, room);
        }
    }
}

void DrivenReport::hold(const World& world, const Agent& before, Agent& after, double target) {
    // ASSUMED: sideways no faster than 0.75 m/s nor a tenth of the forward speed, so nothing moves over standing still.
    constexpr double kAcross = 0.75, kSlope = 0.1;
    const Scenario& scenario = *world.scenario_;
    const double most = std::min(kAcross, kSlope * after.speed) * scenario.dt;
    double offset = before.lateral_offset_m + std::clamp(target - before.lateral_offset_m, -most, most);
    const auto& location = route_part_at(after.route, after.position).segment->location;
    if (location.kind == SegmentLocation::Kind::Lane) {
        if (const auto width = scenario.network.lane_width(location.lane_id)) {
            const double room = std::max(0.0, (*width - after.profile.width_m) / 2);
            offset = std::clamp(offset, -room, room);
        }
    }
    after.lateral_offset_m = offset;
    after.lateral_velocity_mps = (offset - before.lateral_offset_m) / scenario.dt;
}

}  // namespace junction::world
