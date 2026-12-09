#pragma once

#include <array>
#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

struct yyjson_val;

namespace junction::world {
struct LaneInput;
struct StopLine;
struct Agent;
struct Pose;
struct Scenario;
struct SignalStateSnapshot;
struct WorldEvent;
}  // namespace junction::world

namespace junction::world::behaviour {

// v0.9 T11 (D29): the green-light start response, a port of research/corridor-queue-start.mjs (C-15a, C-15b) with C-16 as the absent default
// (no response: the whole queue may accelerate at the green). It rides in the scenario manifest as closed_loop.behaviour.start_response, with
// the same shape the research core takes as closed_loop.queue_start_response:
//
//   signal_head / signal_queue: { mode, seed, distance_m, by_type_s: { "<type>": [min_s, max_s] } }   (C-15a, a uniform delay per vehicle)
//   lognormal-position-v1:      { mode, seed, distance_m, trigger: { rule: "confirmed-onset-v1", min_step_m: 0.02, min_intervals: 3, interval_s,
//                                 jitter_m }, cells: { "<type>:<group>": { quantiles_s: [ascending] } } }   (C-15b; group is "1", "2-4" or "5+")
//
// A held vehicle stays at its position with speed 0 (wait "queue_start_response") in the steps in which it would otherwise start. The delay tables
// are scenario data: nothing here is a fitted value (T13 fills them). Draws: pre-g27 keys under legacy draw keys, else engine_uniform with the
// purposes engine.corridor.queue_start_uniform (C-15a) and engine.corridor.queue_start_quantile (C-15b), both registered by T2.

// One map stop line with the approach direction of its lane (the last segment of the lane centreline), as research/directed-line-observer.mjs
// compileDirectedLine: distance() is the signed perpendicular distance of a point to the line, positive on the downstream side.
struct StopGeometry {
    double x0 = 0, y0 = 0;
    double tx = 1, ty = 0;     // unit tangent of the line
    double ux = 1, uy = 0;     // unit approach direction
    double orientation = 1;    // sign of the alignment of the approach direction with the line's normal
    double distance(double x, double y) const;
};

// Throws std::runtime_error when the line is not two points, has no length, or the approach direction does not cross it.
StopGeometry make_stop_geometry(const std::array<double, 3>& line_from, const std::array<double, 3>& line_to,
    const std::array<double, 3>& lane_from, const std::array<double, 3>& lane_to);

// Scenario loading hooks (v0.9 T11). record_stop_sites keeps each stop line with the approach direction of its lane; parse_behaviour_block reads
// closed_loop.behaviour ({ signal_stop, start_response }; unknown keys are refused) once the map is parsed, and sets Scenario::signal_stop,
// ::start_response.
void record_stop_sites(Scenario& scenario, const std::vector<StopLine>& stop_lines, const std::vector<LaneInput>& lanes);
void parse_behaviour_block(yyjson_val* closed_loop, Scenario& scenario);

class StartResponseConfig {
public:
    enum class Mode : std::uint8_t { SignalHead, SignalQueue, LognormalPosition };

    // Validates the block as compileQueueStartResponse does. Needs the scenario's step, duration, vehicle types, permits and stop lines.
    static std::shared_ptr<const StartResponseConfig> parse(yyjson_val* value, const Scenario& scenario);

    Mode mode = Mode::SignalHead;
    std::int64_t seed = 0;
    double distance_m = 0;
    // C-15a
    std::map<std::string, std::pair<double, double>> ranges_s;
    // C-15b
    double jitter_m = 0;
    std::map<std::string, std::vector<double>> cells;  // "<type>:<group>" -> quantiles_s
    std::set<std::string> types;                       // vehicle types with cells
    std::unordered_map<std::string, StopGeometry> stops;                           // by stop line id
    std::vector<std::pair<std::string, std::vector<std::string>>> group_stops;     // signal group -> stop lines, in permit order
    std::int64_t standing_ticks = 0;                                              // the second before green
};

// The run state of the start response, owned by the World (copied with it). Everything is rebuilt from the frame each step, so the order in which
// vehicles are advanced never matters.
class StartState {
public:
    void reset();

    // The pre-motion pass of the step that decides frame `tick`: `agents` are the vehicles of the frame with `poses` their poses, `signals` the
    // signal states of `tick`, `next_signals` those of tick + 1 (a red to green change there opens a window). Publishes queue_start_position and
    // queue_start_release events. Rotates the C-15a pending delays kept from the previous step.
    void observe(const Scenario& scenario, const std::vector<Agent>& agents, const std::vector<Pose>& poses, std::int64_t tick,
        const std::unordered_map<std::string, SignalStateSnapshot>& signals,
        const std::unordered_map<std::string, SignalStateSnapshot>& next_signals, std::vector<WorldEvent>& events);

    // Whether `agent`, which would start moving in this step, is held at rest instead (corridor-queue-start.mjs planStart). Call only for a
    // vehicle that asks for a start; it records the delay for the next step and may publish queue_start_wait.
    bool hold(const Scenario& scenario, const Agent& agent, std::int64_t tick,
        const std::unordered_map<std::string, SignalStateSnapshot>& signals, std::vector<WorldEvent>& events);

private:
    struct Trigger {
        std::int64_t tick = 0;
        double distance = 0;
        int run = 0;
        std::int64_t run_tick = 0;
        double run_distance = 0;
        std::optional<std::int64_t> onset, detection;
        bool lost = false;
    };
    struct Window {
        std::string key, group_id, stop_id;
        std::int64_t green_tick = 0;
        bool candidate = false;
        int position = 0;
        std::optional<std::string> leader_id;
        Trigger trigger;
        std::string movement_id;
        std::int64_t delay_ticks = 0;
        std::optional<std::int64_t> ready_tick;
    };
    struct Track {
        std::vector<std::pair<std::int64_t, double>> trace;
        std::string trace_stop;
        std::optional<Window> window;
    };
    struct Pending {
        std::string movement_id;
        std::int64_t ready_tick = 0;
    };

    std::unordered_map<std::string, Track> tracks_;
    std::unordered_map<std::string, Pending> pending_, next_pending_;
};

}  // namespace junction::world::behaviour
