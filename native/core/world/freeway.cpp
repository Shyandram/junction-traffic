#include "world/freeway.h"

#include "world/profile.h"

#include "yyjson.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace junction::world {

namespace {
// The only manifest version this scaffold accepts. Plan Task 4 interfaces.
constexpr const char* kVersion = "g12-v1";
}  // namespace

FreewaySwitches parse_freeway(yyjson_val* block) {
    if (!yyjson_is_obj(block)) throw std::runtime_error("closed_loop.freeway: expected object");
    FreewaySwitches result;
    result.present = true;
    std::size_t idx = 0, max = 0;
    yyjson_val* key = nullptr;
    yyjson_val* val = nullptr;
    yyjson_obj_foreach(block, idx, max, key, val) {
        const std::string k(yyjson_get_str(key), yyjson_get_len(key));
        if (k == "version") {
            if (!yyjson_is_str(val) || std::string(yyjson_get_str(val), yyjson_get_len(val)) != kVersion) {
                throw std::runtime_error("closed_loop.freeway: unsupported version");
            }
        } else if (k == "class_speed_limits" || k == "class_lane_changes") {
            if (!yyjson_is_bool(val)) throw std::runtime_error("closed_loop.freeway: expected boolean for " + k);
            (k == "class_speed_limits" ? result.class_speed_limits : result.class_lane_changes) = yyjson_get_bool(val);
        } else if (k == "cooperative_yield" || k == "weave_priority") {
            // V-05, V-07 (plan Task 9 and the 2026-12-08 controller extension; docs/superpowers/research/2026-12-08-v04-weave-probe.md section 4).
            if (!yyjson_is_bool(val)) throw std::runtime_error("closed_loop.freeway: expected boolean for " + k);
            (k == "cooperative_yield" ? result.cooperative_yield : result.weave_priority) = yyjson_get_bool(val);
        } else if (k == "required_room" || k == "required_distance") {
            // V-14, V-16 (docs/superpowers/research/2026-12-08-v04-exit-lc-fixes.md section 2): one value each, anything else is refused.
            const char* want = k == "required_room" ? "relative-braking-v1" : "hold-run-v1";
            if (!yyjson_is_str(val) || std::string(yyjson_get_str(val), yyjson_get_len(val)) != want) {
                throw std::runtime_error("closed_loop.freeway: " + k + " must be \"" + want + "\"");
            }
            (k == "required_room" ? result.required_room_relative : result.required_distance_hold_run) = true;
        } else if (k == "missed_exit_scope") {
            // V-17 (docs/superpowers/research/2026-12-08-v04-exit-lc-fixes.md T16): one value; the continuation then applies at exit-type required zones only.
            if (!yyjson_is_str(val) || std::string(yyjson_get_str(val), yyjson_get_len(val)) != "exit-zones") {
                throw std::runtime_error("closed_loop.freeway: missed_exit_scope must be \"exit-zones\"");
            }
            result.missed_exit_exit_zones = true;
        } else if (k == "gap_seeking") {
            // V-18 (docs/superpowers/research/2026-12-08-v04-gap-seeking.md): one value, anything else is refused.
            if (!yyjson_is_str(val) || std::string(yyjson_get_str(val), yyjson_get_len(val)) != "target-gap-v1") {
                throw std::runtime_error("closed_loop.freeway: gap_seeking must be \"target-gap-v1\"");
            }
            result.gap_seeking = true;
        } else if (k == "merge_urgency") {
            // V-03 (plan Task 7): reserved and default off. The Step 1 probe found no stall with the fixed 1.0 s gap rule
            // (docs/superpowers/research/2026-12-08-v04-merge-probe.md), so no behaviour is built; `true` is refused.
            if (!yyjson_is_bool(val)) throw std::runtime_error("closed_loop.freeway: expected boolean for " + k);
            if (yyjson_get_bool(val)) {
                throw std::runtime_error("closed_loop.freeway: " + k + " is not built in v0.4 (merge probe: no stall under the fixed gap rule)");
            }
        } else {
            throw std::runtime_error("closed_loop.freeway: unsupported " + k);
        }
    }
    return result;
}

double parse_yield_decel(yyjson_val* zone_val, const std::string& zone_id, const FreewaySwitches& freeway) {
    yyjson_val* field = yyjson_obj_get(zone_val, "yield_decel_mps2");
    if (!field || yyjson_is_null(field)) return 0.0;
    if (!freeway.cooperative_yield) {
        throw std::runtime_error("Invalid lane_change_zones yield_decel_mps2 without closed_loop.freeway.cooperative_yield: " + zone_id);
    }
    const double value = yyjson_is_num(field) ? yyjson_get_num(field) : std::numeric_limits<double>::quiet_NaN();
    if (!std::isfinite(value) || value <= 0.0) throw std::runtime_error("Invalid lane_change_zones yield_decel_mps2: " + zone_id);
    return value;
}

bool parse_exit_zone(yyjson_val* zone_val, const std::string& zone_id, const FreewaySwitches& freeway) {
    yyjson_val* field = yyjson_obj_get(zone_val, "required_role");
    if (!field || yyjson_is_null(field)) return false;
    if (!freeway.missed_exit_exit_zones) {
        throw std::runtime_error("Invalid lane_change_zones required_role without closed_loop.freeway.missed_exit_scope: " + zone_id);
    }
    if (!yyjson_is_str(field) || std::string(yyjson_get_str(field), yyjson_get_len(field)) != "exit") {
        throw std::runtime_error("Invalid lane_change_zones required_role: " + zone_id);
    }
    return true;
}

void check_exit_zones(const FreewaySwitches& freeway, bool any_zone_is_exit) {
    if (freeway.missed_exit_exit_zones && !any_zone_is_exit) {
        throw std::runtime_error("closed_loop.freeway: missed_exit_scope is not built without a lane_change_zones row marked required_role \"exit\"");
    }
}

void check_yield_zones(const FreewaySwitches& freeway, bool any_zone_has_yield) {
    if (freeway.cooperative_yield && !any_zone_has_yield) {
        throw std::runtime_error("closed_loop.freeway: cooperative_yield is not built without a lane_change_zones row carrying yield_decel_mps2");
    }
}

bool freeway_transfer_class(const std::string& type) noexcept {
    return type == "car" || type == "bus" || type == "heavy_vehicle" || type == "articulated_vehicle";
}

std::unordered_map<std::string, double> parse_class_limits(
    yyjson_val* lane_val, const std::string& lane_id, const FreewaySwitches& freeway) {
    std::unordered_map<std::string, double> result;
    yyjson_val* field = yyjson_obj_get(lane_val, "speed_limit_by_type_mps");
    if (!field) return result;
    if (!freeway.class_speed_limits) {
        throw std::runtime_error("Invalid lane speed_limit_by_type_mps without closed_loop.freeway.class_speed_limits: " + lane_id);
    }
    if (!yyjson_is_obj(field)) throw std::runtime_error("Invalid lane speed_limit_by_type_mps: " + lane_id);
    std::size_t idx = 0, max = 0;
    yyjson_val* key = nullptr;
    yyjson_val* val = nullptr;
    yyjson_obj_foreach(field, idx, max, key, val) {
        const std::string type(yyjson_get_str(key), yyjson_get_len(key));
        const double v = yyjson_is_num(val) ? yyjson_get_num(val) : std::numeric_limits<double>::quiet_NaN();
        if (!find_corridor_profile(type) || !std::isfinite(v) || v <= 0.0) {
            throw std::runtime_error("Invalid lane speed_limit_by_type_mps: " + lane_id + " " + type);
        }
        result[type] = v;
    }
    return result;
}

std::unordered_map<std::string, PostedLimits> build_class_posted_limits(
    const std::unordered_map<std::string, std::unordered_map<std::string, double>>& lane_class_limits,
    const PostedLimits& posted_limits) {
    std::unordered_map<std::string, PostedLimits> result;
    for (const auto& [lane, by_type] : lane_class_limits) {
        for (const auto& [type, limit] : by_type) {
            auto [it, fresh] = result.try_emplace(type, posted_limits);
            auto [slot, inserted] = it->second.try_emplace(lane, limit);
            if (!inserted) slot->second = std::min(slot->second, limit);
        }
    }
    return result;
}

void check_start_lane_allows(const LaneNetwork& network, const std::string& lane_id, const std::string& type, const std::string& vehicle_id) {
    if (network.has_lane(lane_id) && !network.allows_route({lane_id}, type)) {
        throw std::runtime_error("Start lane forbids vehicle class: " + vehicle_id + ": lane " + lane_id + " forbids " + type);
    }
}

}  // namespace junction::world
