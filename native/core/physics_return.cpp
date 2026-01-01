#include "physics_return.h"

#include <algorithm>
#include <cmath>
#include <limits>

namespace junction {
namespace {

enum SpanField { X, Y, Z, Dx, Dy, Dz, PartOffset, Offset, End, Yaw, Pitch };
enum FootprintField { CenterX, CenterY, ForwardX, ForwardY, HalfLength, HalfWidth, Radius, Base, Top };

double footprint_extent(const double* body, double nx, double ny) noexcept {
    return body[HalfLength] * std::abs(nx * body[ForwardX] + ny * body[ForwardY]) +
        body[HalfWidth] * std::abs(ny * body[ForwardX] - nx * body[ForwardY]);
}

double norm(double x, double y, double z = 0) noexcept {
    if (std::isinf(x) || std::isinf(y) || std::isinf(z)) return std::numeric_limits<double>::infinity();
    if (std::isnan(x) || std::isnan(y) || std::isnan(z)) return std::numeric_limits<double>::quiet_NaN();
    const double scale = std::max({std::abs(x), std::abs(y), std::abs(z)});
    if (scale == 0) return scale;
    x /= scale;
    y /= scale;
    z /= scale;
    return std::sqrt(x * x + y * y + z * z) * scale;
}

}  // namespace

void project_return_stations(const double* spans, std::size_t span_count, const double* points,
    std::size_t point_count, double* output) noexcept {
    for (std::size_t i = 0; i < point_count; ++i) {
        const double* point = points + i * return_point_stride;
        double* result = output + i * return_station_stride;
        result[0] = std::numeric_limits<double>::quiet_NaN();
        result[1] = std::numeric_limits<double>::infinity();
        result[2] = 0;
        result[3] = 0;
        for (std::size_t j = 0; j < span_count; ++j) {
            const double* span = spans + j * return_span_stride;
            const double dx = point[0] - span[X], dy = point[1] - span[Y];
            const double along = std::max(0.0, std::min(span[End] - span[Offset], dx * span[Dx] + dy * span[Dy]));
            const double ex = dx - span[Dx] * along, ey = dy - span[Dy] * along;
            const double distance = norm(ex, ey);
            if (j != 0 && !(distance < result[1])) continue;
            result[0] = span[PartOffset] + span[Offset] + along;
            result[1] = distance;
            result[2] = -ex * span[Dy] + ey * span[Dx];
            result[3] = span[Yaw];
        }
    }
}

ReturnFit check_return_geometry(const double* spans, std::size_t span_count, const double* fit) noexcept {
    const double station = fit[0], half_length = fit[2] / 2;
    if (!span_count || !(station - half_length >= 0 && station + half_length < fit[1])) return ReturnFit::outside;

    std::size_t low = 0, high = span_count - 1;
    while (low < high) {
        const std::size_t middle = low + (high - low) / 2;
        const double* span = spans + middle * return_span_stride;
        if (station - span[PartOffset] < span[End]) high = middle;
        else low = middle + 1;
    }
    const double* span = spans + low * return_span_stride;
    const double local = (station - span[PartOffset]) - span[Offset];
    const double position = norm(span[X] + span[Dx] * local - fit[3], span[Y] + span[Dy] * local - fit[4],
        span[Z] + span[Dz] * local - fit[5]);
    const double angle = span[Yaw] - fit[6];
    const double yaw = std::abs(std::atan2(std::sin(angle), std::cos(angle)));
    const double pitch = std::abs(span[Pitch] - fit[7]), roll = std::abs(fit[8]);
    const double speed = norm(fit[9], fit[10], fit[11]), yaw_rate = std::abs(fit[12]);
    // Keep inclusive decisions at the exact boundary in JS, where hypot and angle rounding can vary by an ULP.
    constexpr double threshold_margin = 1e-12;
    if (std::abs(position - fit[13]) <= threshold_margin || std::abs(yaw - fit[14]) <= threshold_margin ||
        std::abs(speed - fit[15]) <= threshold_margin) return ReturnFit::check_reference;

    return position <= fit[13] && yaw <= fit[14] && pitch <= fit[14] && roll <= fit[14] &&
        speed <= fit[15] && yaw_rate <= fit[15] ? ReturnFit::aligned : ReturnFit::unaligned;
}

std::size_t find_physics_overlap(const double* placement, const double* obstacles, std::size_t count) noexcept {
    constexpr double overlap_tolerance = 1e-8;
    for (std::size_t index = 0; index < count; ++index) {
        const double* other = obstacles + index * return_footprint_stride;
        if (!(placement[Base] < other[Top] && placement[Top] > other[Base])) continue;
        const double dx = other[CenterX] - placement[CenterX];
        const double dy = other[CenterY] - placement[CenterY];
        const double radius = placement[Radius] + other[Radius];
        if (dx * dx + dy * dy >= radius * radius) continue;

        const auto overlaps = [&](double nx, double ny) noexcept {
            return std::abs(dx * nx + dy * ny) <
                footprint_extent(placement, nx, ny) + footprint_extent(other, nx, ny) - overlap_tolerance;
        };
        if (overlaps(placement[ForwardX], placement[ForwardY]) && overlaps(-placement[ForwardY], placement[ForwardX]) &&
            overlaps(other[ForwardX], other[ForwardY]) && overlaps(-other[ForwardY], other[ForwardX])) return index;
    }
    return count;
}

}  // namespace junction
