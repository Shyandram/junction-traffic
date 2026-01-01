#pragma once

// closed_loop.pedestrian_yield = { "version": "gap-v1", critical_gap_margin_s, yielded_speed_mps, step_off_latency_s }
// (register V7-02 and K-144..K-152, K-270..K-280: docs/superpowers/research/2026-12-10-v07-rules-register.md; plan Task 4).
//
// Absent by default, and then nothing here runs: no candidate is computed, no state is kept, no event is written, and the core's
// crosswalk logic is untouched byte for byte. Present, two things change, both only about WHEN a walker steps onto a crossing:
//   (b) a pending walker (every legacy admission condition already true) waits while a car that has not reached the crossing's
//       conflict entry would arrive within crossing time + critical_gap_margin_s, and steps off at once when no such car exists;
//       when the only cars near are already yielded (stopped before the line) it steps off after step_off_latency_s;
//   (a) cars that must stop for an admitted walker are recorded as yielding when the deceleration needed is within the comfort limit.
// The cars themselves are not changed: they stop at a walker on the crossing through the legacy `pedestrian_crossing` gate.
// Nothing here waits for a walker's intent, so a car waiting for a walker and a walker waiting for that car cannot form a cycle:
// a walker only waits for cars that are moving (they pass or stop within a bounded time) or for the fixed latency.

#include <cstddef>
#include <cstdint>
#include <map>
#include <set>
#include <string>
#include <vector>

struct yyjson_val;

namespace junction::world {

struct YieldConfig {
    bool present = false;
    double critical_gap_margin_s = 0, yielded_speed_mps = 0, step_off_latency_s = 0;
};

// Throws std::runtime_error "closed_loop.pedestrian_yield: ..." for an unknown key or version, a missing parameter, a non-number or a
// negative value. All three parameters are required: there are no defaults in the code.
YieldConfig parse_pedestrian_yield(yyjson_val* block);

struct YieldDecision {
    bool yield = false;
    double required_decel_mps2 = 0;  // v^2 / (2 d); 0 when the car is at rest; infinity when it is moving at (or past) the line
};
// A car at `speed_mps`, `distance_to_stop_line_m` in front of the line, yields when the deceleration it needs is within the comfort one
// (the core's own min(2.0, braking), world.cpp:296). K-145.
YieldDecision driver_yield(const YieldConfig& config, double speed_mps, double distance_to_stop_line_m, double comfort_decel_mps2);

// K-146, K-272: the walker accepts when the car is yielded, or reaches the conflict no sooner than crossing time + margin.
bool walker_accepts_gap(const YieldConfig& config, double crossing_length_m, double walker_speed_mps, double vehicle_time_to_conflict_s,
    bool vehicle_yielded);

// A car that has not reached the conflict entry (K-271), as the walkers see it at the start of the step.
struct YieldVehicle {
    const std::string* id = nullptr;
    const std::string* type = nullptr;
    double speed = 0;     // m/s
    double distance = 0;  // metres from its front to the conflict entry
    double comfort = 0;   // min(2.0, braking)
    bool waiting_for_pedestrian = false;  // its last step ended stopped with wait_reason pedestrian_crossing
};

struct YieldVerdict {
    bool go = true;
    bool announce_wait = false;  // first tick this walker is held by a gap: write pedestrian_wait_gap
    const YieldVehicle* blocker = nullptr;
    double gap_s = 0, required_gap_s = 0;
};

struct StepOffInfo {
    bool had_hold = false;       // the walker was held, or timed, before this admission: write pedestrian_step_off
    std::string reason;          // "gap" or "yielded"
    std::string blocker;         // the yielded car that was nearest, for "yielded"
};

// The state is a value member of World (fork copies it).
class PedestrianYield {
public:
    void reset(const YieldConfig& config);
    bool on() const noexcept { return config_.present; }
    const YieldConfig& config() const noexcept { return config_; }

    // One evaluation of one walker (key = id and stage) on the tick `tick`, by the walker's own speed and the crossing length.
    YieldVerdict decide(const std::string& key, int64_t tick, double dt, double crossing_length_m, double walker_speed_mps,
        const std::vector<YieldVehicle>& candidates);
    // The walker was admitted: forget its state and say whether a step-off event is due.
    StepOffInfo release(const std::string& key);
    // Records that `car` yields to `walker`; false when the pair was recorded before.
    bool note_yield(const std::string& car, const std::string& walker);
    void prune(const std::set<std::string>& live_walkers);

private:
    struct Hold {
        int64_t last_eval = -1;
        int64_t yielded_from = -1;  // first tick of the current unbroken run of "only yielded cars near"
        bool waited = false;        // a pedestrian_wait_gap was written
        std::string reason;         // how the walker will step off: "gap" or "yielded"
        std::string blocker;        // nearest yielded car of the last evaluation
    };
    YieldConfig config_;
    std::map<std::string, Hold> holds_;
    std::set<std::pair<std::string, std::string>> yielded_pairs_;
};

}  // namespace junction::world
