#include "wreck_clearance.h"

#include "../engine_streams.h"
#include "normal.h"

#include <yyjson.h>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <stdexcept>

namespace junction::world::behaviour {
namespace {

[[noreturn]] void fail(const std::string& what) { throw std::runtime_error("closed_loop.wreck_clearance: " + what); }

// An object with exactly these keys.
void expect_keys(yyjson_val* object, std::initializer_list<const char*> keys) {
    if (!yyjson_is_obj(object) || yyjson_obj_size(object) != keys.size()) fail("unexpected or missing key");
    for (const char* key : keys) if (!yyjson_obj_get(object, key)) fail(std::string("missing ") + key);
}

double number(yyjson_val* object, const char* key, bool positive) {
    auto* value = yyjson_obj_get(object, key);
    const double n = yyjson_is_num(value) ? yyjson_get_num(value) : -1;
    if (!std::isfinite(n) || n < 0 || (positive && n == 0)) fail(std::string(key) + (positive ? " must be above 0" : " must be 0 or more"));
    return n;
}

}  // namespace

WreckClearanceConfig parse_wreck_clearance(yyjson_val* block) {
    expect_keys(block, {"version", "seed", "provenance", "heavy_add_s", "by_class"});
    if (!yyjson_equals_str(yyjson_obj_get(block, "version"), "v1")) fail("version must be v1");
    auto* seed = yyjson_obj_get(block, "seed");
    if (!yyjson_is_int(seed)) fail("seed must be an integer");
    if (!yyjson_is_str(yyjson_obj_get(block, "provenance"))) fail("provenance must be a string");
    WreckClearanceConfig config;
    config.seed = yyjson_get_sint(seed);
    config.heavy_add_s = number(block, "heavy_add_s", false);
    auto* classes = yyjson_obj_get(block, "by_class");
    expect_keys(classes, {"no_injury", "injury", "person_down"});
    const char* names[]{"no_injury", "injury", "person_down"};
    for (std::size_t i = 0; i < 3; ++i) {
        auto* row = yyjson_obj_get(classes, names[i]);
        expect_keys(row, {"median_s", "sigma"});
        config.by_class[i] = {number(row, "median_s", true), number(row, "sigma", false)};
    }
    return config;
}

const char* wreck_class(const WreckRecord& record) { return record.person_down ? "person_down" : record.injury ? "injury" : "no_injury"; }

std::int64_t wreck_due_tick(const WreckClearanceConfig& config, const WreckRecord& record, double step_s) {
    if (record.first_stop < 0) return -1;
    const auto& time = config.by_class[record.person_down ? 2 : record.injury ? 1 : 0];
    const double u = engine_uniform(config.seed, "engine.world.wreck_clearance", record.founder);
    const double seconds = time.median_s * std::exp(time.sigma * ppnd16(u)) + (record.heavy ? config.heavy_add_s : 0);
    return std::max(record.not_before, record.first_stop + static_cast<std::int64_t>(std::ceil(std::min(seconds, 1e9) / step_s)));
}

void merge_wrecks(const WreckClearanceConfig& config, WreckRecord& into, const WreckRecord& from, double step_s) {
    into.not_before = std::max({into.not_before, wreck_due_tick(config, into, step_s), wreck_due_tick(config, from, step_s), from.not_before});
    if (from.first_stop >= 0 && (into.first_stop < 0 || from.first_stop < into.first_stop)) into.first_stop = from.first_stop;
    if (into.founder.empty()) into.founder = from.founder;
    into.injury |= from.injury;
    into.person_down |= from.person_down;
    into.heavy |= from.heavy;
}

}  // namespace junction::world::behaviour
