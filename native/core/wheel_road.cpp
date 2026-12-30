#include "wheel_road.h"
#include "spatial_vector.h"

#include <algorithm>
#include <cmath>
#include <limits>

namespace junction {
namespace {

bool contains(const std::array<double, 4>& bounds, double x, double y) noexcept {
    constexpr double tolerance = 1e-8;
    return x >= bounds[0] - tolerance && y >= bounds[1] - tolerance &&
        x <= bounds[2] + tolerance && y <= bounds[3] + tolerance;
}

double signed_edge(PlaneVector a, PlaneVector b, double x, double y) noexcept {
    return (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
}

}  // namespace

WheelRoadSurface::WheelRoadSurface(const std::vector<Lane>& lanes, std::optional<double> terrain) : terrain_(terrain) {
    const auto triangle = [&](Vector a, Vector b, Vector c, std::size_t segment) {
        auto normal = spatial::cross(spatial::sub(b, a), spatial::sub(c, a));
        if (std::abs(normal[2]) <= 1e-10) return;
        if (normal[2] < 0) std::swap(b, c);
        triangles_.push_back({{{{a[0], a[1]}, {b[0], b[1]}, {c[0], c[1]}}},
            {std::min({a[0], b[0], c[0]}), std::min({a[1], b[1], c[1]}),
                std::max({a[0], b[0], c[0]}), std::max({a[1], b[1], c[1]})},
            {a, {-normal[0] / normal[2], -normal[1] / normal[2]}, true}, segment, triangles_.size()});
    };
    for (const auto& lane : lanes) {
        for (std::size_t i = 1; i < lane.cuts.size(); ++i) {
            const auto& [left, right] = lane.cuts[i - 1];
            const auto& [next_left, next_right] = lane.cuts[i];
            const bool vertical = std::hypot(next_left[0] - left[0], next_left[1] - left[1]) < 1e-7 &&
                std::hypot(next_right[0] - right[0], next_right[1] - right[1]) < 1e-7;
            if (!vertical) {
                triangle(right, next_right, next_left, lane.segment);
                triangle(right, next_left, left, lane.segment);
                continue;
            }
            const auto before = spatial::scale(spatial::add(left, right), 0.5);
            const auto after = spatial::scale(spatial::add(next_left, next_right), 0.5);
            if (std::abs(after[2] - before[2]) < 1e-7) continue;
            const double width = std::hypot(left[0] - right[0], left[1] - right[1]);
            if (width < 1e-7) continue;
            const PlaneVector forward{(left[1] - right[1]) / width, (right[0] - left[0]) / width};
            steps_.push_back({{before[0], before[1]}, forward, (left[2] - right[2]) / width, true,
                {{-1, before[2]}, {0, before[2]}, {0, after[2]}, {1, after[2]}}, width / 2});
        }
    }
    if (!triangles_.empty()) partition(0, triangles_.size());
}

std::size_t WheelRoadSurface::partition(std::size_t first, std::size_t end) {
    auto bounds = triangles_[first].bounds;
    for (std::size_t i = first + 1; i < end; ++i) {
        for (std::size_t axis = 0; axis < 2; ++axis) {
            bounds[axis] = std::min(bounds[axis], triangles_[i].bounds[axis]);
            bounds[axis + 2] = std::max(bounds[axis + 2], triangles_[i].bounds[axis + 2]);
        }
    }
    const auto node = nodes_.size();
    const auto count = end - first;
    nodes_.push_back({bounds, first, count, 0});
    if (count <= 8) return node;
    const std::size_t axis = bounds[2] - bounds[0] >= bounds[3] - bounds[1] ? 0 : 1;
    const std::size_t middle = first + count / 2;
    std::nth_element(triangles_.begin() + first, triangles_.begin() + middle, triangles_.begin() + end,
        [axis](const auto& a, const auto& b) {
            const double a_center = a.bounds[axis] + a.bounds[axis + 2], b_center = b.bounds[axis] + b.bounds[axis + 2];
            return a_center == b_center ? a.ordinal < b.ordinal : a_center < b_center;
        });
    partition(first, middle);
    nodes_[node].right = partition(middle, end);
    return node;
}

void WheelRoadSurface::select(std::size_t index, double x, double y, double hub_z, std::size_t preferred_segment,
    const Triangle*& match, double& height, const Vector* approach, double tolerance) const noexcept {
    const auto& node = nodes_[index];
    if (!contains(node.bounds, x, y)) return;
    if (node.right) {
        select(index + 1, x, y, hub_z, preferred_segment, match, height, approach, tolerance);
        select(node.right, x, y, hub_z, preferred_segment, match, height, approach, tolerance);
        return;
    }
    for (std::size_t i = node.first; i < node.first + node.count; ++i) {
        const auto& triangle = triangles_[i];
        if (!contains(triangle.bounds, x, y)) continue;
        const auto& [a, b, c] = triangle.corners;
        if (std::min({signed_edge(a, b, x, y), signed_edge(b, c, x, y), signed_edge(c, a, x, y)}) < -1e-8) continue;
        const double z = triangle.plane.height(x, y);
        if (z > hub_z && (!approach || triangle.plane.height((*approach)[0], (*approach)[1]) > (*approach)[2] + tolerance)) continue;
        const bool preferred = triangle.segment == preferred_segment;
        if (match) {
            const bool current_preferred = match->segment == preferred_segment;
            if (preferred != current_preferred ? !preferred :
                z < height - 1e-8 || (std::abs(z - height) <= 1e-8 && triangle.ordinal > match->ordinal)) continue;
        }
        match = &triangle;
        height = z;
    }
}

const ArticulationRoadPlane* WheelRoadSurface::plane_at(double x, double y, double hub_z, std::size_t preferred_segment) const noexcept {
    const Triangle* match = nullptr;
    double height = 0;
    if (!nodes_.empty()) select(0, x, y, hub_z, preferred_segment, match, height);
    return match ? &match->plane : nullptr;
}

const ArticulationRoadPlane* WheelRoadSurface::top_at(Vector point, Vector approach, double tolerance) const noexcept {
    const Triangle* match = nullptr;
    double height = 0;
    // An adjoining uphill face can be above the old point height, so compare heights
    // on its plane at both positions. A deck approached from underneath stays excluded.
    if (!nodes_.empty()) select(0, point[0], point[1], point[2] + tolerance, std::numeric_limits<std::size_t>::max(),
        match, height, &approach, tolerance);
    return match ? &match->plane : nullptr;
}

void WheelRoadSurface::collect_crossings(std::size_t index, Vector first, Vector second, const std::array<double, 4>& bounds,
    std::vector<double>& fractions) const {
    const auto& node = nodes_[index];
    if (bounds[0] > node.bounds[2] || bounds[2] < node.bounds[0] || bounds[1] > node.bounds[3] || bounds[3] < node.bounds[1]) return;
    if (node.right) {
        collect_crossings(index + 1, first, second, bounds, fractions);
        collect_crossings(node.right, first, second, bounds, fractions);
        return;
    }
    for (std::size_t i = node.first; i < node.first + node.count; ++i) {
        const auto& corner = triangles_[i].corners;
        double enter = 0, exit = 1;
        for (std::size_t edge = 0; edge < corner.size() && enter <= exit; ++edge) {
            const auto a = corner[edge], b = corner[(edge + 1) % corner.size()];
            const double start = signed_edge(a, b, first[0], first[1]);
            const double end = signed_edge(a, b, second[0], second[1]);
            if (start < 0 && end < 0) {
                enter = 1;
                exit = 0;
                break;
            }
            if (start < 0) enter = std::max(enter, start / (start - end));
            else if (end < 0) exit = std::min(exit, start / (start - end));
        }
        if (enter > exit) continue;
        if (enter > 1e-8 && enter < 1 - 1e-8) fractions.push_back(enter);
        if (exit > 1e-8 && exit < 1 - 1e-8) fractions.push_back(exit);
    }
}

void WheelRoadSurface::crossings(Vector first, Vector second, std::vector<double>& fractions) const {
    fractions.clear();
    if (nodes_.empty() || std::hypot(first[0] - second[0], first[1] - second[1]) < 1e-9) return;
    collect_crossings(0, first, second, {std::min(first[0], second[0]), std::min(first[1], second[1]),
        std::max(first[0], second[0]), std::max(first[1], second[1])}, fractions);
    std::sort(fractions.begin(), fractions.end());
    fractions.erase(std::unique(fractions.begin(), fractions.end(), [](double a, double b) { return b - a < 1e-8; }), fractions.end());
}

}  // namespace junction
