#include "world/behaviour/start_response.h"

#include "world/behaviour/stop_setback.h"
#include "world/behaviour/yellow_decision.h"
#include "world/engine_streams.h"
#include "world/profile.h"
#include "world/scenario.h"
#include "world/world.h"

#include "yyjson.h"

#include <algorithm>
#include <cmath>
#include <initializer_list>
#include <stdexcept>

namespace junction::world::behaviour {
namespace {

constexpr double kTolerance = 1e-8;           // research/corridor-world.mjs TOLERANCE
constexpr double kLineTolerance = 1e-8;       // research/directed-line-observer.mjs TOLERANCE_M
constexpr double kWindowTolerance = 1e-4;     // research/corridor-queue-start.mjs WINDOW_TOLERANCE_M
constexpr double kMinAdvance = 0.02;          // research/amit-signal-motion.mjs MIN_ADVANCE_M
constexpr int kAdvanceIntervals = 3;          // ADVANCE_INTERVALS
constexpr double kStandingWindowS = 1.0;      // STANDING_WINDOW_S
constexpr const char* kQueueStartSalt = "queue_start";
constexpr const char* kUniformPurpose = "engine.corridor.queue_start_uniform";
constexpr const char* kQuantilePurpose = "engine.corridor.queue_start_quantile";

std::string text(yyjson_val* key) { return std::string(yyjson_get_str(key), yyjson_get_len(key)); }

bool keys_are(yyjson_val* value, std::initializer_list<const char*> keys) {
    if (!yyjson_is_obj(value) || yyjson_obj_size(value) != keys.size()) return false;
    for (const char* key : keys) {
        if (!yyjson_obj_get(value, key)) return false;
    }
    return true;
}

bool finite(yyjson_val* value) { return value && yyjson_is_num(value) && std::isfinite(yyjson_get_num(value)); }

bool safe_integer(yyjson_val* value) {
    return finite(value) && std::trunc(yyjson_get_num(value)) == yyjson_get_num(value) && std::fabs(yyjson_get_num(value)) <= 9007199254740991.0;
}

[[noreturn]] void fail(const std::string& message) { throw std::runtime_error("Invalid corridor queue start response: " + message); }

const char* position_group(int position) { return position == 1 ? "1" : position <= 4 ? "2-4" : "5+"; }

// research/amit-signal-motion.mjs confirmedOnsetStep (R14 as amended): one frame of the confirmed-onset trigger.
template <typename Trigger>
void confirmed_onset_step(Trigger& state, const std::optional<double>& distance, std::int64_t tick, double jitter) {
    if (state.onset || state.lost) return;
    if (!distance || tick != state.tick + 1) {
        state.lost = true;
        return;
    }
    if (*distance - state.distance >= kMinAdvance - 1e-8) {
        if (state.run == 0) {
            state.run_tick = state.tick;
            state.run_distance = state.distance;
        }
        ++state.run;
        if (state.run >= kAdvanceIntervals && *distance - state.run_distance > jitter) {
            state.onset = state.run_tick;
            state.detection = tick;
        }
    } else {
        state.run = 0;
    }
    state.distance = *distance;
    state.tick = tick;
}

struct Front {
    double x, y;
};

// research/directed-line-observer.mjs inferredFront.
Front inferred_front(const Pose& pose, double length) {
    return {pose.position_m[0] + std::cos(pose.yaw_rad) * length / 2, pose.position_m[1] + std::sin(pose.yaw_rad) * length / 2};
}

struct Own {
    std::string stop_id, group_id, movement_id;
    double route_gap = 0;
};

// The agent's next stop line: the first transition whose entry is not behind its front, when that movement has a permit with a known stop line.
std::optional<Own> own_stop(const Scenario& scenario, const StartResponseConfig& config, const Agent& agent) {
    const double front = agent.position + agent.profile.length_m / 2;
    for (const auto& transition : agent.route.transitions) {
        if (transition.entry < front - kTolerance) continue;
        const auto found = scenario.permit_by_movement.find(transition.movement_id);
        if (found == scenario.permit_by_movement.end()) return std::nullopt;
        const auto& permit = scenario.permits[found->second];
        if (config.stops.find(permit.stop_line_id) == config.stops.end()) return std::nullopt;
        return Own{permit.stop_line_id, permit.signal_group_id, transition.movement_id, transition.entry - front};
    }
    return std::nullopt;
}

std::string state_of(const std::unordered_map<std::string, SignalStateSnapshot>& signals, const std::string& group) {
    const auto found = signals.find(group);
    if (found == signals.end()) return {};
    return found->second.state == "red_yellow" ? std::string("red") : found->second.state;  // red with amber is red (TSM ch. 6, 6.1.1)
}

}  // namespace

double StopGeometry::distance(double x, double y) const {
    const double rx = x - x0;
    const double ry = y - y0;
    const double d = (-rx * ty + ry * tx) * orientation;
    return std::fabs(d) <= kLineTolerance ? 0.0 : d;
}

StopGeometry make_stop_geometry(const std::array<double, 3>& line_from, const std::array<double, 3>& line_to,
    const std::array<double, 3>& lane_from, const std::array<double, 3>& lane_to) {
    StopGeometry out;
    out.x0 = line_from[0];
    out.y0 = line_from[1];
    const double length = std::hypot(line_to[0] - line_from[0], line_to[1] - line_from[1]);
    if (!std::isfinite(length) || !(length > kLineTolerance)) throw std::runtime_error("Invalid directed line length");
    out.tx = (line_to[0] - line_from[0]) / length;
    out.ty = (line_to[1] - line_from[1]) / length;
    const double norm = std::hypot(lane_to[0] - lane_from[0], lane_to[1] - lane_from[1]);
    out.ux = (lane_to[0] - lane_from[0]) / norm;
    out.uy = (lane_to[1] - lane_from[1]) / norm;
    const double direction = std::hypot(out.ux, out.uy);
    const double alignment = -out.ty * (out.ux / direction) + out.tx * (out.uy / direction);
    if (!std::isfinite(direction) || !std::isfinite(alignment) || !(std::fabs(alignment) > 1e-8)) {
        throw std::runtime_error("Directed line direction must cross the stop line");
    }
    out.orientation = alignment > 0 ? 1.0 : -1.0;
    return out;
}

std::shared_ptr<const StartResponseConfig> StartResponseConfig::parse(yyjson_val* value, const Scenario& scenario) {
    if (!yyjson_is_obj(value)) fail("expected an object");
    auto config = std::make_shared<StartResponseConfig>();
    yyjson_val* mode = yyjson_obj_get(value, "mode");
    const std::string mode_text = yyjson_is_str(mode) ? text(mode) : std::string();
    yyjson_val* seed = yyjson_obj_get(value, "seed");
    yyjson_val* distance = yyjson_obj_get(value, "distance_m");
    const double dt = scenario.dt;
    const auto horizon_ok = [&](double seconds) {
        return std::fabs(static_cast<double>(scenario.duration_ticks) + std::ceil(seconds / dt)) <= 9007199254740991.0;
    };
    if (mode_text == "signal_head" || mode_text == "signal_queue") {
        yyjson_val* ranges = yyjson_obj_get(value, "by_type_s");
        if (!safe_integer(seed) || !finite(distance) || !(yyjson_get_num(distance) > 0) || !yyjson_is_obj(ranges) || yyjson_obj_size(ranges) == 0) {
            fail("expected { mode, seed, distance_m, by_type_s }");
        }
        config->mode = mode_text == "signal_head" ? Mode::SignalHead : Mode::SignalQueue;
        config->seed = static_cast<std::int64_t>(yyjson_get_num(seed));
        config->distance_m = yyjson_get_num(distance);
        std::size_t idx = 0, max = 0;
        yyjson_val* key = nullptr;
        yyjson_val* range = nullptr;
        yyjson_obj_foreach(ranges, idx, max, key, range) {
            const auto type = text(key);
            if (!find_corridor_profile(type) || !yyjson_is_arr(range) || yyjson_arr_size(range) != 2 || !finite(yyjson_arr_get(range, 0)) ||
                !finite(yyjson_arr_get(range, 1))) {
                fail("Invalid queue start response range for " + type);
            }
            const double low = yyjson_get_num(yyjson_arr_get(range, 0));
            const double high = yyjson_get_num(yyjson_arr_get(range, 1));
            if (low < 0 || high < low || !horizon_ok(high)) fail("Invalid queue start response range for " + type);
            config->ranges_s[type] = {low, high};
        }
        return config;
    }
    if (mode_text != "lognormal-position-v1") fail("mode must be signal_head, signal_queue or lognormal-position-v1");
    config->mode = Mode::LognormalPosition;
    yyjson_val* trigger = yyjson_obj_get(value, "trigger");
    yyjson_val* cells = yyjson_obj_get(value, "cells");
    if (!keys_are(value, {"mode", "seed", "distance_m", "trigger", "cells"})) fail("lognormal-position-v1 takes mode, seed, distance_m, trigger and cells");
    if (!safe_integer(seed) || !finite(distance) || !(yyjson_get_num(distance) > 0)) fail("seed must be an integer and distance_m positive");
    config->seed = static_cast<std::int64_t>(yyjson_get_num(seed));
    config->distance_m = yyjson_get_num(distance);
    yyjson_val* rule = yyjson_obj_get(trigger, "rule");
    if (!keys_are(trigger, {"rule", "min_step_m", "min_intervals", "interval_s", "jitter_m"}) || !yyjson_is_str(rule) || text(rule) != "confirmed-onset-v1") {
        fail("trigger must be { rule: \"confirmed-onset-v1\", min_step_m, min_intervals, interval_s, jitter_m }");
    }
    yyjson_val* min_step = yyjson_obj_get(trigger, "min_step_m");
    yyjson_val* min_intervals = yyjson_obj_get(trigger, "min_intervals");
    if (!finite(min_step) || yyjson_get_num(min_step) != kMinAdvance || !finite(min_intervals) || yyjson_get_num(min_intervals) != kAdvanceIntervals) {
        fail("the confirmed-onset trigger is min_step_m 0.02 and min_intervals 3 (research/amit-signal-motion.mjs)");
    }
    yyjson_val* interval = yyjson_obj_get(trigger, "interval_s");
    if (!finite(interval) || std::llround(yyjson_get_num(interval) * 1e9) != scenario.step_ns) {
        fail("trigger interval_s must equal the step (the trigger samples every tick; no resampling is defined)");
    }
    yyjson_val* jitter = yyjson_obj_get(trigger, "jitter_m");
    if (!finite(jitter) || yyjson_get_num(jitter) < 0) fail("trigger jitter_m must be finite and nonnegative");
    config->jitter_m = yyjson_get_num(jitter);
    if (!yyjson_is_obj(cells) || yyjson_obj_size(cells) == 0) fail("cells must name at least one <type>:<group> cell");
    std::size_t idx = 0, max = 0;
    yyjson_val* key = nullptr;
    yyjson_val* cell = nullptr;
    yyjson_obj_foreach(cells, idx, max, key, cell) {
        const auto name = text(key);
        const auto colon = name.find(':');
        const auto type = name.substr(0, colon);
        const auto group = colon == std::string::npos ? std::string() : name.substr(colon + 1);
        if (colon == std::string::npos || group.find(':') != std::string::npos || !find_corridor_profile(type) ||
            (group != "1" && group != "2-4" && group != "5+")) {
            fail("unknown cell " + name);
        }
        yyjson_val* quantiles = yyjson_obj_get(cell, "quantiles_s");
        std::vector<double> values;
        bool ok = keys_are(cell, {"quantiles_s"}) && yyjson_is_arr(quantiles) && yyjson_arr_size(quantiles) > 0;
        if (ok) {
            std::size_t i = 0, n = 0;
            yyjson_val* item = nullptr;
            yyjson_arr_foreach(quantiles, i, n, item) {
                if (!finite(item) || yyjson_get_num(item) < 0 || (!values.empty() && yyjson_get_num(item) < values.back())) {
                    ok = false;
                    break;
                }
                values.push_back(yyjson_get_num(item));
            }
        }
        if (!ok || !horizon_ok(values.back())) fail("cell " + name + " must be { quantiles_s } with a nondecreasing list of finite nonnegative seconds");
        config->cells[name] = std::move(values);
        config->types.insert(type);
    }
    for (const auto& type : config->types) {
        for (const char* group : {"1", "2-4", "5+"}) {
            if (config->cells.find(type + ":" + group) == config->cells.end()) fail(type + " has no " + type + ":" + group + " cell");
        }
    }
    // Stop lines by id (with the approach direction of their lane) and the stop lines of each signal group, in permit order.
    for (const auto& permit : scenario.permits) {
        const auto site = scenario.stop_sites.find(permit.stop_line_id);
        if (site == scenario.stop_sites.end()) continue;
        if (config->stops.find(site->first) == config->stops.end()) {
            if (site->second.line_m.size() != 2) throw std::runtime_error("Invalid directed line geometry for " + site->first);
            config->stops.emplace(site->first, make_stop_geometry(site->second.line_m[0], site->second.line_m[1], site->second.lane_from, site->second.lane_to));
        }
        auto group = std::find_if(config->group_stops.begin(), config->group_stops.end(), [&](const auto& row) { return row.first == permit.signal_group_id; });
        if (group == config->group_stops.end()) group = config->group_stops.insert(config->group_stops.end(), {permit.signal_group_id, {}});
        if (std::find(group->second.begin(), group->second.end(), site->first) == group->second.end()) group->second.push_back(site->first);
    }
    config->standing_ticks = std::llround(kStandingWindowS * 1e9 / static_cast<double>(scenario.step_ns));
    return config;
}

void record_stop_sites(Scenario& scenario, const std::vector<StopLine>& stop_lines, const std::vector<LaneInput>& lanes) {
    for (const auto& stop : stop_lines) {
        const auto lane = std::find_if(lanes.begin(), lanes.end(), [&](const LaneInput& row) { return row.id == stop.lane_id; });
        if (lane == lanes.end() || lane->centerline_m.size() < 2) continue;
        StopSite site;
        site.line_m = stop.line_m;
        site.lane_from = lane->centerline_m[lane->centerline_m.size() - 2];
        site.lane_to = lane->centerline_m.back();
        scenario.stop_sites.emplace(stop.id, std::move(site));
    }
}

// behaviour.yield_at_crossing: the paths of the turns under a light and of those they give way to, sampled.
static std::shared_ptr<CrossingGeometry> crossing_geometry(const Scenario& scenario) {
    std::unordered_set<std::size_t> wanted;
    for (const auto& permit : scenario.permits) {
        if (!permit.yield || permit.signal_group_id.empty()) continue;
        wanted.insert(permit.key);
        wanted.insert(permit.yield->priorities.begin(), permit.yield->priorities.end());
    }
    auto out = std::make_shared<CrossingGeometry>();
    for (const auto& info : scenario.network.projection_segments()) {
        if (info.segment->location.movement_id.empty() || info.segment->spans.empty()) continue;
        const auto found = scenario.permit_by_movement.find(info.segment->location.movement_id);
        if (found == scenario.permit_by_movement.end() || !wanted.count(scenario.permits[found->second].key)) continue;
        std::vector<std::pair<double, double>> points;
        std::size_t at = 0;
        const auto& spans = info.segment->spans;
        for (int i = 0;; ++i) {
            const double s = std::min(info.segment->length, i * CrossingGeometry::step_m);
            while (at + 1 < spans.size() && spans[at].end < s) ++at;
            const auto& span = spans[at];
            const double along = s - span.offset;
            points.emplace_back(span.start[0] + span.direction[0] * along, span.start[1] + span.direction[1] * along);
            if (s >= info.segment->length) break;
        }
        out->add(scenario.permits[found->second].key, std::move(points));
    }
    return out;
}

void parse_behaviour_block(yyjson_val* closed_loop, Scenario& scenario) {
    yyjson_val* block = closed_loop ? yyjson_obj_get(closed_loop, "behaviour") : nullptr;
    if (!block || yyjson_is_null(block)) return;
    if (!yyjson_is_obj(block)) throw std::runtime_error("closed_loop.behaviour must be an object");
    std::size_t idx = 0, max = 0;
    yyjson_val* key = nullptr;
    yyjson_val* member = nullptr;
    yyjson_obj_foreach(block, idx, max, key, member) {
        const auto name = text(key);
        if (name != "signal_stop" && name != "start_response" && name != "yellow_decision" && name != "short_link" && name != "roundabout_entry" && name != "entry" && name != "left_wait" && name != "yield_sight" && name != "full_exit" && name != "follow_in_junction" && name != "yield_approach" && name != "turn_speed" && name != "centre_wait" && name != "yield_at_crossing") throw std::runtime_error("closed_loop.behaviour: unknown field \"" + name + "\"");
    }
    if (yyjson_val* stop = yyjson_obj_get(block, "signal_stop"); stop && !yyjson_is_null(stop)) {
        scenario.signal_stop = SignalStop::parse(stop, [](const std::string& type) { return find_corridor_profile(type) != nullptr; });
    }
    if (yyjson_val* yellow = yyjson_obj_get(block, "yellow_decision"); yellow && !yyjson_is_null(yellow)) {  // v0.9 T12
        scenario.yellow_decision = YellowDecisionConfig::parse(yellow, [](const std::string& type) { return find_corridor_profile(type) != nullptr; });
    }
    // The importer's arrivals come from a road already driven on (docs/scenario-step-v0.md): see try_admit_to_road.
    if (yyjson_val* entry = yyjson_obj_get(block, "entry"); entry && !yyjson_is_null(entry)) {
        if (!keys_are(entry, {"model"}) || !yyjson_equals_str(yyjson_obj_get(entry, "model"), "in-traffic-v1"))
            throw std::runtime_error("Invalid closed_loop.behaviour.entry");
        scenario.entry_in_traffic = scenario.adaptive_entry = true;  // a vehicle that waited outside comes in moving too
    }
    // Vehicles of one movement follow each other into the junction (world.cpp gate_controls). No importer writes it: the user's to approve.
    if (yyjson_val* follow = yyjson_obj_get(block, "follow_in_junction"); follow && !yyjson_is_null(follow)) {
        if (!keys_are(follow, {"model"}) || !yyjson_equals_str(yyjson_obj_get(follow, "model"), "exit-room-reserved-v1"))
            throw std::runtime_error("Invalid closed_loop.behaviour.follow_in_junction");
        scenario.follow_in_junction = true;
    }
    if (yyjson_val* due = yyjson_obj_get(block, "yield_approach"); due && !yyjson_is_null(due)) {
        if (!keys_are(due, {"model"}) || !yyjson_equals_str(yyjson_obj_get(due, "model"), "due-at-arrival-v1"))
            throw std::runtime_error("Invalid closed_loop.behaviour.yield_approach");
        scenario.yield_due_at_arrival = true;
    }
    if (yyjson_val* turns = yyjson_obj_get(block, "turn_speed"); turns && !yyjson_is_null(turns)) scenario.turn_speed = TurnSpeed::parse(turns);
    // The importer's junction rules (user approved 2026-12-23 and 12-24; docs/scenario-step-v0.md).
    if (yyjson_val* sight = yyjson_obj_get(block, "yield_sight"); sight && !yyjson_is_null(sight)) {
        if (!keys_are(sight, {"model"}) || !yyjson_equals_str(yyjson_obj_get(sight, "model"), "past-junction-joins-v1"))
            throw std::runtime_error("Invalid closed_loop.behaviour.yield_sight");
        scenario.yield_sight_past_junctions = true;
    }
    if (yyjson_val* full = yyjson_obj_get(block, "full_exit"); full && !yyjson_is_null(full)) {
        yyjson_val* model = yyjson_obj_get(full, "model");
        scenario.full_exit_unlit = yyjson_equals_str(model, "not-coming-v1");
        scenario.full_exit_at_lights = scenario.full_exit_unlit || yyjson_equals_str(model, "not-coming-at-lights-v1");
        if (!keys_are(full, {"model"}) || !scenario.full_exit_at_lights) throw std::runtime_error("Invalid closed_loop.behaviour.full_exit");
    }
    if (yyjson_val* link = yyjson_obj_get(block, "short_link"); link && !yyjson_is_null(link)) {
        yyjson_val* lanes = yyjson_obj_get(link, "lane_ids");
        const auto bad = [] { throw std::runtime_error("Invalid closed_loop.behaviour.short_link"); };
        if (!keys_are(link, {"model", "basis", "lane_ids"}) || !yyjson_is_str(yyjson_obj_get(link, "basis")) || (!yyjson_equals_str(yyjson_obj_get(link, "model"), "wait-before-first-junction-v1") && !yyjson_equals_str(yyjson_obj_get(link, "model"), "wait-unless-through-both-v1")) ||
            !yyjson_is_arr(lanes) || !yyjson_arr_size(lanes)) bad();
        scenario.short_link_through = yyjson_equals_str(yyjson_obj_get(link, "model"), "wait-unless-through-both-v1");
        yyjson_arr_foreach(lanes, idx, max, member) {
            if (!yyjson_is_str(member) || !scenario.network.has_lane(text(member)) || !scenario.short_links.insert(text(member)).second) bad();
        }
    }
    if (yyjson_val* entry = yyjson_obj_get(block, "roundabout_entry"); entry && !yyjson_is_null(entry)) {
        yyjson_val* rows = yyjson_obj_get(entry, "entries");
        const auto bad = [] { throw std::runtime_error("Invalid closed_loop.behaviour.roundabout_entry"); };
        if (!keys_are(entry, {"model", "basis", "entries"}) || !yyjson_is_str(yyjson_obj_get(entry, "basis")) || !yyjson_equals_str(yyjson_obj_get(entry, "model"), "inside-lane-first-v1") ||
            !yyjson_is_arr(rows) || !yyjson_arr_size(rows)) bad();
        const auto permit_of = [&](yyjson_val* id) {
            if (!yyjson_is_str(id)) bad();
            const auto found = scenario.permit_by_movement.find(text(id));
            if (found == scenario.permit_by_movement.end()) bad();
            return found->second;
        };
        yyjson_arr_foreach(rows, idx, max, member) {
            yyjson_val* inside = yyjson_obj_get(member, "priority_movement_ids");
            if (!keys_are(member, {"movement_id", "priority_movement_ids"}) || !yyjson_is_arr(inside) || !yyjson_arr_size(inside)) bad();
            const auto outside = permit_of(yyjson_obj_get(member, "movement_id"));
            auto& yield = scenario.permits[outside].yield;  // the entry's own give-way to circulating traffic, whose gap and distance it shares
            if (!yield) bad();
            std::size_t i = 0, n = 0;
            yyjson_val* id = nullptr;
            yyjson_arr_foreach(inside, i, n, id) {
                const auto key = permit_of(id);
                // one way only: two entries that wait for each other would never go
                const auto& theirs = scenario.permits[key].yield;
                if (key == outside || std::count(yield->priorities.begin(), yield->priorities.end(), key) ||
                    (theirs && std::count(theirs->priorities.begin(), theirs->priorities.end(), outside))) bad();
                yield->priorities.push_back(key);
            }
        }
    }
    if (yyjson_val* left = yyjson_obj_get(block, "left_wait"); left && !yyjson_is_null(left)) {
        yyjson_val* rows = yyjson_obj_get(left, "boxes");
        const auto bad = [] { throw std::runtime_error("Invalid closed_loop.behaviour.left_wait"); };
        if (!keys_are(left, {"model", "basis", "boxes"}) || !yyjson_is_str(yyjson_obj_get(left, "basis")) ||
            !yyjson_equals_str(yyjson_obj_get(left, "model"), "tw-box-v1") || !yyjson_is_arr(rows)) bad();
        yyjson_arr_foreach(rows, idx, max, member) {
            yyjson_val* id = yyjson_obj_get(member, "movement_id");
            yyjson_val* through = yyjson_obj_get(member, "through_signal_group_id");
            yyjson_val* from = yyjson_obj_get(member, "from_s_m");
            yyjson_val* line = yyjson_obj_get(member, "line_s_m");
            if (!keys_are(member, {"movement_id", "through_signal_group_id", "from_s_m", "line_s_m"}) || !yyjson_is_str(id) ||
                !yyjson_is_str(through) || !yyjson_is_num(from) || !yyjson_is_num(line) || yyjson_get_num(from) < 0 ||
                !(yyjson_get_num(line) > yyjson_get_num(from))) bad();
            const auto found = scenario.permit_by_movement.find(text(id));
            if (found == scenario.permit_by_movement.end()) bad();
            auto& permit = scenario.permits[found->second];
            const auto group = text(through);
            if (permit.left_box >= 0 || permit.signal_group_id.empty() || permit.signal_group_id == group ||
                std::none_of(scenario.permits.begin(), scenario.permits.end(), [&](const auto& p) { return p.signal_group_id == group; })) bad();
            permit.left_box = static_cast<int>(scenario.left_boxes.size());
            scenario.left_boxes.push_back({group, yyjson_get_num(from), yyjson_get_num(line)});
        }
    }
    if (yyjson_val* centre = yyjson_obj_get(block, "centre_wait"); centre && !yyjson_is_null(centre)) {
        yyjson_val* rows = yyjson_obj_get(centre, "boxes");
        const auto bad = [] { throw std::runtime_error("Invalid closed_loop.behaviour.centre_wait"); };
        if (!keys_are(centre, {"model", "basis", "boxes"}) || !yyjson_is_str(yyjson_obj_get(centre, "basis")) ||
            !yyjson_equals_str(yyjson_obj_get(centre, "model"), "centre-wait-v1") || !yyjson_is_arr(rows)) bad();
        yyjson_arr_foreach(rows, idx, max, member) {
            yyjson_val* id = yyjson_obj_get(member, "movement_id");
            yyjson_val* from = yyjson_obj_get(member, "from_s_m");
            yyjson_val* line = yyjson_obj_get(member, "line_s_m");
            if (!keys_are(member, {"movement_id", "from_s_m", "line_s_m"}) || !yyjson_is_str(id) || !yyjson_is_num(from) ||
                !yyjson_is_num(line) || yyjson_get_num(from) < 0 || !(yyjson_get_num(line) > yyjson_get_num(from))) bad();
            const auto found = scenario.permit_by_movement.find(text(id));
            if (found == scenario.permit_by_movement.end()) bad();
            auto& permit = scenario.permits[found->second];
            // a turn under a light that has somebody to give way to
            if (permit.left_box >= 0 || permit.signal_group_id.empty() || !permit.yield) bad();
            permit.left_box = static_cast<int>(scenario.left_boxes.size());
            scenario.left_boxes.push_back({"", yyjson_get_num(from), yyjson_get_num(line)});
        }
    }
    if (yyjson_val* at = yyjson_obj_get(block, "yield_at_crossing"); at && !yyjson_is_null(at)) {
        yyjson_val* model = yyjson_obj_get(at, "model");
        if (!keys_are(at, {"model"}) || !yyjson_equals_str(model, "at-crossing-v1")) throw std::runtime_error("Invalid closed_loop.behaviour.yield_at_crossing");
        scenario.crossing = crossing_geometry(scenario);
    }
    if (yyjson_val* start = yyjson_obj_get(block, "start_response"); start && !yyjson_is_null(start)) {
        if (scenario.live.present) throw std::runtime_error("closed_loop.behaviour.start_response is not supported with closed_loop.live_controls");
        scenario.start_response = StartResponseConfig::parse(start, scenario);
    }
}

void StartState::reset() {
    tracks_.clear();
    pending_.clear();
    next_pending_.clear();
}

void StartState::observe(const Scenario& scenario, const std::vector<Agent>& agents, const std::vector<Pose>& poses, std::int64_t tick,
    const std::unordered_map<std::string, SignalStateSnapshot>& signals,
    const std::unordered_map<std::string, SignalStateSnapshot>& next_signals, std::vector<WorldEvent>& events) {
    pending_ = std::move(next_pending_);
    next_pending_.clear();
    const auto& config = *scenario.start_response;
    if (config.mode != StartResponseConfig::Mode::LognormalPosition) return;
    const double jitter = config.jitter_m;
    const double distance_limit = config.distance_m;
    const std::int64_t standing = config.standing_ticks;
    const bool legacy = scenario.legacy_draws;

    const auto stop_distance = [&](std::size_t index, const StopGeometry& stop) {
        const auto front = inferred_front(poses[index], agents[index].profile.length_m);
        return stop.distance(front.x, front.y);
    };

    std::unordered_map<std::string, Track> states;
    std::vector<std::optional<Own>> owns(agents.size());
    for (std::size_t i = 0; i < agents.size(); ++i) {
        const auto& agent = agents[i];
        const auto old = tracks_.find(agent.id);
        const Track* previous = old == tracks_.end() ? nullptr : &old->second;
        owns[i] = own_stop(scenario, config, agent);
        const auto& own = owns[i];
        Track track;
        bool has_trace = false;
        // The trace covers every vehicle that can pass the queued test at a pregreen frame (front within distance_m + J of its stop line); the
        // route-distance gate with 1 m to spare ([assumed], corridor-queue-start.mjs) only skips the pose of far vehicles.
        if (own && own->route_gap <= distance_limit + jitter + 1) {
            const double d = stop_distance(i, config.stops.at(own->stop_id));
            if (d >= -(distance_limit + jitter) - kWindowTolerance) {
                std::vector<std::pair<std::int64_t, double>> kept;
                if (previous && previous->trace_stop == own->stop_id && !previous->trace.empty() && previous->trace.back().first == tick - 1) kept = previous->trace;
                kept.emplace_back(tick, d);
                if (static_cast<std::int64_t>(kept.size()) > standing + 1) kept.erase(kept.begin(), kept.end() - (standing + 1));
                track.trace = std::move(kept);
                track.trace_stop = own->stop_id;
                has_trace = true;
            }
        }
        bool has_window = false;
        if (previous && previous->window && state_of(signals, previous->window->group_id) == "green") {
            Window window = *previous->window;
            confirmed_onset_step(window.trigger, std::optional<double>(stop_distance(i, config.stops.at(window.stop_id))), tick, jitter);
            track.window = std::move(window);
            has_window = true;
        }
        if (has_trace || has_window) states.emplace(agent.id, std::move(track));
    }

    // Followers whose leader has confirmed (or is gone) get their release tick, counted from the leader's detection.
    for (const auto& agent : agents) {
        const auto found = states.find(agent.id);
        if (found == states.end() || !found->second.window) continue;
        auto& window = *found->second.window;
        if (!window.candidate || window.ready_tick) continue;
        const Window* leader = nullptr;
        if (window.leader_id) {
            const auto lead = states.find(*window.leader_id);
            if (lead != states.end() && lead->second.window) leader = &*lead->second.window;
        }
        const char* base;
        std::int64_t base_tick;
        if (!leader || leader->key != window.key || leader->trigger.lost) {
            base = "leader_lost";
            base_tick = tick;
        } else if (leader->trigger.detection) {
            base = "leader_detection";
            base_tick = *leader->trigger.detection;
        } else {
            continue;
        }
        window.ready_tick = base_tick + window.delay_ticks;
        auto& event = events.emplace_back();
        event.type = "queue_start_release";
        event.agent_id = agent.id;
        event.movement_id = window.movement_id;
        event.has_queue_start = true;
        event.qs_base = base;
        event.qs_base_tick = base_tick;
        event.qs_ready_tick = *window.ready_tick;
    }

    // A green onset at the next tick opens a window per stop line of the group, admitted from this (pregreen) frame.
    struct Body {
        std::size_t index;
        std::string id;
        double d, front, rear, lateral, width;
        bool candidate;
    };
    for (const auto& [group_id, stop_ids] : config.group_stops) {
        if (state_of(signals, group_id) != "red" || state_of(next_signals, group_id) != "green") continue;
        const std::int64_t green_tick = tick + 1;
        for (const auto& stop_id : stop_ids) {
            const auto& stop = config.stops.at(stop_id);
            const std::string key = stop_id + "@" + std::to_string(green_tick);
            std::vector<Body> pool;
            for (std::size_t i = 0; i < agents.size(); ++i) {
                const auto& agent = agents[i];
                const auto front = inferred_front(poses[i], agent.profile.length_m);
                const double d = stop.distance(front.x, front.y);
                if (d < -distance_limit - kWindowTolerance) continue;
                bool candidate = false;
                if (d > kWindowTolerance) {
                    const double rear_x = 2 * poses[i].position_m[0] - front.x;
                    const double rear_y = 2 * poses[i].position_m[1] - front.y;
                    if (!(stop.distance(rear_x, rear_y) < -kWindowTolerance)) continue;
                } else {
                    const auto& own = owns[i];
                    if (own && own->stop_id == stop_id && own->group_id == group_id && config.types.count(agent.type)) {
                        // queuedAtGreen: frames at the second before green and at the pregreen frame, displaced by at most the jitter.
                        const auto found = states.find(agent.id);
                        if (found != states.end()) {
                            const auto& trace = found->second.trace;
                            const auto first = std::find_if(trace.begin(), trace.end(), [&](const auto& row) { return row.first == tick - standing; });
                            const auto last = std::find_if(trace.begin(), trace.end(), [&](const auto& row) { return row.first == tick; });
                            candidate = first != trace.end() && last != trace.end() && std::fabs(last->second - first->second) <= jitter;
                        }
                    }
                }
                const double longitudinal = front.x * stop.ux + front.y * stop.uy;
                pool.push_back({i, agent.id, d, longitudinal, longitudinal - agent.profile.length_m,
                    -poses[i].position_m[0] * stop.uy + poses[i].position_m[1] * stop.ux, agent.profile.width_m, candidate});
            }
            std::stable_sort(pool.begin(), pool.end(), [](const Body& a, const Body& b) {
                if (a.front != b.front) return a.front > b.front;
                return a.id < b.id;
            });
            std::vector<const Body*> placed;
            std::unordered_map<std::string, int> positions;
            for (const auto& body : pool) {
                // findLeader: the nearest placed body (all in one channel per stop line) whose rear is not behind this front and that overlaps it laterally.
                const Body* leader = nullptr;
                for (const Body* other : placed) {
                    if (other->id == body.id || other->rear < body.front) continue;
                    if (!(std::fabs(other->lateral - body.lateral) < (other->width + body.width) / 2)) continue;
                    const double gap = other->rear - body.front;
                    if (!leader || gap < leader->rear - body.front || (gap == leader->rear - body.front && other->id < leader->id)) leader = other;
                }
                const int position = leader ? positions.at(leader->id) + 1 : 1;
                positions[body.id] = position;
                placed.push_back(&body);
                auto& state = states[body.id];
                // A vehicle in two pools opened at this tick keeps the one it is a candidate of (else the first).
                if (state.window && state.window->green_tick == green_tick && (state.window->candidate || !body.candidate)) continue;
                Window window;
                window.key = key;
                window.group_id = group_id;
                window.stop_id = stop_id;
                window.green_tick = green_tick;
                window.candidate = body.candidate;
                window.position = position;
                if (leader) window.leader_id = leader->id;
                window.trigger.tick = tick;
                window.trigger.distance = body.d;
                if (body.candidate) {
                    const auto& table = config.cells.at(std::string(agents[body.index].type) + ":" + position_group(position));
                    const double u = legacy ? legacy_trait_uniform(config.seed, body.id, kQueueStartSalt) : engine_uniform(config.seed, kQuantilePurpose, body.id, {});
                    const double delay_s = table[static_cast<std::size_t>(std::floor(u * static_cast<double>(table.size())))];
                    window.movement_id = owns[body.index]->movement_id;
                    window.delay_ticks = static_cast<std::int64_t>(std::ceil(delay_s / scenario.dt));
                    if (!leader) window.ready_tick = green_tick + window.delay_ticks;
                    auto& event = events.emplace_back();
                    event.type = "queue_start_position";
                    event.agent_id = body.id;
                    event.movement_id = window.movement_id;
                    event.stop_line_id = stop_id;
                    event.has_queue_start = true;
                    event.qs_green_tick = green_tick;
                    event.qs_position = position;
                    event.qs_group = position_group(position);
                    event.qs_leader_id = window.leader_id.value_or(std::string());
                    event.qs_has_leader = leader != nullptr;
                    event.qs_delay_s = delay_s;
                    event.qs_delay_ticks = window.delay_ticks;
                    if (!leader) {
                        auto& release = events.emplace_back();
                        release.type = "queue_start_release";
                        release.agent_id = body.id;
                        release.movement_id = window.movement_id;
                        release.has_queue_start = true;
                        release.qs_base = "green";
                        release.qs_base_tick = green_tick;
                        release.qs_ready_tick = *window.ready_tick;
                    }
                }
                state.window = std::move(window);
            }
        }
    }
    tracks_ = std::move(states);
}

bool StartState::hold(const Scenario& scenario, const Agent& agent, std::int64_t tick,
    const std::unordered_map<std::string, SignalStateSnapshot>& signals, std::vector<WorldEvent>& events) {
    const auto& config = *scenario.start_response;
    if (config.mode == StartResponseConfig::Mode::LognormalPosition) {
        // planStart of lognormal-position-v1: held from the green tick until the window's release tick (never released: held on).
        const auto found = tracks_.find(agent.id);
        if (found == tracks_.end() || !found->second.window || !found->second.window->candidate) return false;
        const auto& window = *found->second.window;
        if (tick < window.green_tick) return false;
        return !(window.ready_tick && tick >= *window.ready_tick);
    }
    // C-15a (signal_head, signal_queue): corridor-queue-start.mjs planStart.
    const auto range = config.ranges_s.find(agent.type);
    if (range == config.ranges_s.end() || agent.speed != 0) return false;
    const auto pending = pending_.find(agent.id);
    const bool eligible_wait = agent.wait == "signal" || (config.mode == StartResponseConfig::Mode::SignalQueue && agent.wait == "queue");
    if (pending == pending_.end() && !eligible_wait) return false;
    const double front = agent.position + agent.profile.length_m / 2;
    const RouteTransition* next = nullptr;
    for (const auto& transition : agent.route.transitions) {
        if (transition.entry >= front - kTolerance) {
            next = &transition;
            break;
        }
    }
    if (!next || next->entry - front > config.distance_m) return false;
    const auto permit = scenario.permit_by_movement.find(next->movement_id);
    if (permit == scenario.permit_by_movement.end()) return false;
    if (state_of(signals, scenario.permits[permit->second].signal_group_id) != "green") return false;
    if (pending != pending_.end() && pending->second.movement_id == next->movement_id) {
        if (tick >= pending->second.ready_tick) return false;
        next_pending_[agent.id] = pending->second;
        return true;
    }
    if (!eligible_wait) return false;
    const auto [minimum, maximum] = range->second;
    if (maximum == 0) return false;
    const double fraction = minimum == maximum ? 0.0
        : scenario.legacy_draws ? legacy_trait_uniform(config.seed, agent.id, nullptr)
                                : engine_uniform(config.seed, kUniformPurpose, agent.id, {});
    const auto delay = static_cast<std::int64_t>(std::ceil((minimum + fraction * (maximum - minimum)) / scenario.dt));
    if (!delay) return false;
    next_pending_[agent.id] = {next->movement_id, tick + delay};
    auto& event = events.emplace_back();
    event.type = "queue_start_wait";
    event.agent_id = agent.id;
    event.movement_id = next->movement_id;
    event.has_queue_start = true;
    event.qs_delay_ticks = delay;
    return true;
}

}  // namespace junction::world::behaviour
