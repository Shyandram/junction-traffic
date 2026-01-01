#include "sweep.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <vector>

namespace junction {
namespace {

constexpr double epsilon = 1e-9;
constexpr double crush_band_seconds = 0.03;
constexpr double maximum_band = 0.6;
constexpr double infinity = std::numeric_limits<double>::infinity();

double dot(PlaneVector first, PlaneVector second) noexcept {
    return first.x * second.x + first.y * second.y;
}

PlaneVector difference(PlaneVector first, PlaneVector second) noexcept {
    return {first.x - second.x, first.y - second.y};
}

struct Range {
    double low = infinity;
    double high = -infinity;

    void include(double value) noexcept {
        if (value < low) low = value;
        if (value > high) high = value;
    }
};

struct Frame {
    PlaneVector center{};
    double size = 0;
    std::vector<PlaneVector> vertices;
    std::vector<PlaneVector> axes;
};

struct AxisGap {
    double gap = -infinity;
    PlaneVector normal{1.0, 0.0};
};

SweepBody advance(SweepBody body, double time) noexcept {
    if (time != 0.0) {
        body.x += body.vx * time;
        body.y += body.vy * time;
        body.z += body.vz * time;
        body.yaw += body.yaw_rate * time;
    }
    return body;
}

double vertical_overlap(const SweepBody& first, const SweepBody& second) noexcept {
    return std::min(first.z + first.height, second.z + second.height) - std::max(first.z, second.z);
}

void update_frame(const SweepBody& body, Frame& frame) {
    const double c = std::cos(body.yaw);
    const double s = std::sin(body.yaw);
    frame.center = {body.x, body.y};
    frame.vertices.clear();
    frame.axes.clear();
    if (body.vertex_count == 0) {
        const double hx = body.length / 2.0;
        const double hy = body.width / 2.0;
        const double ax = hx * c, ay = hx * s, bx = -hy * s, by = hy * c;
        frame.vertices = {{body.x + ax - bx, body.y + ay - by}, {body.x + ax + bx, body.y + ay + by},
            {body.x - ax + bx, body.y - ay + by}, {body.x - ax - bx, body.y - ay - by}};
        frame.axes = {{c, s}, {-s, c}};
        return;
    }

    PlaneVector total{};
    for (std::size_t index = 0; index < body.vertex_count; ++index) {
        const double lx = body.outline[2 * index], ly = body.outline[2 * index + 1];
        const PlaneVector point{body.x + lx * c - ly * s, body.y + lx * s + ly * c};
        frame.vertices.push_back(point);
        total.x += point.x;
        total.y += point.y;
    }
    if (body.use_outline_centroid) {
        const double count = static_cast<double>(frame.vertices.size());
        frame.center = {total.x / count, total.y / count};
    }
    for (std::size_t index = 0; index < frame.vertices.size(); ++index) {
        const auto edge = difference(frame.vertices[(index + 1) % frame.vertices.size()], frame.vertices[index]);
        const double length = std::hypot(edge.x, edge.y);
        if (length < epsilon) continue;
        const PlaneVector axis{edge.y / length, -edge.x / length};
        if (std::none_of(frame.axes.begin(), frame.axes.end(), [axis](PlaneVector existing) {
            return std::abs(dot(existing, axis)) > 1.0 - 1e-12;
        })) {
            frame.axes.push_back(axis);
        }
    }
}

Range project(const Frame& frame, PlaneVector axis) noexcept {
    Range out;
    for (const auto vertex : frame.vertices) out.include(dot(vertex, axis));
    return out;
}

AxisGap axis_gap(const Frame& first, const Frame& second, PlaneVector axis) noexcept {
    const auto normal = dot(difference(second.center, first.center), axis) < 0.0 ? PlaneVector{-axis.x, -axis.y} : axis;
    return {project(second, normal).low - project(first, normal).high, normal};
}

AxisGap gap(const Frame& first, const Frame& second) noexcept {
    AxisGap worst;
    for (const auto* frame : {&first, &second}) {
        for (const auto axis : frame->axes) {
            const auto candidate = axis_gap(first, second, axis);
            if (candidate.gap > worst.gap) worst = candidate;
        }
    }
    return worst;
}

Range support_span(const Frame& frame, PlaneVector normal, PlaneVector tangent, double side, double band = 0.0) noexcept {
    const PlaneVector direction{normal.x * side, normal.y * side};
    const double extreme = project(frame, direction).high;
    const double threshold = std::max(1e-6 * frame.size, band);
    Range out;
    for (const auto vertex : frame.vertices) {
        if (extreme - dot(vertex, direction) <= threshold) out.include(dot(vertex, tangent));
    }
    return out;
}

PlaneVector point_velocity(const SweepBody& body, PlaneVector point) noexcept {
    const double rx = point.x - body.x;
    const double ry = point.y - body.y;
    return {body.vx - body.yaw_rate * ry, body.vy + body.yaw_rate * rx};
}

bool supports_separating(const SweepBody& a, const SweepBody& b, const Frame& first, const Frame& second, PlaneVector normal) noexcept {
    const PlaneVector tangent{-normal.y, normal.x};
    const auto first_span = support_span(first, normal, tangent, 1.0);
    const auto second_span = support_span(second, normal, tangent, -1.0);
    const auto speed = [normal, tangent](const SweepBody& body, double along) {
        return body.vx * normal.x + body.vy * normal.y -
            body.yaw_rate * (along - dot({body.x, body.y}, tangent));
    };
    return std::min(speed(b, second_span.low), speed(b, second_span.high)) -
        std::max(speed(a, first_span.low), speed(a, first_span.high)) > epsilon;
}

bool opening_axis(const SweepBody& a, const SweepBody& b, const Frame& first, const Frame& second) noexcept {
    for (const auto* frame : {&first, &second}) {
        for (const auto axis : frame->axes) {
            const auto candidate = axis_gap(first, second, axis);
            if (candidate.gap >= -1e-4 && supports_separating(a, b, first, second, candidate.normal)) return true;
        }
    }
    return false;
}

bool closing_contact(const SweepBody& a, const SweepBody& b, const Frame& first, const Frame& second,
    PlaneVector normal, double band, PlaneVector& point, double& width) noexcept {
    const PlaneVector tangent{-normal.y, normal.x};
    const double plane = (project(first, normal).high + project(second, normal).low) / 2.0;
    const auto first_span = support_span(first, normal, tangent, 1.0, band);
    const auto second_span = support_span(second, normal, tangent, -1.0, band);
    double low = std::max(first_span.low, second_span.low);
    double high = std::min(first_span.high, second_span.high);
    const bool overlapping = low <= high;
    if (!overlapping) low = high = (low + high) / 2.0;
    width = std::max(0.0, high - low);

    const auto closes_at = [&](double along) {
        const PlaneVector candidate{plane * normal.x + along * tangent.x, plane * normal.y + along * tangent.y};
        if (!(dot(difference(point_velocity(b, candidate), point_velocity(a, candidate)), normal) < -epsilon)) return false;
        point = candidate;
        return true;
    };
    return closes_at((low + high) / 2.0) || (overlapping && (closes_at(low) || closes_at(high)));
}

}  // namespace

bool sweep_convex(const SweepBody& a, const SweepBody& b, double horizon, double tolerance, SweepResult& result) {
    Frame first, second;
    first.size = std::hypot(a.length, a.width);
    second.size = std::hypot(b.length, b.width);
    const PlaneVector relative{b.vx - a.vx, b.vy - a.vy};
    const double bound = std::hypot(relative.x, relative.y) + std::abs(a.yaw_rate) * (first.size / 2.0) +
        std::abs(b.yaw_rate) * (second.size / 2.0);
    double time = 0.0;
    for (int iteration = 0; iteration < 200; ++iteration) {
        const auto pa = advance(a, time);
        const auto pb = advance(b, time);
        if (vertical_overlap(pa, pb) <= 0.0) {
            if (a.vz == b.vz) return false;
            time += 0.01;
            if (time > horizon) return false;
            continue;
        }
        update_frame(pa, first);
        update_frame(pb, second);
        const auto g = gap(first, second);
        if (g.gap <= tolerance) {
            const double closing = std::max(0.0, -dot(relative, g.normal));
            PlaneVector point{};
            double width = 0.0;
            const bool closes = closing_contact(pa, pb, first, second, g.normal, std::min(maximum_band, crush_band_seconds * closing), point, width);
            const bool opens = (a.yaw_rate != 0.0 || b.yaw_rate != 0.0) && opening_axis(pa, pb, first, second);
            if (closes && !opens) {
                const double z = (std::max(pa.z, pb.z) + std::min(pa.z + pa.height, pb.z + pb.height)) / 2.0;
                result = {time, g.normal, point.x, point.y, z, width, std::max(0.0, -g.gap)};
                return true;
            }
            time += std::max(tolerance * 4.0, 1e-4) / std::max(bound, 1e-3);
        } else {
            if (bound <= epsilon) return false;
            time += g.gap / bound;
        }
        if (time > horizon) return false;
    }
    return false;
}

namespace {

template <class Visit>
void each_piece_pair(SweepBody a, const SweepShape& shape_a, SweepBody b, const SweepShape& shape_b, Visit visit) {
    const auto piece = [](SweepBody body, const SweepShape& shape, std::size_t index) {
        if (!shape.empty()) {
            body.outline = shape[index].vertices.data();
            body.vertex_count = shape[index].vertices.size() / 2;
            body.use_outline_centroid = body.use_outline_centroid || shape.size() > 1;
        }
        return body;
    };
    for (std::size_t i = 0; i < std::max<std::size_t>(1, shape_a.size()); ++i) {
        for (std::size_t j = 0; j < std::max<std::size_t>(1, shape_b.size()); ++j) {
            visit(piece(a, shape_a, i), piece(b, shape_b, j), i, j);
        }
    }
}

bool on_seam(const SweepBody& body, const SweepShape& shape, std::size_t index, PlaneVector normal) {
    if (shape.empty() || shape[index].seams.empty()) return false;
    const double c = std::cos(body.yaw), s = std::sin(body.yaw);
    for (const auto local : shape[index].seams) {
        if (dot({local.x * c - local.y * s, local.x * s + local.y * c}, normal) > 1.0 - epsilon) return true;
    }
    return false;
}

}  // namespace

double normal_speed_at(const SweepBody& a, const SweepBody& b, PlaneVector point, PlaneVector normal) noexcept {
    return dot(difference(point_velocity(b, point), point_velocity(a, point)), normal);
}

bool sweep_shape(const SweepBody& a, const SweepShape& shape_a, const SweepBody& b, const SweepShape& shape_b,
    double horizon, SweepResult& result) {
    if (a.vz == b.vz && vertical_overlap(a, b) <= 0) return false;
    const bool compound = shape_a.size() > 1 || shape_b.size() > 1;
    std::vector<SweepResult> hits;
    bool found = false;
    each_piece_pair(a, shape_a, b, shape_b, [&](const auto& first, const auto& second, auto, auto) {
        SweepResult hit;
        if (!sweep_convex(first, second, horizon, 1e-6, hit)) return;
        found = true;
        if (compound) hits.push_back(hit);
        else result = hit;
    });
    if (!found || !compound) return found;

    constexpr double simultaneous = 1e-4;
    double earliest = infinity;
    for (const auto& hit : hits) earliest = std::min(earliest, hit.time);
    double fastest = -infinity;
    for (const auto& hit : hits) {
        if (hit.time > earliest + simultaneous) continue;
        const double closing = -normal_speed_at(advance(a, hit.time), advance(b, hit.time), {hit.x, hit.y}, hit.normal);
        if (closing > fastest) {
            fastest = closing;
            result = hit;
        }
    }
    if (fastest == -infinity) return false;
    const PlaneVector tangent{-result.normal.y, result.normal.x};
    const double window = std::max(simultaneous,
        std::min(maximum_band, crush_band_seconds * fastest) / std::max(fastest, epsilon));
    Range span;
    for (const auto& hit : hits) {
        if (hit.time > earliest + window || dot(hit.normal, result.normal) < 1.0 - 1e-6) continue;
        const double center = dot({hit.x, hit.y}, tangent);
        span.include(center - hit.width / 2);
        span.include(center + hit.width / 2);
    }
    const double shift = (span.low + span.high) / 2 - dot({result.x, result.y}, tangent);
    const double width = span.high - span.low;
    if (std::abs(shift) >= 1e-12 || std::abs(width - result.width) >= 1e-12) {
        result.x += shift * tangent.x;
        result.y += shift * tangent.y;
        result.width = width;
    }
    return true;
}

bool overlap_shape(const SweepBody& a, const SweepShape& shape_a, const SweepBody& b, const SweepShape& shape_b,
    SweepResult& result) {
    if (vertical_overlap(a, b) <= 0) return false;
    result = {};
    Frame first, second;
    each_piece_pair(a, shape_a, b, shape_b, [&](const auto& pa, const auto& pb, std::size_t i, std::size_t j) {
        update_frame(pa, first);
        update_frame(pb, second);
        AxisGap any{-infinity, {}}, external{-infinity, {}};
        for (const auto* frame : {&first, &second}) {
            for (const auto axis : frame->axes) {
                const auto row = axis_gap(first, second, axis);
                if (row.gap >= 0) return;
                if (-row.gap < -any.gap - epsilon) any = row;
                if (on_seam(pa, shape_a, i, row.normal) || on_seam(pb, shape_b, j, {-row.normal.x, -row.normal.y})) continue;
                if (-row.gap < -external.gap - epsilon) external = row;
            }
        }
        const auto best = external.gap == -infinity ? any : external;
        if (std::isfinite(best.gap) && -best.gap > result.depth) {
            result.depth = -best.gap;
            result.normal = best.normal;
        }
    });
    return result.depth > 0;
}

void shape_contact_point(const SweepBody& a, const SweepShape& shape_a, const SweepBody& b, const SweepShape& shape_b,
    SweepResult& result) {
    Frame first, second;
    first.size = std::hypot(a.length, a.width);
    second.size = std::hypot(b.length, b.width);
    double closest = infinity;
    each_piece_pair(a, shape_a, b, shape_b, [&](const auto& pa, const auto& pb, auto, auto) {
        update_frame(pa, first);
        update_frame(pb, second);
        const double distance = gap(first, second).gap;
        if (distance >= closest) return;
        closest = distance;
        const auto normal = result.normal;
        const PlaneVector tangent{-normal.y, normal.x};
        const double plane = (project(first, normal).high + project(second, normal).low) / 2;
        const auto span_a = support_span(first, normal, tangent, 1);
        const auto span_b = support_span(second, normal, tangent, -1);
        const double low = std::max(span_a.low, span_b.low), high = std::min(span_a.high, span_b.high);
        const double along = (low + high) / 2;
        result.x = plane * normal.x + along * tangent.x;
        result.y = plane * normal.y + along * tangent.y;
        result.z = (std::max(a.z, b.z) + std::min(a.z + a.height, b.z + b.height)) / 2;
        result.width = std::max(0.0, high - low);
    });
}

}  // namespace junction
