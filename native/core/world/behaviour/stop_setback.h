#pragma once

#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

struct yyjson_val;

namespace junction::world::behaviour {

// v0.9 T11 (D28): the stop-line setback of a vehicle held by a red or yellow signal, a port of research/corridor-stop-setback.mjs (C-13) and of the
// comfort gate of research/corridor-world.mjs signalSetbackGate (C-14). It rides in the scenario manifest as closed_loop.behaviour.signal_stop:
//
//   { "setback_m": <finite number >= 0> | { "model": "empirical-quantile-v1", "seed": <integer>, "by_type_m": { "<type>": [ascending samples] } },
//     "offset_m": { "<type>": <finite number >= 0> } }          (both members optional; at least one)
//
// - setback_m a number: that distance for every vehicle (S1). A distribution: per vehicle class a sorted, finite sample; a vehicle's setback is the
//   linear interpolation of its class sample at u * (n - 1) (S2). u is the pre-g27 trait draw of salt "signal_stop_setback" under legacy draw keys,
//   else engine_uniform(seed, "engine.corridor.signal_stop_setback", id) (the purpose T2 registered). Only the vehicle id decides u.
// - offset_m (S3): the site's per-class stop-position offset, geometry rather than a trait. The setback is then max(0, offset + value); the sample may
//   be negative (a vehicle that stopped past the offset line) and only the total is clamped. Without offset_m the sample must be non-negative.
// Not ported, on purpose: the pre-g27 numeric setback has no second draw to port; the overshoot component of D28 (stopping past the line) is not here.
class SignalStop {
public:
    // `known_type` tells whether a vehicle type has a profile (the JS `profiles.has`). Throws std::runtime_error on an invalid block.
    static std::shared_ptr<const SignalStop> parse(yyjson_val* value, const std::function<bool(const std::string&)>& known_type);

    // The total setback in metres (>= 0) of vehicle `id` of class `type`. Pure: a function of the five hash fields only, never of call order.
    double setback(std::string_view id, std::string_view type, bool legacy_draws) const;

private:
    bool has_scalar_ = false;
    double scalar_ = 0;
    bool has_model_ = false;
    std::int64_t seed_ = 0;
    std::map<std::string, std::vector<double>> by_type_;
    bool has_offset_ = false;
    std::map<std::string, double> offset_;
};

// C-14 (SUMO 1.28.0 MSVehicle::planMoveInternal, laneStopOffset = min(offset, seen - brakeDist)): a vehicle that can stop comfortably before the line
// (seen >= v^2 / (2 b), b the comfortable deceleration) honours its drawn setback only as far as that comfortable stop, min(drawn, seen - brake),
// floored at 0; one that cannot keeps the drawn setback. `seen` is the front's distance to the stop line.
double comfort_gated_setback(double drawn, double seen, double speed, double comfort_decel_mps2);

}  // namespace junction::world::behaviour
