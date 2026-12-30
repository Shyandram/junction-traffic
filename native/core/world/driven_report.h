#pragma once

// Report about one driven car (CLI --driven ID, port/native-backend.mjs): after every frame one more line
// {"type":"driven",...} with the route the core has that car on. It reads the world and changes nothing; frame lines keep
// their bytes. Design: docs/superpowers/specs/2026-12-25-drive-real-places-design.md §3.

#include "world/lane_change.h"

#include <cstdio>
#include <string>
#include <vector>

namespace junction::world {

class World;
struct StepActions;
struct Agent;
struct DrivenBody;
struct DrivenEntry;
struct Route;
struct Scenario;

// Whether the core would take a lane change into this zone if it were asked for now; `reason` names why not.
struct DrivenOffer {
    std::string zone_id;
    bool accepted = false;
    std::string reason;
};

// Who gives way to whom at a movement of the route, as the core holds it: from the lights' turns, signs, the map's rules and the
// junction law of places with neither. A movement without a permit has none.
struct DrivenPermit {
    std::string movement_id;
    std::vector<std::string> yields_to, yielded_to_by;
};

struct DrivenReport {
    // Asks the core's own planner about every zone of `zones` open to the car, on copies: it changes nothing. A change counts as
    // taken only if it would start both where the car is and where it will be one tick on, so that an answer read now still
    // holds when the request arrives. `held` is why no change can start at all this tick (a sideways target), else null.
    static void offer(std::vector<DrivenOffer>& out, const LaneChangeSystem& zones, const Agent& agent, const LaneNetwork& network,
                      const SegmentIntervalsMap& occupied, const ActiveRestrictions& restrictions, int64_t tick, double dt,
                      const LaneChangeCheckCallbacks& checks, const char* held);
    // What `write` reads, for native/drive, which makes no text of it. find: null when "on_road" is false; body: null until the car
    // is driven by its pedals.
    static const Agent* find(const World& world, const std::string& id);
    static const DrivenEntry& entry(const World& world);
    static const std::vector<DrivenOffer>& offers(const World& world);
    static const DrivenBody* body(const World& world);
    static std::vector<DrivenPermit> permits(const Scenario& scenario, const Route& route);
    // "on_road" false: the car has not entered, has left, or is no longer a traffic vehicle (taken over by physics).
    static void write(const World& world, const std::string& id, std::FILE* out);
    // Which of a step's lane-change requests and lateral targets reach the world. Without closed_loop.interaction.lateral only
    // the driven car may steer sideways, held inside its lane; a zone of driven_lane_change_zones is its alone. Throws for any
    // other car asking.
    static void gate(const World& world, StepActions& actions);
    // Moves the car's offset one step towards `target` (gate has bounded it), never past it and never beyond its lane.
    static void hold(const World& world, const Agent& before, Agent& after, double target);
};

}  // namespace junction::world
