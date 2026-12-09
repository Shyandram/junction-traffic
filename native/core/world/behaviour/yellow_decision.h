#pragma once

#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

struct yyjson_val;

namespace junction::world {
struct Agent;
struct Scenario;
struct SignalStateSnapshot;
struct WorldEvent;
}  // namespace junction::world

namespace junction::world::behaviour {

// v0.9 T12 (D24, C-54): the yellow-light decision "physical gate plus a per-driver critical time to the stop line" (Sheffi & Mahmassani 1981 form; the
// design's choice (b) of D24). It rides in the scenario manifest as closed_loop.behaviour.yellow_decision and is OFF when absent:
//
//   { "model": "critical-time-v1", "seed": <safe integer>,
//     "critical_time_s": { "mean_s": <finite >= 0>, "sd_s": <finite >= 0> },
//     "by_type": { "<vehicle type>": { "mean_s": ..., "sd_s": ... } },      (optional; a type without a row uses critical_time_s)
//     "provenance": "[cited]" | "[假設]" | "fit:<procedure id>",
//     "emit_stops": <bool, default false> }
//
// The values come from the scenario, never from this file: the literature prior (research/v09/yellow-prior.mjs, marked 「文獻先驗，未經台灣資料擬合」)
// is a scenario-side table, and `provenance` must say what kind of number the block holds.
//
// The decision is made once per vehicle and yellow phase, at the step in which the signal of the next movement changes to yellow (a first step already
// yellow is not an onset). The vehicle must be moving, not in a lane change, without a red-entry window, and the group not faulted.
//   1. Physical gate: the braking distance at the vehicle's capability (max braking x grip, the discrete form of record_longitudinal) against the
//      distance of the front to the stop line. When it cannot stop the vehicle is not touched: the ordinary signal gate stays closed, the vehicle brakes at
//      capability, crosses with a red_overrun (light yellow, or red when the light changed) as before (N-024), and a yellow_decision event
//      records reason "not_stoppable".
//   2. When it can stop: time to the line TTL = distance / speed. The vehicle goes when TTL < its critical time Tc, else it stops (the ordinary gate).
//      Tc = mean + sd * probit(u), u = engine_uniform(seed, "engine.corridor.yellow_critical_time", id): one draw per vehicle, a trait.
//      A vehicle that goes is committed to the movement: neither the stop-line setback nor the ordinary signal gate holds it until its front crosses
//      the line, even if the light has turned red meanwhile (D24 "維持到越線"); every other gate keeps working. When it crosses, a
//      yellow_commit_crossed event records the light of the step that carried it over.
// The yellow decision runs in gate_ahead's signal branch (through the commit), so can_batch keeps such scenarios on the scalar path.
struct YellowDistribution {
    double mean_s = 0;
    double sd_s = 0;
};

class YellowDecisionConfig {
public:
    // Throws std::runtime_error on an invalid block. `known_type` tells whether a vehicle type has a profile.
    static std::shared_ptr<const YellowDecisionConfig> parse(yyjson_val* value, const std::function<bool(const std::string&)>& known_type);

    // The critical time (s) of vehicle `id` of class `type`. Pure: a function of the five hash fields only.
    double critical_time(std::string_view id, std::string_view type) const;

    std::int64_t seed = 0;
    std::string provenance;
    bool emit_stops = false;
    YellowDistribution all;
    std::map<std::string, YellowDistribution> by_type;
};

// The run state: the committed vehicles and the last signal states seen. Owned by the World (copied with it); reset() on every reset.
class YellowState {
public:
    void reset();

    // Whether `agent_id` is committed to pass the stop line of `movement_id`.
    bool committed(const std::string& agent_id, const std::string& movement_id) const;

    // The pre-motion pass of the step that decides `tick`: releases the vehicles that crossed, then decides for each vehicle whose next movement's group
    // changed to yellow. `capability` returns the vehicle's braking capability this step (max braking x grip).
    void observe(const Scenario& scenario, const std::vector<Agent>& agents, std::int64_t tick,
        const std::unordered_map<std::string, SignalStateSnapshot>& signals, const std::function<double(const Agent&)>& capability,
        std::vector<WorldEvent>& events);

private:
    struct Commit {
        std::string movement_id;
        std::string group_id;
    };
    std::unordered_map<std::string, Commit> commits_;
    std::unordered_map<std::string, std::string> previous_;  // signal group -> state of the previous observation
};

}  // namespace junction::world::behaviour
