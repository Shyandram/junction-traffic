#pragma once

// Right of way between walkers and vehicles at a crosswalk, two rules, each absent by default (then nothing here runs):
//   closed_loop.pedestrian_give_way   = { "version": "kerb-wait-v1", start_up_s }  crosswalks without a signal
//   closed_loop.pedestrian_turn_yield = { "version": "turn-yield-v1", start_up_s }  signalled crosswalks with "movement_waits"
// A walker that may walk asks; every vehicle that can still stop comfortably is held for it (the driver's duty), and the walker
// steps off once every other vehicle would arrive no sooner than crossing length / walking speed + start_up_s (critical gap, HCM).
// A turning vehicle is held just before the crosswalk, inside the junction, when its whole body fits there, else at its entry.
// Register K-801..K-809: docs/superpowers/research/2026-12-10-v07-rules-register.md. Needs closed_loop.pedestrian_crowd.

#include <cstddef>
#include <map>
#include <set>
#include <string>
#include <unordered_map>
#include <vector>

struct yyjson_val;

namespace junction::world {

struct PriorityConfig {
    bool present = false;
    double start_up_s = 0;
};
// Throws std::runtime_error "closed_loop.<key>: ..." for an unknown key or version, or a missing or negative start_up_s.
PriorityConfig parse_walker_priority(yyjson_val* block, const char* key, const char* version);

// One vehicle held for walkers on one movement: its front stops `offset` metres past the movement's entry (0: at the entry).
struct WalkerHold {
    std::size_t permit = 0;
    double offset = 0;
};

// A value member of World (fork copies it).
struct WalkerPriority {
    std::map<std::size_t, std::map<std::string, WalkerHold>> held;  // crosswalk -> agent
    std::unordered_map<std::string, std::vector<WalkerHold>> gates;  // agent -> holds, rebuilt every tick for gate_ahead
    std::set<std::string> waited;                                    // walker#stage already held back by such a vehicle
    std::set<std::string> in_junction;  // vehicles standing or held inside a junction, until out of it (world.cpp)
    void reset() { held.clear(); gates.clear(); waited.clear(); in_junction.clear(); }
};

}  // namespace junction::world
