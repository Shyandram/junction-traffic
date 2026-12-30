#pragma once

// closed_loop.pedestrian_crowd = { "version": "social-force-v1", tau_s, ped_a, ped_b, wall_a, wall_b, veh_a, veh_b, body_radius_m }
// (register V7-01 and K-124..K-136, K-194..K-201: docs/superpowers/research/2026-12-10-v07-rules-register.md; plan Task 3).
//
// Absent by default, and then nothing here runs: the legacy single-walker CrosswalkState path of world.cpp is untouched byte for byte.
// Present, this module OWNS the walkers that are on a crosswalk: each has a position along the crossing and a lateral position, and
// moves by a minimal social-force step (drive toward the far side, walker-walker and edge repulsion, vehicle repulsion) with a hard
// sweep check against vehicle bodies (phase_1b on or off). The pending queue, the sidewalks and the itinerary stages stay with the
// legacy World members; this module only replaces "one walker on the crossing" by "many".
// Crosswalk walkers are not physics bodies (plan D2).

#include <array>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <string>
#include <unordered_set>
#include <vector>

struct yyjson_val;

namespace junction::world {

struct Crosswalk;
struct PedestrianRequest;
struct Pose;
struct Scenario;
struct WorldEvent;

struct CrowdConfig {
    bool present = false;
    double tau_s = 0, ped_a = 0, ped_b = 0, wall_a = 0, wall_b = 0, veh_a = 0, veh_b = 0, body_radius_m = 0;
};

// Throws std::runtime_error "closed_loop.pedestrian_crowd: ..." for an unknown key or version, a missing parameter, a non-number or a
// value outside its range. All eight parameters are required: there are no defaults in the code.
CrowdConfig parse_pedestrian_crowd(yyjson_val* block);

// A walker on a crosswalk. s runs from the crossing's start to its end, ell is the lateral position along the left normal of that
// direction (both metres); `along` is the legacy position (distance from the entry end) so the stage logic of World reads the same field.
struct CrowdWalker {
    const PedestrianRequest* request = nullptr;
    std::size_t stage = 0;
    int direction = 1;
    double s = 0, ell = 0;            // position at the end of the last step
    double prev_s = 0, prev_ell = 0;  // position at the start of the last step (swept occupancy)
    double vs = 0, vell = 0;          // the integrated velocity (the intent; not reduced by a blocked step)
    double rs = 0, rell = 0;          // the reported velocity: displacement of the last step over dt
    bool report_red_entry = false;
    double along = 0, speed = 0;      // the legacy position and the reported speed (what World::Walker carries)
};

// A vehicle as the walkers see it at the start of the step.
struct CrowdObstacle {
    const std::string* id = nullptr;
    double x = 0, y = 0, yaw = 0, length = 0, width = 0;
};

// One crossing, one tick.
struct CrowdStep {
    std::size_t index = 0;
    const Scenario* scenario = nullptr;
    const Crosswalk* crossing = nullptr;
    int64_t next_tick = 0;
    double dt = 0;
    const std::string* signal_state = nullptr;
    const std::vector<CrowdObstacle>* obstacles = nullptr;
    std::function<bool(double x, double y, double z, double yaw)> hits_vehicle;  // the walker's body box against the bodies at step start
    std::function<bool(std::size_t permit)> vehicle_reserved;
};

class PedestrianCrowd {
public:
    void reset(const CrowdConfig& config, std::size_t crossings);
    bool on() const noexcept { return config_.present; }
    bool any() const noexcept;
    bool occupies(std::size_t crossing) const;
    const std::vector<CrowdWalker>& walkers(std::size_t crossing) const { return walkers_[crossing]; }

    // Signal, vehicle bands and a clear entry point (K-196) allow `request` at `stage` to step onto the crossing.
    // It starts `back` metres behind its entry end and `left` of the line as it walks (0, 0 but from a kerb queue, walker_footway.cpp).
    bool can_enter(const CrowdStep& step, const PedestrianRequest& request, std::size_t stage, double back = 0, double left = 0) const;
    void admit(const CrowdStep& step, const PedestrianRequest& request, std::size_t stage,
        std::unordered_set<std::size_t>& blocked, std::vector<WorldEvent>& events, double back = 0, double left = 0);
    // Moves every walker of the crossing one step; returns those that reached the far end (their exit events are in `events`).
    std::vector<CrowdWalker> advance(const CrowdStep& step, std::unordered_set<std::size_t>& blocked, std::vector<WorldEvent>& events);

    Pose pose(const Crosswalk& crossing, const CrowdWalker& walker, bool previous = false) const;

private:
    CrowdConfig config_;
    std::vector<std::vector<CrowdWalker>> walkers_;
};

}  // namespace junction::world
