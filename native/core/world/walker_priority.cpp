#include "world/walker_priority.h"

#include <algorithm>
#include <cmath>
#include <stdexcept>

#include "world/world.h"
#include "yyjson.h"

namespace junction::world {

namespace {
constexpr double kTolerance = 1e-8;  // world.cpp
}

PriorityConfig parse_walker_priority(yyjson_val* block, const char* key, const char* version) {
    const std::string where = std::string("closed_loop.") + key + ": ";
    PriorityConfig config;
    std::size_t idx, max;
    yyjson_val *name, *value;
    if (!yyjson_is_obj(block)) throw std::runtime_error(where + "expected an object");
    yyjson_obj_foreach(block, idx, max, name, value) {
        const std::string field = yyjson_get_str(name);
        if (field != "version" && field != "start_up_s") throw std::runtime_error(where + "unsupported " + field);
    }
    if (!yyjson_equals_str(yyjson_obj_get(block, "version"), version)) throw std::runtime_error(where + "version must be " + version);
    auto* start_up = yyjson_obj_get(block, "start_up_s");
    if (!yyjson_is_num(start_up) || !(yyjson_get_num(start_up) >= 0)) throw std::runtime_error(where + "missing parameter start_up_s");
    config.present = true;
    config.start_up_s = yyjson_get_num(start_up);
    return config;
}

// Holds the vehicles that must give way at crosswalk `index`; returns, for the vehicles that will not (they cannot stop comfortably),
// the seconds until each reaches its stop line. `held` keeps who gives way for as long as someone walks or waits there.
std::vector<double> World::priority_update(std::size_t index, bool on_crossing, bool waiting) {
    auto& held = priority_.held[index];
    std::vector<double> hazards;
    if (!on_crossing && !waiting) {
        held.clear();
        return hazards;
    }
    const auto& crosswalk = scenario_->crosswalks[index];
    std::vector<std::size_t> movements = crosswalk.whole_movements;
    for (const auto& band : crosswalk.bands) movements.push_back(band.permit);
    std::map<std::string, WalkerHold> next;
    for (const auto& agent : agents_) {
        const double front = agent.position + agent.profile.length_m / 2;
        for (const auto& transition : agent.route.transitions) {
            if (transition.movement_id.empty()) continue;
            const auto found = scenario_->permit_by_movement.find(transition.movement_id);
            if (found == scenario_->permit_by_movement.end()) continue;
            if (std::find(movements.begin(), movements.end(), found->second) == movements.end()) continue;
            double offset = 0;
            if (scenario_->pedestrian_turn_yield.present) {
                for (const auto& [permit, wait_s] : crosswalk.movement_waits) {
                    // Inside the junction before the crosswalk: when the whole body fits there, or the vehicle is past the entry already.
                    if (permit == found->second && (agent.profile.length_m <= wait_s || front > transition.entry + kTolerance)) offset = wait_s;
                }
            }
            const double distance = transition.entry + offset - front;
            if (distance < -kTolerance) continue;  // past its line: its reservation alone holds walkers back
            const auto& permit = scenario_->permits[found->second];
            const auto signal = signal_states_.find(permit.signal_group_id);
            if (front <= transition.entry + kTolerance && !permit.signal_group_id.empty() && signal != signal_states_.end() &&
                (signal->second.state == "red" || signal->second.state == "red_yellow")) break;
            const double ahead = std::max(0.0, distance), comfort = std::min(2.0, agent.profile.braking_mps2);
            const bool gives_way = held.count(agent.id) || agent.speed * agent.speed <= 2 * comfort * ahead + kTolerance;
            if (gives_way) next.emplace(agent.id, WalkerHold{found->second, offset});
            else hazards.push_back(ahead / agent.speed);
            // A walker already on the crosswalk holds everyone short of the line: a vehicle that cannot stop there is an overrun.
            if (gives_way || on_crossing) priority_.gates[agent.id].push_back({found->second, offset});
            break;
        }
    }
    held = std::move(next);
    return hazards;
}

}  // namespace junction::world
