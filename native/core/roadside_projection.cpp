#include "roadside_projection.h"

#include <algorithm>
#include <array>
#include <cmath>

namespace junction {
namespace {

constexpr double epsilon = 1e-8;

struct Span {
    double x, y, z, dx, dy, dz, planar, offset, end;
};

struct Segment {
    std::size_t start, count;
    double length, half_width, height, corner_extension;
    bool curved;
};

struct Box {
    double x, y, ux, uy, half_length, half_width, base, top;
};

struct Range { double from, until; };

bool clip(Range& range, double origin, double rate, double min, double max) noexcept {
    if (rate == 0) return origin > min + epsilon && origin < max - epsilon;
    const double first = (min - origin) / rate;
    const double last = (max - origin) / rate;
    if (std::isnan(first) || std::isnan(last)) return false;
    range.from = std::max(range.from, std::min(first, last));
    range.until = std::min(range.until, std::max(first, last));
    return range.until > range.from + epsilon;
}

bool project_box(const Span& span, const Segment& road, const Box& box, RoadsideProjection& projection) noexcept {
    if (span.planar <= epsilon) return false;
    // Mitred curve spans cover the wedge that a butt-ended span leaves at an internal join.
    const double extension = road.curved ? road.corner_extension / span.planar : 0;
    Range range{span.offset > 0 ? -extension : 0,
        span.end - span.offset + (span.end < road.length ? extension : 0)};
    const double grade_allowance = extension * 0.3;
    if (!clip(range, span.z, span.dz, box.base - road.height - grade_allowance, box.top + grade_allowance)) return false;

    const double u = span.dx / span.planar, v = span.dy / span.planar;
    const double across = (box.y - span.y) * u - (box.x - span.x) * v;
    const double alignment = std::abs(u * box.ux + v * box.uy);
    const double skew = std::abs(u * box.uy - v * box.ux);
    const double lateral_radius = box.half_width * alignment + box.half_length * skew;
    const double min_lateral = across - lateral_radius, max_lateral = across + lateral_radius;
    if (min_lateral >= road.half_width - epsilon || max_lateral <= -road.half_width + epsilon) return false;

    // Intersect the moving lane cross section with all separating axes of the oriented rectangle.
    for (const auto& axis : std::array<std::array<double, 2>, 3>{{{u, v}, {box.ux, box.uy}, {-box.uy, box.ux}}}) {
        const double nx = axis[0], ny = axis[1];
        const double radius = box.half_length * std::abs(nx * box.ux + ny * box.uy) +
            box.half_width * std::abs(ny * box.ux - nx * box.uy) + road.half_width * std::abs(ny * u - nx * v);
        if (!clip(range, (span.x - box.x) * nx + (span.y - box.y) * ny, span.dx * nx + span.dy * ny, -radius, radius)) {
            return false;
        }
    }

    projection.from = span.offset + range.from;
    projection.until = span.offset + range.until;
    projection.min_lateral = min_lateral;
    projection.max_lateral = max_lateral;
    return true;
}

}  // namespace

std::vector<RoadsideProjection> project_roadside_occupancy(const double* spans, const double* segments,
    std::size_t segment_count, const double* boxes, std::size_t box_count) {
    std::vector<RoadsideProjection> results;
    for (std::size_t i = 0; i < segment_count; ++i) {
        const double* road = segments + i * roadside_segment_stride;
        const Segment segment{static_cast<std::size_t>(road[0]), static_cast<std::size_t>(road[1]),
            road[2], road[3], road[4], road[5], road[6] != 0};
        for (std::size_t j = 0; j < box_count; ++j) {
            const double* row = boxes + j * roadside_box_stride;
            const Box box{row[0], row[1], row[2], row[3], row[4], row[5], row[6], row[7]};
            for (std::size_t k = 0; k < segment.count; ++k) {
                const double* shape = spans + (segment.start + k) * roadside_span_stride;
                const Span span{shape[0], shape[1], shape[2], shape[3], shape[4], shape[5], shape[6], shape[7], shape[8]};
                RoadsideProjection result{i, j, 0, 0, 0, 0};
                if (!project_box(span, segment, box, result)) continue;
                results.push_back(result);
                // JS remaps curved hits to the same station axis used by the moving envelopes.
                if (segment.curved) break;
            }
        }
    }
    return results;
}

}  // namespace junction
