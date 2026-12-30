#pragma once

// closed_loop.live_controls (v0.8): settings changed while a run goes on, as recorded control actions.
//
// The block is absent by default. Without it the step action key "controls" is refused ("Invalid synchronous boundary fields") and every
// package keeps its bytes. With it, a step action may carry `controls`, an array applied at the boundary before that step's tick, so a run
// is a function of the package and the action log alone (the exact-save rerun of v0.6 stays valid). Rule register: docs/v08-live-controls.md.
//
// Control kinds (the "kind" key of each row):
//   demand        { rates: { <stream id>: vehicles per hour }, weights: { car, motorcycle, heavy_vehicle } }  both parts optional
//   weather       { ambient: { <ambient state of weather.json> } }  from this tick on, replaces the ambient weather
//   signals       { programs: { <group id>: { cycle: [[state, seconds]...], offset_s } } }  from this tick on, a repeating program
//   speed_limits  { limits: { <lane id>: m/s } }
//   lane_types    { types: { <lane id>: [vehicle type...] } }
//   lane_closures { close: [<lane id>...], open: [<lane id>...] }  from this tick on; the core's ordinary scheduled closure, added or
//                 ended while the run goes on (no arrival is redrawn and no new behaviour: the lane closes as a package closure would)
//   clear_traffic {}  removes every vehicle on the road that traffic control still owns (wrecks and waiting arrivals stay)

#include <cstdint>
#include <map>
#include <memory>
#include <string>
#include <tuple>
#include <utility>
#include <vector>

struct yyjson_val;

namespace junction::world {

struct ArrivalRequest;
struct WorldEvent;
class World;

// One flow of arrivals: where it enters and which routes it takes. The routes are the exporter's own options (the sandbox demand rows).
struct LiveOption {
    std::string start_lane_id;
    std::string end_lane_id;
    std::string destination_group_id;  // empty: none
    std::vector<std::string> lanes;    // the lanes whose limits cap the desired speed (the exporter's route lanes)
    double desired_mps = 0;            // fallback when no lane of the option has a posted limit
};

struct LiveStream {
    std::string id;
    std::string prefix;     // arrival ids are live<n>-<prefix>-<serial>
    double rate_vph = 0;    // the package's rate, used until a demand control sets another
    double min_headway_s = 0;  // the gap kept before the exponential part (engine.js sampleHeadway: the demand row's min_headway_s)
    std::vector<LiveOption> options;
};

struct LiveConfig {
    bool present = false;
    int64_t seed = 0;
    std::map<std::string, double> weights;   // the package's vehicle mix
    std::vector<LiveStream> streams;
};

// Throws std::runtime_error "closed_loop.live_controls: ..." for an unknown key, version, or a wrong value.
LiveConfig parse_live_config(yyjson_val* block);

struct LiveProgram {
    std::vector<std::pair<std::string, double>> cycle;  // state, seconds
    double offset_s = 0;                                // phase of the cycle at the tick the control applies
};

struct LiveControl {
    enum class Kind { Demand, Weather, Signals, SpeedLimits, LaneTypes, ClearTraffic, LaneClosures };
    Kind kind = Kind::ClearTraffic;
    std::map<std::string, double> rates;
    std::map<std::string, double> weights;
    std::string ambient_json;
    std::map<std::string, LiveProgram> programs;
    std::map<std::string, double> limits;
    std::map<std::string, std::vector<std::string>> types;
    std::vector<std::string> close;  // lane_closures
    std::vector<std::string> open;
};

// Throws std::runtime_error "controls: ..." for anything but an array of well-formed rows.
std::vector<LiveControl> parse_live_controls(yyjson_val* rows);

struct LiveRow {
    int64_t tick = 0;
    std::size_t stream = 0;
    std::size_t option = 0;
    std::size_t serial = 0;
    std::string type;
};

// What a run keeps once a control has touched the arrival process. Copied with the World (forks).
struct LiveState {
    bool active = false;  // the live arrival process has taken over from the package's arrivals
    int rebuilds = 0;
    std::map<std::string, double> rates;
    std::map<std::string, double> weights;
    std::vector<LiveRow> rows;  // not yet released, in release order
    std::size_t next = 0;
    // (stream, option, type) -> a routed request to copy; null when the type has no route there. Cleared when lane types change.
    std::map<std::tuple<std::size_t, std::size_t, std::string>, std::shared_ptr<const ArrivalRequest>> templates;
};

// Invariant (v0.8): `apply` edits the loaded Scenario in place, through the World's `const Scenario*`. The Scenario fields it touches are
// signal_intervals, weather.periods and has_weather, posted_limits, lane_closures, and the lane allowed types inside `network`; `requests` is never
// touched (queued arrivals point into it). This is defined behaviour only because the object was created non-const: stream_world_jsonl
// takes `Scenario&`, so a const scenario cannot reach a controls-carrying stream. Forks share the Scenario by pointer, so they must never
// run `apply`: World::step applies and clears `controls` first, verify_merge_plan clears them again, and apply refuses on a lookahead fork.
// A World stepped by other callers (node binding, checkpoints) gets no controls: the key exists only in the stdin/file action stream.
struct LiveControls {
    // Applies the controls at the boundary before `tick`. Throws std::runtime_error on a row the package cannot take.
    static void apply(World& world, int64_t tick, const std::vector<LiveControl>& controls, std::vector<WorldEvent>& events);
    // Queues the live arrivals due at `tick`.
    static void release(World& world, int64_t tick, std::vector<WorldEvent>& events);
};

}  // namespace junction::world
