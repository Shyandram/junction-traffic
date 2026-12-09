#include "world/concurrent_followers.h"

#include "yyjson.h"

#include <stdexcept>
#include <string>
#include <unordered_set>

namespace junction::world {

void compile_concurrent_followers(yyjson_val* movements, const std::vector<LaneInput>& lanes, Scenario& scenario) {
    // Permits that sit on a pedestrian crosswalk (whole movement or band).
    std::unordered_set<std::size_t> crosswalk_permits;
    for (const auto& crosswalk : scenario.crosswalks) {
        crosswalk_permits.insert(crosswalk.whole_movements.begin(), crosswalk.whole_movements.end());
        for (const auto& band : crosswalk.bands) crosswalk_permits.insert(band.permit);
    }
    std::size_t index = 0, max = 0;
    yyjson_val* row = nullptr;
    yyjson_arr_foreach(movements, index, max, row) {
        yyjson_val* value = yyjson_obj_get(row, "allow_concurrent_followers");
        if (!value) continue;
        const std::string id = yyjson_get_str(yyjson_obj_get(row, "id"));
        // corridor-controls.mjs:228: undefined or a boolean
        if (!yyjson_is_bool(value)) throw std::runtime_error("Invalid concurrent follower setting for " + id);
        if (!yyjson_get_bool(value)) continue;
        const auto found = scenario.permit_by_movement.find(id);
        const auto unported = [&](const char* what) {
            return std::runtime_error(std::string("Unsupported feature in this core: allow_concurrent_followers with ") + what + " (C-106 is ported for a plain signal-controlled movement only): " + id);
        };
        if (found != scenario.permit_by_movement.end() && crosswalk_permits.count(found->second)) throw unported("a pedestrian crosswalk movement");
        // corridor-controls.mjs:243: permit.groupId !== undefined
        if (found == scenario.permit_by_movement.end() || scenario.permits[found->second].signal_group_id.empty()) {
            throw std::runtime_error("Concurrent followers require a signal-controlled movement: " + id);
        }
        MovementPermit& permit = scenario.permits[found->second];
        if (!permit.conflict_keys.empty()) throw unported("vehicle conflicts (the C-61 follower-exit reservation is not in this core)");
        if (permit.yield || permit.right_on_red) throw unported("a yield rule or right turn on red");
        if (permit.rail >= 0 || permit.single_lane >= 0 || permit.junction >= 0 || permit.all_way_stop >= 0 || !permit.stop_control_id.empty()) {
            throw unported("a rail crossing, single-lane section, unsignalized junction or stop control");
        }
        // corridor-controls.mjs:260-264: every lane that feeds the exit lane must be the movement's own approach (no conflicts, so no other excluded lanes)
        std::string incoming, outgoing;
        yyjson_val* from = yyjson_obj_get(row, "incoming_lane_id");
        yyjson_val* to = yyjson_obj_get(row, "outgoing_lane_id");
        incoming = from ? yyjson_get_str(from) : "";
        outgoing = to ? yyjson_get_str(to) : "";
        for (const auto& lane : lanes) {
            for (const auto& next : lane.successors) {
                if (next == outgoing && lane.id != incoming) {
                    throw std::runtime_error("Concurrent followers require protected approaches to a shared exit: " + id);
                }
            }
        }
        permit.concurrent_followers = true;
    }
}

}  // namespace junction::world
