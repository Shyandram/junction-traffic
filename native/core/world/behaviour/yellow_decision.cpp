#include "world/behaviour/yellow_decision.h"

#include "longitudinal.h"
#include "world/behaviour/normal.h"
#include "world/engine_streams.h"
#include "world/profile.h"
#include "world/scenario.h"
#include "world/world.h"

#include "yyjson.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdlib>
#include <initializer_list>
#include <stdexcept>
#include <unordered_set>

namespace junction::world::behaviour {
namespace {

constexpr double kTolerance = 1e-8;  // research/corridor-world.mjs TOLERANCE, the value world.cpp uses
constexpr const char* kPurpose = "engine.corridor.yellow_critical_time";

std::string text(yyjson_val* key) { return std::string(yyjson_get_str(key), yyjson_get_len(key)); }
bool finite_nonnegative(yyjson_val* v) { return v && yyjson_is_num(v) && std::isfinite(yyjson_get_num(v)) && yyjson_get_num(v) >= 0; }

[[noreturn]] void fail(const std::string& message) { throw std::runtime_error("closed_loop.behaviour.yellow_decision: " + message); }

bool valid_provenance(const std::string& tag) {
    if (tag == "[cited]" || tag == "[假設]") return true;
    return tag.size() > 4 && tag.compare(0, 4, "fit:") == 0 &&
        std::none_of(tag.begin(), tag.end(), [](unsigned char c) { return std::isspace(c) != 0; });
}

void check_keys(yyjson_val* object, std::initializer_list<const char*> allowed, const std::string& where) {
    std::size_t idx = 0, max = 0;
    yyjson_val* key = nullptr;
    yyjson_val* member = nullptr;
    yyjson_obj_foreach(object, idx, max, key, member) {
        const auto name = text(key);
        if (std::none_of(allowed.begin(), allowed.end(), [&](const char* a) { return name == a; })) fail(where + ": unknown field \"" + name + "\"");
    }
}

YellowDistribution parse_distribution(yyjson_val* value, const std::string& where) {
    if (!yyjson_is_obj(value)) fail(where + " must be an object");
    check_keys(value, {"mean_s", "sd_s"}, where);
    yyjson_val* mean = yyjson_obj_get(value, "mean_s");
    yyjson_val* sd = yyjson_obj_get(value, "sd_s");
    if (!finite_nonnegative(mean) || !finite_nonnegative(sd)) fail(where + " needs finite non-negative mean_s and sd_s");
    return {yyjson_get_num(mean), yyjson_get_num(sd)};
}

// The discrete braking distance of world.cpp braking_distance(): the distance covered while the speed drops by capability * dt each step.
double braking_distance(double speed, double braking, double dt) {
    const double reduction = braking * dt;
    const double steps = std::floor(speed / reduction);
    return std::max(0.0, dt * steps * (speed - reduction * (steps + 1.0) / 2.0));
}

}  // namespace

std::shared_ptr<const YellowDecisionConfig> YellowDecisionConfig::parse(yyjson_val* value, const std::function<bool(const std::string&)>& known_type) {
    if (!yyjson_is_obj(value)) fail("must be an object");
    check_keys(value, {"model", "seed", "critical_time_s", "by_type", "provenance", "emit_stops"}, "block");
    auto out = std::make_shared<YellowDecisionConfig>();
    yyjson_val* model = yyjson_obj_get(value, "model");
    if (model && yyjson_is_str(model) && text(model) == "cannot-stop-goes-v1") {
        check_keys(value, {"model"}, "cannot-stop-goes-v1");
        out->cannot_stop_goes = true;
        return out;
    }
    if (!model || !yyjson_is_str(model) || text(model) != "critical-time-v1") fail("model must be critical-time-v1 or cannot-stop-goes-v1");
    yyjson_val* seed = yyjson_obj_get(value, "seed");
    if (!seed || !(yyjson_is_sint(seed) || yyjson_is_uint(seed)) || (yyjson_is_uint(seed) && yyjson_get_uint(seed) > 9007199254740991ULL) ||
        (yyjson_is_sint(seed) && std::llabs(yyjson_get_sint(seed)) > 9007199254740991LL)) {
        fail("seed must be a safe integer");
    }
    out->seed = yyjson_is_sint(seed) ? yyjson_get_sint(seed) : static_cast<std::int64_t>(yyjson_get_uint(seed));
    yyjson_val* tag = yyjson_obj_get(value, "provenance");
    if (!tag || !yyjson_is_str(tag) || !valid_provenance(text(tag))) fail("provenance must be [cited], [假設] or fit:<procedure id>");
    out->provenance = text(tag);
    if (yyjson_val* stops = yyjson_obj_get(value, "emit_stops")) {
        if (!yyjson_is_bool(stops)) fail("emit_stops must be a boolean");
        out->emit_stops = yyjson_get_bool(stops);
    }
    yyjson_val* all = yyjson_obj_get(value, "critical_time_s");
    if (!all) fail("needs critical_time_s");
    out->all = parse_distribution(all, "critical_time_s");
    if (yyjson_val* by = yyjson_obj_get(value, "by_type")) {
        if (!yyjson_is_obj(by)) fail("by_type must be an object");
        std::size_t idx = 0, max = 0;
        yyjson_val* key = nullptr;
        yyjson_val* member = nullptr;
        yyjson_obj_foreach(by, idx, max, key, member) {
            const auto type = text(key);
            if (!known_type(type)) fail("by_type: unknown vehicle type " + type);
            out->by_type[type] = parse_distribution(member, "by_type." + type);
        }
    }
    return out;
}

double YellowDecisionConfig::critical_time(std::string_view id, std::string_view type) const {
    const auto found = by_type.find(std::string(type));
    const auto& dist = found == by_type.end() ? all : found->second;
    if (dist.sd_s == 0) return dist.mean_s;
    return dist.mean_s + dist.sd_s * ppnd16(engine_uniform(seed, kPurpose, id));
}

bool cannot_stop(double distance, double speed, double capability, double dt) noexcept {
    return std::max(0.0, speed - capability * dt) > stationary_safe_speed(distance, capability, dt, kTolerance) + kTolerance;
}

void YellowState::reset() {
    commits_.clear();
    went_.clear();
    previous_.clear();
}

bool YellowState::committed(const std::string& agent_id, const std::string& movement_id) const {
    const auto found = commits_.find(agent_id);
    return found != commits_.end() && found->second.movement_id == movement_id;
}

void YellowState::observe(const Scenario& scenario, const std::vector<Agent>& agents, std::int64_t tick,
    const std::unordered_map<std::string, SignalStateSnapshot>& signals, const std::function<double(const Agent&)>& capability,
    std::vector<WorldEvent>& events) {
    const auto& config = *scenario.yellow_decision;
    const auto state_of = [&](const std::string& group) -> const std::string& {
        static const std::string unknown = "unknown";
        const auto found = signals.find(group);
        return found == signals.end() ? unknown : found->second.state;
    };
    const auto transition_of = [&](const Agent& agent, const std::string& movement) -> const RouteTransition* {
        for (const auto& tr : agent.route.transitions) {
            if (tr.movement_id == movement) return &tr;
        }
        return nullptr;
    };
    (void)tick;

    // Release the vehicles whose front has crossed their line (or that left); the light recorded is the one of the step that carried them over.
    // Walked in vehicle order so that the events do not depend on the hash map.
    if (!commits_.empty()) {
        std::unordered_set<std::string> present;
        for (const auto& agent : agents) {
            const auto commit = commits_.find(agent.id);
            if (commit == commits_.end()) continue;
            present.insert(agent.id);
            const RouteTransition* line = transition_of(agent, commit->second.movement_id);
            if (!line) { commits_.erase(commit); continue; }
            if (line->entry + kTolerance < agent.position + agent.profile.length_m / 2) {
                const auto before = previous_.find(commit->second.group_id);
                WorldEvent ev;
                ev.type = "yellow_commit_crossed";
                ev.agent_id = agent.id;
                ev.agent_type = agent.type;
                ev.movement_id = commit->second.movement_id;
                ev.signal_group_id = commit->second.group_id;
                ev.signal_state = before == previous_.end() ? state_of(commit->second.group_id) : before->second;
                events.push_back(std::move(ev));
                commits_.erase(commit);
            }
        }
        for (auto it = commits_.begin(); it != commits_.end();) it = present.count(it->first) ? std::next(it) : commits_.erase(it);
    }

    if (config.cannot_stop_goes) {
        std::unordered_set<std::string> went;
        // The next signalled line of `route`, judged as gate_ahead judges it there; the event once per vehicle, movement and yellow.
        const auto judge = [&](const Agent& agent, const Route& route, double front, double speed, double braking) {
            for (const auto& tr : route.transitions) {
                if (tr.entry + kTolerance < front || tr.movement_id.empty()) continue;
                const auto permit = scenario.permit_by_movement.find(tr.movement_id);
                if (permit == scenario.permit_by_movement.end()) continue;
                const std::string& group = scenario.permits[permit->second].signal_group_id;
                if (group.empty() || state_of(group) != "yellow") return;
                const double distance = std::max(0.0, tr.entry - front);
                const std::string key = agent.id + '\n' + tr.movement_id;
                const bool written = went_.count(key) || went.count(key);
                if (!written && !cannot_stop(distance, speed, braking, scenario.dt)) return;
                went.insert(key);
                if (written) return;
                WorldEvent ev;
                ev.type = "yellow_decision";
                ev.agent_id = agent.id;
                ev.agent_type = agent.type;
                ev.movement_id = tr.movement_id;
                ev.signal_group_id = group;
                ev.signal_state = "yellow";
                ev.compliance_decision = "pass";
                ev.reason = "not_stoppable";
                ev.has_yellow = true;
                ev.yd_speed_mps = speed;
                ev.yd_distance_m = distance;
                ev.yd_stop_distance_m = braking_distance(speed, braking, scenario.dt);
                ev.yd_ttl_s = distance / speed;
                events.push_back(std::move(ev));
                return;
            }
        };
        for (const auto& agent : agents) {
            const double half = agent.profile.length_m / 2, braking = capability(agent);
            judge(agent, agent.route, agent.position + half, agent.speed, braking);
            if (!agent.has_lane_change) continue;
            // the line it is changing toward, at the front, speed and capability it has on that path (as the motion judges it, C-R25a, C-R25b)
            const double ratio = agent.lane_change.zone->ratio_at(agent.position - agent.lane_change.source_offset);
            judge(agent, agent.lane_change.route, LaneChangeSystem::target_position(agent.lane_change, agent.position) + half,
                agent.speed * ratio, braking * ratio);
        }
        went_ = std::move(went);
        return;
    }

    // Decide at an onset: the first step in which the group of a vehicle's next movement shows yellow after a step that did not.
    for (const auto& agent : agents) {
        if (agent.speed <= kTolerance || agent.has_lane_change || agent.red_entry || commits_.count(agent.id)) continue;
        const double front = agent.position + agent.profile.length_m / 2;
        const RouteTransition* next = nullptr;
        for (const auto& tr : agent.route.transitions) {
            if (tr.entry >= front - kTolerance) { next = &tr; break; }
        }
        if (!next || next->movement_id.empty()) continue;
        const auto permit_it = scenario.permit_by_movement.find(next->movement_id);
        if (permit_it == scenario.permit_by_movement.end()) continue;
        const MovementPermit& permit = scenario.permits[permit_it->second];
        const std::string& group = permit.signal_group_id;
        if (group.empty() || state_of(group) != "yellow") continue;
        const auto before = previous_.find(group);
        if (before == previous_.end() || before->second == "yellow") continue;
        const auto snapshot = signals.find(group);
        if (snapshot->second.fault_id.size() || snapshot->second.fail_safe_id.size()) continue;

        const double distance = std::max(0.0, next->entry - front);
        const double stopping = braking_distance(agent.speed, capability(agent), scenario.dt);
        const bool can_stop = stopping <= distance + kTolerance;
        const double ttl = distance / agent.speed;
        double critical = 0;
        bool go = false;
        if (can_stop) {
            critical = config.critical_time(agent.id, agent.type);
            go = ttl < critical;
        }
        if (go) commits_[agent.id] = {permit.movement_id, group};
        if (!go && can_stop && !config.emit_stops) continue;
        WorldEvent ev;
        ev.type = "yellow_decision";
        ev.agent_id = agent.id;
        ev.agent_type = agent.type;
        ev.movement_id = permit.movement_id;
        ev.signal_group_id = group;
        ev.signal_state = "yellow";
        ev.compliance_decision = go || !can_stop ? "pass" : "stop";
        ev.reason = can_stop ? "critical_time" : "not_stoppable";
        ev.has_yellow = true;
        ev.yd_speed_mps = agent.speed;
        ev.yd_distance_m = distance;
        ev.yd_stop_distance_m = stopping;
        ev.yd_ttl_s = ttl;
        ev.yd_critical_s = critical;
        events.push_back(std::move(ev));
    }

    previous_.clear();
    for (const auto& [group, snapshot] : signals) previous_[group] = snapshot.state;
}

}  // namespace junction::world::behaviour
