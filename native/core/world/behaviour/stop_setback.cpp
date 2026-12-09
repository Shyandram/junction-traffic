#include "world/behaviour/stop_setback.h"

#include "world/engine_streams.h"

#include "yyjson.h"

#include <algorithm>
#include <cmath>
#include <stdexcept>

namespace junction::world::behaviour {
namespace {

constexpr const char* kSalt = "signal_stop_setback";
constexpr const char* kPurpose = "engine.corridor.signal_stop_setback";

bool finite_nonnegative(yyjson_val* v) { return v && yyjson_is_num(v) && std::isfinite(yyjson_get_num(v)) && yyjson_get_num(v) >= 0; }

std::string key_text(yyjson_val* key) { return std::string(yyjson_get_str(key), yyjson_get_len(key)); }

}  // namespace

std::shared_ptr<const SignalStop> SignalStop::parse(yyjson_val* value, const std::function<bool(const std::string&)>& known_type) {
    if (!yyjson_is_obj(value)) throw std::runtime_error("closed_loop.behaviour.signal_stop must be an object");
    auto out = std::make_shared<SignalStop>();
    std::size_t idx = 0, max = 0;
    yyjson_val* key = nullptr;
    yyjson_val* member = nullptr;
    yyjson_obj_foreach(value, idx, max, key, member) {
        const auto name = key_text(key);
        if (name != "setback_m" && name != "offset_m") throw std::runtime_error("closed_loop.behaviour.signal_stop: unknown field \"" + name + "\"");
    }
    yyjson_val* offset = yyjson_obj_get(value, "offset_m");
    yyjson_val* setback = yyjson_obj_get(value, "setback_m");
    if (!offset && !setback) throw std::runtime_error("closed_loop.behaviour.signal_stop needs setback_m or offset_m");
    if (offset) {
        // corridor-stop-setback.mjs compileSignalSetback: a non-empty record of finite non-negative distances, each of a known type.
        if (!yyjson_is_obj(offset) || yyjson_obj_size(offset) == 0) throw std::runtime_error("Invalid signal stop offset: expected { vehicle type: metres }");
        yyjson_obj_foreach(offset, idx, max, key, member) {
            const auto type = key_text(key);
            if (!known_type(type)) throw std::runtime_error("Signal stop offset: unknown vehicle type " + type);
            if (!finite_nonnegative(member)) throw std::runtime_error("Signal stop offset for " + type + " must be a finite nonnegative distance");
            out->offset_[type] = yyjson_get_num(member);
        }
        out->has_offset_ = true;
    }
    if (setback) {
        if (!yyjson_is_obj(setback)) {
            if (!finite_nonnegative(setback)) throw std::runtime_error("Signal stop setback must be a finite nonnegative distance");
            out->has_scalar_ = true;
            out->scalar_ = yyjson_get_num(setback);
        } else {
            if (yyjson_obj_size(setback) != 3 || !yyjson_obj_get(setback, "model") || !yyjson_obj_get(setback, "seed") || !yyjson_obj_get(setback, "by_type_m")) {
                throw std::runtime_error("Invalid signal stop setback distribution: expected { model: \"empirical-quantile-v1\", seed: integer, by_type_m }");
            }
            yyjson_val* model = yyjson_obj_get(setback, "model");
            yyjson_val* seed = yyjson_obj_get(setback, "seed");
            yyjson_val* by_type = yyjson_obj_get(setback, "by_type_m");
            const double seed_value = yyjson_is_num(seed) ? yyjson_get_num(seed) : 0;
            if (!yyjson_is_str(model) || key_text(model) != "empirical-quantile-v1" || !yyjson_is_num(seed) || std::trunc(seed_value) != seed_value ||
                std::fabs(seed_value) > 9007199254740991.0 || !yyjson_is_obj(by_type) || yyjson_obj_size(by_type) == 0) {
                throw std::runtime_error("Invalid signal stop setback distribution: expected { model: \"empirical-quantile-v1\", seed: integer, by_type_m }");
            }
            out->seed_ = static_cast<std::int64_t>(seed_value);
            const bool signed_ok = out->has_offset_;
            yyjson_obj_foreach(by_type, idx, max, key, member) {
                const auto type = key_text(key);
                if (!known_type(type)) throw std::runtime_error("Signal stop setback: unknown vehicle type " + type);
                if (!yyjson_is_arr(member) || yyjson_arr_size(member) == 0) throw std::runtime_error("Signal stop setback sample for " + type + " must be a non-empty array");
                std::vector<double> values;
                std::size_t i = 0, n = 0;
                yyjson_val* item = nullptr;
                yyjson_arr_foreach(member, i, n, item) {
                    if (!yyjson_is_num(item) || !std::isfinite(yyjson_get_num(item)) || (!signed_ok && yyjson_get_num(item) < 0)) {
                        throw std::runtime_error(signed_ok ? "Signal stop setback residual sample for " + type + " must hold finite distances"
                                                           : "Signal stop setback sample for " + type + " must hold finite nonnegative distances (a signed residual needs signal_stop_offset_m)");
                    }
                    values.push_back(yyjson_get_num(item));
                }
                if (!std::is_sorted(values.begin(), values.end())) throw std::runtime_error("Signal stop setback sample for " + type + " must be sorted ascending");
                out->by_type_[type] = std::move(values);
            }
            out->has_model_ = true;
        }
    }
    return out;
}

double SignalStop::setback(std::string_view id, std::string_view type, bool legacy_draws) const {
    double base = 0;
    if (has_scalar_) {
        base = scalar_;
    } else if (has_model_) {
        const auto sample = by_type_.find(std::string(type));
        if (sample == by_type_.end()) throw std::runtime_error("Signal stop setback: no signal stop setback sample for " + std::string(type));
        const auto& values = sample->second;
        const double u = legacy_draws ? legacy_trait_uniform(seed_, id, kSalt) : engine_uniform(seed_, kPurpose, id, {});
        const double at = u * static_cast<double>(values.size() - 1);
        const std::size_t i = static_cast<std::size_t>(std::floor(at));
        base = i + 1 < values.size() ? values[i] + (at - static_cast<double>(i)) * (values[i + 1] - values[i]) : values[i];
    }
    if (!has_offset_) return base;
    const auto line = offset_.find(std::string(type));
    if (line == offset_.end()) throw std::runtime_error("Signal stop offset: no signal stop offset for " + std::string(type));
    return std::max(0.0, line->second + base);
}

double comfort_gated_setback(double drawn, double seen, double speed, double comfort_decel_mps2) {
    const double brake = speed * speed / (2 * comfort_decel_mps2);
    return seen >= brake ? std::max(0.0, std::min(drawn, seen - brake)) : drawn;
}

}  // namespace junction::world::behaviour
