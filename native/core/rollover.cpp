#include "rollover.h"
#include "articulation_contact.h"
#include "wheel_road.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <iterator>
#include <stdexcept>

namespace junction {
namespace {

using Vector = std::array<double, 3>;
using Quaternion = std::array<double, 4>;
constexpr Vector up{0, 0, 1};
constexpr double gravity = 9.81;
constexpr double ground_slop = 0.002;
constexpr double touchdown_slop = 1e-9;
constexpr int contact_iterations = 8;

Vector add(Vector a, Vector b) noexcept {
    return {a[0] + b[0], a[1] + b[1], a[2] + b[2]};
}

Vector scale(Vector v, double k) noexcept {
    return {v[0] * k, v[1] * k, v[2] * k};
}

double dot(Vector a, Vector b) noexcept {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

Vector cross(Vector a, Vector b) noexcept {
    return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]};
}

Vector rotate(Quaternion q, Vector v) noexcept {
    const Vector axis{q[1], q[2], q[3]};
    const auto twice = scale(cross(axis, v), 2);
    return add(add(v, scale(twice, q[0])), cross(axis, twice));
}

Quaternion rotation_product(Quaternion a, Quaternion b) noexcept {
    const Vector av{a[1], a[2], a[3]}, bv{b[1], b[2], b[3]};
    const auto v = add(add(scale(av, b[0]), scale(bv, a[0])), cross(av, bv));
    return {a[0] * b[0] - dot(av, bv), v[0], v[1], v[2]};
}

Quaternion conjugate(Quaternion q) noexcept { return {q[0], -q[1], -q[2], -q[3]}; }

Vector shortest_rotation(Quaternion error) noexcept {
    const Vector v{error[1], error[2], error[3]};
    const double length = std::sqrt(dot(v, v));
    if (length < 1e-12) return scale(v, error[0] < 0 ? -2 : 2);
    return scale(v, std::copysign(2 * std::atan2(length, std::abs(error[0])) / length, error[0]));
}

Vector inverse_world_inertia(Quaternion q, Vector diagonal, Vector v, const std::optional<Vector>& products) noexcept {
    auto local = rotate({q[0], -q[1], -q[2], -q[3]}, v);
    if (products) {
        const auto [x, y, z] = local;
        const auto [xy, xz, yz] = *products;
        return rotate(q, {diagonal[0] * x + xy * y + xz * z,
            xy * x + diagonal[1] * y + yz * z, xz * x + yz * y + diagonal[2] * z});
    }
    for (std::size_t axis = 0; axis < local.size(); ++axis) local[axis] *= diagonal[axis];
    return rotate(q, local);
}

Quaternion advance_orientation(Quaternion q, Vector omega, double dt) noexcept {
    const Vector axis{q[1], q[2], q[3]};
    const auto rotated = add(axis, scale(add(scale(omega, q[0]), cross(omega, axis)), dt / 2));
    Quaternion next{q[0] - dot(omega, axis) * dt / 2, rotated[0], rotated[1], rotated[2]};
    double square = 0;
    for (const double component : next) square += component * component;
    const double length = std::sqrt(square);
    for (double& component : next) component /= length;
    return next;
}

struct Contact {
    Vector arm, tangent, axis;
    double normal, rebound;
    std::size_t location;
    double depth = 0, before_depth = 0, incoming = 0, weight = 0;
};

bool center_over_ground_contacts(const Contact* contacts, std::size_t count) {
    // The vertical through the center lies in the support polygon if no open half-plane contains every loaded point.
    constexpr double pi = 3.14159265358979323846;
    std::vector<double> bearings;
    bearings.reserve(count);
    for (std::size_t i = 0; i < count; ++i) {
        const auto& contact = contacts[i];
        if (!(contact.normal > 0)) continue;
        if (std::hypot(contact.arm[0], contact.arm[1]) < 1e-8) return true;
        bearings.push_back(std::atan2(contact.arm[1], contact.arm[0]));
    }
    if (bearings.size() < 2) return false;
    std::sort(bearings.begin(), bearings.end());
    double gap = bearings.front() + 2 * pi - bearings.back();
    for (std::size_t i = 1; i < bearings.size(); ++i) gap = std::max(gap, bearings[i] - bearings[i - 1]);
    return gap <= pi + 1e-8;
}

Vector load_vector(const double* values) noexcept {
    return {values[0], values[1], values[2]};
}

Quaternion load_quaternion(const double* values) noexcept {
    return {values[0], values[1], values[2], values[3]};
}

using EndContacts = std::array<std::optional<double>, 5>;
constexpr std::size_t slipbase_contact = 4;

struct AttachmentSurface {
    std::vector<Vector> vertices;
    std::vector<std::array<std::size_t, 2>> edges;
};

const AttachmentSurface& unit_housing() {
    static const AttachmentSurface surface = [] {
        AttachmentSurface result;
        constexpr std::size_t sides = 8, rings = 3;
        constexpr double octant = 0.7853981633974483096;
        result.vertices.push_back({0, 0, -1});
        for (std::size_t ring = 0; ring < rings; ++ring) {
            const double elevation = (static_cast<double>(ring) - 1) * octant;
            for (std::size_t side = 0; side < sides; ++side) {
                const double angle = side * octant;
                result.vertices.push_back({std::cos(angle) * std::cos(elevation), std::sin(angle) * std::cos(elevation), std::sin(elevation)});
                const std::size_t index = 1 + ring * sides + side;
                result.edges.push_back({index, 1 + ring * sides + (side + 1) % sides});
                const std::size_t previous = ring > 0 ? index - sides : 0;
                result.edges.push_back({previous, index});
                if (ring + 1 == rings) result.edges.push_back({index, 1 + rings * sides});
            }
        }
        result.vertices.push_back({0, 0, 1});
        return result;
    }();
    return surface;
}

AttachmentSurface tube_surface(Vector center, const PoleAttachmentMass::Tube& tube) {
    constexpr std::size_t sides = 12;
    const auto shaft = scale(tube.axis_m, 1 / std::hypot(tube.axis_m[0], tube.axis_m[1], tube.axis_m[2]));
    const auto across = cross(std::abs(shaft[2]) < 0.8 ? Vector{0, 0, 1} : Vector{1, 0, 0}, shaft);
    const auto u = scale(across, tube.diameter_m / (2 * std::hypot(across[0], across[1], across[2])));
    const auto v = cross(shaft, u);
    AttachmentSurface surface;
    for (const double side : {-0.5, 0.5}) {
        const auto base = add(center, scale(tube.axis_m, side));
        const auto start = surface.vertices.size();
        for (std::size_t i = 0; i < sides; ++i) {
            const double angle = 2 * std::acos(-1.0) * i / sides;
            surface.vertices.push_back(add(base, add(scale(u, std::cos(angle)), scale(v, std::sin(angle)))));
            surface.edges.push_back({start + i, start + (i + 1) % sides});
            if (start) surface.edges.push_back({i, start + i});
        }
    }
    return surface;
}

using PlateFaces = std::vector<std::vector<Vector>>;

struct PlateOutline {
    std::vector<PlaneVector> perimeter;
    std::vector<std::vector<PlaneVector>> sectors;
};

PlateOutline plate_outline(const PoleSlipbaseUpper& plate) {
    const double x = plate.size_m[0] / 2, y = plate.size_m[1] / 2, c = plate.corner_cut_m;
    const double w = plate.slot_width_m / 2, d = plate.slot_depth_m;
    std::vector<PlaneVector> quadrant;
    if (w > 0) quadrant = {{x - d, 0}, {x, w}};
    quadrant.push_back({x, y - c});
    if (c > 0) quadrant.push_back({x - c, y});
    if (w > 0) {
        quadrant.push_back({w, y});
        quadrant.push_back({0, y - d});
    }
    PlateOutline outline;
    for (const auto [sx, sy] : std::array<PlaneVector, 4>{{{1, 1}, {-1, 1}, {-1, -1}, {1, -1}}}) {
        auto points = quadrant;
        for (auto& p : points) { p.x *= sx; p.y *= sy; }
        if (sx != sy) std::reverse(points.begin(), points.end());
        outline.perimeter.insert(outline.perimeter.end(), points.begin() + (w > 0 && !outline.perimeter.empty()), points.end());
        if (w > 0) {
            points.push_back({});
            outline.sectors.push_back(std::move(points));
        }
    }
    if (w > 0) outline.perimeter.pop_back();
    else outline.sectors.push_back(outline.perimeter);
    return outline;
}

Vector plate_inertia(const PoleSlipbaseUpper& plate) {
    const auto rim = plate_outline(plate).perimeter;
    double twice_area = 0, xx = 0, yy = 0;
    for (std::size_t i = 0; i < rim.size(); ++i) {
        const auto a = rim[i], b = rim[(i + 1) % rim.size()];
        const double cross = a.x * b.y - b.x * a.y;
        twice_area += cross;
        xx += cross * (a.x * a.x + a.x * b.x + b.x * b.x);
        yy += cross * (a.y * a.y + a.y * b.y + b.y * b.y);
    }
    xx /= 6 * twice_area;
    yy /= 6 * twice_area;
    const double zz = plate.size_m[2] * plate.size_m[2] / 12;
    return scale({yy + zz, xx + zz, xx + yy}, plate.mass_kg);
}

struct GroundPose { Vector center; Quaternion orientation; PlaneVector bend{}; };

Vector bend_point(Vector point, const PoleBendMode* mode, PlaneVector angle) noexcept {
    return mode ? mode->deform(point, angle) : point;
}

struct GroundSurface {
    double height;
    const ArticulationRoadStrip* strip;
    const WheelRoadSurface* mesh;
    std::size_t segment;
    bool pole = false;
    const PoleGroundCompression* compressed = nullptr;
    double stroke = 0;

    bool profiled() const noexcept { return strip || mesh; }
    std::optional<ArticulationRoadPlane> plane(Vector point, double hub_z, const Vector* approach = nullptr,
        std::size_t location = slipbase_contact) const noexcept {
        if (mesh) {
            const double tolerance = ground_slop +
                (compressed && location < compressed->loaded.size() && compressed->loaded[location] ? stroke : 0);
            const auto* face = approach ? mesh->top_at(point, *approach, tolerance) : mesh->plane_at(point[0], point[1], hub_z, segment);
            if (face) return *face;
            if (pole) return ArticulationRoadPlane{{0, 0, height}};
            if (const auto terrain = mesh->terrain_height()) {
                return ArticulationRoadPlane{{0, 0, std::min(*terrain, height - 0.02)}};
            }
            return std::nullopt;
        }
        return strip ? strip->plane_at(point[0], point[1]) : ArticulationRoadPlane{{0, 0, height}};
    }
    double gap(Vector point, double hub_z, const Vector* approach = nullptr, std::size_t location = slipbase_contact) const noexcept {
        if (!profiled()) return point[2] - height;
        const auto support = plane(point, hub_z, approach, location);
        return support ? point[2] - support->height(point[0], point[1]) : INFINITY;
    }
};

std::size_t pole_vertices(std::array<Vector, 16>& vertices, Vector half, Vector center_offset,
    std::optional<double> tip_radius) noexcept {
    std::size_t count = 0;
    if (tip_radius) {
        constexpr double corner = 0.7071067811865475244;
        constexpr std::array<Vector, 8> ring{{{1, 0, 0}, {corner, corner, 0}, {0, 1, 0}, {-corner, corner, 0},
            {-1, 0, 0}, {-corner, -corner, 0}, {0, -1, 0}, {corner, -corner, 0}}};
        const std::array<std::array<double, 2>, 2> ends{{{half[0], -center_offset[2]}, {*tip_radius, 2 * half[2] - center_offset[2]}}};
        for (const auto& [radius, z] : ends) {
            for (const auto& point : ring) {
                vertices[count++] = {radius * point[0] - center_offset[0], radius * point[1] - center_offset[1], z};
            }
        }
    } else {
        for (const double x : {-half[0], half[0]}) {
            for (const double y : {-half[1], half[1]}) {
                for (const double z : {-center_offset[2], 2 * half[2] - center_offset[2]}) {
                    vertices[count++] = {x - center_offset[0], y - center_offset[1], z};
                }
            }
        }
    }
    return count;
}

// An edge over a piecewise-planar road may first touch at a change in the underlying surface.
template<typename Visit>
void visit_terrain_edge(const GroundSurface& ground, Vector first, Vector second, Vector center, Quaternion pose,
    const GroundPose& before, std::vector<double>& road_crossings, std::size_t location, const Visit& visit,
    const PoleBendMode* bend, PlaneVector angle) {
    const auto direction = add(second, scale(first, -1));
    const auto point_at = [&](Vector local) { return rotate(pose, bend_point(local, bend, angle)); };
    const auto a = add(center, point_at(first)), b = add(center, point_at(second));
    ground.mesh->crossings(a, b, road_crossings);
    if (road_crossings.empty()) return;
    const double probe = 1e-5 / std::hypot(a[0] - b[0], a[1] - b[1]);
    const auto nearby_plane = [&](double fraction) {
        const auto local = add(first, scale(direction, fraction));
        const auto previous = add(before.center, rotate(before.orientation, bend_point(local, bend, before.bend)));
        return ground.plane(add(center, point_at(local)), 0, &previous, location);
    };
    for (std::size_t j = 0; j < road_crossings.size(); ++j) {
        const double fraction = road_crossings[j];
        const double left = j == 0 ? 0 : road_crossings[j - 1];
        const double right = j + 1 == road_crossings.size() ? 1 : road_crossings[j + 1];
        const auto local = add(first, scale(direction, fraction));
        const auto arm = point_at(local);
        const auto point = add(center, arm);
        const auto before_seam = nearby_plane(fraction - std::min(probe, (fraction - left) / 2));
        const auto after_seam = nearby_plane(fraction + std::min(probe, (right - fraction) / 2));
        if (before_seam && after_seam &&
            std::abs(before_seam->height(point[0], point[1]) - after_seam->height(point[0], point[1])) < 1e-8 &&
            std::hypot(before_seam->gradient.x - after_seam->gradient.x, before_seam->gradient.y - after_seam->gradient.y) < 1e-8) continue;
        visit(local, arm, location);
    }
}

template<typename Visit>
void visit_ground_support(const GroundSurface& ground, const Vector* support_vertices, std::size_t vertex_count,
    std::optional<double> tip_radius, bool shaft_vertices, Vector sample_center, Quaternion pose, const GroundPose& before,
    std::vector<double>& road_crossings, const std::vector<AttachmentSurface>* attachments, const Visit& visit,
    const PoleBendMode* bend = nullptr, PlaneVector angle = {}, const std::vector<PoleFall::GroundEdge>* edges = nullptr) {
    for (std::size_t i = 0; i < vertex_count; ++i) {
        const auto local = support_vertices[i];
        const bool tip = shaft_vertices ? (tip_radius ? i >= vertex_count / 2 : i % 2 != 0) : local[2] > 0;
        visit(local, rotate(pose, bend_point(local, bend, angle)), static_cast<std::size_t>(tip));
    }
    if (ground.pole && edges) {
        for (const auto& edge : *edges) {
            visit_terrain_edge(ground, edge[0], edge[1], sample_center, pose, before, road_crossings, 2, visit, bend, angle);
        }
    }
    if (shaft_vertices && (ground.pole || bend)) for (std::size_t i = 0; i < vertex_count / 2; ++i) {
        const auto first = support_vertices[tip_radius ? i : 2 * i];
        const auto second = support_vertices[tip_radius ? i + vertex_count / 2 : 2 * i + 1];
        const auto check_edge = [&](Vector from, Vector to) {
            if (ground.pole) visit_terrain_edge(ground, from, to, sample_center, pose, before, road_crossings, 2, visit, bend, angle);
        };
        if (bend) {
            const double t = bend->material.station_fraction;
            const auto hinge = add(scale(first, 1 - t), scale(second, t));
            visit(hinge, rotate(pose, bend_point(hinge, bend, angle)), std::size_t{2});
            check_edge(first, hinge);
            check_edge(hinge, second);
        } else check_edge(first, second);
    }
    if (!attachments) return;
    for (const auto& attachment : *attachments) {
        for (const auto vertex : attachment.vertices) visit(vertex, rotate(pose, bend_point(vertex, bend, angle)), std::size_t{3});
        if (ground.pole) for (const auto [a, b] : attachment.edges) {
            visit_terrain_edge(ground, attachment.vertices[a], attachment.vertices[b], sample_center, pose, before, road_crossings, 3, visit, bend, angle);
        }
    }
}

// Clip the moving lower cap to the fixed top face, so support persists even when no cap vertex lies on the plate.
template<typename Visit>
void clip_support_face(const PoleSlipbase& plate, std::array<Vector, 12> polygon, std::size_t count,
    Vector center, Quaternion pose, const GroundPose& before, const Visit& visit, const PoleBendMode* bend, PlaneVector angle) {
    const double c = std::cos(plate.yaw_rad), s = std::sin(plate.yaw_rad);
    const auto delta = add(center, scale(plate.top_center_m, -1));
    const auto plate_position = [&](Vector local) {
        const auto relative = add(delta, rotate(pose, bend_point(local, bend, angle)));
        return Vector{c * relative[0] + s * relative[1], -s * relative[0] + c * relative[1], relative[2]};
    };
    std::array<Vector, 12> clipped{};
    for (std::size_t axis = 0; axis < 2; ++axis) for (const double sign : {-1.0, 1.0}) {
        std::size_t next_count = 0;
        auto previous = polygon[count - 1];
        const double half = plate.size_m[axis] / 2;
        double previous_gap = sign * plate_position(previous)[axis] - half;
        for (std::size_t i = 0; i < count; ++i) {
            const auto current = polygon[i];
            const double current_gap = sign * plate_position(current)[axis] - half;
            if ((previous_gap < 0 && current_gap > 0) || (previous_gap > 0 && current_gap < 0)) {
                const auto edge = add(current, scale(previous, -1));
                clipped[next_count++] = add(previous, scale(edge, previous_gap / (previous_gap - current_gap)));
            }
            if (current_gap <= 0) clipped[next_count++] = current;
            previous = current;
            previous_gap = current_gap;
        }
        if (!next_count) return;
        polygon.swap(clipped);
        count = next_count;
    }
    for (std::size_t i = 0; i < count; ++i) {
        const auto local = polygon[i];
        const double previous_z = before.center[2] + rotate(before.orientation, bend_point(local, bend, before.bend))[2];
        if (previous_z >= plate.top_center_m[2] - ground_slop) {
            const auto arm = rotate(pose, bend_point(local, bend, angle));
            visit(arm, delta[2] + arm[2]);
        }
    }
}

template<typename Visit>
void visit_slipbase_support(const PoleSlipbase& plate, const Vector* vertices, bool tapered, const PlateFaces* upper_plate,
    Vector center, Quaternion pose, const GroundPose& before, const Visit& visit,
    const PoleBendMode* bend = nullptr, PlaneVector angle = {}) {
    std::array<Vector, 12> face{};
    if (upper_plate) {
        for (const auto& sector : *upper_plate) {
            std::copy(sector.begin(), sector.end(), face.begin());
            clip_support_face(plate, face, sector.size(), center, pose, before, visit, bend, angle);
        }
        return;
    }
    const std::array<std::size_t, 4> box_cap{0, 4, 6, 2};
    const std::size_t count = tapered ? 8 : 4;
    for (std::size_t i = 0; i < count; ++i) face[i] = vertices[tapered ? i : box_cap[i]];
    clip_support_face(plate, face, count, center, pose, before, visit, bend, angle);
}

void advance_body(double* state, const double* settings, std::size_t substeps, double dt, double* report,
    EndContacts* end_contacts, double initial_time, Vector center_offset, std::optional<double> tip_radius,
    bool precise_ground, const std::vector<Vector>* ground_vertices = nullptr,
    std::optional<double> wheel_rolling_resistance = std::nullopt, const ArticulationRoadStrip* road = nullptr,
    bool* level_support = nullptr, const WheelRoadSurface* mesh = nullptr, std::size_t segment = 0, bool pole_lane_road = false,
    const std::optional<Vector>& products = std::nullopt, const std::vector<AttachmentSurface>* attachments = nullptr,
    const PoleSlipbase* slipbase = nullptr, std::optional<double>* last_slipbase_contact = nullptr,
    double* slipbase_impulse = nullptr, const PlateFaces* upper_plate = nullptr,
    const PoleSlipbaseClamps* clamps = nullptr, PoleSlipbaseClampHistory* clamp_history = nullptr,
    PoleBendMode* bend = nullptr, const PoleGroundCompliance* compliance = nullptr,
    PoleGroundCompression* compressed = nullptr, const std::vector<PoleFall::GroundEdge>* edges = nullptr,
    std::optional<double> plate_friction = std::nullopt) noexcept {
    auto center = load_vector(state), velocity = load_vector(state + 7), momentum = load_vector(state + 10);
    Quaternion orientation{state[3], state[4], state[5], state[6]};
    const double inverse_mass = settings[0], plane = settings[7], friction = settings[8], restitution = settings[9];
    const GroundSurface ground{plane, road, mesh, segment, pole_lane_road, compressed,
        compliance ? compliance->compression_limit : 0};
    const bool profiled = ground.profiled();
    const auto diagonal = load_vector(settings + 1), half = load_vector(settings + 4);
    std::array<Vector, 16> vertices;
    const auto shaft_vertex_count = !ground_vertices || slipbase ? pole_vertices(vertices, half, center_offset, tip_radius) : 0;
    const auto vertex_count = ground_vertices ? ground_vertices->size() : shaft_vertex_count;
    const Vector* support_vertices = ground_vertices ? ground_vertices->data() : vertices.data();
    const bool variable_contacts = pole_lane_road || attachments || slipbase || bend;
    std::vector<Contact> custom_contacts(ground_vertices && !variable_contacts ? vertex_count : 0);
    std::vector<double> road_crossings;
    const auto angle = [&] { return bend ? bend->state.angle : PlaneVector{}; };
    const auto point_speed = [&](Vector arm) {
        const auto rigid = add(velocity, cross(inverse_world_inertia(orientation, diagonal, momentum, products), arm));
        if (!bend) return rigid;
        const double weight = bend->weight(dot(rotate(orientation, up), arm));
        return add(rigid, rotate(orientation, {weight * bend->state.rate.x, weight * bend->state.rate.y, 0}));
    };
    const auto effective = [&](Vector arm, Vector direction) {
        const auto torque = cross(arm, direction);
        const double rigid = inverse_mass + dot(torque, inverse_world_inertia(orientation, diagonal, torque, products));
        if (!bend) return rigid;
        const auto axis = rotate(orientation, up);
        const double weight = bend->weight(dot(arm, axis)), along = dot(direction, axis);
        return rigid + weight * weight / bend->inertia * std::max(0.0, 1 - along * along);
    };
    const auto apply = [&](Vector arm, Vector impulse) {
        velocity = add(velocity, scale(impulse, inverse_mass));
        momentum = add(momentum, cross(arm, impulse));
        if (bend) {
            const double gain = bend->weight(dot(arm, rotate(orientation, up))) / bend->inertia;
            const auto local = rotate(conjugate(orientation), impulse);
            bend->state.rate.x += local[0] * gain;
            bend->state.rate.y += local[1] * gain;
        }
    };
    const auto solve_ground = [&](double time, const GroundPose& before, double span) {
        std::array<Contact, 16> standard_contacts{};
        if (variable_contacts) custom_contacts.clear();
        std::size_t count = 0;
        double penetration = 0;
        std::array<double, 4> deepest{};
        const auto add_contact = [&](Vector arm, Vector axis, double gap, std::size_t location, double before_gap = 0) {
            // Keep the support tolerance for ends already in contact. An approaching
            // end must reach the plane before its first impulse can be recorded.
            const bool soft = compliance && location < slipbase_contact;
            const double limit = soft ? touchdown_slop :
                (!precise_ground || (*end_contacts)[location] ? ground_slop : touchdown_slop);
            if (gap > limit) return;
            const auto speed = point_speed(arm);
            const double normal_speed = profiled ? dot(speed, axis) : speed[2];
            Contact contact{arm, {0, 0, 0}, axis, 0, normal_speed < -0.8 ? -normal_speed * restitution : 0, location};
            if (soft) {
                if (normal_speed < 0 && !(*end_contacts)[location]) (*end_contacts)[location] = time;
                if (gap >= -touchdown_slop) return;
                contact.depth = -gap * axis[2];
                contact.before_depth = std::clamp(-before_gap * axis[2], 0.0, compliance->compression_limit);
                contact.incoming = normal_speed;
                deepest[location] = std::max(deepest[location], contact.depth);
            } else penetration = std::max(penetration, -gap);
            if (variable_contacts) custom_contacts.push_back(contact);
            else if (ground_vertices) custom_contacts[count] = contact;
            else standard_contacts[count] = contact;
            ++count;
        };
        visit_ground_support(ground, support_vertices, vertex_count, tip_radius, !ground_vertices, center, orientation, before, road_crossings, attachments, [&](Vector local, Vector arm, std::size_t location) {
            const auto point = add(center, arm);
            const auto prior = pole_lane_road || compliance ?
                add(before.center, rotate(before.orientation, bend_point(local, bend, before.bend))) : Vector{};
            const auto surface = ground.plane(point, std::max(center[2], before.center[2]), pole_lane_road ? &prior : nullptr, location);
            if (!surface) return;
            const auto [dx, dy] = surface->gradient;
            const auto axis = profiled ? scale({-dx, -dy, 1}, 1 / std::hypot(dx, dy, 1)) : up;
            add_contact(arm, axis, point[2] - surface->height(point[0], point[1]), location,
                compliance ? prior[2] - surface->height(prior[0], prior[1]) : 0);
        }, bend, angle(), edges);
        if (slipbase) visit_slipbase_support(*slipbase, vertices.data(), tip_radius.has_value(), upper_plate, center, orientation, before,
            [&](Vector arm, double gap) {
                if (upper_plate && std::any_of(custom_contacts.begin(), custom_contacts.end(), [&](const Contact& other) {
                    const auto distance = add(other.arm, scale(arm, -1));
                    return other.location == slipbase_contact && dot(distance, distance) < 1e-18;
                })) return;
                add_contact(arm, up, gap, slipbase_contact);
            }, bend, angle());
        auto* contacts = ground_vertices || variable_contacts ? custom_contacts.data() : standard_contacts.data();
        if (compliance) {
            // Share a region's stiffness across its deepest contact points.
            // Finer tessellation of a flat cap must not make its support stiffer.
            std::array<std::size_t, 4> samples_per_region{};
            std::size_t kept = 0;
            for (std::size_t i = 0; i < count; ++i) {
                auto& contact = contacts[i];
                if (contact.location < slipbase_contact) {
                    if (contact.depth + touchdown_slop < deepest[contact.location]) continue;
                    ++samples_per_region[contact.location];
                }
                contacts[kept++] = contact;
            }
            count = kept;
            for (std::size_t i = 0; i < count; ++i) {
                auto& contact = contacts[i];
                if (contact.location < slipbase_contact) contact.weight = 1.0 / samples_per_region[contact.location];
            }
        }
        for (int pass = 0; pass < contact_iterations; ++pass) {
            for (std::size_t i = 0; i < count; ++i) {
                auto& contact = contacts[i];
                const auto arm = contact.arm;
                const double previous_normal = contact.normal;
                const auto speed_at_contact = point_speed(arm);
                const double closing = profiled ? dot(speed_at_contact, contact.axis) : speed_at_contact[2];
                const double mobility = effective(arm, contact.axis);
                if (contact.weight > 0) {
                    const double speed_without = closing - mobility * previous_normal;
                    const double depth_without = contact.depth - (span / 2) * (speed_without - contact.incoming);
                    const double spring = span * compliance->stiffness * contact.weight;
                    // Midpoint spring load includes the pose change caused by the trial impulse.
                    const double denominator = 1 + span / 4 * spring * mobility;
                    const double spring_impulse = spring * (contact.before_depth +
                        std::clamp(depth_without, 0.0, compliance->compression_limit)) / (2 * denominator);
                    const double stop_impulse = -speed_without / mobility;
                    contact.normal = spring_impulse;
                    const double damping_response = span * compliance->damping * contact.weight * mobility;
                    if (spring_impulse < stop_impulse && damping_response > 0) {
                        contact.normal += (stop_impulse - spring_impulse) / (1 + denominator / damping_response);
                    }
                    if (depth_without - span / 2 * mobility * contact.normal > compliance->compression_limit) {
                        contact.normal = std::max(contact.normal, stop_impulse);
                    }
                } else contact.normal = std::max(0.0, previous_normal + (contact.rebound - closing) / mobility);
                apply(arm, scale(contact.axis, contact.normal - previous_normal));
                auto slide = point_speed(arm);
                if (profiled) slide = add(slide, scale(contact.axis, -dot(slide, contact.axis)));
                else slide[2] = 0;
                const double speed = std::sqrt(dot(slide, slide));
                auto desired = contact.tangent;
                if (speed > 1e-10) {
                    const auto direction = scale(slide, 1 / speed);
                    desired = add(contact.tangent, scale(direction, -speed / effective(arm, direction)));
                }
                const double contact_friction = contact.location == slipbase_contact && plate_friction ? *plate_friction : friction;
                const double required = std::sqrt(dot(desired, desired)), limit = contact_friction * contact.normal;
                const auto tangent = required > limit ? scale(desired, limit / required) : desired;
                apply(arm, add(tangent, scale(contact.tangent, -1)));
                contact.tangent = tangent;
            }
        }
        if (compressed) {
            compressed->compression = 0;
            compressed->loaded.fill(false);
            Vector force_impulse{}, torque_impulse{}, bend_impulse{};
            double excess = 0;
            for (std::size_t i = 0; i < count; ++i) {
                const auto& contact = contacts[i];
                if (contact.weight == 0) continue;
                const double speed = dot(point_speed(contact.arm), contact.axis);
                const double depth = contact.depth - span / 2 * (speed - contact.incoming);
                excess = std::max(excess, (depth - compliance->compression_limit) / contact.axis[2]);
                const double loaded_depth = std::clamp(depth, 0.0, compliance->compression_limit);
                compressed->compression = std::max(compressed->compression, loaded_depth);
                if (contact.normal > 0) compressed->loaded[contact.location] = true;
                const double approach = std::max(0.0, -speed);
                compressed->damping_work += std::min(contact.normal, span * compliance->damping * contact.weight * approach) * approach;
                const auto impulse = add(scale(contact.axis, contact.normal), contact.tangent);
                force_impulse = add(force_impulse, impulse);
                torque_impulse = add(torque_impulse, cross(contact.arm, impulse));
                if (bend) {
                    const double arm = bend->weight(dot(contact.arm, rotate(orientation, up)));
                    bend_impulse = add(bend_impulse, scale(rotate(conjugate(orientation), impulse), arm));
                }
            }
            compressed->peak_compression = std::max(compressed->peak_compression, compressed->compression);
            const auto shift = scale(force_impulse, inverse_mass * span / 2);
            center = add(center, shift);
            penetration = std::max({0.0, penetration - shift[2], excess});
            orientation = advance_orientation(orientation, inverse_world_inertia(orientation, diagonal, torque_impulse, products), span / 2);
            if (bend) {
                bend->state.angle.x += bend_impulse[0] * span / (2 * bend->inertia);
                bend->state.angle.y += bend_impulse[1] * span / (2 * bend->inertia);
            }
        }
        center[2] += penetration;
        double total = 0;
        Vector support_normal{};
        if (level_support) *level_support = true;
        for (std::size_t i = 0; i < count; ++i) {
            const auto& contact = contacts[i];
            if (contact.location == slipbase_contact) {
                *slipbase_impulse += contact.normal;
                if (contact.normal > 0) *last_slipbase_contact = time;
            } else {
                total += contact.normal;
            }
            if (profiled) support_normal = add(support_normal, scale(contact.axis, contact.normal));
            if (end_contacts && contact.normal > 0) {
                if (level_support && contact.axis != up && (!pole_lane_road ||
                    std::hypot(contact.axis[0], contact.axis[1]) > contact.axis[2] * friction)) *level_support = false;
                auto& first = (*end_contacts)[contact.location];
                if (!first) first = time;
            }
        }
        if ((products || slipbase || compliance || edges) && level_support && *level_support && dot(velocity, velocity) < 0.01 * 0.01) {
            *level_support = center_over_ground_contacts(contacts, count);
        }
        if (wheel_rolling_resistance && total > 0) {
            auto roll = inverse_world_inertia(orientation, diagonal, momentum, products);
            if (profiled) {
                const auto axis = scale(support_normal, 1 / std::sqrt(dot(support_normal, support_normal)));
                roll = add(roll, scale(axis, -dot(roll, axis)));
            } else roll[2] = 0;
            const double rate = profiled ? std::sqrt(dot(roll, roll)) : std::hypot(roll[0], roll[1]);
            if (rate > 1e-10) {
                const auto direction = scale(roll, 1 / rate);
                const double mobility = dot(direction, inverse_world_inertia(orientation, diagonal, direction, products));
                const double resistance = std::min(rate / mobility, total * half[0] * *wheel_rolling_resistance);
                momentum = add(momentum, scale(direction, -resistance));
            }
        }
        report[0] += total;
        report[1] = std::max(report[1], penetration);
        report[2] = static_cast<double>(count);
    };
    const auto ground_gaps = [&](Vector predicted_center, Quaternion pose, PlaneVector predicted_bend) {
        std::array<double, 5> lowest{INFINITY, INFINITY, INFINITY, INFINITY, INFINITY};
        visit_ground_support(ground, support_vertices, vertex_count, tip_radius, !ground_vertices, predicted_center, pose,
            {center, orientation, angle()}, road_crossings, attachments, [&](Vector local, Vector arm, std::size_t location) {
            auto& end = lowest[location];
            // Keep a reachable deck eligible during the whole descent interval,
            // including a trial endpoint where the sample already lies below it.
            const auto point = add(predicted_center, arm);
            const auto prior = pole_lane_road ? add(center, rotate(orientation, bend_point(local, bend, angle()))) : Vector{};
            end = std::min(end, profiled ? ground.gap(point, std::max(center[2], predicted_center[2]), pole_lane_road ? &prior : nullptr, location) : arm[2]);
        }, bend, predicted_bend, edges);
        if (!profiled) for (auto& end : lowest) end += predicted_center[2] - plane;
        if (slipbase) visit_slipbase_support(*slipbase, vertices.data(), tip_radius.has_value(), upper_plate, predicted_center, pose,
            {center, orientation, angle()}, [&](Vector, double gap) { lowest[slipbase_contact] = std::min(lowest[slipbase_contact], gap); },
            bend, predicted_bend);
        return lowest;
    };
    const auto advance_pose = [&](double span) {
        if (bend) bend->state = bend->predict(span);
        orientation = advance_orientation(orientation, inverse_world_inertia(orientation, diagonal, momentum, products), span);
        if (precise_ground) {
            center = add(center, scale(velocity, span));
            center[2] -= gravity * span * span / 2;
        }
        velocity[2] -= gravity * span;
        if (!precise_ground) center = add(center, scale(velocity, span));
    };

    struct BoltContact {
        Vector arm{}, anchor{}, local{}, initial_speed{}, tangent{};
        double hold_down = 0, preload = 0;
    };
    std::vector<BoltContact> bolts;
    if (clamps) {
        const double c = std::cos(slipbase->yaw_rad), s = std::sin(slipbase->yaw_rad);
        for (const auto& bolt : clamps->bolts) {
            const auto [x, y] = bolt.position_xy_m;
            auto& contact = bolts.emplace_back();
            contact.anchor = add(slipbase->top_center_m, {c * x - s * y, s * x + c * y, 0});
            contact.local = add({x, y, 0}, scale(center_offset, -1));
            contact.preload = bolt.preload_n;
        }
    }
    const auto bolt_clearance = [&](const BoltContact& bolt, Vector at, Quaternion pose, PlaneVector bent) {
        const auto offset = add(add(at, rotate(pose, bend_point(bolt.local, bend, bent))), scale(bolt.anchor, -1));
        return std::min(clamps->release_travel_m - std::hypot(offset[0], offset[1]), clamps->lift_clearance_m - offset[2]);
    };
    const auto time_to_bolt_exit = [&](double span) {
        if (bolts.empty() || !clamp_history->engaged()) return span;
        const auto omega = inverse_world_inertia(orientation, diagonal, momentum, products);
        const auto clearance_at = [&](double time) {
            auto predicted = add(center, scale(velocity, time));
            predicted[2] -= gravity * time * time / 2;
            const auto pose = advance_orientation(orientation, omega, time);
            const auto bent = bend ? bend->predict(time).angle : PlaneVector{};
            double minimum = INFINITY;
            for (std::size_t i = 0; i < bolts.size(); ++i) if (!clamp_history->exit_s[i]) {
                minimum = std::min(minimum, bolt_clearance(bolts[i], predicted, pose, bent));
            }
            return minimum;
        };
        if (clearance_at(0) <= touchdown_slop) return 0.0;
        if (clearance_at(span) > touchdown_slop) return span;
        double lower = 0;
        for (int i = 0; i < 25; ++i) {
            const double trial = lower + (span - lower) / 2;
            if (clearance_at(trial) <= touchdown_slop) span = trial;
            else lower = trial;
        }
        return span;
    };
    const auto solve_clamps = [&](double span, double time) {
        if (bolts.empty() || !clamp_history->engaged()) return;
        for (std::size_t i = 0; i < bolts.size(); ++i) if (!clamp_history->exit_s[i]) {
            auto& bolt = bolts[i];
            bolt.arm = rotate(orientation, bend_point(bolt.local, bend, angle()));
            bolt.initial_speed = point_speed(bolt.arm);
            bolt.tangent = {};
            bolt.hold_down = 0;
        }
        for (int pass = 0; pass < contact_iterations; ++pass) {
            for (std::size_t i = 0; i < bolts.size(); ++i) if (!clamp_history->exit_s[i]) {
                auto& bolt = bolts[i];
                const double capacity = bolt.preload * span;
                const double old_hold = bolt.hold_down;
                bolt.hold_down = std::clamp(old_hold + point_speed(bolt.arm)[2] / effective(bolt.arm, up), 0.0, capacity);
                apply(bolt.arm, scale(up, old_hold - bolt.hold_down));
                auto tangent_speed = point_speed(bolt.arm);
                tangent_speed[2] = 0;
                const double speed = std::hypot(tangent_speed[0], tangent_speed[1]);
                if (speed <= 1e-10) continue;
                const auto direction = scale(tangent_speed, 1 / speed);
                auto friction = add(bolt.tangent, scale(direction, -speed / effective(bolt.arm, direction)));
                const double limit = clamps->sliding_friction * capacity;
                const double needed = std::hypot(friction[0], friction[1]);
                if (needed > limit) friction = scale(friction, limit / needed);
                apply(bolt.arm, add(friction, scale(bolt.tangent, -1)));
                bolt.tangent = friction;
            }
        }
        for (std::size_t i = 0; i < bolts.size(); ++i) if (!clamp_history->exit_s[i]) {
            const auto& bolt = bolts[i];
            const double work = -0.5 * dot(bolt.tangent, add(bolt.initial_speed, point_speed(bolt.arm)));
            clamp_history->friction_work_j += std::max(0.0, work);
            clamp_history->hold_down_impulse_ns += bolt.hold_down;
            if (bolt_clearance(bolt, center, orientation, angle()) <= touchdown_slop) clamp_history->exit_s[i] = time;
        }
    };

    const auto time_to_ground = [&](double span, const EndContacts& contacts) {
        const auto initial = ground_gaps(center, orientation, angle());
        const bool airborne = *std::min_element(initial.begin(), initial.end()) > touchdown_slop;
        // An end with recorded support uses the regular step while the other end can still have its first strike.
        const bool base = initial[0] > touchdown_slop && (airborne || !contacts[0]);
        const bool tip = initial[1] > touchdown_slop && (airborne || !contacts[1]);
        const bool shaft = (pole_lane_road || bend) && initial[2] > touchdown_slop && (airborne || !contacts[2]);
        const bool housing = attachments && initial[3] > touchdown_slop && (airborne || !contacts[3]);
        const bool plate = slipbase && initial[slipbase_contact] > touchdown_slop;
        if (!base && !tip && !shaft && !housing && !plate) return span;
        const auto omega = inverse_world_inertia(orientation, diagonal, momentum, products);
        const auto gap_after = [&](double time) {
            const double z = center[2] + velocity[2] * time - gravity * time * time / 2;
            const Vector predicted{center[0] + velocity[0] * time, center[1] + velocity[1] * time, z};
            const auto gaps = ground_gaps(predicted, advance_orientation(orientation, omega, time),
                bend ? bend->predict(time).angle : PlaneVector{});
            return std::min({base ? gaps[0] : INFINITY, tip ? gaps[1] : INFINITY, shaft ? gaps[2] : INFINITY,
                housing ? gaps[3] : INFINITY, plate ? gaps[slipbase_contact] : INFINITY});
        };
        if (gap_after(span) > 0) return span;
        double lower = 0;
        for (int i = 0; i < 25; ++i) {
            const double trial = lower + (span - lower) / 2;
            if (gap_after(trial) <= 0) span = trial;
            else lower = trial;
        }
        return span;
    };

    std::fill(report, report + rollover_result_size, 0.0);
    for (std::size_t step = 0; step < substeps; ++step) {
        const double end_time = initial_time + (step + 1) * dt;
        double remaining = dt;
        if (precise_ground) {
            // After the first strike, resolve the remainder using the new endpoint velocities.
            const auto splits = 2U + (pole_lane_road || bend) + (attachments != nullptr) + (slipbase != nullptr) + bolts.size();
            for (std::size_t strikes = 0; strikes < splits; ++strikes) {
                const double span = std::min(time_to_ground(remaining, *end_contacts), time_to_bolt_exit(remaining));
                if (span >= remaining) break;
                const GroundPose before{center, orientation, angle()};
                advance_pose(span);
                remaining -= span;
                solve_clamps(span, end_time - remaining);
                solve_ground(end_time - remaining, before, span);
            }
        }
        const GroundPose before{center, orientation, angle()};
        advance_pose(remaining);
        solve_clamps(remaining, end_time);
        solve_ground(end_time, before, remaining);
    }
    std::copy(center.begin(), center.end(), state);
    std::copy(orientation.begin(), orientation.end(), state + 3);
    std::copy(velocity.begin(), velocity.end(), state + 7);
    std::copy(momentum.begin(), momentum.end(), state + 10);
}

}  // namespace

struct PoleFall::ContactGeometry {
    std::array<Vector, 16> vertices{};
    std::size_t count = 0;
    SpatialFrontHull hull;
    SpatialHullPieces pieces;
    std::vector<AttachmentSurface> attachments;
    Vector extent{};
};

struct PoleFall::UpperPlateGeometry {
    PlateFaces bottom_faces;
    AttachmentSurface outer_surface;
    double thickness;

    UpperPlateGeometry(const PoleSlipbaseUpper& plate, Vector center) : thickness(plate.size_m[2]) {
        const auto outline = plate_outline(plate);
        const auto local = [&](PlaneVector point, double z) { return Vector{point.x - center[0], point.y - center[1], z - center[2]}; };
        for (const auto& sector : outline.sectors) {
            auto& face = bottom_faces.emplace_back();
            for (const auto p : sector) face.push_back(local(p, 0));
        }
        const auto size = outline.perimeter.size();
        for (const double z : {0.0, thickness}) {
            const auto start = outer_surface.vertices.size();
            for (std::size_t i = 0; i < size; ++i) {
                outer_surface.vertices.push_back(local(outline.perimeter[i], z));
                outer_surface.edges.push_back({start + i, start + (i + 1) % size});
                if (start) outer_surface.edges.push_back({i, start + i});
            }
        }
    }
};

void advance_rollover_body(double* state, const double* settings, std::size_t substeps, double dt, double* report) noexcept {
    advance_body(state, settings, substeps, dt, report, nullptr, 0, {0, 0, settings[6]}, std::nullopt, false);
}

PoleFall::PoleFall(Vector base, double yaw, Vector dimensions, double mass, double ground_friction,
    std::optional<double> ground_z, double release_time, std::optional<double> tip_diameter,
    const std::vector<PoleAttachmentMass>& attachments, const std::optional<PoleSlipbaseUpper>& upper_plate)
    : center_offset_{0, 0, dimensions[2] / 2}, release_time_(release_time), precise_ground_(ground_z.has_value()) {
    const auto [length, width, height] = dimensions;
    settings_ = {1 / mass, 12 / (mass * (width * width + height * height)),
        12 / (mass * (length * length + height * height)), 12 / (mass * (length * length + width * width)),
        length / 2, width / 2, height / 2, ground_z.value_or(base[2]), ground_friction, 0};
    if (tip_diameter) {
        if (!(length == width && *tip_diameter > 0 && *tip_diameter <= length)) {
            throw std::invalid_argument("tapered pole requires equal base diameters and a positive tip diameter at or below the base diameter");
        }
        tip_radius_ = *tip_diameter / 2;
        const double ratio = *tip_diameter / length;
        // Integrate a thin shell with uniform wall thickness. The mass per unit height is proportional to the radius.
        const double mean = (1 + 2 * ratio) / (3 * (1 + ratio));
        const double second_moment = (1 + 3 * ratio) / (6 * (1 + ratio));
        const double mean_radius_squared = (settings_[4] * settings_[4] + *tip_radius_ * *tip_radius_) / 2;
        const double transverse_inertia = mass * (height * height * (second_moment - mean * mean) + mean_radius_squared / 2);
        const double axial_inertia = mass * mean_radius_squared;
        if (!(transverse_inertia > 0 && axial_inertia > 0 && std::isfinite(transverse_inertia) && std::isfinite(axial_inertia) &&
            std::isfinite(1 / transverse_inertia) && std::isfinite(1 / axial_inertia))) {
            throw std::invalid_argument("tapered pole requires finite positive inertia");
        }
        center_offset_[2] = height * mean;
        settings_[1] = settings_[2] = 1 / transverse_inertia;
        settings_[3] = 1 / axial_inertia;
    }
    const Quaternion orientation{std::cos(yaw / 2), 0, 0, std::sin(yaw / 2)};
    if (!attachments.empty() || upper_plate) {
        set_attachment_mass(mass, attachments, upper_plate);
        base = add(base, rotate(orientation, center_offset_));
        if (!std::all_of(base.begin(), base.end(), [](double x) { return std::isfinite(x); })) {
            throw std::invalid_argument("pole attachments require a finite world-space center of mass");
        }
    } else base[2] += center_offset_[2];
    state_ = {base[0], base[1], base[2], orientation[0], 0, 0, orientation[3]};
    if (upper_plate) {
        upper_plate_ = std::make_shared<UpperPlateGeometry>(*upper_plate, center_offset_);
        enable_spatial_contacts(attachments);
    }
}

bool PoleAttachmentMass::Tube::valid() const noexcept {
    const double length2 = dot(axis_m, axis_m);
    return length2 > 0 && std::isfinite(length2) && diameter_m > 0 && std::isfinite(diameter_m * diameter_m) &&
        std::isfinite(1 / diameter_m) && inner_diameter_m >= 0 && inner_diameter_m < diameter_m;
}

bool PoleGroundCompliance::valid() const noexcept {
    return stiffness > 0 && std::isfinite(1 / stiffness) && std::isfinite(stiffness) &&
        damping >= 0 && std::isfinite(damping) && compression_limit > 0 &&
        std::isfinite(stiffness * compression_limit);
}

bool PoleSlipbaseUpper::valid() const noexcept {
    const double half_short_edge = std::min(size_m[0], size_m[1]) / 2;
    return mass_kg > 0 && std::isfinite(mass_kg) && std::all_of(size_m.begin(), size_m.end(), [](double size) {
        return size > 0 && std::isfinite(size * size) && std::isfinite(2 / size);
    }) && corner_cut_m >= 0 && corner_cut_m < half_short_edge &&
        ((slot_width_m == 0 && slot_depth_m == 0) ||
            (slot_width_m > 0 && slot_width_m / 2 < half_short_edge - corner_cut_m &&
            slot_depth_m > 0 && slot_depth_m < half_short_edge));
}

std::vector<PlaneVector> PoleSlipbaseUpper::outline_m() const {
    return plate_outline(*this).perimeter;
}

bool PoleSlipbaseClamps::valid() const noexcept {
    if (!(std::isfinite(sliding_friction) && sliding_friction >= 0 && std::isfinite(release_travel_m) &&
            release_travel_m > touchdown_slop && std::isfinite(lift_clearance_m) && lift_clearance_m > touchdown_slop) || bolts.empty()) return false;
    if (plate_friction && !(std::isfinite(*plate_friction) && *plate_friction >= 0)) return false;
    for (std::size_t i = 0; i < bolts.size(); ++i) {
        const auto& bolt = bolts[i];
        if (!(bolt.preload_n > 0 && std::isfinite(bolt.preload_n) && std::isfinite(bolt.preload_n * sliding_friction)) ||
            !std::all_of(bolt.position_xy_m.begin(), bolt.position_xy_m.end(), [](double value) { return std::isfinite(value); })) return false;
        for (std::size_t j = 0; j < i; ++j) if (bolts[j].position_xy_m == bolt.position_xy_m) return false;
    }
    return true;
}

bool PoleSlipbaseClampHistory::engaged() const noexcept {
    return std::any_of(exit_s.begin(), exit_s.end(), [](const auto& time) { return !time.has_value(); });
}

void PoleFall::set_attachment_mass(double mass, const std::vector<PoleAttachmentMass>& attachments,
    const std::optional<PoleSlipbaseUpper>& upper_plate) {
    const auto shaft_center = center_offset_;
    double payload_mass = 0;
    const auto shift_center = [&](double part_mass, Vector part_center) {
        if (!(part_mass > 0) || !std::all_of(part_center.begin(), part_center.end(), [](double x) { return std::isfinite(x); })) {
            throw std::invalid_argument("pole attachments require positive masses and finite local positions");
        }
        payload_mass += part_mass;
        center_offset_ = add(center_offset_, scale(add(part_center, scale(shaft_center, -1)), part_mass / mass));
    };
    for (const auto& item : attachments) shift_center(item.mass_kg, item.position_m);
    Vector plate_center{};
    if (upper_plate) {
        if (!upper_plate->valid()) throw std::invalid_argument("invalid slipbase upper plate dimensions, slots or mass");
        plate_center[2] = upper_plate->size_m[2] / 2;
        shift_center(upper_plate->mass_kg, plate_center);
    }
    const double shaft_mass = mass - payload_mass;
    if (!(shaft_mass > 0)) throw std::invalid_argument("pole attachments must weigh less than the total pole mass");
    const double fraction = shaft_mass / mass;
    Vector diagonal{fraction / settings_[1], fraction / settings_[2], fraction / settings_[3]}, products{};
    const auto add_inertia = [&](double part_mass, Vector center) {
        const auto [x, y, z] = add(center, scale(center_offset_, -1));
        diagonal = add(diagonal, scale({y * y + z * z, x * x + z * z, x * x + y * y}, part_mass));
        products = add(products, scale({x * y, x * z, y * z}, -part_mass));
    };
    add_inertia(shaft_mass, shaft_center);
    if (upper_plate) {
        add_inertia(upper_plate->mass_kg, plate_center);
        diagonal = add(diagonal, plate_inertia(*upper_plate));
    }
    for (const auto& item : attachments) {
        add_inertia(item.mass_kg, item.position_m);
        if (item.size_m) {
            const auto [x, y, z] = *item.size_m;
            if (!std::all_of(item.size_m->begin(), item.size_m->end(), [](double value) {
                return value > 0 && std::isfinite(value * value) && std::isfinite(2 / value);
            })) throw std::invalid_argument("pole housing requires finite positive diameters and inertia");
            diagonal = add(diagonal, scale({y * y + z * z, x * x + z * z, x * x + y * y}, item.mass_kg / 20));
        }
        if (item.tube) {
            if (item.size_m || !item.tube->valid()) throw std::invalid_argument("pole tube requires valid axis and diameters and a distinct attachment");
            const auto& tube = *item.tube;
            const double length2 = dot(tube.axis_m, tube.axis_m);
            const double radii2 = tube.diameter_m * tube.diameter_m / 4 + tube.inner_diameter_m * tube.inner_diameter_m / 4;
            const double transverse = item.mass_kg * (radii2 / 4 + length2 / 12);
            const double difference = item.mass_kg * radii2 / 2 - transverse;
            const auto [x, y, z] = scale(tube.axis_m, 1 / std::sqrt(length2));
            diagonal = add(diagonal, {transverse + difference * x * x, transverse + difference * y * y, transverse + difference * z * z});
            products = add(products, scale({x * y, x * z, y * z}, difference));
        }
    }

    // Invert the symmetric inertia tensor in shaft coordinates. Normalization avoids overflowing the cofactors.
    const double magnitude = std::max({diagonal[0], diagonal[1], diagonal[2]});
    const auto [a, b, c] = scale(diagonal, 1 / magnitude);
    const auto [xy, xz, yz] = scale(products, 1 / magnitude);
    const Vector cofactors{b * c - yz * yz, a * c - xz * xz, a * b - xy * xy};
    const Vector cross_cofactors{xz * yz - xy * c, xy * yz - xz * b, xy * xz - yz * a};
    const double determinant = a * cofactors[0] + xy * cross_cofactors[0] + xz * cross_cofactors[1];
    if (!(determinant > 0)) throw std::invalid_argument("pole attachments require positive finite principal inertia");
    const auto inverse = scale(cofactors, (1 / magnitude) / determinant);
    const auto cross_inverse = scale(cross_cofactors, (1 / magnitude) / determinant);
    if (!std::all_of(inverse.begin(), inverse.end(), [](double x) { return x > 0 && std::isfinite(x); }) ||
        !std::all_of(cross_inverse.begin(), cross_inverse.end(), [](double x) { return std::isfinite(x); })) {
        throw std::invalid_argument("pole attachments require finite inverse inertia");
    }
    std::copy(inverse.begin(), inverse.end(), settings_.begin() + 1);
    inverse_inertia_products_ = cross_inverse;
}

bool PoleBendSpec::valid() const noexcept {
    return station_fraction > 0 && station_fraction < 1 && stiffness > 0 && damping >= 0 && yield_moment >= 0 &&
        std::isfinite(stiffness + damping + yield_moment);
}

double PoleBendMode::weight(double station) const noexcept {
    return std::max(0.0, station - hinge) - intercept - linear * station;
}

double PoleBendMode::slope(double station) const noexcept { return (station > hinge ? 1 : 0) - linear; }

PoleBendMode::State PoleBendMode::predict(double dt) const noexcept {
    if (dt <= 0) return state;
    const double mass = inertia + dt * material.damping;
    const double elastic_ratio = dt * dt * material.stiffness / mass;
    const PlaneVector free{state.angle.x - state.permanent.x + dt * inertia * state.rate.x / mass,
        state.angle.y - state.permanent.y + dt * inertia * state.rate.y / mass};
    const double travel = std::hypot(free.x, free.y);
    const double elastic = travel / (1 + elastic_ratio);
    const double limit = material.yield_moment > 0 ? material.yield_moment / material.stiffness : INFINITY;
    auto next = state;
    if (travel > 0) {
        const double retained = std::max(0.0, travel - (1 + elastic_ratio) * limit);
        next.permanent.x += free.x / travel * retained;
        next.permanent.y += free.y / travel * retained;
        next.plastic_work += material.yield_moment * retained;
        next.angle = {next.permanent.x + free.x / travel * std::min(elastic, limit),
            next.permanent.y + free.y / travel * std::min(elastic, limit)};
    } else {
        next.angle = next.permanent;
    }
    next.rate = {(next.angle.x - state.angle.x) / dt, (next.angle.y - state.angle.y) / dt};
    return next;
}

std::array<double, 3> PoleBendMode::deform(std::array<double, 3> point, PlaneVector angle) const noexcept {
    const double shape = weight(point[2]);
    return {point[0] + shape * angle.x, point[1] + shape * angle.y, point[2]};
}

void PoleFall::enable_bending(const PoleBendSpec& spec, const std::vector<PoleAttachmentMass>& attachments,
    const std::optional<PoleSlipbaseUpper>& upper_plate) {
    if (!spec.valid()) throw std::invalid_argument("pole bending requires a finite internal station and positive stiffness");
    const double length = 2 * settings_[6];
    const double hinge = length * spec.station_fraction;
    const double mass = 1 / settings_[0];
    double shell_mass = mass - (upper_plate ? upper_plate->mass_kg : 0);
    for (const auto& attachment : attachments) shell_mass -= attachment.mass_kg;
    if (!(shell_mass > 0)) throw std::invalid_argument("pole bending requires positive shaft mass");
    std::vector<std::array<double, 2>> samples;
    constexpr double root = 0.7745966692414834;
    constexpr std::array<double, 3> nodes{-root, 0, root}, weights{5.0 / 9, 8.0 / 9, 5.0 / 9};
    const double bottom = settings_[4], top = tip_radius_.value_or(bottom);
    for (const auto& interval : {std::array{0.0, hinge}, std::array{hinge, length}}) {
        const double half = (interval[1] - interval[0]) / 2, middle = interval[0] + half;
        for (std::size_t i = 0; i < nodes.size(); ++i) {
            const double z = middle + half * nodes[i];
            const double fraction = z / length;
            const double density = 2 * shell_mass / length * ((1 - fraction) * bottom + fraction * top) / (bottom + top);
            samples.push_back({z - center_offset_[2], density * half * weights[i]});
        }
    }
    for (const auto& attachment : attachments) samples.push_back({attachment.position_m[2] - center_offset_[2], attachment.mass_kg});
    if (upper_plate) samples.push_back({upper_plate->size_m[2] / 2 - center_offset_[2], upper_plate->mass_kg});
    PoleBendMode mode{spec, hinge - center_offset_[2], 0, 0, 0, {}};
    double z_mean = 0, hinge_mean = 0;
    for (const auto [z, m] : samples) {
        z_mean += (m / mass) * z;
        hinge_mean += (m / mass) * mode.weight(z);
    }
    double variance = 0, covariance = 0;
    for (const auto [z, m] : samples) {
        variance += (m / mass) * (z - z_mean) * (z - z_mean);
        covariance += (m / mass) * (z - z_mean) * (mode.weight(z) - hinge_mean);
    }
    // Remove the translation and rotation components of the hinge shape before computing modal inertia.
    mode.linear = covariance / variance;
    mode.intercept = hinge_mean - mode.linear * z_mean;
    for (const auto [z, m] : samples) mode.inertia += m * mode.weight(z) * mode.weight(z);
    if (!(mode.inertia > 0 && std::isfinite(mode.inertia) && std::isfinite(spec.stiffness / mode.inertia) &&
        std::isfinite(spec.damping / mode.inertia))) throw std::invalid_argument("pole bending requires positive finite modal inertia");
    bending_ = mode;
    enable_spatial_contacts(attachments);
}

PoleFall::Vector PoleFall::inverse_inertia(Vector momentum) const noexcept {
    return inverse_world_inertia(load_quaternion(state_.data() + 3), load_vector(settings_.data() + 1), momentum, inverse_inertia_products_);
}

PoleFall::Vector PoleFall::axis() const noexcept {
    return rotate(load_quaternion(state_.data() + 3), up);
}

PoleFall::Vector PoleFall::center() const noexcept { return load_vector(state_.data()); }
PoleFall::Vector PoleFall::shaft_reference() const noexcept {
    if (center_offset_[0] == 0 && center_offset_[1] == 0) return center();
    return add(center(), rotate(orientation(), {-center_offset_[0], -center_offset_[1], 0}));
}
PoleFall::Vector PoleFall::base() const noexcept {
    const double station = -center_offset_[2];
    return bending_ ? add(shaft_reference(), rotate(orientation(), bending_->deform({0, 0, station}, bending_->state.angle))) :
        add(shaft_reference(), scale(axis(), station));
}
PoleFall::Vector PoleFall::tip() const noexcept {
    const double station = 2 * settings_[6] - center_offset_[2];
    return bending_ ? add(shaft_reference(), rotate(orientation(), bending_->deform({0, 0, station}, bending_->state.angle))) :
        add(shaft_reference(), scale(axis(), station));
}
PoleFall::Vector PoleFall::bend_station() const noexcept {
    return bending_ ? add(shaft_reference(), rotate(orientation(), bending_->deform({0, 0, bending_->hinge}, bending_->state.angle))) : base();
}
PoleFall::Vector PoleFall::velocity() const noexcept { return load_vector(state_.data() + 7); }
PoleFall::Vector PoleFall::angular_velocity() const noexcept { return inverse_inertia(load_vector(state_.data() + 10)); }

std::array<PoleFall::Vector, 3> PoleFall::axes_at(double time) const noexcept {
    auto pose = load_quaternion(state_.data() + 3);
    if (time != 0) pose = advance_orientation(pose, angular_velocity(), time);
    return {rotate(pose, {1, 0, 0}), rotate(pose, {0, 1, 0}), rotate(pose, up)};
}

std::array<double, 4> PoleFall::orientation() const noexcept { return load_quaternion(state_.data() + 3); }

void PoleFall::rotate_about_local_axle(double angle) noexcept {
    const auto pose = rotation_product(orientation(), {std::cos(angle / 2), 0, std::sin(angle / 2), 0});
    std::copy(pose.begin(), pose.end(), state_.begin() + 3);
}

PoleFall::Vector PoleFall::supported_translation(Vector shift) const noexcept {
    const GroundSurface ground{settings_[7], road_strip_.get(), road_surface_.get(), road_segment_, pole_lane_road_};
    if (contact_geometry_ || slipbase_) {
        const auto pose = load_quaternion(state_.data() + 3);
        const auto before = center(), after = add(before, shift);
        const auto angle = bending_ ? bending_->state.angle : PlaneVector{};
        double gap = 0;
        if (contact_geometry_ && !ground_compliance_) {
            std::vector<double> crossings;
            visit_ground_support(ground, contact_geometry_->vertices.data(), contact_geometry_->count, tip_radius_, true, after, pose,
                {before, pose, angle}, crossings, &contact_geometry_->attachments, [&](Vector, Vector arm, std::size_t) {
                    const auto prior = add(before, arm);
                    gap = std::min(gap, ground.gap(add(after, arm), before[2], &prior));
                }, bending_ ? &*bending_ : nullptr, angle);
        }
        if (slipbase_) {
            std::array<Vector, 16> cap;
            pole_vertices(cap, load_vector(settings_.data() + 4), center_offset_, tip_radius_);
            visit_slipbase_support(*slipbase_, cap.data(), tip_radius_.has_value(), upper_plate_ ? &upper_plate_->bottom_faces : nullptr,
                after, pose, {before, pose, angle},
                [&](Vector, double plate_gap) { gap = std::min(gap, plate_gap); }, bending_ ? &*bending_ : nullptr, angle);
        }
        shift[2] -= gap;
    } else if (ground.pole && ground_vertices_) {
        const auto pose = orientation();
        const auto before = center(), after = add(before, shift);
        double gap = 0;
        std::vector<double> crossings;
        visit_ground_support(ground, ground_vertices_->data(), ground_vertices_->size(), std::nullopt, false, after, pose,
            {before, pose, {}}, crossings, nullptr, [&](Vector, Vector arm, std::size_t location) {
                const auto prior = add(before, arm);
                gap = std::min(gap, ground.gap(add(after, arm), before[2], &prior, location));
            }, nullptr, {}, ground_edges_.get());
        shift[2] -= gap;
    } else if (!ground_compliance_ && ground_vertices_ && (shift[2] < 0 || ground.profiled())) {
        const auto pose = load_quaternion(state_.data() + 3);
        double gap = INFINITY;
        for (const auto vertex : *ground_vertices_) {
            auto point = add(center(), rotate(pose, vertex));
            if (ground.profiled()) point = add(point, {shift[0], shift[1], 0});
            gap = std::min(gap, ground.gap(point, state_[2]));
        }
        shift[2] = std::max(shift[2], ground.profiled() ? -gap : -std::max(gap, 0.0));
    }
    return shift;
}

void PoleFall::translate(Vector shift, bool wake) noexcept {
    for (std::size_t i = 0; i < shift.size(); ++i) state_[i] += shift[i];
    if (wake && dot(shift, shift) > 1e-16) settled_ = false;
}

void PoleFall::translate_supported(Vector shift, bool wake) noexcept {
    translate(supported_translation(shift), wake);
}

void PoleFall::correct_ground_penetration() noexcept {
    if (ground_compliance_) {
        if (slipbase_) translate_supported({}, true);
        return;
    }
    if (!ground_vertices_) return;
    if (pole_lane_road_) {
        translate_supported({}, true);
        return;
    }
    const auto pose = load_quaternion(state_.data() + 3);
    const GroundSurface ground{settings_[7], road_strip_.get(), road_surface_.get(), road_segment_};
    double gap = 0;
    for (const auto vertex : *ground_vertices_) {
        gap = std::min(gap, ground.gap(add(center(), rotate(pose, vertex)), state_[2]));
    }
    state_[2] -= gap;
    if (gap < -1e-9) settled_ = false;
}

PoleFall::Vector PoleFall::velocity_at(Vector point) const noexcept {
    const auto rigid = add(velocity(), cross(angular_velocity(), add(point, scale(center(), -1))));
    return bending_ ? add(rigid, bending_velocity_at(point)) : rigid;
}

PoleFall::Vector PoleFall::bending_velocity_at(Vector point, double time) const noexcept {
    if (!bending_) return {};
    const auto axes = axes_at(time);
    const auto rate = bending_->predict(time).rate;
    const auto mode_center = add(center(), scale(velocity(), time));
    const double shape = bending_->weight(dot(axes[2], add(point, {-mode_center[0], -mode_center[1],
        -mode_center[2] + 0.5 * spatial_gravity() * time * time})));
    return scale(add(scale(axes[0], rate.x), scale(axes[1], rate.y)), shape);
}

double PoleFall::yaw() const noexcept {
    const auto up_axis = axis();
    if (std::hypot(up_axis[0], up_axis[1]) > 1e-8) return std::atan2(up_axis[1], up_axis[0]);
    const auto forward = rotate(load_quaternion(state_.data() + 3), {1, 0, 0});
    return std::atan2(forward[1], forward[0]);
}

double PoleFall::pitch() const noexcept {
    const auto direction = axis();
    return -std::atan2(std::hypot(direction[0], direction[1]), direction[2]);
}

double PoleFall::kinetic_energy() const noexcept {
    const auto linear = velocity();
    const double rigid = 0.5 * (dot(linear, linear) / settings_[0] +
        dot(angular_velocity(), load_vector(state_.data() + 10)));
    if (!bending_) return rigid;
    const auto rate = bending_->state.rate;
    return rigid + 0.5 * bending_->inertia * (rate.x * rate.x + rate.y * rate.y);
}

double PoleFall::angular_inverse_mass_z() const noexcept { return inverse_inertia(up)[2]; }

double PoleFall::angular_inverse_mass(Vector axis) const noexcept { return dot(axis, inverse_inertia(axis)); }

PoleFall::Vector PoleFall::relative_rotation(const PoleFall& next, double rest_yaw) const noexcept {
    const auto current = load_quaternion(state_.data() + 3);
    const auto rest = rotation_product(current, {std::cos(rest_yaw / 2), 0, 0, std::sin(rest_yaw / 2)});
    return shortest_rotation(rotation_product(load_quaternion(next.state_.data() + 3), conjugate(rest)));
}

PoleFall::Vector PoleFall::relative_rotation_increment(const PoleFall& next, std::array<double, 4>& previous) const noexcept {
    const auto relative = rotation_product(conjugate(load_quaternion(state_.data() + 3)), load_quaternion(next.state_.data() + 3));
    const auto increment = shortest_rotation(rotation_product(relative, conjugate(previous)));
    previous = relative;
    return increment;
}

double PoleFall::inverse_mass_at(Vector point, Vector direction, Vector impulse_direction) const noexcept {
    const auto arm = add(point, scale(center(), -1));
    const double rigid = settings_[0] * dot(direction, impulse_direction) +
        dot(cross(arm, direction), inverse_inertia(cross(arm, impulse_direction)));
    if (!bending_) return rigid;
    const auto normal = axis();
    const double weight = bending_->weight(dot(arm, normal));
    return rigid + weight * weight / bending_->inertia *
        (dot(direction, impulse_direction) - dot(direction, normal) * dot(impulse_direction, normal));
}

void PoleFall::apply_impulse(Vector point, Vector impulse) noexcept {
    const auto linear = add(velocity(), scale(impulse, settings_[0]));
    const auto angular = add(load_vector(state_.data() + 10), cross(add(point, scale(center(), -1)), impulse));
    std::copy(linear.begin(), linear.end(), state_.data() + 7);
    std::copy(angular.begin(), angular.end(), state_.data() + 10);
    if (bending_) {
        const auto axes = axes_at();
        const double gain = bending_->weight(dot(add(point, scale(center(), -1)), axes[2])) / bending_->inertia;
        bending_->state.rate.x += dot(impulse, axes[0]) * gain;
        bending_->state.rate.y += dot(impulse, axes[1]) * gain;
    }
    if (dot(impulse, impulse) > 0) settled_ = false;
}

void PoleFall::apply_angular_impulse(Vector impulse) noexcept {
    for (std::size_t axis = 0; axis < impulse.size(); ++axis) state_[10 + axis] += impulse[axis];
    if (dot(impulse, impulse) > 0) settled_ = false;
}

void PoleFall::set_planar_velocity(double vx, double vy, double yaw_rate) noexcept {
    const double yaw_delta = yaw_rate - angular_velocity()[2];
    if (state_[7] != vx || state_[8] != vy || yaw_delta != 0) settled_ = false;
    state_[7] = vx;
    state_[8] = vy;
    state_[12] += yaw_delta / angular_inverse_mass_z();
}

void PoleFall::set_planar_position(double x, double y) noexcept {
    state_[0] = x;
    state_[1] = y;
}

void PoleFall::rebase(Vector local_center, double mass, Vector inertia) noexcept {
    const auto orientation = load_quaternion(state_.data() + 3);
    const auto new_center = add(center(), rotate(orientation, local_center));
    const auto linear = velocity_at(new_center);
    const auto local_rate = rotate({orientation[0], -orientation[1], -orientation[2], -orientation[3]}, angular_velocity());
    const auto momentum = rotate(orientation,
        {inertia[0] * local_rate[0], inertia[1] * local_rate[1], inertia[2] * local_rate[2]});
    settings_[0] = 1 / mass;
    for (std::size_t axis = 0; axis < inertia.size(); ++axis) settings_[axis + 1] = 1 / inertia[axis];
    std::copy(new_center.begin(), new_center.end(), state_.begin());
    set_spatial_motion(linear, momentum);
    ground_contacts_ = {};
    ground_impulse_ = 0;
}

void PoleFall::set_spatial_motion(Vector velocity, Vector angular_momentum) noexcept {
    std::copy(velocity.begin(), velocity.end(), state_.begin() + 7);
    std::copy(angular_momentum.begin(), angular_momentum.end(), state_.begin() + 10);
    settled_ = false;
}

bool PoleFall::moving() const noexcept { return !settled_; }

void PoleFall::set_slipbase(Vector top, double yaw_rad, std::array<double, 2> size_m, const std::optional<PoleSlipbaseClamps>& clamps) {
    if (!std::all_of(size_m.begin(), size_m.end(), [](double value) { return std::isfinite(value) && value > 0; }) ||
        !(top[2] > settings_[7] && std::isfinite(top[2] - settings_[7]))) {
        throw std::invalid_argument("slipbase requires positive plate dimensions and a road below the mounted pole");
    }
    if (clamps) {
        if (!clamps->valid()) throw std::invalid_argument("invalid slipbase clamp geometry or preload");
        for (const auto& bolt : clamps->bolts) {
            if (std::abs(bolt.position_xy_m[0]) > size_m[0] / 2 || std::abs(bolt.position_xy_m[1]) > size_m[1] / 2) {
                throw std::invalid_argument("slipbase clamps must sit within the fixed plate");
            }
        }
    }
    slipbase_ = PoleSlipbase{top, size_m, settings_[7], yaw_rad};
    slipbase_clamps_ = clamps;
    slipbase_clamp_history_ = clamps ? std::optional{PoleSlipbaseClampHistory{
        std::vector<std::optional<double>>(clamps->bolts.size()), release_time_}} : std::nullopt;
}

void PoleFall::set_mapped_road_surface(std::shared_ptr<const WheelRoadSurface> road) noexcept {
    if (!road) return;
    if (!precise_ground_ && road->terrain_height()) settings_[7] = std::min(settings_[7], *road->terrain_height());
    road_surface_ = std::move(road);
    precise_ground_ = pole_lane_road_ = true;
}

void PoleFall::set_ground_compliance(const PoleGroundCompliance& compliance) {
    if (!compliance.valid()) throw std::invalid_argument("invalid pole ground compliance");
    ground_compliance_ = compliance;
    ground_compression_.emplace();
    precise_ground_ = true;
    settled_ = false;
}

void PoleFall::enable_spatial_contacts(const std::vector<PoleAttachmentMass>& attachments) {
    auto geometry = std::make_shared<ContactGeometry>();
    geometry->count = pole_vertices(geometry->vertices, load_vector(settings_.data() + 4), center_offset_, tip_radius_);
    geometry->hull = make_spatial_hull({geometry->vertices.begin(), geometry->vertices.begin() + geometry->count});
    geometry->extent = {settings_[4] + std::abs(center_offset_[0]), settings_[5] + std::abs(center_offset_[1]),
        std::max(std::abs(center_offset_[2]), std::abs(2 * settings_[6] - center_offset_[2]))};
    if (bending_) {
        std::vector<Vector> lower, upper;
        for (std::size_t i = 0; i < geometry->count / 2; ++i) {
            const auto first = geometry->vertices[tip_radius_ ? i : 2 * i];
            const auto last = geometry->vertices[tip_radius_ ? i + geometry->count / 2 : 2 * i + 1];
            const double t = bending_->material.station_fraction;
            const auto ring = add(scale(first, 1 - t), scale(last, t));
            lower.insert(lower.end(), {first, ring});
            upper.insert(upper.end(), {ring, last});
        }
        geometry->pieces.push_back({make_spatial_hull(lower)});
        geometry->pieces.push_back({make_spatial_hull(upper)});
        geometry->pieces[0].vertical_seams[1] = true;
        geometry->pieces[1].vertical_seams[0] = true;
    }
    if (upper_plate_) {
        geometry->attachments.push_back(upper_plate_->outer_surface);
        if (geometry->pieces.empty()) geometry->pieces.push_back({geometry->hull});
        for (const auto& face : upper_plate_->bottom_faces) {
            auto prism = face;
            for (const auto point : face) prism.push_back(add(point, {0, 0, upper_plate_->thickness}));
            geometry->pieces.push_back({make_spatial_hull(prism)});
        }
        for (const auto& vertex : upper_plate_->outer_surface.vertices) for (std::size_t axis = 0; axis < vertex.size(); ++axis) {
            geometry->extent[axis] = std::max(geometry->extent[axis], std::abs(vertex[axis]));
        }
    }
    for (const auto& item : attachments) {
        if (item.tube) {
            if (item.size_m || !item.tube->valid()) throw std::invalid_argument("invalid pole tube geometry");
            const auto offset = add(item.position_m, scale(center_offset_, -1));
            auto& surface = geometry->attachments.emplace_back(tube_surface(offset, *item.tube));
            if (geometry->pieces.empty()) geometry->pieces.push_back({geometry->hull});
            geometry->pieces.push_back({make_spatial_hull(surface.vertices)});
            for (const auto& vertex : surface.vertices) for (std::size_t axis = 0; axis < vertex.size(); ++axis) {
                geometry->extent[axis] = std::max(geometry->extent[axis], std::abs(vertex[axis]));
            }
            continue;
        }
        if (!item.size_m) continue;
        const auto& unit = unit_housing();
        static const auto sphere = make_spatial_hull(unit.vertices);
        const auto radius = scale(*item.size_m, 0.5);
        const auto offset = add(item.position_m, scale(center_offset_, -1));
        const auto stretch = [&](Vector v) { return Vector{radius[0] * v[0], radius[1] * v[1], radius[2] * v[2]}; };
        const auto point = [&](Vector v) { return add(offset, stretch(v)); };
        const auto unit_vector = [](Vector v) { return scale(v, 1 / std::hypot(v[0], v[1], v[2])); };
        auto& surface = geometry->attachments.emplace_back();
        std::transform(unit.vertices.begin(), unit.vertices.end(), std::back_inserter(surface.vertices), point);
        surface.edges = unit.edges;
        if (geometry->pieces.empty()) geometry->pieces.push_back({geometry->hull});
        auto& hull = geometry->pieces.emplace_back().hull;
        std::transform(sphere.points.begin(), sphere.points.end(), std::back_inserter(hull.points), point);
        for (auto edge : sphere.edge_directions) hull.edge_directions.push_back(unit_vector(stretch(edge)));
        for (auto normal : sphere.face_normals) {
            hull.face_normals.push_back(unit_vector({normal[0] / radius[0], normal[1] / radius[1], normal[2] / radius[2]}));
        }
        for (std::size_t axis = 0; axis < offset.size(); ++axis) {
            geometry->extent[axis] = std::max(geometry->extent[axis], std::abs(offset[axis]) + radius[axis]);
        }
    }
    contact_geometry_ = std::move(geometry);
    precise_ground_ = true;
}

SpatialContactShape PoleFall::spatial_shape() const noexcept {
    const auto [x, y, z] = contact_geometry_->extent;
    const double weight = bending_ ? std::max({std::abs(bending_->weight(-z)), std::abs(bending_->weight(z)),
        std::abs(bending_->weight(bending_->hinge))}) : 0;
    const SweepBody local{0, 0, 0, 0, 0, 0, 0, 0, 2 * (x + (bending_ ? weight * std::abs(bending_->state.angle.x) : 0)),
        2 * (y + (bending_ ? weight * std::abs(bending_->state.angle.y) : 0)), 2 * z};
    const auto& pieces = contact_geometry_->pieces;
    return {local, {}, {}, nullptr, {}, &contact_geometry_->hull, {}, pieces.empty() ? nullptr : &pieces, this};
}

double PoleFall::spatial_gravity() const noexcept {
    return contact_geometry_ && !settled_ ? gravity : 0;
}

double PoleFall::bending_sweep_speed() const noexcept {
    if (!bending_) return 0;
    const auto& mode = *bending_;
    const double z = contact_geometry_->extent[2];
    const double weight = std::max({std::abs(mode.weight(z)), std::abs(mode.weight(-z)), std::abs(mode.weight(mode.hinge))});
    const auto& [angle, rate, permanent, work] = mode.state;
    return weight * std::hypot(std::hypot(rate.x, rate.y),
        std::sqrt(mode.material.stiffness / mode.inertia) * std::hypot(angle.x - permanent.x, angle.y - permanent.y));
}
void PoleFall::advance(double dt, std::optional<double> step_start) noexcept {
    if (dt <= 0) return;
    const double initial_time = step_start ? std::max(0.0, *step_start - release_time_) : elapsed_;
    elapsed_ = initial_time + dt;
    if (settled_) return;
    double report[rollover_result_size];
    bool level_support = true;
    const bool clamped = slipbase_clamp_history_ && slipbase_clamp_history_->engaged();
    const auto steps = static_cast<std::size_t>(std::ceil(dt / (clamped || bending_ || ground_compliance_ ? 0.0005 : 0.002)));
    const auto initial_velocity = ground_compression_ ? velocity() : Vector{};
    const auto initial_angular = ground_compression_ ? angular_velocity() : Vector{};
    const auto* attachments = contact_geometry_ && !contact_geometry_->attachments.empty() ? &contact_geometry_->attachments : nullptr;
    advance_body(state_.data(), settings_.data(), steps, dt / steps, report, &ground_contacts_, initial_time, center_offset_, tip_radius_,
        precise_ground_, ground_vertices_.get(), wheel_rolling_resistance_, road_strip_.get(),
        road_strip_ || road_surface_ || has_attachment_mass() || slipbase_ || ground_compliance_ ? &level_support : nullptr,
        road_surface_.get(), road_segment_, pole_lane_road_, inverse_inertia_products_, attachments,
        slipbase_ ? &*slipbase_ : nullptr, &last_slipbase_contact_s_, &slipbase_impulse_,
        upper_plate_ ? &upper_plate_->bottom_faces : nullptr, clamped ? &*slipbase_clamps_ : nullptr,
        clamped ? &*slipbase_clamp_history_ : nullptr, bending_ ? &*bending_ : nullptr,
        ground_compliance_ ? &*ground_compliance_ : nullptr, ground_compression_ ? &*ground_compression_ : nullptr, ground_edges_.get(),
        slipbase_clamps_ ? slipbase_clamps_->plate_friction : std::nullopt);
    ground_impulse_ += report[0];
    const auto linear = velocity(), angular = angular_velocity();
    const int support_points = tip_radius_ || wheel_rolling_resistance_ ? 2 : 4;
    bool resting = level_support && report[2] >= support_points && dot(linear, linear) < 0.01 * 0.01 &&
        dot(angular, angular) < 0.01 * 0.01 && bending_sweep_speed() < 0.001;
    if (ground_compression_) {
        // A soft contact can have zero speed at maximum compression while its
        // spring is still about to rebound. Require stable support before sleep.
        const auto dv = add(linear, scale(initial_velocity, -1));
        const auto dw = add(angular, scale(initial_angular, -1));
        const bool quiet = resting && dot(dv, dv) < 0.25 * 0.25 * dt * dt && dot(dw, dw) < 0.25 * 0.25 * dt * dt;
        auto& time = ground_compression_->settling_time;
        time = quiet ? time + dt : 0;
        resting = time >= 0.05;
    }
    if (resting) {
        std::fill(state_.begin() + 7, state_.end(), 0.0);
        settled_ = true;
    }
}

double PoleFall::angular_sweep_speed() const noexcept {
    const auto rate = angular_velocity();
    if (bending_) {
        const auto extent = spatial_shape().body;
        return std::sqrt(dot(rate, rate)) * std::hypot(extent.length, extent.width, extent.height) / 2 + bending_sweep_speed();
    }
    if (contact_geometry_ && !contact_geometry_->attachments.empty()) {
        const auto [x, y, z] = contact_geometry_->extent;
        return std::sqrt(dot(rate, rate)) * std::hypot(x, y, z);
    }
    const double tip_height = 2 * settings_[6] - center_offset_[2];
    if (has_attachment_mass()) return std::sqrt(dot(rate, rate)) * std::hypot(settings_[4] + std::abs(center_offset_[0]),
        settings_[5] + std::abs(center_offset_[1]), std::max(std::abs(center_offset_[2]), std::abs(tip_height)));
    return std::sqrt(dot(rate, rate)) * std::hypot(settings_[4], settings_[5], tip_height);
}

SweepBody PoleFall::footprint() const noexcept {
    return footprint(-INFINITY, INFINITY);
}

SweepBody PoleFall::footprint(double lower, double upper) const noexcept {
    const auto q = load_quaternion(state_.data() + 3);
    const auto up_axis = axis();
    const double heading = yaw();
    const Vector forward{std::cos(heading), std::sin(heading), 0};
    const Vector side{-forward[1], forward[0], 0};
    const double horizontal = std::hypot(up_axis[0], up_axis[1]);
    const auto x_arm = scale(rotate(q, {1, 0, 0}), settings_[4]);
    const auto y_arm = scale(rotate(q, {0, 1, 0}), settings_[5]);
    const double z_skin = tip_radius_ ? settings_[4] * horizontal : std::abs(x_arm[2]) + std::abs(y_arm[2]);
    const auto reference = shaft_reference();
    double first = -center_offset_[2], last = 2 * settings_[6] - center_offset_[2];
    if (std::abs(up_axis[2]) > 1e-8) {
        const double a = (lower - z_skin - reference[2]) / up_axis[2];
        const double b = (upper + z_skin - reference[2]) / up_axis[2];
        first = std::clamp(std::min(a, b), first, last);
        last = std::clamp(std::max(a, b), first, last);
    }
    auto point = add(reference, scale(up_axis, (first + last) / 2));
    double length, width, height;
    if (tip_radius_) {
        const auto radius_at = [&](double station) {
            const double fraction = (station + center_offset_[2]) / (2 * settings_[6]);
            return (1 - fraction) * settings_[4] + fraction * *tip_radius_;
        };
        const double r1 = radius_at(first), r2 = radius_at(last), vertical = std::abs(up_axis[2]);
        const double rear = std::min(first * horizontal - r1 * vertical, last * horizontal - r2 * vertical);
        const double front = std::max(first * horizontal + r1 * vertical, last * horizontal + r2 * vertical);
        const double bottom = std::min(first * up_axis[2] - r1 * horizontal, last * up_axis[2] - r2 * horizontal);
        const double top = std::max(first * up_axis[2] + r1 * horizontal, last * up_axis[2] + r2 * horizontal);
        point = add(reference, scale(forward, (front + rear) / 2));
        point[2] += (top + bottom) / 2;
        length = front - rear;
        width = 2 * std::max(r1, r2);
        height = top - bottom;
    } else {
        length = (last - first) * horizontal + 2 * (std::abs(dot(x_arm, forward)) + std::abs(dot(y_arm, forward)));
        width = 2 * (std::abs(dot(x_arm, side)) + std::abs(dot(y_arm, side)));
        height = 2 * ((last - first) * std::abs(up_axis[2]) / 2 + z_skin);
    }
    if (contact_geometry_ && (bending_ || !contact_geometry_->attachments.empty())) {
        const auto world = [&](Vector local) { return add(center(), rotate(q, bend_point(local,
            bending_ ? &*bending_ : nullptr, bending_ ? bending_->state.angle : PlaneVector{}))); };
        Vector minimum{INFINITY, INFINITY, INFINITY}, maximum{-INFINITY, -INFINITY, -INFINITY};
        if (point[2] + height / 2 >= lower && point[2] - height / 2 <= upper) {
            const double x = dot(point, forward), y = dot(point, side);
            minimum = {x - length / 2, y - width / 2, point[2] - height / 2};
            maximum = {x + length / 2, y + width / 2, point[2] + height / 2};
        }
        const auto include = [&](Vector vertex) {
            const Vector projected{dot(vertex, forward), dot(vertex, side), vertex[2]};
            for (std::size_t k = 0; k < projected.size(); ++k) {
                minimum[k] = std::min(minimum[k], projected[k]);
                maximum[k] = std::max(maximum[k], projected[k]);
            }
        };
        if (bending_) {
            for (const auto& piece : contact_geometry_->pieces) for (const auto corner : piece.hull.points) {
                // Include the full bent shaft in the broad phase even when requesting a vertical slice.
                include(world(corner));
            }
        }
        for (const auto& attachment : contact_geometry_->attachments) {
            for (const auto vertex : attachment.vertices) {
                const auto w = world(vertex);
                if (w[2] >= lower && w[2] <= upper) include(w);
            }
            if (std::isfinite(lower) || std::isfinite(upper)) for (const auto [i, j] : attachment.edges) {
                const auto a = world(attachment.vertices[i]), b = world(attachment.vertices[j]);
                for (const double plane : {lower, upper}) if (std::min(a[2], b[2]) < plane && plane < std::max(a[2], b[2])) {
                    include(add(a, scale(add(b, scale(a, -1)), (plane - a[2]) / (b[2] - a[2]))));
                }
            }
        }
        if (minimum[2] <= maximum[2]) {
            const auto midpoint = scale(add(minimum, maximum), 0.5);
            point = add(add(scale(forward, midpoint[0]), scale(side, midpoint[1])), {0, 0, midpoint[2]});
            length = maximum[0] - minimum[0];
            width = maximum[1] - minimum[1];
            height = maximum[2] - minimum[2];
        }
    }
    const auto speed = velocity_at(point);
    const auto rate = cross(angular_velocity(), up_axis);
    const double projection_square = up_axis[0] * up_axis[0] + up_axis[1] * up_axis[1];
    const double heading_rate = projection_square > 1e-6 ? (up_axis[0] * rate[1] - up_axis[1] * rate[0]) / projection_square : 0;
    return {point[0], point[1], point[2] - height / 2, heading, speed[0], speed[1], speed[2], heading_rate,
        length, width, height, false, nullptr, 0};
}

}  // namespace junction
