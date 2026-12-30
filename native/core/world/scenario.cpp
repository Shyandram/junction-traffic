#include "world/scenario.h"

#include "world/behaviour/parameter_set.h"
#include "world/behaviour/start_response.h"
#include "world/concurrent_followers.h"

#include "yyjson.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <limits>
#include <map>
#include <sstream>
#include <set>
#include <stdexcept>
#include <unordered_set>

namespace junction::world {
namespace {

constexpr int64_t kMaxSafeInt = 9007199254740991LL;

bool is_id(const std::string& s) noexcept {
    return std::any_of(s.begin(), s.end(), [](unsigned char c) { return !std::isspace(c); });
}

std::string read_file_utf8(const std::filesystem::path& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) {
        throw std::runtime_error("Cannot open file: " + path.string());
    }
    std::ostringstream ss;
    ss << in.rdbuf();
    std::string content = ss.str();
    if (content.size() >= 3 &&
        static_cast<unsigned char>(content[0]) == 0xEF &&
        static_cast<unsigned char>(content[1]) == 0xBB &&
        static_cast<unsigned char>(content[2]) == 0xBF) {
        content.erase(0, 3);
    }
    return content;
}

std::shared_ptr<yyjson_doc> parse_json_file(const std::filesystem::path& path) {
    const std::string content = read_file_utf8(path);
    yyjson_read_err err{};
    yyjson_doc* raw = yyjson_read_opts(
        const_cast<char*>(content.data()), content.size(), YYJSON_READ_NOFLAG, nullptr, &err);
    if (!raw) {
        throw std::runtime_error(path.string() + ": invalid JSON (" + (err.msg ? err.msg : "parse error") + ")");
    }
    return std::shared_ptr<yyjson_doc>(raw, yyjson_doc_free);
}

std::string require_string(yyjson_val* obj, const char* key, const std::string& context) {
    yyjson_val* v = yyjson_obj_get(obj, key);
    if (!yyjson_is_str(v)) {
        throw std::runtime_error(context + ": expected string for '" + key + "'");
    }
    std::string s(yyjson_get_str(v), yyjson_get_len(v));
    if (!is_id(s)) {
        throw std::runtime_error(context + ": expected non-empty ID for '" + key + "'");
    }
    return s;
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

int64_t require_safe_int(yyjson_val* obj, const char* key, const std::string& context) {
    yyjson_val* v = yyjson_obj_get(obj, key);
    int64_t out = 0;
    if (!try_safe_int(v, out)) {
        throw std::runtime_error(context + ": expected safe integer for '" + key + "'");
    }
    return out;
}

double require_finite_num(yyjson_val* obj, const char* key, const std::string& context) {
    yyjson_val* v = yyjson_obj_get(obj, key);
    if (!yyjson_is_num(v)) {
        throw std::runtime_error(context + ": expected number for '" + key + "'");
    }
    const double d = yyjson_get_num(v);
    if (!std::isfinite(d)) {
        throw std::runtime_error(context + ": expected finite number for '" + key + "'");
    }
    return d;
}

Vec3 parse_vec3(yyjson_val* val, const std::string& context) {
    if (!yyjson_is_arr(val) || yyjson_arr_size(val) != 3) {
        throw std::runtime_error(context + ": expected 3-element vector");
    }
    Vec3 vec{};
    for (std::size_t i = 0; i < 3; ++i) {
        yyjson_val* elem = yyjson_arr_get(val, i);
        if (!yyjson_is_num(elem)) {
            throw std::runtime_error(context + ": expected numeric vector component");
        }
        vec[i] = yyjson_get_num(elem);
        if (!std::isfinite(vec[i])) {
            throw std::runtime_error(context + ": expected finite vector component");
        }
    }
    return vec;
}

std::vector<Vec3> parse_polyline(yyjson_val* arr, const std::string& context) {
    if (!yyjson_is_arr(arr)) {
        throw std::runtime_error(context + ": expected point array");
    }
    std::vector<Vec3> pts;
    pts.reserve(yyjson_arr_size(arr));
    std::size_t idx = 0;
    std::size_t max = 0;
    yyjson_val* item = nullptr;
    yyjson_arr_foreach(arr, idx, max, item) {
        pts.push_back(parse_vec3(item, context));
    }
    return pts;
}

std::vector<std::string> parse_id_array(yyjson_val* arr, const std::string& context) {
    if (!yyjson_is_arr(arr)) {
        throw std::runtime_error(context + ": expected string array");
    }
    std::vector<std::string> out;
    out.reserve(yyjson_arr_size(arr));
    std::size_t idx = 0;
    std::size_t max = 0;
    yyjson_val* item = nullptr;
    yyjson_arr_foreach(arr, idx, max, item) {
        if (!yyjson_is_str(item)) {
            throw std::runtime_error(context + ": expected string element");
        }
        std::string s(yyjson_get_str(item), yyjson_get_len(item));
        if (!is_id(s)) {
            throw std::runtime_error(context + ": expected non-empty ID element");
        }
        out.push_back(std::move(s));
    }
    return out;
}

std::filesystem::path resolve_relative_file(
    const std::filesystem::path& base, const std::string& rel, const char* label) {
    if (!is_id(rel)) {
        throw std::runtime_error(std::string("Expected a relative ") + label + " path");
    }
    std::filesystem::path p(rel);
    if (p.is_absolute()) {
        throw std::runtime_error(std::string("Expected a relative ") + label + " path");
    }
    return base / p;
}

void reject_if_nonempty_feature(yyjson_val* obj, const char* key, const char* context) {
    yyjson_val* v = yyjson_obj_get(obj, key);
    if (!v || yyjson_is_null(v)) return;
    if (yyjson_is_arr(v) && yyjson_arr_size(v) == 0) return;
    if (yyjson_is_false(v)) return;
    throw std::runtime_error(std::string("Unsupported ") + context + " feature in Slice 3: " + key);
}

bool touches_endpoint(const std::vector<Vec3>& line, const Vec3& endpoint) noexcept {
    constexpr double kStopToleranceM = 0.05;
    for (std::size_t i = 1; i < line.size(); ++i) {
        const Vec3& a = line[i - 1];
        const Vec3& b = line[i];
        const double dx = b[0] - a[0];
        const double dy = b[1] - a[1];
        const double dz = b[2] - a[2];
        const double length = std::hypot(dx, dy, dz);
        if (length == 0.0) continue;
        const double ux = dx / length;
        const double uy = dy / length;
        const double uz = dz / length;
        const double ox = endpoint[0] - a[0];
        const double oy = endpoint[1] - a[1];
        const double oz = endpoint[2] - a[2];
        const double projected = ox * ux + oy * uy + oz * uz;
        const double along = std::min(length, std::max(0.0, projected));
        const double dist = std::hypot(ox - along * ux, oy - along * uy, oz - along * uz);
        if (dist <= kStopToleranceM) return true;
    }
    return false;
}

void validate_closed_loop_keys(yyjson_val* closed_loop) {
    static const std::unordered_set<std::string> kAllowed = {
        "model",
        "demand",
        "signals",
        "following",
        "behaviour_legacy",
        "interaction",
        "merge_arbitration",
        "leader_headway_s",
        "leader_low_speed_headway",
        "admission",
        "stop_compliance",
        "diagnostic_only",
        "admission_occupancy",
        "routing",
        "congestion_routing",
        "experiment",
        "external_flow",
        "boundary_exchange",
        "external_signal_group_ids",
        "range_sensors",
        "driver_visibility",
        "driver_response",
        "pedestrians",
        "weather",
        "signal_faults",
        "closures",
        "parking",
        "emergency_response",
        "freeway",
        "long_run",
        "live_controls",
        "crash_physics",
        "pedestrian_crowd",
        "touch_separation",
        "contact_consequences",
        "pedestrian_yield",
        "pedestrian_give_way",
        "pedestrian_turn_yield",
        "pedestrian_footway",
        "behaviour_source",
        "required_successor_transfer_routes",
        "stream_keys",
        "behaviour_set",
        "behaviour",
        "motorcycle_lateral",  // v10 T1
        "minor_contact_clearance",
        "wreck_clearance",
        "vehicle_lights",
        "abreast_turn",
        "vehicle_variants",
    };
    std::size_t idx = 0;
    std::size_t max = 0;
    yyjson_val* key = nullptr;
    yyjson_val* val = nullptr;
    yyjson_obj_foreach(closed_loop, idx, max, key, val) {
        std::string k(yyjson_get_str(key), yyjson_get_len(key));
        if (kAllowed.count(k) == 0 && !yyjson_is_null(val)) {
            throw std::runtime_error("Unsupported closed_loop setting in Slice 3: " + k);
        }
    }
}

void parse_manifest(
    yyjson_val* root, Scenario& scenario, std::string& map_rel, std::string& demand_rel, std::string& signals_rel) {
    if (!yyjson_is_obj(root)) {
        throw std::runtime_error("Manifest root must be a JSON object");
    }
    if (require_string(root, "schema_version", "manifest") != "0.1") {
        throw std::runtime_error("Expected scene schema version 0.1");
    }
    scenario.id = require_string(root, "scenario_id", "manifest");
    (void)require_string(root, "site_id", "manifest");

    yyjson_val* frame = yyjson_obj_get(root, "coordinate_frame");
    if (!yyjson_is_obj(frame) || require_string(frame, "axes", "coordinate_frame") != "ENU") {
        throw std::runtime_error("Scene coordinates must use ENU");
    }
    if (auto* clock = yyjson_obj_get(root, "turn_calendar"); clock && !yyjson_is_null(clock)) {
        (void)require_string(clock, "start_time", "turn_calendar");
        (void)require_string(clock, "time_zone", "turn_calendar");
    }

    scenario.step_ns = require_safe_int(root, "step_ns", "manifest");
    scenario.duration_ticks = require_safe_int(root, "duration_ticks", "manifest");
    if (scenario.step_ns <= 0 || scenario.duration_ticks <= 0 ||
        scenario.step_ns > kMaxSafeInt / scenario.duration_ticks) {
        throw std::runtime_error("Invalid scene time step or duration");
    }
    scenario.dt = static_cast<double>(scenario.step_ns) / 1e9;

    map_rel = require_string(root, "map", "manifest");

    yyjson_val* cl = yyjson_obj_get(root, "closed_loop");
    if (!yyjson_is_obj(cl)) {
        throw std::runtime_error("Expected closed_loop object in manifest");
    }
    validate_closed_loop_keys(cl);
    if (auto* variants = yyjson_obj_get(cl, "vehicle_variants"); variants && !yyjson_is_null(variants)) {
        scenario.vehicle_variants = parse_vehicle_variants(variants);
    }

    if (require_string(cl, "model", "closed_loop") != "lane-following-v1") {
        throw std::runtime_error("Expected closed-loop model lane-following-v1");
    }
    if (yyjson_val* dem = yyjson_obj_get(cl, "demand")) {
        if (!yyjson_is_null(dem)) {
            demand_rel = require_string(cl, "demand", "closed_loop");
        }
    }
    if (yyjson_val* sig = yyjson_obj_get(cl, "signals")) {
        if (!yyjson_is_null(sig)) {
            signals_rel = require_string(cl, "signals", "closed_loop");
        }
    }

    if (yyjson_val* ef = yyjson_obj_get(cl, "external_flow")) {
        if (!yyjson_is_null(ef)) {
            if (!yyjson_is_bool(ef)) {
                throw std::runtime_error("closed_loop.external_flow must be a boolean");
            }
            scenario.external_flow = yyjson_get_bool(ef);
        }
    }
    if (yyjson_val* bx = yyjson_obj_get(cl, "boundary_exchange")) {
        if (!yyjson_is_null(bx)) {
            if (!yyjson_is_str(bx) ||
                std::string(yyjson_get_str(bx), yyjson_get_len(bx)) != "synchronous-v1" ||
                !scenario.external_flow) {
                throw std::runtime_error("Invalid synchronous corridor boundary configuration");
            }
            scenario.synchronous_boundary = true;
        }
    }
    if (yyjson_val* esg = yyjson_obj_get(cl, "external_signal_group_ids")) {
        if (!yyjson_is_null(esg)) {
            if (!scenario.synchronous_boundary) {
                throw std::runtime_error("External signals require a synchronous boundary");
            }
            scenario.external_signal_group_ids = parse_id_array(esg, "closed_loop external_signal_group_ids");
            std::unordered_set<std::string> seen;
            for (const auto& id : scenario.external_signal_group_ids) {
                if (!seen.insert(id).second) {
                    throw std::runtime_error("Invalid external signal group IDs");
                }
            }
        }
    }
    if (demand_rel.empty() && !scenario.synchronous_boundary) {
        throw std::runtime_error("closed_loop: expected string for 'demand'");
    }

    if (auto* interaction = yyjson_obj_get(cl, "interaction")) {
        scenario.interaction = parse_interaction(interaction);
    }
    if (auto* freeway = yyjson_obj_get(cl, "freeway")) {
        if (!yyjson_is_null(freeway)) scenario.freeway = parse_freeway(freeway);
    }
    if (auto* long_run = yyjson_obj_get(cl, "long_run")) {
        if (!yyjson_is_null(long_run)) scenario.long_run = parse_long_run(long_run);
    }
    if (auto* live = yyjson_obj_get(cl, "live_controls"); live && !yyjson_is_null(live)) scenario.live = parse_live_config(live);
    if (auto* crash = yyjson_obj_get(cl, "crash_physics")) {
        if (!yyjson_is_null(crash)) scenario.crash_physics = parse_crash_physics(crash);
    }
    if (auto* crowd = yyjson_obj_get(cl, "pedestrian_crowd")) {
        if (!yyjson_is_null(crowd)) scenario.pedestrian_crowd = parse_pedestrian_crowd(crowd);
    }
    if (auto* touch = yyjson_obj_get(cl, "touch_separation"); touch && !yyjson_is_null(touch)) {
        if (!yyjson_equals_str(touch, "moving-only")) throw std::runtime_error("closed_loop.touch_separation must be moving-only");
        scenario.touch_moving_only = true;
    }
    if (auto* clear = yyjson_obj_get(cl, "minor_contact_clearance"); clear && !yyjson_is_null(clear)) {
        auto* after = yyjson_obj_get(clear, "after_ticks");
        if (!yyjson_is_obj(clear) || yyjson_obj_size(clear) != 1 || !yyjson_is_int(after) || yyjson_get_sint(after) <= 0 || yyjson_get_sint(after) > kMaxSafeInt) {
            throw std::runtime_error("closed_loop.minor_contact_clearance must be {after_ticks: positive integer}");
        }
        scenario.minor_contact_after_ticks = yyjson_get_sint(after);
    }
    if (auto* clear = yyjson_obj_get(cl, "wreck_clearance"); clear && !yyjson_is_null(clear)) scenario.wreck_clearance = behaviour::parse_wreck_clearance(clear);
    if (auto* contact = yyjson_obj_get(cl, "contact_consequences"); contact && !yyjson_is_null(contact)) {
        if (!yyjson_equals_str(contact, "record_only")) throw std::runtime_error("closed_loop.contact_consequences must be record_only");
        // Crash physics is the consequence itself: a sample that needs it is not crash-free.
        if (scenario.crash_physics.present) throw std::runtime_error("closed_loop.contact_consequences record_only cannot be combined with closed_loop.crash_physics");
        // Nothing is left on the road to clear.
        if (scenario.minor_contact_after_ticks) throw std::runtime_error("closed_loop.contact_consequences record_only cannot be combined with closed_loop.minor_contact_clearance");
        if (scenario.wreck_clearance) throw std::runtime_error("closed_loop.contact_consequences record_only cannot be combined with closed_loop.wreck_clearance");
        scenario.contact_record_only = true;
    }
    if (auto* yield = yyjson_obj_get(cl, "pedestrian_yield")) {
        if (!yyjson_is_null(yield)) scenario.pedestrian_yield = parse_pedestrian_yield(yield);
    }
    for (const auto& [key, version, config] : {std::tuple{"pedestrian_give_way", "kerb-wait-v1", &scenario.pedestrian_give_way},
             std::tuple{"pedestrian_turn_yield", "turn-yield-v1", &scenario.pedestrian_turn_yield}}) {
        auto* block = yyjson_obj_get(cl, key);
        if (!block || yyjson_is_null(block)) continue;
        *config = parse_walker_priority(block, key, version);
        if (!scenario.pedestrian_crowd.present) throw std::runtime_error(std::string("closed_loop.") + key + " needs closed_loop.pedestrian_crowd");
    }
    if (auto* block = yyjson_obj_get(cl, "pedestrian_footway"); block && !yyjson_is_null(block)) {
        if (!yyjson_is_obj(block) || yyjson_obj_size(block) != 1 || !yyjson_equals_str(yyjson_obj_get(block, "version"), "social-force-v1")) {
            throw std::runtime_error("closed_loop.pedestrian_footway must be { version: social-force-v1 }");
        }
        if (!scenario.pedestrian_crowd.present) throw std::runtime_error("closed_loop.pedestrian_footway needs closed_loop.pedestrian_crowd");
        scenario.pedestrian_footway = true;
    }
    if (auto* source = yyjson_obj_get(cl, "behaviour_source"); source && !yyjson_is_null(source)) {
        if (!yyjson_equals_str(source, "library-v1")) throw std::runtime_error("closed_loop.behaviour_source must be library-v1");
        scenario.behaviour_library = true;
    }
    if (auto* set = yyjson_obj_get(cl, "behaviour_set"); set && !yyjson_is_null(set)) {  // v0.9 T10
        if (scenario.live.present) throw std::runtime_error("closed_loop.behaviour_set is not supported with closed_loop.live_controls");
        scenario.behaviour_set = behaviour::BehaviourSet::parse(set);
    }
    if (auto* successors = yyjson_obj_get(cl, "required_successor_transfer_routes")) {
        if (!yyjson_is_null(successors)) scenario.successor_option = parse_successor_option(successors);
    }

    // The CLI writes records, so its behavior is determined by the package.
    if (yyjson_obj_get(cl, "behaviour_legacy")) {
        const auto mode = require_string(cl, "behaviour_legacy", "closed_loop");
        if (mode != "off" && mode != "pre-g27") {
            throw std::runtime_error("closed_loop.behaviour_legacy must be off or pre-g27");
        }
        scenario.phase_1b = mode == "off";
    }
    if (yyjson_obj_get(cl, "merge_arbitration")) {
        if (require_string(cl, "merge_arbitration", "closed_loop") != "c-mz1") {
            throw std::runtime_error("closed_loop.merge_arbitration must be c-mz1");
        }
        scenario.use_merge_arbitration = true;
    }
    scenario.has_leader_braking = scenario.phase_1b;
    if (yyjson_obj_get(cl, "stream_keys") && !yyjson_is_null(yyjson_obj_get(cl, "stream_keys"))) {
        const auto keys = require_string(cl, "stream_keys", "closed_loop");
        if (keys != "g27-engine-streams-v1" && keys != "pre-g27") {
            throw std::runtime_error("closed_loop.stream_keys must be g27-engine-streams-v1 or pre-g27");
        }
        scenario.legacy_draws = keys == "pre-g27";
    }
    if (!scenario.phase_1b) scenario.legacy_draws = true;
    if (auto* lights = yyjson_obj_get(cl, "vehicle_lights"); lights && !yyjson_is_null(lights)) {
        if (!yyjson_is_bool(lights)) throw std::runtime_error("closed_loop.vehicle_lights must be true or false");
        scenario.vehicle_lights = yyjson_get_bool(lights);
    }
    scenario.interaction.keys = scenario.legacy_draws ? DrawKeys::Legacy : DrawKeys::Engine;

    if (yyjson_val* following = yyjson_obj_get(cl, "following")) {
        if (!yyjson_is_str(following)) {
            throw std::runtime_error("Unsupported corridor following model");
        }
        std::string f(yyjson_get_str(following), yyjson_get_len(following));
        if (f != "leader-braking-v1") {
            throw std::runtime_error("Unsupported corridor following model: " + f);
        }
        scenario.has_leader_braking = true;
    }

    if (yyjson_val* headway = yyjson_obj_get(cl, "leader_headway_s")) {
        if (!scenario.has_leader_braking || !yyjson_is_num(headway)) {
            throw std::runtime_error("Leader headway requires leader-braking-v1 and a finite value of at least one time step");
        }
        const double h = yyjson_get_num(headway);
        if (!std::isfinite(h) || h < scenario.dt) {
            throw std::runtime_error("Leader headway requires leader-braking-v1 and a finite value of at least one time step");
        }
        scenario.leader_headway_s = h;
    } else if (scenario.has_leader_braking) {
        scenario.leader_headway_s = std::max(1.0, scenario.dt);
    }

    if (auto* low = yyjson_obj_get(cl, "leader_low_speed_headway")) {
        scenario.low_speed_headway_s = require_finite_num(low, "headway_s", "low-speed headway");
        scenario.full_headway_speed_mps = require_finite_num(low, "full_headway_speed_mps", "low-speed headway");
        if (!scenario.has_leader_braking || scenario.low_speed_headway_s < scenario.dt ||
            scenario.low_speed_headway_s > scenario.leader_headway_s || scenario.full_headway_speed_mps <= 0) {
            throw std::runtime_error("Invalid low-speed leader headway");
        }
    }

    bool diagnostic_only = false;
    if (yyjson_val* diag = yyjson_obj_get(cl, "diagnostic_only")) {
        if (!yyjson_is_bool(diag)) {
            throw std::runtime_error("closed_loop.diagnostic_only must be a boolean");
        }
        diagnostic_only = yyjson_get_bool(diag);
    }

    if (yyjson_val* adm = yyjson_obj_get(cl, "admission")) {
        if (!yyjson_is_str(adm)) {
            throw std::runtime_error("Unsupported corridor admission model");
        }
        std::string mode(yyjson_get_str(adm), yyjson_get_len(adm));
        if (mode == "adaptive-queued-v1") {
            scenario.admission_mode = AdmissionMode::AdaptiveQueued;
            scenario.adaptive_entry = true;
        } else if (mode == "demand-speed-v1") {
            scenario.admission_mode = AdmissionMode::DemandSpeed;
            scenario.demand_entry = true;
        } else if (mode == "demand-speed-adaptive-v1") {
            scenario.admission_mode = AdmissionMode::DemandSpeedAdaptive;
            scenario.demand_entry = true;
            scenario.adaptive_entry = true;
        } else if (mode == "field-replay-oracle-v1") {
            scenario.admission_mode = AdmissionMode::FieldReplayOracle;
            scenario.oracle_entry = true;
        } else {
            throw std::runtime_error("Unsupported corridor admission model: " + mode);
        }
        if ((scenario.admission_mode == AdmissionMode::DemandSpeed ||
             scenario.admission_mode == AdmissionMode::DemandSpeedAdaptive) &&
            !scenario.has_leader_braking) {
            throw std::runtime_error("Demand-speed admission requires leader-braking-v1");
        }
        if (scenario.admission_mode == AdmissionMode::FieldReplayOracle && !diagnostic_only) {
            throw std::runtime_error("field-replay-oracle-v1 is diagnostic only");
        }
    }

    if (yyjson_val* occ = yyjson_obj_get(cl, "admission_occupancy")) {
        if (!yyjson_is_str(occ) || std::string(yyjson_get_str(occ), yyjson_get_len(occ)) != "end-of-step") {
            throw std::runtime_error("Unsupported corridor admission occupancy");
        }
        scenario.endpoint_admission = true;
    }

    if (auto* settings = yyjson_obj_get(cl,"stop_compliance"); settings && !yyjson_is_null(settings)) {
        auto& compliance = scenario.stop_compliance.emplace();
        compliance.seed = require_safe_int(settings,"seed","STOP compliance");
        compliance.approach = require_finite_num(settings,"approach_m","STOP compliance");
        compliance.roll_speed = require_finite_num(settings,"max_roll_speed_mps","STOP compliance");
        compliance.all_way = yyjson_is_true(yyjson_obj_get(settings,"allow_all_way"));
        auto* probabilities = yyjson_obj_get(settings,"rolling_willingness_by_type");
        if (!yyjson_is_obj(probabilities) || yyjson_obj_size(probabilities) == 0 ||
            compliance.approach <= 0 || compliance.roll_speed <= 0) throw std::runtime_error("Invalid STOP compliance");
        std::size_t i,n;
        yyjson_val *type,*value;
        yyjson_obj_foreach(probabilities,i,n,type,value) {
            const std::string name = yyjson_get_str(type);
            const double probability = require_finite_num(probabilities,name.c_str(),"STOP compliance");
            if (!find_corridor_profile(name) || probability < 0 || probability > 1) {
                throw std::runtime_error("Invalid STOP compliance probability: " + name);
            }
            compliance.probabilities.emplace(name,probability);
        }
    }

    if (yyjson_val* routing = yyjson_obj_get(cl, "routing")) {
        if (!yyjson_is_str(routing)) {
            throw std::runtime_error("Invalid corridor routing mode");
        }
        std::string r(yyjson_get_str(routing), yyjson_get_len(routing));
        if (r == "lane-count") scenario.routing_mode = RoutingMode::LaneCount;
        else if (r == "distance") scenario.routing_mode = RoutingMode::Distance;
        else if (r == "free-flow-time") scenario.routing_mode = RoutingMode::FreeFlowTime;
        else throw std::runtime_error("Invalid corridor routing mode: " + r);
    }
    if (auto* settings = yyjson_obj_get(cl,"congestion_routing"); settings && !yyjson_is_null(settings)) {
        const double interval = require_finite_num(settings,"update_interval_s","congestion routing");
        const double cooldown = require_finite_num(settings,"cooldown_s","congestion routing");
        const double saving = require_finite_num(settings,"minimum_saving_s","congestion routing");
        const double headway = require_finite_num(settings,"queue_headway_s","congestion routing");
        if (auto* delay = yyjson_obj_get(settings,"delay_model");
            delay && require_string(settings,"delay_model","congestion routing") != "snapshot") {
            throw std::runtime_error("Unsupported congestion forecast model");
        }
        if (scenario.routing_mode != RoutingMode::FreeFlowTime || interval < scenario.dt || cooldown < interval ||
            cooldown/scenario.dt > kMaxSafeInt || saving <= 0 || headway <= 0) {
            throw std::runtime_error("Invalid congestion routing");
        }
        scenario.congestion_routing = CongestionRouting{static_cast<int64_t>(std::ceil(interval/scenario.dt)),
            static_cast<int64_t>(std::ceil(cooldown/scenario.dt)),saving,headway};
    }
}

void parse_perception(PerceptionConfig& config, yyjson_val* sensors, yyjson_val* visibility,
    yyjson_val* responses, int64_t duration) {
    constexpr double pi = 3.14159265358979323846;
    const auto rows = [](yyjson_val* set, const char* key) {
        if (!set) return static_cast<yyjson_val*>(nullptr);
        if (!yyjson_is_obj(set)) throw std::runtime_error("Expected perception configuration object");
        auto* list = yyjson_obj_get(set, key);
        if (list && !yyjson_is_arr(list)) throw std::runtime_error(std::string("Expected perception array: ") + key);
        return list;
    };
    const auto num = [](yyjson_val* row, const char* key, double fallback) {
        return yyjson_obj_get(row, key) ? require_finite_num(row, key, "perception") : fallback;
    };
    const auto integer = [](yyjson_val* row, const char* key, int64_t fallback) {
        return yyjson_obj_get(row, key) ? require_safe_int(row, key, "perception") : fallback;
    };
    const auto optional_string = [](yyjson_val* row, const char* key) {
        return yyjson_obj_get(row, key) ? require_string(row, key, "perception") : std::string{};
    };
    const auto obstacles = [&](yyjson_val* set, std::vector<OpticalBox>& out) {
        std::unordered_set<std::string> ids;
        std::size_t i,n;
        yyjson_val* row;
        yyjson_arr_foreach(rows(set,"obstacles"),i,n,row) {
            OpticalBox box{require_string(row,"id","obstacle"),parse_vec3(yyjson_obj_get(row,"min_m"),"obstacle"),
                parse_vec3(yyjson_obj_get(row,"max_m"),"obstacle")};
            if (!ids.insert(box.id).second) throw std::runtime_error("Duplicate obstacle: " + box.id);
            for (int axis = 0; axis < 3; ++axis) {
                if (box.min[axis] >= box.max[axis]) throw std::runtime_error("Invalid obstacle bounds: " + box.id);
            }
            out.push_back(std::move(box));
        }
    };
    config.sensors_configured = sensors != nullptr;
    config.visibility_configured = visibility != nullptr;
    obstacles(sensors, config.sensor_boxes);
    obstacles(visibility, config.observer_boxes);
    std::unordered_set<std::string> ids;
    std::size_t i,n;
    yyjson_val* row;
    yyjson_arr_foreach(rows(sensors,"sensors"),i,n,row) {
        RangeSensor sensor;
        sensor.id = require_string(row,"id","range sensor");
        const auto type = require_string(row,"type",sensor.id);
        if (!ids.insert(sensor.id).second || (type != "radar" && type != "lidar")) {
            throw std::runtime_error("Invalid range sensor: " + sensor.id);
        }
        sensor.lidar = type == "lidar";
        auto* mount = yyjson_obj_get(row,"mount");
        auto* pose = mount ? mount : row;
        if (mount) {
            sensor.mount = require_string(mount,"agent_id",sensor.id);
            sensor.component = optional_string(mount,"component_id");
        }
        sensor.origin = parse_vec3(yyjson_obj_get(pose,"position_m"),sensor.id);
        const double yaw = mount ? num(pose,"yaw_rad",0) : require_finite_num(pose,"yaw_rad",sensor.id);
        const double pitch = num(pose,"pitch_rad",0), roll = num(pose,"roll_rad",0);
        sensor.basis = optical_basis(yaw,pitch,roll);
        sensor.report_pose = mount || pitch != 0 || roll != 0;
        sensor.period = require_safe_int(row,"period_ticks",sensor.id);
        sensor.phase = integer(row,"phase_tick",0);
        if (yyjson_obj_get(row,"latency_ticks")) sensor.latency = require_safe_int(row,"latency_ticks",sensor.id);
        sensor.range = require_finite_num(row,"range_m",sensor.id);
        if (std::abs(pitch) > pi/2 || sensor.period < 1 || sensor.phase < 0 || sensor.phase >= sensor.period ||
            sensor.latency.value_or(0) < 0 || sensor.latency.value_or(0) > kMaxSafeInt-duration || sensor.range <= 0) {
            throw std::runtime_error("Invalid range sensor schedule or geometry: " + sensor.id);
        }
        if (sensor.lidar) {
            auto* azimuths = yyjson_obj_get(row,"azimuths_rad");
            auto* elevations = yyjson_obj_get(row,"elevations_rad");
            if (!yyjson_is_arr(azimuths) || yyjson_arr_size(azimuths) == 0 ||
                (elevations && (!yyjson_is_arr(elevations) || yyjson_arr_size(elevations) == 0))) {
                throw std::runtime_error("Expected LiDAR beams: " + sensor.id);
            }
            const auto append = [&](double elevation) {
                std::size_t j,m;
                yyjson_val* a;
                yyjson_arr_foreach(azimuths,j,m,a) {
                    if (!yyjson_is_num(a)) throw std::runtime_error("Invalid LiDAR azimuth");
                    const double azimuth = yyjson_get_num(a);
                    sensor.beams.push_back({std::cos(elevation)*std::cos(azimuth),
                        std::cos(elevation)*std::sin(azimuth),std::sin(elevation)});
                }
            };
            if (elevations) {
                std::size_t j,m;
                yyjson_val* e;
                yyjson_arr_foreach(elevations,j,m,e) {
                    if (!yyjson_is_num(e) || std::abs(yyjson_get_num(e)) > pi/2) {
                        throw std::runtime_error("Invalid LiDAR elevation");
                    }
                    append(yyjson_get_num(e));
                }
            } else append(0);
            sensor.intensity = num(row,"min_return_intensity",0);
            if (auto* fog = yyjson_obj_get(row,"fog_backscatter")) {
                sensor.fog_bin = require_finite_num(fog,"range_bin_m",sensor.id);
                sensor.fog_fraction = require_finite_num(fog,"backscatter_fraction",sensor.id);
                if (sensor.fog_bin <= 0 || sensor.range/sensor.fog_bin > 4096 ||
                    sensor.fog_fraction < 0 || sensor.fog_fraction > 1) throw std::runtime_error("Invalid LiDAR fog parameters");
            }
            if (sensor.intensity < 0 || sensor.intensity > 1) throw std::runtime_error("Invalid LiDAR intensity");
        } else {
            sensor.half_fov = num(row,"half_fov_rad",pi);
            sensor.half_vertical = num(row,"half_vertical_fov_rad",pi/2);
            if (sensor.half_fov < 0 || sensor.half_fov > pi || sensor.half_vertical < 0 || sensor.half_vertical > pi/2) {
                throw std::runtime_error("Invalid radar field of view");
            }
            if (auto* rain = yyjson_obj_get(row,"rain_attenuation")) {
                sensor.frequency = require_finite_num(rain,"frequency_ghz",sensor.id);
                sensor.polarization = num(rain,"polarization_tilt_rad",0);
                if (sensor.frequency < 1 || sensor.frequency > 1000) throw std::runtime_error("Invalid radar frequency");
            }
            if (auto* clutter = yyjson_obj_get(row,"rain_clutter")) {
                sensor.clutter_trials = require_safe_int(clutter,"trials_per_scan",sensor.id);
                sensor.clutter_seed = require_safe_int(clutter,"seed",sensor.id);
                sensor.clutter_reference = require_finite_num(clutter,"reference_rain_mm_h",sensor.id);
                sensor.clutter_chance = require_finite_num(clutter,"probability_at_reference",sensor.id);
                sensor.fall_speed = num(clutter,"fall_speed_mps",0);
                if (sensor.clutter_trials < 0 || sensor.clutter_trials > 4096 || sensor.clutter_seed < 0 ||
                    sensor.clutter_reference <= 0 || sensor.clutter_chance < 0 || sensor.clutter_chance > 1 ||
                    sensor.fall_speed < 0) throw std::runtime_error("Invalid radar clutter");
            }
            if (auto* error = yyjson_obj_get(row,"measurement_error")) {
                sensor.error_seed = require_safe_int(error,"seed",sensor.id);
                sensor.range_error = num(error,"range_half_width_m",0);
                sensor.speed_error = num(error,"radial_speed_half_width_mps",0);
                if (sensor.error_seed < 0 || sensor.range_error < 0 || sensor.range_error > sensor.range ||
                    sensor.speed_error < 0) throw std::runtime_error("Invalid radar measurement error");
            }
        }
        config.sensors.push_back(std::move(sensor));
    }
    ids.clear();
    yyjson_arr_foreach(rows(visibility,"observers"),i,n,row) {
        DriverObserver observer;
        observer.id = require_string(row,"id","driver observer");
        observer.agent = require_string(row,"agent_id",observer.id);
        observer.targets = parse_id_array(yyjson_obj_get(row,"target_ids"),observer.id);
        observer.eye = parse_vec3(yyjson_obj_get(row,"eye_offset_m"),observer.id);
        observer.range = require_finite_num(row,"range_m",observer.id);
        observer.half_fov = num(row,"half_fov_rad",pi/2);
        observer.half_vertical = num(row,"half_vertical_fov_rad",pi/2);
        observer.transmission = num(row,"min_transmission",0.05);
        observer.period = integer(row,"period_ticks",1);
        if (!ids.insert(observer.id).second || observer.targets.empty() || observer.eye[2] <= 0 ||
            observer.range <= 0 || observer.half_fov < 0 || observer.half_fov > pi || observer.half_vertical < 0 ||
            observer.half_vertical > pi/2 || observer.transmission < 0 || observer.transmission > 1 || observer.period < 1) {
            throw std::runtime_error("Invalid driver visibility observer: " + observer.id);
        }
        config.observers.push_back(std::move(observer));
    }
    yyjson_arr_foreach(rows(responses,"profiles"),i,n,row) {
        const auto agent = require_string(row,"agent_id","driver response");
        DriverResponseProfile profile;
        profile.observer = require_string(row,"observer_id",agent);
        profile.targets = parse_id_array(yyjson_obj_get(row,"target_ids"),agent);
        profile.reaction = require_safe_int(row,"reaction_ticks",agent);
        profile.hold = require_safe_int(row,"hold_ticks",agent);
        profile.cap = require_finite_num(row,"max_speed_mps",agent);
        const auto observer = std::find_if(config.observers.begin(),config.observers.end(),
            [&](const auto& o){ return o.id == profile.observer && o.agent == agent; });
        if (observer == config.observers.end() || profile.targets.empty() || profile.reaction < 0 ||
            profile.reaction > duration || profile.hold < 1 || profile.hold > duration || profile.cap < 0 ||
            std::any_of(profile.targets.begin(),profile.targets.end(),[&](const auto& id) {
                return std::find(observer->targets.begin(),observer->targets.end(),id) == observer->targets.end();
            })) throw std::runtime_error("Invalid driver response profile: " + agent);
        std::size_t j,m;
        yyjson_val* gap;
        yyjson_arr_foreach(rows(row,"attention_gaps"),j,m,gap) {
            const auto start = require_safe_int(gap,"tick",agent), end = require_safe_int(gap,"until_tick",agent);
            if (start < 0 || end <= start || end > duration+1) throw std::runtime_error("Invalid driver attention gap");
            profile.gaps.emplace_back(start,end);
        }
        if (!config.responses.emplace(agent,std::move(profile)).second) throw std::runtime_error("Duplicate driver response profile");
    }
}

std::vector<TurnRestriction> parse_turn_restrictions(yyjson_val* rows, const std::unordered_set<std::string>& lane_ids) {
    if (!rows) return {};
    if (!yyjson_is_arr(rows)) throw std::runtime_error("Expected route restrictions array");
    std::vector<TurnRestriction> rules;
    std::unordered_set<std::string> ids;
    std::size_t index, count;
    yyjson_val* row = nullptr;
    yyjson_arr_foreach(rows, index, count, row) {
        const auto id = require_string(row, "id", "route restriction");
        const auto kind = require_string(row, "kind", id);
        if (!ids.insert(id).second || (kind != "no" && kind != "only")) {
            throw std::runtime_error("Invalid route restriction: " + id);
        }
        auto* windows = yyjson_obj_get(row, "active_ticks");
        if (yyjson_obj_get(row, "calendar") || (windows && (!yyjson_is_arr(windows) || yyjson_arr_size(windows) == 0))) {
            throw std::runtime_error("Native route restriction requires evaluated active_ticks: " + id);
        }
        TurnRestriction rule;
        rule.only = kind == "only";
        std::size_t i, n;
        yyjson_val* item = nullptr;
        yyjson_arr_foreach(windows, i, n, item) {
            const auto tick = require_safe_int(item, "tick", id);
            const auto until = require_safe_int(item, "until_tick", id);
            if (tick < 0 || until <= tick || (!rule.windows.empty() && rule.windows.back().until_tick > tick)) {
                throw std::runtime_error("Invalid route restriction active intervals: " + id);
            }
            rule.windows.push_back({tick, until});
        }
        const auto to_set = [&](yyjson_val* value) {
            const auto identifiers = parse_id_array(value, id);
            std::unordered_set<std::string> unique(identifiers.begin(), identifiers.end());
            if (unique.empty() || unique.size() != identifiers.size()) {
                throw std::runtime_error("Invalid route restriction ID set: " + id);
            }
            return unique;
        };
        if (auto* types = yyjson_obj_get(row, "applies_to_types")) rule.applies_to = to_set(types);
        if (auto* types = yyjson_obj_get(row, "except_types")) rule.exceptions = to_set(types);
        auto* groups = yyjson_obj_get(row, "lane_groups");
        if (!yyjson_is_arr(groups) || yyjson_arr_size(groups) < 2) {
            throw std::runtime_error("Invalid route restriction lane groups: " + id);
        }
        yyjson_arr_foreach(groups, i, n, item) {
            auto group = to_set(item);
            for (const auto& lane : group) {
                if (!lane_ids.count(lane)) throw std::runtime_error("Unknown route restriction lane: " + lane);
            }
            rule.lane_groups.push_back(std::move(group));
        }
        rules.push_back(std::move(rule));
    }
    return rules;
}

Weather parse_weather(yyjson_val* config) {
    if (!yyjson_is_obj(config)) throw std::runtime_error("Expected weather configuration");
    Weather result;
    auto* rows = yyjson_obj_get(config, "volumes");
    auto* ambient = yyjson_obj_get(config, "ambient");
    auto* drying = yyjson_obj_get(config, "surface_drying");
    if ((rows && !yyjson_is_arr(rows)) || (!rows && !ambient && !drying)) {
        throw std::runtime_error("Expected weather volumes array");
    }
    const auto number = [](yyjson_val* row, const char* key, double fallback, const std::string& context) {
        return yyjson_obj_get(row, key) ? require_finite_num(row, key, context) : fallback;
    };
    std::unordered_set<std::string> ids;
    std::size_t i, n;
    yyjson_val* row;
    yyjson_arr_foreach(rows, i, n, row) {
        WeatherVolume volume;
        volume.id = require_string(row, "id", "weather volume");
        volume.tick = require_safe_int(row, "tick", volume.id);
        volume.until_tick = require_safe_int(row, "until_tick", volume.id);
        volume.extinction = number(row, "optical_extinction_per_m", 0, volume.id);
        volume.grip = number(row, "grip_scale", 1, volume.id);
        volume.rain = number(row, "rain_mm_h", 0, volume.id);
        if (auto* shelter = yyjson_obj_get(row, "shelter_from_ambient")) {
            if (!yyjson_is_bool(shelter)) throw std::runtime_error("Invalid weather shelter: " + volume.id);
            volume.shelter = yyjson_get_bool(shelter);
        }
        if (auto* floor = yyjson_obj_get(row, "floor_triangle_m")) {
            const auto points = parse_polyline(floor, volume.id);
            volume.height = require_finite_num(row, "height_m", volume.id);
            if (points.size() != 3 || volume.height <= 0) throw std::runtime_error("Invalid weather prism: " + volume.id);
            const auto& a = points[0];
            const auto& b = points[1];
            const auto& c = points[2];
            const double determinant = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
            if (!std::isfinite(determinant) || std::abs(determinant) <= 1e-10) {
                throw std::runtime_error("Degenerate weather prism: " + volume.id);
            }
            volume.floor = std::array<Vec3, 3>{a, b, c};
            for (std::size_t axis = 0; axis < 3; ++axis) {
                volume.min[axis] = std::min({a[axis], b[axis], c[axis]});
                volume.max[axis] = std::max({a[axis], b[axis], c[axis]});
            }
            volume.max[2] += volume.height;
        } else {
            volume.min = parse_vec3(yyjson_obj_get(row, "min_m"), volume.id);
            volume.max = parse_vec3(yyjson_obj_get(row, "max_m"), volume.id);
        }
        if (!ids.insert(volume.id).second || volume.min[0] >= volume.max[0] || volume.min[1] >= volume.max[1] ||
            volume.min[2] >= volume.max[2] || !std::isfinite(volume.max[2]) || volume.tick < 0 ||
            volume.until_tick <= volume.tick || volume.extinction < 0 || volume.rain < 0 ||
            volume.grip <= 0 || volume.grip > 1) throw std::runtime_error("Invalid weather volume: " + volume.id);
        result.volumes.push_back(std::move(volume));
    }
    const auto append_period = [&](yyjson_val* state, bool interval) {
        if (!yyjson_is_obj(state)) throw std::runtime_error("Expected ambient weather state");
        AmbientWeatherPeriod period;
        if (interval) {
            period.tick = require_safe_int(state, "tick", "ambient weather");
            period.until_tick = require_safe_int(state, "until_tick", "ambient weather");
            if (period.tick < 0 || period.tick >= period.until_tick ||
                (!result.periods.empty() && period.tick < result.periods.back().until_tick)) {
                throw std::runtime_error("Invalid ambient weather interval");
            }
        }
        std::size_t ai, an;
        yyjson_val *key, *value;
        yyjson_obj_foreach(state, ai, an, key, value) {
            const std::string field = yyjson_get_str(key);
            if (interval && (field == "tick" || field == "until_tick")) continue;
            if (field == "condition" || field == "surface") {
                period.state[field] = require_string(state, field.c_str(), "ambient weather");
                continue;
            }
            const double x = require_finite_num(state, field.c_str(), "ambient weather");
            if (field == "visibility_m") {
                period.extinction = std::log(20.0) / x;
                if (x <= 0 || !std::isfinite(period.extinction)) throw std::runtime_error("Invalid ambient visibility");
            } else if (field == "grip_scale") {
                if (x <= 0 || x > 1) throw std::runtime_error("Invalid ambient grip");
                period.grip = x;
            } else if (field == "rain_mm_h" || field == "snow_mm_h" || field == "wind_mps" ||
                field == "water_film_mm" || field == "snow_mm" || field == "cloud_cover" || field == "time_of_day_h") {
                if (x < 0 || (field == "cloud_cover" && x > 1) || (field == "time_of_day_h" && x >= 24)) {
                    throw std::runtime_error("Invalid ambient weather field: " + field);
                }
            } else if (field != "temperature_c" && field != "wind_from_rad") {
                throw std::runtime_error("Unknown ambient weather field: " + field);
            }
            period.state[field] = x;
        }
        if (period.state.empty()) throw std::runtime_error("Expected ambient weather state");
        result.periods.push_back(std::move(period));
    };
    if (ambient) {
        if (yyjson_is_arr(ambient)) {
            if (yyjson_arr_size(ambient) == 0) throw std::runtime_error("Expected ambient weather periods");
            yyjson_arr_foreach(ambient, i, n, row) append_period(row, true);
        } else {
            append_period(ambient, false);
        }
    }
    if (drying) {
        SurfaceDrying film;
        film.tick = require_safe_int(drying, "tick", "surface drying");
        if (yyjson_obj_get(drying, "until_tick")) film.until_tick = require_safe_int(drying, "until_tick", "surface drying");
        film.initial_film = require_finite_num(drying, "initial_water_film_mm", "surface drying");
        film.drainage = require_finite_num(drying, "drainage_time_ticks", "surface drying");
        film.evaporation = number(drying, "evaporation_mm_per_tick", 0, "surface drying");
        film.wet_grip = require_finite_num(drying, "wet_grip_scale", "surface drying");
        if (film.tick < 0 || film.tick >= film.until_tick || film.initial_film < 0 || film.drainage <= 0 ||
            film.evaporation < 0 || film.wet_grip <= 0 || film.wet_grip > 1) throw std::runtime_error("Invalid surface drying");
        for (const auto& ambient_period : result.periods) {
            if (ambient_period.tick >= film.until_tick || ambient_period.until_tick <= film.tick) continue;
            for (const auto* key : {"rain_mm_h", "snow_mm_h"}) {
                const auto found = ambient_period.state.find(key);
                if (found != ambient_period.state.end() && std::get<double>(found->second) > 0) {
                    throw std::runtime_error("Surface drying overlaps precipitation");
                }
            }
        }
        result.drying = film;
    }
    return result;
}

struct PedestrianLink {
    LaneInput lane;
    std::string from;
    std::string to;
    std::string refuge;
    double length = 0;
    PedestrianStage crossing;
};

struct PedestrianGraph {
    std::unordered_map<std::string, Vec3> nodes;
    std::unordered_map<std::string, std::vector<std::size_t>> outgoing;
    std::vector<PedestrianLink> links;
};

PedestrianGraph parse_pedestrian_graph(yyjson_val* graph, Scenario& scenario) {
    PedestrianGraph result;
    if (!graph) return result;
    if (!yyjson_is_obj(graph) || !yyjson_is_arr(yyjson_obj_get(graph, "nodes")) ||
        !yyjson_is_arr(yyjson_obj_get(graph, "links"))) {
        throw std::runtime_error("Invalid pedestrian network");
    }
    std::size_t i, n;
    yyjson_val* row;
    yyjson_arr_foreach(yyjson_obj_get(graph, "nodes"), i, n, row) {
        const auto id = require_string(row, "id", "pedestrian node");
        if (!result.nodes.emplace(id, parse_vec3(yyjson_obj_get(row, "position_m"), id)).second) {
            throw std::runtime_error("Duplicate pedestrian node: " + id);
        }
    }
    std::unordered_set<std::string> refuges;
    yyjson_arr_foreach(yyjson_obj_get(graph, "refuges"), i, n, row) {
        const auto id = require_string(row, "id", "pedestrian refuge");
        const auto capacity = require_safe_int(row, "capacity", id);
        if (capacity <= 0 || !refuges.insert(id).second) throw std::runtime_error("Invalid pedestrian refuge: " + id);
        scenario.pedestrian_refuges.emplace_back(id, capacity);
    }
    std::unordered_map<std::string, std::string> node_refuges;
    std::unordered_set<std::string> link_ids, linked_refuges;
    yyjson_arr_foreach(yyjson_obj_get(graph, "links"), i, n, row) {
        PedestrianLink link;
        auto& lane = link.lane;
        lane.id = require_string(row, "id", "pedestrian link");
        if (yyjson_obj_get(row, "room_left_m") || yyjson_obj_get(row, "room_right_m")) {
            const double left = require_finite_num(row, "room_left_m", lane.id), right = require_finite_num(row, "room_right_m", lane.id);
            if (left < 0 || right < 0) throw std::runtime_error("Invalid pedestrian link room: " + lane.id);
            scenario.pedestrian_link_rooms[lane.id] = {left, right};
        }
        link.from = require_string(row, "from_node_id", lane.id);
        link.to = require_string(row, "to_node_id", lane.id);
        if (!link_ids.insert(lane.id).second || link.from == link.to ||
            !result.nodes.count(link.from) || !result.nodes.count(link.to)) {
            throw std::runtime_error("Invalid pedestrian link: " + lane.id);
        }
        const auto& start = result.nodes.at(link.from);
        const auto& end = result.nodes.at(link.to);
        auto* path = yyjson_obj_get(row, "path_m");
        if (yyjson_obj_get(row, "refuge_id")) link.refuge = require_string(row, "refuge_id", lane.id);
        if (yyjson_obj_get(row, "crosswalk_id")) {
            const auto id = require_string(row, "crosswalk_id", lane.id);
            const auto crossing = std::find_if(scenario.crosswalks.begin(), scenario.crosswalks.end(),
                [&](const auto& value) { return value.id == id; });
            if (crossing == scenario.crosswalks.end() || path || !link.refuge.empty() ||
                !((start == crossing->start && end == crossing->end) ||
                  (end == crossing->start && start == crossing->end))) {
                throw std::runtime_error("Invalid pedestrian crosswalk link: " + lane.id);
            }
            link.crossing.crossing = static_cast<std::size_t>(crossing - scenario.crosswalks.begin());
            link.crossing.direction = start == crossing->start ? 1 : -1;
        }
        lane.centerline_m = path ? parse_polyline(path, lane.id) : std::vector<Vec3>{start, end};
        if (lane.centerline_m.front() != start || lane.centerline_m.back() != end) {
            throw std::runtime_error("Disconnected pedestrian link: " + lane.id);
        }
        if (refuges.count(link.refuge)) {
            linked_refuges.insert(link.refuge);
            for (const auto* node : {&link.from, &link.to}) {
                const auto [found, inserted] = node_refuges.emplace(*node, link.refuge);
                if (!inserted && found->second != link.refuge) throw std::runtime_error("Overlapping refuges at " + *node);
            }
        }
        result.outgoing[link.from].push_back(result.links.size());
        result.links.push_back(std::move(link));
    }
    if (linked_refuges != refuges) throw std::runtime_error("Unlinked pedestrian refuge");
    for (auto& [node, ids] : result.outgoing) {
        std::sort(ids.begin(), ids.end(), [&](auto a, auto b) { return result.links[a].lane.id < result.links[b].lane.id; });
    }
    std::vector<LaneInput> lanes;
    std::unordered_set<std::size_t> mapped_crossings;
    for (auto& link : result.links) {
        if (link.crossing.crossing) {
            auto& step = link.crossing;
            step.entry_refuge = node_refuges[link.from];
            step.destination_refuge = node_refuges[link.to];
            if (!step.entry_refuge.empty() && !step.destination_refuge.empty() && step.entry_refuge != step.destination_refuge) {
                throw std::runtime_error("Crosswalk connects distinct capacity-limited refuges");
            }
            auto& crosswalk = scenario.crosswalks[*step.crossing];
            const auto first = step.direction == 1 ? step.entry_refuge : step.destination_refuge;
            const auto last = step.direction == 1 ? step.destination_refuge : step.entry_refuge;
            if (!mapped_crossings.insert(*step.crossing).second &&
                crosswalk.endpoint_refuges != std::array<std::string, 2>{first, last}) {
                throw std::runtime_error("Inconsistent refuge endpoints: " + crosswalk.id);
            }
            crosswalk.endpoint_refuges = {first, last};
        } else if (const auto next = result.outgoing.find(link.to); next != result.outgoing.end()) {
            for (auto index : next->second) {
                if (!result.links[index].crossing.crossing) link.lane.successors.push_back(result.links[index].lane.id);
            }
        }
        if (!link.refuge.empty()) scenario.pedestrian_link_refuges.emplace(link.lane.id, link.refuge);
        lanes.push_back(link.lane);
    }
    scenario.pedestrian_network.build(std::move(lanes), {}, RoutingMode::Distance);
    for (auto& link : result.links) link.length = scenario.pedestrian_network.lane_length(link.lane.id);
    return result;
}

std::vector<PedestrianStage> pedestrian_itinerary(const PedestrianGraph& graph, const Scenario& scenario,
    const std::string& from, const std::string& to) {
    if (from == to || !graph.nodes.count(from) || !graph.nodes.count(to)) return {};
    std::set<std::pair<double, std::string>> frontier{{0, from}};
    std::unordered_map<std::string, double> distances{{from, 0}};
    std::unordered_map<std::string, std::size_t> previous;
    while (!frontier.empty()) {
        const auto [cost, node] = *frontier.begin();
        frontier.erase(frontier.begin());
        if (distances.at(node) != cost) continue;
        if (node == to) break;
        const auto next = graph.outgoing.find(node);
        if (next == graph.outgoing.end()) continue;
        for (const auto i : next->second) {
            const auto& link = graph.links[i];
            const double candidate = cost + link.length;
            const auto old = distances.find(link.to);
            if (old != distances.end() && old->second <= candidate) continue;
            distances[link.to] = candidate;
            previous[link.to] = i;
            frontier.emplace(candidate, link.to);
        }
    }
    if (!previous.count(to)) return {};
    std::vector<const PedestrianLink*> path;
    for (auto node = to; node != from;) {
        const auto& link = graph.links[previous.at(node)];
        path.push_back(&link);
        node = link.from;
    }
    std::reverse(path.begin(), path.end());
    std::vector<PedestrianStage> steps;
    std::vector<std::string> sidewalk;
    std::string refuge;
    auto finish_sidewalk = [&] {
        if (sidewalk.empty()) return;
        PedestrianStage stage;
        stage.sidewalk = scenario.pedestrian_network.build_route(sidewalk);
        stage.entry_refuge = refuge;
        steps.push_back(std::move(stage));
        sidewalk.clear();
    };
    for (std::size_t i = 0; i < path.size(); ++i) {
        const auto& link = *path[i];
        if (link.crossing.crossing) {
            finish_sidewalk();
            auto step = link.crossing;
            step.refuge_id = step.entry_refuge;
            if (step.refuge_id.empty() && i > 0) step.refuge_id = path[i - 1]->refuge;
            steps.push_back(std::move(step));
        } else {
            const auto finite = std::any_of(scenario.pedestrian_refuges.begin(), scenario.pedestrian_refuges.end(),
                [&](const auto& row) { return row.first == link.refuge; });
            const auto id = finite ? link.refuge : std::string{};
            if (id != refuge) finish_sidewalk();
            refuge = id;
            sidewalk.push_back(link.lane.id);
        }
    }
    finish_sidewalk();
    return steps;
}

void parse_map(yyjson_val* root, Scenario& scenario, std::unordered_set<std::string>& allowed_types) {
    if (!yyjson_is_obj(root)) {
        throw std::runtime_error("Expected a semantic map object");
    }
    if (yyjson_val* meta = yyjson_obj_get(root, "import_metadata")) {
        if (yyjson_is_obj(meta)) {
            yyjson_val* resolved = yyjson_obj_get(meta, "controls_resolved");
            if (yyjson_is_false(resolved)) {
                throw std::runtime_error("Imported map has unresolved traffic controls");
            }
        }
    }
    if (require_string(root, "topology_version", "map") != "connected-3d-v1") {
        throw std::runtime_error("Routing requires topology version connected-3d-v1");
    }

    static const char* kUnsupportedMapKeys[] = {
        "filtering_zones",
        "seam_filtering_zones",
        "motorcycle_filtering",
        "parking_facilities",
        "parking",
        "taiwan_junctions",
        "geometric_movement_clearance",
        "pullovers",
    };
    for (const char* key : kUnsupportedMapKeys) {
        reject_if_nonempty_feature(root, key, "map");
    }

    yyjson_val* lanes_arr = yyjson_obj_get(root, "lanes");
    if (!yyjson_is_arr(lanes_arr) || yyjson_arr_size(lanes_arr) == 0) {
        throw std::runtime_error("Expected non-empty lanes array in map");
    }
    yyjson_val* movements_arr = yyjson_obj_get(root, "movements");
    if (!yyjson_is_arr(movements_arr)) {
        throw std::runtime_error("Expected movements array in map");
    }
    yyjson_val* signal_groups_arr = yyjson_obj_get(root, "signal_groups");
    yyjson_val* stop_lines_arr = yyjson_obj_get(root, "stop_lines");
    if (!yyjson_is_arr(signal_groups_arr) || !yyjson_is_arr(stop_lines_arr)) {
        throw std::runtime_error("Expected signal_groups and stop_lines arrays in map");
    }

    allowed_types.insert("car");
    allowed_types.insert("motorcycle");

    std::vector<LaneInput> lanes;
    lanes.reserve(yyjson_arr_size(lanes_arr));
    const bool use_road_mesh = std::any_of(scenario.crash_physics.guardrail_vehicle_geometry.begin(),
        scenario.crash_physics.guardrail_vehicle_geometry.end(), [](const auto& entry) {
            return entry.second.wheel_assembly && entry.second.wheel_assembly->release_lane_road;
        }) || std::any_of(scenario.crash_physics.breakaway_poles.begin(), scenario.crash_physics.breakaway_poles.end(),
            [](const auto& entry) { return entry.second.fall_lane_road; }) ||
        std::any_of(scenario.crash_physics.guardrail_runs.begin(), scenario.crash_physics.guardrail_runs.end(),
            [](const auto& run) { return run.dynamics && run.dynamics->released_lane_road; });
    const bool use_crossfall = use_road_mesh || std::any_of(scenario.crash_physics.articulations.begin(),
        scenario.crash_physics.articulations.end(), [](const auto& entry) { return entry.second.lane_crossfall_contacts; });
    double terrain = 0;
    std::unordered_set<std::string> lane_ids;
    std::unordered_map<std::string, std::string> filtering_peers;
    std::size_t idx = 0;
    std::size_t max = 0;
    yyjson_val* lane_val = nullptr;
    yyjson_arr_foreach(lanes_arr, idx, max, lane_val) {
        if (!yyjson_is_obj(lane_val)) {
            throw std::runtime_error("Expected lane object");
        }
        static const char* kUnsupportedLaneKeys[] = {
            "motorcycle_filtering", "seam_filtering", "emergency_passage", "pullover", "shoulder", "waiting_area"
        };
        for (const char* key : kUnsupportedLaneKeys) {
            reject_if_nonempty_feature(lane_val, key, "lane");
        }

        LaneInput lane;
        lane.id = require_string(lane_val, "id", "lane");
        const auto* junction_kind = yyjson_get_str(yyjson_obj_get(lane_val,"source_junction"));
        if (junction_kind && std::string_view(junction_kind) == "roundabout" &&
            yyjson_get_int(yyjson_obj_get(lane_val,"source_lane_count")) == 1) scenario.roundabout_lanes.insert(lane.id);
        if (!lane_ids.insert(lane.id).second) {
            throw std::runtime_error("Duplicate lane ID: " + lane.id);
        }
        lane.centerline_m = parse_polyline(yyjson_obj_get(lane_val, "centerline_m"), "lane " + lane.id);
        if (use_crossfall) {
            auto* left = yyjson_obj_get(lane_val, "left_boundary_m");
            auto* right = yyjson_obj_get(lane_val, "right_boundary_m");
            if (left && !yyjson_is_null(left) && right && !yyjson_is_null(right)) {
                scenario.crash_road_boundaries.emplace(lane.id, Scenario::LaneRoadBoundaries{
                    parse_polyline(left, "lane " + lane.id + " left_boundary_m"),
                    parse_polyline(right, "lane " + lane.id + " right_boundary_m")});
            }
        }
        const auto* road_class = yyjson_get_str(yyjson_obj_get(lane_val, "road_class"));
        if (use_road_mesh && (!road_class || std::string_view(road_class) != "tunnel")) {
            const auto lower_terrain = [&](const std::vector<Vec3>& points) {
                for (const auto& point : points) terrain = std::min(terrain, point[2]);
            };
            lower_terrain(lane.centerline_m);
            if (const auto edges = scenario.crash_road_boundaries.find(lane.id); edges != scenario.crash_road_boundaries.end()) {
                lower_terrain(edges->second.left);
                lower_terrain(edges->second.right);
            }
        }
        lane.successors = parse_id_array(yyjson_obj_get(lane_val, "successors"), "lane " + lane.id + " successors");
        for (const auto& t : parse_id_array(yyjson_obj_get(lane_val, "allowed_types"), "lane " + lane.id + " allowed_types")) {
            lane.allowed_types.insert(t);
            allowed_types.insert(t);
        }
        if (yyjson_val* spd = yyjson_obj_get(lane_val, "speed_limit_mps")) {
            lane.has_speed_limit = true;
            lane.speed_limit_mps = require_finite_num(lane_val, "speed_limit_mps", "lane " + lane.id);
            scenario.posted_limits[lane.id] = lane.speed_limit_mps;
        }
        lane.speed_limit_by_type_mps = parse_class_limits(lane_val, lane.id, scenario.freeway);
        if (!lane.speed_limit_by_type_mps.empty()) scenario.lane_class_limits[lane.id] = lane.speed_limit_by_type_mps;
        if (yyjson_val* w = yyjson_obj_get(lane_val, "width_m")) {
            if (!yyjson_is_null(w)) {
                lane.has_width = true;
                lane.width_m = require_finite_num(lane_val, "width_m", "lane " + lane.id);
                if (lane.width_m <= 0.0) {
                    throw std::runtime_error("Invalid lane width: " + lane.id);
                }
            }
        }
        if (auto* filtering = yyjson_obj_get(lane_val, "filtering"); filtering && !yyjson_is_null(filtering)) {
            if (yyjson_obj_get(filtering, "seam_lane_id")) {
                filtering_peers.emplace(lane.id, require_string(filtering, "seam_lane_id", lane.id));
            }
            const auto number_or = [&](const char* key, double fallback) {
                return yyjson_obj_get(filtering, key) ? require_finite_num(filtering, key, lane.id) : fallback;
            };
            const auto side = require_string(filtering, "side", lane.id);
            const auto& first = lane.centerline_m.front();
            const auto& last = lane.centerline_m.back();
            const double length = std::hypot(last[0] - first[0], last[1] - first[1]);
            FilteringInput settings{};
            settings.lane_width = require_finite_num(filtering, "width_m", lane.id);
            if (lane.has_width) settings.lane_width = std::min(settings.lane_width, lane.width_m);
            settings.side = side == "left" ? 1 : -1;
            settings.start = require_finite_num(filtering, "start_s_m", lane.id);
            settings.end = require_finite_num(filtering, "end_s_m", lane.id);
            settings.return_margin = number_or("return_margin_m", 4);
            settings.edge_clearance = number_or("edge_clearance_m", 0.1);
            settings.lateral_clearance = number_or("lateral_clearance_m", 0.15);
            settings.longitudinal_clearance = number_or("longitudinal_clearance_m", 0.45);
            settings.max_lateral_speed = number_or("max_lateral_speed_mps", 0.8);
            settings.max_speed = number_or("max_filter_speed_mps", 4);
            settings.lookahead = number_or("lookahead_m", 9);
            settings.speed_advantage = number_or("min_speed_advantage_mps", 0.5);
            if ((side != "left" && side != "right") || lane.centerline_m.size() != 2 || first[2] != last[2] ||
                settings.start < 0 || settings.end >= length || settings.end <= settings.start ||
                settings.return_margin < 0 || settings.return_margin >= settings.end - settings.start ||
                settings.edge_clearance < 0 || settings.edge_clearance >= settings.lane_width / 2 ||
                settings.max_lateral_speed <= 0 || settings.max_speed <= 0 || settings.lookahead <= 0 ||
                settings.lateral_clearance < 0 || settings.longitudinal_clearance < 0 || settings.speed_advantage < 0) {
                throw std::runtime_error("Invalid motorcycle filtering settings: " + lane.id);
            }
            scenario.lane_filtering.emplace(lane.id, settings);
        }
        lanes.push_back(std::move(lane));
    }
    scenario.posted_limits_by_type = build_class_posted_limits(scenario.lane_class_limits, scenario.posted_limits);

    std::vector<MovementInput> movements;
    movements.reserve(yyjson_arr_size(movements_arr));
    std::unordered_set<std::string> movement_ids;
    std::unordered_map<std::string, std::vector<std::string>> movement_conflicts;
    yyjson_val* mov_val = nullptr;
    yyjson_arr_foreach(movements_arr, idx, max, mov_val) {
        if (!yyjson_is_obj(mov_val)) {
            throw std::runtime_error("Expected movement object");
        }
        static const char* kUnsupportedMovKeys[] = {
            "yield_rule", "right_turn_on_red", "stop_sign",
            "all_way_stop", "single_lane", "rail_crossing", "taiwan_junction",
            "caution_speed_mps", "follower_exit_movement_id",
            "credit_committed_exit_occupancy", "credit_recent_exit_occupancy"
        };
        for (const char* key : kUnsupportedMovKeys) {
            reject_if_nonempty_feature(mov_val, key, "movement");
        }

        MovementInput mov;
        mov.id = require_string(mov_val, "id", "movement");
        if (!movement_ids.insert(mov.id).second) {
            throw std::runtime_error("Duplicate movement ID: " + mov.id);
        }
        mov.incoming_lane_id = require_string(mov_val, "incoming_lane_id", "movement " + mov.id);
        mov.outgoing_lane_id = require_string(mov_val, "outgoing_lane_id", "movement " + mov.id);
        mov.path_m = parse_polyline(yyjson_obj_get(mov_val, "path_m"), "movement " + mov.id);
        if (yyjson_obj_get(mov_val, "speed_limit_mps") != nullptr) {
            mov.has_speed_limit = true;
            mov.speed_limit_mps = require_finite_num(mov_val, "speed_limit_mps", "movement " + mov.id);
        }
        if (yyjson_obj_get(mov_val, "curve_min_radius_m") != nullptr) {
            mov.curve_min_radius_m = require_finite_num(mov_val, "curve_min_radius_m", "movement " + mov.id);
            if (mov.curve_min_radius_m <= 0.0) throw std::runtime_error("Invalid movement curve radius: " + mov.id);
        }
        if (yyjson_val* conf = yyjson_obj_get(mov_val, "conflict_movement_ids")) {
            if (!yyjson_is_null(conf)) {
                movement_conflicts[mov.id] = parse_id_array(conf, "movement " + mov.id + " conflict_movement_ids");
            }
        }
        movements.push_back(std::move(mov));
    }

    std::unordered_map<std::string, Vec3> lane_end_points;
    lane_end_points.reserve(lanes.size());
    for (const auto& lane : lanes) {
        if (!lane.centerline_m.empty()) {
            lane_end_points.emplace(lane.id, lane.centerline_m.back());
        }
    }

    std::unordered_map<std::string, std::string> movement_incoming_lane;
    movement_incoming_lane.reserve(movements.size());
    for (const auto& mov : movements) {
        movement_incoming_lane.emplace(mov.id, mov.incoming_lane_id);
        const auto conf_it = movement_conflicts.find(mov.id);
        if (conf_it != movement_conflicts.end()) {
            for (const auto& other_id : conf_it->second) {
                if (movement_ids.count(other_id) == 0) {
                    throw std::runtime_error("Unknown conflicting movement: " + other_id);
                }
            }
        }
    }

    std::unordered_map<std::string, StopLine> stop_lines_by_id;
    std::vector<StopLine> stop_lines;
    stop_lines.reserve(yyjson_arr_size(stop_lines_arr));
    yyjson_val* stop_val = nullptr;
    yyjson_arr_foreach(stop_lines_arr, idx, max, stop_val) {
        if (!yyjson_is_obj(stop_val)) {
            throw std::runtime_error("Expected stop line object");
        }
        StopLine stop;
        stop.id = require_string(stop_val, "id", "stop_line");
        if (stop_lines_by_id.count(stop.id) > 0) {
            throw std::runtime_error("Duplicate stop line ID: " + stop.id);
        }
        stop.lane_id = require_string(stop_val, "lane_id", "stop_line " + stop.id);
        if (lane_ids.count(stop.lane_id) == 0) {
            throw std::runtime_error("Unknown stop line lane: " + stop.lane_id);
        }
        stop.line_m = parse_polyline(yyjson_obj_get(stop_val, "line_m"), "stop_line " + stop.id);
        if (stop.line_m.size() < 2) {
            throw std::runtime_error("Invalid stop line geometry: " + stop.id);
        }
        stop_lines_by_id.emplace(stop.id, stop);
        stop_lines.push_back(std::move(stop));
    }

    std::unordered_set<std::string> group_ids;
    std::unordered_set<std::string> used_stop_ids;
    scenario.signal_groups.reserve(yyjson_arr_size(signal_groups_arr));
    yyjson_val* group_val = nullptr;
    yyjson_arr_foreach(signal_groups_arr, idx, max, group_val) {
        if (!yyjson_is_obj(group_val)) {
            throw std::runtime_error("Expected signal group object");
        }
        SignalGroup group;
        group.id = require_string(group_val, "id", "signal_group");
        if (!group_ids.insert(group.id).second) {
            throw std::runtime_error("Duplicate signal group ID: " + group.id);
        }
        group.stop_line_ids = parse_id_array(
            yyjson_obj_get(group_val, "stop_line_ids"), "signal_group " + group.id + " stop_line_ids");
        group.movement_ids = parse_id_array(
            yyjson_obj_get(group_val, "movement_ids"), "signal_group " + group.id + " movement_ids");
        if (group.movement_ids.empty()) {
            bool pedestrian_signal = false;
            std::size_t ci, cn;
            yyjson_val* row = nullptr;
            yyjson_arr_foreach(yyjson_obj_get(root, "crosswalks"), ci, cn, row) {
                const char* id = yyjson_get_str(yyjson_obj_get(row, "signal_group_id"));
                pedestrian_signal |= id && group.id == id;
            }
            if (!pedestrian_signal || !group.stop_line_ids.empty()) {
                throw std::runtime_error("Unsupported corridor controls: no movements in signal " + group.id);
            }
        }
        for (const auto& stop_id : group.stop_line_ids) {
            if (stop_lines_by_id.count(stop_id) == 0) {
                throw std::runtime_error("Unknown stop line: " + stop_id);
            }
        }
        for (const auto& mov_id : group.movement_ids) {
            if (movement_ids.count(mov_id) == 0) {
                throw std::runtime_error("Unknown signal movement: " + mov_id);
            }
            const std::string& lane_id = movement_incoming_lane.at(mov_id);
            const StopLine* matched = nullptr;
            std::size_t match_count = 0;
            for (const auto& stop_id : group.stop_line_ids) {
                const StopLine& candidate = stop_lines_by_id.at(stop_id);
                if (candidate.lane_id == lane_id) {
                    matched = &candidate;
                    ++match_count;
                }
            }
            if (match_count != 1 || scenario.permit_by_movement.count(mov_id) > 0) {
                throw std::runtime_error(
                    "Unsupported corridor controls: movement " + mov_id + " needs one signal and one stop line for " + lane_id);
            }
            const auto end_it = lane_end_points.find(lane_id);
            if (end_it == lane_end_points.end() || !touches_endpoint(matched->line_m, end_it->second)) {
                throw std::runtime_error(
                    "Stop line " + matched->id + " must cross the endpoint of lane " + lane_id);
            }
            used_stop_ids.insert(matched->id);

            MovementPermit permit;
            permit.key = scenario.permits.size();
            permit.movement_id = mov_id;
            permit.signal_group_id = group.id;
            permit.stop_line_id = matched->id;
            scenario.permit_by_movement.emplace(mov_id, permit.key);
            scenario.permits.push_back(std::move(permit));
        }
        scenario.signal_groups.push_back(std::move(group));
    }

    yyjson_val* stop_control = nullptr;
    yyjson_arr_foreach(yyjson_obj_get(root, "stop_controls"), idx, max, stop_control) {
        const auto id = require_string(stop_control, "id", "stop control");
        const auto movement = require_string(stop_control, "movement_id", id);
        const auto stop = require_string(stop_control, "stop_line_id", id);
        const auto lane = movement_incoming_lane.find(movement);
        const auto line = stop_lines_by_id.find(stop);
        if (lane == movement_incoming_lane.end() || line == stop_lines_by_id.end() ||
            line->second.lane_id != lane->second || !touches_endpoint(line->second.line_m, lane_end_points.at(lane->second))) {
            throw std::runtime_error("Invalid stop line for stop control: " + id);
        }
        auto [where, inserted] = scenario.permit_by_movement.emplace(movement, scenario.permits.size());
        if (inserted) {
            MovementPermit permit;
            permit.key = where->second;
            permit.movement_id = movement;
            scenario.permits.push_back(std::move(permit));
        }
        auto& permit = scenario.permits[where->second];
        if (!permit.stop_control_id.empty()) throw std::runtime_error("Duplicate stop control for movement: " + movement);
        permit.stop_line_id = stop;
        permit.stop_control_id = id;
        if (yyjson_obj_get(stop_control, "min_stop_s")) permit.min_stop_s = require_finite_num(stop_control, "min_stop_s", id);
        if (permit.min_stop_s < 0) throw std::runtime_error("Negative stop duration: " + id);
        used_stop_ids.insert(stop);
    }
    yyjson_val* all_way = nullptr;
    yyjson_arr_foreach(yyjson_obj_get(root, "all_way_stops"), idx, max, all_way) {
        const auto id = require_string(all_way, "id", "all-way stop");
        const auto ids = parse_id_array(yyjson_obj_get(all_way, "movement_ids"), id + " movement_ids");
        for (const auto& movement : ids) {
            const auto found = scenario.permit_by_movement.find(movement);
            if (found == scenario.permit_by_movement.end()) throw std::runtime_error("Unknown all-way stop movement: " + movement);
            auto& permit = scenario.permits[found->second];
            if (permit.stop_control_id.empty() || permit.all_way_stop >= 0) {
                throw std::runtime_error("Invalid all-way stop movement: " + movement);
            }
            const auto& lane_id = movement_incoming_lane.at(movement);
            const auto lane = std::find_if(lanes.begin(), lanes.end(), [&](const auto& l) { return l.id == lane_id; });
            const auto& a = lane->centerline_m[lane->centerline_m.size() - 2];
            const auto& b = lane->centerline_m.back();
            permit.heading = std::atan2(b[1] - a[1], b[0] - a[0]);
            permit.all_way_stop = static_cast<int>(scenario.all_way_stops.size());
            for (const auto& other : ids) if (other != movement) movement_conflicts[movement].push_back(other);
        }
        scenario.all_way_stops.push_back(id);
    }

    // A dark signal hands control to the junction rule only when every member signal is off.
    yyjson_val* junction_row = nullptr;
    yyjson_arr_foreach(yyjson_obj_get(root, "unsignalized_junctions"), idx, max, junction_row) {
        const std::string id = require_string(junction_row, "id", "unsignalized junction");
        const auto rule = require_string(junction_row,"rule",id);
        const bool taiwan = rule == "tw_article_102";
        const bool left = rule == "jp_article_36_equal";
        // The importer's rules (research/site-priority-controls.mjs): a lower road_rank gives way; only stop_by_class makes it stop.
        const bool us = rule == "us_uvc_11_401", class_only = rule == "give_way_by_class" || rule == "stop_by_class";
        if (!taiwan && !left && !us && !class_only && rule != "sg_rule_11_uncontrolled") {
            throw std::runtime_error("Unsupported unsignalized junction rule: " + id);
        }
        const auto number_or = [&](const char* key, double fallback) {
            return yyjson_obj_get(junction_row, key) ? require_finite_num(junction_row, key, id) : fallback;
        };
        UnsignalizedJunction junction{id, number_or("priority_lookahead_m", 35), number_or("min_gap_s", 3), {}};
        const bool ranked_rule = taiwan || us || class_only;
        const bool take_turns = yyjson_is_true(yyjson_obj_get(junction_row, "take_turns"));
        junction.take_turns = take_turns;
        if (auto* alternation = yyjson_obj_get(junction_row,"congestion_alternation"); alternation && !yyjson_is_null(alternation)) {
            if (!yyjson_is_obj(alternation)) throw std::runtime_error("Expected congestion alternation object");
            junction.alternation_distance = yyjson_obj_get(alternation,"queue_distance_m") ?
                require_finite_num(alternation,"queue_distance_m",id) : std::min(18.0,junction.lookahead_m);
            junction.alternation_speed = yyjson_obj_get(alternation,"max_queue_speed_mps") ?
                require_finite_num(alternation,"max_queue_speed_mps",id) : 1;
            junction.alternation_minimum = yyjson_obj_get(alternation,"min_queued_vehicles_per_approach") ?
                require_safe_int(alternation,"min_queued_vehicles_per_approach",id) : 2;
            if (junction.alternation_distance <= 0 || junction.alternation_distance > junction.lookahead_m ||
                junction.alternation_speed < 0 || junction.alternation_minimum < 2) {
                throw std::runtime_error("Invalid congestion alternation thresholds: " + id);
            }
        }
        struct Approach { int index; int rank; Vec3 heading; };
        std::unordered_map<std::string, Approach> approaches;
        yyjson_val* approach = nullptr;
        std::size_t ai, an;
        yyjson_arr_foreach(yyjson_obj_get(junction_row, "approaches"), ai, an, approach) {
            const auto ids = parse_id_array(yyjson_obj_get(approach, "lane_ids"), id + " lane_ids");
            std::string rank;
            if (yyjson_obj_get(approach, "road_priority")) rank = require_string(approach, "road_priority", id);
            // road_rank: road class from the map; in Taiwan the lane count decides between roads of one class (article 102).
            const bool ranked = yyjson_obj_get(approach, "road_rank") != nullptr;
            const int road_rank = ranked ? static_cast<int>(require_safe_int(approach, "road_rank", id)) : 0;
            for (const auto& lane_id : ids) {
                const auto lane = std::find_if(lanes.begin(), lanes.end(), [&](const auto& l) { return l.id == lane_id; });
                if (lane == lanes.end()) throw std::runtime_error("Unknown junction approach: " + lane_id);
                const auto& line = lane->centerline_m;
                const auto& a = line[line.size() - 2];
                const auto& b = line.back();
                approaches.emplace(lane_id, Approach{static_cast<int>(ai),
                    ranked ? (taiwan ? road_rank * 100 + static_cast<int>(ids.size()) : road_rank) :
                        rank.empty() ? static_cast<int>(ids.size()) : (rank == "major" ? 1 : 0),
                    {b[0] - a[0], b[1] - a[1], 0}});
            }
        }
        struct Member { const MovementInput* movement; Approach approach; std::string turn; std::size_t key; };
        std::vector<Member> members;
        yyjson_val* assignment = nullptr;
        yyjson_arr_foreach(yyjson_obj_get(junction_row, "movements"), ai, an, assignment) {
            const auto movement_id = require_string(assignment, "movement_id", id);
            const auto movement = std::find_if(movements.begin(), movements.end(), [&](const auto& m) { return m.id == movement_id; });
            if (movement == movements.end() || !approaches.count(movement->incoming_lane_id)) {
                throw std::runtime_error("Unknown junction movement: " + movement_id);
            }
            auto [where, inserted] = scenario.permit_by_movement.emplace(movement_id, scenario.permits.size());
            if (inserted) {
                MovementPermit permit;
                permit.key = where->second;
                permit.movement_id = movement_id;
                scenario.permits.push_back(std::move(permit));
            }
            auto& permit = scenario.permits[where->second];
            if (permit.junction >= 0) throw std::runtime_error("Duplicate junction movement: " + movement_id);
            permit.junction = static_cast<int>(scenario.junctions.size());
            permit.junction_approach = approaches.at(movement->incoming_lane_id).index;
            if (permit.stop_line_id.empty()) {
                for (const auto& [stop_id,line] : stop_lines_by_id) {
                    if (line.lane_id != movement->incoming_lane_id ||
                        !touches_endpoint(line.line_m,lane_end_points.at(line.lane_id))) continue;
                    if (!permit.stop_line_id.empty()) throw std::runtime_error("Ambiguous junction stop line: " + movement_id);
                    permit.stop_line_id = stop_id;
                    used_stop_ids.insert(stop_id);
                }
            }
            if (!permit.signal_group_id.empty()) junction.signals.push_back(permit.signal_group_id);
            members.push_back({&*movement, approaches.at(movement->incoming_lane_id), require_string(assignment, "turn", id), permit.key});
        }
        for (const auto& a : members) {
            auto& permit = scenario.permits[a.key];
            for (const auto& b : members) {
                if (a.key == b.key) continue;
                const auto& ac = movement_conflicts[a.movement->id];
                const auto& bc = movement_conflicts[b.movement->id];
                if (a.movement->outgoing_lane_id != b.movement->outgoing_lane_id &&
                    std::find(ac.begin(), ac.end(), b.movement->id) == ac.end() &&
                    std::find(bc.begin(), bc.end(), a.movement->id) == bc.end()) continue;
                if (a.movement->outgoing_lane_id == b.movement->outgoing_lane_id) {
                    movement_conflicts[a.movement->id].push_back(b.movement->id);
                }
                if (a.approach.index == b.approach.index) continue;
                // Does p give way to q: decided by rank first, then (equal rank) by the rule's turn and side order.
                const auto gives_way = [&](const Member& p, const Member& q) {
                    if (ranked_rule && p.approach.rank != q.approach.rank) return p.approach.rank < q.approach.rank;
                    if (class_only) return false;
                    const auto& x = p.approach.heading;
                    const auto& y = q.approach.heading;
                    const double cross = x[0]*y[1] - x[1]*y[0];
                    if (us) {
                        // Oncoming (more than 135 degrees apart): only the left turn gives way; otherwise the one on the right goes.
                        if (x[0]*y[0] + x[1]*y[1] < -0.7 * std::hypot(x[0], x[1]) * std::hypot(y[0], y[1])) return p.turn == "left" && q.turn != "left";
                        return cross > 1e-8;
                    }
                    if (taiwan && (p.turn == "through") != (q.turn == "through")) return q.turn == "through";
                    return (left ? cross < -1e-8 : cross > 1e-8) || (taiwan && std::abs(cross) <= 1e-8 && x[0]*y[0] + x[1]*y[1] < 0
                        && p.turn == "right" && q.turn == "left" && p.movement->outgoing_lane_id == q.movement->outgoing_lane_id);
                };
                const bool lower_rank = ranked_rule && a.approach.rank < b.approach.rank;
                // take_turns: where neither gives way both do, and the stopped-cycle release lets them through in arrival order.
                const bool yields = gives_way(a, b) || (take_turns && !gives_way(b, a));
                if (yields) permit.priorities.push_back({b.key, lower_rank && (taiwan || rule == "stop_by_class")});
            }
        }
        scenario.junctions.push_back(std::move(junction));
    }
    const auto parse_yields = [&](const char* key,bool red) {
        std::size_t y,n;
        yyjson_val* yield_row = nullptr;
        yyjson_arr_foreach(yyjson_obj_get(root,key),y,n,yield_row) {
            const auto movement = require_string(yield_row, "movement_id", "yield rule");
            const auto ensure_permit = [&](const std::string& id) {
                if (!movement_incoming_lane.count(id)) throw std::runtime_error("Unknown yield movement: " + id);
                const auto [where, inserted] = scenario.permit_by_movement.emplace(id, scenario.permits.size());
                if (inserted) {
                    MovementPermit permit;
                    permit.key = where->second;
                    permit.movement_id = id;
                    scenario.permits.push_back(std::move(permit));
                }
                return where->second;
            };
            const auto permit_key = ensure_permit(movement);
            YieldRule rule;
            rule.shoulder = yyjson_is_true(yyjson_obj_get(yield_row,"shoulder_reentry"));
            rule.gap = require_finite_num(yield_row,"min_gap_s",movement);
            rule.lookahead = require_finite_num(yield_row,"priority_lookahead_m",movement);
            if (yyjson_obj_get(yield_row,"when_signal")) rule.signal = require_string(yield_row,"when_signal",movement);
            if (yyjson_obj_get(yield_row,"priority_lookahead_mode")) {
                rule.roundabout = require_string(yield_row,"priority_lookahead_mode",movement) == "roundabout";
                if (!rule.roundabout) throw std::runtime_error("Invalid priority lookahead mode: " + movement);
            }
            for (const auto& priority : parse_id_array(yyjson_obj_get(yield_row,"priority_movement_ids"),movement)) {
                if (priority == movement) throw std::runtime_error("Yield movement cannot yield to itself: " + movement);
                rule.priorities.push_back(ensure_permit(priority));
                if (rule.shoulder) {
                    movement_conflicts[movement].push_back(priority);
                    movement_conflicts[priority].push_back(movement);
                }
            }
            if (red) {
                auto& permit = scenario.permits[permit_key];
                auto& policy = permit.right_on_red.emplace();
                policy.id = require_string(yield_row,"id",movement);
                if (permit.signal_group_id.empty()) throw std::runtime_error("Right turn on red requires a traffic signal");
                yyjson_val* group;
                std::size_t i,n;
                yyjson_arr_foreach(yyjson_obj_get(root,"signal_groups"),i,n,group) {
                    if (require_string(group,"id","signal group") != permit.signal_group_id) continue;
                    const auto display = require_string(group,"red_display",permit.signal_group_id);
                    if (display != "circular" && display != "arrow") throw std::runtime_error("Invalid red display");
                    policy.permitted = display == "circular" && !yyjson_is_true(yyjson_obj_get(yield_row,"regional_prohibition"));
                    break;
                }
                yyjson_val* interval;
                yyjson_arr_foreach(yyjson_obj_get(yield_row,"prohibited_intervals"),i,n,interval) {
                    const auto from = require_safe_int(interval,"tick",movement);
                    const auto until = require_safe_int(interval,"until_tick",movement);
                    if (from < 0 || until <= from) throw std::runtime_error("Invalid right-turn prohibition");
                    policy.prohibited.emplace_back(from,until);
                }
                rule.signal = "red";
                scenario.has_right_on_red = true;
            }
            if (scenario.permits[permit_key].yield || (!red && rule.priorities.empty()) || rule.gap <= 0 || rule.lookahead <= 0 ||
                (!rule.signal.empty() && rule.signal != "permissive_green" && !red)) {
                throw std::runtime_error("Invalid yield rule for " + movement);
            }
            if (yyjson_is_true(yyjson_obj_get(yield_row,"lane_drop_turns"))) {
                if (red || rule.priorities.size() != 1) throw std::runtime_error("A lane drop has one lane to give way to: " + movement);
                rule.lane_drop_turns = true;
                scenario.lane_drops.push_back({rule.priorities.front(), permit_key});
            }
            scenario.permits[permit_key].yield = std::move(rule);
            scenario.has_yield_rules = true;
        }
    };
    parse_yields("yield_rules",false);
    parse_yields("right_turn_on_red",true);

    yyjson_val* rail_row = nullptr;
    std::unordered_set<std::string> rail_ids;
    yyjson_arr_foreach(yyjson_obj_get(root,"rail_crossings"),idx,max,rail_row) {
        RailCrossing crossing;
        crossing.id = require_string(rail_row,"id","rail crossing");
        if (!rail_ids.insert(crossing.id).second) throw std::runtime_error("Duplicate rail crossing");
        if (yyjson_obj_get(rail_row,"exit_buffer_m")) crossing.exit_buffer = require_finite_num(rail_row,"exit_buffer_m",crossing.id);
        if (yyjson_obj_get(rail_row,"approach_speed_mps")) {
            crossing.approach_speed = require_finite_num(rail_row,"approach_speed_mps",crossing.id);
        }
        if (crossing.exit_buffer < 0 || crossing.approach_speed <= 0) throw std::runtime_error("Invalid rail crossing approach");
        const auto ids = parse_id_array(yyjson_obj_get(rail_row,"movement_ids"),crossing.id);
        if (ids.empty()) throw std::runtime_error("Expected rail crossing movements");
        for (const auto& movement : ids) {
            if (!movement_incoming_lane.count(movement)) throw std::runtime_error("Unknown rail crossing movement: " + movement);
            auto [where,inserted] = scenario.permit_by_movement.emplace(movement,scenario.permits.size());
            if (inserted) {
                MovementPermit permit;
                permit.key = where->second;
                permit.movement_id = movement;
                scenario.permits.push_back(std::move(permit));
            }
            auto& permit = scenario.permits[where->second];
            if (permit.rail >= 0) throw std::runtime_error("Duplicate rail crossing movement: " + movement);
            permit.rail = static_cast<int>(scenario.rail_crossings.size());
        }
        auto* trains = yyjson_obj_get(rail_row,"trains");
        if (!yyjson_is_arr(trains)) throw std::runtime_error("Expected rail crossing trains");
        std::size_t i,n;
        yyjson_val* row;
        yyjson_arr_foreach(trains,i,n,row) {
            const auto id = require_string(row,"id",crossing.id);
            RailTrain train{id,require_safe_int(row,"warning_tick",id),require_safe_int(row,"enter_tick",id),
                require_safe_int(row,"exit_tick",id),0};
            train.reopen = yyjson_obj_get(row,"reopen_tick") ? require_safe_int(row,"reopen_tick",id) : train.exit;
            if (train.warning < 0 || train.warning >= train.enter || train.enter >= train.exit || train.exit > train.reopen) {
                throw std::runtime_error("Invalid rail train schedule: " + id);
            }
            crossing.trains.push_back(std::move(train));
        }
        for (const auto* feature : {"signal_preemption","track_bands","obstruction_detectors"}) {
            reject_if_nonempty_feature(rail_row,feature,"rail crossing");
        }
        scenario.rail_crossings.push_back(std::move(crossing));
    }

    yyjson_val* crossing_row = nullptr;
    std::unordered_set<std::string> crossing_ids;
    yyjson_arr_foreach(yyjson_obj_get(root, "crosswalks"), idx, max, crossing_row) {
        Crosswalk crossing;
        crossing.id = require_string(crossing_row, "id", "crosswalk");
        if (!crossing_ids.insert(crossing.id).second) throw std::runtime_error("Duplicate crosswalk ID: " + crossing.id);
        reject_if_nonempty_feature(crossing_row, "pedestrian_flow", "crosswalk");
        if (auto* signal = yyjson_obj_get(crossing_row, "signal_group_id"); signal && !yyjson_is_null(signal)) {
            crossing.signal = require_string(crossing_row, "signal_group_id", crossing.id);
            if (!group_ids.count(crossing.signal)) throw std::runtime_error("Unknown crosswalk signal: " + crossing.signal);
        }
        const auto path = parse_polyline(yyjson_obj_get(crossing_row, "path_m"), crossing.id);
        if (path.size() != 2 || path[0][2] != path[1][2]) {
            throw std::runtime_error("Unsupported crosswalk path geometry: " + crossing.id);
        }
        crossing.start = path[0];
        crossing.end = path[1];
        crossing.length = std::hypot(path[1][0] - path[0][0], path[1][1] - path[0][1]);
        if (crossing.length <= 0) throw std::runtime_error("Invalid crosswalk length: " + crossing.id);
        const auto conflicts = parse_id_array(yyjson_obj_get(crossing_row, "conflict_movement_ids"), crossing.id);
        for (const auto& movement : conflicts) {
            if (!movement_ids.count(movement)) throw std::runtime_error("Unknown crosswalk conflict movement: " + movement);
            auto [where, inserted] = scenario.permit_by_movement.emplace(movement, scenario.permits.size());
            if (inserted) {
                MovementPermit permit;
                permit.key = where->second;
                permit.movement_id = movement;
                scenario.permits.push_back(std::move(permit));
            }
            crossing.whole_movements.push_back(where->second);
        }
        std::size_t bi, bn;
        yyjson_val* band_row = nullptr;
        yyjson_arr_foreach(yyjson_obj_get(crossing_row, "conflict_bands"), bi, bn, band_row) {
            for (const char* feature : {"yield_approach_m", "yield_preview_s", "yield_preview_stop_s"}) {
                if (yyjson_obj_get(band_row, feature) && require_finite_num(band_row, feature, crossing.id) != 0) {
                    throw std::runtime_error("Unsupported crosswalk conflict preview: " + crossing.id);
                }
            }
            const auto movement = require_string(band_row, "movement_id", crossing.id);
            const auto permit = scenario.permit_by_movement.find(movement);
            if (permit == scenario.permit_by_movement.end()) throw std::runtime_error("Unknown crosswalk band movement: " + movement);
            const auto whole = std::find(crossing.whole_movements.begin(), crossing.whole_movements.end(), permit->second);
            const double start = require_finite_num(band_row, "start_s_m", crossing.id);
            const double end = require_finite_num(band_row, "end_s_m", crossing.id);
            if (whole == crossing.whole_movements.end() || start < 0 || end <= start || end > crossing.length) {
                throw std::runtime_error("Invalid crosswalk conflict band: " + crossing.id);
            }
            crossing.bands.push_back({permit->second, start, end});
            crossing.whole_movements.erase(whole);
        }
        if (yyjson_val* rooms = yyjson_obj_get(crossing_row, "kerb_room_m")) {
            for (std::size_t end = 0; end < 2; ++end) {
                auto* row = yyjson_arr_get(rooms, end);
                for (std::size_t side = 0; side < 4; ++side) {
                    auto* value = yyjson_arr_get(row, side);
                    if (!yyjson_is_num(value) || yyjson_get_num(value) < 0) throw std::runtime_error("Invalid crosswalk kerb room: " + crossing.id);
                    crossing.kerb_room[end][side] = yyjson_get_num(value);
                }
            }
        }
        yyjson_val* wait_row = nullptr;
        yyjson_arr_foreach(yyjson_obj_get(crossing_row, "movement_waits"), bi, bn, wait_row) {
            const auto movement = require_string(wait_row, "movement_id", crossing.id);
            const auto permit = scenario.permit_by_movement.find(movement);
            const double wait_s = require_finite_num(wait_row, "wait_s_m", crossing.id);
            if (permit == scenario.permit_by_movement.end() || wait_s <= 0) throw std::runtime_error("Invalid crosswalk movement wait: " + crossing.id);
            crossing.movement_waits.emplace_back(permit->second, wait_s);
        }
        scenario.crosswalks.push_back(std::move(crossing));
    }

    yyjson_val* section_row = nullptr;
    yyjson_arr_foreach(yyjson_obj_get(root, "single_lane_sections"), idx, max, section_row) {
        SingleLaneSection section;
        section.id = require_string(section_row, "id", "single-lane section");
        section.movements = parse_id_array(yyjson_obj_get(section_row, "movement_ids"), section.id + " movement_ids");
        if (section.movements.size() != 2 || section.movements[0] == section.movements[1]) {
            throw std::runtime_error("Expected two opposing single-lane movements: " + section.id);
        }
        if (auto* roles = yyjson_obj_get(section_row, "response_priority_roles")) {
            section.response_roles = parse_id_array(roles, section.id + " response roles");
            for (const auto& role : section.response_roles) {
                if (!valid_response_role(role)) throw std::runtime_error("Invalid section response role: " + role);
            }
        }
        if (yyjson_obj_get(section_row, "joint_control_id")) {
            section.joint_id = require_string(section_row, "joint_control_id", section.id);
        }
        const auto number_or = [&](const char* key, double fallback) {
            return yyjson_obj_get(section_row, key) ? require_finite_num(section_row, key, section.id) : fallback;
        };
        const auto integer_or = [&](const char* key, int64_t fallback) {
            return yyjson_obj_get(section_row, key) ? require_safe_int(section_row, key, section.id) : fallback;
        };
        section.source = yyjson_obj_get(section_row, "control_source") ?
            require_string(section_row, "control_source", section.id) : "flagger";
        section.setback = number_or("yield_setback_m", 0);
        section.lookahead = number_or("approach_distance_m", 25);
        section.exit_clearance = number_or("exit_clearance_m", 0);
        section.clearance_ticks = integer_or("clearance_ticks", 0);
        section.max_convoy = integer_or("max_convoy_vehicles", 3);
        if (section.setback < 0 || section.lookahead <= 0 || section.exit_clearance < 0 ||
            section.clearance_ticks < 0 || section.max_convoy <= 0 ||
            (!section.joint_id.empty() && section.source != "uncontrolled") ||
            (section.source != "uncontrolled" && section.source != "flagger" && section.source != "portable_signal")) {
            throw std::runtime_error("Invalid single-lane section: " + section.id);
        }
        for (int side = 0; side < 2; ++side) {
            const auto& movement = section.movements[side];
            auto path = std::find_if(movements.begin(), movements.end(), [&](const auto& m) { return m.id == movement; });
            if (path == movements.end()) throw std::runtime_error("Unknown single-lane movement: " + movement);
            auto [where, inserted] = scenario.permit_by_movement.emplace(movement, scenario.permits.size());
            if (inserted) {
                MovementPermit permit;
                permit.key = where->second;
                permit.movement_id = movement;
                scenario.permits.push_back(std::move(permit));
            }
            auto& permit = scenario.permits[where->second];
            if (permit.single_lane >= 0) throw std::runtime_error("Reused single-lane movement: " + movement);
            permit.single_lane = static_cast<int>(scenario.single_lanes.size());
            permit.single_lane_side = side;
            movement_conflicts[movement].push_back(section.movements[1 - side]);
            if (yyjson_obj_get(section_row, "priority_rule")) {
                if (require_string(section_row, "priority_rule", section.id) != "uphill") {
                    throw std::runtime_error("Unsupported single-lane priority: " + section.id);
                }
                if (path->path_m.back()[2] > path->path_m.front()[2]) section.uphill = side;
            }
        }
        scenario.single_lanes.push_back(std::move(section));
    }

    std::map<std::string, std::vector<std::size_t>> joint_sections;
    for (std::size_t i = 0; i < scenario.single_lanes.size(); ++i) {
        const auto& section = scenario.single_lanes[i];
        if (!section.joint_id.empty()) joint_sections[section.joint_id].push_back(i);
    }
    for (const auto& [id, sections] : joint_sections) {
        const auto invalid = [&] { throw std::runtime_error("Invalid joint single-lane chain: " + id); };
        if (sections.size() < 2) invalid();
        struct JointMovement {
            const MovementInput* movement;
            std::size_t section;
            int side;
        };
        std::vector<JointMovement> members;
        std::unordered_map<std::string, std::size_t> from_lane;
        std::unordered_set<std::string> to_lanes;
        JointSingleLaneControl control;
        control.id = id;
        control.max_convoy = scenario.single_lanes[sections.front()].max_convoy;
        for (const auto index : sections) {
            auto& section = scenario.single_lanes[index];
            section.joint_control = static_cast<int>(scenario.joint_single_lanes.size());
            control.clearance_ticks = std::max(control.clearance_ticks, section.clearance_ticks);
            for (int side = 0; side < 2; ++side) {
                const auto move = std::find_if(movements.begin(), movements.end(),
                    [&](const auto& row) { return row.id == section.movements[side]; });
                if (!from_lane.emplace(move->incoming_lane_id, members.size()).second ||
                    !to_lanes.insert(move->outgoing_lane_id).second) invalid();
                members.push_back({&*move, index, side});
            }
        }
        std::vector<std::size_t> entrances;
        for (std::size_t i = 0; i < members.size(); ++i) {
            if (!to_lanes.count(members[i].movement->incoming_lane_id)) entrances.push_back(i);
        }
        if (entrances.size() != 2) invalid();
        std::array<std::vector<std::size_t>, 2> chains;
        for (int direction = 0; direction < 2; ++direction) {
            std::unordered_set<std::size_t> seen;
            auto index = entrances[direction];
            const auto& entry = scenario.single_lanes[members[index].section];
            control.setback[direction] = entry.setback;
            control.lookahead[direction] = entry.lookahead;
            for (;;) {
                const auto& member = members[index];
                const auto& move = *member.movement;
                if (!seen.insert(member.section).second) invalid();
                chains[direction].push_back(member.section);
                control.movements[direction].push_back(move.id);
                auto& section = scenario.single_lanes[member.section];
                section.joint_side[member.side] = direction;
                if (section.uphill == member.side) {
                    if (control.uphill >= 0 && control.uphill != direction) invalid();
                    control.uphill = direction;
                }
                const auto next = from_lane.find(move.outgoing_lane_id);
                if (next == from_lane.end()) {
                    control.clearance[direction] = section.exit_clearance;
                    break;
                }
                const auto internal = std::find_if(lanes.begin(), lanes.end(),
                    [&](const auto& lane) { return lane.id == move.outgoing_lane_id; });
                if (internal == lanes.end() || internal->successors.size() != 1 ||
                    std::count_if(lanes.begin(), lanes.end(), [&](const auto& lane) {
                        return std::find(lane.successors.begin(), lane.successors.end(), internal->id) != lane.successors.end();
                    }) != 1) invalid();
                scenario.joint_internal_lanes.insert(internal->id);
                index = next->second;
            }
            if (seen.size() != sections.size()) invalid();
        }
        if (!std::equal(chains[0].begin(), chains[0].end(), chains[1].rbegin())) invalid();
        scenario.joint_single_lanes.push_back(std::move(control));
    }

    yyjson_val* box = nullptr;
    std::unordered_set<std::string> waiting_ids, holding_ids, area_movements;
    yyjson_arr_foreach(yyjson_obj_get(root, "waiting_areas"), idx, max, box) {
        const auto id = require_string(box, "id", "waiting area");
        if (!waiting_ids.insert(id).second) throw std::runtime_error("Duplicate waiting area: " + id);
        const auto types = parse_id_array(yyjson_obj_get(box, "allowed_types"), id);
        double radius = 0;
        for (const auto& type : types) {
            if (!find_corridor_profile(type)) throw std::runtime_error("Invalid waiting area vehicle type: " + type);
            const auto* profile = &scenario.vehicle_variants.size(type);
            radius = std::max(radius, std::hypot(profile->length_m, profile->width_m) / 2);
        }
        const auto polygon = parse_polyline(yyjson_obj_get(box, "polygon_m"), id + " polygon");
        if (polygon.size() < 3) throw std::runtime_error("Invalid waiting area polygon: " + id);
        const auto contains = [&](const Vec3& point) {
            bool positive = false, negative = false;
            for (std::size_t edge = 0; edge < polygon.size(); ++edge) {
                const auto& a = polygon[edge];
                const auto& b = polygon[(edge + 1) % polygon.size()];
                if (std::abs(a[2] - point[2]) > 1e-8) return false;
                const double cross = (b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]);
                positive |= cross > 1e-8;
                negative |= cross < -1e-8;
            }
            return !(positive && negative);
        };
        auto* channels = yyjson_obj_get(box, "channels");
        if (channels && (!yyjson_is_arr(channels) || yyjson_arr_size(channels) == 0)) {
            throw std::runtime_error("Invalid waiting area channels: " + id);
        }
        std::unordered_map<std::string, std::size_t> channel_by_id;
        std::vector<std::size_t> entries, exits;
        std::size_t slot_offset = 0;
        const auto entry_signal = require_string(box, "entry_signal_group_id", id);
        const auto exit_signal = require_string(box, "exit_signal_group_id", id);
        for (std::size_t ci = 0; ci < (channels ? yyjson_arr_size(channels) : 1); ++ci) {
            auto* row = channels ? yyjson_arr_get(channels, ci) : box;
            WaitingArea area;
            area.id = id;
            area.channel = channels ? require_string(row, "id", id) : "";
            area.slot_offset = slot_offset;
            area.requires_new_green = yyjson_is_true(yyjson_obj_get(box, "require_new_exit_green"));
            if (yyjson_obj_get(box, "queue_choice_lane_id")) {
                area.queue_choice_lane = require_string(box, "queue_choice_lane_id", id);
            }
            const auto entry = require_string(row, "entry_movement_id", id);
            area.exit_movement = require_string(row, "exit_movement_id", id);
            area.exit_signal = exit_signal;
            const auto entry_permit = scenario.permit_by_movement.find(entry);
            const auto exit_permit = scenario.permit_by_movement.find(area.exit_movement);
            if (entry_permit == scenario.permit_by_movement.end() || exit_permit == scenario.permit_by_movement.end() ||
                entry_signal == exit_signal || scenario.permits[entry_permit->second].signal_group_id != entry_signal ||
                scenario.permits[exit_permit->second].signal_group_id != exit_signal ||
                !area_movements.insert(entry).second || !area_movements.insert(area.exit_movement).second) {
                throw std::runtime_error("Invalid waiting area movements: " + id);
            }
            const auto move = std::find_if(movements.begin(), movements.end(), [&](const auto& m) { return m.id == entry; });
            const auto holding = std::find_if(lanes.begin(), lanes.end(), [&](const auto& lane) { return lane.id == move->outgoing_lane_id; });
            if (holding == lanes.end() || holding->id != movement_incoming_lane.at(area.exit_movement) ||
                holding->centerline_m.size() != 2 || !holding_ids.insert(holding->id).second) {
                throw std::runtime_error("Unsupported waiting area holding lane: " + id);
            }
            area.holding_lane = holding->id;
            area.approach_lane = move->incoming_lane_id;
            const auto out = std::find_if(movements.begin(), movements.end(), [&](const auto& m) { return m.id == area.exit_movement; });
            area.outlet_lane = out->outgoing_lane_id;
            if (!area.queue_choice_lane.empty()) {
                const auto fork = std::find_if(lanes.begin(), lanes.end(), [&](const auto& lane) { return lane.id == area.queue_choice_lane; });
                if (fork == lanes.end() || std::find(fork->successors.begin(), fork->successors.end(), area.approach_lane) == fork->successors.end()) {
                    throw std::runtime_error("Invalid waiting area queue fork: " + id);
                }
            }

            const auto& a = holding->centerline_m.front();
            const auto& b = holding->centerline_m.back();
            const double length = std::hypot(b[0] - a[0], b[1] - a[1]);
            if (length <= 0 || a[2] != b[2]) throw std::runtime_error("Unsupported waiting area slope: " + id);
            const auto centers = yyjson_obj_get(row, "slot_centers_m");
            const auto count = static_cast<int64_t>(yyjson_arr_size(centers));
            const auto capacity = yyjson_obj_get(row, "capacity") ? require_safe_int(row, "capacity", id) : count;
            if (capacity < 1 || capacity > count) throw std::runtime_error("Invalid waiting area capacity: " + id);
            for (int64_t i = 0; i < capacity; ++i) {
                const auto point = parse_vec3(yyjson_arr_get(centers, i), id + " slot");
                const double dx = point[0] - a[0], dy = point[1] - a[1];
                const double station = (dx * (b[0] - a[0]) + dy * (b[1] - a[1])) / length;
                const double offset = (-dx * (b[1] - a[1]) + dy * (b[0] - a[0])) / length;
                if (!contains(point) || station <= 0 || station >= length ||
                    (!area.slots.empty() && station >= area.slots.back().station) ||
                    (std::abs(offset) > 1e-8 && std::min(station, length - station) <= radius)) {
                    throw std::runtime_error("Invalid waiting area slot layout: " + id);
                }
                area.slots.push_back({station, point, offset});
            }
            slot_offset += static_cast<std::size_t>(count);
            const auto index = scenario.waiting_areas.size();
            if (!channel_by_id.emplace(area.channel, index).second) throw std::runtime_error("Duplicate waiting channel: " + area.channel);
            scenario.permits[entry_permit->second].waiting_area = static_cast<int>(index);
            entries.push_back(entry_permit->second);
            exits.push_back(exit_permit->second);
            scenario.waiting_areas.push_back(std::move(area));
        }
        if (channels) {
            for (const auto entry : entries) for (const auto exit : exits) {
                scenario.permits[entry].conflict_keys.push_back(exit);
                scenario.permits[exit].conflict_keys.push_back(entry);
            }
        }
        auto* links = yyjson_obj_get(box, "in_box_transfer");
        for (std::size_t li = 0; links && li < (yyjson_is_arr(links) ? yyjson_arr_size(links) : 1); ++li) {
            auto* link = yyjson_is_arr(links) ? yyjson_arr_get(links, li) : links;
            const auto from = channel_by_id.find(require_string(link, "from_channel_id", id));
            const auto to = channel_by_id.find(require_string(link, "to_channel_id", id));
            if (from == channel_by_id.end() || to == channel_by_id.end() || from == to) {
                throw std::runtime_error("Invalid waiting area transfer: " + id);
            }
            const auto& source = scenario.waiting_areas[from->second];
            const auto& target = scenario.waiting_areas[to->second];
            const auto direction = [&](const std::string& lane) {
                const auto holding = std::find_if(lanes.begin(), lanes.end(), [&](const auto& row) { return row.id == lane; });
                const auto& a = holding->centerline_m.front();
                const auto& b = holding->centerline_m.back();
                const double length = std::hypot(b[0] - a[0], b[1] - a[1]);
                return Vec3{(b[0] - a[0]) / length, (b[1] - a[1]) / length, 0};
            };
            const auto forward = direction(source.holding_lane);
            const auto other = direction(target.holding_lane);
            const auto before = scenario.waiting_transfers.size();
            if (std::hypot(forward[0] - other[0], forward[1] - other[1]) > 1e-8) {
                throw std::runtime_error("Waiting area transfer requires parallel rows: " + id);
            }
            for (std::size_t i = 0; i < source.slots.size(); ++i) for (std::size_t j = 0; j < target.slots.size(); ++j) {
                const auto& start = source.slots[i].position;
                const auto& end = target.slots[j].position;
                const double dx = end[0] - start[0], dy = end[1] - start[1];
                const double along = dx * forward[0] + dy * forward[1];
                const double across = -dx * forward[1] + dy * forward[0];
                if (std::abs(end[2] - start[2]) > 1e-8 || along <= 1e-8 ||
                    along + 1e-8 < std::abs(across) || std::abs(across) <= 1e-8) continue;
                for (const double u : {-radius, along + radius}) {
                    for (const double v : {std::min(0.0, across) - radius, std::max(0.0, across) + radius}) {
                        if (!contains({start[0] + u * forward[0] - v * forward[1],
                            start[1] + u * forward[1] + v * forward[0], start[2]})) {
                            throw std::runtime_error("Waiting area transfer does not fit inside the box: " + id);
                        }
                    }
                }
                scenario.waiting_transfers.push_back({from->second, to->second, i, j, start, forward, along, across,
                    1.875 * std::hypot(along, 1.875 * across) / 1.2});
            }
            if (before == scenario.waiting_transfers.size()) throw std::runtime_error("No forward waiting area transfer: " + id);
        }
    }

    if (used_stop_ids.size() != stop_lines.size()) {
        throw std::runtime_error("Unsupported corridor controls: unbound stop line");
    }

    for (const auto& [mov_id, conflicts] : movement_conflicts) {
        auto first_it = scenario.permit_by_movement.find(mov_id);
        for (const auto& conflict_id : conflicts) {
            auto second_it = scenario.permit_by_movement.find(conflict_id);
            if (first_it == scenario.permit_by_movement.end() ||
                second_it == scenario.permit_by_movement.end() ||
                mov_id == conflict_id) {
                throw std::runtime_error(
                    "Unsupported corridor controls: conflict must join controlled movements " + mov_id + ", " + conflict_id);
            }
            auto& first_list = scenario.permits[first_it->second].conflict_keys;
            if (std::find(first_list.begin(), first_list.end(), second_it->second) == first_list.end()) {
                first_list.push_back(second_it->second);
            }
            auto& second_list = scenario.permits[second_it->second].conflict_keys;
            if (std::find(second_list.begin(), second_list.end(), first_it->second) == second_list.end()) {
                second_list.push_back(first_it->second);
            }
        }
    }

    compile_concurrent_followers(movements_arr, lanes, scenario);  // C-106
    std::vector<LaneInput> lanes_copy = lanes;
    std::vector<MovementInput> movements_copy = movements;
    std::vector<std::vector<Vec3>> stop_line_geoms;
    stop_line_geoms.reserve(stop_lines.size());
    for (const auto& sl : stop_lines) stop_line_geoms.push_back(sl.line_m);
    behaviour::record_stop_sites(scenario, stop_lines, lanes);  // v0.9 T11

    if (scenario.phase_1b) {
        std::unordered_map<std::string, std::unordered_set<std::string>> feeders;
        for (const auto& lane : lanes) {
            for (const auto& next : lane.successors) feeders[next].insert(lane.id);
        }
        for (const auto& movement : movements) feeders[movement.outgoing_lane_id].insert(movement.incoming_lane_id);
        for (const auto& [exit, approaches] : feeders) {
            if (approaches.size() > 1) scenario.bare_junction_exits.insert(exit);
        }
    }
    scenario.network.build(std::move(lanes), std::move(movements), scenario.routing_mode,
        parse_turn_restrictions(yyjson_obj_get(root, "route_restrictions"), lane_ids), scenario.vehicle_variants.class_sizes);
    for (const auto& a : movements_copy) {
        const auto found = scenario.permit_by_movement.find(a.id);
        if (found == scenario.permit_by_movement.end()) continue;
        auto& permit = scenario.permits[found->second];
        for (const auto& b : movements_copy) {
            const auto other = scenario.permit_by_movement.find(b.id);
            if (other != scenario.permit_by_movement.end() && b.outgoing_lane_id == a.outgoing_lane_id && b.incoming_lane_id != a.incoming_lane_id &&
                    std::find(permit.conflict_keys.begin(), permit.conflict_keys.end(), other->second) != permit.conflict_keys.end()) {
                permit.joins.push_back(scenario.network.connectors_from(b.incoming_lane_id).at(b.outgoing_lane_id).get());
            }
        }
    }
    if (use_road_mesh) scenario.wheel_road_surface = CrashPhysics::road_surface(scenario, terrain - 0.02);
    std::unordered_set<std::string> seam_lanes;
    for (const auto& [id, adjacent] : filtering_peers) {
        const auto& settings = scenario.lane_filtering.at(id);
        const auto source = std::find_if(lanes_copy.begin(), lanes_copy.end(), [&](const auto& lane) { return lane.id == id; });
        const auto target = std::find_if(lanes_copy.begin(), lanes_copy.end(), [&](const auto& lane) { return lane.id == adjacent; });
        const auto fail = [&] { throw std::runtime_error("Expected aligned adjacent lanes for motorcycle seam: " + id); };
        if (target == lanes_copy.end() || target->id == id || !target->allowed_types.count("motorcycle") ||
            !source->has_width || source->width_m != settings.lane_width || !target->has_width || target->centerline_m.size() != 2) fail();
        const auto reverse = filtering_peers.find(adjacent);
        const bool reciprocal = reverse != filtering_peers.end() && reverse->second == id &&
            scenario.lane_filtering.at(adjacent).start == settings.start && scenario.lane_filtering.at(adjacent).end == settings.end;
        if (!reciprocal && (scenario.lane_filtering.count(adjacent) || seam_lanes.count(id) || seam_lanes.count(adjacent))) fail();
        const auto& a = source->centerline_m[0];
        const auto& b = source->centerline_m[1];
        const auto& u = target->centerline_m[0];
        const auto& v = target->centerline_m[1];
        const double length = std::hypot(b[0] - a[0], b[1] - a[1]);
        const double dx = (b[0] - a[0]) / length, dy = (b[1] - a[1]) / length;
        const double across = (u[1] - a[1]) * dx - (u[0] - a[0]) * dy;
        if (std::abs(across * settings.side - (source->width_m + target->width_m) / 2) > 1e-8 ||
            u[2] != a[2] || v[2] != b[2] || std::abs((u[0] - a[0]) * dx + (u[1] - a[1]) * dy) > 1e-8 ||
            std::abs(v[0] - b[0] - (u[0] - a[0])) > 1e-8 || std::abs(v[1] - b[1] - (u[1] - a[1])) > 1e-8) fail();
        scenario.seam_filtering.emplace(id, SeamFilteringZone{adjacent, scenario.network.build_route({adjacent}),
            -across, target->width_m});
        seam_lanes.insert(id);
        seam_lanes.insert(adjacent);
    }


    if (yyjson_val* dg_arr = yyjson_obj_get(root, "destination_groups")) {
        if (!yyjson_is_null(dg_arr)) {
            if (!yyjson_is_arr(dg_arr)) {
                throw std::runtime_error("Expected destination_groups array");
            }
            std::unordered_map<std::string, const LaneInput*> lane_by_id;
            for (const auto& l : lanes_copy) lane_by_id.emplace(l.id, &l);
            std::size_t dg_idx = 0, dg_max = 0;
            yyjson_val* dg_val = nullptr;
            yyjson_arr_foreach(dg_arr, dg_idx, dg_max, dg_val) {
                if (!yyjson_is_obj(dg_val)) throw std::runtime_error("Expected destination group object");
                auto group = std::make_unique<DestinationGroup>();
                group->id = require_string(dg_val, "id", "destination_group");
                if (scenario.destination_group_by_id.count(group->id) > 0) {
                    throw std::runtime_error("Duplicate destination group ID: " + group->id);
                }
                group->lanes = parse_id_array(yyjson_obj_get(dg_val, "lane_ids"), "destination_group " + group->id);
                std::unordered_set<std::string> seen;
                for (const auto& lid : group->lanes) seen.insert(lid);
                if (group->lanes.size() < 2 || seen.size() != group->lanes.size()) {
                    throw std::runtime_error("Expected distinct terminal lanes for destination group " + group->id);
                }
                struct OutletGeom { Vec3 end; double fx; double fy; };
                std::vector<OutletGeom> outlets;
                for (const auto& lid : group->lanes) {
                    auto l_it = lane_by_id.find(lid);
                    if (l_it == lane_by_id.end() || !l_it->second->successors.empty()) {
                        throw std::runtime_error("Expected terminal lane " + lid + " in destination group " + group->id);
                    }
                    const auto& pts = l_it->second->centerline_m;
                    const Vec3& end = pts.back();
                    const Vec3& prev = pts[pts.size() - 2];
                    const double dx = end[0] - prev[0];
                    const double dy = end[1] - prev[1];
                    const double len = std::hypot(dx, dy);
                    if (len <= 0.0) {
                        throw std::runtime_error("Invalid terminal heading on " + lid + " in destination group " + group->id);
                    }
                    OutletGeom cur{end, dx / len, dy / len};
                    for (const auto& prior : outlets) {
                        const double ox = cur.end[0] - prior.end[0];
                        const double oy = cur.end[1] - prior.end[1];
                        const double oz = cur.end[2] - prior.end[2];
                        if (std::abs(oz) > 0.75 ||
                            std::max(std::abs(ox * cur.fx + oy * cur.fy), std::abs(ox * prior.fx + oy * prior.fy)) > 1.0 ||
                            cur.fx * prior.fx + cur.fy * prior.fy < std::cos(3.14159265358979323846 / 9.0)) {
                            throw std::runtime_error("Destination group " + group->id + " must use a common terminal cross-section");
                        }
                    }
                    outlets.push_back(cur);
                }
                const DestinationGroup* ptr = group.get();
                scenario.destination_group_by_id.emplace(ptr->id, ptr);
                scenario.destination_groups.push_back(std::move(group));
            }
        }
    }

    auto merge_guard = std::make_shared<MergeGuard>();
    if (yyjson_val* mz_arr = yyjson_obj_get(root, "merge_zones")) {
        if (!yyjson_is_null(mz_arr)) {
            if (!yyjson_is_arr(mz_arr)) throw std::runtime_error("Expected merge zones array");
            std::vector<MergeZoneInput> mz_inputs;
            std::unordered_map<std::string, const LaneInput*> lane_by_id;
            for (const auto& l : lanes_copy) lane_by_id.emplace(l.id, &l);
            std::size_t mz_idx = 0, mz_max = 0;
            yyjson_val* mz_val = nullptr;
            yyjson_arr_foreach(mz_arr, mz_idx, mz_max, mz_val) {
                if (!yyjson_is_obj(mz_val)) throw std::runtime_error("Invalid merge zone");
                if (yyjson_val* mode_val = yyjson_obj_get(mz_val, "mode")) {
                    if (!yyjson_is_null(mode_val)) {
                        if (!yyjson_is_str(mode_val)) throw std::runtime_error("Invalid merge zone mode");
                        const std::string mode(yyjson_get_str(mode_val), yyjson_get_len(mode_val));
                        if (mode == "approach_following" || mode == "predictive_zipper") {
                            scenario.use_merge_arbitration = true;
                        } else if (mode != "exclusive") {
                            throw std::runtime_error("Unsupported merge zone mode: " + mode);
                        }
                    }
                }
                static const char* kUnsupportedMergeKeys[] = {
                    "zipper_turn_policy", "zipper_pacing", "zipper_approach_policy",
                    "approach_following_brake_envelope", "approach_following_batch_size"
                };
                for (const char* k : kUnsupportedMergeKeys) {
                    if (!scenario.use_merge_arbitration) reject_if_nonempty_feature(mz_val, k, "merge_zone");
                }
                MergeZoneInput mz;
                mz.target_lane_id = require_string(mz_val, "target_lane_id", "merge_zone");
                mz.approach_lane_ids = parse_id_array(yyjson_obj_get(mz_val, "approach_lane_ids"), "merge_zone " + mz.target_lane_id);
                mz.hold_distance_m = require_finite_num(mz_val, "hold_distance_m", "merge_zone " + mz.target_lane_id);
                if (yyjson_val* clr = yyjson_obj_get(mz_val, "outlet_clearance_m")) {
                    if (!yyjson_is_null(clr)) {
                        mz.outlet_clearance_m = require_finite_num(mz_val, "outlet_clearance_m", "merge_zone " + mz.target_lane_id);
                    }
                }
                if (yyjson_val* holds = yyjson_obj_get(mz_val, "approach_hold_by_type_m")) {
                    if (!yyjson_is_null(holds)) {
                        if (!yyjson_is_obj(holds)) {
                            throw std::runtime_error("Invalid merge zone approach hold by vehicle type for " + mz.target_lane_id);
                        }
                        std::size_t h_idx = 0, h_max = 0;
                        yyjson_val* h_key = nullptr, *h_val = nullptr;
                        yyjson_obj_foreach(holds, h_idx, h_max, h_key, h_val) {
                            const std::string lane_id(yyjson_get_str(h_key), yyjson_get_len(h_key));
                            auto l_it = lane_by_id.find(lane_id);
                            if (l_it == lane_by_id.end() || !yyjson_is_obj(h_val)) {
                                throw std::runtime_error("Invalid merge zone approach hold by vehicle type for " + mz.target_lane_id);
                            }
                            std::size_t t_idx = 0, t_max = 0;
                            yyjson_val* t_key = nullptr, *t_val = nullptr;
                            yyjson_obj_foreach(h_val, t_idx, t_max, t_key, t_val) {
                                const std::string type(yyjson_get_str(t_key), yyjson_get_len(t_key));
                                if (l_it->second->allowed_types.count(type) == 0 || !yyjson_is_num(t_val)) {
                                    throw std::runtime_error("Invalid merge zone approach hold by vehicle type for " + mz.target_lane_id);
                                }
                                mz.approach_hold_by_type_m[lane_id][type] = yyjson_get_num(t_val);
                            }
                        }
                    }
                }
                mz_inputs.push_back(std::move(mz));
            }
            merge_guard->build(mz_inputs, scenario.network);
            if (scenario.use_merge_arbitration) {
                scenario.arbitrated_zones = compile_merge_arbitration(mz_inputs, scenario.network, lanes_copy,
                    scenario.vehicle_variants.size("car"));
                merge_guard->build({}, scenario.network);
            }
        }
    }
    scenario.merge_guard = std::move(merge_guard);

    std::vector<LaneChangeZoneInput> lc_inputs;
    bool any_exit_zone = false;  // V-17
    if (yyjson_val* lc_arr = yyjson_obj_get(root, "lane_change_zones")) {
        if (!yyjson_is_null(lc_arr)) {
            if (!yyjson_is_arr(lc_arr)) throw std::runtime_error("Expected lane-change zones array");
            std::size_t lc_idx = 0, lc_max = 0;
            yyjson_val* lc_val = nullptr;
            yyjson_arr_foreach(lc_arr, lc_idx, lc_max, lc_val) {
                if (!yyjson_is_obj(lc_val)) throw std::runtime_error("Expected lane-change zone object");
                LaneChangeZoneInput z;
                z.id = require_string(lc_val, "id", "lane_change_zone");
                z.source_lane_id = require_string(lc_val, "source_lane_id", "lane_change_zone " + z.id);
                z.target_lane_id = require_string(lc_val, "target_lane_id", "lane_change_zone " + z.id);
                z.source = require_string(lc_val, "source", "lane_change_zone " + z.id);
                auto parse_pair = [&](yyjson_val* arr, const char* label) -> std::array<double, 2> {
                    if (!yyjson_is_arr(arr) || yyjson_arr_size(arr) != 2) {
                        throw std::runtime_error(std::string("Invalid ") + label + ": " + z.id);
                    }
                    yyjson_val* a = yyjson_arr_get(arr, 0);
                    yyjson_val* b = yyjson_arr_get(arr, 1);
                    if (!yyjson_is_num(a) || !yyjson_is_num(b)) {
                        throw std::runtime_error(std::string("Invalid ") + label + ": " + z.id);
                    }
                    return {yyjson_get_num(a), yyjson_get_num(b)};
                };
                z.source_s_m = parse_pair(yyjson_obj_get(lc_val, "source_s_m"), "lane-change interval");
                z.target_s_m = parse_pair(yyjson_obj_get(lc_val, "target_s_m"), "lane-change interval");
                if (yyjson_val* pairs = yyjson_obj_get(lc_val, "station_pairs_m")) {
                    if (!yyjson_is_null(pairs)) {
                        if (!yyjson_is_arr(pairs)) {
                            throw std::runtime_error("Invalid lane-change station pairs: " + z.id);
                        }
                        z.has_station_pairs = true;
                        std::size_t p_idx = 0, p_max = 0;
                        yyjson_val* p_val = nullptr;
                        yyjson_arr_foreach(pairs, p_idx, p_max, p_val) {
                            z.station_pairs_m.push_back(parse_pair(p_val, "lane-change station pairs"));
                        }
                    }
                }
                z.allowed_types = parse_id_array(yyjson_obj_get(lc_val, "allowed_types"), "lane_change_zone " + z.id);
                if (yyjson_val* v = yyjson_obj_get(lc_val, "commitment_policy")) {
                    if (!yyjson_is_null(v)) z.commitment_policy = require_string(lc_val, "commitment_policy", "lane_change_zone " + z.id);
                }
                if (yyjson_val* v = yyjson_obj_get(lc_val, "gap_policy")) {
                    if (!yyjson_is_null(v)) z.gap_policy = require_string(lc_val, "gap_policy", "lane_change_zone " + z.id);
                }
                if (yyjson_val* v = yyjson_obj_get(lc_val, "trigger")) {
                    if (!yyjson_is_null(v)) z.trigger = require_string(lc_val, "trigger", "lane_change_zone " + z.id);
                }
                z.yield_decel_mps2 = parse_yield_decel(lc_val, z.id, scenario.freeway);  // V-05
                const bool exit_zone = parse_exit_zone(lc_val, z.id, scenario.freeway);  // V-17
                any_exit_zone = any_exit_zone || exit_zone;
                z.missed_exit_here = !scenario.freeway.missed_exit_exit_zones || exit_zone;
                if (yyjson_val* m = yyjson_obj_get(lc_val, "mobil")) {
                    if (!yyjson_is_null(m)) {
                        if (!yyjson_is_obj(m) || yyjson_obj_size(m) != 3) {
                            throw std::runtime_error("Invalid MOBIL policy: " + z.id);
                        }
                        z.has_mobil = true;
                        z.mobil_politeness = require_finite_num(m, "politeness", "mobil " + z.id);
                        z.mobil_threshold_mps2 = require_finite_num(m, "threshold_mps2", "mobil " + z.id);
                        z.mobil_safe_deceleration_mps2 = require_finite_num(m, "safe_deceleration_mps2", "mobil " + z.id);
                    }
                }
                if (yyjson_val* v = yyjson_obj_get(lc_val, "allow_overtaking_return")) {
                    if (!yyjson_is_null(v)) {
                        if (!yyjson_is_bool(v)) throw std::runtime_error("Invalid allow_overtaking_return: " + z.id);
                        z.has_allow_overtaking_return = true;
                        z.allow_overtaking_return = yyjson_get_bool(v);
                    }
                }
                if (yyjson_val* v = yyjson_obj_get(lc_val, "minimum_closing_speed_mps")) {
                    if (!yyjson_is_null(v)) {
                        z.has_minimum_closing_speed = true;
                        z.minimum_closing_speed_mps = require_finite_num(lc_val, "minimum_closing_speed_mps", z.id);
                    }
                }
                if (yyjson_val* v = yyjson_obj_get(lc_val, "maximum_lateral_speed_mps")) {
                    if (!yyjson_is_null(v)) {
                        z.has_maximum_lateral_speed = true;
                        z.maximum_lateral_speed_mps = require_finite_num(lc_val, "maximum_lateral_speed_mps", z.id);
                    }
                }
                if (yyjson_val* v = yyjson_obj_get(lc_val, "pace_lateral_entry")) {
                    if (!yyjson_is_null(v)) {
                        if (!yyjson_is_bool(v)) throw std::runtime_error("Invalid lateral entry pacing: " + z.id);
                        z.has_pace_lateral_entry = true;
                        z.pace_lateral_entry = yyjson_get_bool(v);
                    }
                }
                if (yyjson_val* pc = yyjson_obj_get(lc_val, "prohibited_crossing")) {
                    if (!yyjson_is_null(pc)) {
                        if (!yyjson_is_obj(pc)) throw std::runtime_error("Invalid prohibited crossing: " + z.id);
                        z.has_prohibited_crossing = true;
                        z.crossing_seed = require_safe_int(pc, "seed", "prohibited_crossing " + z.id);
                        z.crossing_legacy_keys = scenario.legacy_draws;
                        z.crossing_willingness_probability = require_finite_num(pc, "willingness_probability", "prohibited_crossing " + z.id);
                        if (yyjson_val* mf = yyjson_obj_get(pc, "marking_fraction")) {
                            if (!yyjson_is_null(mf)) {
                                z.has_marking_fraction = true;
                                z.crossing_marking_fraction = require_finite_num(pc, "marking_fraction", "prohibited_crossing " + z.id);
                            }
                        }
                    }
                }
                lc_inputs.push_back(std::move(z));
            }
        }
    }

    std::vector<LaneChangeRestrictionInput> lcr_inputs;
    if (yyjson_val* lcr_arr = yyjson_obj_get(root, "lane_change_restrictions")) {
        if (!yyjson_is_null(lcr_arr)) {
            if (!yyjson_is_arr(lcr_arr)) throw std::runtime_error("Expected lane-change restriction array");
            std::unordered_set<std::string> seen_r_ids;
            std::size_t r_idx = 0, r_max = 0;
            yyjson_val* r_val = nullptr;
            yyjson_arr_foreach(lcr_arr, r_idx, r_max, r_val) {
                if (!yyjson_is_obj(r_val)) throw std::runtime_error("Expected lane-change restriction object");
                LaneChangeRestrictionInput r;
                r.id = require_string(r_val, "id", "lane_change_restriction");
                if (!seen_r_ids.insert(r.id).second) {
                    throw std::runtime_error("Duplicate lane-change restriction ID: " + r.id);
                }
                r.zone_id = require_string(r_val, "zone_id", "lane_change_restriction " + r.id);
                r.source = require_string(r_val, "source", "lane_change_restriction " + r.id);
                r.tick = require_safe_int(r_val, "tick", "lane_change_restriction " + r.id);
                r.until_tick = require_safe_int(r_val, "until_tick", "lane_change_restriction " + r.id);
                if (yyjson_val* s_arr = yyjson_obj_get(r_val, "source_s_m")) {
                    if (!yyjson_is_null(s_arr)) {
                        if (!yyjson_is_arr(s_arr) || yyjson_arr_size(s_arr) != 2 ||
                            !yyjson_is_num(yyjson_arr_get(s_arr, 0)) || !yyjson_is_num(yyjson_arr_get(s_arr, 1))) {
                            throw std::runtime_error("Invalid lane-change restriction stations: " + r.id);
                        }
                        r.has_source_s = true;
                        r.source_s_m = {yyjson_get_num(yyjson_arr_get(s_arr, 0)), yyjson_get_num(yyjson_arr_get(s_arr, 1))};
                    }
                }
                lcr_inputs.push_back(std::move(r));
            }
        }
    }

    check_exit_zones(scenario.freeway, any_exit_zone);  // V-17
    check_yield_zones(scenario.freeway, std::any_of(lc_inputs.begin(), lc_inputs.end(), [](const auto& zone) { return zone.yield_decel_mps2 > 0.0; }));
    scenario.weave.build(scenario.freeway, lc_inputs, lanes_copy);  // V-07
    auto lane_changes = std::make_shared<LaneChangeSystem>();
    lane_changes->build(
        std::move(lc_inputs), std::move(lcr_inputs), scenario.network,
        lanes_copy, movements_copy, stop_line_geoms, scenario.merge_guard.get(), scenario.freeway.class_lane_changes);
    lane_changes->set_required_options(scenario.freeway.required_room_relative, scenario.freeway.required_distance_hold_run);  // V-14, V-16
    lane_changes->set_gap_seeking(scenario.freeway.gap_seeking);  // V-18
    scenario.lane_changes = std::move(lane_changes);
    if (yyjson_val* rows = yyjson_obj_get(root, "driven_lane_change_zones"); rows && !yyjson_is_null(rows)) {
        if (!yyjson_is_arr(rows)) throw std::runtime_error("Expected driven lane-change zones array");
        std::vector<LaneChangeZoneInput> inputs;
        std::size_t index = 0, count = 0;
        yyjson_val* row = nullptr;
        yyjson_arr_foreach(rows, index, count, row) {
            LaneChangeZoneInput zone;
            zone.id = require_string(row, "id", "driven_lane_change_zone");
            zone.source_lane_id = require_string(row, "source_lane_id", "driven_lane_change_zone " + zone.id);
            zone.target_lane_id = require_string(row, "target_lane_id", "driven_lane_change_zone " + zone.id);
            zone.source = require_string(row, "source", "driven_lane_change_zone " + zone.id);
            const auto pair = [&](const char* key) -> std::array<double, 2> {
                yyjson_val* values = yyjson_obj_get(row, key);
                yyjson_val* a = yyjson_arr_get(values, 0);
                yyjson_val* b = yyjson_arr_get(values, 1);
                if (yyjson_arr_size(values) != 2 || !yyjson_is_num(a) || !yyjson_is_num(b)) {
                    throw std::runtime_error("Invalid driven lane-change interval: " + zone.id);
                }
                return {yyjson_get_num(a), yyjson_get_num(b)};
            };
            zone.source_s_m = pair("source_s_m");
            zone.target_s_m = pair("target_s_m");
            zone.allowed_types = parse_id_array(yyjson_obj_get(row, "allowed_types"), "driven_lane_change_zone " + zone.id);
            zone.driven = true;
            for (auto [key, lanes] : {std::pair{"source_then", &zone.source_then}, std::pair{"target_then", &zone.target_then}}) {
                if (yyjson_val* values = yyjson_obj_get(row, key)) *lanes = parse_id_array(values, "driven_lane_change_zone " + zone.id);
            }
            if (yyjson_val* values = yyjson_obj_get(row, "station_pairs_m")) {
                zone.has_station_pairs = true;
                std::size_t at = 0, total = 0;
                yyjson_val* value = nullptr;
                yyjson_arr_foreach(values, at, total, value) {
                    yyjson_val* a = yyjson_arr_get(value, 0);
                    yyjson_val* b = yyjson_arr_get(value, 1);
                    if (yyjson_arr_size(value) != 2 || !yyjson_is_num(a) || !yyjson_is_num(b)) {
                        throw std::runtime_error("Invalid driven lane-change station pairs: " + zone.id);
                    }
                    zone.station_pairs_m.push_back({yyjson_get_num(a), yyjson_get_num(b)});
                }
            }
            inputs.push_back(std::move(zone));
        }
        auto driven = std::make_shared<LaneChangeSystem>();
        driven->build(std::move(inputs), {}, scenario.network, lanes_copy, movements_copy, stop_line_geoms, scenario.merge_guard.get(), false);
        scenario.driven_lane_changes = std::move(driven);
    }
    if (scenario.successor_option.enabled) {
        scenario.successor_planner = std::make_shared<SuccessorPlanner>(scenario.successor_option, lanes_copy);
    }

    if (scenario.endpoint_admission && !scenario.lane_changes->empty()) {
        throw std::runtime_error("End-of-step admission requires fixed centered road traffic");
    }
}

void parse_signals(yyjson_val* root, Scenario& scenario) {
    std::unordered_set<std::string> group_ids;
    for (const auto& group : scenario.signal_groups) {
        group_ids.insert(group.id);
    }

    const std::string format = yyjson_is_obj(root) ? require_string(root, "format", "signal plan") : std::string();
    if (format == "red-green-cycle-v1" || format == "red-green-cycle-v2") {
        auto* groups = yyjson_obj_get(root, "groups");
        if (!yyjson_is_arr(groups)) throw std::runtime_error("Expected cyclic signal groups array");
        std::size_t index, count;
        yyjson_val* group = nullptr;
        yyjson_arr_foreach(groups, index, count, group) {
            const auto id = require_string(group, "signal_group_id", "cyclic signal group");
            SignalCycle cycle{
                require_safe_int(group, "cycle_ticks", id),
                require_safe_int(group, "green_from_tick", id),
                require_safe_int(group, "green_until_tick", id),
                require_string(group, "source", id),
            };
            bool lengths_valid = true;
            if (format == "red-green-cycle-v2") {  // the same validation as research/signal-timeline.mjs expandSignalCycles
                const auto length = [&](const char* key) -> int64_t {
                    if (!yyjson_obj_get(group, key)) return 0;
                    const auto value = require_safe_int(group, key, id);
                    lengths_valid = lengths_valid && value >= 0;
                    return value;
                };
                cycle.timed = true;
                cycle.walk_clearance = yyjson_obj_get(group, "walk_clearance_ticks") != nullptr;
                cycle.yellow_ticks = length(cycle.walk_clearance ? "walk_clearance_ticks" : "yellow_ticks");
                cycle.red_yellow_ticks = length("red_yellow_ticks");
                if (cycle.walk_clearance && (yyjson_obj_get(group, "yellow_ticks") || yyjson_obj_get(group, "red_yellow_ticks"))) lengths_valid = false;
            }
            if (group_ids.erase(id) == 0 || cycle.green_from_tick < 0 || !lengths_valid ||
                cycle.green_until_tick <= cycle.green_from_tick || cycle.green_until_tick > cycle.cycle_ticks ||
                cycle.green_until_tick - cycle.green_from_tick > cycle.cycle_ticks - cycle.yellow_ticks - cycle.red_yellow_ticks) {
                throw std::runtime_error("Invalid cyclic signal plan for " + id);
            }
            scenario.signal_cycles.emplace(id, std::move(cycle));
        }
        return;
    }
    if (!yyjson_is_arr(root)) {
        throw std::runtime_error("Expected signal intervals array or cyclic plan");
    }

    std::size_t idx = 0;
    std::size_t max = 0;
    yyjson_val* row = nullptr;
    yyjson_arr_foreach(root, idx, max, row) {
        if (!yyjson_is_obj(row)) {
            throw std::runtime_error("Expected signal interval object");
        }
        const std::string group_id = require_string(row, "signal_group_id", "signal interval");
        if (group_ids.count(group_id) == 0) {
            throw std::runtime_error("Unknown signal group: " + group_id);
        }
        const int64_t tick = require_safe_int(row, "tick", "signal interval " + group_id);
        const int64_t until_tick = require_safe_int(row, "until_tick", "signal interval " + group_id);
        if (tick < 0 || until_tick <= tick) {
            throw std::runtime_error("Invalid signal interval for " + group_id);
        }
        const std::string state = require_string(row, "state", "signal interval " + group_id);
        if (state != "red" && state != "red_yellow" && state != "yellow" && state != "green" && state != "off" && state != "unknown" &&
            state != "permissive_green" && state != "flashing_red" && state != "flashing_yellow") {
            throw std::runtime_error("Invalid signal interval state for " + group_id + ": " + state);
        }
        const std::string source = require_string(row, "source", "signal interval " + group_id);

        SignalInterval interval;
        interval.signal_group_id = group_id;
        interval.tick = tick;
        interval.until_tick = until_tick;
        interval.state = state;
        interval.source = source;
        scenario.signal_intervals[group_id].push_back(std::move(interval));
    }

    for (auto& [group_id, rows] : scenario.signal_intervals) {
        std::sort(rows.begin(), rows.end(),
            [](const SignalInterval& a, const SignalInterval& b) { return a.tick < b.tick; });
        for (std::size_t i = 1; i < rows.size(); ++i) {
            if (rows[i - 1].until_tick > rows[i].tick) {
                throw std::runtime_error("Signal intervals overlap for " + group_id);
            }
        }
    }
}

std::size_t parking_index(const Scenario& scenario, const std::string& id) {
    const auto found = std::find_if(scenario.parking_facilities.begin(),scenario.parking_facilities.end(),
        [&](const auto& facility){ return facility.id == id; });
    if (found == scenario.parking_facilities.end()) throw std::runtime_error("Unknown parking facility: " + id);
    return static_cast<std::size_t>(found - scenario.parking_facilities.begin());
}

std::shared_ptr<const ArrivalRequest> parking_departure(const Scenario& scenario, const ArrivalRequest& request,
    std::size_t facility, const std::string& destination) {
    ArrivalRequest departure;
    departure.id = request.id;
    departure.type = request.type;
    departure.profile = request.profile;
    departure.cruise_mps = request.cruise_mps;
    departure.tick = request.tick;
    departure.start_lane_id = scenario.parking_facilities[facility].exit;
    departure.end_lane_id = destination;
    departure.parking_exit = facility;
    departure.response_role = request.response_role;
    departure.response_to = request.response_to;
    if (std::any_of(scenario.parking_facilities.begin(),scenario.parking_facilities.end(),
        [&](const auto& place){ return place.entry == destination; })) {
        throw std::runtime_error("Parking departure cannot end at a parking entry: " + request.id);
    }
    resolve_arrival_route(scenario,departure,{});
    return std::make_shared<ArrivalRequest>(std::move(departure));
}

Vec3 end_of(const Segment& path) {
    const Span& last = path.spans.back();
    const double n = last.end - last.offset;
    return {last.start[0] + last.direction[0] * n, last.start[1] + last.direction[1] * n, last.start[2] + last.direction[2] * n};
}

// Seen from above.
double distance_to_path(const Vec3& point, const Segment& path) {
    double best = std::numeric_limits<double>::infinity();
    for (const auto& span : path.spans) {
        const double dx = span.direction[0], dy = span.direction[1], n = dx * dx + dy * dy;
        const double x = point[0] - span.start[0], y = point[1] - span.start[1];
        const double t = n > 0 ? std::clamp((x * dx + y * dy) / n, 0.0, span.end - span.offset) : 0.0;
        best = std::min(best, std::hypot(x - t * dx, y - t * dy));
    }
    return best;
}

// Entry lanes (nothing leads into them) that start on one spot, their first points within half a lane width of each other, and head
// the same way (within 30 degrees): one road cut into two. Lanes merely side by side are not.
// They must also part, half a lane width or more by the end of the shorter: two that lie on each other all the way are no fork (the
// crash scenes lay lanes so on purpose, to have one body run into another).
// Whether two bodies on them are in each other's way is asked body by body, as at a fork of connectors.
void add_entry_forks(Scenario& scenario) {
    auto* root = yyjson_doc_get_root(scenario.map_doc.get());
    std::unordered_set<std::string> led_into;
    std::vector<std::string> lanes;
    std::size_t i, n;
    yyjson_val* row;
    yyjson_arr_foreach(yyjson_obj_get(root, "movements"), i, n, row) {
        led_into.insert(require_string(row, "outgoing_lane_id", "movement"));
    }
    yyjson_arr_foreach(yyjson_obj_get(root, "lanes"), i, n, row) {
        lanes.push_back(require_string(row, "id", "lane"));
        for (const auto& to : parse_id_array(yyjson_obj_get(row, "successors"), lanes.back())) led_into.insert(to);
    }
    std::vector<std::pair<std::string, const Segment*>> entries;
    for (const auto& id : lanes) if (!led_into.count(id)) entries.emplace_back(id, scenario.network.lane_segment(id));
    for (const auto& [id, lane] : entries) {
        for (const auto& [other_id, other] : entries) {
            if (other == lane) continue;
            const Span &a = lane->spans.front(), &b = other->spans.front();
            const double dx = a.start[0] - b.start[0], dy = a.start[1] - b.start[1];
            const auto width = scenario.network.lane_width(id);
            if (!width || std::hypot(dx, dy) >= *width / 2 || std::abs(a.start[2] - b.start[2]) > 1.0 ||
                a.direction[0] * b.direction[0] + a.direction[1] * b.direction[1] < 0.866) continue;
            const Segment &shorter = lane->length <= other->length ? *lane : *other, &longer = &shorter == lane ? *other : *lane;
            if (distance_to_path(end_of(shorter), longer) < *width / 2) continue;
            scenario.entry_forks[id].emplace_back(other_id, dx * b.direction[0] + dy * b.direction[1]);
        }
    }
}

void add_parking_diverges(Scenario& scenario) {
    if (scenario.parking_facilities.empty() || (scenario.merge_guard && !scenario.merge_guard->empty()) || !scenario.path_conflicts.empty()) return;
    // Protect the branches of the unmarked lot-entry diverge until the preceding footprint clears.
    std::map<std::string,std::vector<std::string>> successors, predecessors;
    const auto append = [&](const std::string& from,const std::string& to) {
        successors[from].push_back(to);
        predecessors[to].push_back(from);
    };
    std::size_t i,n;
    yyjson_val* lane;
    yyjson_arr_foreach(yyjson_obj_get(yyjson_doc_get_root(scenario.map_doc.get()),"lanes"),i,n,lane) {
        const auto from = require_string(lane,"id","parking access lane");
        for (const auto& to : parse_id_array(yyjson_obj_get(lane,"successors"),from)) append(from,to);
    }
    for (const auto& facility : scenario.parking_facilities) {
        const auto branch_span = [&](const std::string& id) {
            const auto* segment = scenario.network.lane_segment(id);
            return PathSpan{segment->key,0,std::min(segment->length,12.0)};
        };
        for (const auto& from : predecessors[facility.entry]) {
            if (successors[from].size() < 2) continue;
            auto& group = scenario.path_conflicts.emplace_back();
            for (const auto& branch : successors[from]) group.push_back({branch_span(branch)});
        }
    }
}

void parse_parking(yyjson_val* root, Scenario& scenario) {
    if (!yyjson_is_obj(root)) throw std::runtime_error("Expected parking configuration object");
    const auto rows = [&](const char* key) {
        auto* value = yyjson_obj_get(root,key);
        if (value && !yyjson_is_arr(value)) throw std::runtime_error("Expected parking array");
        return value;
    };
    std::unordered_set<std::string> ids, lanes;
    std::size_t i,n;
    yyjson_val* row;
    yyjson_arr_foreach(rows("facilities"),i,n,row) {
        const auto id = require_string(row,"id","parking");
        ParkingFacility facility{id,require_string(row,"entry_lane_id",id),require_string(row,"exit_lane_id",id),
            require_safe_int(row,"capacity",id),require_safe_int(row,"entry_gates",id),
            require_safe_int(row,"entry_service_ticks",id),require_safe_int(row,"exit_gates",id),
            require_safe_int(row,"exit_service_ticks",id)};
        if (!ids.insert(id).second || !lanes.insert(facility.entry).second || !lanes.insert(facility.exit).second ||
            !scenario.network.has_lane(facility.entry) || !scenario.network.has_lane(facility.exit) ||
            facility.capacity < 1 || facility.entry_gates < 1 || facility.entry_time < 1 ||
            facility.exit_gates < 1 || facility.exit_time < 1) throw std::runtime_error("Invalid parking facility: " + id);
        scenario.parking_facilities.push_back(std::move(facility));
    }
    scenario.initial_parking.resize(scenario.parking_facilities.size());
    ids.clear();
    yyjson_arr_foreach(rows("initial_parked"),i,n,row) {
        ArrivalRequest request;
        request.id = require_string(row,"id","parked vehicle");
        request.type = require_string(row,"type",request.id);
        const auto* profile = find_corridor_profile(request.type);
        request.cruise_mps = require_finite_num(row,"desired_mps",request.id);
        const auto index = parking_index(scenario,require_string(row,"facility_id",request.id));
        const auto release = require_safe_int(row,"release_tick",request.id);
        if (!ids.insert(request.id).second || !profile || request.cruise_mps <= 0 || release < 1 ||
            scenario.initial_parking[index].size() >= static_cast<std::size_t>(scenario.parking_facilities[index].capacity)) {
            throw std::runtime_error("Invalid initial parking: " + request.id);
        }
        request.profile = *profile;
        // A parked row's variant is read only with the block: before it, the row's variant was not read at all.
        if (auto* variant = yyjson_obj_get(row,"variant"); scenario.vehicle_variants.present && variant && !yyjson_is_null(variant)) {
            const auto id = require_string(row,"variant","parked vehicle " + request.id);
            if (scenario.vehicle_variants.apply(id, request.profile, "parked vehicle " + request.id)) scenario.body_variants[request.id] = id;
        }
        scenario.initial_parking[index].push_back({
            parking_departure(scenario,request,index,require_string(row,"exit_end_lane_id",request.id)),release});
    }
}

// closed_loop.behaviour_source = "library-v1" (V6-06, K-113): an arrival's profile replaces the class's four behaviour fields, all or none.
void apply_profile_override(yyjson_val* over, ArrivalRequest& req, const Scenario& scenario) {
    const std::string who = "arrival " + req.id + " profile";
    if (!scenario.behaviour_library) throw std::runtime_error(who + " requires closed_loop.behaviour_source");
    if (!yyjson_is_obj(over)) throw std::runtime_error(who + " must be an object");
    const auto read = [&](const char* key, double minimum, bool inclusive) {
        yyjson_val* v = yyjson_obj_get(over, key);
        const double x = v && yyjson_is_num(v) ? yyjson_get_num(v) : std::numeric_limits<double>::quiet_NaN();
        if (!std::isfinite(x) || x < minimum || (!inclusive && x == minimum)) {
            throw std::runtime_error(who + "." + key + " must be a finite number " + (inclusive ? ">= " : "> ") + std::to_string(minimum));
        }
        return x;
    };
    req.profile.acceleration_mps2 = read("acceleration_mps2", 0.0, false);
    req.profile.braking_mps2 = read("braking_mps2", 0.0, false);
    req.profile.gap_m = read("gap_m", 0.0, true);
    req.profile.leader_headway_s = read("leader_headway_s", scenario.dt, true);
}

void parse_arrivals(yyjson_val* root, Scenario& scenario) {
    if (!yyjson_is_arr(root)) {
        throw std::runtime_error("Expected arrivals array");
    }

    auto* metadata = yyjson_obj_get(yyjson_doc_get_root(scenario.map_doc.get()), "import_metadata");
    const bool preview_routes = yyjson_equals_str(yyjson_obj_get(metadata, "format"), "openstreetmap-json");

    std::unordered_set<std::string> arrival_ids;
    for (const auto& facility : scenario.initial_parking) {
        for (const auto& row : facility) arrival_ids.insert(row.request->id);
    }
    scenario.requests.reserve(yyjson_arr_size(root));
    std::size_t idx = 0;
    std::size_t max = 0;
    yyjson_val* row = nullptr;
    yyjson_arr_foreach(root, idx, max, row) {
        if (!yyjson_is_obj(row)) {
            throw std::runtime_error("Expected arrival object");
        }
        if (yyjson_val* lat = yyjson_obj_get(row, "entry_lateral_offset_m")) {
            if (!yyjson_is_num(lat) || yyjson_get_num(lat) != 0.0) {
                throw std::runtime_error("Unsupported arrival feature in Slice 3: entry_lateral_offset_m");
            }
        }

        ArrivalRequest req;
        req.id = require_string(row, "id", "arrival");
        if (!arrival_ids.insert(req.id).second) {
            throw std::runtime_error("Duplicate arrival ID: " + req.id);
        }
        req.type = require_string(row, "type", "arrival " + req.id);
        if (auto* variant = yyjson_obj_get(row, "variant"); variant && !yyjson_is_null(variant)) {
            scenario.body_variants[req.id] = require_string(row, "variant", "arrival " + req.id);
        }
        if (auto* role = yyjson_obj_get(row, "response_role"); role && !yyjson_is_null(role)) {
            req.response_role = require_string(row, "response_role", req.id);
            if (!valid_response_role(req.response_role)) throw std::runtime_error("Invalid response role: " + req.id);
        }
        if (auto* to = yyjson_obj_get(row, "response_to"); to && !yyjson_is_null(to)) {
            req.response_to = require_string(row, "response_to", req.id);
            if (req.response_role.empty()) throw std::runtime_error("Response target requires a role: " + req.id);
        }
        const VehicleProfile* profile = find_corridor_profile(req.type);
        if (!profile) {
            throw std::runtime_error("Unsupported corridor vehicle type: " + req.type);
        }
        req.profile = *profile;
        if (const auto given = scenario.body_variants.find(req.id); given != scenario.body_variants.end()) {
            scenario.vehicle_variants.apply(given->second, req.profile, "arrival " + req.id);
        }
        if (scenario.behaviour_set) scenario.behaviour_set->apply(req.profile, req.id, req.type, scenario.dt);  // v0.9 T10; an explicit profile below wins
        if (auto* over = yyjson_obj_get(row, "profile"); over && !yyjson_is_null(over)) apply_profile_override(over, req, scenario);

        req.cruise_mps = require_finite_num(row, "desired_mps", "arrival " + req.id);
        if (req.cruise_mps <= 0.0 ||
            !std::isfinite(req.cruise_mps * scenario.dt +
                           (req.cruise_mps * req.cruise_mps) / (2.0 * req.profile.braking_mps2))) {
            throw std::runtime_error("Invalid corridor arrival: " + req.id);
        }

        req.tick = require_safe_int(row, "tick", "arrival " + req.id);
        if (req.tick < 1 || req.tick > scenario.duration_ticks) {
            throw std::runtime_error("Invalid corridor arrival tick: " + req.id);
        }

        req.start_lane_id = require_string(row, "start_lane_id", "arrival " + req.id);
        req.end_lane_id = require_string(row, "end_lane_id", "arrival " + req.id);

        if (yyjson_val* dg_id = yyjson_obj_get(row, "destination_group_id")) {
            if (!yyjson_is_null(dg_id)) {
                const std::string gid = require_string(row, "destination_group_id", "arrival " + req.id);
                auto dg_it = scenario.destination_group_by_id.find(gid);
                if (dg_it == scenario.destination_group_by_id.end() ||
                    std::find(dg_it->second->lanes.begin(), dg_it->second->lanes.end(), req.end_lane_id) == dg_it->second->lanes.end()) {
                    throw std::runtime_error("Destination group must contain the preferred end lane: " + req.id);
                }
                req.destination_group = dg_it->second;
            }
        }
        if (yyjson_val* missed = yyjson_obj_get(row, "missed_exit_end_lane_id")) {
            if (!yyjson_is_null(missed)) {
                req.missed_exit_destination = require_string(row, "missed_exit_end_lane_id", "arrival " + req.id);
                // Register V-08: a car is signed (C-173). The freeway transfer classes are accepted only behind class_lane_changes (D1,
                // simplest form). A continuation equal to the start lane means "continue on the lane the vehicle is on" and is accepted only
                // inside a closed_loop.freeway block, so every other package keeps its error.
                const bool class_ok = req.type == "car" ||
                    (scenario.freeway.class_lane_changes && freeway_transfer_class(req.type));
                const bool own_lane = req.missed_exit_destination == req.start_lane_id && scenario.freeway.present;
                if (!class_ok || req.destination_group != nullptr ||
                    req.missed_exit_destination == req.end_lane_id ||
                    (req.missed_exit_destination == req.start_lane_id && !own_lane)) {
                    throw std::runtime_error("Invalid missed-exit continuation for " + req.id);
                }
            }
        }

        if (yyjson_obj_get(row, "entry_front_s_m") != nullptr) {
            req.has_entry_front = true;
            req.entry_front_m = require_finite_num(row, "entry_front_s_m", "arrival " + req.id);
        }

        // Imported site demand carries preview routes. Waiting areas can use explicit routes.
        auto* route = preview_routes && scenario.waiting_areas.empty() ? nullptr
            : yyjson_obj_get(row, "route_lane_ids");
        const auto explicit_route = route ? parse_id_array(route, req.id + " route") : std::vector<std::string>{};
        resolve_arrival_route(scenario, req, explicit_route);
        req.explicit_route = !explicit_route.empty();
        if (auto* red = yyjson_obj_get(row,"red_entry"); red && !yyjson_is_null(red)) {
            RedEntry window{require_string(red,"movement_id",req.id),require_safe_int(red,"tick",req.id),
                require_safe_int(red,"until_tick",req.id)};
            const auto permit = scenario.permit_by_movement.find(window.movement);
            if (window.tick < 0 || window.until <= window.tick || permit == scenario.permit_by_movement.end() ||
                scenario.permits[permit->second].signal_group_id.empty() ||
                std::none_of(req.route.transitions.begin(),req.route.transitions.end(),
                    [&](const auto& tr){ return tr.movement_id == window.movement; })) {
                throw std::runtime_error("Invalid red-entry window: " + req.id);
            }
            req.red_entry = std::move(window);
        }

        if (req.has_entry_front) {
            if (req.entry_front_m < req.profile.length_m ||
                req.entry_front_m > req.route.parts.front().segment->length) {
                throw std::runtime_error("Invalid entry front position for " + req.id);
            }
        }
        if (yyjson_obj_get(row, "entry_speed_mps") != nullptr) {
            req.entry_speed_mps = require_finite_num(row, "entry_speed_mps", "arrival " + req.id);
            if (req.entry_speed_mps < 0.0 || req.entry_speed_mps > req.cruise_mps) {
                throw std::runtime_error("Invalid entry speed for " + req.id);
            }
        }
        apply_desired_speed_factor(req);  // v0.9 T12 (D32)

        if (auto* parking = yyjson_obj_get(row,"parking"); parking && !yyjson_is_null(parking)) {
            const auto index = parking_index(scenario,require_string(parking,"facility_id",req.id));
            const auto dwell = require_safe_int(parking,"dwell_ticks",req.id);
            const auto release = yyjson_obj_get(parking,"release_tick") ? require_safe_int(parking,"release_tick",req.id) : 0;
            if (scenario.parking_facilities[index].entry != req.end_lane_id || dwell < 0 || release < 0 ||
                req.destination_group || req.required_transfer || req.route.parts.back().segment->length < req.profile.length_m) {
                throw std::runtime_error("Invalid parking trip: " + req.id);
            }
            req.parking = ParkingTrip{index,dwell,release,parking_departure(scenario,req,index,
                require_string(parking,"exit_end_lane_id",req.id))};
        } else if (std::any_of(scenario.parking_facilities.begin(),scenario.parking_facilities.end(),
            [&](const auto& place){ return place.entry == req.end_lane_id; })) {
            throw std::runtime_error("Parking entrance requires parking intent: " + req.id);
        }
        if (auto* stops = yyjson_obj_get(row,"transit_stop_ids"); stops && !yyjson_is_null(stops)) {
            const auto ids = parse_id_array(stops,req.id);
            if (ids.empty()) throw std::runtime_error("Empty transit schedule: " + req.id);
            resolve_transit_stops(scenario,req,ids);
        }
        scenario.requests.push_back(std::move(req));
    }

    std::stable_sort(scenario.requests.begin(), scenario.requests.end(),
        [](const ArrivalRequest& a, const ArrivalRequest& b) { return a.tick < b.tick; });
}

}  // namespace

Weather parse_weather_json(const std::string& text) {
    std::shared_ptr<yyjson_doc> doc(yyjson_read(text.data(), text.size(), YYJSON_READ_NOFLAG), yyjson_doc_free);
    if (!doc) throw std::runtime_error("Invalid weather JSON");
    return parse_weather(yyjson_doc_get_root(doc.get()));
}

void resolve_transit_stops(const Scenario& scenario, ArrivalRequest& request, const std::vector<std::string>& stops) {
    if (stops.empty()) return;
    if (request.type != "bus" || request.parking || request.destination_group || request.required_transfer ||
        scenario.endpoint_admission) throw std::runtime_error("Transit schedule requires a fixed service route");
    const double half = request.profile.length_m/2;
    double previous = request.has_entry_front ? request.entry_front_m-half : half;
    std::unordered_set<std::string> seen;
    for (const auto& id : stops) {
        const auto found = scenario.transit_stops.find(id);
        if (found == scenario.transit_stops.end() || !seen.insert(id).second) throw std::runtime_error("Invalid transit stop: " + id);
        const auto& stop = found->second;
        const auto part = std::find_if(request.route.parts.begin(),request.route.parts.end(),
            [&](const auto& row){ return row.segment->location.lane_id == stop.lane; });
        if (part == request.route.parts.end() || stop.center < half || stop.center > part->segment->length-half ||
            stop.center+part->offset < previous || scenario.network.lane_width(stop.lane).value_or(0) < request.profile.width_m) {
            throw std::runtime_error("Transit stop does not fit the route: " + id);
        }
        const double position = part->offset+stop.center;
        if (scenario.synchronous_boundary && position+half >= request.route.length-1e-8) {
            throw std::runtime_error("Transit stop must leave space before the outbound boundary");
        }
        request.transit_stops.push_back({&stop,position});
        previous = position+request.profile.length_m;
    }
}

void resolve_arrival_route(const Scenario& scenario, ArrivalRequest& req, const std::vector<std::string>& explicit_route) {
    auto route_valid = [&](const Route& r) -> bool {
        if (r.length < req.profile.length_m || scenario.joint_internal_lanes.count(r.lane_ids.front()) ||
            scenario.joint_internal_lanes.count(r.lane_ids.back())) return false;
        if (scenario.merge_guard && !scenario.merge_guard->can_clear_merge_outlet(r, req.profile)) return false;
        return true;
    };
    if (scenario.freeway.present) check_start_lane_allows(scenario.network, req.start_lane_id, req.type, req.id);
    auto check_route = [&](const Route& r) {
        if (scenario.joint_internal_lanes.count(r.lane_ids.front()) || scenario.joint_internal_lanes.count(r.lane_ids.back())) {
            throw std::runtime_error("Route starts or ends inside joint single-lane control: " + req.id);
        }
        if (r.length < req.profile.length_m) {
            throw std::runtime_error("Route shorter than vehicle: " + req.id);
        }
        if (scenario.merge_guard && !scenario.merge_guard->can_clear_merge_outlet(r, req.profile)) {
            throw std::runtime_error("Route too short to clear the merge outlet: " + req.id);
        }
        if (!scenario.signal_groups.empty() && r.parts.front().segment->length < req.profile.length_m) {
            throw std::runtime_error("Controlled corridor entrance shorter than vehicle: " + req.id);
        }
    };

    if (!explicit_route.empty()) {
        if (explicit_route.front() != req.start_lane_id || explicit_route.back() != req.end_lane_id ||
            !scenario.network.allows_route(explicit_route, req.type)) {
            throw std::runtime_error("Invalid external route endpoints for " + req.id);
        }
        req.route = scenario.network.build_route(explicit_route);
        check_route(req.route);
        return;
    }

    const bool can_plan_transfer =
        scenario.lane_changes && !scenario.lane_changes->empty() && !req.destination_group &&
        (req.type == "car" || (scenario.freeway.class_lane_changes && freeway_transfer_class(req.type)));
    const bool allow_missing = can_plan_transfer || !req.missed_exit_destination.empty();
    auto lane_ids = scenario.network.find_route(req.start_lane_id, req.end_lane_id, req.type);
    if (lane_ids) {
        req.route = scenario.network.build_route(*lane_ids);
        check_route(req.route);
    } else if (!allow_missing) {
        throw std::runtime_error("No route for " + req.id + ": " + req.start_lane_id + " -> " + req.end_lane_id);
    } else {
        const SuccessorCut* cut = nullptr;
        std::vector<std::string> successor_lanes;
        if (can_plan_transfer) {
            // A continuation that is the start lane plans the transfer without a destination for the lanes in between (the vehicle
            // stays on the lane it holds when it abandons the exit), as an arrival without a continuation does.
            std::optional<std::string> cont = (req.missed_exit_destination.empty() || req.missed_exit_destination == req.start_lane_id)
                ? std::nullopt
                : std::optional<std::string>(req.missed_exit_destination);
            req.required_transfer = scenario.lane_changes->required_entry(
                scenario.network, req.start_lane_id, req.end_lane_id, req.profile, req.cruise_mps,
                req.has_entry_front, req.entry_front_m, scenario.dt, route_valid, cont);
            if (auto* planner = scenario.successor_planner.get()) {  // V-02: only with the key
                if (req.required_transfer && (cut = planner->cut_in_chain(req.required_transfer))) req.required_transfer.reset();
                // v0.4 T10a: a continuation equal to the start lane (T5b's own-lane form) is no other destination, so it is ordinary here.
                const bool ordinary = (req.missed_exit_destination.empty() || req.missed_exit_destination == req.start_lane_id) &&
                    !req.boundary_external && !req.parking_exit &&
                    std::none_of(scenario.parking_facilities.begin(), scenario.parking_facilities.end(),
                        [&](const auto& place) { return place.entry == req.end_lane_id; });
                if (!req.required_transfer && ordinary) {
                    auto found = planner->plan(*scenario.lane_changes, scenario.network, req.start_lane_id, req.end_lane_id,
                        req.profile, req.cruise_mps, req.has_entry_front, req.entry_front_m, scenario.dt, route_valid);
                    req.required_transfer = std::move(found.transfer);
                    successor_lanes = std::move(found.initial_lane_ids);
                    if (!cut) cut = found.cut;
                }
            }
        }
        if (!req.required_transfer) {
            if (req.missed_exit_destination.empty()) {
                throw std::runtime_error("No route or usable required transfer window for " + req.id + ": " +
                                         req.start_lane_id + " -> " + req.end_lane_id +
                                         (cut ? successor_cut_note(*cut, req.start_lane_id, req.end_lane_id) : std::string()));
            }
            req.missed_at_entry = true;
        }
        if (!successor_lanes.empty()) {  // the ordinary route runs to the first transfer's source lane
            req.route = scenario.network.build_route(successor_lanes);
            check_route(req.route);
            return;
        }
        const std::string& fallback_end =
            req.missed_exit_destination.empty() ? req.start_lane_id : req.missed_exit_destination;
        auto fallback_ids = scenario.network.find_route(req.start_lane_id, fallback_end, req.type);
        if (!fallback_ids) {
            throw std::runtime_error("No route for " + req.id + ": " + req.start_lane_id + " -> " + fallback_end);
        }
        req.route = scenario.network.build_route(*fallback_ids);
        check_route(req.route);
    }
}

bool emergency_response_role(const std::string& role) noexcept {
    return role == "police" || role == "ambulance" || role == "fire_engine" ||
        role == "engineering_rescue" || role == "hazmat_response";
}

bool valid_response_role(const std::string& role) noexcept {
    return emergency_response_role(role) || role == "tow_truck" || role == "road_maintenance" ||
        role == "incident_command";
}

Scenario load_scenario(const std::string& path_or_dir) {
    std::filesystem::path input_path(path_or_dir);
    std::error_code ec;
    if (std::filesystem::is_directory(input_path, ec)) {
        input_path /= "manifest.json";
    }
    if (!std::filesystem::exists(input_path, ec)) {
        throw std::runtime_error("Scenario manifest not found: " + input_path.string());
    }
    const std::filesystem::path base_dir = input_path.parent_path();

    Scenario scenario;
    scenario.manifest_doc = parse_json_file(input_path);

    std::string map_rel;
    std::string demand_rel;
    std::string signals_rel;
    parse_manifest(yyjson_doc_get_root(scenario.manifest_doc.get()), scenario, map_rel, demand_rel, signals_rel);

    const std::filesystem::path map_path = resolve_relative_file(base_dir, map_rel, "map");
    scenario.map_doc = parse_json_file(map_path);

    std::unordered_set<std::string> allowed_types;
    parse_map(yyjson_doc_get_root(scenario.map_doc.get()), scenario, allowed_types);
    auto* map = yyjson_doc_get_root(scenario.map_doc.get());
    std::unordered_map<std::string, const Segment*> movement_segments;
    auto* conflicts = yyjson_obj_get(map,"path_conflicts");
    if (conflicts && !yyjson_is_null(conflicts)) {
        for (const auto& entry : scenario.network.projection_segments()) {
            const auto* segment = entry.segment;
            if (segment->location.kind == SegmentLocation::Kind::Movement) {
                movement_segments.emplace(segment->location.movement_id,segment);
            }
        }
        if (!yyjson_is_arr(conflicts)) throw std::runtime_error("Expected path conflicts array");
        std::size_t i,n;
        yyjson_val* row;
        yyjson_arr_foreach(conflicts,i,n,row) {
            const auto id = require_string(row,"id","path conflict");
            auto* paths = yyjson_obj_get(row,"paths");
            if (!yyjson_is_arr(paths) || yyjson_arr_size(paths) < 2) throw std::runtime_error("Invalid path conflict: " + id);
            auto& group = scenario.path_conflicts.emplace_back();
            std::size_t j,m;
            yyjson_val* path;
            yyjson_arr_foreach(paths,j,m,path) {
                if (!yyjson_is_arr(path) || yyjson_arr_size(path) == 0) throw std::runtime_error("Empty path conflict: " + id);
                auto& spans = group.emplace_back();
                std::size_t k,l;
                yyjson_val* span;
                yyjson_arr_foreach(path,k,l,span) {
                    const Segment* segment = nullptr;
                    if (yyjson_obj_get(span,"lane_id")) {
                        segment = scenario.network.lane_segment(require_string(span,"lane_id",id));
                    } else {
                        const auto it = movement_segments.find(require_string(span,"movement_id",id));
                        if (it != movement_segments.end()) segment = it->second;
                    }
                    const auto start = require_finite_num(span,"start_s_m",id), end = require_finite_num(span,"end_s_m",id);
                    if (!segment || start < 0 || end <= start || end > segment->length + 1e-7) {
                        throw std::runtime_error("Invalid path conflict span: " + id);
                    }
                    spans.push_back({segment->key,start,end});
                }
            }
        }
    }
    const auto graph = parse_pedestrian_graph(
        yyjson_obj_get(yyjson_doc_get_root(scenario.map_doc.get()), "pedestrian_network"), scenario);
    if (auto* passages = yyjson_obj_get(map,"emergency_passages"); passages && !yyjson_is_null(passages)) {
        if (!yyjson_is_arr(passages)) throw std::runtime_error("Expected emergency passages array");
        std::size_t i,n;
        yyjson_val* row;
        yyjson_arr_foreach(passages,i,n,row) {
            const auto id = require_string(row,"id","emergency passage");
            const auto lane = require_string(row,"responder_lane_id",id);
            const auto mode = require_string(row,"mode",id);
            const auto* path = scenario.network.lane_segment(lane);
            const auto width = scenario.network.lane_width(lane);
            auto* interval = yyjson_obj_get(row,"source_s_m");
            if (!path || !width || !yyjson_is_arr(interval) || yyjson_arr_size(interval) != 2 ||
                !yyjson_is_num(yyjson_arr_get(interval,0)) || !yyjson_is_num(yyjson_arr_get(interval,1)) ||
                (mode != "same-lane" && mode != "lane-line")) throw std::runtime_error("Invalid emergency passage: " + id);
            EmergencyPassage passage{id,lane,{},yyjson_get_num(yyjson_arr_get(interval,0)),
                yyjson_get_num(yyjson_arr_get(interval,1)),*width,0,0};
            if (passage.from < 0 || passage.from >= passage.until || passage.until > path->length + 0.1) {
                throw std::runtime_error("Invalid emergency passage range: " + id);
            }
            if (mode == "lane-line") {
                passage.adjacent = require_string(row,"adjacent_lane_id",id);
                if (!scenario.network.has_lane(passage.adjacent) || passage.adjacent == lane ||
                    !scenario.network.lane_width(passage.adjacent)) throw std::runtime_error("Invalid emergency passage peer");
                const auto source = pose_at(scenario.network.build_route({lane}),passage.from,0);
                const auto target = pose_at(scenario.network.build_route({passage.adjacent}),passage.from,0);
                const double dx = target.position_m[0]-source.position_m[0], dy = target.position_m[1]-source.position_m[1];
                const double yaw = source.yaw_rad;
                const double shift = -dx*std::sin(yaw)+dy*std::cos(yaw);
                if (std::abs(target.position_m[2]-source.position_m[2]) > 0.5 || std::abs(shift) < 1) {
                    throw std::runtime_error("Emergency passage requires aligned same-level lanes");
                }
                passage.offset = shift;
                passage.station_shift = -(dx*std::cos(yaw)+dy*std::sin(yaw));
            }
            if (!scenario.emergency_passages.emplace(lane,std::move(passage)).second) {
                throw std::runtime_error("Duplicate lane emergency passage");
            }
        }
    }
    if (auto* refuges = yyjson_obj_get(map,"emergency_pullovers"); refuges && !yyjson_is_null(refuges)) {
        if (!yyjson_is_arr(refuges)) throw std::runtime_error("Expected emergency pullovers array");
        std::size_t i,n;
        yyjson_val* row;
        yyjson_arr_foreach(refuges,i,n,row) {
            const auto id = require_string(row,"id","emergency pullover");
            EmergencyRefuge refuge{id,require_string(row,"entry_lane_id",id),require_string(row,"refuge_lane_id",id),
                require_finite_num(row,"stop_front_s_m",id)};
            if (!scenario.network.has_lane(refuge.entry) || !scenario.network.has_lane(refuge.lane) ||
                refuge.entry == refuge.lane || refuge.stop_front <= 0 || refuge.stop_front >= scenario.network.lane_length(refuge.lane)) {
                throw std::runtime_error("Invalid emergency pullover: " + id);
            }
            scenario.refuges.push_back(std::move(refuge));
        }
    }
    if (auto* stops = yyjson_obj_get(map,"transit_stops"); stops && !yyjson_is_null(stops)) {
        if (!yyjson_is_arr(stops)) throw std::runtime_error("Expected transit stops array");
        const auto* bus = find_corridor_profile("bus");
        std::size_t i,n;
        yyjson_val* row;
        yyjson_arr_foreach(stops,i,n,row) {
            const auto id = require_string(row,"id","transit stop");
            TransitStop stop{id,require_string(row,"lane_id",id),require_finite_num(row,"center_s_m",id),
                require_safe_int(row,"dwell_ticks",id)};
            if (stop.dwell < 1 || stop.dwell > kMaxSafeInt-scenario.duration_ticks ||
                !scenario.network.has_lane(stop.lane) || !scenario.network.allows_route({stop.lane},"bus") ||
                scenario.network.lane_width(stop.lane).value_or(0) < bus->width_m || stop.center < bus->length_m/2 ||
                stop.center > scenario.network.lane_length(stop.lane)-bus->length_m/2 ||
                !scenario.transit_stops.emplace(id,stop).second) throw std::runtime_error("Invalid transit stop: " + id);
        }
    }
    auto* closed_loop = yyjson_obj_get(yyjson_doc_get_root(scenario.manifest_doc.get()), "closed_loop");
    behaviour::parse_behaviour_block(closed_loop, scenario);  // v0.9 T11
    const auto perception_sidecar = [&](const char* key) -> std::shared_ptr<yyjson_doc> {
        auto* filename = yyjson_obj_get(closed_loop,key);
        if (!filename || yyjson_is_null(filename)) return {};
        return parse_json_file(resolve_relative_file(base_dir,require_string(closed_loop,key,"closed_loop"),key));
    };
    // Saved pre-G27 streams omit range readings. Visibility can still use their configured obstacle geometry.
    if (const auto faults = perception_sidecar("signal_faults")) {
        auto* rows = yyjson_doc_get_root(faults.get());
        if (!yyjson_is_arr(rows)) throw std::runtime_error("Expected signal faults array");
        std::unordered_set<std::string> ids;
        std::size_t i,n;
        yyjson_val* row;
        yyjson_arr_foreach(rows,i,n,row) {
            SignalFault fault;
            fault.id = require_string(row,"id","signal fault");
            fault.group = require_string(row,"signal_group_id",fault.id);
            fault.kind = require_string(row,"kind",fault.id);
            fault.from = require_safe_int(row,"tick",fault.id);
            fault.until = require_safe_int(row,"until_tick",fault.id);
            fault.state = fault.kind == "dark" ? "off" : fault.kind == "stuck_red" ? "red" :
                fault.kind == "stuck_green" ? "green" : "";
            if (fault.from < 0 || fault.until <= fault.from || fault.state.empty() || !ids.insert(fault.id).second ||
                std::none_of(scenario.signal_groups.begin(),scenario.signal_groups.end(),
                    [&](const auto& group){ return group.id == fault.group; })) throw std::runtime_error("Invalid signal fault: " + fault.id);
            scenario.signal_faults.push_back(std::move(fault));
        }
        std::stable_sort(scenario.signal_faults.begin(),scenario.signal_faults.end(),[](const auto& a,const auto& b) {
            return std::tie(a.group,a.from) < std::tie(b.group,b.from);
        });
        for (std::size_t i = 1; i < scenario.signal_faults.size(); ++i) {
            const auto& a = scenario.signal_faults[i-1];
            const auto& b = scenario.signal_faults[i];
            if (a.group == b.group && a.until > b.from) throw std::runtime_error("Overlapping signal faults: " + a.group);
        }
    }
    if (auto* rows = yyjson_obj_get(map,"signal_fail_safes"); rows && !yyjson_is_null(rows)) {
        if (!yyjson_is_arr(rows)) throw std::runtime_error("Expected signal fail-safe array");
        std::unordered_set<std::string> assigned;
        std::size_t i,n;
        yyjson_val* row;
        yyjson_arr_foreach(rows,i,n,row) {
            const auto id = require_string(row,"id","signal fail-safe");
            const auto detect = require_safe_int(row,"detection_ticks",id);
            const auto recovery = require_safe_int(row,"recovery_all_red_ticks",id);
            auto* display = yyjson_obj_get(row,"fallback_displays");
            if (detect < 0 || recovery <= 0 || !yyjson_is_obj(display) || yyjson_obj_size(display) == 0) {
                throw std::runtime_error("Invalid signal fail-safe: " + id);
            }
            std::map<std::string,std::string> fallback,all_red;
            std::size_t j,m;
            yyjson_val *key,*value;
            yyjson_obj_foreach(display,j,m,key,value) {
                const std::string group = yyjson_get_str(key);
                const auto state = require_string(display,group.c_str(),id);
                if (!assigned.insert(group).second || (state != "off" && state != "red" && state != "flashing_yellow" &&
                    state != "flashing_red") || std::none_of(scenario.signal_groups.begin(),scenario.signal_groups.end(),
                        [&](const auto& signal){ return signal.id == group; })) throw std::runtime_error("Invalid fail-safe display");
                fallback[group] = state;
                all_red[group] = "red";
            }
            std::vector<std::pair<int64_t,int64_t>> windows;
            for (const auto& fault : scenario.signal_faults) {
                if (fallback.count(fault.group)) windows.emplace_back(fault.from,fault.until);
            }
            std::sort(windows.begin(),windows.end());
            for (std::size_t k = 0; k < windows.size();) {
                auto [from,until] = windows[k++];
                while (k < windows.size() && windows[k].first <= until) {
                    until = std::max(until,windows[k++].second);
                }
                auto start = from+detect;
                if (!scenario.signal_fallbacks.empty()) {
                    auto& previous = scenario.signal_fallbacks.back();
                    if (previous.id == id && previous.until > from) {
                        previous.until = from;
                        start = from;
                    }
                }
                if (start < until) {
                    scenario.signal_fallbacks.push_back({id,fallback,start,until,false});
                    scenario.signal_fallbacks.push_back({id,all_red,until,until+recovery,true});
                }
            }
        }
    }
    const auto visibility_doc = perception_sidecar("driver_visibility");
    const auto sensor_doc = scenario.phase_1b || visibility_doc ? perception_sidecar("range_sensors") : nullptr;
    const auto response_doc = perception_sidecar("driver_response");
    if (scenario.phase_1b) scenario.range_sensor_doc = sensor_doc;
    parse_perception(scenario.perception, yyjson_doc_get_root(sensor_doc.get()), yyjson_doc_get_root(visibility_doc.get()),
        yyjson_doc_get_root(response_doc.get()), scenario.duration_ticks);
    if (!scenario.phase_1b) {
        scenario.perception.sensors.clear();
        scenario.perception.sensors_configured = false;
    }
    if (auto* sidecar = yyjson_obj_get(closed_loop, "emergency_response"); sidecar && !yyjson_is_null(sidecar)) {
        if (!scenario.synchronous_boundary) throw std::runtime_error("Emergency response requires a synchronous corridor");
        auto doc = parse_json_file(resolve_relative_file(base_dir,
            require_string(closed_loop, "emergency_response", "closed_loop"), "emergency response"));
        auto* value = yyjson_doc_get_root(doc.get());
        if (!yyjson_is_obj(value)) throw std::runtime_error("Expected emergency response configuration");
        const auto number = [&](const char* key, double fallback) {
            const double n = yyjson_obj_get(value, key) ? require_finite_num(value, key, "emergency response") : fallback;
            if (n < 0) throw std::runtime_error("Negative emergency warning range");
            return n;
        };
        const auto reaction = [](yyjson_val* row, const char* key, int64_t fallback) {
            const auto ticks = yyjson_obj_get(row, key) ? require_safe_int(row, key, "emergency response") : fallback;
            if (ticks < 0) throw std::runtime_error("Negative emergency reaction ticks");
            return ticks;
        };
        const auto flag = [](yyjson_val* row, const char* key) {
            auto* v = yyjson_obj_get(row, key);
            if (v && !yyjson_is_bool(v)) throw std::runtime_error("Invalid emergency driver flag");
            return !v || yyjson_get_bool(v);
        };
        auto& config = scenario.emergency_response.emplace();
        config.auditory_range = number("auditory_range_m", 100);
        config.visual_range = number("visual_range_m", 65);
        config.fallback.reaction_ticks = reaction(value, "default_reaction_ticks", 0);
        config.preemption = yyjson_is_true(yyjson_obj_get(value,"signal_preemption"));
        config.all_way_priority = yyjson_is_true(yyjson_obj_get(value,"unsignalized_all_way_stop_priority"));
        if (auto* controllers = yyjson_obj_get(value,"signal_priority")) {
            if (!yyjson_is_arr(controllers)) throw std::runtime_error("Expected emergency signal controllers");
            std::unordered_set<std::string> used;
            std::size_t i,n;
            yyjson_val* row;
            yyjson_arr_foreach(controllers,i,n,row) {
                const auto id = require_string(row,"id","emergency signal controller");
                EmergencyController controller{id,parse_id_array(yyjson_obj_get(row,"signal_group_ids"),id),
                    require_safe_int(row,"yellow_ticks",id),require_safe_int(row,"all_red_ticks",id),
                    require_safe_int(row,"recovery_all_red_ticks",id)};
                if (controller.groups.empty() || controller.yellow < 1 || controller.clearance < 1 ||
                    controller.recovery < 1) throw std::runtime_error("Invalid emergency signal controller: " + id);
                for (const auto& group : controller.groups) {
                    if (!used.insert(group).second ||
                        std::find(scenario.external_signal_group_ids.begin(),scenario.external_signal_group_ids.end(),group) !=
                            scenario.external_signal_group_ids.end() ||
                        std::none_of(scenario.signal_groups.begin(),scenario.signal_groups.end(),
                            [&](const auto& signal){ return signal.id == group; })) {
                        throw std::runtime_error("Invalid emergency-controlled signal group: " + group);
                    }
                }
                config.controllers.push_back(std::move(controller));
            }
        }
        auto* profiles = yyjson_obj_get(value, "driver_profiles");
        if (profiles && !yyjson_is_arr(profiles)) throw std::runtime_error("Expected emergency driver profiles");
        std::size_t i, n;
        yyjson_val* row;
        yyjson_arr_foreach(profiles, i, n, row) {
            const auto id = require_string(row, "agent_id", "emergency driver");
            EmergencyDriver driver{reaction(row, "reaction_ticks", config.fallback.reaction_ticks),
                flag(row, "hearing"), flag(row, "vision"), flag(row, "complies")};
            if (!config.drivers.emplace(id, driver).second) throw std::runtime_error("Duplicate emergency driver: " + id);
        }
    }
    if (auto* sidecar = yyjson_obj_get(closed_loop,"parking"); sidecar && !yyjson_is_null(sidecar)) {
        auto doc = parse_json_file(resolve_relative_file(base_dir,
            require_string(closed_loop,"parking","closed_loop"),"parking"));
        parse_parking(yyjson_doc_get_root(doc.get()),scenario);
        scenario.parking_doc = std::move(doc);
        add_parking_diverges(scenario);
        if (!scenario.parking_facilities.empty() && scenario.endpoint_admission) {
            throw std::runtime_error("End-of-step admission requires fixed centered road traffic");
        }
    }
    if (auto* sidecar = yyjson_obj_get(closed_loop, "closures"); sidecar && !yyjson_is_null(sidecar)) {
        auto doc = parse_json_file(resolve_relative_file(base_dir, require_string(closed_loop, "closures", "closed_loop"), "closures"));
        auto* rows = yyjson_doc_get_root(doc.get());
        if (!yyjson_is_arr(rows)) throw std::runtime_error("Expected lane closures array");
        std::size_t i, n;
        yyjson_val* row;
        yyjson_arr_foreach(rows, i, n, row) {
            LaneClosure closure;
            closure.lane = require_string(row, "lane_id", "closure");
            closure.tick = require_safe_int(row, "tick", closure.lane);
            closure.until_tick = require_safe_int(row, "until_tick", closure.lane);
            if (!scenario.network.has_lane(closure.lane) || closure.tick < 0 || closure.until_tick <= closure.tick) {
                throw std::runtime_error("Invalid lane closure: " + closure.lane);
            }
            scenario.lane_closures.push_back(std::move(closure));
        }
    }
    if (auto* sidecar = yyjson_obj_get(closed_loop, "pedestrians"); sidecar && !yyjson_is_null(sidecar)) {
        auto doc = parse_json_file(resolve_relative_file(base_dir, require_string(closed_loop, "pedestrians", "closed_loop"), "pedestrians"));
        auto* rows = yyjson_doc_get_root(doc.get());
        if (!yyjson_is_arr(rows)) throw std::runtime_error("Expected pedestrians array");
        std::unordered_set<std::string> ids;
        std::size_t pi, pn;
        yyjson_val* row = nullptr;
        yyjson_arr_foreach(rows, pi, pn, row) {
            PedestrianRequest request;
            request.id = require_string(row, "id", "pedestrian request");
            if (!ids.insert(request.id).second) throw std::runtime_error("Duplicate pedestrian request: " + request.id);
            request.tick = require_safe_int(row, "tick", request.id);
            request.speed = require_finite_num(row, "speed_mps", request.id);
            request.itinerary = yyjson_obj_get(row, "origin_node_id") || yyjson_obj_get(row, "destination_node_id");
            if (request.itinerary) {
                if (yyjson_obj_get(row, "crosswalk_id") || yyjson_obj_get(row, "direction") ||
                    yyjson_obj_get(row, "red_entry_until_tick")) {
                    throw std::runtime_error("Invalid pedestrian itinerary: " + request.id);
                }
                const auto from = require_string(row, "origin_node_id", request.id);
                const auto to = require_string(row, "destination_node_id", request.id);
                request.stages = pedestrian_itinerary(graph, scenario, from, to);
                if (request.stages.empty()) throw std::runtime_error("No pedestrian itinerary: " + request.id);
            } else {
                const auto id = require_string(row, "crosswalk_id", request.id);
                const auto crossing = std::find_if(scenario.crosswalks.begin(), scenario.crosswalks.end(),
                    [&](const auto& value) { return value.id == id; });
                if (crossing == scenario.crosswalks.end()) throw std::runtime_error("Unknown pedestrian crosswalk: " + id);
                PedestrianStage stage;
                stage.crossing = static_cast<std::size_t>(crossing - scenario.crosswalks.begin());
                if (yyjson_obj_get(row, "direction")) {
                    const auto direction = require_safe_int(row, "direction", request.id);
                    if (direction != 1 && direction != -1) throw std::runtime_error("Invalid pedestrian direction: " + request.id);
                    stage.direction = static_cast<int>(direction);
                }
                const auto front = stage.direction == 1 ? 0 : 1;
                stage.entry_refuge = crossing->endpoint_refuges[front];
                stage.destination_refuge = crossing->endpoint_refuges[1 - front];
                request.stages.push_back(std::move(stage));
                if (yyjson_obj_get(row, "red_entry_until_tick")) {
                    request.red_until = require_safe_int(row, "red_entry_until_tick", request.id);
                    if (crossing->signal.empty() || request.red_until <= request.tick || request.red_until > scenario.duration_ticks + 1) {
                        throw std::runtime_error("Invalid pedestrian red entry window: " + request.id);
                    }
                }
            }
            if (request.tick < 1 || request.tick > scenario.duration_ticks || request.speed <= 0) {
                throw std::runtime_error("Invalid pedestrian tick or speed: " + request.id);
            }
            scenario.pedestrians.push_back(std::move(request));
        }
        std::stable_sort(scenario.pedestrians.begin(), scenario.pedestrians.end(),
            [](const auto& a, const auto& b) { return a.tick < b.tick; });
    }
    if (auto* sidecar = yyjson_obj_get(closed_loop, "weather"); sidecar && !yyjson_is_null(sidecar)) {
        auto doc = parse_json_file(resolve_relative_file(base_dir, require_string(closed_loop, "weather", "closed_loop"), "weather"));
        scenario.weather = parse_weather(yyjson_doc_get_root(doc.get()));
        scenario.has_weather = true;
    }

    std::unordered_set<std::string> roadside_ids;
    yyjson_val* roadside = nullptr;
    std::size_t idx, max;
    yyjson_arr_foreach(yyjson_obj_get(yyjson_doc_get_root(scenario.map_doc.get()), "roadside_stops"), idx, max, roadside) {
        RoadsideStop stop;
        stop.id = require_string(roadside, "id", "roadside stop");
        stop.type = require_string(roadside, "type", stop.id);
        stop.kind = require_string(roadside, "kind", stop.id);
        const auto lane = require_string(roadside, "lane_id", stop.id);
        const auto base = find_corridor_profile(stop.type);
        const auto width = scenario.network.lane_width(lane);
        if (!roadside_ids.insert(stop.id).second || !base || !width ||
            (stop.kind != "curb-parking" && stop.kind != "illegal-stop" && stop.kind != "obstruction")) {
            throw std::runtime_error("Invalid roadside stop: " + stop.id);
        }
        stop.profile = *base;
        if (auto* variant = yyjson_obj_get(roadside, "variant"); scenario.vehicle_variants.present && variant && !yyjson_is_null(variant)) {
            const auto id = require_string(roadside, "variant", "roadside stop " + stop.id);
            if (scenario.vehicle_variants.apply(id, stop.profile, "roadside stop " + stop.id)) scenario.body_variants[stop.id] = id;
        }
        const auto* profile = &stop.profile;
        const auto route = scenario.network.build_route({lane});
        const double station = require_finite_num(roadside, "s_m", stop.id);
        stop.lateral_offset = require_finite_num(roadside, "lateral_offset_m", stop.id);
        if (yyjson_obj_get(roadside, "clear_tick")) {
            stop.clear_tick = require_safe_int(roadside, "clear_tick", stop.id);
            if (stop.clear_tick <= 0 || stop.clear_tick > scenario.duration_ticks) {
                throw std::runtime_error("Invalid roadside stop clearance tick: " + stop.id);
            }
        }
        stop.pose = pose_at(route, station, 0, true);
        if (std::abs(stop.pose.pitch_rad) > 1e-8 || station < profile->length_m / 2 ||
            station > route.length - profile->length_m / 2 ||
            (stop.kind == "curb-parking" && std::abs(stop.lateral_offset) - profile->width_m / 2 < *width / 2 - 1e-8)) {
            throw std::runtime_error("Invalid roadside stop position: " + stop.id);
        }
        stop.pose.position_m[0] -= std::sin(stop.pose.yaw_rad) * stop.lateral_offset;
        stop.pose.position_m[1] += std::cos(stop.pose.yaw_rad) * stop.lateral_offset;
        scenario.roadside_stops.push_back(std::move(stop));
    }
    if (!scenario.external_signal_group_ids.empty()) {
        std::unordered_set<std::string> known_groups;
        for (const auto& g : scenario.signal_groups) known_groups.insert(g.id);
        for (const auto& id : scenario.external_signal_group_ids) {
            if (known_groups.count(id) == 0) {
                throw std::runtime_error("Invalid external signal group IDs");
            }
        }
    }
    if (!signals_rel.empty()) {
        const std::filesystem::path signals_path = resolve_relative_file(base_dir, signals_rel, "signals");
        auto signals_doc = parse_json_file(signals_path);
        parse_signals(yyjson_doc_get_root(signals_doc.get()), scenario);
    }
    for (const auto& profile : corridor_profiles()) {
        if (allowed_types.count(profile.type) > 0) {
            scenario.pending_types.push_back(profile.type);
        }
    }

    if (!demand_rel.empty()) {
        const std::filesystem::path demand_path = resolve_relative_file(base_dir, demand_rel, "demand");
        auto arrivals_doc = parse_json_file(demand_path);
        parse_arrivals(yyjson_doc_get_root(arrivals_doc.get()), scenario);
    }
    if (!scenario.bare_junction_exits.empty()) {
        for (auto it = scenario.bare_junction_exits.begin(); it != scenario.bare_junction_exits.end();) {
            if (scenario.merge_guard->covers(*it)) it = scenario.bare_junction_exits.erase(it);
            else ++it;
        }
        for (const auto& zone : scenario.arbitrated_zones) scenario.bare_junction_exits.erase(zone.zone.target_lane_id);
        std::unordered_set<std::size_t> path_segments;
        for (const auto& group : scenario.path_conflicts) {
            for (const auto& path : group) {
                for (const auto& span : path) path_segments.insert(span.segment);
            }
        }
        for (const auto& [id, index] : scenario.permit_by_movement) {
            scenario.controlled_junction_movements.insert(id);
        }
        for (const auto& projection : scenario.network.projection_segments()) {
            const auto* segment = projection.segment;
            if (segment->location.kind == SegmentLocation::Kind::Movement && path_segments.count(segment->key)) {
                scenario.controlled_junction_movements.insert(segment->location.movement_id);
            }
        }
    }
    add_entry_forks(scenario);
    if (yyjson_val* block = yyjson_obj_get(yyjson_obj_get(yyjson_doc_get_root(scenario.manifest_doc.get()), "closed_loop"), "abreast_turn");
        block && !yyjson_is_null(block)) {
        yyjson_val* value = yyjson_obj_get(block, "clearance_m");
        if (!yyjson_is_num(value) || yyjson_get_num(value) < 0) throw std::runtime_error("closed_loop.abreast_turn.clearance_m must be a length");
        scenario.abreast_clearance_m = yyjson_get_num(value);
        if (yyjson_val* model = yyjson_obj_get(block, "model"); model && !yyjson_is_null(model)) {
            scenario.abreast_turning_yields = yyjson_equals_str(model, "turning-yields-to-straight-v1");
            scenario.abreast_swept = yyjson_equals_str(model, "behind-yields-swept-v1");
            if (!scenario.abreast_turning_yields && !scenario.abreast_swept) throw std::runtime_error("Unknown closed_loop.abreast_turn.model");
        }
    }
    apply_moto_lateral(scenario);  // v10 T1: closed_loop.motorcycle_lateral; derives zones only with static motorcycle demand or mode "on"
    if (scenario.follow_in_junction) {
        for (const auto& request : scenario.requests) scenario.follow_lengths.emplace(request.id, request.profile.length_m);
    }
    return scenario;
}

}  // namespace junction::world
