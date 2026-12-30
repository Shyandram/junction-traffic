#include "articulation_contact.h"
#include "rollover.h"
#include "spatial_vector.h"

#include <algorithm>
#include <limits>
#include <map>
#include <utility>
#include <vector>

namespace junction {

std::array<std::array<double, 3>, 3> SpatialTiltPivot::axes(double yaw, double time) const noexcept {
    using namespace spatial;
    const double x = lean.x + lean_rate.x * time, y = lean.y + lean_rate.y * time;
    const auto up = scale(Vector{x, y, 1}, 1 / std::hypot(x, y, 1));
    // The shortest rotation from vertical allows both bending directions without adding torsion.
    const Vector correction{up[0] / (1 + up[2]), up[1] / (1 + up[2]), 1};
    const double c = std::cos(yaw), s = std::sin(yaw);
    return {sub({c, s, 0}, scale(correction, c * up[0] + s * up[1])),
        sub({-s, c, 0}, scale(correction, -s * up[0] + c * up[1])), up};
}

std::array<double, 3> SpatialTiltPivot::angular_velocity(double time) const noexcept {
    using namespace spatial;
    const double x = lean.x + lean_rate.x * time, y = lean.y + lean_rate.y * time;
    const double inverse_length = 1 / std::hypot(x, y, 1);
    const auto up = scale(Vector{x, y, 1}, inverse_length);
    const Vector rate{lean_rate.x, lean_rate.y, 0};
    const auto derivative = scale(sub(rate, scale(up, dot(up, rate))), inverse_length);
    const double denominator = 1 + up[2];
    return {-derivative[1] + up[1] * derivative[2] / denominator, derivative[0] - up[0] * derivative[2] / denominator,
        (up[0] * derivative[1] - up[1] * derivative[0]) / denominator};
}

std::array<double, 3> SpatialTiltPivot::velocity_at(const std::array<double, 3>& point) const noexcept {
    return spatial::cross(angular_velocity(), spatial::sub(point, position));
}


std::array<std::array<double, 3>, 3> sprung_chassis_axes(double yaw, double pitch, double roll) noexcept {
    using namespace spatial;
    const Vector forward{std::cos(yaw), std::sin(yaw), 0}, left{-forward[1], forward[0], 0}, vertical{0, 0, 1};
    const auto fore = add(scale(forward, std::cos(pitch)), scale(vertical, std::sin(pitch)));
    const auto roof = add(scale(forward, -std::sin(pitch)), scale(vertical, std::cos(pitch)));
    return {fore, add(scale(left, std::cos(roll)), scale(roof, std::sin(roll))),
        add(scale(left, -std::sin(roll)), scale(roof, std::cos(roll)))};
}

namespace {

using namespace spatial;
constexpr Vector up{0, 0, 1};
constexpr double sweep_tolerance = 1e-6;

struct Box {
    Vector center, half;
    std::array<Vector, 3> axes;
    Vector origin, velocity, pivot, tilt_velocity;
    double yaw_rate;
    Vector pitch_pivot{}, pitch_velocity{}, local_center{};
    const PoleBendMode* bending = nullptr;
    PoleBendMode::State bend_state{};

    Vector at(Vector local) const noexcept {
        return add(center, add(scale(axes[0], local[0]), add(scale(axes[1], local[1]), scale(axes[2], local[2]))));
    }

    Vector speed(Vector point) const noexcept {
        auto linear = add(velocity, add(scale(cross(up, sub(point, origin)), yaw_rate), cross(tilt_velocity, sub(point, pivot))));
        if (pitch_velocity[0] != 0 || pitch_velocity[1] != 0) linear = add(linear, cross(pitch_velocity, sub(point, pitch_pivot)));
        if (bending) {
            const double weight = bending->weight(dot(sub(point, center), axes[2]));
            linear = add(linear, scale(add(scale(axes[0], bend_state.rate.x), scale(axes[1], bend_state.rate.y)), weight));
        }
        return linear;
    }

    double radius(Vector about) const noexcept { return norm(sub(center, about)) + norm(half); }
};

std::optional<Box> pose(const SpatialContactShape& shape, double time) noexcept {
    const auto& body = shape.body;
    if (const auto& pivot = shape.tilt_pivot) {
        const auto axes = pivot->axes(body.yaw, time);
        const double height = body.height / 2;
        return Box{add(pivot->position, scale(axes[2], height)), {body.length / 2, body.width / 2, height}, axes,
            pivot->position, {}, pivot->position, pivot->angular_velocity(time), 0, {}, {}, {0, 0, height}};
    }
    if (shape.free_body) {
        const auto& rigid = *shape.free_body;
        auto center = add(rigid.center(), scale(rigid.velocity(), time));
        auto velocity = rigid.velocity();
        const double acceleration = shape.fixed_pose ? 0 : rigid.spatial_gravity();
        center[2] -= acceleration * time * time / 2;
        velocity[2] -= acceleration * time;
        Box result{center, {body.length / 2, body.width / 2, body.height / 2}, rigid.axes_at(time),
            center, velocity, center, rigid.angular_velocity(), 0};
        if (rigid.bending()) {
            result.bending = &*rigid.bending();
            result.bend_state = result.bending->predict(time);
        }
        return result;
    }
    double front = body.length / 2, back = -body.length / 2;
    if (body.vertex_count) {
        front = back = body.outline[0];
        for (std::size_t i = 1; i < body.vertex_count; ++i) {
            front = std::max(front, body.outline[2 * i]);
            back = std::min(back, body.outline[2 * i]);
        }
    }
    double width = body.width;
    if (shape.cab) {
        back = std::max(back, shape.cab->rear);
        width = shape.cab->width.value_or(width);
    }
    const double floor = shape.sprung_chassis ? shape.sprung_chassis->collision_floor : shape.front_hull ? 0 :
        shape.pitch ? shape.pitch->collision_floor.value_or(0) :
        shape.roll ? shape.roll->collision_floor.value_or(0) : 0;
    if (!(front > back && width > 0 && body.height > floor)) return std::nullopt;
    const Vector half{(front - back) / 2, width / 2, (body.height - floor) / 2};
    const double center_x = (back + front) / 2 + (shape.sprung_chassis ? shape.sprung_chassis->longitudinal_center : 0);
    const double center_z = (body.height + floor) / 2;
    const Vector local_center{center_x, 0, center_z};
    const Vector velocity{body.vx, body.vy, body.vz};
    const Vector origin = add({body.x, body.y, body.z}, scale(velocity, time));
    const double yaw = body.yaw + body.yaw_rate * time;
    const Vector forward{std::cos(yaw), std::sin(yaw), 0}, left{-forward[1], forward[0], 0};

    if (const auto& chassis = shape.sprung_chassis) {
        const auto axes = sprung_chassis_axes(yaw, chassis->pitch + chassis->pitch_rate * time,
            chassis->roll + chassis->roll_rate * time);
        const auto horizontal_pivot = add(scale(forward, chassis->mass_center.x), scale(left, chassis->mass_center.y));
        const auto pivot = add(add(origin, horizontal_pivot), scale(up, chassis->axis_height + chassis->heave + chassis->heave_rate * time));
        const auto center = add(pivot, add(scale(axes[0], center_x - chassis->mass_center.x),
            sub(scale(axes[2], center_z - chassis->axis_height), scale(axes[1], chassis->mass_center.y))));
        return Box{center, half, axes, origin, add(velocity, scale(up, chassis->heave_rate)), pivot, scale(axes[0], chassis->roll_rate),
            body.yaw_rate, pivot, scale(left, -chassis->pitch_rate), local_center};
    }
    if (shape.pitch) {
        const auto& pitch = *shape.pitch;
        const double angle = pitch.pitch + pitch.pitch_rate * time;
        const double c = std::cos(angle), s = std::sin(angle);
        const auto fore = add(scale(forward, c), scale(up, s)), top = add(scale(forward, -s), scale(up, c));
        const auto pivot = add(origin, scale(up, pitch.pitch_axis_height + pitch.heave + pitch.heave_rate * time));
        const auto center = add(pivot, add(scale(fore, center_x), scale(top, center_z - pitch.pitch_axis_height)));
        return Box{center, half, {fore, left, top}, origin, add(velocity, scale(up, pitch.heave_rate)), pivot,
            scale(left, -pitch.pitch_rate), body.yaw_rate, {}, {}, local_center};
    }
    if (shape.roll) {
        const auto& roll = *shape.roll;
        const double angle = roll.angle + roll.rate * time;
        const double c = std::cos(angle), s = std::sin(angle);
        const auto side = add(scale(left, c), scale(up, s)), top = add(scale(left, -s), scale(up, c));
        const auto [pivot_y, pivot_z] = roll.contact_pivot();
        const auto pivot = add(origin, add(scale(left, pivot_y), scale(up, pivot_z)));
        const double dy = roll.axis_offset[0] - pivot_y, dz = roll.axis_height + roll.axis_offset[1] - pivot_z;
        const double delta = roll.rate * time, dc = std::cos(delta), ds = std::sin(delta);
        if (shape.trailer_pitch) {
            auto pitch = *shape.trailer_pitch;
            pitch.angle += pitch.rate * time;
            const auto orient = [&](Vector local) {
                return add(scale(forward, local[0]), add(scale(left, local[1]), scale(up, local[2])));
            };
            const auto point = [&](Vector local) { return add(origin, orient(pitch.point(roll, local))); };
            const auto fore = orient(pitch.direction({1, 0, 0}));
            const auto side = orient(pitch.direction({0, c, s}));
            const auto top = orient(pitch.direction({0, -s, c}));
            const double arm = center_z - roll.axis_height;
            const auto center = point({center_x, pivot_y + dy * dc - dz * ds - s * arm, pivot_z + dy * ds + dz * dc + c * arm});
            return Box{center, half, {fore, side, top}, origin, velocity, point({pitch.axle, pivot_y, pivot_z}),
                scale(fore, roll.rate), body.yaw_rate, add(origin, orient(pitch.pivot(roll))), scale(left, -pitch.rate), local_center};
        }
        const auto axle = add(pivot, add(scale(left, dy * dc - dz * ds), scale(up, dy * ds + dz * dc)));
        const auto center = add(axle, add(scale(forward, center_x), scale(top, center_z - roll.axis_height)));
        return Box{center, half, {forward, side, top}, origin, velocity, pivot, scale(forward, roll.rate), body.yaw_rate, {}, {}, local_center};
    }
    const auto center = add(origin, add(scale(forward, center_x), scale(up, center_z)));
    return Box{center, half, {forward, left, up}, origin, velocity, origin, {}, body.yaw_rate, {}, {}, local_center};
}

struct Axis {
    double gap = -std::numeric_limits<double>::infinity();
    Vector normal{};
    int first = -1, second = -1;
};

std::array<Vector, 8> box_corners(const Box& box) {
    std::array<Vector, 8> points;
    for (std::size_t i = 0; i < points.size(); ++i) {
        points[i] = box.at({i & 1 ? box.half[0] : -box.half[0],
            i & 2 ? box.half[1] : -box.half[1], i & 4 ? box.half[2] : -box.half[2]});
    }
    return points;
}

template<typename Function>
void for_box_edge(Function visit) {
    for (std::size_t direction : {1, 2, 4}) {
        for (std::size_t i = 0; i < 8; ++i) {
            if (!(i & direction)) visit(i, i | direction);
        }
    }
}

Axis separation(const Box& a, const Box& b) noexcept {
    Axis best;
    const auto difference = sub(b.center, a.center);
    const auto test = [&](Vector direction, int i, int j) {
        const double length = norm(direction);
        if (length < 1e-6) return;
        const auto n = scale(direction, 1 / length);
        const double center = dot(difference, n);
        double gap = std::abs(center);
        for (int k = 0; k < 3; ++k) gap -= a.half[k] * std::abs(dot(a.axes[k], n)) + b.half[k] * std::abs(dot(b.axes[k], n));
        if (gap > best.gap + 1e-10) best = {gap, center < 0 ? scale(n, -1) : n, i, j};
    };
    for (int i = 0; i < 3; ++i) test(a.axes[i], i, -1);
    for (int j = 0; j < 3; ++j) test(b.axes[j], -1, j);
    for (int i = 0; i < 3; ++i) {
        for (int j = 0; j < 3; ++j) test(cross(a.axes[i], b.axes[j]), i, j);
    }
    return best;
}

Vector feature_center(const Box& box, Vector direction, int excluded = -1) noexcept {
    Vector local{};
    for (int i = 0; i < 3; ++i) {
        const double projection = dot(direction, box.axes[i]);
        if (i != excluded && std::abs(projection) > 1e-10) local[i] = std::copysign(box.half[i], projection);
    }
    return box.at(local);
}

Vector edge_witness(const Box& a, const Box& b, const Axis& axis) noexcept {
    const auto n = axis.normal;
    const auto ap = feature_center(a, n, axis.first), bp = feature_center(b, scale(n, -1), axis.second);
    const auto u = a.axes[axis.first], v = b.axes[axis.second];
    const auto d = sub(bp, ap);
    const double uv = dot(u, v), ud = dot(u, d), vd = dot(v, d);
    const double ar = a.half[axis.first], br = b.half[axis.second];
    double x = std::clamp((ud - uv * vd) / (1 - uv * uv), -ar, ar);
    const double y = std::clamp(uv * x - vd, -br, br);
    x = std::clamp(ud + uv * y, -ar, ar);
    return scale(add(add(ap, scale(u, x)), add(bp, scale(v, y))), 0.5);
}

void clip(std::vector<Vector>& polygon, Vector origin, Vector normal, double limit) {
    if (polygon.empty()) return;
    std::vector<Vector> result;
    result.reserve(polygon.size() + 1);
    auto start = polygon.back();
    double low = dot(sub(start, origin), normal) - limit;
    for (const auto end : polygon) {
        const double high = dot(sub(end, origin), normal) - limit;
        if ((low > 0) != (high > 0)) result.push_back(add(start, scale(sub(end, start), low / (low - high))));
        if (high <= 0) result.push_back(end);
        start = end;
        low = high;
    }
    polygon = std::move(result);
}

Vector face_witness(const Box& reference, const Box& incident, int face, Vector normal, double gap, double& width) {
    int main = 0;
    for (int i = 1; i < 3; ++i) {
        if (std::abs(dot(normal, incident.axes[i])) > std::abs(dot(normal, incident.axes[main]))) main = i;
    }
    Vector coordinate{};
    coordinate[main] = -std::copysign(incident.half[main], dot(normal, incident.axes[main]));
    const int u = (main + 1) % 3, v = (main + 2) % 3;
    std::vector<Vector> polygon;
    for (const auto& corner : std::array<std::array<int, 2>, 4>{{{-1, -1}, {1, -1}, {1, 1}, {-1, 1}}}) {
        coordinate[u] = incident.half[u] * corner[0];
        coordinate[v] = incident.half[v] * corner[1];
        polygon.push_back(incident.at(coordinate));
    }
    const auto origin = add(reference.center, scale(normal, reference.half[face]));
    for (int i = 0; i < 3; ++i) {
        if (i == face) continue;
        clip(polygon, origin, reference.axes[i], reference.half[i]);
        clip(polygon, origin, scale(reference.axes[i], -1), reference.half[i]);
    }
    clip(polygon, origin, normal, std::max(0.0, gap) + sweep_tolerance);
    if (polygon.empty()) {
        const auto point = feature_center(incident, scale(normal, -1));
        Vector local{};
        for (int i = 0; i < 3; ++i) local[i] = std::clamp(dot(sub(point, reference.center), reference.axes[i]), -reference.half[i], reference.half[i]);
        return scale(add(point, reference.at(local)), 0.5);
    }
    Vector center{};
    for (const auto point : polygon) center = add(center, point);
    center = scale(center, 1.0 / polygon.size());
    const double horizontal = std::hypot(normal[0], normal[1]);
    if (horizontal > 1e-9) {
        const Vector across{-normal[1] / horizontal, normal[0] / horizontal, 0};
        const auto [first, last] = std::minmax_element(polygon.begin(), polygon.end(), [&](Vector a, Vector b) {
            return dot(a, across) < dot(b, across);
        });
        width = dot(sub(*last, *first), across);
    }
    return sub(center, scale(normal, 0.5 * dot(sub(center, origin), normal)));
}

SweepResult witness(const Box& a, const Box& b, const Axis& axis, double time) {
    const auto n = axis.normal;
    double width = 0;
    const auto p = axis.second < 0 ? face_witness(a, b, axis.first, n, axis.gap, width) :
        axis.first < 0 ? face_witness(b, a, axis.second, scale(n, -1), axis.gap, width) : edge_witness(a, b, axis);
    return {time, {n[0], n[1]}, p[0], p[1], p[2], width, std::max(0.0, -axis.gap), n[2]};
}

struct HullTriangle {
    std::array<std::size_t, 3> vertices;
    Vector normal;
};

void include_direction(std::vector<Vector>& directions, Vector direction) {
    const double length = norm(direction);
    if (length <= 1e-10) return;
    const auto unit = scale(direction, 1 / length);
    if (std::none_of(directions.begin(), directions.end(), [&](Vector other) { return std::abs(dot(unit, other)) >= 1 - 1e-12; })) {
        directions.push_back(unit);
    }
}

// Start from a tetrahedron. Each outside sample replaces the faces it sees with
// triangles over the horizon. The original interior point orients every new face.
std::vector<HullTriangle> convex_faces(const std::vector<Vector>& points) {
    const auto largest = [&](auto value) {
        return static_cast<std::size_t>(std::max_element(points.begin(), points.end(),
            [&](Vector a, Vector b) { return value(a) < value(b); }) - points.begin());
    };
    const auto a = points.front();
    const auto end = largest([&](Vector p) { return norm(sub(p, a)); });
    const auto ray = sub(points[end], a);
    const auto third = largest([&](Vector p) { return norm(cross(ray, sub(p, a))); });
    const auto plane = cross(ray, sub(points[third], a));
    const auto fourth = largest([&](Vector p) { return std::abs(dot(plane, sub(p, a))); });
    if (std::abs(dot(plane, sub(points[fourth], a))) < 1e-13) return {};
    const auto inside = scale(add(add(a, points[end]), add(points[third], points[fourth])), 0.25);
    std::vector<HullTriangle> faces;
    const auto append = [&](std::size_t i, std::size_t j, std::size_t k) {
        auto n = cross(sub(points[j], points[i]), sub(points[k], points[i]));
        const auto length = norm(n);
        if (length < 1e-12) return;
        if (dot(n, sub(inside, points[i])) > 0) {
            std::swap(j, k);
            n = scale(n, -1);
        }
        faces.push_back({{i, j, k}, scale(n, 1 / length)});
    };
    append(0, end, third);
    append(0, end, fourth);
    append(end, third, fourth);
    append(third, 0, fourth);
    for (std::size_t i = 1; i < points.size(); ++i) {
        if (i == end || i == third || i == fourth) continue;
        std::map<std::pair<std::size_t, std::size_t>, unsigned> horizon;
        const auto outside = [&](const HullTriangle& face) {
            if (dot(face.normal, sub(points[i], points[face.vertices[0]])) <= 1e-9) return false;
            for (int edge = 0; edge < 3; ++edge) {
                const auto a = face.vertices[edge], b = face.vertices[(edge + 1) % 3];
                ++horizon[std::minmax(a, b)];
            }
            return true;
        };
        faces.erase(std::remove_if(faces.begin(), faces.end(), outside), faces.end());
        for (const auto& [edge, count] : horizon) {
            if (count == 1) append(edge.first, edge.second, i);
        }
    }
    return faces;
}

SpatialFrontHull hull_from_samples(const std::vector<Vector>& samples) {
    SpatialFrontHull hull;
    if (samples.size() < 4) return hull;
    const auto faces = convex_faces(samples);
    std::vector<bool> used(samples.size(), false);
    std::map<std::pair<std::size_t, std::size_t>, Vector> touches;
    for (const auto& face : faces) {
        include_direction(hull.face_normals, face.normal);
        for (int edge = 0; edge < 3; ++edge) {
            const auto a = face.vertices[edge], b = face.vertices[(edge + 1) % 3];
            used[a] = true;
            const auto [neighbor, added] = touches.emplace(std::minmax(a, b), face.normal);
            if (!added && dot(neighbor->second, face.normal) < 1 - 1e-12) {
                include_direction(hull.edge_directions, sub(samples[b], samples[a]));
            }
        }
    }
    for (std::size_t i = 0; i < samples.size(); ++i) {
        if (used[i]) hull.points.push_back(samples[i]);
    }
    return hull;
}

std::vector<Vector> clip_hull(std::vector<Vector> points, Vector normal, double limit) {
    if (points.size() < 4) return {};
    constexpr double epsilon = 1e-10;
    std::vector<double> distances;
    std::vector<Vector> kept;
    for (const auto& point : points) {
        const double d = dot(point, normal) - limit;
        distances.push_back(d);
        if (d <= epsilon) kept.push_back(point);
    }
    if (kept.empty() || kept.size() == points.size()) return kept;
    const auto add_crossing = [&](std::size_t from, std::size_t to) {
        if (distances[from] * distances[to] >= 0) return;
        const double t = distances[from] / (distances[from] - distances[to]);
        const auto point = add(points[from], scale(sub(points[to], points[from]), t));
        if (std::none_of(kept.begin(), kept.end(), [&](Vector p) { return norm(sub(p, point)) <= epsilon; })) {
            kept.push_back(point);
        }
    };
    for (const auto& face : convex_faces(points)) {
        for (int edge = 0; edge < 3; ++edge) add_crossing(face.vertices[edge], face.vertices[(edge + 1) % 3]);
    }
    return kept;
}

struct ConvexPose {
    std::vector<Vector> points, normals, edges;
};

ConvexPose convex_pose(const SpatialContactShape& shape, const Box& box) {
    if (!shape.front_hull) {
        const auto corners = box_corners(box);
        return {{corners.begin(), corners.end()}, {box.axes.begin(), box.axes.end()}, {box.axes.begin(), box.axes.end()}};
    }
    const auto& hull = *shape.front_hull;
    ConvexPose output;
    const auto orient = [&](Vector local) {
        return add(scale(box.axes[0], local[0]), add(scale(box.axes[1], local[1]), scale(box.axes[2], local[2])));
    };
    const auto reference = sub(box.center, orient(box.local_center));
    output.points.reserve(hull.points.size());
    if (box.bending) {
        const auto [lower, upper] = std::minmax_element(hull.points.begin(), hull.points.end(),
            [](const auto& a, const auto& b) { return a[2] < b[2]; });
        const double station = ((*lower)[2] + (*upper)[2]) / 2;
        const double slope = box.bending->slope(station), at_station = box.bending->weight(station);
        const auto angle = box.bend_state.angle;
        const Vector shear{slope * angle.x, slope * angle.y, 0};
        const auto unit = [](Vector value) { return scale(value, 1 / norm(value)); };
        for (const auto point : hull.points) {
            const double weight = at_station + slope * (point[2] - station);
            output.points.push_back(add(reference, orient(add(point, {weight * angle.x, weight * angle.y, 0}))));
        }
        for (auto axis : hull.face_normals) {
            axis[2] -= dot(axis, shear);
            output.normals.push_back(unit(orient(axis)));
        }
        for (auto axis : hull.edge_directions) output.edges.push_back(unit(orient(add(axis, scale(shear, axis[2])))));
        return output;
    }
    for (const auto point : hull.points) output.points.push_back(add(reference, orient(point)));
    for (const auto axis : hull.face_normals) output.normals.push_back(orient(axis));
    for (const auto axis : hull.edge_directions) output.edges.push_back(orient(axis));
    return output;
}

std::array<double, 2> project_convex(const ConvexPose& shape, Vector direction) {
    std::array<double, 2> result{dot(shape.points.front(), direction), dot(shape.points.front(), direction)};
    for (const auto point : shape.points) {
        const double value = dot(point, direction);
        result[0] = std::min(result[0], value);
        result[1] = std::max(result[1], value);
    }
    return result;
}

struct PieceSeams {
    std::array<bool, 2> lateral{}, vertical{};
};

struct OrientedSeams {
    Vector left{}, top{};
    PieceSeams sides{};

    bool hides(Vector normal) const noexcept {
        const double along = dot(left, normal);
        const double height = dot(top, normal);
        return (sides.lateral[0] && along < -1 + 1e-9) || (sides.lateral[1] && along > 1 - 1e-9) ||
            (sides.vertical[0] && height < -1 + 1e-9) || (sides.vertical[1] && height > 1 - 1e-9);
    }
};

Axis convex_separation(const ConvexPose& a, const ConvexPose& b, Axis* exposed = nullptr,
    OrientedSeams seams_a = {}, OrientedSeams seams_b = {}) {
    Axis best;
    const auto test = [&](Vector direction) {
        const double length = norm(direction);
        if (length < 1e-9) return;
        const auto n = scale(direction, 1 / length);
        const auto [a_min, a_max] = project_convex(a, n);
        const auto [b_min, b_max] = project_convex(b, n);
        const double forwards = b_min - a_max, backwards = a_min - b_max;
        const double gap = std::max(forwards, backwards);
        const auto normal = forwards >= backwards ? n : scale(n, -1);
        if (gap > best.gap + 1e-10) best = {gap, normal};
        if (exposed && gap > exposed->gap + 1e-10 && !seams_a.hides(normal) && !seams_b.hides(scale(normal, -1))) {
            *exposed = {gap, normal};
        }
    };
    for (const auto n : a.normals) test(n);
    for (const auto n : b.normals) test(n);
    for (const auto u : a.edges) {
        for (const auto v : b.edges) test(cross(u, v));
    }
    return best;
}

double turn(Vector a, Vector b, Vector c) {
    return cross(sub(b, a), sub(c, a))[2];
}

std::vector<Vector> planar_hull(std::vector<Vector> points, double collinear_tolerance = 1e-11) {
    std::sort(points.begin(), points.end());
    points.erase(std::unique(points.begin(), points.end(), [](Vector a, Vector b) { return norm(sub(a, b)) < 1e-9; }), points.end());
    if (points.size() < 3) return points;
    const auto side = [collinear_tolerance](auto start, auto end) {
        std::vector<Vector> row;
        for (; start != end; ++start) {
            while (row.size() > 1 && turn(row[row.size() - 2], row.back(), *start) <= collinear_tolerance) row.pop_back();
            row.push_back(*start);
        }
        row.pop_back();
        return row;
    };
    auto lower = side(points.begin(), points.end());
    const auto upper = side(points.rbegin(), points.rend());
    lower.insert(lower.end(), upper.begin(), upper.end());
    return lower;
}

std::vector<Vector> support_polygon(const ConvexPose& hull, Vector n, Vector u, Vector v, double distance) {
    std::vector<Vector> points;
    for (const auto point : hull.points) {
        if (std::abs(dot(point, n) - distance) <= 2e-7) points.push_back({dot(point, u), dot(point, v), 0});
    }
    return planar_hull(std::move(points));
}

std::vector<Vector> intersect_support(std::vector<Vector> a, const std::vector<Vector>& b) {
    if (b.size() >= 3) {
        for (std::size_t i = 0; i < b.size(); ++i) {
            const auto edge = sub(b[(i + 1) % b.size()], b[i]);
            clip(a, b[i], scale(cross(edge, up), 1 / norm(edge)), 1e-8);
        }
        return a;
    }
    if (a.size() >= 3) return intersect_support(b, a);
    if (a.size() == 2 && b.size() == 2) {
        const auto u = sub(a[1], a[0]), v = sub(b[1], b[0]), p = sub(b[0], a[0]);
        const double denom = cross(u, v)[2];
        if (std::abs(denom) > 1e-12) {
            const double s = cross(p, v)[2] / denom, t = cross(p, u)[2] / denom;
            if (s >= 0 && s <= 1 && t >= 0 && t <= 1) return {add(a[0], scale(u, s))};
        } else if (std::abs(cross(u, p)[2]) < 1e-9) {
            const double span = dot(u, u);
            const double s = dot(p, u) / span, t = dot(sub(b[1], a[0]), u) / span;
            const double lo = std::max(0.0, std::min(s, t)), hi = std::min(1.0, std::max(s, t));
            if (lo <= hi) return {add(a[0], scale(u, lo)), add(a[0], scale(u, hi))};
        }
    }
    return {};
}

Vector nearest_support_midpoint(const std::vector<Vector>& a, const std::vector<Vector>& b) {
    double best = std::numeric_limits<double>::infinity();
    Vector result{};
    const auto test = [&](const std::vector<Vector>& vertices, const std::vector<Vector>& edges) {
        for (const auto p : vertices) {
            for (std::size_t i = 0; i < edges.size(); ++i) {
                const auto start = edges[i], arm = sub(edges[(i + 1) % edges.size()], start);
                const double length = dot(arm, arm);
                const auto q = length > 1e-14 ? add(start, scale(arm, std::clamp(dot(sub(p, start), arm) / length, 0.0, 1.0))) : start;
                const double distance = norm(sub(p, q));
                if (distance < best) {
                    best = distance;
                    result = scale(add(p, q), 0.5);
                }
            }
        }
    };
    test(a, b);
    test(b, a);
    return result;
}

struct SpatialPatch {
    SweepResult hit{};
    double weight = 1;
    unsigned dimension = 0;
    std::array<double, 2> interval{};
};

Vector support_region_center(const std::vector<Vector>& region, SpatialPatch* patch) {
    const auto origin = region.front();
    double double_area = 0, extent_squared = 0;
    Vector moment{};
    for (std::size_t i = 1; i + 1 < region.size(); ++i) {
        const auto left = sub(region[i], origin), right = sub(region[i + 1], origin);
        const double twice_area = cross(left, right)[2];
        double_area += twice_area;
        moment = add(moment, scale(add(left, right), twice_area));
        extent_squared = std::max({extent_squared, dot(left, left), dot(right, right)});
    }
    if (std::abs(double_area) > 64 * std::numeric_limits<double>::epsilon() * extent_squared) {
        if (patch) {
            patch->weight = std::abs(double_area) / 2;
            patch->dimension = 2;
        }
        return add(origin, scale(moment, 1 / (3 * double_area)));
    }
    // A clipped line can carry extra collinear vertices. Locate the endpoints along its longest projected dimension.
    const auto bounds = [&](std::size_t axis) {
        return std::minmax_element(region.begin(), region.end(),
            [axis](Vector a, Vector b) { return a[axis] < b[axis]; });
    };
    const auto [left, right] = bounds(0);
    const auto [bottom, top] = bounds(1);
    const bool transverse = (*right)[0] - (*left)[0] >= (*top)[1] - (*bottom)[1];
    if (patch) {
        const double length = transverse ? norm(sub(*right, *left)) : norm(sub(*top, *bottom));
        if (length > 1e-9) {
            patch->weight = length;
            patch->dimension = 1;
        }
    }
    return transverse ? scale(add(*left, *right), 0.5) : scale(add(*bottom, *top), 0.5);
}

SweepResult convex_witness(const ConvexPose& a, const ConvexPose& b, const Axis& axis, double time, SpatialPatch* patch = nullptr) {
    if (patch) {
        patch->weight = 1;
        patch->dimension = 0;
        patch->interval = {};
    }
    const auto n = axis.normal;
    const double horizontal = std::hypot(n[0], n[1]);
    const Vector u = horizontal > 1e-9 ? Vector{-n[1] / horizontal, n[0] / horizontal, 0} : Vector{1, 0, 0};
    const auto v = cross(n, u);
    const auto a_max = project_convex(a, n)[1], b_min = project_convex(b, n)[0];
    const auto support_a = support_polygon(a, n, u, v, a_max), support_b = support_polygon(b, n, u, v, b_min);
    const auto region = intersect_support(support_a, support_b);
    Vector center{};
    double width = 0;
    if (region.empty()) center = nearest_support_midpoint(support_a, support_b);
    else {
        center = support_region_center(region, patch);
        const auto [left, right] = std::minmax_element(region.begin(), region.end());
        width = horizontal > 1e-9 ? (*right)[0] - (*left)[0] : 0;
        if (patch && width > 0) patch->interval = {(*left)[0], (*right)[0]};
    }
    const auto point = add(scale(n, (a_max + b_min) / 2), add(scale(u, center[0]), scale(v, center[1])));
    return {time, {n[0], n[1]}, point[0], point[1], point[2], width, std::max(0.0, -axis.gap), n[2]};
}

struct PieceBounds {
    Vector least, greatest;

    bool overlaps(const PieceBounds& other, double padding) const noexcept {
        for (std::size_t i = 0; i < least.size(); ++i) {
            if (least[i] > other.greatest[i] + padding || other.least[i] > greatest[i] + padding) return false;
        }
        return true;
    }
};

std::vector<PieceBounds> swept_free_piece_bounds(const SpatialContactShape& shape, double horizon) {
    const auto box = *pose(shape, 0);
    auto translation = scale(box.velocity, horizon);
    const double gravity = shape.fixed_pose ? 0 : shape.free_body->spatial_gravity();
    translation[2] -= gravity * horizon * horizon / 2;
    const double apex_time = gravity > 0 ? std::clamp(box.velocity[2] / gravity, 0.0, horizon) : 0;
    const double apex = box.velocity[2] * apex_time - gravity * apex_time * apex_time / 2;
    const double turn = norm(box.tilt_velocity) * horizon;
    std::vector<PieceBounds> bounds;
    bounds.reserve(shape.crush_pieces->size());
    for (const auto& piece : *shape.crush_pieces) {
        PieceBounds range{{INFINITY, INFINITY, INFINITY}, {-INFINITY, -INFINITY, -INFINITY}};
        double max_radius = 0;
        for (const auto& local : piece.hull.points) {
            const auto point = box.at(local);
            max_radius = std::max(max_radius, norm(local));
            for (std::size_t i = 0; i < point.size(); ++i) {
                range.least[i] = std::min(range.least[i], point[i]);
                range.greatest[i] = std::max(range.greatest[i], point[i]);
            }
        }
        // Rigid pieces translate together and sweep at most their radius times the angular displacement.
        const double swing = max_radius * turn;
        for (std::size_t i = 0; i < translation.size(); ++i) {
            range.least[i] += std::min(0.0, translation[i]) - swing;
            range.greatest[i] += std::max(0.0, translation[i]) + swing;
        }
        range.greatest[2] += std::max(0.0, apex - std::max(0.0, translation[2]));
        bounds.push_back(range);
    }
    return bounds;
}

template <class Visit>
void visit_crush_piece_pairs(const SpatialContactShape& a, const SpatialContactShape& b, double horizon, double tolerance,
    std::optional<std::size_t> selected_piece, Visit visit) {
    const std::size_t ac = a.crush_pieces ? a.crush_pieces->size() : 1;
    const std::size_t bc = b.crush_pieces ? b.crush_pieces->size() : 1;
    const bool filter = a.free_body && b.free_body && a.crush_pieces && b.crush_pieces &&
        !a.free_body->bending() && !b.free_body->bending();
    const auto bounds_a = filter ? swept_free_piece_bounds(a, horizon) : std::vector<PieceBounds>{};
    const auto bounds_b = filter ? swept_free_piece_bounds(b, horizon) : std::vector<PieceBounds>{};
    for (std::size_t i = 0; i < ac; ++i) {
        for (std::size_t j = 0; j < bc; ++j) {
            if (filter && !bounds_a[i].overlaps(bounds_b[j], tolerance + 4 * sweep_tolerance)) continue;
            auto first = a, second = b;
            const auto* pa = a.crush_pieces ? &a.crush_pieces->at(i) : nullptr;
            const auto* pb = b.crush_pieces ? &b.crush_pieces->at(j) : nullptr;
            const auto fixed_piece = pa && a.fixed_pose ? std::optional{i} : pb && b.fixed_pose ? std::optional{j} : std::nullopt;
            if (selected_piece && selected_piece != fixed_piece) continue;
            if (pa) first.front_hull = &pa->hull;
            if (pb) second.front_hull = &pb->hull;
            visit(first, second, pa ? PieceSeams{pa->lateral_seams, pa->vertical_seams} : PieceSeams{},
                pb ? PieceSeams{pb->lateral_seams, pb->vertical_seams} : PieceSeams{},
                fixed_piece);
        }
    }
}

bool exposed_fixed_piece(const SpatialContactShape& owner, std::size_t piece, const SweepResult& hit, bool first) {
    const auto position = pose(owner, hit.time);
    if (!position) return false;
    const auto& pieces = *owner.crush_pieces;
    const auto outward = scale({hit.normal.x, hit.normal.y, hit.normal_z.value_or(0)}, first ? 1 : -1);
    auto shape = owner;
    shape.front_hull = &pieces[piece].hull;
    const double plane = project_convex(convex_pose(shape, *position), outward)[1];
    const Vector witness{hit.x, hit.y, hit.z};
    const auto point = add(witness, scale(outward, plane - dot(witness, outward)));
    for (std::size_t i = 0; i < pieces.size(); ++i) {
        if (i == piece) continue;
        shape.front_hull = &pieces[i].hull;
        const auto hull = convex_pose(shape, *position);
        const double surface = project_convex(hull, outward)[1] - plane;
        if (surface < -2 * sweep_tolerance) continue;
        // A probe outside this surface must not enter another piece. Coincident
        // faces use the first piece, so overlapping housings cannot load twice there.
        const bool coincident = std::abs(surface) <= 2 * sweep_tolerance;
        if (coincident && i > piece) continue;
        const auto probe = coincident ? point : add(point, scale(outward, 4 * sweep_tolerance));
        if (std::all_of(hull.normals.begin(), hull.normals.end(), [&](const auto& axis) {
            const auto [low, high] = project_convex(hull, axis);
            const double value = dot(probe, axis);
            return low - sweep_tolerance <= value && value <= high + sweep_tolerance;
        })) return false;
    }
    return true;
}

SweepResult merged_crush_witness(const std::vector<SpatialPatch>& patches, const SpatialPatch& primary) {
    auto result = primary.hit;
    const auto point = [](const SweepResult& hit) -> Vector { return {hit.x, hit.y, hit.z}; };
    const auto normal = [](const SweepResult& hit) -> Vector { return {hit.normal.x, hit.normal.y, hit.normal_z.value_or(0)}; };
    const auto axis = normal(result);
    const double plane = dot(point(result), axis);
    unsigned dimension = 0;
    double weight = 0;
    Vector moment{};
    std::vector<std::array<double, 2>> intervals;
    for (const auto& patch : patches) {
        if (std::abs(patch.hit.time - result.time) > 2e-7 || dot(normal(patch.hit), axis) < 1 - 1e-10 ||
            std::abs(dot(point(patch.hit), axis) - plane) > 2e-6 || std::abs(patch.hit.depth - result.depth) > 2e-6 ||
            patch.dimension < dimension) continue;
        if (patch.dimension > dimension) {
            dimension = patch.dimension;
            weight = 0;
            moment = {};
            intervals.clear();
        }
        weight += patch.weight;
        moment = add(moment, scale(point(patch.hit), patch.weight));
        if (patch.hit.width > 0) intervals.push_back(patch.interval);
    }
    if (weight > 0) {
        const auto center = scale(moment, 1 / weight);
        result.x = center[0];
        result.y = center[1];
        result.z = center[2];
    }
    if (!intervals.empty()) {
        std::sort(intervals.begin(), intervals.end());
        auto [low, high] = intervals.front();
        result.width = 0;
        for (const auto& interval : intervals) {
            if (interval[0] <= high) high = std::max(high, interval[1]);
            else {
                result.width += high - low;
                low = interval[0];
                high = interval[1];
            }
        }
        result.width += high - low;
    }
    return result;
}

}  // namespace

SpatialFrontHull make_spatial_hull(const std::vector<std::array<double, 3>>& samples) {
    return hull_from_samples(samples);
}

namespace {

Vector hull_point(const Box& pose, Vector local) {
    return pose.at(sub(local, pose.local_center));
}

Vector local_direction(const Box& pose, Vector direction) {
    return {dot(pose.axes[0], direction), dot(pose.axes[1], direction), dot(pose.axes[2], direction)};
}

bool inside_patch(const std::vector<Vector>& boundary, Vector point, double margin = 1e-7) {
    for (std::size_t i = 0; i < boundary.size(); ++i) {
        const auto a = boundary[i], b = boundary[(i + 1) % boundary.size()];
        if (turn(a, b, point) <= margin * norm(sub(b, a))) return false;
    }
    return true;
}

bool has_patch_area(const std::vector<Vector>& polygon) {
    double twice_area = 0;
    for (std::size_t i = 2; i < polygon.size(); ++i) {
        twice_area += turn(polygon.front(), polygon[i - 1], polygon[i]);
    }
    return twice_area > 1e-18;
}

bool covered_by_contact_patches(const std::vector<std::vector<Vector>>& patches, const std::vector<Vector>& feature) {
    for (const auto& patch : patches) {
        if (std::all_of(feature.begin(), feature.end(), [&](Vector point) { return inside_patch(patch, point); })) return true;
    }
    if (patches.size() == 1) return false;

    // Test the entire feature with a small rim. A representation seam can lie inside it,
    // but a gap or exposed edge leaves some of the expanded footprint unsupported.
    std::vector<Vector> perimeter;
    for (const auto point : feature) for (const double dx : {-1e-7, 1e-7}) for (const double dy : {-1e-7, 1e-7}) {
        perimeter.push_back(add(point, {dx, dy, 0}));
    }
    std::vector<std::vector<Vector>> remaining{planar_hull(std::move(perimeter), 0)};
    for (const auto& patch : patches) {
        std::vector<std::vector<Vector>> uncovered;
        for (auto& fragment : remaining) {
            for (std::size_t i = 0; i < patch.size() && has_patch_area(fragment); ++i) {
                const auto origin = patch[i];
                const auto edge = sub(patch[(i + 1) % patch.size()], origin);
                const auto outside = scale(cross(edge, up), 1 / norm(edge));
                auto remainder = fragment;
                clip(remainder, origin, scale(outside, -1), 0);
                if (has_patch_area(remainder)) uncovered.push_back(std::move(remainder));
                clip(fragment, origin, outside, 0);
            }
        }
        if (uncovered.empty()) return true;
        remaining = std::move(uncovered);
    }
    return false;
}

std::vector<ConvexPose> posed_contact_pieces(SpatialContactShape shape, const Box& box) {
    if (!shape.crush_pieces) return {convex_pose(shape, box)};
    std::vector<ConvexPose> hulls;
    hulls.reserve(shape.crush_pieces->size());
    for (const auto& piece : *shape.crush_pieces) {
        shape.front_hull = &piece.hull;
        hulls.push_back(convex_pose(shape, box));
    }
    return hulls;
}

}  // namespace

std::optional<SpatialContactFace> spatial_contact_face(const SpatialContactShape& owner, const SpatialContactShape& incident,
    Vector outward, Vector witness) {
    // Construct a single contact plane on hulls that may be split by local crush or suspension clearance.
    const auto a = pose(owner, 0), b = pose(incident, 0);
    if (!a || !b) return std::nullopt;
    const auto horizontal = cross(up, outward);
    const double size = norm(horizontal);
    const auto across = size > 1e-9 ? scale(horizontal, 1 / size) : Vector{1, 0, 0};
    const auto along = cross(outward, across);
    const auto origin = hull_point(*a, {});
    const auto incident_origin = hull_point(*b, {});
    const bool compound = owner.crush_pieces || incident.crush_pieces;
    const auto project = [&](Vector point) { return Vector{dot(point, across), dot(point, along), 0}; };
    const auto plane_origin = project(origin);
    const auto anchor = sub(project(witness), plane_origin);
    double surface = 0, best = std::numeric_limits<double>::infinity();
    struct Candidate { double plane; std::vector<Vector> boundary; };
    std::vector<Candidate> candidates;
    for (const auto& hull : posed_contact_pieces(owner, *a)) {
        if (std::none_of(hull.normals.begin(), hull.normals.end(), [&](Vector normal) {
            return std::abs(dot(normal, outward)) >= 1 - 1e-10;
        })) continue;
        const double plane = project_convex(hull, outward)[1];
        const double error = std::abs(plane - dot(witness, outward));
        if (compound && error > 2 * sweep_tolerance) continue;
        auto boundary = support_polygon(hull, outward, across, along, plane);
        if (boundary.size() < 3) continue;
        for (auto& point : boundary) point = sub(point, plane_origin);
        if (error < best && inside_patch(boundary, anchor, compound ? -1e-8 : 1e-7)) {
            best = error;
            surface = plane;
        }
        candidates.push_back({plane, std::move(boundary)});
    }
    if (!std::isfinite(best)) return std::nullopt;
    SpatialContactFace face{local_direction(*a, outward), local_direction(*a, across), local_direction(*a, along),
        surface - dot(origin, outward), {}, {}, local_direction(*b, sub(witness, incident_origin))};
    // Include only the connected coplanar component around the actual contact witness.
    for (bool added = true; added;) {
        added = false;
        for (auto& candidate : candidates) {
            if (candidate.boundary.empty() || std::abs(candidate.plane - surface) > 2e-7) continue;
            if (inside_patch(candidate.boundary, anchor, -1e-8) ||
                std::any_of(face.patches.begin(), face.patches.end(), [&](const auto& patch) {
                    return !intersect_support(candidate.boundary, patch).empty();
                })) {
                face.patches.push_back(std::move(candidate.boundary));
                candidate.boundary.clear();
                added = true;
            }
        }
    }
    std::vector<Vector> projected_feature;
    for (const auto& hull : posed_contact_pieces(incident, *b)) {
        const double feature = project_convex(hull, outward)[0];
        if (compound && std::abs(feature - surface) > 2 * sweep_tolerance) continue;
        for (const auto point : hull.points) {
            if (std::abs(dot(point, outward) - feature) > 2e-7) continue;
            projected_feature.push_back(sub(project(point), plane_origin));
            face.incident_feature.push_back(local_direction(*b, sub(point, incident_origin)));
        }
    }
    if (projected_feature.empty() || !covered_by_contact_patches(face.patches, projected_feature)) return std::nullopt;
    return face;
}

bool retains_spatial_contact_face(const SpatialContactFace& face, const SpatialContactShape& owner,
    const SpatialContactShape& incident, double time) {
    const auto a = pose(owner, time), b = pose(incident, time);
    if (!a || !b) return false;
    const auto origin = hull_point(*a, {});
    const auto project = [&](Vector local) {
        const auto point = local_direction(*a, sub(hull_point(*b, local), origin));
        return Vector{dot(point, face.across), dot(point, face.along), 0};
    };
    if (face.patches.size() == 1) {
        return std::all_of(face.incident_feature.begin(), face.incident_feature.end(), [&](Vector local) {
            return inside_patch(face.patches.front(), project(local));
        });
    }
    std::vector<Vector> projected;
    projected.reserve(face.incident_feature.size());
    for (const auto local : face.incident_feature) projected.push_back(project(local));
    return covered_by_contact_patches(face.patches, projected);
}

std::optional<SpatialFaceGeometry> spatial_face_geometry(const SpatialContactFace& face, const SpatialContactShape& owner,
    const SpatialContactShape& incident, double time) {
    const auto a = pose(owner, time), b = pose(incident, time);
    if (!a || !b) return std::nullopt;
    const auto origin = hull_point(*a, {});
    const auto normal = sub(hull_point(*a, face.normal), origin);
    double separation = std::numeric_limits<double>::infinity();
    for (const auto local : face.incident_feature) {
        separation = std::min(separation, dot(sub(hull_point(*b, local), origin), normal) - face.plane);
    }
    const auto witness = hull_point(*b, face.incident_witness);
    const auto point = sub(witness, scale(normal, (dot(sub(witness, origin), normal) - face.plane) / 2));
    return SpatialFaceGeometry{normal, point, separation};
}

std::optional<std::array<double, 3>> spatial_contact_local_point(const SpatialContactShape& shape, std::array<double, 3> world_point) {
    const auto frame = pose(shape, 0);
    if (!frame) return std::nullopt;
    return local_direction(*frame, sub(world_point, hull_point(*frame, {})));
}

std::vector<std::array<std::array<double, 2>, 3>> spatial_piece_bounds(const SpatialContactShape& frame,
    const SpatialContactShape& other, std::array<double, 2> heights, std::optional<std::size_t> selected) {
    const auto base = pose(frame, 0), box = pose(other, 0);
    if (!base || !box) return {};
    const auto origin = hull_point(*base, {});
    std::vector<std::array<std::array<double, 2>, 3>> result;
    std::size_t index = 0;
    for (const auto& hull : posed_contact_pieces(other, *box)) {
        if (selected && index++ != *selected) continue;
        std::vector<Vector> points;
        points.reserve(hull.points.size());
        for (const auto& point : hull.points) points.push_back(local_direction(*base, sub(point, origin)));
        std::array<std::array<double, 2>, 3> bounds;
        bounds.fill({std::numeric_limits<double>::infinity(), -std::numeric_limits<double>::infinity()});
        const auto include = [&](const Vector& point) {
            for (std::size_t axis = 0; axis < 3; ++axis) {
                bounds[axis] = {std::min(bounds[axis][0], point[axis]), std::max(bounds[axis][1], point[axis])};
            }
        };
        // The cross-section of a convex piece is spanned by its vertices in the slab and by where segments
        // between vertices cross either height.
        for (std::size_t i = 0; i < points.size(); ++i) {
            const auto& first = points[i];
            if (first[2] >= heights[0] && first[2] <= heights[1]) include(first);
            for (std::size_t j = i + 1; j < points.size(); ++j) {
                const auto& second = points[j];
                for (const double height : heights) {
                    if ((first[2] - height) * (second[2] - height) >= 0) continue;
                    const double fraction = (height - first[2]) / (second[2] - first[2]);
                    include(add(first, scale(sub(second, first), fraction)));
                }
            }
        }
        if (bounds[2][1] - bounds[2][0] > 1e-6) result.push_back(bounds);
    }
    return result;
}

SpatialFaceFootprint spatial_face_footprint(const SpatialContactFace& face, const SpatialContactShape& owner,
    const SpatialContactShape& incident, double time) {
    SpatialFaceFootprint footprint{
        {{{owner.body.width / 2, -owner.body.width / 2}, {incident.body.width / 2, -incident.body.width / 2}}},
        {{{owner.body.height, 0}, {incident.body.height, 0}}},
    };
    auto& spans = footprint.height;
    const auto a = pose(owner, time), b = pose(incident, time);
    if (!a || !b) return footprint;
    const auto origin = hull_point(*a, {});
    const auto sample = [&](Vector vertex, Vector point, std::array<bool, 2> use) {
        const auto local = local_direction(*a, sub(point, origin));
        const double distance = dot(local, face.normal) - face.plane;
        const auto surface = sub(local, scale(face.normal, distance));
        const double heights[] = {std::clamp(surface[2], 0.0, owner.body.height), std::clamp(vertex[2], 0.0, incident.body.height)};
        const double lateral[] = {std::clamp(surface[1], -owner.body.width / 2, owner.body.width / 2),
            std::clamp(vertex[1], -incident.body.width / 2, incident.body.width / 2)};
        for (std::size_t side = 0; side < spans.size(); ++side) {
            if (!use[side]) continue;
            spans[side][0] = std::min(spans[side][0], heights[side]);
            spans[side][1] = std::max(spans[side][1], heights[side]);
            footprint.lateral[side][0] = std::min(footprint.lateral[side][0], lateral[side]);
            footprint.lateral[side][1] = std::max(footprint.lateral[side][1], lateral[side]);
        }
    };
    for (const auto& vertex : face.incident_feature) sample(vertex, hull_point(*b, vertex), {true, true});
    const std::array edge{spans[0][1] - spans[0][0] <= 1e-8, spans[1][1] - spans[1][0] <= 1e-8};
    if (!edge[0] && !edge[1]) return footprint;

    // A sloped plate can first touch along a horizontal edge. Use the end face
    // attached to that edge as the imprint footprint, excluding other pieces.
    const auto normal = sub(hull_point(*a, face.normal), origin);
    const auto incident_origin = hull_point(*b, {});
    const double direction = dot(normal, b->axes[0]) < 0 ? 1 : -1;
    const auto pieces = posed_contact_pieces(incident, *b);
    double support = std::numeric_limits<double>::infinity();
    for (const auto& piece : pieces) support = std::min(support, project_convex(piece, normal)[0]);
    for (const auto& piece : pieces) {
        if (project_convex(piece, normal)[0] - support > 2 * sweep_tolerance) continue;
        const double end = project_convex(piece, scale(b->axes[0], direction))[1];
        for (const auto& point : piece.points) {
            if (end - direction * dot(point, b->axes[0]) <= 2e-7) {
                sample(local_direction(*b, sub(point, incident_origin)), point, edge);
            }
        }
    }
    return footprint;
}

SpatialFrontHull make_spatial_front(const SweepBody& body, std::size_t declared_bands) {
    SpatialFrontHull hull;
    if (!body.vertex_count || body.height <= 0) return hull;
    std::vector<Vector> samples;
    const auto ring = [&](const double* outline, std::size_t count, double z) {
        for (std::size_t i = 0; i < count; ++i) samples.push_back({outline[2 * i], outline[2 * i + 1], z});
    };
    if (declared_bands && body.front_bands && body.front_bands->size() >= declared_bands) {
        const auto& bands = *body.front_bands;
        ring(bands.front().outline.data(), bands.front().outline.size() / 2, 0);
        for (std::size_t i = 0; i < declared_bands; ++i) ring(bands[i].outline.data(), bands[i].outline.size() / 2, bands[i].upper);
        const auto& last = bands[declared_bands - 1];
        if (last.upper < body.height) ring(last.outline.data(), last.outline.size() / 2, body.height);
    } else {
        ring(body.outline, body.vertex_count, 0);
        ring(body.outline, body.vertex_count, body.height);
    }
    return hull_from_samples(samples);
}

namespace {

bool covered_height_face(const SpatialFrontHull& piece, const SpatialFrontHull& adjacent, double z) {
    std::size_t count = 0;
    for (const auto point : piece.points) {
        if (std::abs(point[2] - z) > 1e-9) continue;
        ++count;
        for (const auto axis : adjacent.face_normals) {
            const double at = dot(point, axis);
            const auto outside = [&](bool above) {
                return std::all_of(adjacent.points.begin(), adjacent.points.end(), [&](Vector vertex) {
                    const double delta = dot(vertex, axis) - at;
                    return above ? delta < -1e-9 : delta > 1e-9;
                });
            };
            if (outside(true) || outside(false)) return false;
        }
    }
    return count >= 3;
}

SpatialHullPieces make_layered_crush(const SweepBody& body, const LongitudinalCrush& crush,
    const FrontPlanform* front, const std::vector<FrontPlanformBand>* bands) {
    const auto outline = front ? front->outline(body.length, body.width, {}) : FrontPlanform::Outline{};
    const auto rectangle = LongitudinalCrush{}.outline(body.length, body.width);
    const auto rings = front && bands ? front_sweep_bands(*front, *bands, body.length, body.width, body.height, {}) :
        std::vector<FrontSweepBand>{};
    auto shell = body;
    shell.outline = front ? outline.data() : rectangle.data();
    shell.vertex_count = front ? outline.size() / 2 : rectangle.size() / 2;
    shell.front_bands = rings.empty() ? nullptr : &rings;
    const auto hull = make_spatial_front(shell, bands ? bands->size() : 0);
    if (hull.points.empty()) return {};
    struct Plane { Vector normal; double offset; };
    std::array<std::vector<Plane>, 2> ends;
    for (const auto axis : hull.face_normals) {
        if (std::abs(axis[0]) < 1e-9) continue;
        const auto forward = axis[0] > 0 ? axis : scale(axis, -1);
        const auto fore = std::max_element(hull.points.begin(), hull.points.end(), [&](Vector a, Vector b) { return dot(a, forward) < dot(b, forward); });
        const auto back = std::min_element(hull.points.begin(), hull.points.end(), [&](Vector a, Vector b) { return dot(a, forward) < dot(b, forward); });
        ends[0].push_back({forward, dot(*fore, forward)});
        ends[1].push_back({scale(forward, -1), -dot(*back, forward)});
    }
    const auto sections = crush.height_sections(body.height);
    std::vector<double> stations{-body.width / 2, body.width / 2};
    for (const auto& section : sections) {
        for (const auto& profile : section.profile.depth_profiles) for (const auto& knot : profile) stations.push_back(knot[0]);
        for (const bool forward : {true, false}) {
            const auto face = section.profile.local_face(forward, body.width);
            if (face) stations.insert(stations.end(), face->begin(), face->end());
        }
    }
    std::sort(stations.begin(), stations.end());
    stations.erase(std::unique(stations.begin(), stations.end(), [](double a, double b) { return b - a < 1e-9; }), stations.end());
    SpatialHullPieces result;
    std::vector<std::optional<std::size_t>> previous_layer(stations.size() - 1);
    for (const auto& [lower, upper, profile] : sections) {
        const auto slab = clip_hull(clip_hull(hull.points, {0, 0, -1}, -lower), {0, 0, 1}, upper);
        std::optional<std::size_t> previous_piece;
        for (std::size_t i = 0; i + 1 < stations.size(); ++i) {
            const double low = stations[i], high = stations[i + 1];
            auto vertices = clip_hull(clip_hull(slab, {0, -1, 0}, -low), {0, 1, 0}, high);
            for (const bool forward : {true, false}) {
                const double depth = profile.depth_at(forward, body.width, low);
                const double slope = (profile.depth_at(forward, body.width, high) - depth) / (high - low);
                if (depth > 0 || slope != 0) {
                    // Offset each original end plane longitudinally. Inset and
                    // sloped surfaces shorten from their own skin coordinates.
                    for (const auto& plane : ends[forward ? 0 : 1]) {
                        const double longitudinal = std::abs(plane.normal[0]);
                        auto normal = plane.normal;
                        normal[1] += slope * longitudinal;
                        vertices = clip_hull(std::move(vertices), normal, plane.offset - longitudinal * (depth - slope * low));
                    }
                }
            }
            auto piece = hull_from_samples(vertices);
            const auto below = std::exchange(previous_layer[i], std::nullopt);
            if (piece.points.empty()) {
                previous_piece.reset();
                continue;
            }
            SpatialHullPiece part{std::move(piece)};
            if (previous_piece) {
                part.lateral_seams[0] = true;
                result[*previous_piece].lateral_seams[1] = true;
            }
            if (below) {
                part.vertical_seams[0] = covered_height_face(part.hull, result[*below].hull, lower);
                result[*below].vertical_seams[1] = covered_height_face(result[*below].hull, part.hull, lower);
            }
            previous_piece = previous_layer[i] = result.size();
            result.push_back(std::move(part));
        }
    }
    return result;
}

}  // namespace

SpatialHullPieces make_spatial_crush(const SweepBody& body, const LongitudinalCrush& crush,
    const FrontPlanform* front, const std::vector<FrontPlanformBand>* bands) {
    if (!crush.height_layers.empty()) return make_layered_crush(body, crush, front, bands);
    const auto local_front = crush.local_face(true, body.width), local_rear = crush.local_face(false, body.width);
    if (!crush.has_local_face(true, body.width) && !crush.has_local_face(false, body.width)) return {};
    if (!front) {
        // A box needs no polyhedron clipping. Extrude its already convex planar sections.
        const auto generated = body.front_bands ? std::vector<FrontSweepBand>{} :
            localized_box_bands(body.length, body.width, body.height, crush);
        const auto& sections = body.front_bands ? *body.front_bands : generated;
        SpatialHullPieces pieces;
        for (const auto& band : sections) {
            for (const auto& section : band.pieces) {
                auto& piece = pieces.emplace_back();
                auto& hull = piece.hull;
                hull.face_normals.push_back(up);
                hull.edge_directions.push_back(up);
                for (std::size_t i = 0; i + 1 < section.vertices.size(); i += 2) {
                    const double x = section.vertices[i], y = section.vertices[i + 1];
                    hull.points.push_back({x, y, band.lower});
                    hull.points.push_back({x, y, band.upper});
                    const auto j = (i + 2) % section.vertices.size();
                    const Vector edge{section.vertices[j] - x, section.vertices[j + 1] - y, 0};
                    include_direction(hull.edge_directions, edge);
                    include_direction(hull.face_normals, cross(edge, up));
                }
                for (const auto seam : section.seams) piece.lateral_seams[seam.y < 0 ? 0 : 1] = true;
            }
        }
        return pieces;
    }
    const auto envelope = crush.envelope(body.width);
    const auto authored_outline = front->outline(body.length, body.width, envelope);
    auto solid = body;
    solid.outline = authored_outline.data();
    solid.vertex_count = authored_outline.size() / 2;
    const auto authored_bands = bands ? front_sweep_bands(*front, *bands, body.length, body.width, body.height, envelope)
        : std::vector<FrontSweepBand>{};
    solid.front_bands = authored_bands.empty() ? nullptr : &authored_bands;
    const auto base = make_spatial_front(solid, bands ? bands->size() : 0);
    if (base.points.empty()) return {};

    const double half = body.width / 2;
    std::vector<double> stations{-half, half};
    for (const auto& face : {local_front, local_rear}) {
        if (face) stations.insert(stations.end(), face->begin(), face->end());
    }
    for (const auto& profile : crush.depth_profiles) for (const auto& knot : profile) stations.push_back(knot[0]);
    std::sort(stations.begin(), stations.end());
    stations.erase(std::unique(stations.begin(), stations.end(),
        [](double a, double b) { return b - a < 1e-9; }), stations.end());
    SpatialHullPieces pieces;
    std::size_t previous = stations.size();
    // Front depths are measured from the shell face, which an inset (or a longer shell box) puts behind the box end.
    const double front_end = body.length / 2 - (front->front_inset + front->rear_outset);
    for (std::size_t i = 0; i + 1 < stations.size(); ++i) {
        const double low = stations[i], high = stations[i + 1], middle = (low + high) / 2;
        auto points = clip_hull(base.points, {0, -1, 0}, -low);
        points = clip_hull(std::move(points), {0, 1, 0}, high);
        const auto cut_end = [&](const auto& face, double depth, double direction) {
            if (!face) return;
            const auto [start, right, left, end] = *face;
            if (middle < start || middle > end) return;
            double slope = 0, intercept = depth;
            if (middle < right) {
                slope = depth / (right - start);
                intercept = -slope * start;
            } else if (middle > left) {
                slope = -depth / (end - left);
                intercept = -slope * end;
            }
            points = clip_hull(std::move(points), {direction, slope, 0}, (direction > 0 ? front_end : body.length / 2) - intercept);
        };
        const auto cut_profile = [&](bool forward, double direction) {
            const double depth = crush.depth_at(forward, body.width, low);
            const double slope = (crush.depth_at(forward, body.width, high) - depth) / (high - low);
            points = clip_hull(std::move(points), {direction, slope, 0}, (direction > 0 ? front_end : body.length / 2) - depth + slope * low);
        };
        if (!crush.depth_profiles[0].empty()) cut_profile(true, 1);
        else cut_end(local_front, crush.front, 1);
        if (!crush.depth_profiles[1].empty()) cut_profile(false, -1);
        else cut_end(local_rear, crush.rear, -1);
        auto hull = hull_from_samples(points);
        if (hull.points.empty()) continue;
        const bool joined = previous + 1 == i;
        if (joined) pieces.back().lateral_seams[1] = true;
        pieces.push_back({std::move(hull), {joined, false}});
        previous = i;
    }
    return pieces;
}

SpatialFrontHull make_sprung_chassis_hull(double front, double rear, double width, double height,
    std::array<double, 2> clearances) {
    const auto [front_floor, rear_floor] = clearances;
    const double span = front + rear;
    const double rise = front_floor - rear_floor;
    SpatialFrontHull hull;
    for (const auto y : {-width / 2, width / 2}) {
        hull.points.push_back({-rear, y, rear_floor});
        hull.points.push_back({front, y, front_floor});
        hull.points.push_back({-rear, y, height});
        hull.points.push_back({front, y, height});
    }
    hull.face_normals = {{1, 0, 0}, {0, 1, 0}, {0, 0, 1}, {-rise, 0, span}};
    hull.edge_directions = {{1, 0, 0}, {0, 1, 0}, {0, 0, 1}, {span, 0, rise}};
    return hull;
}

SpatialHullPieces make_profiled_sprung_chassis(const SweepBody& body, const SpatialFrontHull* loft,
    const SpatialHullPieces* localized, double floor_at_origin, double floor_grade) {
    SpatialHullPieces result;
    const Vector floor{floor_grade, 0, -1};
    const auto append = [&](SpatialHullPiece piece) {
        if (std::any_of(piece.hull.points.begin(), piece.hull.points.end(),
            [&](Vector point) { return dot(point, floor) > -floor_at_origin + 1e-10; })) {
            piece.hull = hull_from_samples(clip_hull(std::move(piece.hull.points), floor, -floor_at_origin));
        }
        if (!piece.hull.points.empty()) result.push_back(std::move(piece));
    };
    if (loft) append({*loft});
    if (localized) for (const auto& piece : *localized) append(piece);
    if (loft || localized) return result;

    struct Layer { double lower, upper; std::size_t first, end; };
    std::vector<Layer> layers;
    const auto prism = [&](const double* outline, std::size_t count, double low, double high, std::array<bool, 2> seams) {
        std::vector<Vector> vertices;
        vertices.reserve(2 * count);
        for (std::size_t i = 0; i < count; ++i) {
            vertices.push_back({outline[2 * i], outline[2 * i + 1], low});
            vertices.push_back({outline[2 * i], outline[2 * i + 1], high});
        }
        append({hull_from_samples(vertices), seams});
    };
    if (body.front_bands) {
        for (const auto& band : *body.front_bands) {
            if (band.upper <= floor_at_origin - std::abs(floor_grade) * body.length / 2) continue;
            const auto first = result.size();
            if (band.pieces.empty()) prism(band.outline.data(), band.outline.size() / 2, band.lower, band.upper, {});
            else for (const auto& piece : band.pieces) {
                std::array<bool, 2> seams{};
                for (const auto seam : piece.seams) seams[seam.y < 0 ? 0 : 1] = true;
                prism(piece.vertices.data(), piece.vertices.size() / 2, band.lower, band.upper, seams);
            }
            if (result.size() != first) layers.push_back({band.lower, band.upper, first, result.size()});
        }
    } else if (body.vertex_count) {
        prism(body.outline, body.vertex_count, 0, body.height, {});
    }
    for (std::size_t i = 1; i < layers.size(); ++i) {
        const auto [lower, upper, first, end] = layers[i - 1];
        const auto& next = layers[i];
        if (next.lower != upper) continue;
        for (auto a = first; a < end; ++a) for (auto b = next.first; b < next.end; ++b) {
            result[a].vertical_seams[1] |= covered_height_face(result[a].hull, result[b].hull, upper);
            result[b].vertical_seams[0] |= covered_height_face(result[b].hull, result[a].hull, upper);
        }
    }
    return result;
}

double ArticulationRoadStrip::station(double x, double y) const noexcept {
    return (x - origin[0]) * forward.x + (y - origin[1]) * forward.y;
}

std::array<double, 2> ArticulationRoadStrip::step_bounds(std::size_t span) const noexcept {
    for (const auto& extent : step_extents) if (extent.span == span) return {extent.right, extent.left};
    return {-step_half_width, step_half_width};
}

std::size_t ArticulationRoadStrip::span_at(double along) const noexcept {
    return std::upper_bound(stations.begin() + 1, stations.end() - 1, along,
        [](double value, const auto& sample) { return value < sample[0]; }) - stations.begin() - 1;
}

std::size_t ArticulationRoadStrip::motion_span_at(double along, double station_speed) const noexcept {
    const auto span = span_at(along);
    // A chassis reference can reach a grade break within the chord solve's position tolerance.
    const double tolerance = std::max(1e-10, 4 * std::numeric_limits<double>::epsilon() * std::abs(along));
    if (station_speed < 0 && span > 0 && along - stations[span][0] <= tolerance) return span - (vertical_span(span - 1) ? 2 : 1);
    if (station_speed > 0 && span + 2 < stations.size() && stations[span + 1][0] - along <= tolerance) {
        return span + (vertical_span(span + 1) ? 2 : 1);
    }
    return span;
}

ArticulationRoadPlane ArticulationRoadStrip::plane(std::size_t span) const noexcept {
    const auto [along, height] = stations[span];
    const auto [next_along, next_height] = stations[span + 1];
    const double grade = (next_height - height) / (next_along - along);
    return {{origin[0] + along * forward.x, origin[1] + along * forward.y, height},
        {grade * forward.x - bank * forward.y, grade * forward.y + bank * forward.x}, from_boundaries};
}

ArticulationRoadSupport ArticulationRoadStrip::support(const SweepBody& body, PlaneVector arm, PlaneVector extra_speed) const noexcept {
    const double x = body.x + arm.x, y = body.y + arm.y;
    const double along = station(x, y);
    const double vx = body.vx - arm.y * body.yaw_rate + extra_speed.x;
    const double vy = body.vy + arm.x * body.yaw_rate + extra_speed.y;
    const auto index = span_at(along), entering = motion_span_at(along, vx * forward.x + vy * forward.y);
    const auto position = plane(entering + 2 == index && along == stations[index][0] ? entering : index);
    const auto direction = plane(entering);
    return {position.height(x, y), direction.gradient, -direction.gradient.x * arm.y + direction.gradient.y * arm.x};
}

TrailerRoadChord trailer_road_chord(const ArticulationRoadStrip& road, const SweepBody& trailer, double axle,
    double hitch, std::array<double, 2> support_offsets) noexcept {
    const double c = std::cos(trailer.yaw), s = std::sin(trailer.yaw);
    const auto support_at = [&](double along, double longitudinal_speed) {
        const auto tyre = [&](double side) {
            return road.support(trailer, {along * c - side * s, along * s + side * c},
                {longitudinal_speed * c, longitudinal_speed * s});
        };
        const auto a = tyre(support_offsets[0]);
        if (support_offsets[0] == support_offsets[1]) return a;
        const auto b = tyre(support_offsets[1]);
        return ArticulationRoadSupport{(a.height + b.height) / 2,
            {(a.gradient.x + b.gradient.x) / 2, (a.gradient.y + b.gradient.y) / 2}, (a.yaw_arm + b.yaw_arm) / 2};
    };
    const auto support = support_at(axle, 0);
    const double arm = hitch - axle;
    auto pin = support_at(hitch, 0);
    double angle = std::atan((pin.height - support.height) / arm);
    double lower = -std::acos(0.0), upper = -lower;
    const auto derivative = [&](const ArticulationRoadSupport& end, double cosine, double sine) {
        return arm * (cosine + (c * end.gradient.x + s * end.gradient.y) * sine);
    };
    for (int i = 0; i < 40; ++i) {
        const double cosine = std::cos(angle), sine = std::sin(angle);
        pin = support_at(axle + arm * cosine, 0);
        const double error = support.height + arm * sine - pin.height;
        if (std::abs(error) < 1e-11) break;
        if (error > 0) upper = angle;
        else lower = angle;
        const double slope = derivative(pin, cosine, sine);
        const double candidate = angle - error / slope;
        angle = slope > 0 && candidate > lower && candidate < upper ? candidate : (lower + upper) / 2;
    }

    const double cosine = std::cos(angle), sine = std::sin(angle);
    const double projected_pin = axle + arm * cosine;
    TrailerRoadPitch pitch{angle, 0, axle};
    // At a kink, the pin's pitch motion can change which one-sided grade applies.
    for (int i = 0; i < 6; ++i) {
        pin = support_at(projected_pin, -arm * sine * pitch.rate);
        const double slope = derivative(pin, cosine, sine);
        const double inverse = slope > 1e-9 ? 1 / slope : 0;
        pitch.rate_gradient = {(pin.gradient.x - support.gradient.x) * inverse, (pin.gradient.y - support.gradient.y) * inverse};
        pitch.rate_yaw_arm = (pin.yaw_arm - support.yaw_arm) * inverse;
        const double next = pitch.rate_at({trailer.vx, trailer.vy}, trailer.yaw_rate);
        const bool converged = std::abs(next - pitch.rate) < 1e-12;
        pitch.rate = next;
        if (converged) break;
    }
    return {support, pitch};
}

TrailerTandemChord trailer_tandem_road_chord(const ArticulationRoadStrip& road, const SweepBody& trailer, double axle,
    double hitch, std::array<double, 2> support_offsets, const TrailerTandemSpec& tandem, double axle_load) noexcept {
    const double c = std::cos(trailer.yaw), s = std::sin(trailer.yaw), arm = hitch - axle, half = tandem.spacing / 2;
    const double preload = axle_load / (2 * tandem.axle_stiffness);
    const auto tyre = [&](double station, double side, double longitudinal_speed) {
        return road.support(trailer, {station * c - side * s, station * s + side * c},
            {longitudinal_speed * c, longitudinal_speed * s});
    };
    const auto sample = [&](double station, double longitudinal_speed) {
        const auto a = tyre(station, support_offsets[0], longitudinal_speed);
        const auto b = tyre(station, support_offsets[1], longitudinal_speed);
        return ArticulationRoadSupport{(a.height + b.height) / 2,
            {(a.gradient.x + b.gradient.x) / 2, (a.gradient.y + b.gradient.y) / 2}, (a.yaw_arm + b.yaw_arm) / 2};
    };
    struct TangentChord {
        ArticulationRoadSupport root, pin;
        std::array<double, 2> road_heights;
        double support_slope, equation_slope, front_fraction;
    };
    const auto chord_at = [&](double angle, double rate) {
        const double cosine = std::cos(angle), sine = std::sin(angle);
        const auto front = sample(axle + half * cosine, -half * sine * rate);
        const auto rear = sample(axle - half * cosine, half * sine * rate);
        const auto pin = sample(axle + arm * cosine, -arm * sine * rate);
        const double a = front.height - half * sine, b = rear.height + half * sine;
        const double front_slope = -half * (cosine + (front.gradient.x * c + front.gradient.y * s) * sine);
        const double rear_slope = half * (cosine + (rear.gradient.x * c + rear.gradient.y * s) * sine);
        const double fraction = std::clamp(0.5 + (a - b) / (4 * preload), 0.0, 1.0);
        const double weight = fraction == 0 ? 0 : fraction == 1 ? 1 : 0.5;
        // Both springs carry load until the lower axle uses its available extension.
        // The loaded spring then carries the prescribed axle-group reaction on its own.
        const double elevation = std::max({(a + b) / 2, a - preload, b - preload});
        const auto blend = [weight](double front, double rear) { return front * weight + rear * (1 - weight); };
        const ArticulationRoadSupport root{elevation, {blend(front.gradient.x, rear.gradient.x),
            blend(front.gradient.y, rear.gradient.y)}, blend(front.yaw_arm, rear.yaw_arm)};
        const double support_slope = blend(front_slope, rear_slope);
        return TangentChord{root, pin, {front.height, rear.height}, support_slope,
            support_slope + arm * (cosine + (c * pin.gradient.x + s * pin.gradient.y) * sine), fraction};
    };

    const auto flat = chord_at(0, 0);
    double angle = std::atan((flat.pin.height - flat.root.height) / arm);
    double lower = -std::acos(0.0), upper = -lower;
    for (int i = 0; i < 40; ++i) {
        const auto chord = chord_at(angle, 0);
        const double error = chord.root.height + arm * std::sin(angle) - chord.pin.height;
        if (std::abs(error) < 1e-11) break;
        if (error > 0) upper = angle;
        else lower = angle;
        const double candidate = angle - error / chord.equation_slope;
        angle = chord.equation_slope > 0 && candidate > lower && candidate < upper ? candidate : (lower + upper) / 2;
    }

    TrailerRoadPitch pitch{angle, 0, axle};
    auto chord = chord_at(angle, 0);
    for (int i = 0; i < 6; ++i) {
        chord = chord_at(angle, pitch.rate);
        const double inverse = chord.equation_slope > 1e-9 ? 1 / chord.equation_slope : 0;
        pitch.rate_gradient = {(chord.pin.gradient.x - chord.root.gradient.x) * inverse,
            (chord.pin.gradient.y - chord.root.gradient.y) * inverse};
        pitch.rate_yaw_arm = (chord.pin.yaw_arm - chord.root.yaw_arm) * inverse;
        const double next = pitch.rate_at({trailer.vx, trailer.vy}, trailer.yaw_rate);
        const bool converged = std::abs(next - pitch.rate) < 1e-12;
        pitch.rate = next;
        if (converged) break;
    }
    auto root = chord.root;
    root.gradient.x += chord.support_slope * pitch.rate_gradient.x;
    root.gradient.y += chord.support_slope * pitch.rate_gradient.y;
    root.yaw_arm += chord.support_slope * pitch.rate_yaw_arm;
    const double elevation_change = half * std::sin(angle);
    TrailerTandemState axles{{
        {axle + half, chord.road_heights[0], std::max(-preload, chord.road_heights[0] - root.height - elevation_change), chord.front_fraction},
        {axle - half, chord.road_heights[1], std::max(-preload, chord.road_heights[1] - root.height + elevation_change), 1 - chord.front_fraction},
    }};
    return {{root, pitch}, axles};
}

TrailerTandemAxleMotion trailer_tandem_axle_motion(const ArticulationRoadStrip& road, const SweepBody& trailer,
    const TrailerRoadPitch& pitch, const TrailerRollState& roll, double station, const TrailerTandemSpec& tandem,
    double nominal_axle_group_load) noexcept {
    const double c = std::cos(trailer.yaw), s = std::sin(trailer.yaw);
    // The sprung roll model shares an axle load between the wheel pair. Once
    // rocking, sample the supporting outside tyre instead of averaging both.
    const auto pivot = roll.phase == TrailerRollPhase::suspension ? std::array{0.0, 0.0} : roll.contact_pivot();
    const auto center = pitch.point(roll, {station, pivot[0], pivot[1]});
    const double half_track = roll.phase == TrailerRollPhase::suspension ? roll.axle_track / 2 : 0;
    const double side = half_track * std::cos(roll.road_bank), bank_height = half_track * std::sin(roll.road_bank);
    const auto sample = [&](double sign) {
        const auto tyre = pitch.point(roll, {station, pivot[0] + sign * side, pivot[1] + sign * bank_height});
        const double along = -(tyre[2] - pitch.axis_height) * pitch.rate;
        const PlaneVector extra{c * along, s * along};
        const auto deck = road.support(trailer, {c * tyre[0] - s * tyre[1], s * tyre[0] + c * tyre[1]}, extra);
        const double deck_speed = deck.gradient.x * (trailer.vx + extra.x) + deck.gradient.y * (trailer.vy + extra.y) +
            deck.yaw_arm * trailer.yaw_rate;
        return std::array{deck.height, deck_speed};
    };
    const auto left = sample(1), right = half_track ? sample(-1) : left;
    const double preload = nominal_axle_group_load / (2 * tandem.axle_stiffness);
    const double road_height = (left[0] + right[0]) / 2;
    const double deflection = road_height - trailer.z - center[2];
    const double compression = preload + deflection;
    const double speed = (left[1] + right[1]) / 2 - trailer.vz - center[0] * pitch.rate;
    const double normal = compression > 0 ? std::max(0.0, tandem.axle_stiffness * compression + tandem.dynamics->axle_damping * speed) : 0;
    return {{station, road_height, std::max(-preload, deflection), normal / nominal_axle_group_load},
        compression, speed, center[0], normal};
}

bool TrailerUnsprungSpec::valid(double axle_group_load) const noexcept {
    return mass_per_axle > 0 && 2 * 9.81 * mass_per_axle < axle_group_load && tyre_stiffness > 0 && tyre_damping >= 0 &&
        std::isfinite(1 / mass_per_axle) && std::isfinite(tyre_stiffness / mass_per_axle) && std::isfinite(tyre_damping / mass_per_axle) &&
        std::isfinite(axle_group_load / tyre_stiffness) &&
        (roll_inertia == 0 || (roll_inertia > 0 && std::isfinite(roll_inertia) && std::isfinite(1 / roll_inertia))) &&
        (tyre_radius == 0 || (std::isfinite(tyre_radius) && tyre_radius > axle_group_load / (2 * tyre_stiffness)));
}

double TrailerAxleGeometry::Edge::load(const TrailerUnsprungSpec& spec, double axle_rate,
    PlaneVector velocity_change, double yaw_change, double roll_change) const noexcept {
    const spatial::Vector velocity{hub_velocity[0] + velocity_change.x + yaw_arm.x * yaw_change + roll_arm[0] * roll_change,
        hub_velocity[1] + velocity_change.y + yaw_arm.y * yaw_change + roll_arm[1] * roll_change,
        hub_velocity[2] + axle_rate + roll_arm[2] * roll_change};
    return std::max(0.0, (spec.tyre_stiffness * compression - spec.tyre_damping * spatial::dot(normal, velocity)) / 2);
}

std::array<double, 2> TrailerAxleGeometry::tread_offsets(double elevation, const TrailerUnsprungSpec& spec,
    double axle_group_load) const noexcept {
    const double preload = axle_group_load / (2 * spec.tyre_stiffness);
    const auto tread = [&](const Wheel& wheel) { return std::max(-preload, wheel.road_height - wheel.height_offset - elevation); };
    return {tread(wheels[0]), tread(wheels[1])};
}

std::array<double, 2> TrailerAxleGeometry::tyre_loads(double elevation, double rate, const TrailerUnsprungSpec& spec,
    double axle_group_load, PlaneVector velocity_change, double yaw_change, double roll_change) const noexcept {
    const double preload = axle_group_load / (2 * spec.tyre_stiffness);
    const auto load = [&](const Wheel& wheel) {
        const double compression = preload + wheel.road_height - wheel.height_offset - elevation;
        const double road_rate = wheel.road_rate + wheel.road_gradient.x * velocity_change.x +
            wheel.road_gradient.y * velocity_change.y + wheel.road_yaw_arm * yaw_change;
        return compression > 0 ? std::max(0.0, (spec.tyre_stiffness * compression +
            spec.tyre_damping * (road_rate - wheel.offset_rate - rate + wheel.compression_roll_arm * roll_change)) / 2) : 0;
    };
    return {load(wheels[0]), load(wheels[1])};
}

namespace {

std::optional<TrailerAxleGeometry::Edge> tyre_road_edge(const ArticulationRoadStrip& road, const TrailerTyreEdges& tyres,
    spatial::Vector hub, spatial::Vector velocity, PlaneVector yaw_arm) noexcept {
    using namespace spatial;
    std::optional<TrailerAxleGeometry::Edge> contact;
    const double along = road.station(hub[0], hub[1]);
    const Vector left{-road.forward.y, road.forward.x, 0};
    const Vector crown{left[0], left[1], road.bank};
    const double across = (hub[0] - road.origin[0]) * left[0] + (hub[1] - road.origin[1]) * left[1];
    for (const auto span : tyres.spans) {
        const auto [station, before] = road.stations[span];
        const double after = road.stations[span + 1][1];
        const double high = std::max(before, after), low = std::min(before, after);
        const double sign = after > before ? -1 : 1;
        const double lateral_gap = (along - station) * sign;
        if (!(lateral_gap > 0 && lateral_gap < tyres.radius && high - low < tyres.radius)) continue;
        const Vector lip{road.origin[0] + station * road.forward.x, road.origin[1] + station * road.forward.y, high};
        const auto [right, limit_left] = road.step_bounds(span);
        const double top = high + road.bank * across;
        const double bottom = low + road.bank * across;
        if (hub[2] < bottom) continue;
        const bool against_face = hub[2] <= top;
        const double edge_station = against_face ? across : dot(sub(hub, lip), crown) / dot(crown, crown);
        if (edge_station < right || edge_station > limit_left) continue;
        auto point = add(lip, scale(crown, edge_station));
        if (against_face) point[2] = hub[2];
        const auto delta = sub(hub, point);
        const double distance = norm(delta);
        const double compression = tyres.radius - distance;
        if (compression <= 0 || (contact && contact->compression >= compression)) continue;
        const Vector normal = distance > 1e-12 ? scale(delta, 1 / distance) : Vector{sign * road.forward.x, sign * road.forward.y, 0};
        contact = TrailerAxleGeometry::Edge{point, normal, velocity, yaw_arm, compression};
    }
    return contact;
}

}  // namespace

TrailerAxleGeometry trailer_unsprung_axle_geometry(const ArticulationRoadStrip& road, const SweepBody& trailer,
    const TrailerRoadPitch& pitch, const TrailerRollState& roll, double station, std::optional<TrailerTyreEdges> edges,
    std::optional<AxleRollMotion> axle_roll) noexcept {
    const double c = std::cos(trailer.yaw), s = std::sin(trailer.yaw);
    const auto center = pitch.point(roll, {station, roll.axle_offset[0], roll.axle_offset[1]});
    const double arm = center[0] - pitch.axle;
    const double roll_rate = roll.phase == TrailerRollPhase::suspension ? 0 : roll.rate;
    const auto pivot = roll.contact_pivot();
    const double roll_side_speed = -roll_rate * (roll.axle_offset[1] - pivot[1]);
    const double roll_up_speed = roll_rate * (roll.axle_offset[0] - pivot[0]);
    const auto center_motion = pitch.direction({0, roll_side_speed, roll_up_speed});
    const double half = roll.axle_track / 2;
    const double axle_angle = axle_roll ? axle_roll->angle : roll.axle_angle;
    const double axle_rate = axle_roll ? axle_roll->rate : roll_rate;
    const double side = half * std::cos(axle_angle), up = half * std::sin(axle_angle);
    const auto world_direction = [&](const spatial::Vector& local) -> spatial::Vector {
        return {c * local[0] - s * local[1], s * local[0] + c * local[1], local[2]};
    };
    const auto patch = [&](double sign) {
        const auto wheel = pitch.point(roll, {station, roll.axle_offset[0] + sign * side, roll.axle_offset[1] + sign * up});
        const auto rotate = pitch.direction({0, roll_side_speed - sign * up * axle_rate, roll_up_speed + sign * side * axle_rate});
        const auto tread_roll_arm = world_direction(pitch.direction({0, -sign * up, sign * side}));
        const double along = rotate[0] - (wheel[2] - pitch.axis_height) * pitch.rate;
        const PlaneVector extra{c * along - s * rotate[1], s * along + c * rotate[1]};
        const auto deck = road.support(trailer, {c * wheel[0] - s * wheel[1], s * wheel[0] + c * wheel[1]}, extra);
        const double rate = deck.gradient.x * (trailer.vx + extra.x) + deck.gradient.y * (trailer.vy + extra.y) +
            deck.yaw_arm * trailer.yaw_rate;
        TrailerAxleGeometry::Wheel result{deck.height, rate, wheel[2] - center[2],
            rotate[2] - center_motion[2] + (wheel[0] - center[0]) * pitch.rate, deck.gradient, deck.yaw_arm};
        if (edges) {
            const double radius = edges->loaded_radius;
            const double hub_side = -radius * std::sin(axle_angle), hub_up = radius * std::cos(axle_angle);
            const auto hub = pitch.point(roll, {station, roll.axle_offset[0] + sign * side + hub_side,
                roll.axle_offset[1] + sign * up + hub_up});
            const auto hub_rotation = pitch.direction({0, roll_side_speed - (sign * up + hub_up) * axle_rate,
                roll_up_speed + (sign * side + hub_side) * axle_rate});
            const double hub_along = hub_rotation[0] - (hub[2] - pitch.axis_height) * pitch.rate;
            const PlaneVector arm{c * hub[0] - s * hub[1], s * hub[0] + c * hub[1]};
            const PlaneVector yaw_arm{-arm.y, arm.x};
            const auto hub_height = edges->axle_elevation + hub[2] - center[2];
            const auto hub_rate = hub_rotation[2] - center_motion[2] + (hub[0] - center[0]) * pitch.rate;
            const PlaneVector extra_hub{c * hub_along - s * hub_rotation[1], s * hub_along + c * hub_rotation[1]};
            const auto support = road.support(trailer, arm, extra_hub);
            result.road_height = support.height;
            result.road_rate = support.gradient.x * (trailer.vx + extra_hub.x) + support.gradient.y * (trailer.vy + extra_hub.y) +
                support.yaw_arm * trailer.yaw_rate;
            result.road_gradient = support.gradient;
            result.road_yaw_arm = support.yaw_arm;
            result.edge = tyre_road_edge(road, *edges, {trailer.x + arm.x, trailer.y + arm.y, hub_height},
                {trailer.vx + yaw_arm.x * trailer.yaw_rate + extra_hub.x,
                    trailer.vy + yaw_arm.y * trailer.yaw_rate + extra_hub.y, hub_rate}, yaw_arm);
            const auto hub_roll_arm = world_direction(pitch.direction({0, -sign * up - hub_up, sign * side + hub_side}));
            if (axle_roll && result.edge) result.edge->roll_arm = hub_roll_arm;
            result.compression_roll_arm = result.road_gradient.x * hub_roll_arm[0] + result.road_gradient.y * hub_roll_arm[1];
        } else {
            result.compression_roll_arm = result.road_gradient.x * tread_roll_arm[0] + result.road_gradient.y * tread_roll_arm[1];
        }
        result.roll_arm = tread_roll_arm[2];
        result.compression_roll_arm -= result.roll_arm;
        return result;
    };
    return {arm, trailer.z + center[2], trailer.vz + arm * pitch.rate + center_motion[2], {patch(1), patch(-1)}};
}

bool overlap_articulation_contact(const ArticulationContactGeometry& geometry, SweepResult& hit, double tolerance) {
    return overlap_spatial_boxes({geometry.tractor, geometry.pitch, std::nullopt, &geometry.cab},
        {geometry.trailer, std::nullopt, geometry.roll, nullptr, geometry.trailer_pitch}, hit, tolerance);
}

bool overlap_spatial_boxes(const SpatialContactShape& first, const SpatialContactShape& second, SweepResult& hit, double tolerance,
    std::optional<std::size_t> selected_piece) {
    if (first.crush_pieces || second.crush_pieces) {
        std::vector<SpatialPatch> contacts;
        visit_crush_piece_pairs(first, second, 0, tolerance, selected_piece, [&](const auto& a, const auto& b, auto seam_a, auto seam_b, auto fixed_piece) {
            const auto pa = pose(a, 0), pb = pose(b, 0);
            if (!pa || !pb) return;
            const auto hull_a = convex_pose(a, *pa), hull_b = convex_pose(b, *pb);
            Axis exposed;
            const auto axis = convex_separation(hull_a, hull_b, &exposed,
                {pa->axes[1], pa->axes[2], seam_a}, {pb->axes[1], pb->axes[2], seam_b});
            if (axis.gap > tolerance || !std::isfinite(exposed.gap)) return;
            // A merely touching internal seam is not an overlap with an exterior surface.
            if (axis.gap >= -1e-9 && exposed.gap < axis.gap - tolerance - 1e-6) return;
            SpatialPatch patch;
            patch.hit = convex_witness(hull_a, hull_b, exposed, 0, &patch);
            if (selected_piece && !exposed_fixed_piece(first.fixed_pose ? first : second, *selected_piece, patch.hit, first.fixed_pose)) return;
            patch.hit.fixed_piece = fixed_piece;
            contacts.push_back(patch);
        });
        if (contacts.empty()) return false;
        const auto deepest = std::max_element(contacts.begin(), contacts.end(),
            [](const auto& a, const auto& b) { return a.hit.depth < b.hit.depth; });
        hit = merged_crush_witness(contacts, *deepest);
        return true;
    }
    const auto a = pose(first, 0), b = pose(second, 0);
    if (!a || !b) return false;
    if (first.front_hull || second.front_hull) {
        const auto hull_a = convex_pose(first, *a), hull_b = convex_pose(second, *b);
        const auto axis = convex_separation(hull_a, hull_b);
        if (axis.gap > tolerance) return false;
        hit = convex_witness(hull_a, hull_b, axis, 0);
        return true;
    }
    const auto axis = separation(*a, *b);
    if (axis.gap > tolerance) return false;
    hit = witness(*a, *b, axis, 0);
    return true;
}

SweepBody spatial_box_footprint(const SpatialContactShape& shape, double lower, double upper, double time) {
    auto body = shape.body;
    const auto box = pose(shape, time);
    body.yaw += body.yaw_rate * time;
    body.length = body.width = body.height = 0;
    body.outline = nullptr;
    body.vertex_count = 0;
    if (!box || upper < lower) return body;
    const double c = std::cos(body.yaw), s = std::sin(body.yaw);
    const double inf = std::numeric_limits<double>::infinity();
    Vector minimum{inf, inf, inf}, maximum{-inf, -inf, -inf};
    const auto include = [&](Vector point) {
        const auto d = sub(point, box->origin);
        const Vector local{c * d[0] + s * d[1], -s * d[0] + c * d[1], point[2]};
        for (int k = 0; k < 3; ++k) {
            minimum[k] = std::min(minimum[k], local[k]);
            maximum[k] = std::max(maximum[k], local[k]);
        }
    };
    const auto corners = box_corners(*box);
    for (const auto& point : corners) {
        if (point[2] >= lower && point[2] <= upper) include(point);
    }
    for_box_edge([&](std::size_t i, std::size_t j) {
        const auto a = corners[i], b = corners[j];
        for (double z : {lower, upper}) {
            if (z > std::min(a[2], b[2]) && z < std::max(a[2], b[2])) {
                include(add(a, scale(sub(b, a), (z - a[2]) / (b[2] - a[2]))));
            }
        }
    });
    if (maximum[2] < minimum[2]) return body;
    const double x = (minimum[0] + maximum[0]) / 2, y = (minimum[1] + maximum[1]) / 2;
    body.x = box->origin[0] + c * x - s * y;
    body.y = box->origin[1] + s * x + c * y;
    body.z = minimum[2];
    body.length = maximum[0] - minimum[0];
    body.width = maximum[1] - minimum[1];
    body.height = maximum[2] - minimum[2];
    const auto speed = box->speed({body.x, body.y, (minimum[2] + maximum[2]) / 2});
    body.vx = speed[0];
    body.vy = speed[1];
    // Pitch and roll are already bounded by the caller. The interval advects with the reference height.
    return body;
}

std::optional<std::array<double, 2>> spatial_box_heights_at(const SpatialContactShape& shape, double x, double y, double time,
    double lower, double upper) {
    const auto box = pose(shape, time);
    if (!box) return std::nullopt;
    const auto vertical_span = [&](double px, double py) -> std::optional<std::array<double, 2>> {
        const Vector delta{px - box->center[0], py - box->center[1], -box->center[2]};
        auto range = std::array{lower, upper};
        for (int axis = 0; axis < 3; ++axis) {
            const auto direction = box->axes[axis];
            const double base = dot(delta, direction), slope = direction[2];
            const double half = box->half[axis] + 1e-9;
            if (std::abs(slope) < 1e-12) {
                if (std::abs(base) > half) return std::nullopt;
                continue;
            }
            const double a = (-half - base) / slope, b = (half - base) / slope;
            range[0] = std::max(range[0], std::min(a, b));
            range[1] = std::min(range[1], std::max(a, b));
        }
        if (range[0] > range[1]) return std::nullopt;
        return range;
    };
    if (const auto direct = vertical_span(x, y)) return direct;
    // The planar contact witness can lie just outside the projected face.
    const auto corners = box_corners(*box);
    double best = std::numeric_limits<double>::infinity();
    std::optional<std::array<double, 2>> found;
    for_box_edge([&](std::size_t i, std::size_t j) {
        const auto a = corners[i], d = sub(corners[j], a);
        const double length = d[0] * d[0] + d[1] * d[1];
        if (length < 1e-14) return;
        const double t = std::clamp(((x - a[0]) * d[0] + (y - a[1]) * d[1]) / length, 0.0, 1.0);
        const double px = a[0] + t * d[0], py = a[1] + t * d[1], distance = std::hypot(px - x, py - y);
        if (distance >= best) return;
        if (const auto span = vertical_span(px, py)) {
            best = distance;
            found = span;
        }
    });
    return found;
}

std::size_t sprung_chassis_flat_road_contacts(const SpatialContactShape& shape, double road_z, std::array<SweepResult, 8>& hits) {
    const auto box = pose(shape, 0);
    if (!box) return 0;
    std::size_t count = 0;
    if (shape.crush_pieces) {
        constexpr std::array<PlaneVector, 8> directions{{{1, 0}, {1, 1}, {0, 1}, {-1, 1}, {-1, 0}, {-1, -1}, {0, -1}, {1, -1}}};
        std::array<std::optional<Vector>, directions.size()> support{};
        const auto score = [&](Vector point, std::size_t i) {
            return point[0] * directions[i].x + point[1] * directions[i].y;
        };
        for (const auto& piece : *shape.crush_pieces) for (const auto local : piece.hull.points) {
            const auto point = box->at(sub(local, box->local_center));
            if (point[2] > road_z + sweep_tolerance) continue;
            for (std::size_t i = 0; i < support.size(); ++i) {
                const auto& previous = support[i];
                if (!previous || point[2] < (*previous)[2] - 1e-9 ||
                    (std::abs(point[2] - (*previous)[2]) <= 1e-9 && score(point, i) > score(*previous, i))) support[i] = point;
            }
        }
        for (const auto& point : support) {
            if (!point || std::any_of(hits.begin(), hits.begin() + count,
                [&](const auto& hit) { return std::hypot(hit.x - (*point)[0], hit.y - (*point)[1]) < 1e-9; })) continue;
            hits[count++] = {0, {0, 0}, (*point)[0], (*point)[1], road_z, 0, std::max(0.0, road_z - (*point)[2]), 1};
        }
        return count;
    }
    const auto consider = [&](Vector point) {
        const double depth = road_z - point[2];
        if (depth >= -sweep_tolerance) {
            hits[count++] = {0, {0, 0}, point[0], point[1], road_z, 0, std::max(0.0, depth), 1};
        }
    };
    if (shape.front_hull) {
        for (const auto local : shape.front_hull->points) consider(box->at(sub(local, box->local_center)));
    } else {
        for (const auto& point : box_corners(*box)) consider(point);
    }
    return count;
}

std::size_t spatial_box_road_contacts(const SpatialContactShape& shape, const ArticulationRoadPlane& road, std::array<SweepResult, 2>& hits) {
    const auto box = pose(shape, 0);
    if (!box) return 0;
    const auto normal = spatial::scale({-road.gradient.x, -road.gradient.y, 1},
        1 / std::hypot(road.gradient.x, road.gradient.y, 1.0));
    const bool pitch_supports = shape.pitch || (shape.trailer_pitch && shape.trailer_pitch->inverse_inertia);
    const auto center = feature_center(*box, spatial::scale(normal, -1), pitch_supports ? 0 : -1);
    std::size_t count = 0;
    const auto add_support = [&](spatial::Vector point) {
        const double road_z = road.height(point[0], point[1]);
        const double depth = road_z - point[2];
        if (depth * normal[2] >= -sweep_tolerance) {
            hits[count++] = {0, {normal[0], normal[1]}, point[0], point[1], road_z, 0, std::max(0.0, depth), normal[2]};
        }
    };
    if (pitch_supports) {
        const auto lever = spatial::scale(box->axes[0], box->half[0]);
        add_support(spatial::sub(center, lever));
        add_support(spatial::add(center, lever));
    } else {
        add_support(center);
    }
    return count;
}

namespace {

struct RoadHull {
    std::array<Vector, 8> corners;
    std::array<double, 8> stations;
    std::size_t first_span, last_span;
};

RoadHull road_hull(const Box& box, const ArticulationRoadStrip& road) {
    RoadHull hull{box_corners(box), {}, 0, 0};
    for (std::size_t i = 0; i < hull.corners.size(); ++i) {
        const auto& point = hull.corners[i];
        hull.stations[i] = road.station(point[0], point[1]);
    }
    const auto [first, last] = std::minmax_element(hull.stations.begin(), hull.stations.end());
    hull.first_span = road.span_at(*first);
    hull.last_span = road.span_at(*last);
    return hull;
}

struct RoadWitness {
    SweepResult hit{};
    double approach = 0;
    std::size_t span = 0, points = 0;

    void retain_deepest(const RoadWitness& candidate) {
        constexpr double tie = 1e-9;
        if (!points || candidate.hit.depth > hit.depth + tie ||
            (candidate.hit.depth >= hit.depth - tie && candidate.span != span && candidate.approach < approach - tie)) {
            *this = candidate;
        } else if (candidate.hit.depth >= hit.depth - tie && candidate.span == span) {
            // Center a tied contact edge across the face instead of choosing one corner.
            const double weight = 1.0 / ++points;
            hit.x += (candidate.hit.x - hit.x) * weight;
            hit.y += (candidate.hit.y - hit.y) * weight;
            hit.z += (candidate.hit.z - hit.z) * weight;
        }
    }
};

struct ChassisSupport {
    RoadWitness witness;
    double station = 0;

    void consider(const RoadWitness& candidate, double position, double direction) {
        constexpr double tie = 1e-9;
        const double separation = direction * (position - station);
        if (!witness.points || separation > tie) {
            witness = candidate;
            station = position;
        } else if (separation >= -tie) {
            witness.retain_deepest(candidate);
        }
    }
};

SweepResult strip_witness(const Box& box, const RoadHull& hull, const ArticulationRoadStrip& road,
                          std::array<ChassisSupport, 2>* supports = nullptr) {
    RoadWitness best;
    const auto test = [&](Vector point, std::size_t span) {
        if (road.vertical_span(span)) return;
        const auto plane = road.plane(span);
        const double z = plane.height(point[0], point[1]);
        const double depth = z - point[2];
        const auto normal = scale(Vector{-plane.gradient.x, -plane.gradient.y, 1.0},
            1 / std::hypot(plane.gradient.x, plane.gradient.y, 1.0));
        if (road.step_half_width && depth > 0) {
            const double along = road.station(point[0], point[1]);
            const double across = (point[1] - road.origin[1]) * road.forward.x - (point[0] - road.origin[0]) * road.forward.y;
            const auto within_wall = [&](std::size_t face) {
                const auto [right, left] = road.step_bounds(face);
                return across >= right - sweep_tolerance && across <= left + sweep_tolerance;
            };
            const bool at_rising_face = span > 0 && road.vertical_span(span - 1) &&
                road.stations[span][1] > road.stations[span - 1][1] && along - road.stations[span][0] < depth * normal[2] && within_wall(span - 1);
            const bool at_falling_face = span + 2 < road.stations.size() && road.vertical_span(span + 1) &&
                road.stations[span + 1][1] > road.stations[span + 2][1] && road.stations[span + 1][0] - along < depth * normal[2] && within_wall(span + 1);
            // A corner just inside the higher slab can leave through the riser.
            // It must not be projected vertically through the whole step.
            if (at_rising_face || at_falling_face) return;
        }
        const RoadWitness witness{{0, {normal[0], normal[1]}, point[0], point[1], z, 0, depth, normal[2]},
            dot(box.speed(point), normal), span, 1};
        best.retain_deepest(witness);
        if (supports && depth * normal[2] >= -sweep_tolerance) {
            const double station = dot(sub(point, box.center), box.axes[0]);
            (*supports)[0].consider(witness, station, -1);
            (*supports)[1].consider(witness, station, 1);
        }
    };
    for (std::size_t i = 0; i < hull.corners.size(); ++i) {
        test(hull.corners[i], road.span_at(hull.stations[i]));
    }
    // A clipped box can acquire new extrema where any of its twelve edges crosses a grade break.
    for (std::size_t split = hull.first_span + 1; split <= hull.last_span; ++split) {
        const double station = road.stations[split][0];
        for_box_edge([&](std::size_t i, std::size_t j) {
            const double a = hull.stations[i] - station, b = hull.stations[j] - station;
            if ((a < 0 && b < 0) || (a > 0 && b > 0) || a == b) return;
            const auto point = add(hull.corners[i], scale(sub(hull.corners[j], hull.corners[i]), a / (a - b)));
            test(point, split - 1);
            test(point, split);
        });
    }
    return best.hit;
}

}  // namespace

std::optional<SweepResult> spatial_box_road_witness(const SpatialContactShape& shape, const ArticulationRoadStrip& road) {
    const auto box = pose(shape, 0);
    if (!box) return std::nullopt;
    return strip_witness(*box, road_hull(*box, road), road);
}

std::size_t spatial_box_road_contacts(const SpatialContactShape& shape, const ArticulationRoadStrip& road, std::array<SweepResult, 2>& hits) {
    const auto box = pose(shape, 0);
    if (!box) return 0;
    const auto hull = road_hull(*box, road);
    if (hull.first_span == hull.last_span) return spatial_box_road_contacts(shape, road.plane(hull.first_span), hits);
    std::array<ChassisSupport, 2> supports{};
    const bool pitch_supports = shape.pitch || (shape.trailer_pitch && shape.trailer_pitch->inverse_inertia);
    auto hit = strip_witness(*box, hull, road, pitch_supports ? &supports : nullptr);
    if (supports[0].witness.points && supports[1].station - supports[0].station > sweep_tolerance) {
        hits = {supports[0].witness.hit, supports[1].witness.hit};
        // Position recovery needs the deepest intrusion even if it lies between the outer supports.
        if (hit.depth > std::max(hits[0].depth, hits[1].depth) + 1e-9) {
            const auto distance = [&](const SweepResult& support) { return std::hypot(support.x - hit.x, support.y - hit.y); };
            hits[distance(hits[0]) <= distance(hits[1]) ? 0 : 1] = hit;
        }
        for (auto& support : hits) support.depth = std::max(0.0, support.depth);
        return 2;
    }
    if (hit.depth * *hit.normal_z < -sweep_tolerance) return 0;
    hit.depth = std::max(0.0, hit.depth);
    hits[0] = hit;
    return 1;
}

bool sweep_articulation_contact(const ArticulationContactGeometry& geometry, double horizon, SweepResult& hit) {
    return sweep_spatial_boxes({geometry.tractor, geometry.pitch, std::nullopt, &geometry.cab},
        {geometry.trailer, std::nullopt, geometry.roll, nullptr, geometry.trailer_pitch}, horizon, hit);
}

namespace {

bool sweep_spatial_pair(const SpatialContactShape& first, const SpatialContactShape& second, double horizon, SweepResult& hit,
    SpatialPatch* patch = nullptr, PieceSeams seam_a = {}, PieceSeams seam_b = {}) {
    const auto base_a = pose(first, 0), base_b = pose(second, 0);
    if (!base_a || !base_b) return false;
    const auto angular_speed = [](const SpatialContactShape& shape, const Box& box) {
        if (shape.tilt_pivot) {
            const auto& rate = shape.tilt_pivot->lean_rate;
            // Rates in slope coordinates bound the angular speed even when the post approaches vertical.
            return std::hypot(rate.x, rate.y) * box.radius(box.pivot);
        }
        return std::abs(box.yaw_rate) * (norm(sub(box.pivot, box.origin)) + box.radius(box.pivot)) +
            norm(box.tilt_velocity) * box.radius(box.pivot) + norm(box.pitch_velocity) * box.radius(box.pitch_pivot);
    };
    const double gravity_a = first.free_body && !first.fixed_pose ? first.free_body->spatial_gravity() : 0;
    const double gravity_b = second.free_body && !second.fixed_pose ? second.free_body->spatial_gravity() : 0;
    const auto bending_speed = [](const SpatialContactShape& shape) {
        return shape.free_body ? shape.free_body->bending_sweep_speed() : 0.0;
    };
    const double bound = norm(sub(base_a->velocity, base_b->velocity)) + angular_speed(first, *base_a) + angular_speed(second, *base_b) +
        std::abs(gravity_a - gravity_b) * horizon + bending_speed(first) + bending_speed(second);
    if (bound < 1e-9) return false;
    const bool profiled = first.front_hull || second.front_hull;
    double time = 0;
    for (int i = 0; i < 96 && time <= horizon; ++i) {
        const auto a = pose(first, time), b = pose(second, time);
        const auto hull_a = profiled ? convex_pose(first, *a) : ConvexPose{};
        const auto hull_b = profiled ? convex_pose(second, *b) : ConvexPose{};
        Axis exposed;
        const auto axis = profiled ? convex_separation(hull_a, hull_b, patch ? &exposed : nullptr,
            {a->axes[1], a->axes[2], seam_a}, {b->axes[1], b->axes[2], seam_b}) : separation(*a, *b);
        if (axis.gap > sweep_tolerance) {
            time += (axis.gap - sweep_tolerance / 2) / bound;
            continue;
        }
        if (patch && exposed.gap < axis.gap - 2 * sweep_tolerance) {
            time += std::max(1e-7, horizon / 32);
            continue;
        }
        const auto contact = patch ? exposed : axis;
        hit = profiled ? convex_witness(hull_a, hull_b, contact, time, patch) : witness(*a, *b, contact, time);
        const Vector point{hit.x, hit.y, hit.z};
        if (dot(sub(b->speed(point), a->speed(point)), contact.normal) < -1e-7) return true;
        time += std::max(1e-7, horizon / 32);
    }
    return false;
}

}  // namespace

bool sweep_spatial_boxes(const SpatialContactShape& first, const SpatialContactShape& second, double horizon, SweepResult& hit,
    std::optional<std::size_t> selected_piece) {
    if (!first.crush_pieces && !second.crush_pieces) return sweep_spatial_pair(first, second, horizon, hit);
    std::vector<SpatialPatch> contacts;
    visit_crush_piece_pairs(first, second, horizon, sweep_tolerance, selected_piece, [&](const auto& a, const auto& b, auto seam_a, auto seam_b, auto fixed_piece) {
        SpatialPatch patch;
        if (sweep_spatial_pair(a, b, horizon, patch.hit, &patch, seam_a, seam_b)) {
            if (selected_piece && !exposed_fixed_piece(first.fixed_pose ? first : second, *selected_piece, patch.hit, first.fixed_pose)) return;
            patch.hit.fixed_piece = fixed_piece;
            contacts.push_back(patch);
        }
    });
    if (contacts.empty()) return false;
    const auto earliest = std::min_element(contacts.begin(), contacts.end(),
        [](const auto& a, const auto& b) { return a.hit.time < b.hit.time; });
    hit = merged_crush_witness(contacts, *earliest);
    return true;
}

namespace {

struct RoadStepFace {
    SweepBody slab;
    SpatialFrontHull hull;
    PlaneVector outward;
};

RoadStepFace road_step_face(const ArticulationRoadStrip& road, std::size_t span) {
    const auto [station, before] = road.stations[span];
    const double after = road.stations[span + 1][1];
    const double low = std::min(before, after), rise = std::abs(after - before);
    const auto [right, left] = road.step_bounds(span);
    const double sign = after > before ? -1 : 1;
    const double bank = road.bank;
    RoadStepFace face{{road.origin[0] + station * road.forward.x, road.origin[1] + station * road.forward.y, low,
        std::atan2(road.forward.y, road.forward.x), 0, 0, 0, 0, 1, left - right, rise, true, nullptr, 0}, {},
        {sign * road.forward.x, sign * road.forward.y}};
    face.hull.points = {{0, right, right * bank}, {0, left, left * bank},
        {0, left, rise + left * bank}, {0, right, rise + right * bank}};
    face.hull.face_normals = {{1, 0, 0}, {0, 1, 0}, {0, -bank, 1}};
    face.hull.edge_directions = {{0, 1, bank}, {0, 0, 1}};
    return face;
}

bool outward_step_contact(const RoadStepFace& face, SweepResult& hit, bool allow_edge) {
    const double outward = hit.normal.x * face.outward.x + hit.normal.y * face.outward.y;
    if (allow_edge) {
        // A rounded tread can meet the top corner before reaching the vertical
        // face. Retain the spatial normal of that edge and reject back-face hits.
        if (outward <= 1e-7) return false;
    } else {
        if (outward < 1 - 1e-7) return false;
        hit.normal = face.outward;
        hit.normal_z = 0;
    }
    const double distance = (hit.x - face.slab.x) * face.outward.x + (hit.y - face.slab.y) * face.outward.y;
    hit.x -= distance * face.outward.x;
    hit.y -= distance * face.outward.y;
    return true;
}

}  // namespace

bool sweep_articulation_step_face(const SpatialContactShape& shape, const ArticulationRoadStrip& road, std::size_t span,
    double horizon, SweepResult& hit, bool allow_edge) {
    const auto face = road_step_face(road, span);
    return sweep_spatial_boxes({face.slab, {}, {}, nullptr, {}, &face.hull}, shape, horizon, hit) && outward_step_contact(face, hit, allow_edge);
}

bool overlap_articulation_step_face(const SpatialContactShape& shape, const ArticulationRoadStrip& road, std::size_t span,
    SweepResult& hit, double tolerance, bool allow_edge) {
    const auto face = road_step_face(road, span);
    return overlap_spatial_boxes({face.slab, {}, {}, nullptr, {}, &face.hull}, shape, hit, tolerance) && outward_step_contact(face, hit, allow_edge);
}

}  // namespace junction
