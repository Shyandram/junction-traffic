#include "components.h"

#include <algorithm>
#include <cmath>
#include <limits>

namespace junction {
namespace {

double ramp(double crush, double start, double end) noexcept {
    if (crush <= start) return 1;
    if (crush >= end) return 0;
    return 1 - (crush - start) / (end - start);
}

double crush_near(const CrushFace& face, double coordinate, double half_width) noexcept {
    double worst = face.at(coordinate);
    for (std::size_t i = 0; i < face.count; ++i) {
        if (std::abs(face.position(i) - coordinate) <= half_width) worst = std::max(worst, face.crush(i));
    }
    return worst;
}

double wheel_crush(const std::array<CrushFace, crush_face_count>& faces, double length, double x, double y) noexcept {
    constexpr double tyre_clearance = 0.4;
    const double side = y == 0 ? 0 : crush_near(faces[y > 0 ? 2 : 3], x, 0.3);
    const double overhang = length / 2 - std::abs(x);
    const double pushed = crush_near(faces[x > 0 ? 0 : 1], y, 0.3) - std::max(0.0, overhang - tyre_clearance);
    return std::max({side, pushed, 0.0});
}

double slow(double value, double deceleration, double seconds) noexcept {
    const double residual = std::abs(value) - deceleration * seconds;
    if (std::isnan(residual)) return residual;
    const double direction = value == 0 ? value : std::copysign(1.0, value);
    return direction * std::max(0.0, residual);
}

double speed_magnitude(double vx, double vy) noexcept {
    if (std::isinf(vx) || std::isinf(vy)) return std::numeric_limits<double>::infinity();
    if (std::isnan(vx) || std::isnan(vy)) return std::numeric_limits<double>::quiet_NaN();
    const double scale = std::max(std::abs(vx), std::abs(vy));
    if (scale == 0) return 0;
    const double x = vx / scale, y = vy / scale;
    return std::sqrt(x * x + y * y) * scale;
}

}  // namespace

void assess_structural_components(const std::array<CrushFace, crush_face_count>& faces,
    const StructuralComponentInput& input, double* output) noexcept {
    const double front = crush_near(faces[0], 0, 0.3);
    const double rear = crush_near(faces[1], 0, 0.3);
    const double lamp = input.width / 2 - 0.3;
    output[0] = ramp(front, 0.02, 0.05);
    output[1] = ramp(crush_near(faces[0], lamp, 0.2), 0.01, 0.03);
    output[2] = ramp(crush_near(faces[1], lamp, 0.2), 0.01, 0.03);
    output[3] = ramp(crush_near(faces[0], -lamp, 0.2), 0.01, 0.03);
    output[4] = ramp(crush_near(faces[1], -lamp, 0.2), 0.01, 0.03);
    if (!input.lean) {
        output[5] = ramp(front, 0.08, 0.15);
        output[6] = ramp(front, 0.20, 0.40);
        output[7] = ramp(rear, 0.30, 0.50);
        for (std::size_t side = 0; side < 2; ++side) {
            output[8 + side * 2] = ramp(crush_near(faces[2 + side], input.length * 0.07, 0.4), 0.05, 0.15);
            output[9 + side * 2] = ramp(crush_near(faces[2 + side], -input.length * 0.13, 0.4), 0.05, 0.15);
        }
    } else {
        std::fill(output + 5, output + structural_part_count, 1.0);
    }

    // Same suspension and detachment thresholds as physics/components.js.
    const double half_track = input.track / 2;
    const std::size_t wheels = input.lean ? 2 : 4;
    for (std::size_t i = 0; i < wheels; ++i) {
        const bool front_wheel = i < wheels / 2;
        const double x = front_wheel ? input.front_axle : -input.rear_axle;
        const double y = input.lean ? 0 : i % 2 == 0 ? half_track : -half_track;
        const double crush = wheel_crush(faces, input.length, x, y);
        double* corner = output + structural_part_count + i * structural_corner_stride;
        corner[0] = crush;
        corner[1] = ramp(crush, 0.08, 0.18);
        corner[2] = crush >= 0.25 ? 1 : 0;
    }
}

void split_detached_wheel(double* state) noexcept {
    const double x = state[0], y = state[1], vx = state[2], vy = state[3], r = state[4];
    const double c = state[5], s = state[6], lx = state[7], ly = state[8];
    const double mass = state[11], radius = state[12] / 2, width = state[13];
    const double ox = lx * c - ly * s, oy = lx * s + ly * c;
    const double wheel_inertia = mass * (3 * (radius * radius) + width * width) / 12;
    const double rest = state[9] - mass, k = mass / rest;
    const double dx = -k * ox, dy = -k * oy;
    const double rest_inertia = state[10] - wheel_inertia - mass * (ox * ox + oy * oy) - rest * (dx * dx + dy * dy);
    state[0] = rest;
    state[1] = rest_inertia;
    state[2] = vx - r * dy;
    state[3] = vy + r * dx;
    state[4] = x + dx;
    state[5] = y + dy;
    state[6] = x + ox;
    state[7] = y + oy;
    state[8] = vx - r * oy;
    state[9] = vy + r * ox;
    state[10] = wheel_inertia;
}

void advance_loose_wheels(double* states, std::size_t count, double seconds, double gravity) noexcept {
    // Same road-resistance and rest thresholds as physics/world.js.
    constexpr double rolling_coefficient = 0.03;
    constexpr double maximum_sliding_coefficient = 0.6;
    constexpr double yaw_deceleration = 4;
    constexpr double rest_threshold = 0.05;
    for (std::size_t i = 0; i < count; ++i) {
        double* row = states + i * loose_wheel_stride;
        const double c = row[3], s = row[4];
        const double sliding = std::isnan(row[5]) ? row[5] : std::min(maximum_sliding_coefficient, row[5]);
        const double along = slow(row[0] * c + row[1] * s, rolling_coefficient * gravity, seconds);
        const double across = slow(-row[0] * s + row[1] * c, sliding * gravity, seconds);
        const double vx = along * c - across * s, vy = along * s + across * c;
        const double r = slow(row[2], yaw_deceleration, seconds);
        const bool moving = speed_magnitude(vx, vy) > rest_threshold || std::abs(r) > rest_threshold;
        row[0] = moving ? vx : 0;
        row[1] = moving ? vy : 0;
        row[2] = moving ? r : 0;
    }
}

}  // namespace junction
