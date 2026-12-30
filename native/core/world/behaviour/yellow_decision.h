#pragma once

#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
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
//
// { "model": "cannot-stop-goes-v1" } (no other field) is rule R25 of the research core (corridor-world.mjs yellowGoes; user approved for this core
// 2026-12-23): no draw and no choice. While the light is yellow, a vehicle that cannot stop at capability before the line goes through, without an
// overrun; one that can stop stops. Judged again every step in gate_ahead at the vehicle's real front (and at the target path's while it changes lanes), so
// nothing carries over into red. observe() only writes the yellow_decision event (pass, not_stoppable), once per vehicle, movement and yellow.
// Part of the same rule (user approved 2026-12-23): a driver who must give way also waits for a priority vehicle that is going through its yellow
// because it cannot stop (plan_yield_approaches). The JS engine does not do this.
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

    bool cannot_stop_goes = false;  // model cannot-stop-goes-v1; the fields below are then unused
    std::int64_t seed = 0;
    std::string provenance;
    bool emit_stops = false;
    YellowDistribution all;
    std::map<std::string, YellowDistribution> by_type;
};

// R25: whether a vehicle at `speed`, `distance` before the line, cannot stop at capability (canStopBefore of corridor-longitudinal.mjs, reaction 0).
bool cannot_stop(double distance, double speed, double capability, double dt) noexcept;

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
    std::unordered_set<std::string> went_;  // cannot-stop-goes: "vehicle\nmovement" whose event is written in this yellow
    std::unordered_map<std::string, std::string> previous_;  // signal group -> state of the previous observation
};

}  // namespace junction::world::behaviour
