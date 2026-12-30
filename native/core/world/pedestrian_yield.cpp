#include "world/pedestrian_yield.h"

#include "world/world.h"
#include "yyjson.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace junction::world {
namespace {

constexpr const char* kVersion = "gap-v1";
constexpr double kTol = 1e-8;  // the core's kTolerance (world.cpp:32), K-233

[[noreturn]] void fail(const std::string& message) { throw std::runtime_error("closed_loop.pedestrian_yield: " + message); }

bool before(const YieldVehicle& a, const YieldVehicle& b) { return *a.id < *b.id; }

}  // namespace

YieldConfig parse_pedestrian_yield(yyjson_val* block) {
    if (!yyjson_is_obj(block)) fail("expected object");
    YieldConfig config;
    config.present = true;
    struct Key {
        const char* name;
        double* slot;
    };
    const Key keys[] = {{"critical_gap_margin_s", &config.critical_gap_margin_s}, {"yielded_speed_mps", &config.yielded_speed_mps},
        {"step_off_latency_s", &config.step_off_latency_s}};
    bool has_version = false;
    std::size_t idx = 0, max = 0;
    yyjson_val* key = nullptr;
    yyjson_val* val = nullptr;
    yyjson_obj_foreach(block, idx, max, key, val) {
        const std::string name(yyjson_get_str(key), yyjson_get_len(key));
        if (name == "version") {
            if (!yyjson_is_str(val) || std::string(yyjson_get_str(val), yyjson_get_len(val)) != kVersion) fail("unsupported version");
            has_version = true;
            continue;
        }
        bool known = false;
        for (const auto& entry : keys) known |= name == entry.name;
        if (!known) fail("unsupported " + name);
    }
    if (!has_version) fail("missing version");
    for (const auto& entry : keys) {
        yyjson_val* value = yyjson_obj_get(block, entry.name);
        if (!value) fail(std::string("missing parameter ") + entry.name);
        if (!yyjson_is_num(value) || !std::isfinite(yyjson_get_num(value))) fail(std::string(entry.name) + " must be a finite number");
        const double number = yyjson_get_num(value);
        if (!(number >= 0)) fail(std::string(entry.name) + " out of range");
        *entry.slot = number;
    }
    return config;
}

YieldDecision driver_yield(const YieldConfig&, double speed_mps, double distance_to_stop_line_m, double comfort_decel_mps2) {
    YieldDecision decision;
    if (speed_mps <= kTol) {
        decision.yield = true;  // at rest in front of the line (or on it): nothing to decelerate
        return decision;
    }
    decision.required_decel_mps2 = distance_to_stop_line_m <= kTol ? std::numeric_limits<double>::infinity()
        : speed_mps * speed_mps / (2 * distance_to_stop_line_m);
    decision.yield = decision.required_decel_mps2 <= comfort_decel_mps2 + kTol;
    return decision;
}

bool walker_accepts_gap(const YieldConfig& config, double crossing_length_m, double walker_speed_mps, double vehicle_time_to_conflict_s,
    bool vehicle_yielded) {
    if (vehicle_yielded) return true;
    if (!(walker_speed_mps > 0)) return false;
    return vehicle_time_to_conflict_s + kTol >= crossing_length_m / walker_speed_mps + config.critical_gap_margin_s;
}

void PedestrianYield::reset(const YieldConfig& config) {
    config_ = config;
    holds_.clear();
    yielded_pairs_.clear();
}

YieldVerdict PedestrianYield::decide(const std::string& key, int64_t tick, double dt, double crossing_length_m, double walker_speed_mps,
    const std::vector<YieldVehicle>& candidates) {
    YieldVerdict verdict;
    const YieldVehicle* nearest_yielded = nullptr;
    for (const auto& car : candidates) {
        const bool yielded = car.speed <= config_.yielded_speed_mps;
        const double time = yielded ? std::numeric_limits<double>::infinity() : car.distance / car.speed;
        if (yielded) {
            if (!nearest_yielded || car.distance < nearest_yielded->distance || (car.distance == nearest_yielded->distance && before(car, *nearest_yielded))) {
                nearest_yielded = &car;
            }
            continue;
        }
        if (walker_accepts_gap(config_, crossing_length_m, walker_speed_mps, time, false)) continue;
        if (!verdict.blocker || time < verdict.gap_s || (time == verdict.gap_s && before(car, *verdict.blocker))) {
            verdict.blocker = &car;
            verdict.gap_s = time;
        }
    }
    if (verdict.blocker) {  // (1) a moving car would arrive inside the critical gap
        auto& hold = holds_[key];
        hold.yielded_from = -1;
        hold.last_eval = tick;
        hold.reason = "gap";
        verdict.go = false;
        verdict.announce_wait = !hold.waited;
        hold.waited = true;
        verdict.required_gap_s = walker_speed_mps > 0 ? crossing_length_m / walker_speed_mps + config_.critical_gap_margin_s : 0;
        return verdict;
    }
    if (!nearest_yielded) {  // (2) nothing near: step off now
        if (const auto held = holds_.find(key); held != holds_.end()) {
            held->second.yielded_from = -1;
            held->second.reason = "gap";
        }
        return verdict;
    }
    auto& hold = holds_[key];  // (3) only yielded cars near: the fixed reaction time, counted over unbroken evaluations
    if (hold.yielded_from < 0 || hold.last_eval != tick - 1) hold.yielded_from = tick;
    hold.last_eval = tick;
    hold.reason = "yielded";
    hold.blocker = *nearest_yielded->id;
    if (static_cast<double>(tick - hold.yielded_from) * dt + kTol < config_.step_off_latency_s) verdict.go = false;
    return verdict;
}

StepOffInfo PedestrianYield::release(const std::string& key) {
    StepOffInfo info;
    const auto found = holds_.find(key);
    if (found == holds_.end()) return info;
    info.had_hold = true;
    info.reason = found->second.reason;
    if (info.reason == "yielded") info.blocker = found->second.blocker;
    holds_.erase(found);
    return info;
}

bool PedestrianYield::note_yield(const std::string& car, const std::string& walker) {
    return yielded_pairs_.emplace(car, walker).second;
}

void PedestrianYield::prune(const std::set<std::string>& live_walkers) {
    for (auto pair = yielded_pairs_.begin(); pair != yielded_pairs_.end();) {
        if (live_walkers.count(pair->second)) ++pair;
        else pair = yielded_pairs_.erase(pair);
    }
}

// --- the World side: candidates, the admission hold, the vehicle events ---------------------------------------------------------------

// K-271, K-273: per agent, the first transition ahead whose movement gates this crossing; none for a car whose signal is red there.
std::vector<YieldVehicle> World::yield_candidates(std::size_t crossing) const {
    const auto& crosswalk = scenario_->crosswalks[crossing];
    std::vector<std::size_t> gates = crosswalk.whole_movements;
    for (const auto& band : crosswalk.bands) gates.push_back(band.permit);
    std::vector<YieldVehicle> cars;
    for (const auto& agent : agents_) {
        const double front = agent.position + agent.profile.length_m / 2;
        for (const auto& transition : agent.route.transitions) {
            if (transition.movement_id.empty()) continue;
            const auto permit_index = scenario_->permit_by_movement.find(transition.movement_id);
            if (permit_index == scenario_->permit_by_movement.end()) continue;
            if (std::find(gates.begin(), gates.end(), permit_index->second) == gates.end()) continue;
            const double distance = transition.entry - front;
            if (distance < -kTol) continue;  // already holds the reservation: the legacy gates deal with it
            const auto& permit = scenario_->permits[permit_index->second];
            const auto signal = signal_states_.find(permit.signal_group_id);
            const bool red = !permit.signal_group_id.empty() && signal != signal_states_.end() && (signal->second.state == "red" || signal->second.state == "red_yellow");
            if (!red) cars.push_back({&agent.id, &agent.type, agent.speed, distance, std::min(2.0, agent.profile.braking_mps2), agent.wait == "pedestrian_crossing"});
            break;
        }
    }
    return cars;
}

// True when the walker must keep waiting this tick. Called after every legacy admission condition is true.
bool World::yield_holds(std::size_t crossing, const Walker& walker, int64_t next_tick, std::vector<WorldEvent>& events) {
    if (!yield_.on()) return false;
    const auto& crosswalk = scenario_->crosswalks[crossing];
    // K-287: gap acceptance only where the walker has no walk phase to lean on: no signal, or entering against it.
    if (!crosswalk.signal.empty()) {
        const auto signal = signal_states_.find(crosswalk.signal);
        if (signal != signal_states_.end() && signal->second.state == "green") return false;
    }
    const std::string key = walker.request->id + "#" + std::to_string(walker.stage);
    const auto cars = yield_candidates(crossing);
    const auto verdict = yield_.decide(key, next_tick, scenario_->dt, crosswalk.length, walker.request->speed, cars);
    if (verdict.announce_wait) {
        auto& event = events.emplace_back();
        event.type = "pedestrian_wait_gap";
        event.agent_id = walker.request->id;
        event.agent_type = "pedestrian";
        event.crosswalk_id = crosswalk.id;
        event.blocker_id = *verdict.blocker->id;
        event.has_speed_mps = true;
        event.speed_mps = verdict.blocker->speed;
        event.yield_gap_m = verdict.blocker->distance;
        event.yield_gap_s = verdict.gap_s;
        event.yield_required_gap_s = verdict.required_gap_s;
    }
    return !verdict.go;
}

// The walker was admitted: a walker that had waited, or been timed, says how it stepped off.
void World::yield_admitted(std::size_t crossing, const Walker& walker, std::vector<WorldEvent>& events) {
    if (!yield_.on()) return;
    const auto info = yield_.release(walker.request->id + "#" + std::to_string(walker.stage));
    if (!info.had_hold) return;
    auto& event = events.emplace_back();
    event.type = "pedestrian_step_off";
    event.agent_id = walker.request->id;
    event.agent_type = "pedestrian";
    event.crosswalk_id = scenario_->crosswalks[crossing].id;
    event.reason = info.reason;
    event.blocker_id = info.blocker;
}

// K-275: a car that must stop for an admitted walker, and can do so within its comfort deceleration, is recorded as yielding to it.
void World::yield_step(std::vector<WorldEvent>& events) {
    std::set<std::string> live;
    for (std::size_t i = 0; i < scenario_->crosswalks.size(); ++i) {
        const auto& crosswalk = scenario_->crosswalks[i];
        const PedestrianRequest* first = nullptr;  // the admitted walker with the smallest id
        double longest_s = 0;
        const auto note = [&](const PedestrianRequest& request, double along) {
            live.insert(request.id);
            if (!first || request.id < first->id) first = &request;
            longest_s = std::max(longest_s, request.speed > 0 ? (crosswalk.length - along) / request.speed : 0.0);
        };
        if (crosswalk_state_[i].walker.request) note(*crosswalk_state_[i].walker.request, crosswalk_state_[i].walker.position);
        if (crowd_.on()) for (const auto& walker : crowd_.walkers(i)) note(*walker.request, walker.along);
        if (!first) continue;
        auto cars = yield_candidates(i);
        std::sort(cars.begin(), cars.end(), before);
        for (const auto& car : cars) {
            const bool moving = car.speed > yield_.config().yielded_speed_mps;
            if (!car.waiting_for_pedestrian && !(moving && car.distance / car.speed < longest_s)) continue;
            const auto decision = driver_yield(yield_.config(), car.speed, car.distance, car.comfort);
            if (!decision.yield || !yield_.note_yield(*car.id, first->id)) continue;
            auto& event = events.emplace_back();
            event.type = "driver_yield_to_pedestrian";
            event.agent_id = *car.id;
            event.agent_type = *car.type;
            event.blocker_id = first->id;
            event.crosswalk_id = crosswalk.id;
            event.has_speed_mps = true;
            event.speed_mps = car.speed;
            event.yield_gap_m = car.distance;
            event.yield_required_decel_mps2 = decision.required_decel_mps2;
        }
    }
    yield_.prune(live);
}

}  // namespace junction::world
