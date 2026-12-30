#include "trailer_roll.h"

#include <algorithm>
#include <cmath>

namespace junction {
namespace {

std::optional<TrailerStaticTilt> tilt_wheel_loads(double lean, double normal_load, double track,
    double moment) noexcept {
    if (!std::isfinite(moment)) return std::nullopt;
    const double transfer = std::clamp(moment / track, -normal_load / 2, normal_load / 2);
    const double left = normal_load / 2 - transfer;
    return TrailerStaticTilt{lean, {left, normal_load - left}, std::abs(moment) >= normal_load * track / 2};
}

struct TiltEquilibrium {
    const StaticTiltSupport& support;
    double gravity_arm, axis_moment, normal_load, bank;

    bool stable() const noexcept {
        const double half_pi = std::acos(0.0);
        return support.weight > 0 && support.track > 0 && support.axis_height > 0 && support.center_of_mass_height > 0 &&
            support.stiffness > std::abs(gravity_arm) && support.maximum_angle > 0 && support.maximum_angle < half_pi &&
            std::isfinite(axis_moment) && std::isfinite(normal_load * support.track) &&
            std::isfinite(support.stiffness * support.maximum_angle);
    }

    double lean(double hitch_moment) const noexcept {
        const auto residual = [&](double angle) {
            return support.stiffness * angle - gravity_arm * std::sin(bank + angle) - hitch_moment;
        };
        double low = -support.maximum_angle, high = support.maximum_angle;
        if (residual(low) >= 0) return low;
        if (residual(high) <= 0) return high;
        for (int i = 0; i < 48; ++i) {
            const double mid = (low + high) / 2;
            if (residual(mid) < 0) low = mid;
            else high = mid;
        }
        return (low + high) / 2;
    }

    std::optional<TrailerStaticTilt> loads(double angle, double hitch_moment) const noexcept {
        return tilt_wheel_loads(angle, normal_load, support.track,
            axis_moment + gravity_arm * std::sin(bank + angle) + hitch_moment);
    }
};

}  // namespace

std::optional<TrailerStaticTilt> trailer_static_tilt(const TrailerRollSpec& spec, double axle_weight,
    double table_angle) noexcept {
    const double half_pi = std::acos(0.0);
    if (!(spec.center_of_mass_height && *spec.center_of_mass_height > 0 && spec.axis_height > 0 &&
        spec.track > 0 && spec.stiffness > 0 && spec.maximum_angle > 0 && spec.maximum_angle < half_pi &&
        axle_weight > 0 && std::abs(table_angle) < half_pi)) return std::nullopt;
    const double offset = *spec.center_of_mass_height - spec.axis_height;
    const double gravity_moment = axle_weight * offset;
    const double center_moment = axle_weight * spec.axis_height;
    const double normal_load = axle_weight * std::cos(table_angle);
    const double support_limit = normal_load * spec.track / 2;
    if (!std::isfinite(gravity_moment) || !std::isfinite(center_moment) || !std::isfinite(support_limit) ||
        !std::isfinite(spec.stiffness * spec.maximum_angle)) return std::nullopt;

    const double bank = std::abs(table_angle), side = std::copysign(1.0, table_angle);
    double lean = 0;
    if (bank > 0 && gravity_moment != 0) {
        // With the center above the roll axis, gravity increases the downhill lean.
        // Below the axis it brings the center back toward the vertical instead.
        double low = gravity_moment < 0 ? -std::min(bank, spec.maximum_angle) : 0;
        double high = gravity_moment > 0 ? spec.maximum_angle : 0;
        const auto residual = [&](double candidate) {
            return spec.stiffness * candidate - gravity_moment * std::sin(bank + candidate);
        };
        if (residual(low) >= 0) lean = low;
        else if (residual(high) <= 0) lean = high;
        else {
            for (int i = 0; i < 48; ++i) {
                const double mid = (low + high) / 2;
                if (residual(mid) < 0) low = mid;
                else high = mid;
            }
            lean = (low + high) / 2;
        }
    } else if (bank == 0 && gravity_moment > spec.stiffness) {
        return std::nullopt;  // The level upright equilibrium is unstable and neither side is selected.
    }

    // Resolve weight about the midpoint of the wheel contacts. At a suspension
    // stop the roll restraint also contributes, so use the full gravitational lever.
    const double moment = side * (center_moment * std::sin(bank) + gravity_moment * std::sin(bank + lean));
    return tilt_wheel_loads(side * lean, normal_load, spec.track, moment);
}

std::optional<ArticulatedStaticTilt> articulated_static_tilt(const StaticTiltSupport& tractor,
    const StaticTiltSupport& trailer, double hitch_stiffness, double table_angle, double hitch_free_angle) noexcept {
    const double half_pi = std::acos(0.0);
    if (!(std::abs(table_angle) < half_pi && hitch_stiffness >= 0 && std::isfinite(hitch_stiffness) &&
        hitch_free_angle >= 0 && hitch_free_angle < half_pi)) {
        return std::nullopt;
    }
    const double sine = std::sin(table_angle), cosine = std::cos(table_angle);
    const auto equilibrium = [&](const StaticTiltSupport& spec) {
        return TiltEquilibrium{spec, spec.weight * (spec.center_of_mass_height - spec.axis_height),
            (spec.weight * spec.axis_height) * sine, spec.weight * cosine, table_angle};
    };
    const auto truck = equilibrium(tractor), semi = equilibrium(trailer);
    if (!truck.stable() || !semi.stable()) return std::nullopt;

    double hitch_moment = 0;
    const double unloaded_twist = hitch_free_angle > 0 ? semi.lean(0) - truck.lean(0) : 0;
    if (hitch_stiffness > 0 && table_angle != 0 && (hitch_free_angle == 0 || std::abs(unloaded_twist) > hitch_free_angle)) {
        // Positive hitch torque increases tractor lean and decreases trailer lean.
        // The relative lean decreases monotonically as this torque increases.
        const double gravity_bound = std::max(std::abs(truck.gravity_arm), std::abs(semi.gravity_arm));
        const double travel_bound = hitch_stiffness * (tractor.maximum_angle + trailer.maximum_angle);
        const double bound = std::min(gravity_bound, travel_bound);
        double low = -bound, high = bound;
        const double clearance = std::copysign(hitch_free_angle, unloaded_twist);
        if (clearance > 0) low = 0;
        if (clearance < 0) high = 0;
        for (int i = 0; i < 55; ++i) {
            const double mid = low / 2 + high / 2;
            if (mid / hitch_stiffness + clearance < semi.lean(-mid) - truck.lean(mid)) low = mid;
            else high = mid;
        }
        hitch_moment = low / 2 + high / 2;
    }
    const double truck_lean = table_angle == 0 ? 0 : truck.lean(hitch_moment);
    const double semi_lean = table_angle == 0 ? 0 : semi.lean(-hitch_moment);
    const auto truck_loads = truck.loads(truck_lean, hitch_moment);
    const auto semi_loads = semi.loads(semi_lean, -hitch_moment);
    if (!truck_loads || !semi_loads) return std::nullopt;
    return ArticulatedStaticTilt{*truck_loads, *semi_loads, hitch_moment};
}

}  // namespace junction
