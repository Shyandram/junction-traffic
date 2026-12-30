#include "world/stream.h"
#include "world/driven_report.h"
#include "world/world.h"
#include "world/capacity.h"
#include "sweep.h"

#include "yyjson.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdlib>
#include <filesystem>
#include <memory>
#include <stdexcept>
#include <string>
#include <string_view>
#include <tuple>
#include <unordered_set>
#include <vector>

namespace junction::world {
namespace {

constexpr int64_t kSignalKeyframeTicks = 600;
constexpr int64_t kMaxSafeInt = 9007199254740991LL;

struct DocDeleter {
    void operator()(yyjson_doc* doc) const noexcept {
        if (doc) yyjson_doc_free(doc);
    }
};
using DocPtr = std::unique_ptr<yyjson_doc, DocDeleter>;

struct MutDocDeleter {
    void operator()(yyjson_mut_doc* doc) const noexcept {
        if (doc) yyjson_mut_doc_free(doc);
    }
};
using MutDocPtr = std::unique_ptr<yyjson_mut_doc, MutDocDeleter>;

struct FileCloser {
    void operator()(std::FILE* f) const noexcept {
        if (f) std::fclose(f);
    }
};
using FilePtr = std::unique_ptr<std::FILE, FileCloser>;

double clean_zero(double v) noexcept {
    return v == 0.0 ? 0.0 : v;
}

bool is_id(const std::string& s) noexcept {
    return std::any_of(s.begin(), s.end(), [](unsigned char c) { return !std::isspace(c); });
}

bool try_safe_int(yyjson_val* v, int64_t& out) noexcept {
    if (yyjson_is_sint(v)) {
        const int64_t val = yyjson_get_sint(v);
        if (val < -kMaxSafeInt || val > kMaxSafeInt) return false;
        out = val;
        return true;
    }
    if (yyjson_is_uint(v)) {
        const uint64_t val = yyjson_get_uint(v);
        if (val > static_cast<uint64_t>(kMaxSafeInt)) return false;
        out = static_cast<int64_t>(val);
        return true;
    }
    if (yyjson_is_real(v)) {
        const double d = yyjson_get_real(v);
        if (!std::isfinite(d) || std::trunc(d) != d || std::abs(d) > static_cast<double>(kMaxSafeInt)) return false;
        out = static_cast<int64_t>(d);
        return true;
    }
    return false;
}

int64_t require_safe_int(yyjson_val* obj, const char* key, const std::string& ctx) {
    yyjson_val* v = yyjson_obj_get(obj, key);
    int64_t out = 0;
    if (!try_safe_int(v, out)) {
        throw std::runtime_error(ctx + ": expected safe integer for '" + key + "'");
    }
    return out;
}

double require_finite_num(yyjson_val* obj, const char* key, const std::string& ctx) {
    yyjson_val* v = yyjson_obj_get(obj, key);
    if (!yyjson_is_num(v)) {
        throw std::runtime_error(ctx + ": expected number for '" + key + "'");
    }
    const double d = yyjson_get_num(v);
    if (!std::isfinite(d)) {
        throw std::runtime_error(ctx + ": expected finite number for '" + key + "'");
    }
    return d;
}

std::string require_string(yyjson_val* obj, const char* key, const std::string& ctx) {
    yyjson_val* v = yyjson_obj_get(obj, key);
    if (!yyjson_is_str(v)) {
        throw std::runtime_error(ctx + ": expected string for '" + key + "'");
    }
    std::string s(yyjson_get_str(v), yyjson_get_len(v));
    if (!is_id(s)) {
        throw std::runtime_error(ctx + ": expected non-empty ID for '" + key + "'");
    }
    return s;
}

Vec3 parse_vec3(yyjson_val* val, const std::string& ctx) {
    if (!yyjson_is_arr(val) || yyjson_arr_size(val) != 3) {
        throw std::runtime_error(ctx + ": expected 3-element vector");
    }
    Vec3 vec{};
    for (std::size_t i = 0; i < 3; ++i) {
        yyjson_val* elem = yyjson_arr_get(val, i);
        if (!yyjson_is_num(elem)) {
            throw std::runtime_error(ctx + ": expected numeric vector component");
        }
        vec[i] = yyjson_get_num(elem);
        if (!std::isfinite(vec[i])) {
            throw std::runtime_error(ctx + ": expected finite vector component");
        }
    }
    return vec;
}

std::vector<std::string> parse_id_array(yyjson_val* arr, const std::string& ctx) {
    if (!yyjson_is_arr(arr)) {
        throw std::runtime_error(ctx + ": expected string array");
    }
    std::vector<std::string> out;
    out.reserve(yyjson_arr_size(arr));
    std::size_t idx = 0, max = 0;
    yyjson_val* item = nullptr;
    yyjson_arr_foreach(arr, idx, max, item) {
        if (!yyjson_is_str(item)) {
            throw std::runtime_error(ctx + ": expected string element");
        }
        std::string s(yyjson_get_str(item), yyjson_get_len(item));
        if (!is_id(s)) {
            throw std::runtime_error(ctx + ": expected non-empty ID element");
        }
        out.push_back(std::move(s));
    }
    return out;
}

bool read_next_nonempty_line(std::FILE* in, std::string& out, bool& first_line) {
    out.clear();
    while (true) {
        std::string line;
        int ch = 0;
        bool got_any = false;
        while ((ch = std::fgetc(in)) != EOF) {
            got_any = true;
            if (ch == '\n') break;
            if (ch != '\r') line.push_back(static_cast<char>(ch));
        }
        if (!got_any && line.empty()) return false;
        if (first_line) {
            first_line = false;
            if (line.size() >= 3 &&
                static_cast<unsigned char>(line[0]) == 0xEF &&
                static_cast<unsigned char>(line[1]) == 0xBB &&
                static_cast<unsigned char>(line[2]) == 0xBF) {
                line.erase(0, 3);
            }
        }
        const bool all_space = std::all_of(line.begin(), line.end(), [](unsigned char c) { return std::isspace(c) != 0; });
        if (!all_space) {
            out = std::move(line);
            return true;
        }
        if (ch == EOF) return false;
    }
}

void reject_if_nonempty(yyjson_val* obj, const char* key) {
    yyjson_val* v = yyjson_obj_get(obj, key);
    if (!v || yyjson_is_null(v)) return;
    if (yyjson_is_arr(v) && yyjson_arr_size(v) == 0) return;
    if (yyjson_is_obj(v) && yyjson_obj_size(v) == 0) return;
    throw std::runtime_error(std::string("Unsupported boundary action field in Slice 4: ") + key);
}

ExternalPhysicsPoseInput parse_physics_pose(yyjson_val* row, bool moving) {
    if (!yyjson_is_obj(row)) {
        throw std::runtime_error("Expected physics pose object");
    }
    static const std::unordered_set<std::string> kMovingAllowed = {
        "agent_id", "position_m", "yaw_rad", "pitch_rad", "roll_rad",
        "body_bounds_m", "damage", "wheels", "velocity_mps", "yaw_rate_rad_s", "tow_vehicle_id"
    };
    static const std::unordered_set<std::string> kDisabledAllowed = {
        "agent_id", "position_m", "yaw_rad", "pitch_rad", "roll_rad",
        "body_bounds_m", "damage", "wheels"
    };
    const auto& allowed = moving ? kMovingAllowed : kDisabledAllowed;
    std::size_t idx = 0, max = 0;
    yyjson_val* k = nullptr, *v = nullptr;
    yyjson_obj_foreach(row, idx, max, k, v) {
        std::string ks(yyjson_get_str(k), yyjson_get_len(k));
        if (allowed.count(ks) == 0) {
            throw std::runtime_error("Invalid external physics pose fields");
        }
    }

    ExternalPhysicsPoseInput out;
    out.agent_id = require_string(row, "agent_id", "physics pose");
    out.position_m = parse_vec3(yyjson_obj_get(row, "position_m"), "physics pose " + out.agent_id);
    out.yaw_rad = require_finite_num(row, "yaw_rad", "physics pose " + out.agent_id);
    if (yyjson_val* p = yyjson_obj_get(row, "pitch_rad")) {
        if (!yyjson_is_null(p)) out.pitch_rad = require_finite_num(row, "pitch_rad", "physics pose " + out.agent_id);
    }
    if (yyjson_val* r = yyjson_obj_get(row, "roll_rad")) {
        if (!yyjson_is_null(r)) out.roll_rad = require_finite_num(row, "roll_rad", "physics pose " + out.agent_id);
    }
    if (moving) {
        if (auto* tow = yyjson_obj_get(row, "tow_vehicle_id"); tow && !yyjson_is_null(tow)) {
            out.tow_vehicle_id = require_string(row, "tow_vehicle_id", out.agent_id);
        }
        out.has_velocity = true;
        out.velocity_mps = parse_vec3(yyjson_obj_get(row, "velocity_mps"), "physics pose " + out.agent_id);
        if (yyjson_val* yr = yyjson_obj_get(row, "yaw_rate_rad_s")) {
            if (!yyjson_is_null(yr)) {
                out.has_yaw_rate = true;
                out.yaw_rate_rad_s = require_finite_num(row, "yaw_rate_rad_s", "physics pose " + out.agent_id);
            }
        }
    }
    if (yyjson_val* dmg = yyjson_obj_get(row, "damage")) {
        if (!yyjson_is_null(dmg)) {
            if (!yyjson_is_obj(dmg)) {
                throw std::runtime_error("Invalid disabled vehicle damage record");
            }
            out.has_damage = true;
            if (auto* components = yyjson_obj_get(dmg, "components"); yyjson_is_arr(components)) {
                auto& failed = out.failed_components.emplace();
                std::size_t index,count;
                yyjson_val* component;
                yyjson_arr_foreach(components,index,count,component) {
                    const auto* kind = yyjson_get_str(yyjson_obj_get(component,"kind"));
                    const auto* state = yyjson_get_str(yyjson_obj_get(component,"state"));
                    if (kind && state && std::string_view(kind) == "sensor" &&
                        (std::string_view(state) == "failed" || std::string_view(state) == "detached")) {
                        failed.push_back(require_string(component,"id",out.agent_id));
                    }
                }
            }
            yyjson_val* dis = yyjson_obj_get(dmg, "disabled");
            if (!yyjson_is_bool(dis)) {
                throw std::runtime_error("Invalid disabled vehicle damage record");
            }
            out.damage_disabled = yyjson_get_bool(dis);
            if (!moving && !out.damage_disabled) {
                throw std::runtime_error("Invalid disabled vehicle damage record");
            }
            auto opt_num = [&](yyjson_val* obj, const char* key, double fallback) {
                yyjson_val* fv = yyjson_obj_get(obj, key);
                if (!fv || yyjson_is_null(fv)) return fallback;
                const double d = require_finite_num(obj, key, "damage " + out.agent_id);
                if (d < 0.0) throw std::runtime_error("Negative damage value for " + out.agent_id);
                return d;
            };
            out.front = opt_num(dmg, "front", 0.0);
            out.rear = opt_num(dmg, "rear", 0.0);
            out.left = opt_num(dmg, "left", 0.0);
            out.right = opt_num(dmg, "right", 0.0);
            if (yyjson_val* cr = yyjson_obj_get(dmg, "crush_m")) {
                if (!yyjson_is_null(cr)) {
                    if (!yyjson_is_obj(cr)) throw std::runtime_error("Invalid crush_m for " + out.agent_id);
                    out.has_crush = true;
                    out.crush_front = opt_num(cr, "front", 0.0);
                    out.crush_rear = opt_num(cr, "rear", 0.0);
                    out.crush_left = opt_num(cr, "left", 0.0);
                    out.crush_right = opt_num(cr, "right", 0.0);
                }
            }
            if (yyjson_val* sev = yyjson_obj_get(dmg, "severity")) {
                if (!yyjson_is_null(sev)) out.severity = require_string(dmg, "severity", "damage " + out.agent_id);
            }
            out.max_delta_v_mps = opt_num(dmg, "max_delta_v_mps", 0.0);
        }
    }
    return out;
}

StepActions parse_step_actions(const std::string& line, const Scenario& scenario, int64_t expected_tick) {
    yyjson_read_err err{};
    DocPtr doc(yyjson_read_opts(const_cast<char*>(line.data()), line.size(), YYJSON_READ_NOFLAG, nullptr, &err));
    if (!doc) {
        throw std::runtime_error(std::string("Invalid action JSON line: ") + (err.msg ? err.msg : "parse error"));
    }
    yyjson_val* root = yyjson_doc_get_root(doc.get());
    if (!yyjson_is_obj(root)) {
        throw std::runtime_error("Expected action JSON object");
    }

    static const std::unordered_set<std::string> kAllowedRoot = {
        "target_tick", "arrivals", "receiving_slots", "receiving_groups", "signals", "physics",
        "speed_caps", "accelerations", "target_speeds", "lane_change_requests", "lateral_targets", "driven_controls",
        "pedestrian_speed_caps", "vehicle_failures", "vehicle_repairs",
        "emergency_signals", "pedestrian_arrivals", "pedestrian_incident_arrivals"
    };
    const bool live_controls = scenario.live.present;  // v0.8: the "controls" key exists only behind closed_loop.live_controls
    std::size_t idx = 0, max = 0;
    yyjson_val* k = nullptr, *v = nullptr;
    yyjson_obj_foreach(root, idx, max, k, v) {
        std::string ks(yyjson_get_str(k), yyjson_get_len(k));
        if (kAllowedRoot.count(ks) == 0 && !(ks == "retire" && scenario.long_run.retire) && !(ks == "controls" && live_controls)) {  // W-01: only behind closed_loop.long_run
            throw std::runtime_error("Invalid synchronous boundary fields");
        }
    }

    reject_if_nonempty(root, "pedestrian_speed_caps");
    reject_if_nonempty(root, "pedestrian_arrivals");

    StepActions actions;
    if (auto* rows = yyjson_obj_get(root, "retire")) actions.retire = parse_retire_ids(rows);  // W-01
    if (auto* rows = yyjson_obj_get(root, "controls")) actions.controls = parse_live_controls(rows);  // v0.8
    if (auto* rows = yyjson_obj_get(root,"vehicle_failures"); rows && !yyjson_is_null(rows)) {
        if (!yyjson_is_arr(rows)) throw std::runtime_error("Expected vehicle failures array");
        std::size_t i,n;
        yyjson_val* row;
        yyjson_arr_foreach(rows,i,n,row) {
            const auto id = require_string(row,"agent_id","vehicle failure");
            const auto cap = require_finite_num(row,"max_speed_mps",id);
            if (cap < 0 || !actions.vehicle_failures.emplace(id,cap).second) {
                throw std::runtime_error("Invalid vehicle failure: " + id);
            }
        }
    }
    if (auto* rows = yyjson_obj_get(root,"vehicle_repairs"); rows && !yyjson_is_null(rows)) {
        if (!yyjson_is_arr(rows)) throw std::runtime_error("Expected vehicle repairs array");
        std::size_t i,n;
        yyjson_val* row;
        yyjson_arr_foreach(rows,i,n,row) {
            actions.vehicle_repairs.push_back(require_string(row,"agent_id","vehicle repair"));
        }
    }
    const auto read_pedestrians = [&](yyjson_val* rows, bool incident, auto& out) {
        if (!rows || yyjson_is_null(rows)) return;
        if (!yyjson_is_arr(rows)) throw std::runtime_error("Expected pedestrian pose array");
        std::size_t i, n;
        yyjson_val* row;
        yyjson_arr_foreach(rows, i, n, row) {
            auto& person = out.emplace_back();
            person.id = require_string(row, incident ? "id" : "agent_id", "pedestrian");
            person.position = parse_vec3(yyjson_obj_get(row, "position_m"), person.id);
            person.yaw = require_finite_num(row, "yaw_rad", person.id);
            if (incident) {
                person.source_edge_id = require_string(row, "source_edge_id", person.id);
                continue;
            }
            const auto state = require_string(row, "physics_state", person.id);
            if (state != "moving" && state != "settled") throw std::runtime_error("Invalid pedestrian physics state");
            person.moving = state == "moving";
            if (auto* velocity = yyjson_obj_get(row, "velocity_mps")) person.velocity = parse_vec3(velocity, person.id);
            if (yyjson_obj_get(row, "pitch_rad")) person.pitch = require_finite_num(row, "pitch_rad", person.id);
            if (yyjson_obj_get(row, "roll_rad")) person.roll = require_finite_num(row, "roll_rad", person.id);
            if (yyjson_obj_get(row, "source_vehicle_id")) person.source_vehicle_id = require_string(row, "source_vehicle_id", person.id);
            if (auto* bounds = yyjson_obj_get(row, "body_bounds_m")) {
                const auto min = parse_vec3(yyjson_obj_get(bounds, "min"), person.id);
                const auto max = parse_vec3(yyjson_obj_get(bounds, "max"), person.id);
                for (int axis = 0; axis < 3; ++axis) {
                    if (min[axis] >= max[axis]) throw std::runtime_error("Invalid pedestrian body bounds");
                }
                person.bounds = std::array<Vec3, 2>{min, max};
            }
        }
    };
    read_pedestrians(yyjson_obj_get(root, "pedestrian_incident_arrivals"), true, actions.pedestrian_incidents);
    if (auto* rows = yyjson_obj_get(root, "emergency_signals"); rows && !yyjson_is_null(rows)) {
        if (!yyjson_is_arr(rows)) throw std::runtime_error("Expected emergency signals array");
        std::size_t i, n;
        yyjson_val* row;
        yyjson_arr_foreach(rows, i, n, row) {
            auto& signal = actions.emergency_signals.emplace_back();
            signal.agent_id = require_string(row, "agent_id", "emergency signal");
            const auto flag = [&](const char* key) {
                auto* value = yyjson_obj_get(row, key);
                if (!yyjson_is_bool(value)) throw std::runtime_error("Expected boolean emergency signal flag");
                return yyjson_get_bool(value);
            };
            signal.active = flag("active");
            signal.siren = flag("siren");
            signal.lights = flag("lights");
            if (!signal.active && (signal.siren || signal.lights)) throw std::runtime_error("Inactive emergency signal");
        }
    }
    if (yyjson_val* tt = yyjson_obj_get(root, "target_tick")) {
        if (!yyjson_is_null(tt)) {
            int64_t t_val = 0;
            if (!try_safe_int(tt, t_val)) {
                throw std::runtime_error("Expected safe integer target_tick");
            }
            actions.has_target_tick = true;
            actions.target_tick = t_val;
        }
    }
    if (scenario.synchronous_boundary && (!actions.has_target_tick || actions.target_tick != expected_tick)) {
        throw std::runtime_error("Expected synchronous boundary target_tick " + std::to_string(expected_tick));
    }

    if (yyjson_val* arr = yyjson_obj_get(root, "arrivals")) {
        if (!yyjson_is_null(arr)) {
            if (!yyjson_is_arr(arr)) throw std::runtime_error("Expected boundary arrivals array");
            std::size_t a_idx = 0, a_max = 0;
            yyjson_val* row = nullptr;
            yyjson_arr_foreach(arr, a_idx, a_max, row) {
                if (!yyjson_is_obj(row)) throw std::runtime_error("Expected arrival object");
                reject_if_nonempty(row, "parking");
                if (yyjson_val* lat = yyjson_obj_get(row, "entry_lateral_offset_m")) {
                    if (!yyjson_is_null(lat) && (!yyjson_is_num(lat) || yyjson_get_num(lat) != 0.0)) {
                        throw std::runtime_error("Unsupported entry_lateral_offset_m in Slice 4");
                    }
                }
                ExternalArrivalInput in;
                in.id = require_string(row, "id", "boundary arrival");
                in.type = require_string(row, "type", "boundary arrival " + in.id);
                if (auto* variant = yyjson_obj_get(row, "variant"); variant && !yyjson_is_null(variant)) {
                    in.variant = require_string(row, "variant", "boundary arrival " + in.id);
                }
                if (auto* stops = yyjson_obj_get(row,"transit_stop_ids"); stops && !yyjson_is_null(stops)) {
                    in.transit_stops = parse_id_array(stops,in.id);
                    if (in.transit_stops.empty()) throw std::runtime_error("Empty transit schedule: " + in.id);
                }
                if (auto* red = yyjson_obj_get(row,"red_entry"); red && !yyjson_is_null(red)) {
                    in.red_entry = RedEntry{require_string(red,"movement_id",in.id),require_safe_int(red,"tick",in.id),
                        require_safe_int(red,"until_tick",in.id)};
                }
                if (auto* role = yyjson_obj_get(row, "response_role"); role && !yyjson_is_null(role)) {
                    in.response_role = require_string(row, "response_role", in.id);
                }
                if (auto* to = yyjson_obj_get(row, "response_to"); to && !yyjson_is_null(to)) {
                    in.response_to = require_string(row, "response_to", in.id);
                }
                if (yyjson_val* tk = yyjson_obj_get(row, "tick")) {
                    if (!yyjson_is_null(tk)) {
                        in.has_tick = true;
                        in.tick = require_safe_int(row, "tick", "boundary arrival " + in.id);
                    }
                }
                if (yyjson_val* otk = yyjson_obj_get(row, "original_request_tick")) {
                    if (!yyjson_is_null(otk)) {
                        in.has_original_request_tick = true;
                        in.original_request_tick = require_safe_int(row, "original_request_tick", "boundary arrival " + in.id);
                    }
                }
                in.start_lane_id = require_string(row, "start_lane_id", "boundary arrival " + in.id);
                in.end_lane_id = require_string(row, "end_lane_id", "boundary arrival " + in.id);
                if (yyjson_val* rlanes = yyjson_obj_get(row, "route_lane_ids")) {
                    if (!yyjson_is_null(rlanes)) {
                        in.route_lane_ids = parse_id_array(rlanes, "boundary arrival " + in.id + " route_lane_ids");
                    }
                }
                in.desired_mps = require_finite_num(row, "desired_mps", "boundary arrival " + in.id);
                if (yyjson_val* efs = yyjson_obj_get(row, "entry_front_s_m")) {
                    if (!yyjson_is_null(efs)) {
                        in.has_entry_front = true;
                        in.entry_front_s_m = require_finite_num(row, "entry_front_s_m", "boundary arrival " + in.id);
                    }
                }
                if (scenario.synchronous_boundary && !in.has_entry_front) {
                    throw std::runtime_error("Expected boundary arrival entry_front_s_m for " + in.id);
                }
                if (yyjson_val* es = yyjson_obj_get(row, "entry_speed_mps")) {
                    if (!yyjson_is_null(es)) {
                        in.entry_speed_mps = require_finite_num(row, "entry_speed_mps", "boundary arrival " + in.id);
                    }
                }
                if (yyjson_val* lm = yyjson_obj_get(row, "length_m")) {
                    if (!yyjson_is_null(lm)) {
                        in.has_length = true;
                        in.length_m = require_finite_num(row, "length_m", "boundary arrival " + in.id);
                    }
                }
                if (yyjson_val* wm = yyjson_obj_get(row, "width_m")) {
                    if (!yyjson_is_null(wm)) {
                        in.has_width = true;
                        in.width_m = require_finite_num(row, "width_m", "boundary arrival " + in.id);
                    }
                }
                if (yyjson_val* hm = yyjson_obj_get(row, "height_m")) {
                    if (!yyjson_is_null(hm)) {
                        in.has_height = true;
                        in.height_m = require_finite_num(row, "height_m", "boundary arrival " + in.id);
                    }
                }
                if (yyjson_val* me = yyjson_obj_get(row, "missed_exit_end_lane_id")) {
                    if (!yyjson_is_null(me)) {
                        in.missed_exit_end_lane_id = require_string(row, "missed_exit_end_lane_id", "boundary arrival " + in.id);
                    }
                }
                actions.arrivals.push_back(std::move(in));
            }
        }
    }

    if (yyjson_val* rs = yyjson_obj_get(root, "receiving_slots")) {
        if (!yyjson_is_null(rs)) {
            actions.has_receiving_slots = true;
            actions.receiving_slots = require_safe_int(root, "receiving_slots", "actions");
        }
    }
    if (yyjson_val* rg = yyjson_obj_get(root, "receiving_groups")) {
        if (!yyjson_is_null(rg)) {
            if (!yyjson_is_arr(rg)) throw std::runtime_error("Expected receiving_groups array");
            actions.has_receiving_groups = true;
            std::size_t g_idx = 0, g_max = 0;
            yyjson_val* row = nullptr;
            yyjson_arr_foreach(rg, g_idx, g_max, row) {
                if (!yyjson_is_obj(row)) throw std::runtime_error("Invalid receiving group object");
                ReceivingGroupInput grp;
                grp.id = require_string(row, "id", "receiving_group");
                grp.slots = require_safe_int(row, "slots", "receiving_group " + grp.id);
                grp.agent_ids = parse_id_array(yyjson_obj_get(row, "agent_ids"), "receiving_group " + grp.id);
                actions.receiving_groups.push_back(std::move(grp));
            }
        }
    }

    if (yyjson_val* sigs = yyjson_obj_get(root, "signals")) {
        if (!yyjson_is_null(sigs)) {
            if (!yyjson_is_obj(sigs)) throw std::runtime_error("Expected signals object");
            std::size_t s_idx = 0, s_max = 0;
            yyjson_val* sk = nullptr, *sv = nullptr;
            yyjson_obj_foreach(sigs, s_idx, s_max, sk, sv) {
                std::string gid(yyjson_get_str(sk), yyjson_get_len(sk));
                if (!yyjson_is_str(sv)) throw std::runtime_error("Expected string signal state for " + gid);
                std::string state(yyjson_get_str(sv), yyjson_get_len(sv));
                actions.signals.emplace(std::move(gid), std::move(state));
            }
        }
    }

    if (yyjson_val* caps = yyjson_obj_get(root, "speed_caps")) {
        if (!yyjson_is_null(caps)) {
            if (!yyjson_is_arr(caps)) throw std::runtime_error("Expected speed_caps array");
            std::size_t c_idx = 0, c_max = 0;
            yyjson_val* row = nullptr;
            yyjson_arr_foreach(caps, c_idx, c_max, row) {
                if (!yyjson_is_obj(row) || yyjson_obj_size(row) != 2) {
                    throw std::runtime_error("Invalid or duplicate speed cap");
                }
                const std::string aid = require_string(row, "agent_id", "speed_cap");
                const double spd = require_finite_num(row, "max_speed_mps", "speed_cap " + aid);
                if (spd < 0.0 || !actions.speed_caps.emplace(aid, spd).second) {
                    throw std::runtime_error("Invalid or duplicate speed cap");
                }
            }
        }
    }

    if (yyjson_val* accs = yyjson_obj_get(root, "accelerations")) {
        if (!yyjson_is_null(accs)) {
            if (!yyjson_is_arr(accs)) throw std::runtime_error("Expected accelerations array");
            std::size_t a_idx = 0, a_max = 0;
            yyjson_val* row = nullptr;
            yyjson_arr_foreach(accs, a_idx, a_max, row) {
                if (!yyjson_is_obj(row)) throw std::runtime_error("Invalid acceleration entry");
                const std::string aid = require_string(row, "agent_id", "acceleration");
                const char* key = yyjson_obj_get(row, "acceleration_mps2") ? "acceleration_mps2" : "ax_mps2";
                const double acc = require_finite_num(row, key, "acceleration " + aid);
                if (!actions.accelerations.emplace(aid, acc).second) {
                    throw std::runtime_error("Duplicate acceleration control for " + aid);
                }
            }
        }
    }

    if (yyjson_val* tgts = yyjson_obj_get(root, "target_speeds")) {
        if (!yyjson_is_null(tgts)) {
            if (!yyjson_is_arr(tgts)) throw std::runtime_error("Expected target_speeds array");
            std::size_t t_idx = 0, t_max = 0;
            yyjson_val* row = nullptr;
            yyjson_arr_foreach(tgts, t_idx, t_max, row) {
                if (!yyjson_is_obj(row)) throw std::runtime_error("Invalid target_speed entry");
                const std::string aid = require_string(row, "agent_id", "target_speed");
                const char* key = yyjson_obj_get(row, "speed_mps") ? "speed_mps" : "target_speed_mps";
                const double spd = require_finite_num(row, key, "target_speed " + aid);
                if (spd < 0.0 || !actions.target_speeds.emplace(aid, spd).second) {
                    throw std::runtime_error("Invalid or duplicate target_speed for " + aid);
                }
            }
        }
    }

    if (auto* rows = yyjson_obj_get(root, "driven_controls"); rows && !yyjson_is_null(rows)) {
        if (!yyjson_is_arr(rows)) throw std::runtime_error("Expected driven_controls array");
        std::size_t idx = 0, max = 0;
        yyjson_val* row = nullptr;
        yyjson_arr_foreach(rows, idx, max, row) {
            if (!yyjson_is_obj(row) || yyjson_obj_size(row) != 4) {
                throw std::runtime_error("Invalid driven control entry");
            }
            const auto id = require_string(row, "agent_id", "driven_control");
            const auto value = [&](const char* key) { return require_finite_num(row, key, "driven_control " + id); };
            const DrivenControl control{value("steer_rad"), value("throttle"), value("brake")};
            if (!actions.driven_controls.emplace(id, control).second) {
                throw std::runtime_error("Duplicate driven control for " + id);
            }
        }
    }

    if (auto* rows = yyjson_obj_get(root, "lateral_targets"); rows && !yyjson_is_null(rows)) {
        if (!yyjson_is_arr(rows)) throw std::runtime_error("Expected lateral_targets array");
        std::size_t idx = 0, max = 0;
        yyjson_val* row = nullptr;
        yyjson_arr_foreach(rows, idx, max, row) {
            if (!yyjson_is_obj(row) || yyjson_obj_size(row) != 2) {
                throw std::runtime_error("Invalid lateral target entry");
            }
            const auto id = require_string(row, "agent_id", "lateral_target");
            const auto offset = require_finite_num(row, "offset_m", "lateral_target " + id);
            if (!actions.lateral_targets.emplace(id, offset).second) {
                throw std::runtime_error("Duplicate lateral target for " + id);
            }
        }
    }

    if (yyjson_val* lcrs = yyjson_obj_get(root, "lane_change_requests")) {
        if (!yyjson_is_null(lcrs)) {
            if (!yyjson_is_arr(lcrs)) throw std::runtime_error("Expected lane_change_requests array");
            std::size_t l_idx = 0, l_max = 0;
            yyjson_val* row = nullptr;
            yyjson_arr_foreach(lcrs, l_idx, l_max, row) {
                if (!yyjson_is_obj(row) || yyjson_obj_size(row) != 2) {
                    throw std::runtime_error("Invalid or duplicate lane-change request");
                }
                const std::string aid = require_string(row, "agent_id", "lane_change_request");
                const std::string zid = require_string(row, "zone_id", "lane_change_request " + aid);
                if (!actions.lane_change_requests.emplace(aid, zid).second) {
                    throw std::runtime_error("Invalid or duplicate lane-change request");
                }
            }
        }
    }

    if (yyjson_val* phys = yyjson_obj_get(root, "physics")) {
        if (!yyjson_is_null(phys)) {
            if (!yyjson_is_obj(phys)) throw std::runtime_error("Invalid external physics input");
            actions.physics.present = true;
            static const std::unordered_set<std::string> kPhysFields = {
                "moving", "disabled", "cleared", "contacts", "sustained_contacts", "contact_time_basis",
                "objects", "cleared_objects", "returned",
                "surface_patches", "cleared_surface_patches", "road_incidents", "cleared_road_incidents",
                "pedestrians", "cleared_pedestrians", "returned_pedestrians", "vehicle_faults"
            };
            std::size_t p_idx = 0, p_max = 0;
            yyjson_val* pk = nullptr, *pv = nullptr;
            yyjson_obj_foreach(phys, p_idx, p_max, pk, pv) {
                std::string ks(yyjson_get_str(pk), yyjson_get_len(pk));
                if (kPhysFields.count(ks) == 0) {
                    throw std::runtime_error("Invalid external physics input");
                }
            }
            if (auto* rows = yyjson_obj_get(phys,"surface_patches"); rows && !yyjson_is_null(rows)) {
                if (!yyjson_is_arr(rows)) throw std::runtime_error("Expected surface patches array");
                std::size_t i,n;
                yyjson_val* row;
                yyjson_arr_foreach(rows,i,n,row) {
                    SurfacePatch patch{require_string(row,"id","surface patch"),require_string(row,"kind","surface patch"),
                        parse_vec3(yyjson_obj_get(row,"min_m"),"surface patch"),
                        parse_vec3(yyjson_obj_get(row,"max_m"),"surface patch"),
                        require_finite_num(row,"grip_scale","surface patch")};
                    if (patch.grip <= 0 || patch.grip > 1) throw std::runtime_error("Invalid surface patch grip");
                    for (int axis = 0; axis < 3; ++axis) if (patch.min[axis] >= patch.max[axis]) {
                        throw std::runtime_error("Invalid surface patch bounds");
                    }
                    actions.physics.surface_patches.push_back(std::move(patch));
                }
            }
            if (auto* rows = yyjson_obj_get(phys,"cleared_surface_patches"); rows && !yyjson_is_null(rows)) {
                actions.physics.cleared_surface_patches = parse_id_array(rows,"cleared_surface_patches");
            }
            if (auto* rows = yyjson_obj_get(phys, "road_incidents"); rows && !yyjson_is_null(rows)) {
                if (!yyjson_is_arr(rows)) throw std::runtime_error("Expected physics.road_incidents array");
                std::size_t index, count;
                yyjson_val* row = nullptr;
                yyjson_arr_foreach(rows, index, count, row) {
                    RoadIncident incident;
                    incident.id = require_string(row, "id", "road incident");
                    incident.kind = require_string(row, "kind", incident.id);
                    incident.lanes = parse_id_array(yyjson_obj_get(row, "lane_ids"), incident.id + " lane_ids");
                    if (yyjson_obj_get(row, "effect")) incident.effect = require_string(row, "effect", incident.id);
                    if (incident.effect == "restricted") incident.speed_limit = require_finite_num(row, "speed_limit_mps", incident.id);
                    if (auto* ranges = yyjson_obj_get(row, "lane_ranges")) {
                        if (!yyjson_is_arr(ranges)) throw std::runtime_error("Expected road incident lane_ranges array");
                        std::size_t ri, rn;
                        yyjson_val* range = nullptr;
                        yyjson_arr_foreach(ranges, ri, rn, range) {
                            incident.ranges.push_back({require_string(range, "lane_id", incident.id),
                                require_finite_num(range, "from_s_m", incident.id), require_finite_num(range, "to_s_m", incident.id)});
                        }
                    }
                    actions.physics.road_incidents.push_back(std::move(incident));
                }
            }
            if (auto* rows = yyjson_obj_get(phys, "cleared_road_incidents"); rows && !yyjson_is_null(rows)) {
                actions.physics.cleared_road_incidents = parse_id_array(rows, "physics.cleared_road_incidents");
            }
            read_pedestrians(yyjson_obj_get(phys, "pedestrians"), false, actions.physics.pedestrians);
            if (auto* cleared = yyjson_obj_get(phys, "cleared_pedestrians"); cleared && !yyjson_is_null(cleared)) {
                actions.physics.cleared_pedestrians = parse_id_array(cleared, "physics.cleared_pedestrians");
            }
            reject_if_nonempty(phys, "returned_pedestrians");
            if (auto* rows = yyjson_obj_get(phys, "vehicle_faults"); rows && !yyjson_is_null(rows)) {
                if (!yyjson_is_arr(rows)) throw std::runtime_error("Expected recorded vehicle faults array");
                std::size_t i,n;
                yyjson_val* row;
                yyjson_arr_foreach(rows,i,n,row) {
                    RecordedVehicleFault fault;
                    fault.agent = require_string(row,"agent_id","recorded vehicle fault");
                    fault.id = require_string(row,"fault_id",fault.agent);
                    fault.component = require_string(row,"component_id",fault.id);
                    fault.kind = require_string(row,"kind",fault.id);
                    fault.source = require_string(row,"source",fault.id);
                    if (auto* sources = yyjson_obj_get(row,"sources")) fault.sources = parse_id_array(sources,fault.id);
                    fault.fault_time = require_safe_int(row,"fault_time_ns",fault.id);
                    fault.onset = require_safe_int(row,"onset_ns",fault.id);
                    fault.detected = require_safe_int(row,"detected_time_ns",fault.id);
                    if (fault.fault_time < 0 || fault.onset < 0 || fault.detected < fault.fault_time) {
                        throw std::runtime_error("Invalid recorded fault time: " + fault.id);
                    }
                    actions.physics.recorded_faults.push_back(std::move(fault));
                }
            }

            if (yyjson_val* basis = yyjson_obj_get(phys, "contact_time_basis")) {
                if (!yyjson_is_null(basis)) {
                    actions.physics.contact_time_basis = require_string(phys, "contact_time_basis", "physics");
                }
            }
            if (yyjson_val* mov = yyjson_obj_get(phys, "moving")) {
                if (!yyjson_is_null(mov)) {
                    if (!yyjson_is_arr(mov)) throw std::runtime_error("Expected physics.moving array");
                    std::size_t m_idx = 0, m_max = 0;
                    yyjson_val* row = nullptr;
                    yyjson_arr_foreach(mov, m_idx, m_max, row) {
                        actions.physics.moving.push_back(parse_physics_pose(row, true));
                    }
                }
            }
            if (yyjson_val* dis = yyjson_obj_get(phys, "disabled")) {
                if (!yyjson_is_null(dis)) {
                    if (!yyjson_is_arr(dis)) throw std::runtime_error("Expected physics.disabled array");
                    std::size_t d_idx = 0, d_max = 0;
                    yyjson_val* row = nullptr;
                    yyjson_arr_foreach(dis, d_idx, d_max, row) {
                        actions.physics.disabled.push_back(parse_physics_pose(row, false));
                    }
                }
            }
            if (yyjson_val* clr = yyjson_obj_get(phys, "cleared")) {
                if (!yyjson_is_null(clr)) actions.physics.cleared = parse_id_array(clr, "physics.cleared");
            }
            if (yyjson_val* clro = yyjson_obj_get(phys, "cleared_objects")) {
                if (!yyjson_is_null(clro)) actions.physics.cleared_objects = parse_id_array(clro, "physics.cleared_objects");
            }
            if (yyjson_val* ret = yyjson_obj_get(phys, "returned")) {
                if (!yyjson_is_null(ret)) {
                    if (!yyjson_is_arr(ret)) throw std::runtime_error("Expected physics.returned array");
                    std::size_t r_idx = 0, r_max = 0;
                    yyjson_val* row = nullptr;
                    yyjson_arr_foreach(ret, r_idx, r_max, row) {
                        if (!yyjson_is_obj(row) || yyjson_obj_size(row) != 3) {
                            throw std::runtime_error("Invalid or conflicting physics return");
                        }
                        ExternalPhysicsReturnInput r;
                        r.agent_id = require_string(row, "agent_id", "physics.returned");
                        r.lane_id = require_string(row, "lane_id", "physics.returned " + r.agent_id);
                        r.s_m = require_finite_num(row, "s_m", "physics.returned " + r.agent_id);
                        if (r.s_m < 0.0) throw std::runtime_error("Invalid physics.returned s_m");
                        actions.physics.returned.push_back(std::move(r));
                    }
                }
            }
            if (yyjson_val* objs = yyjson_obj_get(phys, "objects")) {
                if (!yyjson_is_null(objs)) {
                    if (!yyjson_is_arr(objs)) throw std::runtime_error("Expected physics.objects array");
                    std::size_t o_idx = 0, o_max = 0;
                    yyjson_val* row = nullptr;
                    yyjson_arr_foreach(objs, o_idx, o_max, row) {
                        if (!yyjson_is_obj(row)) throw std::runtime_error("Invalid physics object entry");
                        ExternalPhysicsObjectInput o;
                        o.id = require_string(row, "id", "physics.objects");
                        o.kind = require_string(row, "kind", "physics.objects " + o.id);
                        o.physics_state = require_string(row, "physics_state", "physics.objects " + o.id);
                        o.position_m = parse_vec3(yyjson_obj_get(row, "position_m"), "physics.objects " + o.id);
                        if (yyjson_val* vel = yyjson_obj_get(row, "velocity_mps")) {
                            if (!yyjson_is_null(vel)) o.velocity_mps = parse_vec3(vel, "physics.objects " + o.id);
                        }
                        o.yaw_rad = require_finite_num(row, "yaw_rad", "physics.objects " + o.id);
                        if (yyjson_val* pr = yyjson_obj_get(row, "pitch_rad")) {
                            if (!yyjson_is_null(pr)) o.pitch_rad = require_finite_num(row, "pitch_rad", o.id);
                        }
                        if (yyjson_val* rr = yyjson_obj_get(row, "roll_rad")) {
                            if (!yyjson_is_null(rr)) o.roll_rad = require_finite_num(row, "roll_rad", o.id);
                        }
                        o.length_m = require_finite_num(row, "length_m", "physics.objects " + o.id);
                        o.width_m = require_finite_num(row, "width_m", "physics.objects " + o.id);
                        o.height_m = require_finite_num(row, "height_m", "physics.objects " + o.id);
                        if (yyjson_val* ms = yyjson_obj_get(row, "mass_kg")) {
                            if (!yyjson_is_null(ms)) {
                                o.has_mass = true;
                                o.mass_kg = require_finite_num(row, "mass_kg", o.id);
                            }
                        }
                        if (yyjson_val* sa = yyjson_obj_get(row, "source_agent_id")) {
                            if (!yyjson_is_null(sa)) o.source_agent_id = require_string(row, "source_agent_id", o.id);
                        }
                        if (yyjson_val* sc = yyjson_obj_get(row, "source_component_id")) {
                            if (!yyjson_is_null(sc)) o.source_component_id = require_string(row, "source_component_id", o.id);
                        }
                        actions.physics.objects.push_back(std::move(o));
                    }
                }
            }
            if (yyjson_val* cons = yyjson_obj_get(phys, "contacts")) {
                if (!yyjson_is_null(cons)) {
                    if (!yyjson_is_arr(cons)) throw std::runtime_error("Expected physics.contacts array");
                    std::size_t c_idx = 0, c_max = 0;
                    yyjson_val* row = nullptr;
                    yyjson_arr_foreach(cons, c_idx, c_max, row) {
                        if (!yyjson_is_obj(row)) throw std::runtime_error("Invalid physics contact entry");
                        ExternalPhysicsContactInput c;
                        auto ids = parse_id_array(yyjson_obj_get(row, "agent_ids"), "physics.contacts");
                        if (ids.size() != 2) throw std::runtime_error("physics.contacts agent_ids must have 2 elements");
                        c.agent_ids = {ids[0], ids[1]};
                        c.position_m = parse_vec3(yyjson_obj_get(row, "position_m"), "physics.contacts");
                        c.contact_time_ns = require_safe_int(row, "contact_time_ns", "physics.contacts");
                        c.kind = require_string(row, "kind", "physics.contacts");
                        c.relative_speed_mps = require_finite_num(row, "relative_speed_mps", "physics.contacts");
                        if (yyjson_val* nrm = yyjson_obj_get(row, "normal_xy")) {
                            if (!yyjson_is_null(nrm)) {
                                if (!yyjson_is_arr(nrm) || yyjson_arr_size(nrm) != 2 ||
                                    !yyjson_is_num(yyjson_arr_get(nrm, 0)) || !yyjson_is_num(yyjson_arr_get(nrm, 1))) {
                                    throw std::runtime_error("Invalid physics.contacts normal_xy");
                                }
                                c.has_normal = true;
                                c.normal_xy = {yyjson_get_num(yyjson_arr_get(nrm, 0)), yyjson_get_num(yyjson_arr_get(nrm, 1))};
                            }
                        }
                        if (yyjson_val* sev = yyjson_obj_get(row, "severity")) {
                            if (!yyjson_is_null(sev)) c.severity = require_string(row, "severity", "physics.contacts");
                        }
                        if (yyjson_val* cs = yyjson_obj_get(row, "closing_speed_mps")) {
                            if (!yyjson_is_null(cs)) { c.has_closing_speed = true; c.closing_speed_mps = require_finite_num(row, "closing_speed_mps", "physics.contacts"); }
                        }
                        if (yyjson_val* ni = yyjson_obj_get(row, "normal_impulse_ns")) {
                            if (!yyjson_is_null(ni)) { c.has_normal_impulse = true; c.normal_impulse_ns = require_finite_num(row, "normal_impulse_ns", "physics.contacts"); }
                        }
                        if (yyjson_val* ti = yyjson_obj_get(row, "tangent_impulse_ns")) {
                            if (!yyjson_is_null(ti)) { c.has_tangent_impulse = true; c.tangent_impulse_ns = require_finite_num(row, "tangent_impulse_ns", "physics.contacts"); }
                        }
                        if (yyjson_val* de = yyjson_obj_get(row, "dissipated_energy_j")) {
                            if (!yyjson_is_null(de)) { c.has_dissipated_energy = true; c.dissipated_energy_j = require_finite_num(row, "dissipated_energy_j", "physics.contacts"); }
                        }
                        if (yyjson_val* dmg = yyjson_obj_get(row, "damage")) {
                            if (!yyjson_is_null(dmg)) {
                                if (!yyjson_is_arr(dmg) || yyjson_arr_size(dmg) != 2) {
                                    throw std::runtime_error("Invalid physics.contacts damage");
                                }
                                c.has_damage = true;
                                for (std::size_t di = 0; di < 2; ++di) {
                                    yyjson_val* part = yyjson_arr_get(dmg, di);
                                    if (yyjson_is_null(part)) continue;
                                    if (!yyjson_is_obj(part)) throw std::runtime_error("Invalid physics.contacts damage part");
                                    auto& cd = c.damage[di];
                                    cd.present = true;
                                    cd.zone = require_string(part, "zone", "physics.contacts.damage");
                                    cd.crush_m = require_finite_num(part, "crush_m", "physics.contacts.damage");
                                    cd.energy_j = require_finite_num(part, "energy_j", "physics.contacts.damage");
                                    cd.delta_v_mps = require_finite_num(part, "delta_v_mps", "physics.contacts.damage");
                                    yyjson_val* dis_v = yyjson_obj_get(part, "disabled");
                                    if (!yyjson_is_bool(dis_v)) throw std::runtime_error("Invalid physics.contacts.damage.disabled");
                                    cd.disabled = yyjson_get_bool(dis_v);
                                    if (yyjson_val* nd = yyjson_obj_get(part, "newly_disabled")) {
                                        if (yyjson_is_bool(nd)) {
                                            cd.has_newly_disabled = true;
                                            cd.newly_disabled = yyjson_get_bool(nd);
                                        }
                                    }
                                }
                            }
                        }
                        actions.physics.contacts.push_back(std::move(c));
                    }
                }
            }
        }
    }
    return actions;
}

void write_mut_doc_line(yyjson_mut_doc* doc, std::FILE* out) {
    std::size_t len = 0;
    yyjson_write_err err{};
    char* json = yyjson_mut_write_opts(doc, YYJSON_WRITE_NEWLINE_AT_END, nullptr, &len, &err);
    if (!json) {
        throw std::runtime_error(std::string("JSON serialization failed: ") + (err.msg ? err.msg : "unknown error"));
    }
    const std::size_t written = std::fwrite(json, 1, len, out);
    std::free(json);
    if (written != len) {
        throw std::runtime_error("Failed writing JSONL output to stdout");
    }
}

void add_vec3(yyjson_mut_doc* doc, yyjson_mut_val* parent, const char* key, const Vec3& v) {
    yyjson_mut_val* arr = yyjson_mut_obj_add_arr(doc, parent, key);
    yyjson_mut_arr_add_real(doc, arr, clean_zero(v[0]));
    yyjson_mut_arr_add_real(doc, arr, clean_zero(v[1]));
    yyjson_mut_arr_add_real(doc, arr, clean_zero(v[2]));
}

void add_string_array(yyjson_mut_doc* doc, yyjson_mut_val* parent, const char* key, const std::vector<std::string>& items) {
    yyjson_mut_val* arr = yyjson_mut_obj_add_arr(doc, parent, key);
    for (const auto& s : items) {
        yyjson_mut_arr_add_strcpy(doc, arr, s.c_str());
    }
}

void add_location(yyjson_mut_doc* doc, yyjson_mut_val* obj, const SegmentLocation& loc) {
    if (loc.kind == SegmentLocation::Kind::Lane) {
        yyjson_mut_obj_add_strcpy(doc, obj, "lane_id", loc.lane_id.c_str());
    } else if (loc.kind == SegmentLocation::Kind::Movement) {
        yyjson_mut_obj_add_strcpy(doc, obj, "movement_id", loc.movement_id.c_str());
    } else {
        yyjson_mut_obj_add_strcpy(doc, obj, "from_lane_id", loc.from_lane_id.c_str());
        yyjson_mut_obj_add_strcpy(doc, obj, "to_lane_id", loc.to_lane_id.c_str());
    }
}

void add_road_incident(yyjson_mut_doc* doc, yyjson_mut_val* item, const RoadIncident& incident, bool event, bool cleared = false) {
    yyjson_mut_obj_add_strcpy(doc, item, event ? "incident_id" : "id", incident.id.c_str());
    yyjson_mut_obj_add_strcpy(doc, item, "kind", incident.kind.c_str());
    add_string_array(doc, item, "lane_ids", incident.lanes);
    if (!cleared) {
        yyjson_mut_obj_add_strcpy(doc, item, "effect", incident.effect.c_str());
        if (incident.speed_limit > 0) yyjson_mut_obj_add_real(doc, item, "speed_limit_mps", incident.speed_limit);
    }
    if (!incident.ranges.empty()) {
        auto* ranges = yyjson_mut_obj_add_arr(doc, item, "lane_ranges");
        for (const auto& range : incident.ranges) {
            auto* r = yyjson_mut_arr_add_obj(doc, ranges);
            yyjson_mut_obj_add_strcpy(doc, r, "lane_id", range.lane.c_str());
            yyjson_mut_obj_add_real(doc, r, "from_s_m", range.from);
            yyjson_mut_obj_add_real(doc, r, "to_s_m", range.until);
        }
    }
}


void add_emergency_signal(yyjson_mut_doc* doc, yyjson_mut_val* row, const EmergencySignal& signal) {
    yyjson_mut_obj_add_strcpy(doc, row, "agent_id", signal.agent_id.c_str());
    yyjson_mut_obj_add_bool(doc, row, "active", signal.active);
    yyjson_mut_obj_add_bool(doc, row, "siren", signal.siren);
    yyjson_mut_obj_add_bool(doc, row, "lights", signal.lights);
}

void add_surface_patch(yyjson_mut_doc* doc, yyjson_mut_val* row, const SurfacePatch& patch) {
    yyjson_mut_obj_add_strcpy(doc,row,"id",patch.id.c_str());
    yyjson_mut_obj_add_strcpy(doc,row,"kind",patch.kind.c_str());
    add_vec3(doc,row,"min_m",patch.min);
    add_vec3(doc,row,"max_m",patch.max);
    yyjson_mut_obj_add_real(doc,row,"grip_scale",patch.grip);
}

void add_failure(yyjson_mut_doc* doc, yyjson_mut_val* row, const VehicleFailure& failure) {
    yyjson_mut_obj_add_strcpy(doc,row,"state",failure.state.c_str());
    yyjson_mut_obj_add_real(doc,row,"max_speed_mps",failure.cap);
    if (!failure.pullover.empty()) yyjson_mut_obj_add_strcpy(doc,row,"pullover_id",failure.pullover.c_str());
    if (!failure.refuge.empty()) yyjson_mut_obj_add_strcpy(doc,row,"refuge_lane_id",failure.refuge.c_str());
}

void add_signal_fault(yyjson_mut_doc* doc, yyjson_mut_val* row, const SignalFault& fault, bool cleared) {
    yyjson_mut_obj_add_strcpy(doc,row,"fault_id",fault.id.c_str());
    yyjson_mut_obj_add_strcpy(doc,row,"signal_group_id",fault.group.c_str());
    yyjson_mut_obj_add_strcpy(doc,row,"kind",fault.kind.c_str());
    if (!cleared) {
        yyjson_mut_obj_add_sint(doc,row,"tick",fault.from);
        yyjson_mut_obj_add_sint(doc,row,"until_tick",fault.until);
        yyjson_mut_obj_add_strcpy(doc,row,"displayed_state",fault.state.c_str());
    }
}

void add_emergency_phase(yyjson_mut_doc* doc, yyjson_mut_val* row, const EmergencySignalPhase& phase) {
    yyjson_mut_obj_add_strcpy(doc,row,"controller_id",phase.id.c_str());
    if (!phase.agent.empty()) yyjson_mut_obj_add_strcpy(doc,row,"agent_id",phase.agent.c_str());
    if (!phase.movement.empty()) yyjson_mut_obj_add_strcpy(doc,row,"movement_id",phase.movement.c_str());
    if (!phase.group.empty()) yyjson_mut_obj_add_strcpy(doc,row,"signal_group_id",phase.group.c_str());
    yyjson_mut_obj_add_strcpy(doc,row,"phase",phase.phase.c_str());
    yyjson_mut_obj_add_sint(doc,row,"phase_started_tick",phase.started);
    if (!phase.displays.empty()) {
        auto* commands = yyjson_mut_obj_add_obj(doc,row,"command_overrides");
        for (const auto& [group,state] : phase.displays) yyjson_mut_obj_add_strcpy(doc,commands,group.c_str(),state.c_str());
    }
}

void add_signal_fallback(yyjson_mut_doc* doc, yyjson_mut_val* row, const std::string& id,
    const std::string& phase, const std::map<std::string,std::string>& displays) {
    yyjson_mut_obj_add_strcpy(doc,row,"fail_safe_id",id.c_str());
    yyjson_mut_obj_add_strcpy(doc,row,"phase",phase.c_str());
    if (!displays.empty()) {
        auto* map = yyjson_mut_obj_add_obj(doc,row,"display_overrides");
        for (const auto& [group,state] : displays) yyjson_mut_obj_add_strcpy(doc,map,group.c_str(),state.c_str());
    }
}

void add_perception(yyjson_mut_doc* doc, yyjson_mut_val* root, const Observation& obs) {
    if (obs.has_range_measurements) {
        auto* rows = yyjson_mut_obj_add_arr(doc,root,"range_measurements");
        for (const auto& scan : obs.range_measurements) {
            auto* row = yyjson_mut_arr_add_obj(doc,rows);
            yyjson_mut_obj_add_strcpy(doc,row,"sensor_id",scan.id.c_str());
            yyjson_mut_obj_add_str(doc,row,"type",scan.lidar ? "lidar" : "radar");
            yyjson_mut_obj_add_sint(doc,row,"tick",scan.tick);
            yyjson_mut_obj_add_sint(doc,row,"time_ns",scan.time_ns);
            if (scan.available_tick) {
                yyjson_mut_obj_add_sint(doc,row,"available_tick",*scan.available_tick);
                yyjson_mut_obj_add_sint(doc,row,"available_time_ns",obs.time_ns);
            }
            if (!scan.status.empty()) yyjson_mut_obj_add_strcpy(doc,row,"status",scan.status.c_str());
            if (!scan.mount.empty()) yyjson_mut_obj_add_strcpy(doc,row,"mount_agent_id",scan.mount.c_str());
            if (!scan.component.empty()) yyjson_mut_obj_add_strcpy(doc,row,"component_id",scan.component.c_str());
            if (scan.report_pose) {
                auto* pose = yyjson_mut_obj_add_obj(doc,row,"pose");
                add_vec3(doc,pose,"position_m",scan.origin);
                auto* basis = yyjson_mut_obj_add_arr(doc,pose,"basis_enu");
                for (const auto& axis : scan.basis) {
                    auto* vec = yyjson_mut_arr_add_arr(doc,basis);
                    for (double value : axis) yyjson_mut_arr_add_real(doc,vec,clean_zero(value));
                }
            }
            auto* echoes = yyjson_mut_obj_add_arr(doc,row,scan.lidar ? "points" : "detections");
            for (const auto& echo : scan.returns) {
                auto* hit = yyjson_mut_arr_add_obj(doc,echoes);
                yyjson_mut_obj_add_real(doc,hit,"range_m",echo.range);
                if (scan.lidar) {
                    yyjson_mut_obj_add_uint(doc,hit,"beam_index",echo.beam);
                    add_vec3(doc,hit,"position_m",echo.local);
                    yyjson_mut_obj_add_real(doc,hit,"intensity",echo.intensity);
                } else {
                    yyjson_mut_obj_add_real(doc,hit,"azimuth_rad",clean_zero(echo.azimuth));
                    yyjson_mut_obj_add_real(doc,hit,"elevation_rad",clean_zero(echo.elevation));
                    yyjson_mut_obj_add_real(doc,hit,"radial_speed_mps",clean_zero(echo.speed));
                    if (echo.rain_loss) {
                        yyjson_mut_obj_add_real(doc,hit,"rain_attenuation_db",*echo.rain_loss);
                        yyjson_mut_obj_add_real(doc,hit,"detection_margin_db",echo.margin);
                    }
                }
                if (!echo.kind.empty()) yyjson_mut_obj_add_strcpy(doc,hit,"return_kind",echo.kind.c_str());
            }
        }
    }
    if (obs.has_driver_visibility) {
        auto* rows = yyjson_mut_obj_add_arr(doc,root,"driver_visibility");
        for (const auto& sample : obs.driver_visibility) {
            auto* row = yyjson_mut_arr_add_obj(doc,rows);
            yyjson_mut_obj_add_strcpy(doc,row,"agent_id",sample.agent.c_str());
            yyjson_mut_obj_add_strcpy(doc,row,"observer_id",sample.observer.c_str());
            yyjson_mut_obj_add_sint(doc,row,"tick",obs.tick);
            yyjson_mut_obj_add_sint(doc,row,"time_ns",obs.time_ns);
            yyjson_mut_obj_add_str(doc,row,"status",sample.available ? "ok" : "observer_unavailable");
            if (sample.available) add_vec3(doc,row,"eye_position_m",sample.eye);
            auto* targets = yyjson_mut_obj_add_arr(doc,row,"targets");
            for (const auto& t : sample.targets) {
                auto* target = yyjson_mut_arr_add_obj(doc,targets);
                yyjson_mut_obj_add_strcpy(doc,target,"target_id",t.id.c_str());
                yyjson_mut_obj_add_strcpy(doc,target,"status",t.status.c_str());
                if (t.status == "target_unavailable") continue;
                yyjson_mut_obj_add_sint(doc,target,"clear_rays",t.clear);
                yyjson_mut_obj_add_sint(doc,target,"visible_rays",t.visible);
                add_string_array(doc,target,"blocker_ids",t.blockers);
            }
        }
    }
    if (obs.has_driver_responses) {
        auto* rows = yyjson_mut_obj_add_arr(doc,root,"driver_responses");
        for (const auto& sample : obs.driver_responses) {
            auto* row = yyjson_mut_arr_add_obj(doc,rows);
            yyjson_mut_obj_add_strcpy(doc,row,"agent_id",sample.agent.c_str());
            yyjson_mut_obj_add_strcpy(doc,row,"observer_id",sample.observer.c_str());
            yyjson_mut_obj_add_strcpy(doc,row,"target_id",sample.target.c_str());
            yyjson_mut_obj_add_sint(doc,row,"noticed_tick",sample.noticed);
            yyjson_mut_obj_add_str(doc,row,"status",sample.started < 0 ? "reaction_delay" : "responding");
            if (sample.started >= 0) {
                yyjson_mut_obj_add_sint(doc,row,"response_decision_tick",sample.started);
                yyjson_mut_obj_add_real(doc,row,"max_speed_mps",sample.cap);
            }
        }
    }
}

class SignalKeyframes {
public:
    bool delta_at(int64_t tick, bool has_signals) {
        const int64_t bucket = tick / kSignalKeyframeTicks;
        const bool delta = has_signals && bucket == previous_bucket_;
        previous_bucket_ = bucket;
        return delta;
    }

private:
    int64_t previous_bucket_ = -1;
};

class SignalFields {
public:
    SignalFields(yyjson_mut_doc* doc, yyjson_mut_val* observation, bool delta)
        : doc_(doc), observation_(observation) {
        if (delta) yyjson_mut_obj_add_bool(doc_, observation_, "signals_delta", true);
        else signals_ = yyjson_mut_obj_add_obj(doc_, observation_, "signals");
    }

    void add(const std::string& id, yyjson_mut_val* value) {
        if (!signals_) signals_ = yyjson_mut_obj_add_obj(doc_, observation_, "signals");
        yyjson_mut_obj_add(signals_, yyjson_mut_strcpy(doc_, id.c_str()), value);
    }

private:
    yyjson_mut_doc* doc_;
    yyjson_mut_val* observation_;
    yyjson_mut_val* signals_ = nullptr;
};

bool retain_frame(int64_t tick, int64_t stride, bool done, bool has_events) {
    return done || has_events || tick % stride == 0;
}

yyjson_mut_val* build_observation(yyjson_mut_doc* doc, const Observation& obs,
                                  const std::vector<SignalStateSnapshot>* previous_signals) {
    yyjson_mut_val* root = yyjson_mut_obj(doc);
    yyjson_mut_obj_add_sint(doc, root, "tick", obs.tick);
    yyjson_mut_obj_add_sint(doc, root, "time_ns", obs.time_ns);
    if (!obs.road_incidents.empty()) {
        auto* rows = yyjson_mut_obj_add_arr(doc, root, "road_incidents");
        for (const auto& incident : obs.road_incidents) add_road_incident(doc, yyjson_mut_arr_add_obj(doc, rows), incident, false);
    }
    if (obs.has_weather) {
        auto* weather = yyjson_mut_obj_add_obj(doc, root, "weather");
        auto* volumes = yyjson_mut_obj_add_arr(doc, weather, "volumes");
        for (const auto& volume : obs.weather) {
            auto* item = yyjson_mut_arr_add_obj(doc, volumes);
            yyjson_mut_obj_add_strcpy(doc, item, "id", volume.id.c_str());
            add_vec3(doc, item, "min_m", volume.min);
            add_vec3(doc, item, "max_m", volume.max);
            yyjson_mut_obj_add_sint(doc, item, "tick", volume.tick);
            yyjson_mut_obj_add_sint(doc, item, "until_tick", volume.until_tick);
            yyjson_mut_obj_add_real(doc, item, "optical_extinction_per_m", volume.extinction);
            yyjson_mut_obj_add_real(doc, item, "grip_scale", volume.grip);
            yyjson_mut_obj_add_real(doc, item, "rain_mm_h", volume.rain);
            if (volume.shelter) yyjson_mut_obj_add_bool(doc, item, "shelter_from_ambient", true);
            if (volume.floor) {
                auto* floor = yyjson_mut_obj_add_arr(doc, item, "floor_triangle_m");
                for (const auto& point : *volume.floor) {
                    auto* xyz = yyjson_mut_arr_add_arr(doc, floor);
                    for (const double axis : point) yyjson_mut_arr_add_real(doc, xyz, axis);
                }
                yyjson_mut_obj_add_real(doc, item, "height_m", volume.height);
            }
        }
        if (!obs.ambient_weather.empty()) {
            auto* ambient = yyjson_mut_obj_add_obj(doc, weather, "ambient");
            for (const auto& [key, value] : obs.ambient_weather) {
                if (const auto* label = std::get_if<std::string>(&value)) {
                    yyjson_mut_obj_add_strcpy(doc, ambient, key.c_str(), label->c_str());
                } else {
                    yyjson_mut_obj_add_real(doc, ambient, key.c_str(), std::get<double>(value));
                }
            }
        }
    }
    SignalFields signals(doc, root, previous_signals != nullptr);
    const auto signal_value = [](const SignalStateSnapshot& state) {
        return std::tie(state.state, state.has_interval, state.tick, state.until_tick, state.source,
            state.fault_id, state.fail_safe_id, state.commanded);
    };
    // Native simulation worlds emit a fixed list of signal groups in map order.
    for (std::size_t i = 0; i < obs.signals.size(); ++i) {
        const auto& s = obs.signals[i];
        if (previous_signals && signal_value(s) == signal_value((*previous_signals)[i])) continue;
        yyjson_mut_val* val = yyjson_mut_obj(doc);
        if (s.has_interval) {
            yyjson_mut_obj_add_strcpy(doc, val, "signal_group_id", s.signal_group_id.c_str());
            yyjson_mut_obj_add_strcpy(doc, val, "state", s.state.c_str());
            yyjson_mut_obj_add_sint(doc, val, "tick", s.tick);
            yyjson_mut_obj_add_sint(doc, val, "until_tick", s.until_tick);
            yyjson_mut_obj_add_strcpy(doc, val, "source", s.source.c_str());
        } else {
            yyjson_mut_obj_add_strcpy(doc, val, "state", s.state.c_str());
            yyjson_mut_obj_add_null(doc, val, "source");
        }
        if (!s.fault_id.empty()) yyjson_mut_obj_add_strcpy(doc,val,"fault_id",s.fault_id.c_str());
        if (!s.fail_safe_id.empty()) yyjson_mut_obj_add_strcpy(doc,val,"fail_safe_id",s.fail_safe_id.c_str());
        if (!s.commanded.empty()) yyjson_mut_obj_add_strcpy(doc,val,"commanded_state",s.commanded.c_str());
        signals.add(s.signal_group_id, val);
    }
    add_string_array(doc, root, "closed_lane_ids", obs.closed_lane_ids);
    if (obs.has_lane_change_restrictions) {
        add_string_array(doc, root, "active_lane_change_restriction_ids", obs.active_lane_change_restriction_ids);
    }

    add_perception(doc,root,obs);
    if (!obs.signal_faults.empty()) {
        auto* rows = yyjson_mut_obj_add_arr(doc,root,"signal_faults");
        for (const auto& fault : obs.signal_faults) add_signal_fault(doc,yyjson_mut_arr_add_obj(doc,rows),fault,false);
    }
    if (!obs.signal_fallbacks.empty()) {
        auto* rows = yyjson_mut_obj_add_arr(doc,root,"signal_fail_safes");
        for (const auto& fallback : obs.signal_fallbacks) add_signal_fallback(doc,yyjson_mut_arr_add_obj(doc,rows),
            fallback.id,fallback.recovery ? "recovery_all_red" : "fallback",fallback.displays);
    }
    if (!obs.rail_crossings.empty()) {
        auto* rows = yyjson_mut_obj_add_arr(doc,root,"rail_crossings");
        for (const auto& crossing : obs.rail_crossings) {
            auto* row = yyjson_mut_arr_add_obj(doc,rows);
            yyjson_mut_obj_add_strcpy(doc,row,"id",crossing.id.c_str());
            yyjson_mut_obj_add_strcpy(doc,row,"phase",crossing.phase.c_str());
            add_string_array(doc,row,"train_ids",crossing.trains);
        }
    }
    if (!obs.surface_patches.empty()) {
        auto* rows = yyjson_mut_obj_add_arr(doc,root,"surface_patches");
        for (const auto& patch : obs.surface_patches) add_surface_patch(doc,yyjson_mut_arr_add_obj(doc,rows),patch);
    }
    if (!obs.parking.empty()) {
        auto* lots = yyjson_mut_obj_add_obj(doc,root,"parking");
        for (const auto& lot : obs.parking) {
            auto* row = yyjson_mut_obj(doc);
            yyjson_mut_obj_add(lots,yyjson_mut_strcpy(doc,lot.id.c_str()),row);
            yyjson_mut_obj_add_sint(doc,row,"capacity",lot.capacity);
            yyjson_mut_obj_add_sint(doc,row,"free_spaces",lot.capacity-lot.entering-lot.parked);
            yyjson_mut_obj_add_sint(doc,row,"entering",lot.entering);
            yyjson_mut_obj_add_sint(doc,row,"parked",lot.parked);
            yyjson_mut_obj_add_sint(doc,row,"exiting",lot.exiting);
            yyjson_mut_obj_add_sint(doc,row,"exit_waiting_for_road",lot.waiting);
        }
    }
    if (!obs.emergency_priority.empty()) {
        auto* rows = yyjson_mut_obj_add_arr(doc,root,"emergency_signal_priority");
        for (const auto& phase : obs.emergency_priority) add_emergency_phase(doc,yyjson_mut_arr_add_obj(doc,rows),phase);
    }
    if (obs.has_emergency_response) {
        auto* signals = yyjson_mut_obj_add_arr(doc, root, "emergency_signals");
        for (const auto& signal : obs.emergency_signals) add_emergency_signal(doc, yyjson_mut_arr_add_obj(doc, signals), signal);
    }
    yyjson_mut_val* agents_arr = yyjson_mut_obj_add_arr(doc, root, "agents");
    for (const auto& a : obs.agents) {
        yyjson_mut_val* item = yyjson_mut_arr_add_obj(doc, agents_arr);
        yyjson_mut_obj_add_strcpy(doc, item, "id", a.id.c_str());
        yyjson_mut_obj_add_strcpy(doc, item, "type", a.type.c_str());
        if (!a.variant.empty()) yyjson_mut_obj_add_strcpy(doc, item, "variant", a.variant.c_str());
        if (!a.route_ahead.empty()) {
            auto* steps = yyjson_mut_obj_add_arr(doc, item, "route_ahead");
            for (const auto& [movement, in_m] : a.route_ahead) {
                auto* step = yyjson_mut_arr_add_obj(doc, steps);
                yyjson_mut_obj_add_strcpy(doc, step, "movement_id", movement.c_str());
                yyjson_mut_obj_add_real(doc, step, "in_m", clean_zero(in_m));
            }
        }
        if (!a.lane_change_target.empty()) yyjson_mut_obj_add_strcpy(doc, item, "lane_change_target", a.lane_change_target.c_str());
        if (!a.parking_facility.empty()) {
            yyjson_mut_obj_add_strcpy(doc,item,"parking_facility_id",a.parking_facility.c_str());
            yyjson_mut_obj_add_str(doc,item,"parking_leg",a.parking_inbound ? "inbound" : "outbound");
        }
        if (a.failure) add_failure(doc,yyjson_mut_obj_add_obj(doc,item,"vehicle_failure"),*a.failure);
        if (!a.emergency_passage.empty()) {
            auto* passage = yyjson_mut_obj_add_obj(doc,item,"emergency_passage");
            yyjson_mut_obj_add_strcpy(doc,passage,"id",a.emergency_passage.c_str());
            yyjson_mut_obj_add_strcpy(doc,passage,"responder_id",a.emergency_responder.c_str());
        }
        if (a.transit_ready >= 0) {
            auto* transit = yyjson_mut_obj_add_obj(doc,item,"transit_stop");
            yyjson_mut_obj_add_strcpy(doc,transit,"stop_id",a.transit_stop.c_str());
            yyjson_mut_obj_add_strcpy(doc,transit,"lane_id",a.transit_lane.c_str());
            yyjson_mut_obj_add_sint(doc,transit,"ready_tick",a.transit_ready);
            yyjson_mut_obj_add_str(doc,transit,"phase",obs.tick < a.transit_ready ? "dwelling" : "ready");
        }
        if (!a.behavior.empty()) yyjson_mut_obj_add_strcpy(doc,item,"behavior",a.behavior.c_str());
        if (!a.response_role.empty()) yyjson_mut_obj_add_strcpy(doc, item, "response_role", a.response_role.c_str());
        if (!a.response_to.empty()) yyjson_mut_obj_add_strcpy(doc, item, "response_to", a.response_to.c_str());
        if (!a.source_vehicle_id.empty()) yyjson_mut_obj_add_strcpy(doc, item, "source_vehicle_id", a.source_vehicle_id.c_str());
        if (a.body_bounds) {
            auto* bounds = yyjson_mut_obj_add_obj(doc, item, "body_bounds_m");
            add_vec3(doc, bounds, "min", (*a.body_bounds)[0]);
            add_vec3(doc, bounds, "max", (*a.body_bounds)[1]);
        }
        if (a.crush_geometry.contact_spans[0] || a.crush_geometry.contact_spans[1]) {
            auto* spans = yyjson_mut_obj_add_obj(doc, item, "crush_contact_spans_m");
            for (std::size_t side = 0; side < 2; ++side) {
                if (!a.crush_geometry.contact_spans[side]) continue;
                auto* span = yyjson_mut_obj_add_arr(doc, spans, side == 0 ? "front" : "rear");
                for (const double lateral : *a.crush_geometry.contact_spans[side]) yyjson_mut_arr_add_real(doc, span, clean_zero(lateral));
            }
        }
        const auto write_crush_face = [&](yyjson_mut_val* faces, const LongitudinalCrush& crush, bool forward) {
            const auto face = crush.local_face(forward, a.width_m);
            const auto& profile = crush.depth_profiles[forward ? 0 : 1];
            const double peak = forward ? crush.front : crush.rear;
            auto* entry = yyjson_mut_obj_add_obj(doc, faces, forward ? "front" : "rear");
            if (face) {
                yyjson_mut_obj_add_real(doc, entry, "depth_m", peak);
                auto* lateral = yyjson_mut_obj_add_arr(doc, entry, "lateral_m");
                for (const double edge : *face) yyjson_mut_arr_add_real(doc, lateral, clean_zero(edge));
            } else {
                auto* knots = yyjson_mut_obj_add_arr(doc, entry, "profile_m");
                const auto write = [&](double lateral, double depth) {
                    auto* knot = yyjson_mut_arr(doc);
                    yyjson_mut_arr_add_real(doc, knot, clean_zero(lateral));
                    yyjson_mut_arr_add_real(doc, knot, clean_zero(depth));
                    yyjson_mut_arr_append(knots, knot);
                };
                if (profile.empty()) {
                    write(-a.width_m / 2, peak);
                    write(a.width_m / 2, peak);
                } else for (const auto& [y, depth] : profile) write(y, depth);
            }
        };
        yyjson_mut_val* local_faces = nullptr;
        for (const bool forward : {true, false}) {
            if (!a.crush_geometry.has_local_face(forward, a.width_m)) continue;
            if (!local_faces) local_faces = yyjson_mut_obj_add_obj(doc, item, "localized_crush_m");
            write_crush_face(local_faces, a.crush_geometry, forward);
        }
        if (!a.crush_geometry.height_layers.empty()) {
            auto* layers = yyjson_mut_obj_add_arr(doc, item, "height_localized_crush_m");
            for (const auto& [lower, upper, crush] : a.crush_geometry.height_layers) {
                auto* layer = yyjson_mut_arr_add_obj(doc, layers);
                auto* height = yyjson_mut_obj_add_arr(doc, layer, "height_m");
                yyjson_mut_arr_add_real(doc, height, clean_zero(lower));
                yyjson_mut_arr_add_real(doc, height, upper);
                if (crush.front > 0) write_crush_face(layer, crush, true);
                if (crush.rear > 0) write_crush_face(layer, crush, false);
            }
        }
        if (!a.tow_vehicle_id.empty()) yyjson_mut_obj_add_strcpy(doc, item, "tow_vehicle_id", a.tow_vehicle_id.c_str());
        yyjson_mut_obj_add_strcpy(doc, item, "source_track_id", a.id.c_str());
        yyjson_mut_obj_add_bool(doc, item, "valid", true);
        yyjson_mut_obj_add_real(doc, item, "length_m", clean_zero(a.length_m));
        yyjson_mut_obj_add_real(doc, item, "width_m", clean_zero(a.width_m));
        if (a.articulation) {
            auto* articulation = yyjson_mut_obj_add_obj(doc, item, "articulation");
            if (a.articulation->road_plane) {
                const auto& plane = *a.articulation->road_plane;
                auto* surface = yyjson_mut_obj_add_obj(doc, articulation, "road_plane");
                if (plane.from_boundaries) yyjson_mut_obj_add_str(doc, surface, "source", "lane_boundaries");
                if (a.articulation->road_strip) yyjson_mut_obj_add_str(doc, surface, "model", "lane_profile");
                add_vec3(doc, surface, "origin_m", plane.origin);
                auto* gradient = yyjson_mut_obj_add_arr(doc, surface, "gradient_xy");
                yyjson_mut_arr_add_real(doc, gradient, clean_zero(plane.gradient.x));
                yyjson_mut_arr_add_real(doc, gradient, clean_zero(plane.gradient.y));
            }
            const auto write_body = [&](const char* key, const ArticulatedBody& body) {
                auto* result = yyjson_mut_obj_add_obj(doc, articulation, key);
                add_vec3(doc, result, "position_m", body.position);
                add_vec3(doc, result, "velocity_mps", body.velocity);
                yyjson_mut_obj_add_real(doc, result, "yaw_rad", clean_zero(body.yaw));
                yyjson_mut_obj_add_real(doc, result, "yaw_rate_rad_s", clean_zero(body.yaw_rate));
                yyjson_mut_obj_add_real(doc, result, "length_m", body.length);
                yyjson_mut_obj_add_real(doc, result, "width_m", body.width);
                yyjson_mut_obj_add_real(doc, result, "height_m", body.height);
                if (body.axle_loads) {
                    auto* loads = yyjson_mut_obj_add_arr(doc, result, "axle_loads_n");
                    yyjson_mut_arr_add_real(doc, loads, clean_zero(body.axle_loads->front));
                    yyjson_mut_arr_add_real(doc, loads, clean_zero(body.axle_loads->rear));
                }
                if (body.drive_axles) {
                    auto* axles = yyjson_mut_obj_add_arr(doc, result, "drive_axles");
                    for (const auto& [station, load, slip] : *body.drive_axles) {
                        auto* row = yyjson_mut_arr_add_obj(doc, axles);
                        yyjson_mut_obj_add_real(doc, row, "offset_m", clean_zero(station));
                        yyjson_mut_obj_add_real(doc, row, "load_n", clean_zero(load));
                        yyjson_mut_obj_add_real(doc, row, "slip_rad", clean_zero(slip));
                    }
                }
                if (body.road_load) {
                    const auto& load = *body.road_load;
                    auto* row = yyjson_mut_obj_add_obj(doc, result, "road_contact");
                    add_vec3(doc, row, "position_m", load.point);
                    yyjson_mut_obj_add_real(doc, row, "normal_impulse_ns", clean_zero(load.normal_impulse));
                    yyjson_mut_obj_add_real(doc, row, "tangent_impulse_ns", clean_zero(load.tangent_impulse));
                    yyjson_mut_obj_add_real(doc, row, "dissipated_energy_j", clean_zero(load.energy));
                }
                if (body.suspension) {
                    const auto& s = *body.suspension;
                    yyjson_mut_obj_add_real(doc, result, "suspension_heave_m", clean_zero(s.heave));
                    yyjson_mut_obj_add_real(doc, result, "suspension_heave_rate_mps", clean_zero(s.heave_rate));
                    yyjson_mut_obj_add_real(doc, result, "pitch_rad", clean_zero(s.pitch));
                    yyjson_mut_obj_add_real(doc, result, "pitch_rate_rad_s", clean_zero(s.pitch_rate));
                    if (s.collision_floor) yyjson_mut_obj_add_real(doc, result, "collision_floor_m", *s.collision_floor);
                }
                if (body.tractor_roll) {
                    const auto& roll = *body.tractor_roll;
                    yyjson_mut_obj_add_real(doc, result, "roll_rad", clean_zero(roll.angle));
                    yyjson_mut_obj_add_real(doc, result, "roll_rate_rad_s", clean_zero(roll.rate));
                    yyjson_mut_obj_add_real(doc, result, "roll_axis_height_m", roll.axis_height);
                    if (roll.road_bank != 0) yyjson_mut_obj_add_real(doc, result, "road_bank_rad", clean_zero(roll.road_bank));
                }
                if (body.roll) {
                    yyjson_mut_obj_add_real(doc, result, "roll_rad", clean_zero(body.roll->angle));
                    if (body.road_pitch) {
                        const auto& pitch = *body.road_pitch;
                        yyjson_mut_obj_add_real(doc, result, "pitch_rad", clean_zero(pitch.angle));
                        yyjson_mut_obj_add_real(doc, result, "pitch_rate_rad_s", clean_zero(pitch.rate));
                        add_vec3(doc, result, "pitch_pivot_m", pitch.pivot(*body.roll));
                    }
                    if (body.roll->road_bank != 0) yyjson_mut_obj_add_real(doc, result, "road_bank_rad", clean_zero(body.roll->road_bank));
                    yyjson_mut_obj_add_real(doc, result, "roll_rate_rad_s", clean_zero(body.roll->rate));
                    yyjson_mut_obj_add_real(doc, result, "roll_axis_height_m", body.roll->axis_height);
                    auto* loads = yyjson_mut_obj_add_arr(doc, result, "axle_wheel_loads_n");
                    const bool sprung_tandem = body.tandem_axles && body.road_pitch && body.road_pitch->inverse_inertia;
                    const double axle_total_ratio = sprung_tandem ? (*body.tandem_axles)[0].load_fraction + (*body.tandem_axles)[1].load_fraction : 1;
                    if (body.tandem_axles && (*body.tandem_axles)[0].wheelset && (*body.tandem_axles)[1].wheelset) {
                        const auto& [front, rear] = *body.tandem_axles;
                        for (std::size_t side = 0; side < 2; ++side) {
                            yyjson_mut_arr_add_real(doc, loads, clean_zero(front.wheelset->loads[side] + rear.wheelset->loads[side]));
                        }
                    } else for (const double load : body.roll->wheel_loads) yyjson_mut_arr_add_real(doc, loads, clean_zero(load * axle_total_ratio));
                    if (sprung_tandem) yyjson_mut_obj_add_bool(doc, result, "tandem_unloaded", axle_total_ratio == 0);
                    if (body.tandem_axles) {
                        if (!body.roll->rollover_enabled) yyjson_mut_obj_add_real(doc, result, "axle_track_m", body.roll->axle_track);
                        auto* axles = yyjson_mut_obj_add_arr(doc, result, "tandem_axles");
                        for (const auto& axle : *body.tandem_axles) {
                            auto* row = yyjson_mut_arr_add_obj(doc, axles);
                            yyjson_mut_obj_add_real(doc, row, "offset_m", clean_zero(axle.station));
                            yyjson_mut_obj_add_real(doc, row, "road_height_m", clean_zero(axle.road_height));
                            yyjson_mut_obj_add_real(doc, row, "suspension_offset_m", clean_zero(axle.suspension_offset));
                            auto* wheel_loads = yyjson_mut_obj_add_arr(doc, row, "wheel_loads_n");
                            if (axle.wheelset) {
                                yyjson_mut_obj_add_real(doc, row, "axle_elevation_m", clean_zero(axle.wheelset->elevation));
                                yyjson_mut_obj_add_real(doc, row, "axle_vertical_speed_mps", clean_zero(axle.wheelset->rate));
                                if (axle.wheelset->roll) {
                                    yyjson_mut_obj_add_real(doc, row, "axle_roll_rad", clean_zero(axle.wheelset->roll->angle));
                                    yyjson_mut_obj_add_real(doc, row, "axle_roll_rate_rad_s", clean_zero(axle.wheelset->roll->rate));
                                }
                                yyjson_mut_obj_add_real(doc, row, "suspension_force_n", clean_zero(axle.wheelset->suspension_force));
                                auto* offsets = yyjson_mut_obj_add_arr(doc, row, "tread_offsets_m");
                                for (const double value : axle.wheelset->tread_offsets) yyjson_mut_arr_add_real(doc, offsets, clean_zero(value));
                                for (const double load : axle.wheelset->loads) yyjson_mut_arr_add_real(doc, wheel_loads, clean_zero(load));
                                if (axle.wheelset->loaded_radius) yyjson_mut_obj_add_real(doc, row, "tyre_loaded_radius_m", axle.wheelset->loaded_radius);
                                const auto& reactions = axle.wheelset->edge_reactions;
                                if (reactions[0] || reactions[1]) {
                                    auto* edges = yyjson_mut_obj_add_arr(doc, row, "tyre_edge_contacts");
                                    for (const auto& reaction : reactions) {
                                        if (!reaction) {
                                            yyjson_mut_arr_add_null(doc, edges);
                                            continue;
                                        }
                                        auto* edge = yyjson_mut_arr_add_obj(doc, edges);
                                        add_vec3(doc, edge, "position_m", reaction->point);
                                        add_vec3(doc, edge, "normal_xyz", reaction->normal);
                                        yyjson_mut_obj_add_real(doc, edge, "normal_force_n", reaction->force);
                                    }
                                }
                            } else for (const double load : body.roll->wheel_loads) {
                                yyjson_mut_arr_add_real(doc, wheel_loads, clean_zero(load * axle.load_fraction));
                            }
                        }
                    }
                    if (body.roll->collision_floor) {
                        yyjson_mut_obj_add_real(doc, result, "collision_floor_m", *body.roll->collision_floor);
                    }
                    if (body.roll->rollover_enabled) {
                        const auto& roll = *body.roll;
                        const char* phase = roll.phase == TrailerRollPhase::grounded ? "grounded" :
                            roll.phase == TrailerRollPhase::rocking ? "rocking" : "suspension";
                        yyjson_mut_obj_add_str(doc, result, "roll_phase", phase);
                        yyjson_mut_obj_add_bool(doc, result, "roll_over_center", roll.over_center);
                        yyjson_mut_obj_add_real(doc, result, "axle_roll_rad", clean_zero(roll.axle_angle));
                        yyjson_mut_obj_add_real(doc, result, "axle_track_m", roll.axle_track);
                        auto* axis = yyjson_mut_obj_add_arr(doc, result, "roll_axis_offset_m");
                        auto* axle = yyjson_mut_obj_add_arr(doc, result, "axle_roll_offset_m");
                        for (const double value : roll.axis_offset) yyjson_mut_arr_add_real(doc, axis, clean_zero(value));
                        for (const double value : roll.axle_offset) yyjson_mut_arr_add_real(doc, axle, clean_zero(value));
                    }
                }
            };
            write_body("tractor", a.articulation->tractor);
            write_body("trailer", a.articulation->trailer);
            if (a.articulation->hitch) {
                const auto& hitch = *a.articulation->hitch;
                auto* item = yyjson_mut_obj_add_obj(doc, articulation, "hitch");
                add_vec3(doc, item, "tractor_point_m", hitch.tractor_point);
                add_vec3(doc, item, "trailer_point_m", hitch.trailer_point);
                add_vec3(doc, item, "tractor_velocity_mps", hitch.tractor_velocity);
                add_vec3(doc, item, "trailer_velocity_mps", hitch.trailer_velocity);
                if (hitch.vertical_force) yyjson_mut_obj_add_real(doc, item, "vertical_force_n", clean_zero(*hitch.vertical_force));
                if (hitch.roll_moment) yyjson_mut_obj_add_real(doc, item, "roll_moment_nm", clean_zero(*hitch.roll_moment));
                if (const auto& roll = hitch.roll_coupling) {
                    auto* coupling = yyjson_mut_obj_add_obj(doc, item, "roll_coupling");
                    yyjson_mut_obj_add_real(doc, coupling, "free_angle_rad", roll->free_angle);
                    yyjson_mut_obj_add_real(doc, coupling, "compression_rad", roll->compression);
                    yyjson_mut_obj_add_real(doc, coupling, "stored_energy_j", roll->stored_energy);
                }
            }
            if (a.articulation->hitch_stop) {
                const auto& stop = *a.articulation->hitch_stop;
                auto* hitch_stop = yyjson_mut_obj_add_obj(doc, articulation, "hitch_stop");
                yyjson_mut_obj_add_real(doc, hitch_stop, "angle_rad", clean_zero(stop.angle));
                yyjson_mut_obj_add_real(doc, hitch_stop, "limit_rad", stop.limit);
                yyjson_mut_obj_add_real(doc, hitch_stop, "angular_impulse_nms", clean_zero(stop.impulse));
                yyjson_mut_obj_add_bool(doc, hitch_stop, "engaged", stop.engaged);
                if (const auto& cushion = stop.cushion) {
                    auto* row = yyjson_mut_obj_add_obj(doc, hitch_stop, "cushion");
                    yyjson_mut_obj_add_real(doc, row, "engagement_angle_rad", cushion->engagement_angle);
                    yyjson_mut_obj_add_real(doc, row, "compression_rad", cushion->compression);
                    yyjson_mut_obj_add_real(doc, row, "resisting_moment_nm", cushion->moment);
                    yyjson_mut_obj_add_real(doc, row, "angular_impulse_nms", cushion->impulse);
                    yyjson_mut_obj_add_real(doc, row, "damping_work_j", cushion->damping_work);
                }
            }
        }
        yyjson_mut_obj_add_sint(doc, item, "request_tick", a.request_tick);
        if (a.wait_reason.empty()) {
            yyjson_mut_obj_add_null(doc, item, "wait_reason");
        } else {
            yyjson_mut_obj_add_strcpy(doc, item, "wait_reason", a.wait_reason.c_str());
        }
        if (a.has_physics) {
            if (a.pose.location.kind == SegmentLocation::Kind::Lane && !a.pose.location.lane_id.empty()) {
                yyjson_mut_obj_add_strcpy(doc, item, "lane_id", a.pose.location.lane_id.c_str());
            }
            add_string_array(doc, item, "blocked_lane_ids", a.blocked_lane_ids);
            add_vec3(doc, item, "position_m", a.pose.position_m);
            yyjson_mut_obj_add_real(doc, item, "yaw_rad", clean_zero(a.pose.yaw_rad));
            yyjson_mut_obj_add_real(doc, item, "pitch_rad", clean_zero(a.pitch_rad));
            yyjson_mut_obj_add_real(doc, item, "roll_rad", clean_zero(a.roll_rad));
            if (a.tyre_skid > 0) yyjson_mut_obj_add_real(doc, item, "tyre_skid", std::round(a.tyre_skid * 100) / 100);
            if (a.suspension_heave) {
                yyjson_mut_obj_add_real(doc, item, "suspension_heave_m", clean_zero(a.suspension_heave->displacement));
                yyjson_mut_obj_add_real(doc, item, "suspension_heave_rate_mps", clean_zero(a.suspension_heave->rate));
            }
            if (const auto& geometry = a.suspension_geometry) {
                auto* pose = yyjson_mut_obj_add_obj(doc, item, "suspension_geometry");
                add_vec3(doc, pose, "body_pivot_m", geometry->body_pivot);
                yyjson_mut_obj_add_real(doc, pose, "wheel_diameter_m", geometry->wheel_diameter);
                yyjson_mut_obj_add_real(doc, pose, "wheel_width_m", geometry->wheel_width);
                if (geometry->wheel_rim_radius) yyjson_mut_obj_add_real(doc, pose, "wheel_rim_radius_m", *geometry->wheel_rim_radius);
                auto* wheels = yyjson_mut_obj_add_arr(doc, pose, "wheels");
                for (const auto& wheel : geometry->wheels) {
                    if (!wheel) {
                        yyjson_mut_arr_add_null(doc, wheels);
                        continue;
                    }
                    auto* row = yyjson_mut_obj(doc);
                    add_vec3(doc, row, "offset_m", wheel->offset);
                    yyjson_mut_obj_add_real(doc, row, "yaw_offset_rad", clean_zero(wheel->yaw));
                    if (wheel->vertical_rate) yyjson_mut_obj_add_real(doc, row, "vertical_rate_mps", clean_zero(*wheel->vertical_rate));
                    if (wheel->tyre_compression) yyjson_mut_obj_add_real(doc, row, "tyre_compression_m", clean_zero(*wheel->tyre_compression));
                    if (wheel->suspension_travel) yyjson_mut_obj_add_real(doc, row, "suspension_travel_m", clean_zero(*wheel->suspension_travel));
                    if (const auto& support = wheel->road_support) {
                        auto* history = yyjson_mut_obj_add_obj(doc, row, "road_support");
                        yyjson_mut_obj_add_bool(doc, history, "airborne", support->airborne);
                        yyjson_mut_obj_add_uint(doc, history, "liftoffs", support->liftoffs);
                        yyjson_mut_obj_add_uint(doc, history, "touchdowns", support->touchdowns);
                        if (support->normal_force) yyjson_mut_obj_add_real(doc, history, "normal_force_n", clean_zero(*support->normal_force));
                        if (support->first_liftoff_s) yyjson_mut_obj_add_real(doc, history, "first_liftoff_time_ns", *support->first_liftoff_s * 1e9);
                        if (support->first_touchdown_s) yyjson_mut_obj_add_real(doc, history, "first_touchdown_time_ns", *support->first_touchdown_s * 1e9);
                        if (support->last_transition_s) yyjson_mut_obj_add_real(doc, history, "last_transition_time_ns", *support->last_transition_s * 1e9);
                    }
                    if (const auto& spin = wheel->spin) {
                        yyjson_mut_obj_add_real(doc, row, "spin_angle_rad", clean_zero(spin->angle));
                        yyjson_mut_obj_add_real(doc, row, "spin_rate_rad_s", clean_zero(spin->rate));
                    }
                    if (const auto& tread = wheel->beam_tread_patch) {
                        auto* patch = yyjson_mut_obj_add_obj(doc, row, "beam_tread_patch");
                        add_vec3(doc, patch, "normal", tread->normal);
                        yyjson_mut_obj_add_real(doc, patch, "plane_m", clean_zero(tread->plane));
                        yyjson_mut_obj_add_real(doc, patch, "compression_m", tread->compression);
                    }
                    yyjson_mut_arr_append(wheels, row);
                }
            }
            if (a.detached_wheel_mask) {
                yyjson_mut_obj_add_uint(doc, item, "detached_wheel_mask", a.detached_wheel_mask);
                add_string_array(doc, item, "failed_components", a.failed_components);
            }
            add_vec3(doc, item, "velocity_mps", a.pose.velocity_mps);
            yyjson_mut_obj_add_real(doc, item, "yaw_rate_rad_s", clean_zero(a.yaw_rate_rad_s));
            yyjson_mut_obj_add_strcpy(doc, item, "physics_state", a.physics_state.c_str());
            if (a.damage.present) {
                yyjson_mut_val* dmg = yyjson_mut_obj_add_obj(doc, item, "damage");
                yyjson_mut_obj_add_real(doc, dmg, "front", clean_zero(a.damage.front));
                yyjson_mut_obj_add_real(doc, dmg, "rear", clean_zero(a.damage.rear));
                yyjson_mut_obj_add_real(doc, dmg, "left", clean_zero(a.damage.left));
                yyjson_mut_obj_add_real(doc, dmg, "right", clean_zero(a.damage.right));
                yyjson_mut_val* cr = yyjson_mut_obj_add_obj(doc, dmg, "crush_m");
                yyjson_mut_obj_add_real(doc, cr, "front", clean_zero(a.damage.crush_front_m));
                yyjson_mut_obj_add_real(doc, cr, "rear", clean_zero(a.damage.crush_rear_m));
                yyjson_mut_obj_add_real(doc, cr, "left", clean_zero(a.damage.crush_left_m));
                yyjson_mut_obj_add_real(doc, cr, "right", clean_zero(a.damage.crush_right_m));
                yyjson_mut_obj_add_bool(doc, dmg, "disabled", a.damage.disabled);
                yyjson_mut_obj_add_strcpy(doc, dmg, "severity", a.damage.severity.c_str());
                yyjson_mut_obj_add_real(doc, dmg, "max_delta_v_mps", clean_zero(a.damage.max_delta_v_mps));
            }
        } else {
            if (!a.walk_link_id.empty()) {
                yyjson_mut_obj_add_strcpy(doc, item, "walk_link_id", a.walk_link_id.c_str());
            } else if (a.crosswalk_id.empty()) {
                add_location(doc, item, a.pose.location);
                yyjson_mut_obj_add_real(doc, item, "s_m", clean_zero(a.pose.s_m));
            } else {
                yyjson_mut_obj_add_strcpy(doc, item, "crosswalk_id", a.crosswalk_id.c_str());
            }
            if (a.lateral_offset_m) yyjson_mut_obj_add_real(doc, item, "lateral_offset_m", clean_zero(*a.lateral_offset_m));
            add_vec3(doc, item, "position_m", a.pose.position_m);
            yyjson_mut_obj_add_real(doc, item, "yaw_rad", clean_zero(a.pose.yaw_rad));
            add_vec3(doc, item, "velocity_mps", a.pose.velocity_mps);
        }
        if (!a.waiting_area_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, item, "waiting_area_id", a.waiting_area_id.c_str());
            yyjson_mut_obj_add_uint(doc, item, "slot", a.waiting_slot);
            yyjson_mut_obj_add_strcpy(doc, item, "waiting_area_stage", a.waiting_area_stage.c_str());
            if (!a.waiting_area_channel_id.empty()) {
                yyjson_mut_obj_add_strcpy(doc, item, "waiting_area_channel_id", a.waiting_area_channel_id.c_str());
            }
            if (!a.target_channel_id.empty()) {
                auto* transfer = yyjson_mut_obj_add_obj(doc, item, "waiting_area_transfer");
                yyjson_mut_obj_add_strcpy(doc, transfer, "target_channel_id", a.target_channel_id.c_str());
                yyjson_mut_obj_add_uint(doc, transfer, "target_slot", a.target_waiting_slot);
            }
        }
        if (!a.refuge_id.empty()) yyjson_mut_obj_add_strcpy(doc, item, "refuge_id", a.refuge_id.c_str());
        if (!a.reserved_refuge_id.empty()) yyjson_mut_obj_add_strcpy(doc, item, "reserved_refuge_id", a.reserved_refuge_id.c_str());
        if (!a.waiting_refuge_id.empty()) yyjson_mut_obj_add_strcpy(doc, item, "waiting_refuge_id", a.waiting_refuge_id.c_str());
        if (!a.roadside_stop_kind.empty()) {
            yyjson_mut_obj_add_strcpy(doc, item, "roadside_stop_kind", a.roadside_stop_kind.c_str());
        }
        if (a.has_lane_change) {
            yyjson_mut_val* lc_obj = yyjson_mut_obj_add_obj(doc, item, "lane_change");
            yyjson_mut_obj_add_strcpy(doc, lc_obj, "zone_id", a.lane_change.zone_id.c_str());
            yyjson_mut_obj_add_strcpy(doc, lc_obj, "target_lane_id", a.lane_change.target_lane_id.c_str());
            yyjson_mut_obj_add_real(doc, lc_obj, "progress", clean_zero(a.lane_change.progress));
        }
        if (!a.required_lane_change_zone_id.empty()) {
            yyjson_mut_obj_add_strcpy(
                doc, item, "required_lane_change_zone_id", a.required_lane_change_zone_id.c_str());
        }
        if (a.has_destination_group) {
            yyjson_mut_obj_add_strcpy(doc, item, "destination_group_id", a.destination_group_id.c_str());
            yyjson_mut_obj_add_strcpy(doc, item, "preferred_end_lane_id", a.preferred_end_lane_id.c_str());
            yyjson_mut_obj_add_strcpy(doc, item, "assigned_end_lane_id", a.assigned_end_lane_id.c_str());
        }
        if (a.has_height) {
            yyjson_mut_obj_add_real(doc, item, "height_m", clean_zero(a.height_m));
        }
    }

    if (!obs.physics_objects.empty()) {
        yyjson_mut_val* pobj_arr = yyjson_mut_obj_add_arr(doc, root, "physics_objects");
        for (const auto& o : obs.physics_objects) {
            yyjson_mut_val* item = yyjson_mut_arr_add_obj(doc, pobj_arr);
            yyjson_mut_obj_add_strcpy(doc, item, "id", o.id.c_str());
            yyjson_mut_obj_add_strcpy(doc, item, "type", "object");
            yyjson_mut_obj_add_bool(doc, item, "valid", true);
            yyjson_mut_obj_add_strcpy(doc, item, "physics_object_kind", o.kind.c_str());
            yyjson_mut_obj_add_strcpy(doc, item, "physics_state", o.physics_state.c_str());
            add_vec3(doc, item, "position_m", o.position_m);
            add_vec3(doc, item, "velocity_mps", o.velocity_mps);
            yyjson_mut_obj_add_real(doc, item, "yaw_rad", clean_zero(o.yaw_rad));
            yyjson_mut_obj_add_real(doc, item, "pitch_rad", clean_zero(o.pitch_rad));
            yyjson_mut_obj_add_real(doc, item, "roll_rad", clean_zero(o.roll_rad));
            yyjson_mut_obj_add_real(doc, item, "length_m", clean_zero(o.length_m));
            yyjson_mut_obj_add_real(doc, item, "width_m", clean_zero(o.width_m));
            yyjson_mut_obj_add_real(doc, item, "height_m", clean_zero(o.height_m));
            if (o.has_mass) yyjson_mut_obj_add_real(doc, item, "mass_kg", clean_zero(o.mass_kg));
            if (o.guardrail_deflection_m) yyjson_mut_obj_add_real(doc, item, "guardrail_deflection_m", clean_zero(*o.guardrail_deflection_m));
            if (o.guardrail_released) yyjson_mut_obj_add_bool(doc, item, "guardrail_released", true);
            if (!o.guardrail_span_id.empty()) yyjson_mut_obj_add_strcpy(doc, item, "guardrail_span_id", o.guardrail_span_id.c_str());
            if (o.guardrail_roll) {
                auto* row = yyjson_mut_obj_add_obj(doc, item, "guardrail_roll");
                add_vec3(doc, row, "center_m", o.guardrail_roll->center);
                add_vec3(doc, row, "angular_velocity_rad_s", o.guardrail_roll->angular_velocity);
                yyjson_mut_obj_add_real(doc, row, "ground_normal_impulse_ns", o.guardrail_roll->ground_normal_impulse);
                if (o.guardrail_roll->first_ground_contact_s) {
                    yyjson_mut_obj_add_real(doc, row, "first_ground_contact_s", *o.guardrail_roll->first_ground_contact_s);
                }
            }
            if (const auto& wheel = o.wheel_motion) {
                auto* row = yyjson_mut_obj_add_obj(doc, item, "wheel_motion");
                add_vec3(doc, row, "center_m", wheel->center);
                add_vec3(doc, row, "angular_velocity_rad_s", wheel->angular_velocity);
                auto* orientation = yyjson_mut_obj_add_arr(doc, row, "orientation_wxyz");
                for (double component : wheel->orientation) yyjson_mut_arr_add_real(doc, orientation, clean_zero(component));
                yyjson_mut_obj_add_real(doc, row, "ground_normal_impulse_ns", wheel->ground_normal_impulse);
                if (wheel->first_ground_contact_s) yyjson_mut_obj_add_real(doc, row, "first_ground_contact_s", *wheel->first_ground_contact_s);
            }
            if (o.guardrail_plastic_offset_m) {
                yyjson_mut_obj_add_real(doc, item, "guardrail_plastic_offset_m", clean_zero(*o.guardrail_plastic_offset_m));
            }
            if (const auto& joint = o.guardrail_next_joint_plastic) {
                auto* row = yyjson_mut_obj_add_obj(doc, item, "guardrail_next_joint_plastic");
                yyjson_mut_obj_add_real(doc, row, "permanent_offset_m", clean_zero(joint->permanent_offset));
                yyjson_mut_obj_add_real(doc, row, "plastic_work_j", joint->dissipated_energy);
            }
            if (const auto& joint = o.guardrail_next_joint_tension) {
                auto* row = yyjson_mut_obj_add_obj(doc, item, "guardrail_next_joint_tension");
                yyjson_mut_obj_add_real(doc, row, "extension_m", clean_zero(joint->extension));
                yyjson_mut_obj_add_real(doc, row, "tension_n", clean_zero(joint->tension));
                yyjson_mut_obj_add_real(doc, row, "stored_energy_j", joint->stored_energy);
            }
            if (o.guardrail_post) {
                auto* post = yyjson_mut_obj_add_obj(doc, item, "guardrail_post");
                add_vec3(doc, post, "anchor_m", o.guardrail_post->anchor);
                yyjson_mut_obj_add_bool(doc, post, "failed", o.guardrail_post->failed);
                if (o.guardrail_post->connector_failed) yyjson_mut_obj_add_bool(doc, post, "connector_failed", true);
                if (o.guardrail_post->retains_support) yyjson_mut_obj_add_bool(doc, post, "retains_support", true);
                if (o.guardrail_post->stump_failed) yyjson_mut_obj_add_bool(doc, post, "stump_failed", true);
                if (o.guardrail_post->peak_deflection) yyjson_mut_obj_add_real(doc, post, "peak_deflection_m", *o.guardrail_post->peak_deflection);
                if (const auto& direct = o.guardrail_post->direct_motion) {
                    yyjson_mut_obj_add_real(doc, post, "weak_axis_deflection_m", clean_zero(direct->weak.displacement));
                    yyjson_mut_obj_add_real(doc, post, "weak_axis_peak_deflection_m", direct->weak.peak);
                    yyjson_mut_obj_add_real(doc, post, "strong_axis_deflection_m", clean_zero(direct->strong.displacement));
                    yyjson_mut_obj_add_real(doc, post, "strong_axis_peak_deflection_m", direct->strong.peak);
                }
                if (o.guardrail_post->reference_height) yyjson_mut_obj_add_real(doc, post, "reference_height_m", *o.guardrail_post->reference_height);
                if (o.guardrail_post->cracks[static_cast<std::size_t>(GuardrailPostAxis::weak)]) {
                    yyjson_mut_obj_add_bool(doc, post, "weak_axis_cracked", true);
                }
                if (o.guardrail_post->cracks[static_cast<std::size_t>(GuardrailPostAxis::strong)]) {
                    yyjson_mut_obj_add_bool(doc, post, "strong_axis_cracked", true);
                }
                if (const auto& shape = o.guardrail_post->collision_geometry) {
                    auto* geometry = yyjson_mut_obj_add_obj(doc, post, "collision_geometry");
                    add_vec3(doc, geometry, "base_m", shape->base);
                    yyjson_mut_obj_add_real(doc, geometry, "yaw_rad", clean_zero(shape->yaw));
                    yyjson_mut_obj_add_real(doc, geometry, "length_m", shape->length);
                    yyjson_mut_obj_add_real(doc, geometry, "width_m", shape->width);
                    yyjson_mut_obj_add_real(doc, geometry, "height_m", shape->height);
                    if (shape->lean_xy_per_m) {
                        auto* displacement = yyjson_mut_obj_add_arr(doc, geometry, "lean_xy_per_m");
                        yyjson_mut_arr_add_real(doc, displacement, clean_zero(shape->lean_xy_per_m->x));
                        yyjson_mut_arr_add_real(doc, displacement, clean_zero(shape->lean_xy_per_m->y));
                    }
                    if (shape->soil_pivot_depth) {
                        yyjson_mut_obj_add_real(doc, geometry, "soil_pivot_depth_m", *shape->soil_pivot_depth);
                    }
                }
            }
            if (o.guardrail_profile) {
                auto* profile = yyjson_mut_obj_add_obj(doc, item, "guardrail_profile");
                if (o.guardrail_profile->panel_depth) yyjson_mut_obj_add_real(doc, profile, "panel_depth_m", *o.guardrail_profile->panel_depth);
                if (o.guardrail_profile->panel_up) add_vec3(doc, profile, "panel_up_xyz", *o.guardrail_profile->panel_up);
                const auto& ends = o.guardrail_profile->end_panel_up;
                if (ends[0] || ends[1]) {
                    auto* axes = yyjson_mut_obj_add_arr(doc, profile, "end_panel_up_xyz");
                    for (const auto& end : ends) {
                        if (end) {
                            auto* axis = yyjson_mut_arr_add_arr(doc, axes);
                            for (const double coordinate : *end) yyjson_mut_arr_add_real(doc, axis, clean_zero(coordinate));
                        } else yyjson_mut_arr_add_null(doc, axes);
                    }
                }
                if (!o.guardrail_profile->station_panel_up.empty()) {
                    auto* axes = yyjson_mut_obj_add_arr(doc, profile, "station_panel_up_xyz");
                    for (const auto& direction : o.guardrail_profile->station_panel_up) {
                        auto* axis = yyjson_mut_arr_add_arr(doc, axes);
                        for (const double coordinate : direction) yyjson_mut_arr_add_real(doc, axis, clean_zero(coordinate));
                    }
                }
                if (!o.guardrail_profile->panel_folds.empty()) {
                    auto* folds = yyjson_mut_obj_add_arr(doc, profile, "panel_folds");
                    for (const auto& fold : o.guardrail_profile->panel_folds) {
                        auto* row = yyjson_mut_arr_add_obj(doc, folds);
                        yyjson_mut_obj_add_real(doc, row, "station_m", fold.station);
                        yyjson_mut_obj_add_real(doc, row, "half_span_m", fold.half_span);
                        yyjson_mut_obj_add_real(doc, row, "lower_offset_m", fold.lower_offset);
                        yyjson_mut_obj_add_real(doc, row, "upper_offset_m", fold.upper_offset);
                        yyjson_mut_obj_add_real(doc, row, "plastic_work_j", fold.plastic_work);
                    }
                }
                if (const auto& rotation = o.guardrail_profile->next_joint_rotation) {
                    auto* joint = yyjson_mut_obj_add_obj(doc, profile, "next_joint_spatial");
                    add_vec3(doc, joint, "rotation_xyz_rad", *rotation);
                    yyjson_mut_obj_add_real(doc, joint, "pin_gap_m", o.guardrail_profile->next_joint_gap);
                    if (const auto& plastic = o.guardrail_profile->next_joint_spatial_plastic) {
                        add_vec3(doc, joint, "material_rotation_xyz_rad", plastic->angle);
                        add_vec3(doc, joint, "material_permanent_rotation_xyz_rad", plastic->permanent_angle);
                        add_vec3(doc, joint, "material_moment_xyz_nm", plastic->moment);
                        yyjson_mut_obj_add_real(doc, joint, "plastic_work_j", plastic->dissipated_energy);
                    }
                }
                if (o.guardrail_profile->flexible_span) yyjson_mut_obj_add_bool(doc, profile, "flexible_span", true);
                if (const auto& plastic = o.guardrail_profile->next_joint_plastic) {
                    auto* joint = yyjson_mut_obj_add_obj(doc, profile, "next_joint");
                    yyjson_mut_obj_add_real(doc, joint, "rotation_rad", clean_zero(plastic->angle));
                    yyjson_mut_obj_add_real(doc, joint, "permanent_rotation_rad", clean_zero(plastic->permanent_angle));
                    yyjson_mut_obj_add_real(doc, joint, "elastic_moment_nm", clean_zero(plastic->moment));
                    yyjson_mut_obj_add_real(doc, joint, "plastic_work_j", clean_zero(plastic->dissipated_energy));
                }
                auto* joined = yyjson_mut_obj_add_arr(doc, profile, "joined");
                for (const bool end : o.guardrail_profile->joined) yyjson_mut_arr_add_bool(doc, joined, end);
                auto* stations = yyjson_mut_obj_add_arr(doc, profile, "stations_m");
                for (const auto& station : o.guardrail_profile->stations) {
                    auto* row = yyjson_mut_arr_add_arr(doc, stations);
                    for (const auto& point : station) {
                        auto* edge = yyjson_mut_arr_add_arr(doc, row);
                        for (const double coordinate : point) yyjson_mut_arr_add_real(doc, edge, clean_zero(coordinate));
                    }
                }
            }
            if (o.pole_fall) {
                auto* fall = yyjson_mut_obj_add_obj(doc, item, "pole_fall");
                add_vec3(doc, fall, "tip_position_m", o.pole_fall->tip_position_m);
                yyjson_mut_obj_add_real(doc, fall, "ground_normal_impulse_ns", clean_zero(o.pole_fall->ground_normal_impulse_ns));
                if (const auto& bend = o.pole_fall->bend) {
                    auto* row = yyjson_mut_obj_add_obj(doc, fall, "bend");
                    add_vec3(doc, row, "position_m", bend->point_m);
                    yyjson_mut_obj_add_real(doc, row, "station_fraction", bend->station_fraction);
                    yyjson_mut_obj_add_real(doc, row, "angle_rad", bend->angle_rad);
                    yyjson_mut_obj_add_real(doc, row, "permanent_angle_rad", bend->permanent_angle_rad);
                    yyjson_mut_obj_add_real(doc, row, "plastic_work_j", bend->plastic_work_j);
                }
                if (o.pole_fall->base_ground_contact_s) {
                    yyjson_mut_obj_add_real(doc, fall, "base_ground_contact_s", *o.pole_fall->base_ground_contact_s);
                }
                if (o.pole_fall->tip_ground_contact_s) {
                    yyjson_mut_obj_add_real(doc, fall, "tip_ground_contact_s", *o.pole_fall->tip_ground_contact_s);
                }
                if (o.pole_fall->shaft_ground_contact_s) {
                    yyjson_mut_obj_add_real(doc, fall, "shaft_ground_contact_s", *o.pole_fall->shaft_ground_contact_s);
                }
                if (o.pole_fall->attachment_ground_contact_s) {
                    yyjson_mut_obj_add_real(doc, fall, "attachment_ground_contact_s", *o.pole_fall->attachment_ground_contact_s);
                }
                if (const auto& ground = o.pole_fall->ground_compression) {
                    auto* row = yyjson_mut_obj_add_obj(doc, fall, "ground_compression");
                    yyjson_mut_obj_add_real(doc, row, "compression_m", ground->compression_m);
                    yyjson_mut_obj_add_real(doc, row, "peak_compression_m", ground->peak_compression_m);
                    yyjson_mut_obj_add_real(doc, row, "damping_work_j", ground->damping_work_j);
                }
                if (o.pole_fall->center_of_mass_m) add_vec3(doc, fall, "center_of_mass_m", *o.pole_fall->center_of_mass_m);
                if (o.pole_fall->angular_velocity_rad_s) add_vec3(doc, fall, "angular_velocity_rad_s", *o.pole_fall->angular_velocity_rad_s);
                if (o.pole_fall->first_slipbase_contact_s) {
                    yyjson_mut_obj_add_real(doc, fall, "first_slipbase_contact_s", *o.pole_fall->first_slipbase_contact_s);
                }
                if (o.pole_fall->last_slipbase_contact_s) {
                    yyjson_mut_obj_add_real(doc, fall, "last_slipbase_contact_s", *o.pole_fall->last_slipbase_contact_s);
                }
                if (o.pole_fall->slipbase_normal_impulse_ns) {
                    yyjson_mut_obj_add_real(doc, fall, "slipbase_normal_impulse_ns", *o.pole_fall->slipbase_normal_impulse_ns);
                }
            }
            if (o.pole_slipbase) {
                const auto& plate = *o.pole_slipbase;
                auto* row = yyjson_mut_obj_add_obj(doc, item, "pole_slipbase");
                add_vec3(doc, row, "top_center_m", plate.top_center_m);
                auto* size = yyjson_mut_obj_add_arr(doc, row, "size_m");
                for (const double dimension : plate.size_m) yyjson_mut_arr_add_real(doc, size, dimension);
                yyjson_mut_obj_add_real(doc, row, "ground_z_m", plate.ground_z_m);
                yyjson_mut_obj_add_real(doc, row, "yaw_rad", plate.yaw_rad);
            }
            if (o.pole_slipbase_upper_plate) {
                const auto& plate = *o.pole_slipbase_upper_plate;
                auto* row = yyjson_mut_obj_add_obj(doc, item, "pole_slipbase_upper_plate");
                add_vec3(doc, row, "size_m", plate.size_m);
                yyjson_mut_obj_add_real(doc, row, "mass_kg", plate.mass_kg);
                yyjson_mut_obj_add_real(doc, row, "corner_cut_m", plate.corner_cut_m);
                if (plate.slot_width_m > 0) {
                    auto* slots = yyjson_mut_obj_add_arr(doc, row, "bolt_slots_m");
                    yyjson_mut_arr_add_real(doc, slots, plate.slot_width_m);
                    yyjson_mut_arr_add_real(doc, slots, plate.slot_depth_m);
                }
                auto* outline = yyjson_mut_obj_add_arr(doc, row, "rim_xy_m");
                for (const auto point : plate.outline_m()) {
                    auto* vertex = yyjson_mut_arr_add_arr(doc, outline);
                    yyjson_mut_arr_add_real(doc, vertex, clean_zero(point.x));
                    yyjson_mut_arr_add_real(doc, vertex, clean_zero(point.y));
                }
            }
            if (o.pole_slipbase_clamps) {
                const auto& clamps = *o.pole_slipbase_clamps;
                const auto* history = o.slipbase_clamp_history ? &*o.slipbase_clamp_history : nullptr;
                auto* row = yyjson_mut_obj_add_obj(doc, item, "pole_slipbase_clamps");
                yyjson_mut_obj_add_real(doc, row, "sliding_friction", clamps.sliding_friction);
                yyjson_mut_obj_add_real(doc, row, "release_travel_m", clamps.release_travel_m);
                yyjson_mut_obj_add_real(doc, row, "lift_clearance_m", clamps.lift_clearance_m);
                if (clamps.plate_friction) yyjson_mut_obj_add_real(doc, row, "plate_friction", *clamps.plate_friction);
                auto* bolts = yyjson_mut_obj_add_arr(doc, row, "bolts");
                for (std::size_t i = 0; i < clamps.bolts.size(); ++i) {
                    const auto& bolt = clamps.bolts[i];
                    auto* sample = yyjson_mut_arr_add_obj(doc, bolts);
                    auto* position = yyjson_mut_obj_add_arr(doc, sample, "position_xy_m");
                    for (const double coordinate : bolt.position_xy_m) yyjson_mut_arr_add_real(doc, position, clean_zero(coordinate));
                    yyjson_mut_obj_add_real(doc, sample, "preload_n", bolt.preload_n);
                    if (history && history->exit_s[i]) {
                        yyjson_mut_obj_add_real(doc, sample, "exit_s", *history->exit_s[i]);
                        yyjson_mut_obj_add_real(doc, sample, "exit_time_ns", (history->release_time_s + *history->exit_s[i]) * 1e9);
                    }
                }
                if (history) {
                    yyjson_mut_obj_add_real(doc, row, "friction_work_j", history->friction_work_j);
                    yyjson_mut_obj_add_real(doc, row, "hold_down_impulse_ns", history->hold_down_impulse_ns);
                }
            }
            if (const auto& contact = o.pole_released_contact) {
                auto* row = yyjson_mut_obj_add_obj(doc, item, "pole_released_contact");
                yyjson_mut_obj_add_real(doc, row, "start_time_ns", contact->start_time_s * 1e9);
                if (contact->active_patches > 1) yyjson_mut_obj_add_uint(doc, row, "active_patches", contact->active_patches);
                if (contact->subsequent_impact) yyjson_mut_obj_add_bool(doc, row, "subsequent_impact", true);
                if (contact->last_load_time_s) yyjson_mut_obj_add_real(doc, row, "last_load_time_ns", *contact->last_load_time_s * 1e9);
                yyjson_mut_obj_add_real(doc, row, "compression_m", contact->compression);
                yyjson_mut_obj_add_real(doc, row, "peak_compression_m", contact->peak_compression);
                add_vec3(doc, row, "position_m", contact->point);
                add_vec3(doc, row, "normal_force_on_pole_n", contact->normal_force_on_pole);
                add_vec3(doc, row, "normal_impulse_on_pole_ns", contact->normal_impulse_on_pole);
                if (const auto& crush = contact->crush) {
                    auto* result = yyjson_mut_obj_add_obj(doc, row, "crush");
                    yyjson_mut_obj_add_real(doc, result, "elastic_compression_m", crush->elastic_compression);
                    yyjson_mut_obj_add_real(doc, result, "permanent_shortening_m",
                        crush->permanent_shortening[0] + crush->permanent_shortening[1]);
                    yyjson_mut_obj_add_real(doc, result, "plastic_work_j", crush->plastic_work);
                    yyjson_mut_obj_add_real(doc, result, "bottoming_impulse_ns", crush->bottoming_impulse);
                }
            }
            if (o.tip_diameter_m) yyjson_mut_obj_add_real(doc, item, "tip_diameter_m", *o.tip_diameter_m);
            if (!o.pole_housings.empty()) {
                auto* housings = yyjson_mut_obj_add_arr(doc, item, "pole_housings");
                for (const auto& housing : o.pole_housings) {
                    auto* part = yyjson_mut_arr_add_obj(doc, housings);
                    add_vec3(doc, part, "position_m", housing.position_m);
                    add_vec3(doc, part, "size_m", housing.size_m);
                }
            }
            if (!o.pole_tubes.empty()) {
                auto* tubes = yyjson_mut_obj_add_arr(doc, item, "pole_tubes");
                for (const auto& tube : o.pole_tubes) {
                    auto* entry = yyjson_mut_arr_add_obj(doc, tubes);
                    add_vec3(doc, entry, "position_m", tube.position_m);
                    add_vec3(doc, entry, "axis_m", tube.axis_m);
                    yyjson_mut_obj_add_real(doc, entry, "diameter_m", tube.diameter_m);
                }
            }
            if (o.pole_orientation) {
                auto* orientation = yyjson_mut_obj_add_arr(doc, item, "pole_orientation_wxyz");
                for (const auto v : *o.pole_orientation) yyjson_mut_arr_add_real(doc, orientation, clean_zero(v));
            }
            if (o.pole_support) {
                auto* support = yyjson_mut_obj_add_obj(doc, item, "pole_support");
                yyjson_mut_obj_add_real(doc, support, "initial_work_j", o.pole_support->initial_work_j);
                yyjson_mut_obj_add_real(doc, support, "remaining_work_j", o.pole_support->remaining_work_j);
            }
            if (!o.source_agent_id.empty()) yyjson_mut_obj_add_strcpy(doc, item, "source_agent_id", o.source_agent_id.c_str());
            if (!o.source_component_id.empty()) yyjson_mut_obj_add_strcpy(doc, item, "source_component_id", o.source_component_id.c_str());
            add_string_array(doc, item, "blocked_lane_ids", o.blocked_lane_ids);
        }
    }

    write_crash_rows(doc, root, obs.riders, obs.ragdolls);  // V6-01 world-v1: observation.ragdolls[] and riders[], only when present
    if (!obs.waiting_areas.empty()) {
        auto* areas = yyjson_mut_obj_add_obj(doc, root, "waiting_areas");
        for (const auto& [id, slots] : obs.waiting_areas) {
            auto* area = yyjson_mut_obj_add_obj(doc, areas, id.c_str());
            yyjson_mut_obj_add_uint(doc, area, "capacity", slots.size());
            auto* rows = yyjson_mut_obj_add_arr(doc, area, "slots");
            for (const auto& slot : slots) {
                auto* row = yyjson_mut_arr_add_obj(doc, rows);
                yyjson_mut_obj_add_uint(doc, row, "slot", slot.slot);
                add_vec3(doc, row, "position_m", slot.position);
                if (slot.agent.empty()) yyjson_mut_obj_add_null(doc, row, "agent_id");
                else {
                    yyjson_mut_obj_add_strcpy(doc, row, "agent_id", slot.agent.c_str());
                    yyjson_mut_obj_add_strcpy(doc, row, "stage", slot.stage.c_str());
                }
                if (!slot.channel.empty()) yyjson_mut_obj_add_strcpy(doc, row, "channel_id", slot.channel.c_str());
            }
        }
    }
    if (!obs.refuge_occupancy.empty()) {
        auto* rows = yyjson_mut_obj_add_arr(doc, root, "refuge_occupancy");
        for (const auto& refuge : obs.refuge_occupancy) {
            auto* row = yyjson_mut_arr_add_obj(doc, rows);
            yyjson_mut_obj_add_strcpy(doc, row, "refuge_id", refuge.id.c_str());
            yyjson_mut_obj_add_sint(doc, row, "capacity", refuge.capacity);
            yyjson_mut_obj_add_uint(doc, row, "reserved", refuge.reserved.size());
            const auto add_ids = [&](const char* key, const auto& ids) {
                auto* values = yyjson_mut_obj_add_arr(doc, row, key);
                for (const auto& id : ids) yyjson_mut_arr_add_strcpy(doc, values, id.c_str());
            };
            add_ids("reserved_agent_ids", refuge.reserved);
            add_ids("approaching_agent_ids", refuge.approaching);
            add_ids("waiting_agent_ids", refuge.waiting);
        }
    }
    yyjson_mut_val* pending_obj = yyjson_mut_obj_add_obj(doc, root, "pending");
    for (const auto& p : obs.pending) {
        yyjson_mut_val* key = yyjson_mut_strcpy(doc, p.type.c_str());
        yyjson_mut_val* val = yyjson_mut_sint(doc, p.count);
        yyjson_mut_obj_add(pending_obj, key, val);
    }
    return root;
}

yyjson_mut_val* build_events(yyjson_mut_doc* doc, const std::vector<WorldEvent>& events) {
    yyjson_mut_val* arr = yyjson_mut_arr(doc);
    for (const auto& ev : events) {
        yyjson_mut_val* obj = yyjson_mut_arr_add_obj(doc, arr);
        yyjson_mut_obj_add_strcpy(doc, obj, "type", ev.type.c_str());
        if (!ev.parking_facility.empty()) yyjson_mut_obj_add_strcpy(doc,obj,"facility_id",ev.parking_facility.c_str());
        if (ev.emergency_signal) add_emergency_signal(doc, obj, *ev.emergency_signal);
        if (ev.emergency_priority) add_emergency_phase(doc,obj,*ev.emergency_priority);
        if (!ev.transit_stop.empty()) yyjson_mut_obj_add_strcpy(doc,obj,"stop_id",ev.transit_stop.c_str());
        if (ev.transit_ready >= 0) yyjson_mut_obj_add_sint(doc,obj,"ready_tick",ev.transit_ready);
        if (ev.transit_dwell > 0) yyjson_mut_obj_add_sint(doc,obj,"dwell_ticks",ev.transit_dwell);
        if (!ev.remaining_transit_stops.empty()) add_string_array(doc,obj,"remaining_stop_ids",ev.remaining_transit_stops);
        if (ev.capacity_slot >= 0) yyjson_mut_obj_add_int(doc,obj,"slot",ev.capacity_slot);
        if (!ev.route_from_lane_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc,obj,"from_lane_id",ev.route_from_lane_id.c_str());
            yyjson_mut_obj_add_strcpy(doc,obj,"destination_lane_id",ev.route_destination_lane_id.c_str());
            yyjson_mut_obj_add_strcpy(doc,obj,"previous_next_lane_id",ev.route_previous_next_lane_id.c_str());
            yyjson_mut_obj_add_strcpy(doc,obj,"next_lane_id",ev.route_next_lane_id.c_str());
            if (ev.route_saving_s > 0) yyjson_mut_obj_add_real(doc,obj,"estimated_saving_s",ev.route_saving_s);
        }
        if (!ev.emergency_passage.empty()) yyjson_mut_obj_add_strcpy(doc,obj,"passage_id",ev.emergency_passage.c_str());
        if (ev.signal_fault) add_signal_fault(doc,obj,*ev.signal_fault,ev.type == "signal_fault_cleared");
        if (!ev.fail_safe_id.empty()) add_signal_fallback(doc,obj,ev.fail_safe_id,ev.fail_safe_phase,ev.display_overrides);
        if (ev.failure) add_failure(doc,obj,*ev.failure);
        if (!ev.rail_crossing.empty()) yyjson_mut_obj_add_strcpy(doc,obj,"crossing_id",ev.rail_crossing.c_str());
        if (!ev.rail_phase.empty()) yyjson_mut_obj_add_strcpy(doc,obj,"phase",ev.rail_phase.c_str());
        if (!ev.train_id.empty()) yyjson_mut_obj_add_strcpy(doc,obj,"train_id",ev.train_id.c_str());
        if (ev.surface_patch) add_surface_patch(doc,obj,*ev.surface_patch);
        if (ev.recorded_fault) {
            const auto& fault = *ev.recorded_fault;
            yyjson_mut_obj_add_strcpy(doc,obj,"fault_id",fault.id.c_str());
            yyjson_mut_obj_add_strcpy(doc,obj,"component_id",fault.component.c_str());
            yyjson_mut_obj_add_strcpy(doc,obj,"kind",fault.kind.c_str());
            yyjson_mut_obj_add_strcpy(doc,obj,"source",fault.source.c_str());
            if (!fault.sources.empty()) add_string_array(doc,obj,"sources",fault.sources);
            yyjson_mut_obj_add_sint(doc,obj,"fault_time_ns",fault.fault_time);
            yyjson_mut_obj_add_sint(doc,obj,"onset_ns",fault.onset);
            yyjson_mut_obj_add_sint(doc,obj,"detected_time_ns",fault.detected);
        }
        if (!ev.observer_id.empty()) yyjson_mut_obj_add_strcpy(doc,obj,"observer_id",ev.observer_id.c_str());
        if (!ev.target_id.empty()) yyjson_mut_obj_add_strcpy(doc,obj,"target_id",ev.target_id.c_str());
        if (ev.driver_notice_tick >= 0) yyjson_mut_obj_add_sint(doc,obj,"noticed_tick",ev.driver_notice_tick);
        if (ev.type == "driver_hazard_response_started") yyjson_mut_obj_add_real(doc,obj,"max_speed_mps",ev.driver_response_cap);
        if (!ev.emergency_agent_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "emergency_agent_id", ev.emergency_agent_id.c_str());
        }
        if (ev.noticed_tick >= 0) {
            yyjson_mut_obj_add_sint(doc, obj, "noticed_tick", ev.noticed_tick);
            if (ev.ready_tick >= 0) yyjson_mut_obj_add_sint(doc, obj, "ready_tick", ev.ready_tick);
            else yyjson_mut_obj_add_null(doc, obj, "ready_tick");
            yyjson_mut_obj_add_bool(doc, obj, "heard", ev.heard);
            yyjson_mut_obj_add_bool(doc, obj, "seen", ev.seen);
            yyjson_mut_obj_add_bool(doc, obj, "complies", ev.complies);
        }
        if (!ev.agent_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "agent_id", ev.agent_id.c_str());
        }
        if (!ev.agent_type.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "agent_type", ev.agent_type.c_str());
        }
        if (ev.road_incident) {
            const bool cleared = ev.type == "road_incident_cleared";
            add_road_incident(doc, obj, *ev.road_incident, true, cleared);
            if (!cleared) yyjson_mut_obj_add_bool(doc, obj, "updated", ev.incident_updated);
        }
        if (!ev.road_incident_ids.empty()) add_string_array(doc, obj, "incident_ids", ev.road_incident_ids);
        if (!ev.object_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "object_id", ev.object_id.c_str());
        }
        if (!ev.filter_agent_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, ev.type == "filter_pass" ? "passed_agent_id" : "target_agent_id",
                ev.filter_agent_id.c_str());
        }
        if (!ev.reason.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "reason", ev.reason.c_str());
        }
        if (!ev.recovery_class.empty()) yyjson_mut_obj_add_strcpy(doc, obj, "recovery_class", ev.recovery_class.c_str());
        if (ev.has_request_tick) {
            yyjson_mut_obj_add_sint(doc, obj, "request_tick", ev.request_tick);
        }
        if (ev.boundary_external) {
            yyjson_mut_obj_add_bool(doc, obj, "boundary_external", true);
        }
        if (!ev.stop_control_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "stop_control_id", ev.stop_control_id.c_str());
        }
        if (!ev.all_way_stop_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "all_way_stop_id", ev.all_way_stop_id.c_str());
        }
        if (ev.stopped_ticks > 0) yyjson_mut_obj_add_sint(doc, obj, "stopped_ticks", ev.stopped_ticks);
        if (ev.has_yellow) {  // v0.9 T12
            if (ev.type == "yellow_decision") {
                yyjson_mut_obj_add_real(doc, obj, "speed_mps", clean_zero(ev.yd_speed_mps));
                yyjson_mut_obj_add_real(doc, obj, "distance_m", clean_zero(ev.yd_distance_m));
                yyjson_mut_obj_add_real(doc, obj, "braking_distance_m", clean_zero(ev.yd_stop_distance_m));
                yyjson_mut_obj_add_real(doc, obj, "time_to_line_s", clean_zero(ev.yd_ttl_s));
                if (ev.reason == "critical_time") yyjson_mut_obj_add_real(doc, obj, "critical_time_s", clean_zero(ev.yd_critical_s));
            }
        }
        if (ev.has_queue_start) {  // v0.9 T11
            if (ev.type == "queue_start_position") {
                yyjson_mut_obj_add_sint(doc, obj, "green_tick", ev.qs_green_tick);
                yyjson_mut_obj_add_sint(doc, obj, "position", ev.qs_position);
                yyjson_mut_obj_add_strcpy(doc, obj, "position_group", ev.qs_group.c_str());
                if (ev.qs_has_leader) yyjson_mut_obj_add_strcpy(doc, obj, "leader_id", ev.qs_leader_id.c_str());
                else yyjson_mut_obj_add_null(doc, obj, "leader_id");
                yyjson_mut_obj_add_real(doc, obj, "delay_s", clean_zero(ev.qs_delay_s));
            }
            if (ev.type == "queue_start_release") {
                yyjson_mut_obj_add_strcpy(doc, obj, "base", ev.qs_base.c_str());
                yyjson_mut_obj_add_sint(doc, obj, "base_tick", ev.qs_base_tick);
                yyjson_mut_obj_add_sint(doc, obj, "ready_tick", ev.qs_ready_tick);
            } else {
                yyjson_mut_obj_add_sint(doc, obj, "delay_ticks", ev.qs_delay_ticks);
            }
        }
        if (!ev.roadside_stop_kind.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "roadside_stop_kind", ev.roadside_stop_kind.c_str());
        }
        if (!ev.crosswalk_id.empty()) yyjson_mut_obj_add_strcpy(doc, obj, "crosswalk_id", ev.crosswalk_id.c_str());
        if (!ev.compliance_decision.empty()) yyjson_mut_obj_add_strcpy(doc,obj,"decision",ev.compliance_decision.c_str());
        if (!ev.entry_source.empty()) yyjson_mut_obj_add_strcpy(doc,obj,"entry_source",ev.entry_source.c_str());
        if (!ev.signal_state.empty()) yyjson_mut_obj_add_strcpy(doc, obj, "signal_state", ev.signal_state.c_str());
        if (!ev.movement_ids.empty()) add_string_array(doc, obj, "movement_ids", ev.movement_ids);
        if (!ev.section_id.empty()) yyjson_mut_obj_add_strcpy(doc, obj, "section_id", ev.section_id.c_str());
        if (!ev.joint_control_id.empty()) yyjson_mut_obj_add_strcpy(doc, obj, "joint_control_id", ev.joint_control_id.c_str());
        if (!ev.control_source.empty()) yyjson_mut_obj_add_strcpy(doc, obj, "control_source", ev.control_source.c_str());
        if (!ev.waiting_area_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "waiting_area_id", ev.waiting_area_id.c_str());
            if (ev.decision_lane_id.empty()) yyjson_mut_obj_add_uint(doc, obj, "slot", ev.waiting_slot);
            if (!ev.channel_id.empty()) yyjson_mut_obj_add_strcpy(doc, obj, "channel_id", ev.channel_id.c_str());
            if (!ev.target_channel_id.empty()) {
                yyjson_mut_obj_add_strcpy(doc, obj, "target_channel_id", ev.target_channel_id.c_str());
                yyjson_mut_obj_add_uint(doc, obj, "target_slot", ev.target_waiting_slot);
            }
            if (!ev.decision_lane_id.empty()) {
                yyjson_mut_obj_add_strcpy(doc, obj, "decision_lane_id", ev.decision_lane_id.c_str());
                yyjson_mut_obj_add_strcpy(doc, obj, "previous_channel_id", ev.previous_channel_id.c_str());
            }
        }
        if (!ev.junction_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "junction_id", ev.junction_id.c_str());
        }
        if (!ev.movement_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "movement_id", ev.movement_id.c_str());
        }
        if (!ev.signal_group_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "signal_group_id", ev.signal_group_id.c_str());
        }
        if (!ev.stop_line_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "stop_line_id", ev.stop_line_id.c_str());
        }
        if (ev.has_location) {
            add_location(doc, obj, ev.location);
        } else if (!ev.lane_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "lane_id", ev.lane_id.c_str());
        }
        if (ev.has_s_m || ev.has_safety_brake) {
            yyjson_mut_obj_add_real(doc, obj, "s_m", clean_zero(ev.s_m));
        }
        if (ev.has_safety_brake) {
            yyjson_mut_obj_add_real(doc, obj, "speed_before_mps", clean_zero(ev.speed_before_mps));
            yyjson_mut_obj_add_real(doc, obj, "braking_limit_mps2", clean_zero(ev.braking_limit_mps2));
            yyjson_mut_obj_add_real(doc, obj, "planned_travel_m", clean_zero(ev.planned_travel_m));
            yyjson_mut_obj_add_real(doc, obj, "allowed_travel_m", clean_zero(ev.allowed_travel_m));
        }
        if (ev.type == "gap_intrusion") {
            yyjson_mut_obj_add_real(doc, obj, "planned_travel_m", clean_zero(ev.planned_travel_m));
            yyjson_mut_obj_add_real(doc, obj, "allowed_travel_m", clean_zero(ev.allowed_travel_m));
        }
        if (ev.type == "interaction_perceived" || ev.type == "interaction_intrusion" || ev.type == "interaction_sidestep") {
            yyjson_mut_obj_add_strcpy(doc, obj, "other_id", ev.other_id.c_str());
        }
        if (ev.intrusion) {
            yyjson_mut_obj_add_real(doc, obj, "predicted_intrusion_m", clean_zero(ev.intrusion->predicted_edge));
            yyjson_mut_obj_add_real(doc, obj, "inward_speed_mps", clean_zero(ev.intrusion->inward_speed));
        }
        if (!ev.overrun_source.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "source", ev.overrun_source.c_str());
            yyjson_mut_obj_add_strcpy(doc, obj, "constraint_id", ev.constraint_id.c_str());
            if (!ev.other_id.empty()) yyjson_mut_obj_add_strcpy(doc, obj, "other_id", ev.other_id.c_str());
            yyjson_mut_obj_add_str(doc, obj, "onset", ev.overrun_exogenous ? "exogenous" : "model");
            yyjson_mut_obj_add_bool(doc, obj, "physical", ev.overrun_physical);
            yyjson_mut_obj_add_bool(doc, obj, "counts_as_collision", ev.overrun_physical || ev.overrun_exogenous);
            yyjson_mut_obj_add_real(doc, obj, "speed_before_mps", clean_zero(ev.speed_before_mps));
            yyjson_mut_obj_add_real(doc, obj, "capability_mps2", clean_zero(ev.braking_limit_mps2));
            yyjson_mut_obj_add_real(doc, obj, "contact_room_m", clean_zero(ev.contact_room_m));
            if (!ev.light.empty()) yyjson_mut_obj_add_strcpy(doc, obj, "light", ev.light.c_str());
        }
        if (ev.yield_gap_m) yyjson_mut_obj_add_real(doc, obj, "gap_m", clean_zero(*ev.yield_gap_m));
        if (ev.yield_gap_s) yyjson_mut_obj_add_real(doc, obj, "gap_s", clean_zero(*ev.yield_gap_s));
        if (ev.yield_required_gap_s) yyjson_mut_obj_add_real(doc, obj, "required_gap_s", clean_zero(*ev.yield_required_gap_s));
        if (ev.yield_required_decel_mps2) yyjson_mut_obj_add_real(doc, obj, "required_decel_mps2", clean_zero(*ev.yield_required_decel_mps2));
        if (!ev.zone_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "zone_id", ev.zone_id.c_str());
        }
        if (!ev.source_lane_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "source_lane_id", ev.source_lane_id.c_str());
        }
        if (!ev.target_lane_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "target_lane_id", ev.target_lane_id.c_str());
        }
        if (!ev.approach_lane_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "approach_lane_id", ev.approach_lane_id.c_str());
        }
        if (!ev.restriction_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "restriction_id", ev.restriction_id.c_str());
        }
        if (ev.has_source_s) {
            yyjson_mut_obj_add_real(doc, obj, "source_s_m", clean_zero(ev.source_s_m));
        }
        if (ev.has_preview_source_s) {
            yyjson_mut_obj_add_real(doc, obj, "preview_source_s_m", clean_zero(ev.preview_source_s_m));
        }
        if (!ev.trigger.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "trigger", ev.trigger.c_str());
        }
        if (!ev.lead_vehicle_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "lead_vehicle_id", ev.lead_vehicle_id.c_str());
        }
        if (!ev.obstruction_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "obstruction_id", ev.obstruction_id.c_str());
        }
        if (!ev.marking_crossing.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "marking_crossing", ev.marking_crossing.c_str());
        }
        if (!ev.decision_source.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "decision_source", ev.decision_source.c_str());
        }
        if (!ev.decision.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "decision", ev.decision.c_str());
        }
        if (!ev.blocker_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "blocker_id", ev.blocker_id.c_str());
        }
        if (ev.has_gap_info) {
            yyjson_mut_obj_add_real(doc, obj, "gap_m", clean_zero(ev.gap_m));
            yyjson_mut_obj_add_real(doc, obj, "required_gap_m", clean_zero(ev.required_gap_m));
        }
        if (!ev.restriction_ids.empty()) {
            add_string_array(doc, obj, "restriction_ids", ev.restriction_ids);
        }
        if (ev.has_speed_mps || ev.has_lateral_entry) {
            yyjson_mut_obj_add_real(doc, obj, "speed_mps", clean_zero(ev.speed_mps));
        }
        if (!ev.commitment_policy.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "commitment_policy", ev.commitment_policy.c_str());
        }
        if (ev.has_transfer_distance) {
            yyjson_mut_obj_add_real(doc, obj, "transfer_distance_m", clean_zero(ev.transfer_distance_m));
        }
        if (ev.has_max_lateral_speed) {
            yyjson_mut_obj_add_real(doc, obj, "maximum_lateral_speed_mps", clean_zero(ev.maximum_lateral_speed_mps));
        }
        if (ev.has_source_closing_speed) {
            yyjson_mut_obj_add_real(doc, obj, "source_closing_speed_mps", clean_zero(ev.source_closing_speed_mps));
        }
        if (ev.has_lateral_entry) {
            yyjson_mut_obj_add_real(doc, obj, "max_entry_speed_mps", clean_zero(ev.max_entry_speed_mps));
            if (ev.pacing) {
                yyjson_mut_obj_add_bool(doc, obj, "pacing", true);
            }
        }
        if (ev.has_position) {
            add_vec3(doc, obj, "position_m", ev.position_m);
        }
        if (ev.type == "guardrail_contact_start") {
            yyjson_mut_obj_add_sint(doc, obj, "contact_time_ns", ev.contact_time_ns);
            yyjson_mut_obj_add_real(doc, obj, "closing_speed_mps", clean_zero(ev.closing_speed_mps));
            yyjson_mut_obj_add_real(doc, obj, "relative_speed_mps", clean_zero(ev.relative_speed_mps));
        }
        if (ev.guardrail_joint_failure) {
            const auto& failure = *ev.guardrail_joint_failure;
            auto* sections = yyjson_mut_obj_add_arr(doc, obj, "section_ids");
            for (const auto& id : failure.section_ids) yyjson_mut_arr_add_strcpy(doc, sections, id.c_str());
            yyjson_mut_obj_add_sint(doc, obj, "failure_time_ns", failure.time_ns);
            if (const auto& bend = failure.released_bend) {
                yyjson_mut_obj_add_strcpy(doc, obj, "source", ev.source.c_str());
                yyjson_mut_obj_add_real(doc, obj, "joint_moment_nm", clean_zero(bend->moment));
                yyjson_mut_obj_add_real(doc, obj, "joint_rotation_rad", clean_zero(bend->angle));
                yyjson_mut_obj_add_real(doc, obj, "joint_permanent_rotation_rad", clean_zero(bend->permanent_angle));
                yyjson_mut_obj_add_real(doc, obj, "joint_plastic_work_j", bend->dissipated_energy);
                yyjson_mut_obj_add_real(doc, obj, "joint_fracture_work_j", failure.fracture_work_j);
            } else if (const auto& bend = failure.spatial_bend) {
                yyjson_mut_obj_add_strcpy(doc, obj, "source", ev.source.c_str());
                add_vec3(doc, obj, "joint_material_rotation_xyz_rad", bend->angle);
                add_vec3(doc, obj, "joint_material_permanent_rotation_xyz_rad", bend->permanent_angle);
                add_vec3(doc, obj, "joint_material_moment_xyz_nm", bend->moment);
                yyjson_mut_obj_add_real(doc, obj, "joint_plastic_work_j", bend->dissipated_energy);
                yyjson_mut_obj_add_real(doc, obj, "joint_fracture_work_j", failure.fracture_work_j);
            } else {
                if (!ev.source.empty()) yyjson_mut_obj_add_strcpy(doc, obj, "source", ev.source.c_str());
                yyjson_mut_obj_add_real(doc, obj, "joint_force_n", failure.force_n);
                yyjson_mut_obj_add_real(doc, obj, "joint_extension_m", failure.extension_m);
            }
            yyjson_mut_obj_add_real(doc, obj, "joint_stored_energy_j", failure.stored_energy_j);
        }
        if (ev.guardrail_post_failure) {
            const auto& failure = *ev.guardrail_post_failure;
            yyjson_mut_obj_add_sint(doc, obj, "failure_time_ns", failure.time_ns);
            yyjson_mut_obj_add_real(doc, obj, "post_force_n", failure.force_n);
            yyjson_mut_obj_add_real(doc, obj, "post_deflection_m", failure.deflection_m);
            yyjson_mut_obj_add_real(doc, obj, "post_stored_energy_j", failure.stored_energy_j);
        }
        if (ev.guardrail_post_crack) {
            const auto& crack = *ev.guardrail_post_crack;
            yyjson_mut_obj_add_sint(doc, obj, "crack_time_ns", crack.time_ns);
            yyjson_mut_obj_add_strcpy(doc, obj, "post_crack_axis", crack.axis == GuardrailPostAxis::weak ? "weak" : "strong");
            yyjson_mut_obj_add_real(doc, obj, "post_force_n", crack.force_n);
            yyjson_mut_obj_add_real(doc, obj, "post_deflection_m", crack.deflection_m);
        }
        if (ev.guardrail_panel_fold) {
            const auto& value = *ev.guardrail_panel_fold;
            const auto& fold = value.fold;
            yyjson_mut_obj_add_sint(doc, obj, "contact_time_ns", value.time_ns);
            yyjson_mut_obj_add_real(doc, obj, "panel_fold_work_j", value.work_j);
            yyjson_mut_obj_add_real(doc, obj, "panel_fold_depth_m", std::max(std::abs(fold.lower_offset), std::abs(fold.upper_offset)));
            yyjson_mut_obj_add_real(doc, obj, "panel_fold_station_m", fold.station);
        }
        if (ev.wheel_assembly_release) {
            const auto& release = *ev.wheel_assembly_release;
            yyjson_mut_obj_add_sint(doc, obj, "release_time_ns", release.time_ns);
            yyjson_mut_obj_add_strcpy(doc, obj, "source_agent_id", ev.agent_id.c_str());
            yyjson_mut_obj_add_strcpy(doc, obj, "source_component_id", release.component_id.c_str());
            yyjson_mut_obj_add_real(doc, obj, "mass_kg", release.mass_kg);
            if (release.center) add_vec3(doc, obj, "wheel_center_m", *release.center);
            if (release.angular_velocity) add_vec3(doc, obj, "wheel_angular_velocity_rad_s", *release.angular_velocity);
        }
        if (ev.guardrail_release) {
            yyjson_mut_obj_add_sint(doc, obj, "release_time_ns", ev.guardrail_release->time_ns);
            yyjson_mut_obj_add_real(doc, obj, "released_support_energy_j", ev.guardrail_release->released_support_energy_j);
            if (!ev.guardrail_release->section_ids.empty()) add_string_array(doc, obj, "section_ids", ev.guardrail_release->section_ids);
            if (ev.guardrail_release->capture_loss_j) yyjson_mut_obj_add_real(doc, obj, "rigid_capture_loss_j", *ev.guardrail_release->capture_loss_j);
            if (ev.guardrail_release->joint_capture_loss_j) yyjson_mut_obj_add_real(doc, obj, "joint_capture_loss_j", *ev.guardrail_release->joint_capture_loss_j);
        }
        if (ev.has_velocity) {
            add_vec3(doc, obj, "velocity_mps", ev.velocity_mps);
        }
        if (ev.has_takeover) {
            yyjson_mut_obj_add_bool(doc, obj, "takeover", ev.takeover);
        }
        if (!ev.physics_state.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "physics_state", ev.physics_state.c_str());
        }
        if (!ev.rider_outcome.empty()) yyjson_mut_obj_add_strcpy(doc, obj, "outcome", ev.rider_outcome.c_str());
        if (ev.type == "vehicle_physics_motion" || ev.type == "vehicle_disabled" ||
            ev.type == "vehicle_cleared" || ev.type == "physics_object_spawned" ||
            ev.type == "physics_object_motion" || !ev.blocked_lane_ids.empty()) {
            add_string_array(doc, obj, "blocked_lane_ids", ev.blocked_lane_ids);
        }
        if (!ev.swept_blocked_lane_ids.empty()) {
            add_string_array(doc, obj, "swept_blocked_lane_ids", ev.swept_blocked_lane_ids);
        }
        if (ev.type == "merge_standoff") add_string_array(doc, obj, "agent_ids", ev.standoff_agent_ids);
        if (ev.is_contact || ev.type == "tolerated_touch" || ev.type == "guardrail_tread_load") {
            yyjson_mut_val* aids = yyjson_mut_obj_add_arr(doc, obj, "agent_ids");
            yyjson_mut_arr_add_strcpy(doc, aids, ev.agent_ids[0].c_str());
            yyjson_mut_arr_add_strcpy(doc, aids, ev.agent_ids[1].c_str());
        }
        if (ev.type == "tolerated_touch") {
            yyjson_mut_obj_add_strcpy(doc, obj, "condition", ev.condition.c_str());
            yyjson_mut_obj_add_real(doc, obj, "penetration_m", clean_zero(ev.penetration_m));
            yyjson_mut_obj_add_real(doc, obj, "normal_speed_mps", clean_zero(ev.normal_speed_mps));
            yyjson_mut_obj_add_bool(doc, obj, "counts_as_collision", false);
        }
        if (ev.is_contact || ev.type == "guardrail_tread_load" || ev.type == "articulation_self_contact" || ev.type == "articulation_ground_contact" ||
            ev.type == "vehicle_ground_contact" || ev.type == "wheel_ground_contact") {
            if (!ev.contact_parts[0].empty() || !ev.contact_parts[1].empty()) {
                auto* parts = yyjson_mut_obj_add_arr(doc, obj, "contact_parts");
                for (const auto& part : ev.contact_parts) {
                    if (part.empty()) yyjson_mut_arr_add_null(doc, parts);
                    else yyjson_mut_arr_add_strcpy(doc, parts, part.c_str());
                }
            }
            if (ev.contact_onset) yyjson_mut_obj_add_str(doc, obj, "onset", ev.contact_onset);
            if (ev.no_consequence) yyjson_mut_obj_add_str(doc, obj, "consequence", "none");
            if (ev.has_normal_xy) {
                yyjson_mut_val* nrm = yyjson_mut_obj_add_arr(doc, obj, "normal_xy");
                yyjson_mut_arr_add_real(doc, nrm, clean_zero(ev.normal_xy[0]));
                yyjson_mut_arr_add_real(doc, nrm, clean_zero(ev.normal_xy[1]));
            }
            if (ev.normal_xyz) add_vec3(doc, obj, "normal_xyz", *ev.normal_xyz);
            yyjson_mut_obj_add_strcpy(doc, obj, "kind", ev.kind.c_str());
            yyjson_mut_obj_add_sint(doc, obj, "contact_time_ns", ev.contact_time_ns);
            yyjson_mut_obj_add_real(doc, obj, "relative_speed_mps", clean_zero(ev.relative_speed_mps));
            if (ev.has_closing_speed) {
                yyjson_mut_obj_add_real(doc, obj, "closing_speed_mps", clean_zero(ev.closing_speed_mps));
            }
            if (ev.has_normal_impulse) {
                yyjson_mut_obj_add_real(doc, obj, "normal_impulse_ns", clean_zero(ev.normal_impulse_ns));
            }
            if (ev.has_tangent_impulse) {
                yyjson_mut_obj_add_real(doc, obj, "tangent_impulse_ns", clean_zero(ev.tangent_impulse_ns));
            }
            if (ev.has_dissipated_energy) {
                yyjson_mut_obj_add_real(doc, obj, "dissipated_energy_j", clean_zero(ev.dissipated_energy_j));
            }
            if (const auto& tyre = ev.tyre_contact) {
                auto* sample = yyjson_mut_obj_add_obj(doc, obj, "tyre_contact");
                yyjson_mut_obj_add_real(doc, sample, "interval_s", tyre->interval_s);
                yyjson_mut_obj_add_real(doc, sample, "compression_m", tyre->compression_m);
                yyjson_mut_obj_add_real(doc, sample, "predicted_compression_m", tyre->predicted_compression_m);
                yyjson_mut_obj_add_real(doc, sample, "elastic_energy_change_j", clean_zero(tyre->elastic_energy_change_j));
                yyjson_mut_obj_add_real(doc, sample, "bottoming_work_j", tyre->bottoming_work_j);
            }
            if (!ev.severity.empty()) {
                yyjson_mut_obj_add_strcpy(doc, obj, "severity", ev.severity.c_str());
            }
            if (!ev.source.empty()) {
                yyjson_mut_obj_add_strcpy(doc, obj, "source", ev.source.c_str());
            }
            if (ev.contact_pulse) {
                const auto& pulse = *ev.contact_pulse;
                auto* item = yyjson_mut_obj_add_obj(doc, obj, "contact_pulse");
                yyjson_mut_obj_add_real(doc, item, "duration_s", pulse.duration_s);
                yyjson_mut_obj_add_real(doc, item, "peak_compression_m", pulse.peak_compression_m);
                yyjson_mut_obj_add_bool(doc, item, "interrupted", !pulse.residual_compression_m.has_value());
                if (pulse.residual_compression_m) yyjson_mut_obj_add_real(doc, item, "residual_compression_m", *pulse.residual_compression_m);
                if (pulse.last_load_time_ns) yyjson_mut_obj_add_sint(doc, item, "last_load_time_ns", *pulse.last_load_time_ns);
                if (pulse.subsequent_pole_impact) yyjson_mut_obj_add_bool(doc, item, "subsequent_pole_impact", true);
                if (pulse.tangent_friction_work_j) yyjson_mut_obj_add_real(doc, item, "tangent_friction_work_j", *pulse.tangent_friction_work_j);
                if (ev.permanent_shortening_m) {
                    auto* shortening = yyjson_mut_obj_add_arr(doc, item, "permanent_shortening_m");
                    for (const double value : *ev.permanent_shortening_m) yyjson_mut_arr_add_real(doc, shortening, value);
                }
            }
            if (ev.breakaway_work_j) yyjson_mut_obj_add_real(doc, obj, "breakaway_work_j", *ev.breakaway_work_j);
            if (ev.breakaway_compression_s) yyjson_mut_obj_add_real(doc, obj, "breakaway_compression_s", *ev.breakaway_compression_s);
            if (ev.breakaway_support_damage_j) yyjson_mut_obj_add_real(doc, obj, "breakaway_support_damage_j", *ev.breakaway_support_damage_j);
            if (const auto& direct = ev.guardrail_post_contact) {
                auto* row = yyjson_mut_obj_add_obj(doc, obj, "guardrail_post_contact");
                yyjson_mut_obj_add_real(doc, row, "duration_s", direct->duration_s);
                yyjson_mut_obj_add_real(doc, row, "peak_deflection_m", direct->peak_deflection_m);
                if (direct->reference_height_m) {
                    yyjson_mut_obj_add_real(doc, row, "contact_height_m", direct->contact_height_m);
                    yyjson_mut_obj_add_real(doc, row, "reference_height_m", *direct->reference_height_m);
                }
                if (direct->wheel_separation_work_j) {
                    yyjson_mut_obj_add_real(doc, row, "wheel_separation_work_j", *direct->wheel_separation_work_j);
                }
            }
            if (ev.guardrail_deflection) {
                const auto& rail = *ev.guardrail_deflection;
                auto* item = yyjson_mut_obj_add_obj(doc, obj, "guardrail_deflection");
                yyjson_mut_obj_add_real(doc, item, "duration_s", rail.duration_s);
                yyjson_mut_obj_add_real(doc, item, "peak_deflection_m", rail.peak_deflection_m);
                yyjson_mut_obj_add_real(doc, item, "working_width_m", rail.working_width_m);
                if (rail.installation_peak_deflection_m) {
                    yyjson_mut_obj_add_real(doc, item, "installation_peak_deflection_m", *rail.installation_peak_deflection_m);
                }
                if (rail.installation_working_width_m) {
                    yyjson_mut_obj_add_real(doc, item, "installation_working_width_m", *rail.installation_working_width_m);
                }
                const char* end_reason = nullptr;
                switch (rail.termination) {
                    case GuardrailTermination::unspecified: break;
                    case GuardrailTermination::unloaded: end_reason = "unloaded"; break;
                    case GuardrailTermination::rail_end: end_reason = "rail_end"; break;
                    case GuardrailTermination::support_failure: end_reason = "support_failure"; break;
                    case GuardrailTermination::interrupted: end_reason = "interrupted"; break;
                }
                if (end_reason) {
                    yyjson_mut_obj_add_str(doc, item, "end_reason", end_reason);
                    yyjson_mut_obj_add_real(doc, item, "spring_energy_dissipated_j", clean_zero(rail.spring_energy_dissipated_j));
                }
                if (rail.adjacent_sections > 0) {
                    if (!rail.transferred_energy_j) yyjson_mut_obj_add_real(doc, item, "adjacent_stiffness_n_per_m", rail.adjacent_stiffness_n_per_m);
                    yyjson_mut_obj_add_uint(doc, item, "adjacent_sections", rail.adjacent_sections);
                }
                if (rail.transferred_energy_j) {
                    yyjson_mut_obj_add_str(doc, item, "model", "dynamic");
                    yyjson_mut_obj_add_real(doc, item, "transferred_energy_j", clean_zero(*rail.transferred_energy_j));
                }
                if (rail.plastic_work_j) yyjson_mut_obj_add_real(doc, item, "plastic_work_j", clean_zero(*rail.plastic_work_j));
                yyjson_mut_obj_add_bool(doc, item, "interrupted", rail.interrupted);
                if (rail.residual_deflection_m) yyjson_mut_obj_add_real(doc, item, "residual_deflection_m", *rail.residual_deflection_m);
            }
            if (ev.has_contact_damage) {
                yyjson_mut_val* darr = yyjson_mut_obj_add_arr(doc, obj, "damage");
                for (std::size_t i = 0; i < 2; ++i) {
                    const auto& cd = ev.contact_damage[i];
                    if (!cd.present) {
                        yyjson_mut_arr_add_null(doc, darr);
                    } else {
                        yyjson_mut_val* dobj = yyjson_mut_arr_add_obj(doc, darr);
                        yyjson_mut_obj_add_strcpy(doc, dobj, "zone", cd.zone.c_str());
                        yyjson_mut_obj_add_real(doc, dobj, "crush_m", clean_zero(cd.crush_m));
                        yyjson_mut_obj_add_real(doc, dobj, "energy_j", clean_zero(cd.energy_j));
                        yyjson_mut_obj_add_real(doc, dobj, "delta_v_mps", clean_zero(cd.delta_v_mps));
                        yyjson_mut_obj_add_bool(doc, dobj, "disabled", cd.disabled);
                        if (cd.has_newly_disabled) {
                            yyjson_mut_obj_add_bool(doc, dobj, "newly_disabled", cd.newly_disabled);
                        }
                    }
                }
            }
        } else if (!ev.kind.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "kind", ev.kind.c_str());
        }
        if (ev.has_marking_crossing_info) {
            yyjson_mut_obj_add_real(doc, obj, "marking_fraction", clean_zero(ev.marking_fraction));
            yyjson_mut_obj_add_real(doc, obj, "step_fraction", clean_zero(ev.step_fraction));
        }
        if (!ev.requested_exit_lane_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "requested_exit_lane_id", ev.requested_exit_lane_id.c_str());
        }
        if (!ev.continuation_lane_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "continuation_lane_id", ev.continuation_lane_id.c_str());
        }
        if (!ev.destination_group_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "destination_group_id", ev.destination_group_id.c_str());
        }
        if (!ev.preferred_end_lane_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "preferred_end_lane_id", ev.preferred_end_lane_id.c_str());
        }
        if (!ev.assigned_end_lane_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "assigned_end_lane_id", ev.assigned_end_lane_id.c_str());
        }
        if (!ev.end_lane_id.empty()) {
            yyjson_mut_obj_add_strcpy(doc, obj, "end_lane_id", ev.end_lane_id.c_str());
        }
        yyjson_mut_obj_add_sint(doc, obj, "decision_tick", ev.decision_tick);
        yyjson_mut_obj_add_sint(doc, obj, "tick", ev.tick);
    }
    return arr;
}

yyjson_mut_val* build_applied_actions(yyjson_mut_doc* doc, const std::vector<AppliedActionEntry>& applied) {
    yyjson_mut_val* obj = yyjson_mut_obj(doc);
    for (const auto& entry : applied) {
        yyjson_mut_val* key = yyjson_mut_strcpy(doc, entry.agent_id.c_str());
        yyjson_mut_val* val = yyjson_mut_obj(doc);
        yyjson_mut_obj_add_real(doc, val, "speed_mps", clean_zero(entry.speed_mps));
        yyjson_mut_obj_add_real(doc, val, "acceleration_mps2", clean_zero(entry.acceleration_mps2));
        if (entry.has_requested_speed_cap) {
            yyjson_mut_obj_add_real(doc, val, "requested_speed_cap_mps", clean_zero(entry.requested_speed_cap_mps));
        }
        if (entry.arbiter_speed_cap_mps) {
            yyjson_mut_obj_add_real(doc, val, "arbiter_speed_cap_mps", clean_zero(*entry.arbiter_speed_cap_mps));
        }
        if (entry.has_requested_acceleration) {
            yyjson_mut_obj_add_real(doc, val, "requested_acceleration_mps2", clean_zero(entry.requested_acceleration_mps2));
        }
        if (entry.has_requested_target_speed) {
            yyjson_mut_obj_add_real(doc, val, "requested_target_speed_mps", clean_zero(entry.requested_target_speed_mps));
        }
        if (entry.interaction_scalar) yyjson_mut_obj_add_str(doc, val, "longitudinal_path", "scalar");
        if (entry.requested_lateral_offset_m) {
            yyjson_mut_obj_add_real(doc, val, "requested_lateral_offset_m", clean_zero(*entry.requested_lateral_offset_m));
            yyjson_mut_obj_add_real(doc, val, "lateral_offset_m", clean_zero(entry.lateral_offset_m));
            yyjson_mut_obj_add_bool(doc, val, "lateral_rate_limited", entry.lateral_rate_limited);
        }
        if (!entry.reason.empty()) {
            yyjson_mut_obj_add_strcpy(doc, val, "reason", entry.reason.c_str());
        }
        if (entry.has_lane_change_request) {
            yyjson_mut_val* lcr = yyjson_mut_obj_add_obj(doc, val, "lane_change_request");
            yyjson_mut_obj_add_strcpy(doc, lcr, "zone_id", entry.lane_change_request_zone_id.c_str());
            yyjson_mut_obj_add_strcpy(doc, lcr, "status", entry.lane_change_request_status.c_str());
            if (!entry.lane_change_request_reason.empty()) {
                yyjson_mut_obj_add_strcpy(doc, lcr, "reason", entry.lane_change_request_reason.c_str());
            }
        }
        yyjson_mut_obj_add(obj, key, val);
    }
    return obj;
}

yyjson_mut_val* build_boundary(yyjson_mut_doc* doc, const BoundaryResult& b) {
    yyjson_mut_val* obj = yyjson_mut_obj(doc);
    yyjson_mut_val* req_arr = yyjson_mut_obj_add_arr(doc, obj, "requested");
    for (const auto& r : b.requested) {
        yyjson_mut_val* item = yyjson_mut_arr_add_obj(doc, req_arr);
        yyjson_mut_obj_add_strcpy(doc, item, "id", r.id.c_str());
        yyjson_mut_obj_add_strcpy(doc, item, "status", r.status.c_str());
    }
    add_string_array(doc, obj, "entered", b.entered);
    yyjson_mut_val* ex_arr = yyjson_mut_obj_add_arr(doc, obj, "exited");
    for (const auto& e : b.exited) {
        yyjson_mut_val* item = yyjson_mut_arr_add_obj(doc, ex_arr);
        yyjson_mut_obj_add_strcpy(doc, item, "id", e.id.c_str());
        yyjson_mut_obj_add_sint(doc, item, "tick", e.tick);
        if (!e.lane_id.empty()) yyjson_mut_obj_add_strcpy(doc, item, "lane_id", e.lane_id.c_str());
        yyjson_mut_obj_add_real(doc, item, "s_m", clean_zero(e.s_m));
        yyjson_mut_obj_add_real(doc, item, "speed_mps", clean_zero(e.speed_mps));
        add_vec3(doc, item, "position_m", e.position_m);
    }
    if (!b.removed.empty()) {
        yyjson_mut_val* rem_arr = yyjson_mut_obj_add_arr(doc, obj, "removed");
        for (const auto& r : b.removed) {
            yyjson_mut_val* item = yyjson_mut_arr_add_obj(doc, rem_arr);
            yyjson_mut_obj_add_strcpy(doc, item, "id", r.id.c_str());
            yyjson_mut_obj_add_sint(doc, item, "tick", r.tick);
            yyjson_mut_obj_add_strcpy(doc, item, "reason", r.reason.c_str());
        }
    }
    return obj;
}

MutDocPtr build_scene(const Scenario& scenario) {
    MutDocPtr doc(yyjson_mut_doc_new(nullptr));
    yyjson_mut_val* root = yyjson_mut_obj(doc.get());
    yyjson_mut_doc_set_root(doc.get(), root);
    yyjson_mut_obj_add_str(doc.get(), root, "type", "scene");
    yyjson_mut_obj_add_int(doc.get(), root, "protocol_version", 1);
    yyjson_mut_obj_add_val(
        doc.get(), root, "manifest",
        yyjson_val_mut_copy(doc.get(), yyjson_doc_get_root(scenario.manifest_doc.get())));
    yyjson_mut_obj_add_val(
        doc.get(), root, "map",
        yyjson_val_mut_copy(doc.get(), yyjson_doc_get_root(scenario.map_doc.get())));
    if (scenario.range_sensor_doc) {
        yyjson_mut_obj_add_val(doc.get(),root,"range_sensors",
            yyjson_val_mut_copy(doc.get(),yyjson_doc_get_root(scenario.range_sensor_doc.get())));
    }
    if (scenario.parking_doc && !scenario.parking_facilities.empty()) {
        yyjson_mut_obj_add_val(doc.get(),root,"parking_facilities",
            yyjson_val_mut_copy(doc.get(),yyjson_obj_get(yyjson_doc_get_root(scenario.parking_doc.get()),"facilities")));
    }
    // Design 2026-12-26 extension protocols 3.7: mass and crush are the class's, so a crash result is not the model's.
    if (scenario.vehicle_variants.present) {
        yyjson_mut_val* ids = yyjson_mut_arr(doc.get());
        for (const auto& [id, model] : scenario.vehicle_variants.table) yyjson_mut_arr_add_strcpy(doc.get(), ids, id.c_str());
        yyjson_mut_obj_add_val(doc.get(), root, "variants_with_class_mass", ids);
    }
    return doc;
}

void write_scene_line(const Scenario& scenario, std::FILE* out) { write_mut_doc_line(build_scene(scenario).get(), out); }

MutDocPtr build_frame(
    const Observation& obs,
    const std::vector<WorldEvent>& events,
    const std::vector<AppliedActionEntry>& applied,
    const BoundaryResult* boundary,
    bool done,
    const std::string& end_reason,
    const std::vector<SignalStateSnapshot>* previous_signals) {
    MutDocPtr doc(yyjson_mut_doc_new(nullptr));
    yyjson_mut_val* root = yyjson_mut_obj(doc.get());
    yyjson_mut_doc_set_root(doc.get(), root);
    yyjson_mut_obj_add_str(doc.get(), root, "type", "frame");
    yyjson_mut_obj_add_val(doc.get(), root, "observation", build_observation(doc.get(), obs, previous_signals));
    yyjson_mut_obj_add_val(doc.get(), root, "events", build_events(doc.get(), events));
    yyjson_mut_obj_add_val(doc.get(), root, "applied_actions", build_applied_actions(doc.get(), applied));
    if (boundary && boundary->active) {
        yyjson_mut_obj_add_val(doc.get(), root, "boundary", build_boundary(doc.get(), *boundary));
    }
    yyjson_mut_obj_add_bool(doc.get(), root, "done", done);
    if (done) {
        yyjson_mut_obj_add_strcpy(doc.get(), root, "end_reason", end_reason.c_str());
    } else {
        yyjson_mut_obj_add_null(doc.get(), root, "end_reason");
    }
    return doc;
}

class WorldFrameWriter {
public:
    explicit WorldFrameWriter(std::FILE* out, bool allow_deltas = true)
        : out_(out), allow_deltas_(allow_deltas) {}

    void write(Observation&& obs, const std::vector<WorldEvent>& events,
        const std::vector<AppliedActionEntry>& applied, const BoundaryResult* boundary,
        bool done, const std::string& end_reason) {
        const bool delta = allow_deltas_ && keyframes_.delta_at(obs.tick, !obs.signals.empty());
        write_mut_doc_line(build_frame(obs, events, applied, boundary, done, end_reason,
            delta ? &previous_signals_ : nullptr).get(), out_);
        if (allow_deltas_) previous_signals_ = std::move(obs.signals);
    }

private:
    std::FILE* out_;
    bool allow_deltas_;
    SignalKeyframes keyframes_;
    std::vector<SignalStateSnapshot> previous_signals_;
};

}  // namespace

yyjson_mut_doc* scene_document(const Scenario& scenario) { return build_scene(scenario).release(); }

yyjson_mut_doc* frame_document(const StepResult& step) {
    return build_frame(step.observation, step.events, step.applied_actions, &step.boundary, step.done, step.end_reason, nullptr).release();
}

yyjson_mut_doc* events_document(const std::vector<WorldEvent>& events) {
    MutDocPtr doc(yyjson_mut_doc_new(nullptr));
    yyjson_mut_doc_set_root(doc.get(), build_events(doc.get(), events));
    return doc.release();
}

bool stream_recording_jsonl(const std::string& path, std::FILE* out, int64_t record_stride) {
    auto input = std::filesystem::path(path);
    if (std::filesystem::is_directory(input)) input /= "manifest.json";
    DocPtr manifest_doc(yyjson_read_file(input.string().c_str(),0,nullptr,nullptr));
    auto* manifest = yyjson_doc_get_root(manifest_doc.get());
    auto* recording = yyjson_obj_get(manifest,"recording");
    if (!recording || yyjson_obj_get(manifest,"closed_loop")) return false;
    if (require_string(manifest,"schema_version","recording") != "0.1" ||
        require_string(yyjson_obj_get(manifest,"coordinate_frame"),"axes","recording") != "ENU") {
        throw std::runtime_error("Expected ENU recording schema version 0.1");
    }
    const auto step = require_safe_int(manifest,"step_ns","recording");
    const auto duration = require_safe_int(manifest,"duration_ticks","recording");
    if (step <= 0 || duration <= 0 || duration > kMaxSafeInt/step) throw std::runtime_error("Invalid recording clock");
    if (yyjson_obj_get(recording,"weather") || yyjson_obj_get(recording,"range_sensors")) {
        throw std::runtime_error("Recorded weather and sensor sidecars are unsupported");
    }
    const auto relative_path = [&](yyjson_val* object, const char* key) {
        const std::filesystem::path file(require_string(object,key,"recording"));
        if (file.is_absolute() || std::any_of(file.begin(),file.end(),[](const auto& part){ return part == ".."; })) {
            throw std::runtime_error("Expected local recording file");
        }
        return input.parent_path()/file;
    };
    DocPtr map(yyjson_read_file(relative_path(manifest,"map").string().c_str(),0,nullptr,nullptr));
    if (!map) throw std::runtime_error("Invalid recording map");
    FilePtr state_file(std::fopen(relative_path(recording,"states").string().c_str(),"rb"));
    FilePtr signal_file(std::fopen(relative_path(recording,"signals").string().c_str(),"rb"));
    if (!state_file || !signal_file) throw std::runtime_error("Unable to open recording sidecars");
    struct RecordedSignal {
        DocPtr doc;
        int64_t from;
        int64_t until;
    };
    struct SignalTrack {
        std::string id;
        std::vector<RecordedSignal> states;
        std::size_t cursor = 0;
        yyjson_val* previous = nullptr;
    };
    std::vector<SignalTrack> tracks;
    std::unordered_map<std::string,std::size_t> by_id;
    std::size_t index,count;
    yyjson_val* group;
    yyjson_arr_foreach(yyjson_obj_get(yyjson_doc_get_root(map.get()),"signal_groups"),index,count,group) {
        const auto id = require_string(group,"id","recorded signal group");
        if (!by_id.emplace(id,tracks.size()).second) throw std::runtime_error("Duplicate recorded signal group");
        tracks.push_back({id,{},0});
    }
    std::string line;
    bool first = true;
    while (read_next_nonempty_line(signal_file.get(),line,first)) {
        DocPtr doc(yyjson_read(line.data(),line.size(),0));
        auto* row = yyjson_doc_get_root(doc.get());
        const auto id = require_string(row,"signal_group_id","recorded signal");
        const auto track = by_id.find(id);
        const auto from = require_safe_int(row,"tick",id), until = require_safe_int(row,"until_tick",id);
        if (track == by_id.end() || from < 0 || until <= from) throw std::runtime_error("Invalid recorded signal: " + id);
        tracks[track->second].states.push_back({std::move(doc),from,until});
    }
    for (auto& track : tracks) {
        std::sort(track.states.begin(),track.states.end(),[](const auto& a,const auto& b){ return a.from < b.from; });
        for (std::size_t i = 1; i < track.states.size(); ++i) {
            if (track.states[i].from < track.states[i-1].until) throw std::runtime_error("Overlapping recorded signals");
        }
    }
    const auto make_message = [](yyjson_mut_doc* doc, const char* type) {
        auto* root = yyjson_mut_obj(doc);
        yyjson_mut_doc_set_root(doc,root);
        yyjson_mut_obj_add_str(doc,root,"type",type);
        return root;
    };
    {
        MutDocPtr doc(yyjson_mut_doc_new(nullptr));
        auto* root = make_message(doc.get(),"scene");
        yyjson_mut_obj_add_int(doc.get(),root,"protocol_version",1);
        yyjson_mut_obj_add_val(doc.get(),root,"manifest",yyjson_val_mut_copy(doc.get(),manifest));
        yyjson_mut_obj_add_val(doc.get(),root,"map",yyjson_val_mut_copy(doc.get(),yyjson_doc_get_root(map.get())));
        write_mut_doc_line(doc.get(),out);
    }
    first = true;
    bool have = read_next_nonempty_line(state_file.get(),line,first);
    if (!have) throw std::runtime_error("Missing recording observation");
    SignalKeyframes keyframes;
    for (int64_t tick = 0; have && tick <= duration; ++tick) {
        DocPtr core(yyjson_read(line.data(),line.size(),0));
        auto* row = yyjson_doc_get_root(core.get());
        auto* agents = yyjson_obj_get(row,"agents");
        auto* events = yyjson_obj_get(row,"events");
        if (require_safe_int(row,"tick","recording frame") != tick || !yyjson_is_arr(agents) ||
            (events && !yyjson_is_arr(events))) throw std::runtime_error("Invalid recording frame");
        have = tick != duration && read_next_nonempty_line(state_file.get(),line,first);
        if (tick == 0 && !have) throw std::runtime_error("Recording contains only its initial observation");
        if (!retain_frame(tick, record_stride, !have, yyjson_arr_size(events) > 0)) continue;
        MutDocPtr doc(yyjson_mut_doc_new(nullptr));
        auto* root = make_message(doc.get(),"frame");
        auto* obs = yyjson_mut_obj_add_obj(doc.get(),root,"observation");
        yyjson_mut_obj_add_sint(doc.get(),obs,"tick",tick);
        yyjson_mut_obj_add_sint(doc.get(),obs,"time_ns",tick*step);
        yyjson_mut_obj_add_val(doc.get(),obs,"agents",yyjson_val_mut_copy(doc.get(),agents));
        const bool delta = keyframes.delta_at(tick, !tracks.empty());
        SignalFields signals(doc.get(), obs, delta);
        for (auto& track : tracks) {
            while (track.cursor < track.states.size() && track.states[track.cursor].until <= tick) ++track.cursor;
            auto* current = track.cursor < track.states.size() && track.states[track.cursor].from <= tick
                ? yyjson_doc_get_root(track.states[track.cursor].doc.get()) : nullptr;
            if (delta && current == track.previous) continue;
            track.previous = current;
            yyjson_mut_val* state;
            if (current) {
                state = yyjson_val_mut_copy(doc.get(), current);
            } else {
                state = yyjson_mut_obj(doc.get());
                yyjson_mut_obj_add_str(doc.get(),state,"state","unknown");
                yyjson_mut_obj_add_null(doc.get(),state,"source");
            }
            signals.add(track.id, state);
        }
        yyjson_mut_obj_add_val(doc.get(),root,"events",events && tick != 0 ? yyjson_val_mut_copy(doc.get(),events) : yyjson_mut_arr(doc.get()));
        yyjson_mut_obj_add_obj(doc.get(),root,"applied_actions");
        yyjson_mut_obj_add_bool(doc.get(),root,"done",!have);
        if (have) yyjson_mut_obj_add_null(doc.get(),root,"end_reason");
        else yyjson_mut_obj_add_str(doc.get(),root,"end_reason",tick == duration ? "duration_reached" : "recording_ended");
        write_mut_doc_line(doc.get(),out);
    }
    return true;
}

bool stream_planar_impact_jsonl(const std::string& path, std::FILE* out, int64_t record_stride) {
    auto input = std::filesystem::path(path);
    if (std::filesystem::is_directory(input)) input /= "manifest.json";
    DocPtr doc(yyjson_read_file(input.string().c_str(),0,nullptr,nullptr));
    auto* root = yyjson_doc_get_root(doc.get());
    auto* manifest = yyjson_obj_get(root,"manifest");
    auto* impact = yyjson_obj_get(root,"impact");
    auto* map = yyjson_obj_get(root,"map");
    if (!manifest || !impact || !map) return false;
    if (require_string(yyjson_obj_get(manifest,"closed_loop"),"model","impact") != "planar-impact-v1") return false;
    if (require_string(manifest,"schema_version","impact") != "0.1" ||
        require_string(yyjson_obj_get(manifest,"coordinate_frame"),"axes","impact") != "ENU") {
        throw std::runtime_error("Expected ENU impact schema version 0.1");
    }
    const auto step = require_safe_int(manifest,"step_ns","impact");
    const auto duration = require_safe_int(manifest,"duration_ticks","impact");
    if (step <= 0 || duration <= 0 || duration > kMaxSafeInt/step) throw std::runtime_error("Invalid impact clock");
    const double dt = static_cast<double>(step)/1e9;
    const auto number = [](yyjson_val* row,const char* key,double fallback) {
        return yyjson_obj_get(row,key) ? require_finite_num(row,key,"impact") : fallback;
    };
    const double restitution = number(impact,"restitution",0.2), friction = number(impact,"friction",0.2);
    const double drag = number(impact,"ground_drag_mps2",0), damping = number(impact,"yaw_damping_per_s",0);
    if (restitution < 0 || restitution > 1 || friction < 0 || drag < 0 || damping < 0) {
        throw std::runtime_error("Invalid impact material");
    }
    struct Body {
        std::string id;
        std::string type;
        SweepBody shape{};
        double mass = 0;
        double inertia = 0;

        SweepBody at(double time) const {
            auto pose = shape;
            pose.x += time*shape.vx;
            pose.y += time*shape.vy;
            pose.yaw += time*shape.yaw_rate;
            pose.yaw = std::atan2(std::sin(pose.yaw),std::cos(pose.yaw));
            return pose;
        }
        ContactBody contact(double time) const {
            const auto pose = at(time);
            return {{pose.x,pose.y},{pose.vx,pose.vy},pose.yaw_rate,mass > 0 ? 1/mass : 0,inertia > 0 ? 1/inertia : 0};
        }
        void apply(const ContactBody& velocity) {
            shape.vx = velocity.velocity.x;
            shape.vy = velocity.velocity.y;
            shape.yaw_rate = velocity.yaw_rate;
        }
    };
    std::vector<Body> bodies;
    std::unordered_set<std::string> ids;
    auto* rows = yyjson_obj_get(impact,"bodies");
    if (!yyjson_is_arr(rows)) throw std::runtime_error("Expected impact bodies");
    std::size_t i,n;
    yyjson_val* row;
    yyjson_arr_foreach(rows,i,n,row) {
        Body body;
        body.id = require_string(row,"id","impact body");
        body.type = require_string(row,"type",body.id);
        const auto [x,y,z] = parse_vec3(yyjson_obj_get(row,"position_m"),body.id);
        Vec3 velocity{};
        if (auto* value = yyjson_obj_get(row,"velocity_mps")) velocity = parse_vec3(value,body.id);
        const double length = require_finite_num(row,"length_m",body.id);
        const double width = require_finite_num(row,"width_m",body.id);
        const double height = require_finite_num(row,"height_m",body.id);
        body.shape = {x,y,z,require_finite_num(row,"yaw_rad",body.id),velocity[0],velocity[1],velocity[2],
            number(row,"yaw_rate_rad_s",0),length,width,height,false,nullptr,0};
        const bool anchored = yyjson_is_true(yyjson_obj_get(row,"static"));
        body.mass = anchored ? 0 : require_finite_num(row,"mass_kg",body.id);
        body.inertia = anchored ? 0 : number(row,"yaw_inertia_kg_m2",body.mass*(length*length+width*width)/12);
        if (!ids.insert(body.id).second || length <= 0 || width <= 0 || height <= 0 || velocity[2] != 0 ||
            (!anchored && (body.mass <= 0 || body.inertia <= 0 || !std::isfinite(1/body.mass) || !std::isfinite(1/body.inertia))) ||
            (anchored && (velocity[0] != 0 || velocity[1] != 0 || body.shape.yaw_rate != 0))) {
            throw std::runtime_error("Invalid impact body: " + body.id);
        }
        bodies.push_back(std::move(body));
    }
    std::sort(bodies.begin(),bodies.end(),[](const auto& a,const auto& b){ return a.id < b.id; });
    const auto frame_root = [](yyjson_mut_doc* output,const char* kind) {
        auto* message = yyjson_mut_obj(output);
        yyjson_mut_doc_set_root(output,message);
        yyjson_mut_obj_add_str(output,message,"type",kind);
        return message;
    };
    {
        MutDocPtr output(yyjson_mut_doc_new(nullptr));
        auto* message = frame_root(output.get(),"scene");
        yyjson_mut_obj_add_int(output.get(),message,"protocol_version",1);
        yyjson_mut_obj_add_val(output.get(),message,"manifest",yyjson_val_mut_copy(output.get(),manifest));
        yyjson_mut_obj_add_val(output.get(),message,"map",yyjson_val_mut_copy(output.get(),map));
        write_mut_doc_line(output.get(),out);
    }
    for (int64_t tick = 0; tick <= duration; ++tick) {
        std::vector<WorldEvent> events;
        if (tick > 0) {
            double elapsed = 0;
            while (dt-elapsed > 1e-10) {
                struct Hit {
                    double time;
                    std::size_t a,b;
                    SweepResult geometry;
                    ContactResult impulse;
                };
                std::optional<Hit> found;
                for (std::size_t a = 0; a < bodies.size(); ++a) {
                    for (std::size_t b = a+1; b < bodies.size(); ++b) {
                        if (bodies[a].mass == 0 && bodies[b].mass == 0) continue;
                        SweepResult hit;
                        if (!sweep_convex(bodies[a].shape,bodies[b].shape,found ? found->time : dt-elapsed,1e-9,hit) ||
                            (found && hit.time >= found->time-1e-10)) continue;
                        const auto impulse = solve_contact_impulse(bodies[a].contact(hit.time),bodies[b].contact(hit.time),
                            {hit.x,hit.y},hit.normal,restitution,friction);
                        if (impulse.applied && impulse.normal_impulse > 0) found = Hit{hit.time,a,b,hit,impulse};
                    }
                }
                const double advance = found ? found->time : dt-elapsed;
                for (auto& body : bodies) body.shape = body.at(advance);
                elapsed += advance;
                if (!found) break;
                if (events.size() >= 64) throw std::runtime_error("Impact solver did not finish tick");
                auto& a = bodies[found->a];
                auto& b = bodies[found->b];
                const auto& hit = found->geometry;
                const auto& impulse = found->impulse;
                auto& event = events.emplace_back();
                event.type = "contact";
                event.is_contact = true;
                event.agent_ids = {a.id,b.id};
                event.has_position = true;
                event.position_m = {hit.x,hit.y,hit.z};
                event.has_normal_xy = true;
                event.normal_xy = {hit.normal.x,hit.normal.y};
                event.contact_time_ns = (tick-1)*step + static_cast<int64_t>(std::llround(elapsed*1e9));
                event.tick = tick;
                event.decision_tick = tick-1;
                const double along = std::abs(hit.normal.x*std::cos(a.shape.yaw)+hit.normal.y*std::sin(a.shape.yaw));
                const double alignment = std::cos(a.shape.yaw-b.shape.yaw);
                event.kind = a.type == "pedestrian" || b.type == "pedestrian" ? "pedestrian" :
                    a.mass == 0 || b.mass == 0 ? "object" : along > 0.8 && alignment > 0.8 ? "rear_end" :
                    along > 0.8 && alignment < -0.8 ? "head_on" : "side";
                event.relative_speed_mps = std::hypot(a.shape.vx-b.shape.vx,a.shape.vy-b.shape.vy);
                event.has_closing_speed = event.has_normal_impulse = event.has_tangent_impulse = event.has_dissipated_energy = true;
                event.closing_speed_mps = impulse.closing_speed;
                event.normal_impulse_ns = impulse.normal_impulse;
                event.tangent_impulse_ns = impulse.tangent_impulse;
                event.dissipated_energy_j = impulse.dissipated_energy;
                a.apply(impulse.first);
                b.apply(impulse.second);
            }
            for (auto& body : bodies) {
                if (body.mass == 0) continue;
                const double speed = std::hypot(body.shape.vx,body.shape.vy);
                const double scale = speed > 0 ? std::max(0.0,1-drag*dt/speed) : 1;
                body.shape.vx *= scale;
                body.shape.vy *= scale;
                body.shape.yaw_rate *= std::exp(-damping*dt);
            }
        }
        if (!retain_frame(tick, record_stride, tick == duration, !events.empty())) continue;
        MutDocPtr output(yyjson_mut_doc_new(nullptr));
        auto* message = frame_root(output.get(),"frame");
        auto* obs = yyjson_mut_obj_add_obj(output.get(),message,"observation");
        yyjson_mut_obj_add_sint(output.get(),obs,"tick",tick);
        yyjson_mut_obj_add_sint(output.get(),obs,"time_ns",tick*step);
        auto* agents = yyjson_mut_obj_add_arr(output.get(),obs,"agents");
        for (const auto& body : bodies) {
            auto* a = yyjson_mut_arr_add_obj(output.get(),agents);
            const auto& pose = body.shape;
            yyjson_mut_obj_add_strcpy(output.get(),a,"id",body.id.c_str());
            yyjson_mut_obj_add_strcpy(output.get(),a,"source_track_id",body.id.c_str());
            yyjson_mut_obj_add_strcpy(output.get(),a,"type",body.type.c_str());
            yyjson_mut_obj_add_bool(output.get(),a,"valid",true);
            add_vec3(output.get(),a,"position_m",{pose.x,pose.y,pose.z});
            add_vec3(output.get(),a,"velocity_mps",{pose.vx,pose.vy,pose.vz});
            yyjson_mut_obj_add_real(output.get(),a,"yaw_rad",pose.yaw);
            yyjson_mut_obj_add_real(output.get(),a,"yaw_rate_rad_s",pose.yaw_rate);
            yyjson_mut_obj_add_real(output.get(),a,"length_m",pose.length);
            yyjson_mut_obj_add_real(output.get(),a,"width_m",pose.width);
            yyjson_mut_obj_add_real(output.get(),a,"height_m",pose.height);
            if (body.mass > 0) yyjson_mut_obj_add_real(output.get(),a,"mass_kg",body.mass);
            else yyjson_mut_obj_add_bool(output.get(),a,"static",true);
        }
        yyjson_mut_obj_add_obj(output.get(),obs,"signals");
        yyjson_mut_obj_add_obj(output.get(),obs,"pending");
        yyjson_mut_obj_add_arr(output.get(),obs,"closed_lane_ids");
        yyjson_mut_obj_add_val(output.get(),message,"events",build_events(output.get(),events));
        yyjson_mut_obj_add_obj(output.get(),message,"applied_actions");
        yyjson_mut_obj_add_bool(output.get(),message,"done",tick == duration);
        if (tick == duration) yyjson_mut_obj_add_str(output.get(),message,"end_reason","duration_reached");
        else yyjson_mut_obj_add_null(output.get(),message,"end_reason");
        write_mut_doc_line(output.get(),out);
    }
    return true;
}

bool stream_capacity_jsonl(const std::string& path, std::FILE* out, int64_t record_stride) {
    auto input = std::filesystem::path(path);
    if (std::filesystem::is_directory(input)) input /= "manifest.json";
    auto manifest = std::shared_ptr<yyjson_doc>(yyjson_read_file(input.string().c_str(),0,nullptr,nullptr),yyjson_doc_free);
    auto* root = yyjson_doc_get_root(manifest.get());
    auto* model = yyjson_obj_get(root,"closed_loop");
    const auto* experiment = yyjson_get_str(yyjson_obj_get(model,"experiment"));
    if (!experiment || std::string_view(experiment) != "hook-box-capacity") return false;
    const auto capacity = require_safe_int(model,"capacity","capacity");
    const auto step = require_safe_int(root,"step_ns","capacity");
    const auto duration = require_safe_int(root,"duration_ticks","capacity");
    if ((capacity != 1 && capacity != 2) || step != 100000000 || duration <= 0 || duration > kMaxSafeInt/step) {
        throw std::runtime_error("Invalid capacity scene clock or capacity");
    }
    const auto local_file = [&](yyjson_val* obj,const char* key) {
        const std::filesystem::path file(require_string(obj,key,"capacity"));
        if (file.is_absolute() || std::any_of(file.begin(),file.end(),[](const auto& part){ return part == ".."; })) {
            throw std::runtime_error("Expected relative capacity file");
        }
        return input.parent_path()/file;
    };
    auto map = std::shared_ptr<yyjson_doc>(yyjson_read_file(local_file(root,"map").string().c_str(),0,nullptr,nullptr),yyjson_doc_free);
    DocPtr demand(yyjson_read_file(local_file(model,"demand").string().c_str(),0,nullptr,nullptr));
    auto* rows = yyjson_doc_get_root(demand.get());
    if (!map || !yyjson_is_arr(rows)) throw std::runtime_error("Invalid capacity map or demand");
    std::vector<CapacityArrival> arrivals;
    std::unordered_set<std::string> ids;
    std::size_t i,n;
    yyjson_val* row;
    yyjson_arr_foreach(rows,i,n,row) {
        const auto id = require_string(row,"id","capacity arrival");
        const auto type = require_string(row,"type",id);
        const auto tick = require_safe_int(row,"tick",id);
        const auto desired = require_finite_num(row,"desired_mps",id);
        if (!ids.insert(id).second || (type != "car" && type != "motorcycle") || tick < 1 ||
            tick > duration || desired <= 0) throw std::runtime_error("Invalid capacity arrival: " + id);
        arrivals.push_back({id,tick,desired,type == "car"});
    }
    std::stable_sort(arrivals.begin(),arrivals.end(),[](const auto& a,const auto& b){ return a.tick < b.tick; });
    Scenario scene;
    scene.manifest_doc = std::move(manifest);
    scene.map_doc = std::move(map);
    write_scene_line(scene,out);
    CapacityWorld world(static_cast<int>(capacity),std::move(arrivals));
    WorldFrameWriter frames(out);
    frames.write(world.observe(), {}, {}, nullptr, false, "");
    for (int64_t tick = 1; tick <= duration; ++tick) {
        auto result = world.step(duration);
        if (retain_frame(tick, record_stride, result.done, !result.events.empty())) {
            frames.write(std::move(result.observation), result.events, result.applied_actions, nullptr,
                result.done, result.end_reason);
        }
    }
    return true;
}

FlowCheckpoint read_flow(const std::string& path) {
    DocPtr doc(yyjson_read_file(path.c_str(),0,nullptr,nullptr));
    auto* root = yyjson_doc_get_root(doc.get());
    if (!root) throw std::runtime_error("Invalid flow checkpoint: " + path);
    FlowCheckpoint flow;
    flow.tick = require_safe_int(root,"tick","flow checkpoint");
    const auto endpoints = [&](yyjson_val* row,const char* key) {
        if (yyjson_obj_get(row,key)) return require_string(row,key,"flow");
        return require_string(root,key,"flow");
    };
    const auto request = [&](yyjson_val* row) {
        ExternalArrivalInput input;
        input.id = require_string(row,"id","flow");
        input.type = require_string(row,"type",input.id);
        if (yyjson_obj_get(row,"variant")) input.variant = require_string(row,"variant",input.id);
        input.tick = require_safe_int(row,"tick",input.id);
        input.desired_mps = require_finite_num(row,"desired_mps",input.id);
        input.start_lane_id = endpoints(row,"start_lane_id");
        input.end_lane_id = endpoints(row,"end_lane_id");
        if (auto* lanes = yyjson_obj_get(row,"route_lane_ids")) input.route_lane_ids = parse_id_array(lanes,input.id);
        if (yyjson_obj_get(row,"entry_front_s_m")) {
            input.has_entry_front = true;
            input.entry_front_s_m = require_finite_num(row,"entry_front_s_m",input.id);
        }
        if (yyjson_obj_get(row,"entry_speed_mps")) input.entry_speed_mps = require_finite_num(row,"entry_speed_mps",input.id);
        if (yyjson_obj_get(row,"length_m")) {
            input.has_length = true;
            input.length_m = require_finite_num(row,"length_m",input.id);
        }
        if (yyjson_obj_get(row,"width_m")) {
            input.has_width = true;
            input.width_m = require_finite_num(row,"width_m",input.id);
        }
        if (yyjson_obj_get(row,"height_m")) {
            input.has_height = true;
            input.height_m = require_finite_num(row,"height_m",input.id);
        }
        if (yyjson_obj_get(row,"response_role")) input.response_role = require_string(row,"response_role",input.id);
        if (yyjson_obj_get(row,"response_to")) input.response_to = require_string(row,"response_to",input.id);
        return input;
    };
    auto* active = yyjson_obj_get(root,"active");
    auto* pending = yyjson_obj_get(root,"pending");
    if (!yyjson_is_arr(active) || !yyjson_is_arr(pending)) throw std::runtime_error("Expected active and pending flow arrays");
    std::size_t i,n;
    yyjson_val* row;
    yyjson_arr_foreach(active,i,n,row) {
        FlowVehicle actor;
        actor.request = request(row);
        actor.lane = require_string(row,"lane_id",actor.request.id);
        actor.station = require_finite_num(row,"s_m",actor.request.id);
        actor.speed = require_finite_num(row,"speed_mps",actor.request.id);
        if (auto* wait = yyjson_obj_get(row,"wait_reason"); wait && !yyjson_is_null(wait)) {
            actor.wait = require_string(row,"wait_reason",actor.request.id);
        }
        flow.active.push_back(std::move(actor));
    }
    yyjson_arr_foreach(pending,i,n,row) flow.pending.push_back(request(row));
    return flow;
}

void write_flow(const FlowCheckpoint& flow,const std::string& path) {
    MutDocPtr doc(yyjson_mut_doc_new(nullptr));
    auto* root = yyjson_mut_obj(doc.get());
    yyjson_mut_doc_set_root(doc.get(),root);
    yyjson_mut_obj_add_sint(doc.get(),root,"tick",flow.tick);
    const auto request = [&](yyjson_mut_val* row,const ExternalArrivalInput& input) {
        yyjson_mut_obj_add_strcpy(doc.get(),row,"id",input.id.c_str());
        yyjson_mut_obj_add_strcpy(doc.get(),row,"type",input.type.c_str());
        if (!input.variant.empty()) yyjson_mut_obj_add_strcpy(doc.get(),row,"variant",input.variant.c_str());
        yyjson_mut_obj_add_strcpy(doc.get(),row,"start_lane_id",input.start_lane_id.c_str());
        yyjson_mut_obj_add_strcpy(doc.get(),row,"end_lane_id",input.end_lane_id.c_str());
        add_string_array(doc.get(),row,"route_lane_ids",input.route_lane_ids);
        yyjson_mut_obj_add_sint(doc.get(),row,"tick",input.tick);
        yyjson_mut_obj_add_real(doc.get(),row,"desired_mps",input.desired_mps);
        if (input.has_entry_front) yyjson_mut_obj_add_real(doc.get(),row,"entry_front_s_m",input.entry_front_s_m);
        if (input.entry_speed_mps > 0) yyjson_mut_obj_add_real(doc.get(),row,"entry_speed_mps",input.entry_speed_mps);
        if (input.has_length) yyjson_mut_obj_add_real(doc.get(),row,"length_m",input.length_m);
        if (input.has_width) yyjson_mut_obj_add_real(doc.get(),row,"width_m",input.width_m);
        if (input.has_height) yyjson_mut_obj_add_real(doc.get(),row,"height_m",input.height_m);
        if (!input.response_role.empty()) yyjson_mut_obj_add_strcpy(doc.get(),row,"response_role",input.response_role.c_str());
        if (!input.response_to.empty()) yyjson_mut_obj_add_strcpy(doc.get(),row,"response_to",input.response_to.c_str());
    };
    auto* active = yyjson_mut_obj_add_arr(doc.get(),root,"active");
    for (const auto& actor : flow.active) {
        auto* row = yyjson_mut_arr_add_obj(doc.get(),active);
        request(row,actor.request);
        yyjson_mut_obj_add_strcpy(doc.get(),row,"lane_id",actor.lane.c_str());
        yyjson_mut_obj_add_real(doc.get(),row,"s_m",actor.station);
        yyjson_mut_obj_add_real(doc.get(),row,"speed_mps",actor.speed);
        if (actor.wait.empty()) yyjson_mut_obj_add_null(doc.get(),row,"wait_reason");
        else yyjson_mut_obj_add_strcpy(doc.get(),row,"wait_reason",actor.wait.c_str());
    }
    auto* pending = yyjson_mut_obj_add_arr(doc.get(),root,"pending");
    for (const auto& row : flow.pending) request(yyjson_mut_arr_add_obj(doc.get(),pending),row);
    FilePtr file(std::fopen(path.c_str(),"wbx"));
    if (!file) throw std::runtime_error("Cannot create flow checkpoint: " + path);
    try {
        write_mut_doc_line(doc.get(),file.get());
        if (std::fflush(file.get()) != 0) throw std::runtime_error("Cannot write flow checkpoint: " + path);
    } catch (...) {
        file.reset();
        std::error_code error;
        std::filesystem::remove(path,error);
        throw;
    }
}

void stream_world_jsonl(Scenario& scenario, std::FILE* out) {
    stream_world_jsonl(scenario, out, {}, false);
}

void stream_world_jsonl(
    Scenario& scenario,
    std::FILE* out,
    const std::string& actions_path,
    bool stdin_actions,
    const std::string& restore_flow_path,
    const std::string& checkpoint_flow_path,
    int64_t record_stride) {

    if (!actions_path.empty() && stdin_actions) {
        throw std::runtime_error("Choose either --actions or --stdin-actions, not both");
    }
    const bool has_actions = !actions_path.empty() || stdin_actions;
    if (record_stride < 1 || (record_stride > 1 && has_actions)) {
        throw std::runtime_error("Recording stride requires a positive tick count and no external action stream");
    }
    if (scenario.synchronous_boundary && !has_actions) {
        throw std::runtime_error("Synchronous corridor packages require --actions or --stdin-actions");
    }

    FilePtr file_guard;
    std::FILE* action_stream = nullptr;
    if (stdin_actions) {
        action_stream = stdin;
    } else if (!actions_path.empty()) {
        std::FILE* f = std::fopen(actions_path.c_str(), "rb");
        if (!f) {
            throw std::runtime_error("Cannot open actions file: " + actions_path);
        }
        file_guard.reset(f);
        action_stream = f;
    }

    World world;
    auto initial_obs = restore_flow_path.empty() ? world.reset(scenario) :
        world.restore_flow(scenario,read_flow(restore_flow_path));
    const bool initial_done = world.done();
    write_scene_line(scenario, out);
    // The interactive boundary interface returns self-contained observations.
    WorldFrameWriter frames(out, !stdin_actions);
    frames.write(std::move(initial_obs), {}, {}, nullptr, initial_done, initial_done ? "duration_reached" : "");
    if (!scenario.driven_id.empty()) DrivenReport::write(world, scenario.driven_id, out);
    if (stdin_actions && std::fflush(out) != 0) {
        throw std::runtime_error("Failed to flush stdout");
    }

    bool first_line = true;
    std::string line;
    while (!world.done()) {
        StepResult res;
        if (has_actions) {
            const int64_t next_tick = world.tick() + 1;
            if (!read_next_nonempty_line(action_stream, line, first_line)) {
                throw std::runtime_error("Missing boundary action for target tick " + std::to_string(next_tick));
            }
            const StepActions actions = parse_step_actions(line, scenario, next_tick);
            res = world.step(actions);
        } else {
            res = world.step();
        }
        if (retain_frame(res.observation.tick, record_stride, res.done, !res.events.empty())) {
            frames.write(std::move(res.observation), res.events, res.applied_actions,
                res.boundary.active ? &res.boundary : nullptr, res.done, res.end_reason);
            if (!scenario.driven_id.empty()) DrivenReport::write(world, scenario.driven_id, out);
        }
        if (stdin_actions && std::fflush(out) != 0) {
            throw std::runtime_error("Failed to flush stdout");
        }
    }

    if (!actions_path.empty() && read_next_nonempty_line(action_stream, line, first_line)) {
        throw std::runtime_error("Boundary actions contain steps beyond scenario duration");
    }
    if (!checkpoint_flow_path.empty()) write_flow(world.checkpoint_flow(),checkpoint_flow_path);
}

}  // namespace junction::world
