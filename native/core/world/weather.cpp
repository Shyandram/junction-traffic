#include "world/weather.h"

#include <algorithm>
#include <cmath>

namespace junction::world {

bool WeatherVolume::contains(const Vec3& point) const {
    for (std::size_t i = 0; i < point.size(); ++i) {
        if (point[i] < min[i] || (floor ? point[i] > max[i] : point[i] >= max[i])) return false;
    }
    if (!floor) return true;
    const auto& [a, b, c] = *floor;
    const double bx = b[0] - a[0], by = b[1] - a[1];
    const double cx = c[0] - a[0], cy = c[1] - a[1];
    const double dx = point[0] - a[0], dy = point[1] - a[1];
    const double determinant = bx * cy - by * cx;
    const double u = (cy * dx - cx * dy) / determinant;
    const double v = (bx * dy - by * dx) / determinant;
    const double above = point[2] - a[2] - (b[2] - a[2]) * u - (c[2] - a[2]) * v;
    constexpr double tolerance = 1e-10;
    return u >= -tolerance && v >= -tolerance && u + v <= 1 + tolerance && above >= 0 && above < height;
}

const AmbientWeatherPeriod* Weather::period_at(int64_t tick) const {
    const auto it = std::find_if(periods.begin(), periods.end(),
        [&](const auto& row) { return row.tick <= tick && tick < row.until_tick; });
    return it == periods.end() ? nullptr : &*it;
}

std::pair<double, double> Weather::film_at(int64_t tick) const {
    if (!drying || tick < drying->tick || tick >= drying->until_tick) return {0, 1};
    const double elapsed = -static_cast<double>(tick - drying->tick) / drying->drainage;
    const double drained_time = -drying->drainage * std::expm1(elapsed);
    const double film = std::max(0.0, drying->initial_film * std::exp(elapsed) - drying->evaporation * drained_time);
    const double wet = drying->initial_film > 0 ? film / drying->initial_film : 0;
    return {film, drying->wet_grip * wet + (1 - wet)};
}

DrivingWeather Weather::driving_at(const Vec3& point, int64_t tick) const {
    DrivingWeather result;
    const auto* ambient = period_at(tick);
    const Vec3 eye{point[0], point[1], point[2] + 1.2};
    double extinction = 0;
    bool surface_sheltered = false, eye_sheltered = false;
    for (const auto& volume : volumes) {
        if (tick < volume.tick || tick >= volume.until_tick) continue;
        if (volume.contains(point)) {
            result.grip = std::min(result.grip, volume.grip);
            surface_sheltered |= volume.shelter;
        }
        if (ambient && ambient->extinction > 0 && volume.contains(eye)) {
            extinction += volume.extinction;
            eye_sheltered |= volume.shelter;
        }
    }
    if (!surface_sheltered) {
        if (ambient) result.grip = std::min(result.grip, ambient->grip);
        result.grip = std::min(result.grip, film_at(tick).second);
    }
    // Ambient optical range opts the driver into visibility-dependent motion.
    // A local fog volume can still affect sensors when the driver has no range.
    if (ambient && ambient->extinction > 0) {
        if (!eye_sheltered) extinction += ambient->extinction;
        if (extinction > 0) result.sight = std::log(20.0) / extinction;
    }
    return result;
}

double Weather::extinction_at(const Vec3& point, int64_t tick) const {
    double extinction = 0;
    bool sheltered = false;
    for (const auto& volume : volumes) {
        if (tick < volume.tick || tick >= volume.until_tick || !volume.contains(point)) continue;
        extinction += volume.extinction;
        sheltered |= volume.shelter;
    }
    if (!sheltered) {
        if (const auto* ambient = period_at(tick)) extinction += ambient->extinction;
    }
    return extinction;
}

AmbientWeather Weather::ambient_at(int64_t tick) const {
    const auto* period = period_at(tick);
    AmbientWeather state = period ? period->state : AmbientWeather{};
    if (drying && drying->tick <= tick && tick < drying->until_tick) {
        const auto [film, grip] = film_at(tick);
        state["water_film_mm"] = film;
        state["grip_scale"] = period ? std::min(period->grip, grip) : grip;
    }
    return state;
}

double weather_visibility_limit(double distance, double speed, double braking, double dt) {
    if (!std::isfinite(distance)) return std::numeric_limits<double>::infinity();
    const double no_reaction = std::sqrt(2.0) * std::sqrt(distance) * std::sqrt(braking);
    const double reaction = braking * 1.2;
    const double limit = no_reaction * (no_reaction / (std::hypot(no_reaction, reaction) + reaction));
    return std::max(speed - braking * dt, limit);
}

}  // namespace junction::world
