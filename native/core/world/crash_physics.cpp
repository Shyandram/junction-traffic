#include "world/crash_physics.h"

#include "../ragdoll.h"
#include "../world.h"  // junction::PhysicsWorld (the top-level physics world; "world.h" would find the traffic world's header)
#include "world/world.h"
#include "yyjson.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <set>
#include <stdexcept>

namespace junction::world {
namespace {

constexpr const char* kVersion = "world-v1";
constexpr const char* kTypes[] = {"car", "motorcycle", "bicycle", "bus", "heavy_vehicle", "articulated_vehicle"};
// VehicleState::Spec order (native/core/vehicle.h), the package keys of research/crash-physics-specs.mjs.
constexpr const char* kSpecKeys[crash_spec_fields] = {"mass", "inertia", "a", "b", "wheelbase", "track", "cg_height", "front",
    "max_steer", "steer_rate", "power", "brake_front", "drive_front", "lean", "cda", "rolling", "cornering_front", "cornering_rear",
    "pitch_stiffness", "pitch_damping", "pitch_inertia", "roll_stiffness", "roll_damping", "roll_inertia"};
constexpr std::size_t kSpecMass = 0, kSpecInertia = 1, kSpecA = 2, kSpecB = 3, kSpecTrack = 5, kSpecMaxSteer = 8, kSpecLean = 13;
constexpr std::size_t kSpecCgHeight = 6, kSpecPitchStiffness = 18, kSpecPitchDamping = 19, kSpecPitchInertia = 20,
    kSpecRollStiffness = 21, kSpecRollDamping = 22, kSpecRollInertia = 23;

// The rest rule of the legacy post-crash path (world.cpp:7050): below both thresholds the vehicle stops (register K-28).
constexpr double kRestSpeedMps = 0.05;
constexpr double kRestYawRateRadS = 0.02;

[[noreturn]] void fail(const std::string& message) { throw std::runtime_error("closed_loop.crash_physics: " + message); }

double wrap_angle(double angle) noexcept { return std::atan2(std::sin(angle), std::cos(angle)); }

struct RoadEdgeSection {
    double across, elevation, across_rate, elevation_rate;
};

std::optional<RoadEdgeSection> road_edge_section(const std::vector<Vec3>& edge, const Vec3& center, PlaneVector forward, int side) {
    if (edge.size() < 2) return std::nullopt;
    std::optional<RoadEdgeSection> selected;
    const PlaneVector left{-forward.y, forward.x};
    const auto along = [&](const Vec3& point) {
        return (point[0] - center[0]) * forward.x + (point[1] - center[1]) * forward.y;
    };
    double a = along(edge.front());
    for (std::size_t i = 1; i < edge.size(); ++i) {
        const double b = along(edge[i]);
        if (std::min(a, b) <= 1e-7 && std::max(a, b) >= -1e-7 && std::abs(b - a) > 1e-7) {
            const auto& start = edge[i - 1];
            const auto& end = edge[i];
            const double fraction = std::clamp(-a / (b - a), 0.0, 1.0);
            const double x = start[0] + (end[0] - start[0]) * fraction - center[0];
            const double y = start[1] + (end[1] - start[1]) * fraction - center[1];
            const double across = x * left.x + y * left.y;
            if (side * across > 1e-5 && (!selected || std::abs(across) < std::abs(selected->across))) {
                selected = {across, start[2] + (end[2] - start[2]) * fraction,
                    ((end[0] - start[0]) * left.x + (end[1] - start[1]) * left.y) / (b - a),
                    (end[2] - start[2]) / (b - a)};
            }
        }
        a = b;
    }
    return selected;
}

ArticulationRoadPlane boundary_road_plane(ArticulationRoadPlane fallback, PlaneVector forward,
    const Scenario::LaneRoadBoundaries& boundaries) {
    const auto left = road_edge_section(boundaries.left, fallback.origin, forward, 1);
    const auto right = road_edge_section(boundaries.right, fallback.origin, forward, -1);
    if (!left || !right) return fallback;
    const double width = left->across - right->across;
    const double fraction = -right->across / width;
    const double bank = (left->elevation - right->elevation) / width;
    const double grade = fraction * (left->elevation_rate - bank * left->across_rate) +
        (1 - fraction) * (right->elevation_rate - bank * right->across_rate);
    return {{fallback.origin[0], fallback.origin[1], right->elevation + fraction * (left->elevation - right->elevation)},
        {forward.x * grade - forward.y * bank, forward.y * grade + forward.x * bank}, true};
}

struct LaneRoadSample {
    ArticulationRoadPlane plane;
    const Segment* segment;
    std::size_t span;
    const Scenario::LaneRoadBoundaries* boundaries;
    double half_width;
};

std::optional<LaneRoadSample> lane_road_sample(const Scenario& scenario, const Vec3& body,
    const SegmentLocation* guided, bool crossfall) {
    std::optional<LaneRoadSample> selected;
    double best = std::numeric_limits<double>::infinity();
    bool on_guided_path = false;
    for (const auto& strip : scenario.network.projection_segments()) {
        const auto& loc = strip.segment->location;
        const bool preferred = guided && loc.kind == guided->kind && loc.lane_id == guided->lane_id &&
            loc.movement_id == guided->movement_id && loc.from_lane_id == guided->from_lane_id && loc.to_lane_id == guided->to_lane_id;
        if (on_guided_path && !preferred) continue;
        const auto boundary = loc.kind == SegmentLocation::Kind::Lane
            ? scenario.crash_road_boundaries.find(loc.lane_id) : scenario.crash_road_boundaries.end();
        for (std::size_t index = 0; index < strip.segment->spans.size(); ++index) {
            const auto& span = strip.segment->spans[index];
            const auto& [ux, uy, uz] = span.direction;
            const double planar_squared = ux * ux + uy * uy;
            if (planar_squared < 1e-10) continue;
            const double station = std::clamp(((body[0] - span.start[0]) * ux + (body[1] - span.start[1]) * uy) / planar_squared,
                0.0, span.end - span.offset);
            const Vec3 point{span.start[0] + station * ux, span.start[1] + station * uy, span.start[2] + station * uz};
            const double dx = body[0] - point[0], dy = body[1] - point[1];
            const double horizontal = dx * dx + dy * dy, width = strip.half_width + 0.75;
            if (horizontal > width * width) continue;
            ArticulationRoadPlane plane{point, {uz * ux / planar_squared, uz * uy / planar_squared}};
            if (crossfall && boundary != scenario.crash_road_boundaries.end()) {
                const double inv_planar = 1 / std::sqrt(planar_squared);
                plane = boundary_road_plane(plane, {ux * inv_planar, uy * inv_planar}, boundary->second);
            }
            const double dz = body[2] - (plane.from_boundaries ? plane.height(body[0], body[1]) : point[2]);
            if (std::abs(dz) > 1.5) continue;
            const double score = horizontal + 4 * dz * dz;
            if (preferred == on_guided_path && score >= best) continue;
            on_guided_path = preferred;
            best = score;
            selected = {plane, strip.segment, index,
                boundary != scenario.crash_road_boundaries.end() ? &boundary->second : nullptr, strip.half_width};
        }
    }
    return selected;
}

std::optional<ArticulationRoadStrip> lane_road_strip(const LaneRoadSample& sample, bool include_planar, bool steps) {
    const auto& spans = sample.segment->spans;
    const auto& direction = spans[sample.span].direction;
    const double length = std::hypot(direction[0], direction[1]);
    const PlaneVector forward{direction[0] / length, direction[1] / length};
    const auto collinear = [&](const Span& span) {
        const auto [x, y, z] = span.direction;
        const double across = x * forward.y - y * forward.x;
        return x * forward.x + y * forward.y > 1e-5 && std::abs(across) < 1e-7 * std::hypot(x, y);
    };
    const auto vertical = [](const Span& span) {
        return std::hypot(span.direction[0], span.direction[1]) < 1e-10 && std::abs(span.direction[2]) > 0.99;
    };
    std::size_t first = sample.span, last = first;
    while (first) {
        if (collinear(spans[first - 1])) --first;
        else if (steps && first >= 2 && vertical(spans[first - 1]) && collinear(spans[first - 2])) first -= 2;
        else break;
    }
    while (last + 1 < spans.size()) {
        if (collinear(spans[last + 1])) ++last;
        else if (steps && last + 2 < spans.size() && vertical(spans[last + 1]) && collinear(spans[last + 2])) last += 2;
        else break;
    }
    if (last == first && !include_planar) return std::nullopt;

    const auto& start = spans[first].start;
    ArticulationRoadStrip strip{{start[0], start[1]}, forward,
        sample.plane.gradient.y * forward.x - sample.plane.gradient.x * forward.y, sample.plane.from_boundaries, {},
        steps ? sample.half_width : 0};
    const auto append = [&](const Vec3& point, int step_side = 0) {
        double height = point[2];
        if (strip.from_boundaries) {
            // Survey the approach or departure side at a station where the two
            // end elevations share the same planar coordinates.
            const double offset = step_side * 1e-6;
            const auto surveyed = boundary_road_plane({{point[0] + offset * forward.x, point[1] + offset * forward.y, point[2]}},
                forward, *sample.boundaries);
            if (!surveyed.from_boundaries) return false;
            height = step_side ? surveyed.height(point[0], point[1]) : surveyed.origin[2];
        }
        const double s = strip.station(point[0], point[1]);
        if (step_side > 0 && !strip.stations.empty() && std::abs(s - strip.stations.back()[0]) < 1e-6) {
            if (sample.boundaries) {
                const auto left = road_edge_section(sample.boundaries->left, point, forward, 1);
                const auto right = road_edge_section(sample.boundaries->right, point, forward, -1);
                if (left && right) strip.step_extents.push_back({strip.stations.size() - 1, right->across, left->across});
            }
            strip.stations.push_back({strip.stations.back()[0], height});
        } else {
            if (!strip.stations.empty() && s - strip.stations.back()[0] < 1e-6) return false;
            strip.stations.push_back({s, height});
        }
        return true;
    };
    for (std::size_t i = first; i <= last; ++i) {
        const int side = steps && vertical(spans[i]) ? -1 : steps && i > first && vertical(spans[i - 1]) ? 1 : 0;
        if (!append(spans[i].start, side)) return std::nullopt;
    }
    const auto& end = spans[last];
    const double run = end.end - end.offset;
    if (!append({end.start[0] + run * end.direction[0], end.start[1] + run * end.direction[1],
        end.start[2] + run * end.direction[2]})) return std::nullopt;
    if (include_planar) return strip;
    const auto first_plane = strip.plane(0);
    for (std::size_t i = 2; i < strip.stations.size(); ++i) {
        const auto [station, height] = strip.stations[i];
        const double x = start[0] + forward.x * station, y = start[1] + forward.y * station;
        if (std::abs(height - first_plane.height(x, y)) > 1e-6) return strip;
    }
    return std::nullopt;
}

std::vector<WheelRoadSurface::Cut> wheel_road_cuts(const SegmentProjectionInfo& projection,
    const Scenario::LaneRoadBoundaries* boundaries) {
    const auto& spans = projection.segment->spans;
    if (spans.empty()) return {};
    std::vector<Vec3> points;
    points.reserve(spans.size() + 1);
    for (const auto& span : spans) points.push_back(span.start);
    const auto& last = spans.back();
    const double remaining = last.end - last.offset;
    points.push_back({last.start[0] + remaining * last.direction[0], last.start[1] + remaining * last.direction[1],
        last.start[2] + remaining * last.direction[2]});
    const auto same_station = [](const Vec3& a, const Vec3& b) {
        return std::hypot(a[0] - b[0], a[1] - b[1]) < 1e-8;
    };
    if (std::all_of(points.begin() + 1, points.end(), [&](const auto& p) { return same_station(points.front(), p); })) return {};
    std::vector<WheelRoadSurface::Cut> cuts;
    cuts.reserve(points.size());
    if (boundaries && boundaries->left.size() == points.size() && boundaries->right.size() == points.size()) {
        for (std::size_t i = 0; i < points.size(); ++i) cuts.push_back({boundaries->left[i], boundaries->right[i]});
        return cuts;
    }
    const auto unit = [](const Vec3& a, const Vec3& b) {
        const double dx = b[0] - a[0], dy = b[1] - a[1], length = std::hypot(dx, dy);
        return length > 1e-8 ? PlaneVector{dx / length, dy / length} : PlaneVector{};
    };
    for (std::size_t i = 0; i < points.size(); ++i) {
        const auto& point = points[i];
        std::size_t before = i, after = i;
        while (before > 0 && same_station(points[before], point)) --before;
        while (after + 1 < points.size() && same_station(points[after], point)) ++after;
        const auto incoming = unit(points[before], point), outgoing = unit(point, points[after]);
        const double x = incoming.x + outgoing.x, y = incoming.y + outgoing.y;
        const double norm = std::hypot(x, y);
        const PlaneVector forward = norm > 1e-8 ? PlaneVector{x / norm, y / norm} : outgoing;
        const auto incoming_dot = forward.x * incoming.x + forward.y * incoming.y;
        const double width = incoming_dot > 0 ? projection.half_width / std::max(0.35, incoming_dot) : projection.half_width;
        const auto offset = [&](double across, double z) {
            return Vec3{point[0] - forward.y * across, point[1] + forward.x * across, z};
        };
        if (boundaries) {
            double margin = 0;
            if (i == 0 || (i > 0 && same_station(points[i - 1], point))) margin = 1e-6;
            if (i + 1 == points.size() || (i + 1 < points.size() && same_station(points[i + 1], point))) margin = -1e-6;
            const Vec3 sample{point[0] + margin * forward.x, point[1] + margin * forward.y, point[2]};
            const auto left = road_edge_section(boundaries->left, sample, forward, 1);
            const auto right = road_edge_section(boundaries->right, sample, forward, -1);
            if (left && right) {
                cuts.push_back({offset(left->across - margin * left->across_rate, left->elevation - margin * left->elevation_rate),
                    offset(right->across - margin * right->across_rate, right->elevation - margin * right->elevation_rate)});
                continue;
            }
        }
        cuts.push_back({offset(width, point[2]), offset(-width, point[2])});
    }
    return cuts;
}

double number(yyjson_val* object, const char* key, const std::string& where) {
    yyjson_val* value = yyjson_obj_get(object, key);
    if (!value || !yyjson_is_num(value) || !std::isfinite(yyjson_get_num(value))) fail(where + ": missing field " + key);
    return yyjson_get_num(value);
}

GuardrailPostCurve read_guardrail_post_curve(yyjson_val* value, const std::string& where,
    std::optional<double> first_fracture = std::nullopt) {
    if (!yyjson_is_arr(value)) fail(where + ": expected a force and displacement curve");
    GuardrailPostCurve law;
    std::size_t index = 0, count = 0;
    yyjson_val* point = nullptr;
    yyjson_arr_foreach(value, index, count, point) {
        auto* displacement = yyjson_arr_get(point, 0);
        auto* force = yyjson_arr_get(point, 1);
        if (yyjson_arr_size(point) != 2 || !yyjson_is_num(displacement) || !yyjson_is_num(force)) {
            fail(where + ": expected pairs of deflection in metres and resisting force in newtons");
        }
        law.points.push_back({yyjson_get_num(displacement), yyjson_get_num(force)});
    }
    if (!law.valid()) fail(where + ": expected zero origin, positive initial stiffness, increasing deflection and finite nonnegative force");
    if (first_fracture && !(*first_fracture > 0 && *first_fracture < law.points.back().displacement)) {
        fail(where + ": first_fracture_displacement_m must be strictly between zero and the terminal deflection");
    }
    law.first_fracture_displacement = first_fracture;
    return law;
}

FrontLandmarks read_front_landmarks(yyjson_val* value, const std::string& id) {
    const auto where = "front_landmarks." + id;
    auto* longitudinal = yyjson_obj_get(value, "longitudinal");
    if (!yyjson_is_obj(value) || yyjson_obj_size(value) != (longitudinal ? 5 : 4)) {
        fail(where + ": expected four heights in metres and optional longitudinal landmarks");
    }
    FrontLandmarks result{number(value, "bumper_bottom_m", where), number(value, "bumper_top_m", where),
        number(value, "bonnet_leading_edge_m", where), number(value, "roof_height_m", where), std::nullopt};
    if (!(0 < result.bumper_bottom_m && result.bumper_bottom_m < result.bumper_top_m &&
        result.bumper_top_m < result.bonnet_leading_edge_m && result.bonnet_leading_edge_m < result.roof_height_m &&
        result.roof_height_m <= 4)) {
        fail(where + ": expected increasing heights above 0 m through a roof height of at most 4 m");
    }
    if (longitudinal) {
        const auto location = where + ".longitudinal";
        if (!yyjson_is_obj(longitudinal) || yyjson_obj_size(longitudinal) != 5) fail(location + ": expected five landmarks");
        const FrontLandmarks::Longitudinal shape{
            number(longitudinal, "bonnet_leading_edge_setback_m", location),
            number(longitudinal, "windscreen_base_height_m", location),
            number(longitudinal, "windscreen_wad_m", location),
            number(longitudinal, "windscreen_top_setback_m", location),
            number(longitudinal, "windscreen_top_height_m", location),
        };
        if (!(0 <= shape.bonnet_leading_edge_setback_m && shape.bonnet_leading_edge_setback_m < shape.windscreen_top_setback_m &&
            result.bonnet_leading_edge_m < shape.windscreen_base_height_m && shape.windscreen_base_height_m < shape.windscreen_top_height_m &&
            shape.windscreen_top_height_m <= result.roof_height_m && 0.5 <= shape.windscreen_wad_m && shape.windscreen_wad_m <= 6)) {
            fail(location + ": expected increasing setbacks and heights, with a windscreen WAD between 0.5 and 6 m");
        }
        result.longitudinal = shape;
        try {
            front_windscreen_base_setback(result);
        } catch (const std::invalid_argument& error) {
            fail(location + ": " + error.what());
        }
    }
    return result;
}

// vehicle_bodies.<variant>: { length_m, profile } of a car or { length_m, spheres, boxes, rider } of a motorcycle; other keys are the
// measuring script's notes (mesh, hash, landmarks).
bodies::VehicleShape read_vehicle_body(yyjson_val* value, const std::string& where) {
    bodies::VehicleShape shape;
    shape.length = number(value, "length_m", where);
    const auto row = [&](yyjson_val* at, std::size_t size) {
        std::array<double, 5> out{};
        if (yyjson_arr_size(at) != size) fail(where + ": expected rows of " + std::to_string(size) + " numbers");
        for (std::size_t i = 0; i < size; ++i) {
            auto* n = yyjson_arr_get(at, i);
            if (!yyjson_is_num(n)) fail(where + ": expected numbers");
            out[i] = yyjson_get_num(n);
        }
        return out;
    };
    const auto each = [&](const char* key, std::size_t size, const auto& add) {
        std::size_t i = 0, count = 0;
        yyjson_val* at = nullptr;
        yyjson_arr_foreach(yyjson_obj_get(value, key), i, count, at) add(row(at, size));
    };
    each("profile", 2, [&](const auto& p) { shape.profile.push_back({p[0], p[1]}); });
    each("spheres", 5, [&](const auto& p) { shape.spheres.push_back({{p[0], p[1], p[2]}, p[3], -1, p[4] != 0}); });
    each("boxes", 5, [&](const auto& p) {  // x from, x to, half width, z from, z to
        shape.boxes.push_back({{(p[0] + p[1]) / 2, 0, (p[3] + p[4]) / 2}, {(p[1] - p[0]) / 2, p[2], (p[4] - p[3]) / 2}});
    });
    if (auto* rider = yyjson_obj_get(value, "rider")) {
        const auto point = [&](const char* key) { const auto p = row(yyjson_obj_get(rider, key), 3); return bodies::Vec{p[0], p[1], p[2]}; };
        shape.seat = bodies::VehicleShape::Seat{point("pelvis"), point("grip"), point("foot"), number(rider, "lean_deg", where) * 3.14159265358979323846 / 180};
    }
    if (!(shape.length > 0) || (shape.profile.size() < 3 && shape.spheres.empty())) fail(where + ": expected a length and a profile or contact spheres");
    return shape;
}

CampbellMaterial read_campbell_material(yyjson_val* value, const std::string& where, bool with_load_drop = false) {
    auto* drop = with_load_drop ? yyjson_obj_get(value, "load_drop") : nullptr;
    if (!yyjson_is_obj(value) || yyjson_obj_size(value) != (drop ? 4 : 3)) fail(where + ": expected three contact parameters and an optional vehicle load drop");
    CampbellMaterial material{number(value, "yield_force_n", where), number(value, "crush_stiffness_n_per_m", where),
        number(value, "unloading_stiffness_n_per_m", where)};
    if (drop) {
        const auto location = where + ".load_drop";
        if (!yyjson_is_obj(drop) || yyjson_obj_size(drop) != 2) fail(location + ": expected a compression and retained force fraction");
        material.load_drop = CampbellMaterial::LoadDrop{number(drop, "compression_m", location),
            number(drop, "retained_force_fraction", location)};
    }
    try {
        CampbellContact(1, 1, material);
    } catch (const std::invalid_argument& error) {
        fail(where + ": " + error.what());
    }
    return material;
}

double trailer_axle_load(const ArticulationSpec& spec) {
    return spec.trailer_mass * (9.81 * (spec.trailer_hitch / (spec.trailer_hitch - spec.trailer_axle)));
}

ArticulationSpec read_articulation(yyjson_val* value, const std::string& where) {
    auto* roll = yyjson_obj_get(value, "trailer_roll");
    auto* roll_hitch = yyjson_obj_get(value, "roll_hitch");
    auto* stop = yyjson_obj_get(value, "hitch_angle_limit_rad");
    auto* yaw_cushion = yyjson_obj_get(value, "hitch_yaw_cushion");
    auto* vertical = yyjson_obj_get(value, "vertical_hitch");
    auto* self = yyjson_obj_get(value, "self_contact");
    auto* external = yyjson_obj_get(value, "spatial_external_contacts");
    auto* road = yyjson_obj_get(value, "spatial_road_contacts");
    auto* grade = yyjson_obj_get(value, "lane_grade_contacts");
    auto* crossfall = yyjson_obj_get(value, "lane_crossfall_contacts");
    auto* profile = yyjson_obj_get(value, "lane_profile_contacts");
    auto* steps = yyjson_obj_get(value, "lane_step_contacts");
    auto* trailer_pitch = yyjson_obj_get(value, "trailer_road_pitch");
    auto* tractor_loads = yyjson_obj_get(value, "tractor_static_axle_loads_n");
    auto* drive_tandem = yyjson_obj_get(value, "tractor_drive_tandem");
    auto* tandem = yyjson_obj_get(value, "trailer_tandem");
    const std::size_t fields = 10 + (roll != nullptr) + (roll_hitch != nullptr) + (stop != nullptr) + (yaw_cushion != nullptr) +
        (vertical != nullptr) + (self != nullptr) +
        (external != nullptr) + (road != nullptr) + (grade != nullptr) + (crossfall != nullptr) + (profile != nullptr) +
        (trailer_pitch != nullptr) + (tractor_loads != nullptr) + (drive_tandem != nullptr) + (tandem != nullptr) + (steps != nullptr);
    if (!yyjson_is_obj(value) || yyjson_obj_size(value) != fields) {
        fail(where + ": unexpected articulation parameters");
    }
    ArticulationSpec spec{
        number(value, "tractor_length_m", where), number(value, "tractor_mass_kg", where),
        number(value, "tractor_yaw_inertia_kg_m2", where), number(value, "tractor_hitch_offset_m", where),
        number(value, "trailer_length_m", where), number(value, "trailer_mass_kg", where),
        number(value, "trailer_yaw_inertia_kg_m2", where), number(value, "trailer_hitch_offset_m", where),
        number(value, "trailer_axle_offset_m", where), number(value, "trailer_cornering_stiffness_n_per_rad", where),
    };
    if (!(spec.tractor_length > 0 && spec.trailer_length > 0 &&
        spec.tractor_hitch >= -spec.tractor_length / 2 && spec.tractor_hitch < 0 &&
        spec.trailer_hitch > 0 && spec.trailer_hitch <= spec.trailer_length / 2 &&
        spec.trailer_axle >= -spec.trailer_length / 2 && spec.trailer_axle < 0 && spec.cornering_stiffness > 0)) {
        fail(where + ": expected positive lengths and stiffness, rear tractor hitch and trailer axle, and front trailer hitch");
    }
    for (const double value : {spec.tractor_mass, spec.trailer_mass, spec.tractor_inertia, spec.trailer_inertia}) {
        if (!(value > 0 && std::isfinite(1 / value))) fail(where + ": mass and yaw inertia must be positive");
    }
    if (tractor_loads) {
        const auto name = where + ".tractor_static_axle_loads_n";
        if (!yyjson_is_obj(tractor_loads) || yyjson_obj_size(tractor_loads) != 2) {
            fail(name + ": expected front and rear axle loads");
        }
        const VehicleAxleLoads loads{number(tractor_loads, "front", name), number(tractor_loads, "rear", name)};
        if (!loads.valid()) fail(name + ": axle loads and their sum must be positive and finite");
        spec.tractor_static_axle_loads = loads;
    }
    if (drive_tandem) {
        const auto name = where + ".tractor_drive_tandem";
        if (!yyjson_is_obj(drive_tandem) || yyjson_obj_size(drive_tandem) != 2 || !spec.tractor_static_axle_loads) {
            fail(name + ": spacing_m and front_load_fraction require tractor_static_axle_loads_n");
        }
        spec.tractor_drive_tandem = TandemTyres{number(drive_tandem, "spacing_m", name), number(drive_tandem, "front_load_fraction", name)};
    }
    if (stop) {
        spec.hitch_angle_limit = number(value, "hitch_angle_limit_rad", where);
        if (!(spec.hitch_angle_limit > 0 && spec.hitch_angle_limit < 3.14159265358979323846)) {
            fail(where + ": hitch_angle_limit_rad must be between 0 and pi radians");
        }
    }
    if (yaw_cushion) {
        const auto name = where + ".hitch_yaw_cushion";
        if (!yyjson_is_obj(yaw_cushion) || yyjson_obj_size(yaw_cushion) != 3 || !stop) {
            fail(name + ": engagement_angle_rad, stiffness_nm_per_rad and damping_nms_per_rad require hitch_angle_limit_rad");
        }
        const HitchYawCushion cushion{number(yaw_cushion, "engagement_angle_rad", name),
            number(yaw_cushion, "stiffness_nm_per_rad", name), number(yaw_cushion, "damping_nms_per_rad", name)};
        if (!cushion.valid(spec.hitch_angle_limit, 1 / spec.tractor_inertia + 1 / spec.trailer_inertia)) {
            fail(name + ": expected engagement below the hard limit, positive stiffness and nonnegative damping in the supported range");
        }
        spec.hitch_yaw_cushion = cushion;
    }
    if (roll) {
        const auto name = where + ".trailer_roll";
        const auto* floor = yyjson_obj_get(roll, "collision_floor_m");
        const auto* rollover = yyjson_obj_get(roll, "rollover_center_of_mass_height_m");
        auto* coupled_hitch = yyjson_obj_get(roll, "roll_coupled_hitch");
        const auto size = 7U + static_cast<unsigned>(floor != nullptr) + static_cast<unsigned>(rollover != nullptr) +
            static_cast<unsigned>(coupled_hitch != nullptr);
        if (!yyjson_is_obj(roll) || yyjson_obj_size(roll) != size || (coupled_hitch && !yyjson_is_bool(coupled_hitch))) {
            fail(name + ": expected seven roll and tyre parameters and optional collision_floor_m, rollover_center_of_mass_height_m and boolean roll_coupled_hitch");
        }
        const TrailerRollSpec support{
            number(roll, "track_m", name), number(roll, "roll_axis_height_m", name),
            number(roll, "roll_inertia_kg_m2", name), number(roll, "roll_stiffness_nm_per_rad", name),
            number(roll, "roll_damping_nms_per_rad", name), number(roll, "maximum_roll_rad", name),
            number(roll, "tyre_load_sensitivity", name),
            floor ? std::optional{number(roll, "collision_floor_m", name)} : std::nullopt,
            rollover ? std::optional{number(roll, "rollover_center_of_mass_height_m", name)} : std::nullopt,
            coupled_hitch && yyjson_get_bool(coupled_hitch),
        };
        if (support.roll_coupled_hitch && !support.center_of_mass_height) {
            fail(name + ": roll_coupled_hitch requires rollover_center_of_mass_height_m");
        }
        if (support.collision_floor && *support.collision_floor < 0) {
            fail(name + ": collision_floor_m must be nonnegative");
        }
        if (!(support.track > 0 && support.axis_height > 0 && support.inertia > 0 && std::isfinite(1 / support.inertia) &&
            support.stiffness > 0 && support.damping >= 0 && support.maximum_angle > 0 && support.maximum_angle < 1.5707963267948966 &&
            support.load_sensitivity >= 0 && support.load_sensitivity < 1)) {
            fail(name + ": expected positive geometry, inertia and stiffness, nonnegative damping, roll limit below pi/2 and sensitivity in [0, 1)");
        }
        const double axle_load = trailer_axle_load(spec);
        if (!(axle_load / 2 > 0) || !std::isfinite(axle_load) || !std::isfinite(axle_load * (support.track / 2)) ||
            !std::isfinite(support.stiffness / support.inertia) || !std::isfinite(support.damping / support.inertia)) {
            fail(name + ": axle load and suspension response must be finite");
        }
        if (support.center_of_mass_height) {
            if (!support.collision_floor || !(*support.collision_floor > 0)) {
                fail(name + ": rollover requires a positive collision_floor_m to locate the first body contact with the road");
            }
            const double offset = *support.center_of_mass_height - support.axis_height;
            const double center_inertia = support.inertia - axle_load / 9.81 * offset * offset;
            if (!(*support.center_of_mass_height > 0 && center_inertia > 0)) {
                fail(name + ": rollover center of mass height and inertia about the center of mass must be positive");
            }
        }
        spec.trailer_roll = support;
    }
    if (vertical) {
        const auto name = where + ".vertical_hitch";
        if (!spec.trailer_roll || !spec.trailer_roll->roll_coupled_hitch) fail(name + ": requires roll_coupled_hitch");
        const auto* floor = yyjson_obj_get(vertical, "tractor_collision_floor_m");
        auto* axle_loads = yyjson_obj_get(vertical, "tractor_suspension_axle_loads");
        if (!yyjson_is_obj(vertical) || yyjson_obj_size(vertical) != 7U + (floor != nullptr) + (axle_loads != nullptr)) {
            fail(name + ": expected seven parameters and optional tractor_collision_floor_m and tractor_suspension_axle_loads");
        }
        if (axle_loads && !yyjson_is_bool(axle_loads)) fail(name + ".tractor_suspension_axle_loads: expected a boolean");
        const VerticalHitchSpec suspension{
            number(vertical, "stiffness_n_per_m", name), number(vertical, "damping_ns_per_m", name),
            number(vertical, "tractor_heave_stiffness_n_per_m", name), number(vertical, "tractor_heave_damping_ns_per_m", name),
            number(vertical, "tractor_pitch_stiffness_nm_per_rad", name), number(vertical, "tractor_pitch_damping_nms_per_rad", name),
            number(vertical, "tractor_pitch_inertia_kg_m2", name),
            floor ? std::optional{number(vertical, "tractor_collision_floor_m", name)} : std::nullopt,
            axle_loads && yyjson_get_bool(axle_loads),
        };
        if (suspension.tractor_suspension_axle_loads && !spec.tractor_static_axle_loads) {
            fail(name + ".tractor_suspension_axle_loads: requires measured tractor_static_axle_loads_n");
        }
        if (suspension.collision_floor && *suspension.collision_floor < 0) fail(name + ": tractor_collision_floor_m must be nonnegative");
        if (!(suspension.stiffness > 0 && suspension.heave_stiffness > 0 && suspension.pitch_stiffness > 0 &&
            suspension.pitch_inertia > 0 && suspension.damping >= 0 && suspension.heave_damping >= 0 && suspension.pitch_damping >= 0)) {
            fail(name + ": expected positive stiffness and pitch inertia and nonnegative damping");
        }
        const TrailerRoll supported(*spec.trailer_roll, trailer_axle_load(spec), {});
        const double effective = 1 / spec.tractor_mass + spec.tractor_hitch * spec.tractor_hitch / suspension.pitch_inertia +
            supported.maximum_axis_vertical_inverse_mass();
        if (!(suspension.stiffness * effective <= 1e8 && std::isfinite(suspension.damping * effective) &&
            std::isfinite(suspension.heave_stiffness / spec.tractor_mass) && std::isfinite(suspension.heave_damping / spec.tractor_mass) &&
            std::isfinite(suspension.pitch_stiffness / suspension.pitch_inertia) && std::isfinite(suspension.pitch_damping / suspension.pitch_inertia))) {
            fail(name + ": suspension rates must be finite and the coupling frequency must be at most 10000 rad/s");
        }
        spec.vertical_hitch = suspension;
    }
    if (self) {
        const auto name = where + ".self_contact";
        if (!spec.vertical_hitch || !spec.vertical_hitch->collision_floor) {
            fail(name + ": requires vertical_hitch.tractor_collision_floor_m");
        }
        const auto* width = yyjson_obj_get(self, "cab_width_m");
        auto* normal = yyjson_obj_get(self, "spatial_normal");
        if (!yyjson_is_obj(self) || yyjson_obj_size(self) != 1U + (width != nullptr) + (normal != nullptr) ||
            (normal && !yyjson_is_bool(normal))) {
            fail(name + ": expected cab_rear_offset_m and optional cab_width_m and boolean spatial_normal");
        }
        const ArticulationCab cab{number(self, "cab_rear_offset_m", name),
            width ? std::optional{number(self, "cab_width_m", name)} : std::nullopt,
            normal && yyjson_get_bool(normal)};
        const double trailer_front = spec.tractor_hitch + (spec.trailer_length / 2 - spec.trailer_hitch);
        if (!(cab.rear > trailer_front && cab.rear < spec.tractor_length / 2)) {
            fail(name + ": the cab back must be ahead of the straight trailer front and behind the tractor nose");
        }
        if (cab.width && !(*cab.width > 0)) fail(name + ": cab_width_m must be positive");
        spec.self_contact = cab;
    }
    if (external) {
        const auto name = where + ".spatial_external_contacts";
        if (!yyjson_is_bool(external)) fail(name + ": expected a boolean");
        spec.spatial_external_contacts = yyjson_get_bool(external);
        if (spec.spatial_external_contacts && (!spec.vertical_hitch || !spec.vertical_hitch->collision_floor)) {
            fail(name + ": requires vertical_hitch.tractor_collision_floor_m");
        }
    }
    if (road) {
        const auto name = where + ".spatial_road_contacts";
        if (!yyjson_is_bool(road)) fail(name + ": expected a boolean");
        spec.spatial_road_contacts = yyjson_get_bool(road);
        if (spec.spatial_road_contacts && (!spec.vertical_hitch || !spec.vertical_hitch->collision_floor ||
            !spec.trailer_roll->center_of_mass_height)) {
            fail(name + ": requires vertical_hitch.tractor_collision_floor_m and trailer_roll.rollover_center_of_mass_height_m");
        }
    }
    if (grade) {
        const auto name = where + ".lane_grade_contacts";
        if (!yyjson_is_bool(grade)) fail(name + ": expected a boolean");
        spec.lane_grade_contacts = yyjson_get_bool(grade);
        if (spec.lane_grade_contacts && !spec.spatial_road_contacts) fail(name + ": requires spatial_road_contacts");
    }
    if (crossfall) {
        const auto name = where + ".lane_crossfall_contacts";
        if (!yyjson_is_bool(crossfall)) fail(name + ": expected a boolean");
        spec.lane_crossfall_contacts = yyjson_get_bool(crossfall);
        if (spec.lane_crossfall_contacts && !spec.lane_grade_contacts) fail(name + ": requires lane_grade_contacts");
    }
    if (profile) {
        const auto name = where + ".lane_profile_contacts";
        if (!yyjson_is_bool(profile)) fail(name + ": expected a boolean");
        spec.lane_profile_contacts = yyjson_get_bool(profile);
        if (spec.lane_profile_contacts && !spec.lane_grade_contacts) fail(name + ": requires lane_grade_contacts");
    }
    if (trailer_pitch) {
        const auto name = where + ".trailer_road_pitch";
        if (!yyjson_is_bool(trailer_pitch)) fail(name + ": expected a boolean");
        spec.trailer_road_pitch = yyjson_get_bool(trailer_pitch);
        if (spec.trailer_road_pitch && !spec.lane_profile_contacts) fail(name + ": requires lane_profile_contacts");
    }
    if (steps) {
        const auto name = where + ".lane_step_contacts";
        if (!yyjson_is_bool(steps)) fail(name + ": expected a boolean");
        spec.lane_step_contacts = yyjson_get_bool(steps);
        if (spec.lane_step_contacts && !spec.trailer_road_pitch) fail(name + ": requires trailer_road_pitch");
    }
    if (roll_hitch) {
        const auto name = where + ".roll_hitch";
        const bool clearance = yyjson_obj_get(roll_hitch, "free_roll_angle_rad") != nullptr;
        if (!yyjson_is_obj(roll_hitch) || yyjson_obj_size(roll_hitch) != (clearance ? 4U : 3U) || !spec.trailer_roll) {
            fail(name + ": stiffness_nm_per_rad, damping_nms_per_rad, tractor_roll_axis_height_m and optional free_roll_angle_rad require trailer_roll");
        }
        const RollHitchSpec config{number(roll_hitch, "stiffness_nm_per_rad", name), number(roll_hitch, "damping_nms_per_rad", name),
            number(roll_hitch, "tractor_roll_axis_height_m", name),
            clearance ? number(roll_hitch, "free_roll_angle_rad", name) : 0};
        if (!(config.free_angle >= 0 && config.free_angle < std::acos(0.0))) {
            fail(name + ".free_roll_angle_rad: expected an angle from zero to below pi/2");
        }
        if (!config.valid()) fail(name + ": expected a nonnegative tractor axis and nonnegative stiffness and damping, with at least one positive coefficient");
        spec.roll_hitch = config;
    }
    if (tandem && yyjson_obj_get(tandem, "front_load_fraction")) {
        const auto name = where + ".trailer_tandem";
        if (!yyjson_is_obj(tandem) || yyjson_obj_size(tandem) != 2 || !spec.trailer_roll || spec.trailer_road_pitch) {
            fail(name + ": front_load_fraction and spacing_m require trailer_roll without trailer_road_pitch");
        }
        const TandemTyres config{number(tandem, "spacing_m", name), number(tandem, "front_load_fraction", name)};
        if (!config.valid(spec.trailer_axle, -spec.trailer_length / 2, spec.trailer_hitch)) {
            fail(name + ": expected front_load_fraction strictly between zero and one and axle stations within the trailer");
        }
        spec.trailer_tandem_tyres = config;
    } else if (tandem) {
        const auto name = where + ".trailer_tandem";
        auto* dynamics = yyjson_obj_get(tandem, "vertical_dynamics");
        if (!yyjson_is_obj(tandem) || yyjson_obj_size(tandem) != (dynamics ? 3 : 2)) {
            fail(name + ": expected spacing_m, axle_stiffness_n_per_m and optional vertical_dynamics");
        }
        if (!spec.trailer_road_pitch) fail(name + ": requires trailer_road_pitch");
        TrailerTandemSpec config{number(tandem, "spacing_m", name), number(tandem, "axle_stiffness_n_per_m", name)};
        const double half = config.spacing / 2, preload = trailer_axle_load(spec) / (2 * config.axle_stiffness);
        if (!(half > 0 && spec.trailer_axle - half >= -spec.trailer_length / 2 && spec.trailer_axle + half < spec.trailer_hitch &&
            preload > 0 && std::isfinite(4 * preload))) {
            fail(name + ": expected axles within the trailer and positive finite suspension compliance");
        }
        if (dynamics) {
            const auto dynamic_name = name + ".vertical_dynamics";
            auto* unsprung = yyjson_obj_get(dynamics, "unsprung_axles");
            if (!yyjson_is_obj(dynamics) || yyjson_obj_size(dynamics) != (unsprung ? 3 : 2)) {
                fail(dynamic_name + ": expected axle_damping_ns_per_m, pitch_inertia_kg_m2 and optional unsprung_axles");
            }
            if (!spec.trailer_roll || !spec.trailer_roll->roll_coupled_hitch) fail(dynamic_name + ": requires roll_coupled_hitch");
            TrailerTandemDynamics model{number(dynamics, "axle_damping_ns_per_m", dynamic_name),
                number(dynamics, "pitch_inertia_kg_m2", dynamic_name)};
            if (!(model.axle_damping >= 0 && model.pitch_inertia > 0 && std::isfinite(1 / model.pitch_inertia) &&
                std::isfinite(config.axle_stiffness * spec.trailer_length * spec.trailer_length / model.pitch_inertia))) {
                fail(dynamic_name + ": expected nonnegative axle damping and positive pitch inertia");
            }
            if (unsprung) {
                const auto wheelset_name = dynamic_name + ".unsprung_axles";
                const auto* radius = yyjson_obj_get(unsprung, "tyre_radius_m");
                const auto* roll_inertia = yyjson_obj_get(unsprung, "roll_inertia_kg_m2");
                if (!yyjson_is_obj(unsprung) || yyjson_obj_size(unsprung) != 3u + bool(radius) + bool(roll_inertia)) {
                    fail(wheelset_name + ": expected mass_per_axle_kg, tyre_stiffness_n_per_m, tyre_damping_ns_per_m and optional tyre_radius_m or roll_inertia_kg_m2");
                }
                const TrailerUnsprungSpec axle{number(unsprung, "mass_per_axle_kg", wheelset_name),
                    number(unsprung, "tyre_stiffness_n_per_m", wheelset_name), number(unsprung, "tyre_damping_ns_per_m", wheelset_name),
                    radius ? number(unsprung, "tyre_radius_m", wheelset_name) : 0,
                    roll_inertia ? number(unsprung, "roll_inertia_kg_m2", wheelset_name) : 0};
                if (radius && !(axle.tyre_radius > trailer_axle_load(spec) / (2 * axle.tyre_stiffness) &&
                    2 * axle.tyre_radius <= config.spacing)) {
                    fail(wheelset_name + ".tyre_radius_m: expected radius greater than static compression and no more than half the axle spacing");
                }
                if (roll_inertia && !(axle.roll_inertia > 0 &&
                    std::isfinite((axle.tyre_stiffness + axle.tyre_damping + spec.trailer_roll->stiffness +
                        spec.trailer_roll->damping) / axle.roll_inertia))) {
                    fail(wheelset_name + ".roll_inertia_kg_m2: expected positive inertia and finite roll rates");
                }
                if (!axle.valid(trailer_axle_load(spec)) ||
                    !std::isfinite((config.axle_stiffness + model.axle_damping) / axle.mass_per_axle)) {
                    fail(wheelset_name + ": expected positive axle mass below the static axle allowance and finite tyre rates");
                }
                model.unsprung = axle;
            }
            config.dynamics = model;
        }
        spec.trailer_tandem = config;
    }
    return spec;
}

// Row layouts shared with physics/native-world.js (CONTACT_STRIDE 41, BODY_STRIDE 19) and physics/native-vehicle.js (VEHICLE_INPUT 64).
constexpr std::size_t kHeader = 5;
constexpr const char* kZones[] = {"front", "rear", "left", "right"};

struct Slot {
    enum Kind { Actor, Object, Stepped, Trailer } kind;
    std::size_t index;  // into physics_actors_, physics_objects_ or the stepped list
    std::string id, type;
    bool fixed = false;
    bool vehicle = false;
    bool person = false;
    std::array<double, physics_body_stride> body{};
    std::array<double, physics_damage_input> damage{};
    const std::array<double, crash_spec_fields>* spec = nullptr;
    double mass = 0;
};

}  // namespace

std::shared_ptr<const WheelRoadSurface> CrashPhysics::road_surface(const Scenario& scenario, double terrain) {
    std::vector<WheelRoadSurface::Lane> lanes;
    for (const auto& projection : scenario.network.projection_segments()) {
        const auto& location = projection.segment->location;
        const auto boundary = location.kind == SegmentLocation::Kind::Lane
            ? scenario.crash_road_boundaries.find(location.lane_id) : scenario.crash_road_boundaries.end();
        auto cuts = wheel_road_cuts(projection, boundary == scenario.crash_road_boundaries.end() ? nullptr : &boundary->second);
        if (cuts.size() >= 2) lanes.push_back({projection.segment->key, std::move(cuts)});
    }
    return std::make_shared<const WheelRoadSurface>(lanes, terrain);
}

ArticulatedBody straight_trailer(const ArticulationSpec& spec, const ArticulatedBody& tractor) {
    const double gap = spec.tractor_hitch - spec.trailer_hitch;
    const double x = gap * std::cos(tractor.yaw), y = gap * std::sin(tractor.yaw);
    ArticulatedBody result{{tractor.position[0] + x, tractor.position[1] + y, tractor.position[2]},
        {tractor.velocity[0] - tractor.yaw_rate * y, tractor.velocity[1] + tractor.yaw_rate * x, 0},
        tractor.yaw, tractor.yaw_rate, spec.trailer_length, tractor.width, tractor.height};
    if (spec.trailer_roll) {
        const double half_load = trailer_axle_load(spec) / 2;
        result.roll = TrailerRollState{0, 0, spec.trailer_roll->axis_height, {half_load, half_load}, spec.trailer_roll->collision_floor};
        result.roll->rollover_enabled = spec.trailer_roll->center_of_mass_height.has_value();
        result.roll->axle_track = spec.trailer_roll->track;
    }
    return result;
}

double CrashPhysicsConfig::rear_outset(const std::string& id) const {
    const auto profile = front_planforms.find(id);
    return profile == front_planforms.end() ? 0 : profile->second.base.rear_outset;
}

const CrashPhysicsConfig::FrontGeometry* CrashPhysicsConfig::front_planform(const std::string& id, const std::string& type,
    double length, double width, double height) const {
    const auto profile = front_planforms.find(id);
    if (profile == front_planforms.end()) return nullptr;
    const auto kind = effect_kinds.find(type);
    if (type == "pedestrian" || type == "articulated_vehicle" || articulations.count(id) ||
        kind == effect_kinds.end() || kind->second < 0 || kind->second > 2) {
        fail("front_planform." + id + ": expected a hooded car, SUV or van effect kind");
    }
    if (!profile->second.base.fits(length, width)) {
        fail("front_planform." + id + ": expected a positive corner width and setback below the vehicle half-width and half-length");
    }
    for (const auto& band : profile->second.bands) {
        if (band.upper_height > height || !band.fits(length, width)) {
            fail("front_planform." + id + ".height_bands: heights, corners and body setbacks must fit within the vehicle dimensions");
        }
        if (!band.recess_fits(length, width)) {
            fail("front_planform." + id + ".height_bands.center_recess: depth and widths must fit within the band and its flat bumper span at lateral_offset_m");
        }
    }
    return &profile->second;
}

CrashState::CrashState(const CrashState& other)
    : dynamics(other.dynamics), articulated(other.articulated), failed_guardrail_joints(other.failed_guardrail_joints),
      impact_loss_j(other.impact_loss_j), sustained_loss_j(other.sustained_loss_j), ragdolls(other.ragdolls),
      riders(other.riders), bodies(other.bodies), decided(other.decided), live(other.live),
      orphaned(other.orphaned || (!other.ragdolls.empty() && other.ragdolls.front().segments.empty()) || !other.decided.empty()) {
    if (other.world && !other.world->active_campbell_bodies().empty()) {
        world = std::make_shared<PhysicsWorld>();
        world->copy_campbell_contacts(*other.world);
    }
}

CrashState& CrashState::operator=(const CrashState& other) {
    if (this != &other) *this = CrashState(other);
    return *this;
}

CrashState::~CrashState() = default;

void write_crash_rows(yyjson_mut_doc* doc, yyjson_mut_val* root, const std::vector<CrashRiderRow>& riders, const std::vector<CrashRagdollRow>& ragdolls) {
    const auto zero = [](double v) { return v == 0.0 ? 0.0 : v; };
    const auto add_vec = [&](yyjson_mut_val* parent, const char* key, const std::array<double, 3>& v) {
        auto* arr = yyjson_mut_obj_add_arr(doc, parent, key);
        for (const double c : v) yyjson_mut_arr_add_real(doc, arr, zero(c));
    };
    const auto add_segments = [&](yyjson_mut_val* item, const std::vector<std::array<double, 7>>& segments) {
        auto* all = yyjson_mut_obj_add_arr(doc, item, "joints");  // 0.1 mm and 1e-4 of a quaternion component keep the rows short
        for (const auto& segment : segments) {
            auto* one = yyjson_mut_arr_add_arr(doc, all);
            for (const double c : segment) yyjson_mut_arr_add_real(doc, one, zero(std::round(c * 1e4) / 1e4));
        }
    };
    if (!ragdolls.empty()) {  // physics/ragdoll.js readState order; the body bounds are projected by the display (mapping doc 7.5)
        auto* rows = yyjson_mut_obj_add_arr(doc, root, "ragdolls");
        for (const auto& r : ragdolls) {
            auto* item = yyjson_mut_arr_add_obj(doc, rows);
            yyjson_mut_obj_add_strcpy(doc, item, "id", r.id.c_str());
            yyjson_mut_obj_add_real(doc, item, "height_m", r.height);
            yyjson_mut_obj_add_real(doc, item, "mass_kg", r.mass);
            yyjson_mut_obj_add_real(doc, item, "heading_rad", zero(r.heading));
            yyjson_mut_obj_add_real(doc, item, "ground_z_m", zero(r.ground_z));
            yyjson_mut_obj_add_str(doc, item, "physics_state", r.settled ? "settled" : "moving");
            if (!r.segments.empty()) { add_segments(item, r.segments); continue; }
            yyjson_mut_obj_add_real(doc, item, "time_s", zero(r.time));
            yyjson_mut_obj_add_real(doc, item, "clock_s", zero(r.clock));
            yyjson_mut_obj_add_real(doc, item, "start_time_s", zero(r.start_time));
            yyjson_mut_obj_add_bool(doc, item, "miss", r.miss);
            if (r.contact_time < 0) yyjson_mut_obj_add_null(doc, item, "contact_time_s");
            else yyjson_mut_obj_add_real(doc, item, "contact_time_s", zero(r.contact_time));
            yyjson_mut_obj_add_real(doc, item, "peak_speed_mps", zero(r.peak_speed));
            if (r.has_footprint) {
                auto* box = yyjson_mut_obj_add_obj(doc, item, "footprint_m");
                add_vec(box, "min", r.footprint_min);
                add_vec(box, "max", r.footprint_max);
            }
            for (const auto* chain : {&r.points, &r.previous}) {
                auto* points = yyjson_mut_obj_add_arr(doc, item, chain == &r.points ? "points_m" : "previous_points_m");
                for (const auto& p : *chain) {
                    auto* point = yyjson_mut_arr_add_arr(doc, points);
                    for (const double c : p) yyjson_mut_arr_add_real(doc, point, zero(c));
                }
            }
            if (!r.front_contacts.empty()) {
                static const char* const surfaces[] = {"bumper", "bonnet_leading_edge", "bonnet", "windscreen", "roof", "front", "side"};
                auto* contacts = yyjson_mut_obj_add_arr(doc, item, "front_contacts");
                for (const auto& contact : r.front_contacts) {
                    auto* entry = yyjson_mut_arr_add_obj(doc, contacts);
                    yyjson_mut_obj_add_int(doc, entry, "part_index", contact.part);
                    yyjson_mut_obj_add_str(doc, entry, "surface", surfaces[static_cast<std::size_t>(contact.surface)]);
                    yyjson_mut_obj_add_real(doc, entry, "time_s", contact.time);
                    add_vec(entry, "probe_position_m", contact.point);
                    yyjson_mut_obj_add_real(doc, entry, "normal_speed_mps", contact.closing);
                    yyjson_mut_obj_add_real(doc, entry, "wrap_m", contact.wrap);
                }
            }
        }
    }
    if (!riders.empty()) {  // the vocabulary of physics/native-world.js riders()
        auto* rows = yyjson_mut_obj_add_arr(doc, root, "riders");
        for (const auto& r : riders) {
            auto* item = yyjson_mut_arr_add_obj(doc, rows);
            yyjson_mut_obj_add_strcpy(doc, item, "id", r.id.c_str());
            yyjson_mut_obj_add_str(doc, item, "type", "pedestrian");
            yyjson_mut_obj_add_strcpy(doc, item, "source_vehicle_id", r.vehicle_id.c_str());
            yyjson_mut_obj_add_str(doc, item, "rider_role", "operator");
            yyjson_mut_obj_add_strcpy(doc, item, "outcome", r.outcome.c_str());
            yyjson_mut_obj_add_strcpy(doc, item, "phase", r.phase.c_str());
            yyjson_mut_obj_add_str(doc, item, "physics_state", r.phase == "rest" ? "settled" : "moving");
            add_vec(item, "position_m", r.position);
            add_vec(item, "velocity_mps", r.velocity);
            yyjson_mut_obj_add_real(doc, item, "yaw_rad", zero(r.yaw));
            yyjson_mut_obj_add_real(doc, item, "pitch_rad", zero(r.pitch));
            yyjson_mut_obj_add_real(doc, item, "roll_rad", zero(r.roll));
            yyjson_mut_obj_add_real(doc, item, "airtime_s", zero(r.airtime));
            if (!r.segments.empty()) {
                yyjson_mut_obj_add_real(doc, item, "ground_z_m", zero(r.ground_z));
                add_segments(item, r.segments);
            }
        }
    }
}

bool CrashPhysics::ragdolling(const CrashState& state, const std::string& id) {
    return std::any_of(state.ragdolls.begin(), state.ragdolls.end(), [&](const CrashRagdollRow& row) { return row.id == id; });
}

void CrashPhysics::observe(const World& world, const CrashState& state, std::vector<CrashRiderRow>& riders, std::vector<CrashRagdollRow>& ragdolls) {
    const auto has_actor = [&](const std::string& id) {
        return std::any_of(world.physics_actors_.begin(), world.physics_actors_.end(), [&](const auto& pa) { return pa.id == id; });
    };
    for (const auto& row : state.ragdolls) if (has_actor(row.id)) ragdolls.push_back(row);
    for (const auto& row : state.riders) if (has_actor(row.vehicle_id)) riders.push_back(row);
}

CrashPhysicsConfig parse_crash_physics(yyjson_val* block) {
    if (!yyjson_is_obj(block)) fail("expected object");
    CrashPhysicsConfig config;
    config.present = true;
    bool has_version = false;
    yyjson_val* specs = nullptr;
    yyjson_val* environment = nullptr;
    yyjson_val* kinds = nullptr;
    std::size_t idx = 0, max = 0;
    yyjson_val* key = nullptr;
    yyjson_val* val = nullptr;
    yyjson_obj_foreach(block, idx, max, key, val) {
        const std::string k(yyjson_get_str(key), yyjson_get_len(key));
        if (k == "version") {
            if (!yyjson_is_str(val) || std::string(yyjson_get_str(val), yyjson_get_len(val)) != kVersion) fail("unsupported version");
            has_version = true;
        } else if (k == "vehicle_specs") {
            specs = val;
        } else if (k == "environment") {
            environment = val;
        } else if (k == "effect_kinds") {
            kinds = val;
        } else if (k == "vehicle_mass_kg") {
            if (!yyjson_is_obj(val)) fail(k + " must be an object keyed by vehicle id");
            std::size_t i = 0, count = 0;
            yyjson_val* id = nullptr;
            yyjson_val* mass = nullptr;
            yyjson_obj_foreach(val, i, count, id, mass) {
                const std::string vehicle_id(yyjson_get_str(id), yyjson_get_len(id));
                if (vehicle_id.empty() || config.vehicle_masses.count(vehicle_id)) fail(k + " requires unique nonempty vehicle ids");
                const double kg = yyjson_is_num(mass) ? yyjson_get_num(mass) : 0;
                if (!(kg > 0 && std::isfinite(kg) && std::isfinite(1 / kg))) fail(k + "." + vehicle_id + ": expected a positive finite mass");
                config.vehicle_masses.emplace(vehicle_id, kg);
            }
        } else if (k == "compliant_contact") {
            config.campbell_material = read_campbell_material(val, k, true);
        } else if (k == "compliant_contact_width_scaling") {
            if (!yyjson_is_obj(val) || yyjson_obj_size(val) != 2) {
                fail(k + ": expected reference_width_m and minimum_width_m");
            }
            const double reference = number(val, "reference_width_m", k);
            const double minimum = number(val, "minimum_width_m", k);
            if (!(minimum > 0 && minimum <= reference && std::isfinite(reference) && std::isfinite(1 / reference))) {
                fail(k + ": expected a positive minimum width at or below the finite reference width");
            }
            config.campbell_width_scaling = CampbellWidthScaling{reference, minimum};
        } else if (k == "compliant_contact_profiled_faces") {
            if (!yyjson_is_bool(val)) fail(k + " must be a boolean");
            config.profiled_campbell_faces = yyjson_get_bool(val);
        } else if (k == "compliant_contact_friction") {
            if (!yyjson_is_num(val)) fail(k + ": expected a nonnegative finite coefficient");
            config.campbell_friction = yyjson_get_num(val);
            if (!(config.campbell_friction >= 0 && std::isfinite(config.campbell_friction))) {
                fail(k + ": expected a nonnegative finite coefficient");
            }
        } else if (k == "compliant_contact_mode") {
            if (!yyjson_is_str(val) || std::string(yyjson_get_str(val), yyjson_get_len(val)) != "coupled") {
                fail(k + " must be \"coupled\"");
            }
            config.coupled_campbell = true;
        } else if (k == "permanent_contact_deformation") {
            if (!yyjson_is_bool(val)) fail(k + " must be a boolean");
            config.permanent_campbell_crush = yyjson_get_bool(val);
        } else if (k == "localized_contact_deformation") {
            if (!yyjson_is_bool(val)) fail(k + " must be a boolean");
            config.localized_campbell_crush = yyjson_get_bool(val);
        } else if (k == "moving_contact_deformation") {
            if (!yyjson_is_bool(val)) fail(k + " must be a boolean");
            config.moving_campbell_crush = yyjson_get_bool(val);
        } else if (k == "height_local_contact_deformation") {
            if (!yyjson_is_bool(val)) fail(k + " must be a boolean");
            config.height_local_campbell_crush = yyjson_get_bool(val);
        } else if (k == "permanent_contact_face_stiffness_n_per_m") {
            if (!yyjson_is_obj(val)) fail(k + " must be an object keyed by vehicle id");
            std::size_t i = 0, count = 0;
            yyjson_val* id = nullptr;
            yyjson_val* faces = nullptr;
            yyjson_obj_foreach(val, i, count, id, faces) {
                const std::string vehicle_id(yyjson_get_str(id), yyjson_get_len(id));
                const std::u16string core_id(vehicle_id.begin(), vehicle_id.end());
                const auto where = k + "." + vehicle_id;
                const bool front = yyjson_obj_get(faces, "front") != nullptr;
                const bool rear = yyjson_obj_get(faces, "rear") != nullptr;
                if (vehicle_id.empty() || config.permanent_crush_face_stiffness.count(core_id) ||
                    !yyjson_is_obj(faces) || !(front || rear) ||
                    yyjson_obj_size(faces) != static_cast<unsigned>(front) + static_cast<unsigned>(rear)) {
                    fail(where + ": expected a unique vehicle id and front or rear stiffness");
                }
                const auto read_face = [&](const char* face) {
                    const double stiffness = number(faces, face, where);
                    if (!(stiffness > 0 && std::isfinite(1 / stiffness))) {
                        fail(where + "." + face + ": expected a positive stiffness with finite compliance");
                    }
                    return stiffness;
                };
                config.permanent_crush_face_stiffness.emplace(core_id,
                    std::array<double, 2>{front ? read_face("front") : 0, rear ? read_face("rear") : 0});
            }
        } else if (k == "articulated_vehicles") {
            if (!yyjson_is_obj(val)) fail(k + " must be an object keyed by vehicle id");
            std::size_t vehicle_i = 0, vehicle_count = 0;
            yyjson_val* id = nullptr;
            yyjson_val* spec = nullptr;
            yyjson_obj_foreach(val, vehicle_i, vehicle_count, id, spec) {
                const std::string vehicle_id(yyjson_get_str(id), yyjson_get_len(id));
                if (vehicle_id.empty() || config.articulations.count(vehicle_id)) fail(k + " requires unique nonempty vehicle ids");
                config.articulations.emplace(vehicle_id, read_articulation(spec, k + "." + vehicle_id));
            }
        } else if (k == "guardrail_deflection") {
            if (!yyjson_is_obj(val)) fail(k + " must be an object keyed by guardrail id");
            std::size_t rail_i = 0, rail_count = 0;
            yyjson_val* id = nullptr;
            yyjson_val* material = nullptr;
            yyjson_obj_foreach(val, rail_i, rail_count, id, material) {
                const std::string rail_id(yyjson_get_str(id), yyjson_get_len(id));
                if (rail_id.empty() || config.guardrails.count(rail_id)) fail(k + " requires unique nonempty guardrail ids");
                config.guardrails.emplace(rail_id, read_campbell_material(material, k + "." + rail_id));
            }
        } else if (k == "guardrail_posts") {
            if (!yyjson_is_obj(val)) fail(k + " must be an object keyed by guardrail section id");
            std::size_t i = 0, count = 0;
            yyjson_val* id = nullptr;
            yyjson_val* spec = nullptr;
            yyjson_obj_foreach(val, i, count, id, spec) {
                const std::string rail_id(yyjson_get_str(id), yyjson_get_len(id));
                const auto where = k + "." + rail_id;
                auto* geometry = yyjson_obj_get(spec, "collision_geometry");
                auto* curve = yyjson_obj_get(spec, "force_displacement_curve");
                auto* curve_end_fractures = yyjson_obj_get(spec, "curve_end_fractures");
                const bool has_first_fracture = yyjson_obj_get(spec, "first_fracture_displacement_m") != nullptr;
                const bool connector = yyjson_obj_get(spec, "connector_failure_force_n") != nullptr;
                const bool fractured = yyjson_obj_get(spec, "fractured_stiffness_n_per_m") != nullptr;
                if (rail_id.empty() || config.guardrail_posts.count(rail_id) || !yyjson_is_obj(spec) ||
                    yyjson_obj_size(spec) != (curve ? 1U : 2U) + static_cast<unsigned>(geometry != nullptr) +
                        static_cast<unsigned>(connector) + static_cast<unsigned>(fractured) +
                        static_cast<unsigned>(curve_end_fractures != nullptr) + static_cast<unsigned>(has_first_fracture)) {
                    fail(where + ": expected a unique section id with stiffness and failure force or a force_displacement_curve");
                }
                GuardrailPostSpec post{};
                if (has_first_fracture && !curve) fail(where + ".first_fracture_displacement_m: requires force_displacement_curve");
                if (curve_end_fractures) {
                    if (!curve || !yyjson_is_bool(curve_end_fractures)) {
                        fail(where + ".curve_end_fractures: expected a boolean with force_displacement_curve");
                    }
                    post.curve_end_fractures = yyjson_get_bool(curve_end_fractures);
                }
                if (curve) {
                    const auto location = where + ".force_displacement_curve";
                    if (!yyjson_is_arr(curve) || fractured) fail(location + ": expected a post curve without fractured_stiffness_n_per_m");
                    const auto first_fracture = has_first_fracture ?
                        std::optional{number(spec, "first_fracture_displacement_m", where)} : std::nullopt;
                    const auto& law = post.force_displacement_curve.emplace(read_guardrail_post_curve(curve, location, first_fracture));
                    post.stiffness = law.unloading_stiffness();
                    for (const auto& point : law.points) post.failure_force = std::max(post.failure_force, point.force);
                } else {
                    post.stiffness = number(spec, "stiffness_n_per_m", where);
                    post.failure_force = number(spec, "failure_force_n", where);
                    const double travel = post.failure_force / post.stiffness;
                    if (!(post.stiffness > 0 && post.failure_force > 0 && travel > 0) || !std::isfinite(travel) ||
                        !std::isfinite(0.5 * travel * post.failure_force)) {
                        fail(where + ": stiffness and force must be positive and yield finite post deflection and energy");
                    }
                }
                if (connector) {
                    const double force = number(spec, "connector_failure_force_n", where);
                    if (!(force > 0 && force / post.stiffness > 0)) {
                        fail(where + ": connector_failure_force_n must yield positive force and deflection");
                    }
                    if (!curve && !fractured && force >= post.failure_force) {
                        fail(where + ": connector_failure_force_n must be positive and below the post failure force");
                    }
                    post.connector_failure_force = force;
                }
                if (fractured) {
                    const double stiffness = number(spec, "fractured_stiffness_n_per_m", where);
                    if (!(connector && stiffness > 0 && stiffness < post.stiffness)) {
                        fail(where + ": fractured_stiffness_n_per_m requires a connector and stiffness between zero and the intact stiffness");
                    }
                    const double travel = *post.connector_failure_force / stiffness;
                    if (!std::isfinite(travel) || !std::isfinite(0.5 * travel * *post.connector_failure_force)) {
                        fail(where + ": fractured post stiffness and connector force must yield finite deflection and energy");
                    }
                    post.fractured_stiffness = stiffness;
                }
                if (geometry) {
                    const auto location = where + ".collision_geometry";
                    const auto* stump_failure = yyjson_obj_get(geometry, "stump_failure_work_j");
                    auto* direct = yyjson_obj_get(geometry, "weak_axis_contact");
                    const auto fields = 6U + static_cast<unsigned>(stump_failure != nullptr) + static_cast<unsigned>(direct != nullptr);
                    if (!yyjson_is_obj(geometry) || yyjson_obj_size(geometry) != fields) {
                        fail(location + ": expected post dimensions, installation offsets and stump height");
                    }
                    GuardrailPostSpec::Geometry shape{number(geometry, "length_m", location), number(geometry, "width_m", location),
                        number(geometry, "height_m", location), number(geometry, "lateral_offset_m", location),
                        number(geometry, "base_offset_m", location), number(geometry, "stump_height_m", location)};
                    if (!(shape.length > 0 && shape.width > 0 && shape.height > 0) ||
                        shape.stump_height < 0 || shape.stump_height >= shape.height) {
                        fail(location + ": expected positive post dimensions and a nonnegative stump shorter than the post");
                    }
                    if (stump_failure) {
                        const double work = number(geometry, "stump_failure_work_j", location);
                        if (!(shape.stump_height > 0 && work > 0)) {
                            fail(location + ": stump failure requires positive work and stump height");
                        }
                        shape.stump_failure_work = work;
                    }
                    if (direct) {
                        const auto name = location + ".weak_axis_contact";
                        const bool has_reference = yyjson_obj_get(direct, "reference_height_m") != nullptr;
                        const bool has_onset = yyjson_obj_get(direct, "first_fracture_displacement_m") != nullptr;
                        const bool has_pivot = yyjson_obj_get(direct, "soil_pivot_depth_m") != nullptr;
                        if (!yyjson_is_obj(direct) || yyjson_obj_size(direct) != 4U + has_reference + has_onset + has_pivot) {
                            fail(name + ": expected effective mass, contact stiffness, damping and a force-displacement curve");
                        }
                        const double mass = number(direct, "effective_mass_kg", name);
                        const double stiffness = number(direct, "contact_stiffness_n_per_m", name);
                        const double damping = number(direct, "damping_ns_per_m", name);
                        if (!(mass > 0 && stiffness > 0 && damping >= 0) || !std::isfinite(1 / mass) || !std::isfinite(1 / stiffness)) {
                            fail(name + ": expected a positive mass and stiffness and nonnegative damping");
                        }
                        const auto ref = has_reference ? std::optional{number(direct, "reference_height_m", name)} : std::nullopt;
                        if (ref && !(*ref > 0 && *ref <= shape.height && std::isfinite(shape.height / *ref))) {
                            fail(name + ".reference_height_m: expected a positive height within the exposed post");
                        }
                        const auto onset = has_onset ? std::optional{number(direct, "first_fracture_displacement_m", name)} : std::nullopt;
                        const auto pivot = has_pivot ? std::optional{number(direct, "soil_pivot_depth_m", name)} : std::nullopt;
                        if (pivot && (!ref || !(*pivot > 0) || !std::isfinite(*pivot + shape.height))) {
                            fail(name + ".soil_pivot_depth_m: expected a positive depth and reference_height_m");
                        }
                        shape.weak_axis_contact = GuardrailPostSpec::Geometry::WeakAxisContact{mass, stiffness, damping,
                            read_guardrail_post_curve(yyjson_obj_get(direct, "force_displacement_curve"), name + ".force_displacement_curve", onset),
                            ref, pivot};
                    }
                    post.geometry = shape;
                }
                config.guardrail_posts.emplace(rail_id, post);
            }
        } else if (k == "guardrail_vehicle_geometry") {
            if (!yyjson_is_obj(val)) fail(k + " must be an object keyed by vehicle id");
            std::size_t i = 0, count = 0;
            yyjson_val* id = nullptr;
            yyjson_val* spec = nullptr;
            yyjson_obj_foreach(val, i, count, id, spec) {
                const std::string vehicle_id(yyjson_get_str(id), yyjson_get_len(id));
                const auto where = k + "." + vehicle_id;
                const bool chassis = yyjson_obj_get(spec, "chassis_width_m") || yyjson_obj_get(spec, "chassis_clearance_m");
                const auto* front = yyjson_obj_get(spec, "chassis_front_extension_m");
                const auto* rear = yyjson_obj_get(spec, "chassis_rear_extension_m");
                const auto* rear_clearance = yyjson_obj_get(spec, "chassis_rear_clearance_m");
                auto* sprung = yyjson_obj_get(spec, "chassis_follow_suspension");
                auto* axles = yyjson_obj_get(spec, "chassis_axle_suspension");
                auto* assembly = yyjson_obj_get(spec, "wheel_assembly");
                auto* beam = yyjson_obj_get(spec, "released_beam_contacts");
                auto* profiled = yyjson_obj_get(spec, "chassis_front_planform");
                const auto fields = (chassis ? 4U : 2U) + static_cast<unsigned>(front != nullptr) + static_cast<unsigned>(rear != nullptr) +
                    static_cast<unsigned>(sprung != nullptr) + static_cast<unsigned>(axles != nullptr) +
                    static_cast<unsigned>(assembly != nullptr) + static_cast<unsigned>(rear_clearance != nullptr) +
                    static_cast<unsigned>(beam != nullptr) + static_cast<unsigned>(profiled != nullptr);
                if (vehicle_id.empty() || config.guardrail_vehicle_geometry.count(vehicle_id) ||
                    !yyjson_is_obj(spec) || yyjson_obj_size(spec) != fields || (!chassis && (front || rear || sprung || axles || rear_clearance)) ||
                    (sprung && !yyjson_is_bool(sprung)) || (beam && !yyjson_is_bool(beam)) || (profiled && !yyjson_is_bool(profiled))) {
                    fail(where + ": expected tyre diameter and width and an optional chassis width and clearance");
                }
                GuardrailVehicleGeometry shape{number(spec, "wheel_diameter_m", where), number(spec, "wheel_width_m", where),
                    chassis ? number(spec, "chassis_width_m", where) : 0, chassis ? number(spec, "chassis_clearance_m", where) : 0,
                    front ? number(spec, "chassis_front_extension_m", where) : 0,
                    rear ? number(spec, "chassis_rear_extension_m", where) : 0, sprung && yyjson_get_bool(sprung)};
                if (!(shape.wheel_diameter > 0 && shape.wheel_width > 0) ||
                    (chassis && !(shape.chassis_width > 0 && shape.chassis_clearance > 0))) {
                    fail(where + ": expected positive tyre and chassis dimensions");
                }
                if (shape.chassis_front_extension < 0 || shape.chassis_rear_extension < 0) {
                    fail(where + ": expected nonnegative chassis extensions from the axle centers");
                }
                shape.chassis_front_planform = profiled && yyjson_get_bool(profiled);
                if (shape.chassis_front_planform && !shape.chassis_follow_suspension) {
                    fail(where + ".chassis_front_planform: requires chassis_follow_suspension");
                }
                if (rear_clearance) {
                    const auto location = where + ".chassis_rear_clearance_m";
                    const double clearance = number(spec, "chassis_rear_clearance_m", where);
                    if (!shape.chassis_follow_suspension || !(clearance > 0)) {
                        fail(location + ": requires chassis_follow_suspension and a positive clearance");
                    }
                    shape.chassis_rear_clearance = clearance;
                }
                if (axles) {
                    const auto location = where + ".chassis_axle_suspension";
                    const auto* anti_roll = yyjson_obj_get(axles, "anti_roll_front_share");
                    auto* limits = yyjson_obj_get(axles, "travel_limits");
                    if (!shape.chassis_follow_suspension || !yyjson_is_obj(axles) ||
                        yyjson_obj_size(axles) != 4u + (anti_roll != nullptr) + (limits != nullptr)) {
                        fail(location + ": requires chassis_follow_suspension and four axle spring and damping parameters");
                    }
                    VehicleAxleSuspension suspension{number(axles, "front_stiffness_n_per_m", location),
                        number(axles, "rear_stiffness_n_per_m", location), number(axles, "front_damping_ns_per_m", location),
                        number(axles, "rear_damping_ns_per_m", location)};
                    if (!(suspension.front_stiffness > 0 && suspension.rear_stiffness > 0 &&
                        suspension.front_damping >= 0 && suspension.rear_damping >= 0)) {
                        fail(location + ": expected positive stiffness and nonnegative damping for both axles");
                    }
                    if (anti_roll) {
                        const double share = number(axles, "anti_roll_front_share", location);
                        if (!assembly || !(share >= 0 && share <= 1)) {
                            fail(location + ".anti_roll_front_share: requires wheel_assembly and a share in [0, 1]");
                        }
                        suspension.anti_roll_front_share = share;
                    }
                    if (limits) {
                        const auto path = location + ".travel_limits";
                        if (!yyjson_is_obj(limits) || yyjson_obj_size(limits) != 4) {
                            fail(path + ": expected front and rear compression and extension distances");
                        }
                        const std::array<VehicleAxleSuspension::Travel, 2> travel{{
                            {number(limits, "front_compression_m", path), number(limits, "front_extension_m", path)},
                            {number(limits, "rear_compression_m", path), number(limits, "rear_extension_m", path)},
                        }};
                        for (const auto& limit : travel) {
                            if (!(limit.compression > 0 && limit.extension > 0 &&
                                std::isfinite((limit.compression + limit.extension) / 1e-6))) {
                                fail(path + ": expected positive compression and extension distances in finite solver range");
                            }
                        }
                        suspension.travel_limits = travel;
                    }
                    shape.axle_suspension = suspension;
                }
                if (assembly) {
                    const auto location = where + ".wheel_assembly";
                    auto* unsprung = yyjson_obj_get(assembly, "unsprung_vertical");
                    auto* compliance = yyjson_obj_get(assembly, "tyre_compliance");
                    auto* beam_tread = yyjson_obj_get(assembly, "beam_tread_compliance");
                    auto* spin = yyjson_obj_get(assembly, "spin_dynamics");
                    auto* spatial_release = yyjson_obj_get(assembly, "spatial_release");
                    auto* lane_road = yyjson_obj_get(assembly, "release_lane_road");
                    auto* history = yyjson_obj_get(assembly, "record_road_support");
                    if (!yyjson_is_obj(assembly) || yyjson_obj_size(assembly) !=
                        2u + (unsprung != nullptr) + (compliance != nullptr) + (beam_tread != nullptr) + (spin != nullptr) +
                            (spatial_release != nullptr) + (lane_road != nullptr) + (history != nullptr) ||
                        (unsprung && !yyjson_is_bool(unsprung)) || (spatial_release && !yyjson_is_bool(spatial_release)) ||
                        (lane_road && !yyjson_is_bool(lane_road)) || (history && !yyjson_is_bool(history))) {
                        fail(location + ": expected mass_kg and separation_work_j");
                    }
                    GuardrailVehicleGeometry::WheelAssembly wheel{
                        number(assembly, "mass_kg", location), number(assembly, "separation_work_j", location),
                        unsprung && yyjson_get_bool(unsprung)};
                    const double radius = shape.wheel_diameter / 2;
                    const double inertia = wheel.mass * (3 * radius * radius + shape.wheel_width * shape.wheel_width) / 12;
                    if (!(wheel.mass > 0 && wheel.separation_work > 0 && inertia > 0) ||
                        !std::isfinite(inertia) || !std::isfinite(1 / inertia)) {
                        fail(location + ": expected positive separation work, mass, and finite wheel inertia");
                    }
                    const auto read_compliance = [&](yyjson_val* value, const std::string& path, double available)
                        -> std::optional<VehicleTyreCompliance> {
                        if (!value) return std::nullopt;
                        if (!wheel.unsprung_vertical || !yyjson_is_obj(value) || yyjson_obj_size(value) != 3) {
                            fail(path + ": requires unsprung_vertical, stiffness, damping and maximum compression");
                        }
                        const VehicleTyreCompliance tyre{number(value, "stiffness_n_per_m", path),
                            number(value, "damping_ns_per_m", path), number(value, "max_compression_m", path)};
                        if (!(tyre.stiffness > 0 && tyre.damping >= 0 && tyre.max_compression > 0 &&
                            tyre.max_compression < available && std::isfinite(tyre.stiffness + tyre.damping) &&
                            std::isfinite((tyre.stiffness + tyre.damping) / wheel.mass))) {
                            fail(path + ": expected finite tyre rates and positive maximum compression within the tyre envelope");
                        }
                        return tyre;
                    };
                    wheel.tyre_compliance = read_compliance(compliance, location + ".tyre_compliance", radius);
                    wheel.beam_tread_compliance = read_compliance(beam_tread, location + ".beam_tread_compliance",
                        std::min(radius, shape.wheel_width / 2));
                    if (spin) {
                        const auto path = location + ".spin_dynamics";
                        if (!wheel.unsprung_vertical || !yyjson_is_obj(spin) || yyjson_obj_size(spin) != 2) {
                            fail(path + ": requires unsprung_vertical, inertia and longitudinal stiffness");
                        }
                        const VehicleWheelSpinSpec rotation{number(spin, "inertia_kg_m2", path),
                            number(spin, "longitudinal_stiffness_n", path)};
                        if (!(rotation.inertia > 0 && rotation.longitudinal_stiffness > 0 &&
                            std::isfinite(1 / rotation.inertia) &&
                            std::isfinite(rotation.longitudinal_stiffness * radius * radius / rotation.inertia))) {
                            fail(path + ": expected positive, finite spin inertia and longitudinal stiffness");
                        }
                        wheel.spin_dynamics = rotation;
                    }
                    wheel.spatial_release = spatial_release && yyjson_get_bool(spatial_release);
                    if (wheel.spatial_release && !wheel.unsprung_vertical) {
                        fail(location + ".spatial_release: requires unsprung_vertical");
                    }
                    wheel.release_lane_road = lane_road && yyjson_get_bool(lane_road);
                    if (wheel.release_lane_road && !wheel.spatial_release) {
                        fail(location + ".release_lane_road: requires spatial_release");
                    }
                    wheel.record_road_support = history && yyjson_get_bool(history);
                    if (wheel.record_road_support && !wheel.unsprung_vertical) {
                        fail(location + ".record_road_support: requires unsprung_vertical");
                    }
                    shape.wheel_assembly = wheel;
                }
                shape.released_beam_contacts = beam && yyjson_get_bool(beam);
                if (shape.released_beam_contacts && !(shape.chassis_follow_suspension && shape.axle_suspension && shape.wheel_assembly)) {
                    fail(where + ".released_beam_contacts: requires sprung chassis, axle suspension and wheel assembly");
                }
                if (shape.wheel_assembly && shape.wheel_assembly->unsprung_vertical &&
                    !(shape.released_beam_contacts || shape.wheel_assembly->record_road_support)) {
                    fail(where + ".wheel_assembly.unsprung_vertical: requires released_beam_contacts or record_road_support");
                }
                if (shape.wheel_assembly && shape.wheel_assembly->unsprung_vertical && !(shape.chassis_follow_suspension && shape.axle_suspension)) {
                    fail(where + ".wheel_assembly.unsprung_vertical: requires chassis_follow_suspension and chassis_axle_suspension");
                }
                if (shape.axle_suspension && shape.axle_suspension->travel_limits &&
                    !(shape.wheel_assembly && shape.wheel_assembly->unsprung_vertical)) {
                    fail(where + ".chassis_axle_suspension.travel_limits: requires unsprung_vertical");
                }
                config.guardrail_vehicle_geometry.emplace(vehicle_id, shape);
            }
        } else if (k == "guardrail_runs") {
            if (!yyjson_is_arr(val)) fail(k + " must be an array");
            std::size_t run_index = 0, run_count = 0;
            yyjson_val* run = nullptr;
            yyjson_arr_foreach(val, run_index, run_count, run) {
                const auto where = k + "[" + std::to_string(run_index) + "]";
                auto* continuous = yyjson_obj_get(run, "continuous_profile");
                auto* dynamics = yyjson_obj_get(run, "dynamics");
                const bool breakable = yyjson_obj_get(run, "joint_failure_force_n") != nullptr;
                const auto size = 2U + static_cast<unsigned>(continuous != nullptr) + static_cast<unsigned>(breakable) +
                    static_cast<unsigned>(dynamics != nullptr);
                if (!yyjson_is_obj(run) || yyjson_obj_size(run) != size ||
                    (continuous && !yyjson_is_bool(continuous))) {
                    fail(where + ": expected section_ids, joint stiffness and optional boolean continuous_profile, joint_failure_force_n and dynamics");
                }
                const double stiffness = number(run, "joint_stiffness_n_per_m", where);
                auto* sections = yyjson_obj_get(run, "section_ids");
                if (!(stiffness > 0) || !yyjson_is_arr(sections) || yyjson_arr_size(sections) < 2) {
                    fail(where + ": expected positive joint stiffness and at least two sections");
                }
                const double failure_force = breakable ? number(run, "joint_failure_force_n", where) : 0.0;
                const double extension = failure_force / stiffness;
                if (breakable && (!(failure_force > 0 && extension > 0) || !std::isfinite(extension) ||
                    !std::isfinite(0.5 * failure_force * extension))) {
                    fail(where + ": joint_failure_force_n must be positive and yield finite joint extension and energy");
                }
                auto& entry = config.guardrail_runs.emplace_back(GuardrailRun{{}, stiffness,
                    continuous && yyjson_get_bool(continuous), failure_force});
                if (dynamics) {
                    const auto location = where + ".dynamics";
                    auto* plastic = yyjson_obj_get(dynamics, "plastic_support");
                    auto* release = yyjson_obj_get(dynamics, "release_isolated_sections");
                    auto* spans = yyjson_obj_get(dynamics, "release_connected_spans");
                    auto* follow = yyjson_obj_get(dynamics, "follow_contact");
                    auto* follow_surface = yyjson_obj_get(dynamics, "follow_vehicle_surface");
                    auto* friction = yyjson_obj_get(dynamics, "contact_friction");
                    auto* record_start = yyjson_obj_get(dynamics, "record_contact_start");
                    auto* bending = yyjson_obj_get(dynamics, "released_bending");
                    auto* roll = yyjson_obj_get(dynamics, "isolated_section_roll");
                    auto* span_roll = yyjson_obj_get(dynamics, "connected_span_roll");
                    auto* released_road = yyjson_obj_get(dynamics, "released_lane_road");
                    auto* panel_fold = yyjson_obj_get(dynamics, "released_panel_fold");
                    auto* beam_contacts = yyjson_obj_get(dynamics, "supported_beam_contacts");
                    auto* panel_depth = yyjson_obj_get(dynamics, "panel_depth_m");
                    auto* timed_failure = yyjson_obj_get(dynamics, "event_timed_support_failure");
                    auto* joint_plasticity = yyjson_obj_get(dynamics, "supported_joint_plasticity");
                    auto* joint_tension = yyjson_obj_get(dynamics, "supported_joint_tension");
                    const auto fields = 3U + static_cast<unsigned>(plastic != nullptr) + static_cast<unsigned>(release != nullptr) +
                        static_cast<unsigned>(spans != nullptr) + static_cast<unsigned>(follow != nullptr) +
                        static_cast<unsigned>(follow_surface != nullptr) + static_cast<unsigned>(friction != nullptr) +
                        static_cast<unsigned>(record_start != nullptr) + static_cast<unsigned>(bending != nullptr) +
                        static_cast<unsigned>(roll != nullptr) + static_cast<unsigned>(span_roll != nullptr) +
                        static_cast<unsigned>(panel_fold != nullptr) + static_cast<unsigned>(beam_contacts != nullptr) +
                        static_cast<unsigned>(panel_depth != nullptr) + static_cast<unsigned>(timed_failure != nullptr) +
                        static_cast<unsigned>(joint_plasticity != nullptr) + static_cast<unsigned>(joint_tension != nullptr) +
                        static_cast<unsigned>(released_road != nullptr);
                    if (!yyjson_is_obj(dynamics) || yyjson_obj_size(dynamics) != fields ||
                        (plastic && !yyjson_is_bool(plastic)) || (release && !yyjson_is_bool(release)) ||
                        (spans && !yyjson_is_bool(spans)) || (follow && !yyjson_is_bool(follow)) ||
                        (follow_surface && !yyjson_is_bool(follow_surface)) || (record_start && !yyjson_is_bool(record_start)) ||
                        (roll && !yyjson_is_bool(roll)) || (span_roll && !yyjson_is_bool(span_roll)) ||
                        (beam_contacts && !yyjson_is_bool(beam_contacts)) || (timed_failure && !yyjson_is_bool(timed_failure)) ||
                        (released_road && !yyjson_is_bool(released_road))) {
                        fail(location + ": expected mass per length, support damping, contact stiffness and optional contact_friction, "
                            "plastic_support, release_isolated_sections, release_connected_spans, follow_contact, follow_vehicle_surface, "
                            "record_contact_start, released_bending, isolated_section_roll, connected_span_roll, released_panel_fold "
                            "supported_beam_contacts, panel_depth_m, event_timed_support_failure, supported_joint_plasticity, supported_joint_tension and released_lane_road");
                    }
                    GuardrailDynamicsSpec spec{number(dynamics, "mass_kg_per_m", location),
                        number(dynamics, "support_damping_ns_per_m", location),
                        number(dynamics, "contact_stiffness_n_per_m", location), plastic && yyjson_get_bool(plastic),
                        release && yyjson_get_bool(release), spans && yyjson_get_bool(spans), follow && yyjson_get_bool(follow),
                        follow_surface && yyjson_get_bool(follow_surface),
                        friction ? number(dynamics, "contact_friction", location) : 0, record_start && yyjson_get_bool(record_start)};
                    if (!(spec.mass_per_length > 0 && spec.support_damping >= 0 && spec.contact_stiffness > 0 &&
                        std::isfinite(1 / spec.mass_per_length) && std::isfinite(1 / spec.contact_stiffness))) {
                        fail(location + ": mass and contact stiffness must be positive and support damping nonnegative");
                    }
                    if (joint_plasticity) {
                        const auto name = location + ".supported_joint_plasticity";
                        if (!yyjson_is_obj(joint_plasticity) || yyjson_obj_size(joint_plasticity) != 2) {
                            fail(name + ": expected yield_force_n and post_yield_stiffness_n_per_m");
                        }
                        const GuardrailJointPlasticity law{number(joint_plasticity, "yield_force_n", name),
                            number(joint_plasticity, "post_yield_stiffness_n_per_m", name)};
                        if (!law.valid(stiffness)) {
                            fail(name + ": expected positive yield force and post-yield stiffness below joint stiffness");
                        }
                        spec.supported_joint_plasticity = law;
                    }
                    if (joint_tension) {
                        const auto name = location + ".supported_joint_tension";
                        const bool breakable = yyjson_obj_get(joint_tension, "failure_tension_n") != nullptr;
                        if (!yyjson_is_obj(joint_tension) || yyjson_obj_size(joint_tension) != (breakable ? 3U : 2U)) {
                            fail(name + ": expected stiffness_n_per_m, slack_m and optional failure_tension_n");
                        }
                        const GuardrailJointTensionSpec law{number(joint_tension, "stiffness_n_per_m", name),
                            number(joint_tension, "slack_m", name), breakable ?
                                std::optional{number(joint_tension, "failure_tension_n", name)} : std::nullopt};
                        if (!law.valid()) fail(name + ": expected positive stiffness, nonnegative slack and positive optional failure tension");
                        spec.supported_joint_tension = law;
                    }
                    if (spec.release_connected_spans && !entry.continuous_profile) {
                        fail(location + ".release_connected_spans: requires continuous_profile");
                    }
                    spec.isolated_section_roll = roll && yyjson_get_bool(roll);
                    if (spec.isolated_section_roll && !spec.release_isolated_sections && !spec.release_connected_spans) {
                        fail(location + ".isolated_section_roll: requires an option that releases unsupported sections");
                    }
                    spec.connected_span_roll = span_roll && yyjson_get_bool(span_roll);
                    if (spec.connected_span_roll && (!spec.release_connected_spans || bending)) {
                        fail(location + ".connected_span_roll: requires a rigid release_connected_spans run without released_bending");
                    }
                    if (bending) {
                        const auto name = location + ".released_bending";
                        if (!spec.release_connected_spans) fail(name + ": requires release_connected_spans");
                        auto* plasticity = yyjson_obj_get(bending, "plasticity");
                        auto* spatial = yyjson_obj_get(bending, "spatial");
                        const auto fields = 2U + static_cast<unsigned>(plasticity != nullptr) + static_cast<unsigned>(spatial != nullptr);
                        if (!yyjson_is_obj(bending) || yyjson_obj_size(bending) != fields || (spatial && !yyjson_is_bool(spatial))) {
                            fail(name + ": expected stiffness_nm_per_rad, damping_nms_per_rad and optional plasticity and spatial");
                        }
                        ReleasedGuardrailBending value{number(bending, "stiffness_nm_per_rad", name),
                            number(bending, "damping_nms_per_rad", name)};
                        value.spatial = spatial && yyjson_get_bool(spatial);
                        if (!value.valid()) {
                            fail(name + ": expected positive stiffness and nonnegative damping");
                        }
                        if (plasticity) {
                            const auto material = name + ".plasticity";
                            const bool breakable = yyjson_obj_get(plasticity, "fracture_work_j") != nullptr;
                            if (!yyjson_is_obj(plasticity) || yyjson_obj_size(plasticity) != (breakable ? 3 : 2)) {
                                fail(material + ": expected yield_moment_nm, post_yield_stiffness_nm_per_rad and optional fracture_work_j");
                            }
                            value.plasticity = ReleasedGuardrailBending::Plasticity{number(plasticity, "yield_moment_nm", material),
                                number(plasticity, "post_yield_stiffness_nm_per_rad", material)};
                            if (!value.valid()) fail(material + ": expected a positive yield moment and post-yield stiffness below elastic stiffness");
                            if (breakable) {
                                value.plasticity->fracture_work = number(plasticity, "fracture_work_j", material);
                                if (!value.valid()) fail(material + ".fracture_work_j: expected positive fracture work");
                            }
                        }
                        spec.released_bending = value;
                    }
                    spec.released_lane_road = released_road && yyjson_get_bool(released_road);
                    if (spec.released_lane_road && !spec.isolated_section_roll && !spec.connected_span_roll &&
                        !(spec.released_bending && spec.released_bending->spatial)) {
                        fail(location + ".released_lane_road: requires a spatial guardrail release mode");
                    }
                    if (panel_fold) {
                        const auto name = location + ".released_panel_fold";
                        if (!spec.isolated_section_roll && !spec.connected_span_roll && !(spec.released_bending && spec.released_bending->spatial)) {
                            fail(name + ": requires a spatial guardrail release mode");
                        }
                        if (!yyjson_is_obj(panel_fold) || yyjson_obj_size(panel_fold) != 4) {
                            fail(name + ": expected yield_energy_j, plastic_resistance_n, half_span_m and max_depth_m");
                        }
                        const GuardrailPanelFoldSpec value{number(panel_fold, "yield_energy_j", name),
                            number(panel_fold, "plastic_resistance_n", name), number(panel_fold, "half_span_m", name),
                            number(panel_fold, "max_depth_m", name)};
                        if (!(value.yield_energy > 0 && value.resistance > 0 && value.half_span > 0 && value.max_depth > 0 &&
                            std::isfinite(value.resistance * value.max_depth))) {
                            fail(name + ": expected positive yield energy, resistance, half span and depth");
                        }
                        spec.released_panel_fold = value;
                    }
                    if (spec.follow_contact && !entry.continuous_profile) fail(location + ".follow_contact: requires continuous_profile");
                    if (spec.follow_vehicle_surface && !spec.follow_contact) fail(location + ".follow_vehicle_surface: requires follow_contact");
                    if (spec.contact_friction < 0) fail(location + ".contact_friction: expected nonnegative coefficient");
                    if (spec.contact_friction > 0 && !spec.follow_vehicle_surface) {
                        fail(location + ".contact_friction: requires follow_vehicle_surface");
                    }
                    spec.supported_beam_contacts = beam_contacts && yyjson_get_bool(beam_contacts);
                    spec.event_timed_support_failure = timed_failure && yyjson_get_bool(timed_failure);
                    if (panel_depth) {
                        const double depth = number(dynamics, "panel_depth_m", location);
                        if (!(depth > 0 && std::isfinite(1 / depth))) fail(location + ".panel_depth_m: expected positive finite panel depth");
                        spec.panel_depth = depth;
                    }
                    entry.dynamics = spec;
                }
                std::size_t i = 0, count = 0;
                yyjson_val* id = nullptr;
                yyjson_arr_foreach(sections, i, count, id) {
                    if (!yyjson_is_str(id) || yyjson_get_len(id) == 0) fail(where + ": section IDs must be nonempty strings");
                    entry.sections.emplace_back(yyjson_get_str(id), yyjson_get_len(id));
                }
            }
        } else if (k == "breakaway_poles") {
            if (!yyjson_is_obj(val)) fail("breakaway_poles must be an object keyed by pole id");
            std::size_t pole_i = 0, pole_count = 0;
            yyjson_val* id = nullptr;
            yyjson_val* pole = nullptr;
            yyjson_obj_foreach(val, pole_i, pole_count, id, pole) {
                const std::string pole_id(yyjson_get_str(id), yyjson_get_len(id));
                const auto where = "breakaway_poles." + pole_id;
                auto* fall = yyjson_obj_get(pole, "fall");
                auto* group = yyjson_obj_get(pole, "group_release");
                auto* damage = yyjson_obj_get(pole, "damage_work_fraction");
                auto* compression = yyjson_obj_get(pole, "compression_stiffness_n_per_m");
                auto* ground = yyjson_obj_get(pole, "ground_z_m");
                auto* tip = yyjson_obj_get(pole, "tip_diameter_m");
                auto* lane_road = yyjson_obj_get(pole, "fall_lane_road");
                auto* spatial_contacts = yyjson_obj_get(pole, "fall_spatial_contacts");
                auto* anchored_contacts = yyjson_obj_get(pole, "anchored_spatial_contacts");
                auto* attachments = yyjson_obj_get(pole, "attachments");
                auto* slipbase = yyjson_obj_get(pole, "slipbase_size_m");
                auto* upper_plate = yyjson_obj_get(pole, "slipbase_upper_plate");
                auto* clamps = yyjson_obj_get(pole, "slipbase_clamps");
                auto* released_contact = yyjson_obj_get(pole, "released_contact");
                auto* bend = yyjson_obj_get(pole, "fall_bend");
                auto* ground_compliance = yyjson_obj_get(pole, "fall_ground_compliance");
                const auto size = 1U + static_cast<unsigned>(fall != nullptr) + static_cast<unsigned>(group != nullptr) +
                    static_cast<unsigned>(damage != nullptr) + static_cast<unsigned>(compression != nullptr) +
                    static_cast<unsigned>(ground != nullptr) + static_cast<unsigned>(tip != nullptr) +
                    static_cast<unsigned>(lane_road != nullptr) + static_cast<unsigned>(spatial_contacts != nullptr) +
                    static_cast<unsigned>(attachments != nullptr) + static_cast<unsigned>(anchored_contacts != nullptr) +
                    static_cast<unsigned>(slipbase != nullptr) + static_cast<unsigned>(upper_plate != nullptr) +
                    static_cast<unsigned>(clamps != nullptr) + static_cast<unsigned>(released_contact != nullptr) +
                    static_cast<unsigned>(bend != nullptr) + static_cast<unsigned>(ground_compliance != nullptr);
                if (group && !yyjson_is_bool(group)) fail(where + ": group_release must be a boolean");
                if (fall && !yyjson_is_bool(fall)) fail(where + ": expected optional boolean fall");
                if (lane_road && !yyjson_is_bool(lane_road)) fail(where + ".fall_lane_road: expected a boolean");
                if (spatial_contacts && !yyjson_is_bool(spatial_contacts)) fail(where + ".fall_spatial_contacts: expected a boolean");
                if (anchored_contacts && !yyjson_is_bool(anchored_contacts)) fail(where + ".anchored_spatial_contacts: expected a boolean");
                if (!yyjson_is_obj(pole) || yyjson_obj_size(pole) != size) {
                    fail(where + ": expected release_work_j and optional fall, group_release, damage_work_fraction, compression_stiffness_n_per_m, ground_z_m, tip_diameter_m, fall_lane_road, fall_spatial_contacts, anchored_spatial_contacts, attachments, slipbase_size_m, slipbase_upper_plate, slipbase_clamps, released_contact, fall_bend and fall_ground_compliance");
                }
                const double work = number(pole, "release_work_j", where);
                if (work <= 0) fail(where + ": release_work_j must be positive");
                const double damage_fraction = damage ? number(pole, "damage_work_fraction", where) : 0;
                if (!(damage_fraction >= 0 && damage_fraction < 1)) fail(where + ": damage_work_fraction must be in [0, 1)");
                const double stiffness = compression ? number(pole, "compression_stiffness_n_per_m", where) : 0;
                if (compression && !(stiffness > 0 && std::isfinite(1 / stiffness))) {
                    fail(where + ".compression_stiffness_n_per_m: expected positive stiffness with a finite reciprocal");
                }
                const bool allow_fall = fall && yyjson_get_bool(fall);
                const bool mapped_road = lane_road && yyjson_get_bool(lane_road);
                const bool spatial_fall = spatial_contacts && yyjson_get_bool(spatial_contacts);
                const bool spatial_anchor = anchored_contacts && yyjson_get_bool(anchored_contacts);
                if (ground && !allow_fall) fail(where + ".ground_z_m: requires fall to be enabled");
                if (mapped_road && !allow_fall) fail(where + ".fall_lane_road: requires fall to be enabled");
                if (spatial_fall && !allow_fall) fail(where + ".fall_spatial_contacts: requires fall to be enabled");
                if (spatial_anchor && !allow_fall) fail(where + ".anchored_spatial_contacts: requires fall to be enabled");
                const auto diameter = tip ? std::optional{number(pole, "tip_diameter_m", where)} : std::nullopt;
                if (diameter && (!allow_fall || !(*diameter > 0))) fail(where + ".tip_diameter_m: requires fall and a positive tip diameter");
                CrashPhysicsConfig::BreakawayPole support{work, allow_fall, group && yyjson_get_bool(group), damage_fraction,
                    stiffness, ground ? std::optional{number(pole, "ground_z_m", where)} : std::nullopt, diameter, mapped_road, spatial_fall, {},
                    spatial_anchor, {}, {}, {}, {}, {}};
                if (ground_compliance) {
                    const auto path = where + ".fall_ground_compliance";
                    if (!allow_fall) fail(path + ": requires fall to be enabled");
                    if (!yyjson_is_obj(ground_compliance) || yyjson_obj_size(ground_compliance) != 3) {
                        fail(path + ": expected stiffness_n_per_m, damping_ns_per_m and compression_limit_m");
                    }
                    const PoleGroundCompliance spec{number(ground_compliance, "stiffness_n_per_m", path),
                        number(ground_compliance, "damping_ns_per_m", path), number(ground_compliance, "compression_limit_m", path)};
                    if (!spec.valid()) fail(path + ": expected positive stiffness and travel with nonnegative damping");
                    support.ground_compliance = spec;
                }
                if (bend) {
                    const auto path = where + ".fall_bend";
                    if (!allow_fall) fail(path + ": requires fall to be enabled");
                    if (!yyjson_is_obj(bend) || yyjson_obj_size(bend) != 4) {
                        fail(path + ": expected station_fraction, stiffness_nm_per_rad, damping_nms_per_rad and yield_moment_nm");
                    }
                    const PoleBendSpec spec{number(bend, "station_fraction", path), number(bend, "stiffness_nm_per_rad", path),
                        number(bend, "damping_nms_per_rad", path), number(bend, "yield_moment_nm", path)};
                    if (!spec.valid()) fail(path + ": expected internal station, positive stiffness and nonnegative damping and yield moment");
                    support.bend = spec;
                }
                if (released_contact) {
                    const auto key = where + ".released_contact";
                    if (!spatial_anchor || !compression) {
                        fail(key + ": requires anchored spatial compression");
                    }
                    auto* crush = yyjson_obj_get(released_contact, "crush");
                    auto* subsequent = yyjson_obj_get(released_contact, "subsequent_impacts");
                    if (!yyjson_is_obj(released_contact) ||
                        yyjson_obj_size(released_contact) != 3U + (crush != nullptr) + (subsequent != nullptr)) {
                        fail(key + ": expected stiffness_n_per_m, damping_ns_per_m, compression_limit_m and optional crush and subsequent_impacts");
                    }
                    ReleasedPoleContactSpec spec{number(released_contact, "stiffness_n_per_m", key),
                        number(released_contact, "damping_ns_per_m", key), number(released_contact, "compression_limit_m", key)};
                    if (!(spec.stiffness > 0 && spec.damping >= 0 && spec.compression_limit > 0 &&
                          std::isfinite(spec.stiffness + spec.damping) &&
                          std::isfinite(spec.stiffness * spec.compression_limit * std::max(1.0, spec.compression_limit)))) {
                        fail(key + ": expected finite positive stiffness and compression limit, and nonnegative damping");
                    }
                    if (crush) {
                        const auto path = key + ".crush";
                        auto* height_banded = yyjson_obj_get(crush, "height_banded");
                        if (!yyjson_is_obj(crush) || yyjson_obj_size(crush) != 2U + (height_banded != nullptr)) {
                            fail(path + ": expected yield_force_n and loading_stiffness_n_per_m with optional height_banded");
                        }
                        if (height_banded && !yyjson_is_bool(height_banded)) fail(path + ".height_banded: expected a boolean");
                        const ReleasedPoleContactSpec::CrushLaw law{number(crush, "yield_force_n", path),
                            number(crush, "loading_stiffness_n_per_m", path), yyjson_is_true(height_banded)};
                        if (!(law.yield_force > 0 && law.yield_force / spec.stiffness < spec.compression_limit &&
                              law.loading_stiffness >= 0 && law.loading_stiffness < spec.stiffness)) {
                            fail(path + ": yield must occur before the compression limit and loading stiffness must be below elastic stiffness");
                        }
                        spec.crush = law;
                    }
                    if (subsequent && !yyjson_is_bool(subsequent)) fail(key + ".subsequent_impacts: expected a boolean");
                    spec.subsequent_impacts = yyjson_is_true(subsequent);
                    support.released_contact = spec;
                }
                if (slipbase) {
                    const auto key = where + ".slipbase_size_m";
                    if (!allow_fall || !ground) fail(key + ": requires fall and a road elevation in ground_z_m");
                    if (!yyjson_is_arr(slipbase) || yyjson_arr_size(slipbase) != 2) fail(key + ": expected plate length and width");
                    std::array<double, 2> directions{};
                    for (std::size_t axis = 0; axis < directions.size(); ++axis) {
                        auto* value = yyjson_arr_get(slipbase, axis);
                        const auto dimension = yyjson_get_num(value);
                        if (!yyjson_is_num(value) || !(dimension > 0) || !std::isfinite(dimension)) {
                            fail(key + ": expected finite positive plate length and width");
                        }
                        directions[axis] = dimension;
                    }
                    support.slipbase_size = directions;
                }
                if (upper_plate) {
                    const auto key = where + ".slipbase_upper_plate";
                    if (!support.slipbase_size) fail(key + ": requires slipbase_size_m");
                    auto* dims = yyjson_obj_get(upper_plate, "size_m");
                    auto* corner = yyjson_obj_get(upper_plate, "corner_cut_m");
                    auto* slots = yyjson_obj_get(upper_plate, "bolt_slots_m");
                    if (!yyjson_is_obj(upper_plate) || yyjson_obj_size(upper_plate) != 2U + (corner != nullptr) + (slots != nullptr)) {
                        fail(key + ": expected size_m, mass_kg and optional corner_cut_m and bolt_slots_m");
                    }
                    const auto coordinates = [&](auto& target, yyjson_val* values, const std::string& field) {
                        if (!yyjson_is_arr(values) || yyjson_arr_size(values) != target.size()) fail(field + ": wrong number of dimensions");
                        for (std::size_t i = 0; i < target.size(); ++i) {
                            auto* value = yyjson_arr_get(values, i);
                            if (!yyjson_is_num(value) || !std::isfinite(yyjson_get_num(value)) || yyjson_get_num(value) <= 0) {
                                fail(field + ": expected finite positive dimensions");
                            }
                            target[i] = yyjson_get_num(value);
                        }
                    };
                    PoleSlipbaseUpper plate{{}, number(upper_plate, "mass_kg", key), corner ? number(upper_plate, "corner_cut_m", key) : 0};
                    coordinates(plate.size_m, dims, key + ".size_m");
                    if (slots) {
                        std::array<double, 2> shape{};
                        coordinates(shape, slots, key + ".bolt_slots_m");
                        plate.slot_width_m = shape[0];
                        plate.slot_depth_m = shape[1];
                    }
                    if (!plate.valid()) fail(key + ": incompatible plate dimensions, slots or mass");
                    support.upper_plate = plate;
                }
                if (clamps) {
                    const auto key = where + ".slipbase_clamps";
                    if (!support.upper_plate) fail(key + ": requires slipbase_upper_plate");
                    auto* bolts = yyjson_obj_get(clamps, "bolts");
                    auto* plate_friction = yyjson_obj_get(clamps, "plate_friction");
                    if (!yyjson_is_obj(clamps) || (yyjson_obj_size(clamps) != 4U + (plate_friction != nullptr)) || !yyjson_is_arr(bolts)) {
                        fail(key + ": expected sliding_friction, release_travel_m, lift_clearance_m, an array of bolts and optional plate_friction");
                    }
                    PoleSlipbaseClamps spec{number(clamps, "sliding_friction", key), number(clamps, "release_travel_m", key),
                        number(clamps, "lift_clearance_m", key), {}};
                    std::size_t index = 0, count = 0;
                    yyjson_val* row = nullptr;
                    yyjson_arr_foreach(bolts, index, count, row) {
                        const auto entry = key + ".bolts[" + std::to_string(index) + "]";
                        auto* position = yyjson_obj_get(row, "position_xy_m");
                        if (!yyjson_is_obj(row) || yyjson_obj_size(row) != 2 || !yyjson_is_arr(position) || yyjson_arr_size(position) != 2) {
                            fail(entry + ": expected position_xy_m and preload_n");
                        }
                        PoleSlipbaseClamps::Bolt bolt{{}, number(row, "preload_n", entry)};
                        for (std::size_t axis = 0; axis < 2; ++axis) {
                            auto* value = yyjson_arr_get(position, axis);
                            const double half = std::min((*support.slipbase_size)[axis], support.upper_plate->size_m[axis]) / 2;
                            if (!yyjson_is_num(value) || !(std::abs(yyjson_get_num(value)) <= half)) {
                                fail(entry + ".position_xy_m: expected a finite position within both plates");
                            }
                            bolt.position_xy_m[axis] = yyjson_get_num(value);
                        }
                        spec.bolts.push_back(bolt);
                    }
                    if (plate_friction) spec.plate_friction = number(clamps, "plate_friction", key);
                    if (!spec.valid()) fail(key + ": expected compatible travel, friction and distinct bolts with positive preload");
                    support.slipbase_clamps = std::move(spec);
                }
                if (attachments) {
                    const auto path = where + ".attachments";
                    if (!allow_fall || !yyjson_is_arr(attachments)) fail(path + ": expected an array on a pole with fall enabled");
                    std::size_t index = 0, count = 0;
                    yyjson_val* attachment = nullptr;
                    yyjson_arr_foreach(attachments, index, count, attachment) {
                        const auto entry = path + "[" + std::to_string(index) + "]";
                        auto* size = yyjson_obj_get(attachment, "size_m");
                        auto* tube = yyjson_obj_get(attachment, "tube");
                        if (!yyjson_is_obj(attachment) || (size && tube) || yyjson_obj_size(attachment) != (size || tube ? 3U : 2U)) {
                            fail(entry + ": expected mass_kg, position_m and either size_m or tube for a shaped attachment");
                        }
                        const auto mass_kg = number(attachment, "mass_kg", entry);
                        if (!(mass_kg > 0)) fail(entry + ".mass_kg: expected positive mass");
                        const auto triple = [&](yyjson_val* array, const std::string& key) {
                            if (!yyjson_is_arr(array) || yyjson_arr_size(array) != 3) fail(key + ": expected three coordinates");
                            Vec3 point{};
                            for (std::size_t axis = 0; axis < point.size(); ++axis) {
                                auto* value = yyjson_arr_get(array, axis);
                                if (!yyjson_is_num(value) || !std::isfinite(yyjson_get_num(value))) fail(key + ": expected finite coordinates");
                                point[axis] = yyjson_get_num(value);
                            }
                            return point;
                        };
                        const auto point = triple(yyjson_obj_get(attachment, "position_m"), entry + ".position_m");
                        const auto diameters = size ? std::optional{triple(size, entry + ".size_m")} : std::nullopt;
                        if (diameters && !std::all_of(diameters->begin(), diameters->end(), [](double value) { return value > 0; })) {
                            fail(entry + ".size_m: expected positive diameters");
                        }
                        std::optional<PoleAttachmentMass::Tube> arm;
                        if (tube) {
                            const auto key = entry + ".tube";
                            const auto* bore = yyjson_obj_get(tube, "inner_diameter_m");
                            if (!yyjson_is_obj(tube) || yyjson_obj_size(tube) != (bore ? 3U : 2U)) {
                                fail(key + ": expected axis_m, diameter_m and optional inner_diameter_m");
                            }
                            arm = PoleAttachmentMass::Tube{triple(yyjson_obj_get(tube, "axis_m"), key + ".axis_m"),
                                number(tube, "diameter_m", key), bore ? number(tube, "inner_diameter_m", key) : 0};
                            if (!arm->valid()) fail(key + ": expected a finite nonzero axis and 0 <= inner_diameter_m < diameter_m");
                        }
                        support.attachments.push_back({mass_kg, point, diameters, arm});
                    }
                }
                if (pole_id.empty() || !config.breakaway_poles.emplace(pole_id, std::move(support)).second) {
                    fail("breakaway_poles requires unique nonempty pole ids");
                }
            }
        } else if (k == "front_landmarks") {
            if (!yyjson_is_obj(val)) fail("front_landmarks must be an object keyed by vehicle id");
            std::size_t front_i = 0, front_count = 0;
            yyjson_val* id = nullptr;
            yyjson_val* heights = nullptr;
            yyjson_obj_foreach(val, front_i, front_count, id, heights) {
                const std::string vehicle_id(yyjson_get_str(id), yyjson_get_len(id));
                if (vehicle_id.empty() || config.front_landmarks.count(vehicle_id)) fail("front_landmarks requires unique nonempty vehicle ids");
                config.front_landmarks.emplace(vehicle_id, read_front_landmarks(heights, vehicle_id));
            }
        } else if (k == "vehicle_bodies") {
            if (!yyjson_is_obj(val)) fail(k + " must be an object keyed by body type");
            std::size_t i = 0, count = 0;
            yyjson_val* id = nullptr;
            yyjson_val* shape = nullptr;
            yyjson_obj_foreach(val, i, count, id, shape) config.vehicle_bodies.emplace(yyjson_get_str(id), read_vehicle_body(shape, k + "." + yyjson_get_str(id)));
        } else if (k == "front_planform") {
            if (!yyjson_is_obj(val)) fail(k + " must be an object keyed by vehicle id");
            std::size_t i = 0, count = 0;
            yyjson_val* id = nullptr;
            yyjson_val* shape = nullptr;
            yyjson_obj_foreach(val, i, count, id, shape) {
                const std::string vehicle_id(yyjson_get_str(id), yyjson_get_len(id));
                if (vehicle_id.empty() || config.front_planforms.count(vehicle_id)) fail(k + " requires unique nonempty vehicle ids");
                const auto where = k + "." + vehicle_id;
                auto* bands = yyjson_obj_get(shape, "height_bands");
                auto* hull = yyjson_obj_get(shape, "spatial_hull");
                const auto* inset = yyjson_obj_get(shape, "front_inset_m");
                const auto* outset = yyjson_obj_get(shape, "rear_outset_m");
                if (!yyjson_is_obj(shape) || yyjson_obj_size(shape) !=
                    2U + (bands != nullptr) + (hull != nullptr) + (inset != nullptr) + (outset != nullptr)) {
                    fail(where + ": expected a corner width and setback with optional height_bands, spatial_hull, front_inset_m "
                        "and rear_outset_m");
                }
                if (hull && !yyjson_is_bool(hull)) fail(where + ".spatial_hull: expected a boolean");
                const FrontPlanform planform{number(shape, "corner_width_m", where), number(shape, "corner_setback_m", where),
                    inset ? number(shape, "front_inset_m", where) : 0, outset ? number(shape, "rear_outset_m", where) : 0};
                if (planform.corner_width <= 1e-6 || planform.corner_setback <= 1e-6) fail(where + ": corner dimensions must exceed 1e-6 m");
                if (planform.front_inset < 0) fail(where + ".front_inset_m: must be nonnegative");
                if (planform.rear_outset < 0) fail(where + ".rear_outset_m: must be nonnegative");
                CrashPhysicsConfig::FrontGeometry geometry{planform, {}, hull && yyjson_get_bool(hull)};
                if (bands) {
                    const auto path = where + ".height_bands";
                    if (!yyjson_is_arr(bands) || yyjson_arr_size(bands) == 0) fail(path + ": expected a nonempty array");
                    std::size_t index = 0, rows = 0;
                    yyjson_val* band = nullptr;
                    double lower = 0;
                    yyjson_arr_foreach(bands, index, rows, band) {
                        const auto label = path + "[" + std::to_string(index) + "]";
                        auto* nose = yyjson_obj_get(band, "nose_setback_m");
                        auto* recess = yyjson_obj_get(band, "center_recess");
                        const auto* side = yyjson_obj_get(band, "side_inset_m");
                        const auto* rear = yyjson_obj_get(band, "rear_setback_m");
                        if (!yyjson_is_obj(band) || yyjson_obj_size(band) !=
                            3U + (nose != nullptr) + (recess != nullptr) + (side != nullptr) + (rear != nullptr)) {
                            fail(label + ": expected upper_height_m and corner dimensions with optional nose_setback_m, side_inset_m, "
                                "rear_setback_m and center_recess");
                        }
                        FrontPlanformBand row{
                            number(band, "upper_height_m", label),
                            {number(band, "corner_width_m", label), number(band, "corner_setback_m", label), planform.front_inset,
                                planform.rear_outset},
                            nose ? number(band, "nose_setback_m", label) : 0,
                        };
                        if (side) row.side_inset = number(band, "side_inset_m", label);
                        if (rear) row.rear_setback = number(band, "rear_setback_m", label);
                        if (!(row.upper_height > lower)) fail(label + ": upper_height_m must increase from ground level");
                        if (row.corners.corner_width <= 1e-6 || row.corners.corner_setback <= 1e-6 ||
                            row.nose_setback < 0 || row.side_inset < 0 || row.rear_setback < 0) {
                            fail(label + ": corner dimensions must exceed 1e-6 m and body setbacks must be nonnegative");
                        }
                        if (recess) {
                            const auto where = label + ".center_recess";
                            if (geometry.spatial_hull) fail(where + ": a convex spatial_hull cannot retain a center recess");
                            const auto offset = yyjson_obj_get(recess, "lateral_offset_m");
                            if (!yyjson_is_obj(recess) || yyjson_obj_size(recess) != (offset ? 4 : 3)) {
                                fail(where + ": expected inner_half_width_m, mouth_half_width_m, depth_m and optional lateral_offset_m");
                            }
                            row.center_recess = FrontPlanformBand::CenterRecess{
                                number(recess, "inner_half_width_m", where), number(recess, "mouth_half_width_m", where),
                                number(recess, "depth_m", where), offset ? number(recess, "lateral_offset_m", where) : 0,
                            };
                            if (!row.center_recess->fits(std::numeric_limits<double>::infinity(),
                                std::numeric_limits<double>::infinity())) fail(where + ": expected positive depth and ordered half-widths");
                        }
                        geometry.bands.push_back(row);
                        lower = row.upper_height;
                    }
                }
                config.front_planforms.emplace(vehicle_id, std::move(geometry));
            }
        } else if (k == "wreck_planar_speed") {
            if (!yyjson_is_bool(val)) fail(k + " must be a boolean");
            config.wreck_planar_speed = yyjson_get_bool(val);
        } else if (k == "wreck_brake_fraction") {
            if (!yyjson_is_num(val) || !(yyjson_get_num(val) >= 0 && yyjson_get_num(val) <= 1)) fail(k + " must be a number from 0 to 1");
            config.wreck_brake_fraction = yyjson_get_num(val);
        } else if (k == "bodies") {
            if (!yyjson_is_str(val) || std::string(yyjson_get_str(val), yyjson_get_len(val)) != "articulated-v1") fail("bodies must be \"articulated-v1\"");
            config.articulated_bodies = true;
        } else if (k == "lying_bounds") {
            if (!yyjson_is_str(val) || std::string(yyjson_get_str(val), yyjson_get_len(val)) != "ragdoll-v1") fail("lying_bounds must be \"ragdoll-v1\"");
            config.lying_bounds = true;
        } else {
            fail("unsupported " + k);
        }
    }
    for (const auto& [id, material] : config.guardrails) {
        if (config.breakaway_poles.count(id)) fail("guardrail_deflection." + id + ": already configured as a breakaway pole");
    }
    for (const auto& [id, post] : config.guardrail_posts) {
        const auto rail = config.guardrails.find(id);
        if (rail == config.guardrails.end()) fail("guardrail_posts." + id + ": expected a guardrail_deflection material for the section");
        const double stiffness = rail->second.unloading_stiffness + post.stiffness;
        if (!std::isfinite(stiffness * std::max(1.0, rail->second.yield_force / rail->second.unloading_stiffness))) {
            fail("guardrail_posts." + id + ": combined guardrail material and post stiffness must be finite");
        }
        if (post.force_displacement_curve && std::none_of(config.guardrail_runs.begin(), config.guardrail_runs.end(), [&](const auto& run) {
            return run.dynamics && std::find(run.sections.begin(), run.sections.end(), id) != run.sections.end();
        })) fail("guardrail_posts." + id + ".force_displacement_curve: requires a dynamic guardrail run");
    }
    std::set<std::string> connected_sections;
    for (const auto& run : config.guardrail_runs) {
        for (const auto& id : run.sections) {
            if (!config.guardrails.count(id) || !connected_sections.insert(id).second) {
                fail("guardrail_runs: each section must have a guardrail material and belong to only one run: " + id);
            }
        }
    }
    if (!has_version) fail("missing version");
    for (const auto& [id, kg] : config.vehicle_masses) {
        if (config.articulations.count(id)) fail("vehicle_mass_kg." + id + ": use articulated_vehicles tractor_mass_kg instead");
    }
    if (config.coupled_campbell && !config.campbell_material) fail("compliant_contact_mode requires compliant_contact");
    if (config.campbell_friction > 0 && !config.coupled_campbell) fail("compliant_contact_friction requires coupled compliant_contact_mode");
    if (config.campbell_width_scaling && !config.campbell_material) fail("compliant_contact_width_scaling requires compliant_contact");
    if (config.profiled_campbell_faces && !config.campbell_material) fail("compliant_contact_profiled_faces requires compliant_contact");
    if (config.moving_campbell_crush && (!config.coupled_campbell || !config.localized_campbell_crush)) {
        fail("moving_contact_deformation requires coupled compliant_contact_mode and localized_contact_deformation");
    }
    if (config.height_local_campbell_crush && (!config.localized_campbell_crush || !config.profiled_campbell_faces)) {
        fail("height_local_contact_deformation requires localized_contact_deformation and compliant_contact_profiled_faces");
    }
    if (config.permanent_campbell_crush && !config.campbell_material) fail("permanent_contact_deformation requires compliant_contact");
    if (config.localized_campbell_crush && !config.permanent_campbell_crush) {
        fail("localized_contact_deformation requires permanent_contact_deformation");
    }
    if (!config.permanent_crush_face_stiffness.empty() && !config.permanent_campbell_crush) {
        fail("permanent_contact_face_stiffness_n_per_m requires permanent_contact_deformation");
    }
    for (const auto& [id, geometry] : config.guardrail_vehicle_geometry) {
        if (geometry.chassis_front_planform && !config.front_planforms.count(id)) {
            fail("guardrail_vehicle_geometry." + id + ".chassis_front_planform: requires front_planform for this vehicle");
        }
    }
    if (!yyjson_is_obj(specs)) fail("missing vehicle_specs");
    for (const char* type : kTypes) {
        if (!yyjson_is_obj(yyjson_obj_get(specs, type))) fail(std::string("vehicle_specs: missing vehicle type ") + type);
    }
    yyjson_obj_foreach(specs, idx, max, key, val) {
        const std::string type(yyjson_get_str(key), yyjson_get_len(key));
        if (!yyjson_is_obj(val)) fail("vehicle_specs: missing vehicle type " + type);
        auto& row = config.specs[type];
        for (std::size_t i = 0; i < crash_spec_fields; ++i) row[i] = number(val, kSpecKeys[i], "vehicle_specs." + type);
    }
    for (const auto& [id, spec] : config.articulations) {
        if (!spec.tractor_drive_tandem) continue;
        const auto& rig = config.specs.at("articulated_vehicle");
        const double half = spec.tractor_length / 2;
        const auto where = "articulated_vehicles." + id + ".tractor_drive_tandem";
        if (!(rig[kSpecA] > 0 && rig[kSpecB] > 0 && rig[kSpecA] <= half && rig[kSpecLean] == 0 &&
            spec.tractor_drive_tandem->valid(-rig[kSpecB], -half, rig[kSpecA]))) {
            fail(where + ": expected a front load fraction strictly between zero and one and drive axles inside the tractor behind the steer axle");
        }
        if (const auto geometry = config.guardrail_vehicle_geometry.find(id); geometry != config.guardrail_vehicle_geometry.end() &&
            (geometry->second.wheel_assembly || geometry->second.released_beam_contacts)) {
            fail(where + ": drive tandem requires grouped wheel support");
        }
    }
    for (const auto& [id, spec] : config.articulations) {
        if (!spec.roll_hitch) continue;
        const auto& rig = config.specs.at("articulated_vehicle");
        const auto where = "articulated_vehicles." + id + ".roll_hitch";
        const double inverse_inertia = 1 / rig[kSpecRollInertia] + 1 / spec.trailer_roll->inertia;
        if (!(rig[kSpecLean] == 0 && rig[kSpecTrack] > 0 && rig[kSpecCgHeight] > spec.roll_hitch->tractor_axis_height &&
            rig[kSpecRollInertia] > 0 && rig[kSpecRollStiffness] > 0 && rig[kSpecRollDamping] >= 0 &&
            std::isfinite(rig[kSpecRollStiffness] / rig[kSpecRollInertia]) && std::isfinite(rig[kSpecRollDamping] / rig[kSpecRollInertia]) &&
            std::isfinite(spec.roll_hitch->damping * inverse_inertia) && 4 * std::sqrt(spec.roll_hitch->stiffness * inverse_inertia) <= 1e5)) {
            fail(where + ": expected a finite sprung roll response and a tractor roll axis below its center of mass");
        }
        if (const auto geometry = config.guardrail_vehicle_geometry.find(id); geometry != config.guardrail_vehicle_geometry.end() &&
            geometry->second.chassis_follow_suspension) fail(where + ": tractor roll is already integrated by the chassis suspension");
    }
    if (std::any_of(config.articulations.begin(), config.articulations.end(),
        [](const auto& entry) { return entry.second.lane_profile_contacts; })) {
        const auto& rig = config.specs.at("articulated_vehicle");
        if (!(rig[kSpecA] > 0 && rig[kSpecB] > 0 && std::isfinite(rig[kSpecA] + rig[kSpecB]))) {
            fail("vehicle_specs.articulated_vehicle: lane_profile_contacts requires positive finite axle offsets a and b");
        }
    }
    if (std::any_of(config.articulations.begin(), config.articulations.end(), [](const auto& entry) {
        const auto& vertical = entry.second.vertical_hitch;
        return vertical && vertical->tractor_suspension_axle_loads;
    })) {
        const auto& rig = config.specs.at("articulated_vehicle");
        if (!(rig[kSpecA] > 0 && rig[kSpecB] > 0 && std::isfinite(rig[kSpecA] + rig[kSpecB]))) {
            fail("vehicle_specs.articulated_vehicle: tractor_suspension_axle_loads requires positive finite axle offsets a and b");
        }
    }
    if (!yyjson_is_obj(environment)) fail("missing environment");
    yyjson_val* surface = yyjson_obj_get(environment, "surface");
    if (!yyjson_is_str(surface) || std::string(yyjson_get_str(surface), yyjson_get_len(surface)) != "dry") {
        fail("environment: surface must be dry");
    }
    config.mu_peak = number(environment, "mu_peak", "environment");
    config.mu_slide = number(environment, "mu_slide", "environment");
    if (!(config.mu_peak > 0) || !(config.mu_slide > 0)) fail("environment: mu_peak and mu_slide must be positive");
    if (!yyjson_is_obj(kinds)) fail("missing effect_kinds");
    for (const char* type : {"car", "motorcycle", "bicycle", "bus", "heavy_vehicle", "articulated_vehicle", "pedestrian"}) {
        yyjson_val* kind = yyjson_obj_get(kinds, type);
        if (!kind) fail(std::string("effect_kinds: missing ") + type);
        const double value = yyjson_is_num(kind) ? yyjson_get_num(kind) : -1.0;
        if (!(value >= 0 && value <= 7) || value != std::floor(value)) fail(std::string("effect_kinds: ") + type + " must be an integer from 0 to 7");
        config.effect_kinds[type] = static_cast<int>(value);
    }
    return config;
}

void CrashPhysics::step(World& world, const CrashPhysicsConfig& config, CrashState& state, const std::vector<CrashStepped>& stepped,
    double dt, int64_t origin_ns, const CrashHooks& hooks, const std::function<std::size_t(std::size_t)>& promote,
    std::vector<WorldEvent>& events) {
    if (state.orphaned) throw std::logic_error("crash_physics: a copy of a world with live ragdolls or riders cannot step");
    auto& actors = world.physics_actors_;
    auto& objects = world.physics_objects_;
    const auto spec_for = [&](const std::string& type) -> const std::array<double, crash_spec_fields>& {
        const auto found = config.specs.find(type);
        if (found == config.specs.end()) fail("vehicle_specs: no spec for vehicle type " + type);
        return found->second;
    };

    // 1. The bodies of this step, in a fixed order: physics actors, physics objects, then the agents that may be hit.
    std::vector<Slot> slots;
    slots.reserve(actors.size() + objects.size() + stepped.size());
    const auto place = [&](Slot& slot, const Vec3& position, double yaw, double vx, double vy, double rate, double length, double width,
                           double height, double mass, double inertia) {
        auto& row = slot.body;
        row = {1, position[0], position[1], position[2], yaw, vx, vy, 0, rate, length, width, height,
            slot.fixed ? 0.0 : 1 / mass, slot.fixed ? 0.0 : 1 / inertia, slot.fixed ? 1.0 : 0.0, -1, 0, config.mu_slide, 0};
    };
    const auto equip = [&](Slot& slot, double mass, double inertia, const std::array<double, 4 * 3>& stiffness,
                           const std::array<double, 4>& crush, const std::array<double, 4>& energy,
                           const std::array<double, 4>& width_energy, double max_delta_v, double impacts, bool disabled) {
        slot.vehicle = true;
        slot.spec = &spec_for(slot.type);
        const auto& spec = *slot.spec;
        auto& d = slot.damage;
        d = {1, 0, mass, inertia, spec[kSpecA], spec[kSpecB], spec[kSpecTrack], spec[kSpecMaxSteer], spec[kSpecLean] != 0 ? 1.0 : 0.0,
            0, 0, 0, 0, 0, -1, -1, -1, -1};
        std::copy(stiffness.begin(), stiffness.end(), d.begin() + 18);
        std::copy(crush.begin(), crush.end(), d.begin() + 30);
        std::copy(energy.begin(), energy.end(), d.begin() + 34);
        std::copy(width_energy.begin(), width_energy.end(), d.begin() + 38);
        d[42] = 0;
        d[43] = max_delta_v;
        d[44] = impacts;
        d[45] = disabled ? 1.0 : 0.0;
        slot.mass = mass;
    };
    const auto stiffness_of = [&](const std::string& type) {
        std::array<double, 12> rows{};
        for (int zone = 0; zone < 4; ++zone) {
            const auto row = hooks.stiffness(type, zone);
            std::copy(row.begin(), row.end(), rows.begin() + zone * 3);
        }
        return rows;
    };
    const std::array<double, 4> none{};
    for (std::size_t i = 0; i < actors.size(); ++i) {
        const auto& pa = actors[i];
        Slot slot{Slot::Actor, i, pa.id, pa.type};
        slot.fixed = !pa.internal_physics;  // an external body is owned by its feed: an immovable obstacle here
        slot.person = pa.type == "pedestrian";
        // A person is a movable body (the PhysicsWorld starts a ragdoll only on a body that is not fixed); it does not spin (register K-92).
        if (slot.person) slot.fixed = false;
        const double height = hooks.height(pa.profile);
        const bool still = slot.fixed;
        // articulated-v1: the rider is a body of his own, so a motorcycle meets others without that mass (momentum stays whole).
        const bool apart = config.articulated_bodies && pa.type == "motorcycle";
        const double mass_kg = apart ? std::max(50.0, pa.mass_kg - CrashBodies::rider_mass_kg()) : pa.mass_kg;
        const double inertia_kg_m2 = pa.inertia_kg_m2 * mass_kg / pa.mass_kg;
        place(slot, pa.position_m, pa.yaw_rad, still ? 0.0 : pa.velocity_mps[0], still ? 0.0 : pa.velocity_mps[1],
            still ? 0.0 : slot.person ? 0.0 : pa.yaw_rate_rad_s, pa.profile.length_m, pa.profile.width_m, height, mass_kg, inertia_kg_m2);
        if (slot.person) {
            slot.body[13] = 0;  // InvInertia
            if (CrashPhysics::ragdolling(state, pa.id)) slot.body[0] = 0;  // the PhysicsWorld owns the pose of a ragdoll
        }
        if (pa.internal_physics) {
            const auto& g = pa.damage;
            equip(slot, mass_kg, inertia_kg_m2, stiffness_of(pa.type), {g.crush_front, g.crush_rear, g.crush_left, g.crush_right},
                {g.energy_front, g.energy_rear, g.energy_left, g.energy_right},
                {g.width_energy_front, g.width_energy_rear, g.width_energy_left, g.width_energy_right}, g.max_delta_v_mps,
                static_cast<double>(g.impacts), g.disabled);
        }
        if (!(slot.person && config.articulated_bodies)) slots.push_back(std::move(slot));  // articulated-v1: persons live in CrashBodies
    }
    for (std::size_t i = 0; i < objects.size(); ++i) {
        const auto& obj = objects[i];
        Slot slot{Slot::Object, i, obj.id, "object"};
        slot.fixed = !obj.loose_wheel && !obj.pole_released && !obj.guardrail_released;
        place(slot, obj.position_m, obj.yaw_rad, slot.fixed ? 0.0 : obj.velocity_mps[0], slot.fixed ? 0.0 : obj.velocity_mps[1],
            obj.yaw_rate_rad_s, obj.length_m, obj.width_m, obj.height_m, obj.mass_kg, obj.inertia_kg_m2);
        if (obj.loose_wheel) {
            slot.body[16] = 1;
            if (obj.ignores_wheel_source) {
                const auto source = std::find_if(slots.begin(), slots.end(),
                    [&](const Slot& other) { return other.kind == Slot::Actor && other.id == obj.source_agent_id; });
                if (source != slots.end()) slot.body[15] = double(source - slots.begin());
            }
        }
        slots.push_back(std::move(slot));
    }
    for (std::size_t i = 0; i < stepped.size(); ++i) {
        if (stepped[i].excluded || (config.articulated_bodies && stepped[i].agent->type == "pedestrian")) continue;
        const auto& agent = *stepped[i].agent;
        const auto& from = *stepped[i].start;
        const auto& to = *stepped[i].end;
        Slot slot{Slot::Stepped, i, agent.id, agent.type};
        const bool apart = config.articulated_bodies && agent.type == "motorcycle";
        const double mass = config.mass_for(agent.id, hooks.mass(agent.type)) - (apart ? CrashBodies::rider_mass_kg() : 0);
        const double inertia = mass * (agent.profile.length_m * agent.profile.length_m + agent.profile.width_m * agent.profile.width_m) / 12.0;
        place(slot, from.position_m, from.yaw_rad, (to.position_m[0] - from.position_m[0]) / dt, (to.position_m[1] - from.position_m[1]) / dt,
            wrap_angle(to.yaw_rad - from.yaw_rad) / dt, agent.profile.length_m, agent.profile.width_m, hooks.height(agent.profile), mass, inertia);
        equip(slot, mass, inertia, stiffness_of(agent.type), none, none, none, 0, 0, false);
        slots.push_back(std::move(slot));
    }

    struct LinkedSlots { std::size_t tractor, trailer; const ArticulationSpec* spec; };
    std::vector<LinkedSlots> links;
    const std::size_t primary_slots = slots.size();
    for (std::size_t i = 0; i < primary_slots; ++i) {
        auto& tractor = slots[i];
        if (tractor.kind == Slot::Object) continue;
        const auto known_spec = config.articulations.find(tractor.id);
        if (known_spec == config.articulations.end()) continue;
        if (tractor.type != "articulated_vehicle" || tractor.fixed) {
            fail("articulated_vehicles." + tractor.id + ": expected a native articulated_vehicle");
        }
        const auto& spec = known_spec->second;
        auto& row = tractor.body;
        if (spec.trailer_roll && (spec.trailer_roll->track > row[10] || spec.trailer_roll->axis_height > row[11])) {
            fail("articulated_vehicles." + tractor.id + ".trailer_roll: track and roll axis must fit within the trailer dimensions");
        }
        if (spec.trailer_roll && spec.trailer_roll->collision_floor && *spec.trailer_roll->collision_floor >= row[11]) {
            fail("articulated_vehicles." + tractor.id + ".trailer_roll: collision_floor_m must be below the trailer roof");
        }
        if (spec.vertical_hitch && spec.vertical_hitch->collision_floor && *spec.vertical_hitch->collision_floor >= row[11]) {
            fail("articulated_vehicles." + tractor.id + ".vertical_hitch: tractor_collision_floor_m must be below the tractor roof");
        }
        if (spec.self_contact && spec.self_contact->width && *spec.self_contact->width > row[10]) {
            fail("articulated_vehicles." + tractor.id + ".self_contact: cab_width_m must fit within the tractor width");
        }
        if (spec.trailer_roll && spec.trailer_roll->center_of_mass_height && *spec.trailer_roll->center_of_mass_height > row[11]) {
            fail("articulated_vehicles." + tractor.id + ".trailer_roll: rollover center of mass must fit within the trailer height");
        }
        if (spec.trailer_roll && spec.trailer_roll->center_of_mass_height) {
            const auto& roll = *spec.trailer_roll;
            const double lift = trailer_axle_load(spec) * (roll.track / 2) / roll.stiffness;
            if (lift <= roll.maximum_angle) {
                const double underside = roll.axis_height + (*roll.collision_floor - roll.axis_height) * std::cos(lift) -
                    row[10] / 2 * std::sin(lift);
                if (!(underside > 0)) fail("articulated_vehicles." + tractor.id + ".trailer_roll: body reaches the road before wheel lift");
            }
        }
        const double heading = row[4];
        const bool guided = tractor.kind == Slot::Stepped;
        const auto previous = state.articulated.find(tractor.id);
        if (guided || previous == state.articulated.end()) {
            const double span = (spec.tractor_length + spec.trailer_length) / 2 - spec.tractor_hitch + spec.trailer_hitch;
            if (std::abs(span - row[9]) > 0.01) {
                fail("articulated_vehicles." + tractor.id + ": straight span must match the traffic vehicle length");
            }
            const double shift = (row[9] - spec.tractor_length) / 2;
            row[1] += shift * std::cos(heading);
            row[2] += shift * std::sin(heading);
            const double final_heading = heading + dt * row[8];
            row[5] += shift * (std::cos(final_heading) - std::cos(heading)) / dt;
            row[6] += shift * (std::sin(final_heading) - std::sin(heading)) / dt;
        }
        row[9] = spec.tractor_length;
        row[12] = 1 / spec.tractor_mass;
        row[13] = 1 / spec.tractor_inertia;
        tractor.damage[2] = spec.tractor_mass;
        tractor.damage[3] = spec.tractor_inertia;
        tractor.mass = spec.tractor_mass;
        Slot trailer{Slot::Trailer, i, tractor.id, tractor.type};
        ArticulatedBody rear = previous != state.articulated.end() ? previous->second.trailer :
            straight_trailer(spec, {{row[1], row[2], row[3]}, {row[5], row[6], 0}, heading, row[8], row[9], row[10], row[11]});
        const bool sprung_tandem = rear.road_pitch && rear.road_pitch->inverse_inertia;
        if (!sprung_tandem) rear.position[2] = row[3];
        place(trailer, rear.position, rear.yaw, rear.velocity[0], rear.velocity[1], rear.yaw_rate,
            spec.trailer_length, row[10], row[11], spec.trailer_mass, spec.trailer_inertia);
        if (sprung_tandem) trailer.body[7] = rear.velocity[2];
        links.push_back({i, slots.size(), &spec});
        slots.push_back(std::move(trailer));
    }

    // 2. One PhysicsWorld step: tyres on, every vehicle a wreck without driver input, accounting on, no deformation or detaching.
    if (!state.world) {
        state.world = std::make_shared<PhysicsWorld>();
        if (config.campbell_material) {
            state.world->set_campbell_material(*config.campbell_material, config.coupled_campbell,
                config.permanent_campbell_crush, config.permanent_crush_face_stiffness, config.campbell_width_scaling,
                config.localized_campbell_crush, config.profiled_campbell_faces, config.height_local_campbell_crush,
                config.campbell_friction, config.moving_campbell_crush);
        }
    }
    PhysicsWorld& world_step = *state.world;
    std::vector<std::u16string> ids;
    ids.reserve(slots.size());
    for (std::size_t i = 0; i < primary_slots; ++i) ids.emplace_back(slots[i].id.begin(), slots[i].id.end());
    for (const auto& link : links) {
        auto id = ids[link.tractor];
        do {
            id.insert(id.begin(), u'\x1f');
        } while (std::find(ids.begin(), ids.end(), id) != ids.end());
        ids.push_back(std::move(id));
    }
    world_step.set_ids(ids);
    for (std::size_t i = 0; i < slots.size(); ++i) {
        const auto& slot = slots[i];
        if (slot.kind == Slot::Trailer) continue;
        if (slot.kind == Slot::Object) {
            const auto& object = objects[slot.index];
            if (object.kind == "pole" || object.kind == "guardrail") world_step.exclude_spatial_box(i);
            if (object.loose_wheel) world_step.set_guardrail_loose_wheel(i);
            if (object.released_wheel) world_step.restore_released_wheel(i, *object.released_wheel);
            const auto support = config.breakaway_poles.find(slot.id);
            if (support != config.breakaway_poles.end()) {
                world_step.set_breakaway_support(i, object.pole_remaining_work_j.value_or(support->second.release_work_j),
                    object.mass_kg, object.inertia_kg_m2, support->second.fall, support->second.group_release,
                    support->second.damage_work_fraction, support->second.compression_stiffness, support->second.ground_z,
                    support->second.tip_diameter, support->second.fall_lane_road ? world.scenario_->wheel_road_surface : nullptr,
                    support->second.fall_spatial_contacts, support->second.attachments, support->second.slipbase_size,
                    support->second.upper_plate, support->second.slipbase_clamps, support->second.released_contact, support->second.bend,
                    support->second.ground_compliance);
            }
            const auto rail = config.guardrails.find(slot.id);
            if (objects[slot.index].guardrail_released) {
                world_step.restore_released_guardrail(i);
            } else if (rail != config.guardrails.end()) {
                world_step.set_guardrail_material(i, rail->second);
            }
            const auto post = config.guardrail_posts.find(slot.id);
            if (post != config.guardrail_posts.end() &&
                (!object.guardrail_post_failed || post->second.geometry || post->second.fractured_stiffness)) {
                const auto& anchor = *object.guardrail_origin;
                const bool connector_failed = object.guardrail_post_connector_failed;
                const bool failed = object.guardrail_post_failed || (object.guardrail_released && !connector_failed);
                world_step.set_guardrail_post(i, post->second, {anchor[0], anchor[1]}, anchor[2],
                    object.guardrail_installation_yaw, failed, connector_failed, object.guardrail_stump_failed,
                    object.guardrail_post_peak_deflection, object.guardrail_post_direct_motion, object.height_m,
                    object.guardrail_post_cracks);
            }
            continue;
        }
        const auto kind = config.effect_kinds.find(slot.type);
        // articulated-v1: no motorcycle kind, so PhysicsWorld draws no rider fate (rider.cpp).
        if (kind != config.effect_kinds.end() && !(config.articulated_bodies && kind->second == 6)) world_step.set_effect_kind(i, kind->second);
        if (const auto part = config.guardrail_vehicle_geometry.find(slot.id); part != config.guardrail_vehicle_geometry.end()) {
            const auto& shape = part->second;
            if (!slot.vehicle || kind == config.effect_kinds.end() || kind->second < 0 || kind->second > 2 || slot.person ||
                config.articulations.count(slot.id) ||
                !((*slot.spec)[kSpecA] > 0 && (*slot.spec)[kSpecB] > 0 && (*slot.spec)[kSpecTrack] > 0) ||
                shape.chassis_width > slot.body[10] || shape.chassis_clearance >= slot.body[11]) {
                fail("guardrail_vehicle_geometry." + slot.id + ": expected an upright four-wheel vehicle with fitting contact dimensions");
            }
            const double half_length = slot.body[9] / 2 + 1e-9;
            if ((shape.chassis_front_extension > 0 && shape.chassis_front_extension > half_length - (*slot.spec)[kSpecA]) ||
                (shape.chassis_rear_extension > 0 && shape.chassis_rear_extension > half_length - (*slot.spec)[kSpecB])) {
                fail("guardrail_vehicle_geometry." + slot.id + ": chassis extensions must fit the vehicle envelope");
            }
            if (shape.chassis_rear_clearance) {
                const auto& spec = *slot.spec;
                const double front = shape.chassis_front_planform ? slot.body[9] / 2 : spec[kSpecA] + shape.chassis_front_extension;
                const double rear = shape.chassis_front_planform ? slot.body[9] / 2 : spec[kSpecB] + shape.chassis_rear_extension;
                const double grade = (shape.chassis_clearance - *shape.chassis_rear_clearance) / (spec[kSpecA] + spec[kSpecB]);
                const auto clearances = shape.chassis_front_planform ?
                    std::array{shape.chassis_clearance + grade * (front - spec[kSpecA]),
                        *shape.chassis_rear_clearance - grade * (rear - spec[kSpecB])} :
                    shape.chassis_end_clearances(spec[kSpecA], spec[kSpecB]);
                if (!(front <= half_length && rear <= half_length && std::isfinite(front + rear)) ||
                    std::any_of(clearances.begin(), clearances.end(), [&](double z) { return !(z > 0 && z < slot.body[11]); })) {
                    fail("guardrail_vehicle_geometry." + slot.id + ".chassis_rear_clearance_m: sloped chassis must fit the vehicle envelope");
                }
            }
            if (shape.chassis_follow_suspension) {
                const auto& spec = *slot.spec;
                const auto valid_mode = [&](std::size_t stiffness, std::size_t damping, std::size_t inertia) {
                    return spec[stiffness] >= 0 && spec[damping] >= 0 && spec[inertia] > 0 &&
                        std::isfinite(1 / spec[inertia]) && std::isfinite(spec[stiffness] / spec[inertia]) &&
                        std::isfinite(spec[damping] / spec[inertia]);
                };
                if (!(spec[kSpecCgHeight] > 0 && spec[kSpecCgHeight] < slot.body[11]) ||
                    !valid_mode(kSpecPitchStiffness, kSpecPitchDamping, kSpecPitchInertia) ||
                    !valid_mode(kSpecRollStiffness, kSpecRollDamping, kSpecRollInertia)) {
                    fail("guardrail_vehicle_geometry." + slot.id + ": sprung chassis requires valid mass-center height and suspension modes");
                }
            }
            if (const auto& axles = shape.axle_suspension) {
                const auto& spec = *slot.spec;
                const double span = spec[kSpecA] + spec[kSpecB];
                const double arm = shape.wheel_assembly ? std::max(span, spec[kSpecTrack]) : span;
                const double scale = std::max(1.0, arm * arm);
                const double stiffness = (axles->front_stiffness + axles->rear_stiffness) * scale;
                const double damping = (axles->front_damping + axles->rear_damping) * scale;
                const double heave_pitch_inertia = std::min(slot.mass, spec[kSpecPitchInertia]);
                double inertia = shape.wheel_assembly ? std::min(heave_pitch_inertia, spec[kSpecRollInertia]) : heave_pitch_inertia;
                if (shape.wheel_assembly && shape.wheel_assembly->unsprung_vertical) {
                    unsigned mounted = 4;
                    if (slot.kind == Slot::Actor) {
                        const unsigned detached = actors[slot.index].guardrail_wheels.detached;
                        for (unsigned corner = 0; corner < 4; ++corner) mounted -= (detached >> corner) & 1u;
                    }
                    const auto mass = shape.wheel_assembly->mass;
                    const double sprung = slot.mass - mounted * mass;
                    if (!(sprung > 0) || !std::isfinite(1 / sprung)) {
                        fail("guardrail_vehicle_geometry." + slot.id + ".wheel_assembly: mounted wheel mass must be below vehicle mass");
                    }
                    if (const auto& tyre = shape.wheel_assembly->tyre_compliance) {
                        const double axle_share = std::max(spec[kSpecA], spec[kSpecB]) / span;
                        const double preload = 0.5 * axle_share * (sprung * 9.81) + mass * 9.81;
                        if (!(preload / tyre->stiffness < tyre->max_compression)) {
                            fail("guardrail_vehicle_geometry." + slot.id +
                                ".wheel_assembly.tyre_compliance: static compression must be below maximum compression");
                        }
                    }
                    inertia = std::min({inertia, sprung, mass});
                }
                if (!std::isfinite(stiffness + damping + slot.mass + spec[kSpecPitchInertia]) ||
                    !std::isfinite((stiffness + damping) / inertia)) {
                    fail("guardrail_vehicle_geometry." + slot.id + ": axle suspension rates exceed the finite range for this vehicle");
                }
                if (axles->anti_roll_front_share) {
                    const double track_squared = spec[kSpecTrack] * spec[kSpecTrack];
                    const double bar_stiffness = spec[kSpecRollStiffness] / track_squared;
                    const double bar_damping = spec[kSpecRollDamping] / track_squared;
                    const double smallest_spring = 0.5 * std::min(axles->front_stiffness, axles->rear_stiffness);
                    if (!std::isfinite(1 / smallest_spring) || !std::isfinite(track_squared) ||
                        !std::isfinite(stiffness + damping + 2 * (bar_stiffness + bar_damping)) ||
                        !std::isfinite((stiffness + damping + 2 * (bar_stiffness + bar_damping)) / inertia)) {
                        fail("guardrail_vehicle_geometry." + slot.id + ": anti-roll rates exceed the finite range for this vehicle");
                    }
                }
            }
            if (shape.wheel_assembly && (*slot.spec)[kSpecLean] != 0) {
                fail("guardrail_vehicle_geometry." + slot.id + ".wheel_assembly: requires four physical wheel corners");
            }
            world_step.set_guardrail_vehicle_geometry(i, shape);
            if (shape.wheel_assembly && shape.wheel_assembly->release_lane_road && world.scenario_->wheel_road_surface) {
                const auto* location = slot.kind == Slot::Stepped ? &stepped[slot.index].start->location : nullptr;
                const auto sample = lane_road_sample(*world.scenario_, {slot.body[1], slot.body[2], slot.body[3]}, location, true);
                if (sample) world_step.set_wheel_release_road(i, {world.scenario_->wheel_road_surface, sample->segment->key});
            }
        }
        const auto profile = config.front_landmarks.find(slot.id);
        if (profile != config.front_landmarks.end()) {
            if (kind == config.effect_kinds.end() || kind->second < 0 || kind->second > 2 || slot.person) {
                fail("front_landmarks." + slot.id + ": expected a hooded car, SUV or van effect kind");
            }
            try {
                world_step.set_front_landmarks(i, profile->second, slot.body[9]);
            } catch (const std::invalid_argument& error) {
                fail("front_landmarks." + slot.id + ".longitudinal: " + error.what());
            }
        }
    }
    for (const auto& link : links) {
        const auto& spec = *link.spec;
        world_step.add_articulation(link.tractor, link.trailer, spec.tractor_hitch, spec.trailer_hitch,
            spec.trailer_axle, spec.cornering_stiffness, slots[link.tractor].kind == Slot::Stepped, spec.hitch_angle_limit,
            spec.self_contact, spec.spatial_external_contacts, spec.spatial_road_contacts);
    }
    if (!config.guardrail_runs.empty()) {
        std::map<std::string, std::size_t> rail_slots;
        for (std::size_t i = 0; i < slots.size(); ++i) {
            if (slots[i].kind == Slot::Object && objects[slots[i].index].guardrail_origin && !objects[slots[i].index].guardrail_released) {
                rail_slots.emplace(slots[i].id, i);
            }
        }
        for (const auto& run : config.guardrail_runs) {
            std::optional<std::size_t> previous;
            PlaneVector along{};
            PlaneVector across{};
            double travel_direction = 0;
            std::vector<PhysicsWorld::GuardrailMount> mounts;
            const auto flush = [&] {
                if (!mounts.empty()) {
                    world_step.set_guardrail_dynamics(std::move(mounts), across, *run.dynamics,
                        run.dynamics->released_lane_road ? world.scenario_->wheel_road_surface : nullptr);
                    mounts.clear();
                }
            };
            for (const auto& id : run.sections) {
                const auto at = rail_slots.find(id);
                if (at == rail_slots.end()) {
                    flush();
                    previous.reset();
                    continue;
                }
                const auto& section = objects[slots[at->second].index];
                if (!previous) {
                    along = {std::cos(section.yaw_rad), std::sin(section.yaw_rad)};
                    travel_direction = 0;
                } else {
                    const auto& prior = objects[slots[*previous].index];
                    const auto& start = *prior.guardrail_origin;
                    const auto& end = *section.guardrail_origin;
                    const double x = end[0] - start[0], y = end[1] - start[1];
                    const double station = x * along.x + y * along.y;
                    const double lateral = -x * along.y + y * along.x;
                    const double angular_gap = std::abs(along.x * std::sin(section.yaw_rad) -
                        along.y * std::cos(section.yaw_rad)) * section.length_m / 2;
                    constexpr double join_tolerance = 0.05;
                    if (std::abs(std::abs(station) - (prior.length_m + section.length_m) / 2) > join_tolerance ||
                        std::abs(lateral) + angular_gap > join_tolerance || std::abs(end[2] - start[2]) > join_tolerance ||
                        station * travel_direction < 0 || (run.continuous_profile && std::abs(station) < 1e-6)) {
                        fail("guardrail_runs: expected consecutive sections on a straight, level run: " + prior.id + ", " + section.id);
                    }
                    travel_direction = std::copysign(1.0, station);
                    const PlaneVector run_along{travel_direction * along.x, travel_direction * along.y};
                    const auto ids = std::minmax(prior.id, section.id);
                    if (!state.failed_guardrail_joints.count({ids.first, ids.second})) {
                        world_step.link_guardrail_sections(*previous, at->second, run.joint_stiffness, run.joint_failure_force,
                            run.continuous_profile ? std::optional{run_along} : std::nullopt);
                    } else flush();
                }
                if (run.dynamics) {
                    if (const auto depth = run.dynamics->panel_depth;
                        depth && (*depth > section.height_m || section.height_m - *depth == section.height_m)) {
                        fail("guardrail_runs.dynamics.panel_depth_m: must fit within the installed section height: " + id);
                    }
                    const double mass = section.length_m * run.dynamics->mass_per_length;
                    if (!(mass > 0 && std::isfinite(mass) && std::isfinite(1 / mass))) {
                        fail("guardrail_runs.dynamics: section mass must be positive and finite: " + id);
                    }
                    if (run.dynamics->release_isolated_sections || run.dynamics->release_connected_spans) {
                        const double inertia = mass * (section.length_m * section.length_m + section.width_m * section.width_m) / 12;
                        if (!(inertia > 0 && std::isfinite(inertia) && std::isfinite(1 / inertia))) {
                            fail("guardrail_runs.dynamics: released section yaw inertia must be positive and finite: " + id);
                        }
                    }
                    if (mounts.empty()) across = {-along.y, along.x};
                    const auto& origin = *section.guardrail_origin;
                    const auto offset = section.guardrail_plastic_offset.value_or(PlaneVector{});
                    mounts.push_back({at->second, {origin[0], origin[1]}, offset.x * across.x + offset.y * across.y,
                        section.moving, section.guardrail_post_failed, section.guardrail_next_joint_plastic.value_or(GuardrailJointPlasticState{})});
                    slots[at->second].body[5] = section.velocity_mps[0];
                    slots[at->second].body[6] = section.velocity_mps[1];
                }
                previous = at->second;
            }
            flush();
        }
    }
    std::vector<double> bodies(slots.size() * physics_body_stride), tyres(slots.size() * vehicle_input_stride, 0.0);
    for (std::size_t i = 0; i < slots.size(); ++i) {
        const auto& slot = slots[i];
        std::copy(slot.body.begin(), slot.body.end(), bodies.begin() + i * physics_body_stride);
        if (slot.vehicle) {
            world_step.set_damage(i, slot.damage.data(), slot.damage.size());
            double* row = tyres.data() + i * vehicle_input_stride;
            std::size_t at = 0;
            row[at++] = 1;
            auto spec = *slot.spec;
            if (config.articulations.count(slot.id)) {
                spec[kSpecMass] = slot.damage[2];
                spec[kSpecInertia] = slot.damage[3];
            } else if (const auto geometry = config.guardrail_vehicle_geometry.find(slot.id);
                geometry != config.guardrail_vehicle_geometry.end()) {
                if (geometry->second.axle_suspension || geometry->second.wheel_assembly) spec[kSpecMass] = slot.mass;
                if (geometry->second.wheel_assembly) spec[kSpecInertia] = slot.damage[3];
            }
            for (const double value : spec) row[at++] = value;
            const auto known = state.dynamics.find(slot.id);
            for (std::size_t j = 0; j < 9; ++j) row[at++] = known == state.dynamics.end() ? 0.0 : known->second[j];
            for (const double value : {config.mu_peak, config.mu_slide, 0.0, 0.0, 0.0, 0.0}) row[at++] = value;  // road, grade, wind, ABS off
            for (const double value : {0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0}) row[at++] = value;  // control: none; disabled
            row[at++] = std::numeric_limits<double>::quiet_NaN();                                // no steering fault
            for (int corner = 0; corner < 4; ++corner) for (const double value : {0.0, 1.0, 0.0, 0.0}) row[at++] = value;
        } else if (slot.person) {
            const std::array<double, physics_damage_input> person{0, 1};
            world_step.set_damage(i, person.data(), person.size());
        }
    }
    world_step.sync(bodies.data());
    if (!config.guardrail_runs.empty()) {
        std::map<std::string, std::size_t> released_slots;
        for (std::size_t i = 0; i < slots.size(); ++i) {
            if (slots[i].kind != Slot::Object) continue;
            const auto& object = objects[slots[i].index];
            if (object.guardrail_roll) {
                world_step.restore_released_guardrail_roll(i, *object.guardrail_roll);
                if (!object.guardrail_span_id.empty()) released_slots.emplace(slots[i].id, i);
            } else if (!object.guardrail_span_id.empty()) {
                released_slots.emplace(slots[i].id, i);
            } else if (object.guardrail_released && object.guardrail_profile) {
                world_step.restore_released_guardrail_profile(i, *object.guardrail_profile);
            }
        }
        for (const auto& run : config.guardrail_runs) {
            if (released_slots.empty() || !run.dynamics || !run.dynamics->release_connected_spans) continue;
            std::vector<std::size_t> members;
            std::vector<GuardrailProfile> profiles;
            std::string span;
            const auto flush = [&] {
                if (members.empty()) return;
                const auto& saved = objects[slots[members.front()].index].guardrail_span_roll;
                if (saved) {
                    world_step.restore_released_guardrail_span_roll(members, *saved);
                } else {
                    profiles.front().joined[0] = false;
                    profiles.back().joined[1] = false;
                    world_step.restore_released_guardrail_span(members, std::move(profiles), run.dynamics->released_bending);
                }
                profiles.clear();
                members.clear();
            };
            for (const auto& id : run.sections) {
                const auto slot = released_slots.find(id);
                if (slot == released_slots.end()) {
                    flush();
                    continue;
                }
                const auto& object = objects[slots[slot->second].index];
                const auto& profile = *object.guardrail_profile;
                if (!members.empty() && (object.guardrail_span_id != span || !profiles.back().joined[1] || !profile.joined[0])) flush();
                span = object.guardrail_span_id;
                members.push_back(slot->second);
                profiles.push_back(profile);
            }
            flush();
        }
    }
    std::map<std::size_t, ArticulationRoadPlane> road_planes;
    std::map<std::size_t, ArticulationRoadStrip> road_strips;
    for (const auto& link : links) {
        if (!link.spec->trailer_roll) continue;
        const auto& slot = slots[link.tractor];
        const auto previous = state.articulated.find(slot.id);
        std::optional<ArticulationRoadPlane> plane;
        std::optional<ArticulationRoadStrip> strip;
        if (link.spec->lane_grade_contacts) {
            const auto& row = slot.body;
            const auto* location = slot.kind == Slot::Stepped ? &stepped[slot.index].start->location : nullptr;
            const auto sample = lane_road_sample(*world.scenario_, {row[1], row[2], row[3]}, location, link.spec->lane_crossfall_contacts);
            if (sample) {
                plane = sample->plane;
                if (link.spec->lane_profile_contacts) strip = lane_road_strip(*sample, link.spec->trailer_road_pitch, link.spec->lane_step_contacts);
                if (!strip && link.spec->trailer_road_pitch) {
                    const auto& [x, y, z] = plane->origin;
                    // Preserve the selected local plane if a surveyed run cannot supply both end stations.
                    strip = ArticulationRoadStrip{{x, y}, {1, 0}, plane->gradient.y, plane->from_boundaries,
                        {{0, z}, {1, z + plane->gradient.x}}};
                }
            } else if (previous != state.articulated.end()) {
                plane = previous->second.road_plane;
                strip = previous->second.road_strip;
            }
        }
        if (!strip && link.spec->trailer_tandem && link.spec->trailer_tandem->dynamics) {
            const auto& row = slot.body;
            const auto reference = plane.value_or(ArticulationRoadPlane{{row[1], row[2], row[3]}});
            const auto [x, y, z] = reference.origin;
            plane = reference;
            strip = ArticulationRoadStrip{{x, y}, {1, 0}, reference.gradient.y, reference.from_boundaries,
                {{0, z}, {1, z + reference.gradient.x}}};
        }
        const auto roll = previous != state.articulated.end() ? previous->second.trailer.roll : std::nullopt;
        world_step.set_trailer_roll(link.trailer, *link.spec->trailer_roll, trailer_axle_load(*link.spec), roll.value_or(TrailerRollState{}));
        if (link.spec->trailer_tandem_tyres) world_step.set_trailer_tandem_tyres(link.trailer, *link.spec->trailer_tandem_tyres);
        if (link.spec->vertical_hitch) {
            const auto suspension = previous != state.articulated.end() ? previous->second.tractor.suspension : std::nullopt;
            auto initial = suspension.value_or(TractorSuspensionState{});
            if (plane && !suspension) {
                const double yaw = slot.body[4];
                initial.pitch = std::atan(plane->gradient.x * std::cos(yaw) + plane->gradient.y * std::sin(yaw));
            }
            world_step.set_vertical_hitch(link.tractor, *link.spec->vertical_hitch, initial);
        }
        if (plane) {
            if (strip) {
                const auto& vehicle = spec_for(slot.type);
                world_step.set_articulation_road_strip(link.tractor, *strip, vehicle[kSpecA], vehicle[kSpecB],
                    link.spec->trailer_road_pitch, link.spec->trailer_tandem,
                    previous != state.articulated.end() ? previous->second.trailer.road_pitch : std::nullopt,
                    previous != state.articulated.end() ? previous->second.trailer.tandem_axles : std::nullopt);
                road_strips.emplace(link.tractor, std::move(*strip));
            } else {
                world_step.set_articulation_road_plane(link.tractor, *plane);
            }
            road_planes.emplace(link.tractor, *plane);
        }
    }
    for (std::size_t i = 0; !config.front_planforms.empty() && i < primary_slots; ++i) {
        const auto& slot = slots[i];
        if (const auto* profile = config.front_planform(slot.id, slot.type, slot.body[9], slot.body[10], slot.body[11])) {
            world_step.set_front_planform(i, profile->base, profile->bands, profile->spatial_hull);
        }
    }
    for (std::size_t i = 0; i < slots.size(); ++i) {
        if (slots[i].kind != Slot::Object) continue;
        const auto& pole = objects[slots[i].index];
        if (pole.pole_fall) world_step.restore_pole_fall(i, *pole.pole_fall);
        else if (pole.anchored_pole) world_step.restore_anchored_pole(i, *pole.anchored_pole);
    }
    for (std::size_t i = 0; i < slots.size(); ++i) {
        if (slots[i].kind == Slot::Actor && actors[slots[i].index].permanent_crush.applied()) {
            world_step.set_permanent_crush(i, actors[slots[i].index].permanent_crush);
        }
    }
    world_step.sync_vehicles(tyres.data());
    for (std::size_t i = 0; i < slots.size(); ++i) {
        const auto& slot = slots[i];
        if (slot.kind != Slot::Actor) continue;
        const auto& actor = actors[slot.index];
        if (actor.suspension_heave) world_step.restore_guardrail_heave(i, *actor.suspension_heave);
        if (actor.guardrail_wheels.detached || actor.guardrail_wheels.unsprung || actor.guardrail_wheels.spin) {
            world_step.restore_guardrail_wheels(i, actor.guardrail_wheels);
        }
    }
    for (const auto& link : links) {
        if (link.spec->hitch_yaw_cushion) world_step.set_hitch_yaw_cushion(link.tractor, *link.spec->hitch_yaw_cushion);
        if (link.spec->tractor_static_axle_loads) {
            world_step.set_vehicle_static_axle_loads(link.tractor, link.spec->tractor_static_axle_loads);
        }
        if (link.spec->tractor_drive_tandem || link.spec->roll_hitch) {
            const auto previous = state.articulated.find(slots[link.tractor].id);
            const auto* saved = previous == state.articulated.end() ? nullptr : &previous->second.tractor;
            if (link.spec->tractor_drive_tandem) world_step.set_vehicle_drive_tandem(link.tractor, *link.spec->tractor_drive_tandem,
                saved ? saved->drive_axles : std::nullopt);
            if (link.spec->roll_hitch) world_step.set_roll_hitch(link.tractor, *link.spec->roll_hitch,
                saved ? saved->tractor_roll : std::nullopt);
        }
    }
    const double config_rows[] = {1, 0, 0, 0, 0, 0};  // damage on, deform off, detach off, time 0, origin 0
    world_step.begin_step(hooks.restitution, hooks.friction, true, nullptr, 0, config_rows, static_cast<double>(origin_ns) * 1e-9);
    const auto& rows = world_step.step_world(dt, dt / hooks.substeps, true, config.wreck_planar_speed, config.wreck_brake_fraction);

    // Register loose wheel slots before converting contact rows, including contacts in the remainder of this tick.
    std::vector<double> solved(world_step.size() * physics_body_stride), output(world_step.size() * vehicle_output_stride, 0.0);
    world_step.read(solved.data());
    world_step.read_vehicles(output.data());
    static constexpr const char* wheel_parts[]{"front_left_wheel", "front_right_wheel", "rear_left_wheel", "rear_right_wheel"};
    for (std::size_t at = kHeader; at + physics_contact_stride <= rows.size(); at += physics_contact_stride) {
        const double* row = rows.data() + at;
        if (row[0] != 3) continue;
        const auto source = static_cast<std::size_t>(row[1]);
        const auto wheel = static_cast<std::size_t>(row[2]);
        if (wheel != slots.size()) throw std::logic_error("crash_physics: unexpected detached wheel slot");
        const auto part = static_cast<unsigned>(row[4]);
        const double* now = solved.data() + wheel * physics_body_stride;
        const auto& native_id = world_step.body_id(wheel);
        World::PhysicsObject object;
        object.id.assign(native_id.begin(), native_id.end());
        object.kind = "detached_component";
        object.loose_wheel = true;
        object.ignores_wheel_source = now[15] >= 0;
        object.source_agent_id = slots[source].id;
        object.source_component_id = wheel_parts[part];
        object.position_m = {row[6], row[7], row[8]};
        object.velocity_mps = {row[9], row[10], row[12] != 0 ? row[11] : 0.0};
        object.yaw_rad = wrap_angle(now[4]);
        object.length_m = now[9];
        object.width_m = now[10];
        object.height_m = now[11];
        object.has_mass = true;
        object.mass_kg = row[5];
        object.inertia_kg_m2 = 1 / now[13];
        object.moving = true;
        world.project_box(object.position_m, object.yaw_rad, object.length_m, object.width_m, object.height_m,
            object.occupied, object.blocked_lane_ids);

        WorldEvent event;
        event.type = "physics_object_spawned";
        event.agent_id = object.source_agent_id;
        event.object_id = object.id;
        event.kind = object.kind;
        event.source = "guardrail_post";
        event.physics_state = "moving";
        event.has_position = event.has_velocity = true;
        event.position_m = object.position_m;
        event.velocity_mps = object.velocity_mps;
        event.blocked_lane_ids = object.blocked_lane_ids;
        event.wheel_assembly_release = WorldEvent::WheelAssemblyRelease{
            origin_ns + static_cast<int64_t>(std::llround(row[3] * 1e9)), object.source_component_id, object.mass_kg};
        if (row[12] != 0) {
            event.wheel_assembly_release->center = Vec3{row[13], row[14], row[15]};
            event.wheel_assembly_release->angular_velocity = Vec3{row[16], row[17], row[18]};
        }
        events.push_back(std::move(event));
        slots.push_back(Slot{Slot::Object, objects.size(), object.id, "object"});
        objects.push_back(std::move(object));
    }

    // 3. Contact rows become the traffic world's contact events; the ledger accumulates the PhysicsWorld accounting.
    std::map<std::size_t, double> closing;  // articulated-v1: the fastest planar contact of each slot this step
    for (std::size_t at = kHeader; config.articulated_bodies && at + physics_contact_stride <= rows.size(); at += physics_contact_stride) {
        const double* row = rows.data() + at;
        if (row[0] != 0) continue;
        for (const std::size_t side : {1, 2}) {
            auto& fastest = closing[static_cast<std::size_t>(row[side])];
            fastest = std::max(fastest, row[12]);
        }
    }
    // A vehicle taken from traffic on a meeting may get no contact from the solver (parting by then, or below its resting speed). Its
    // rider is still to be accounted for: the rider bodies go by the meeting's closing speed (world.h meetings_).
    for (std::size_t i = 0; config.articulated_bodies && i < slots.size(); ++i) {
        const auto met = world.meetings_.find(slots[i].id);
        if (met == world.meetings_.end() || met->second.contact_time_ns < origin_ns) continue;
        auto& fastest = closing[i];
        fastest = std::max(fastest, met->second.closing_speed_mps);
    }
    const auto active_campbell = world_step.active_campbell_bodies();
    std::set<std::size_t> touched(active_campbell.begin(), active_campbell.end());
    for (std::size_t at = kHeader; at + physics_contact_stride <= rows.size(); at += physics_contact_stride) {
        const double* row = rows.data() + at;
        const int mode = static_cast<int>(row[0]);
        if (mode == physics_guardrail_contact_start_row) {
            WorldEvent start;
            start.type = "guardrail_contact_start";
            start.agent_id = slots[static_cast<std::size_t>(row[1])].id;
            start.object_id = slots[static_cast<std::size_t>(row[2])].id;
            start.contact_time_ns = origin_ns + static_cast<int64_t>(std::llround(row[3] * 1e9));
            start.position_m = Vec3{row[4], row[5], row[6]};
            start.has_position = true;
            start.closing_speed_mps = row[7];
            start.relative_speed_mps = row[8];
            events.push_back(std::move(start));
            continue;
        }
        if (mode == 6) state.sustained_loss_j += row[13];
        if (mode == 0 || mode == 1 || mode == 2 || mode == 6) {
            touched.insert(static_cast<std::size_t>(row[1]));
            touched.insert(static_cast<std::size_t>(row[2]));
        }
        const bool tread = (row[16] == physics_contact_released_guardrail_beam || row[16] == physics_contact_supported_guardrail_beam) &&
            row[18] > 0;
        if (mode != 0 && !(mode == 6 && tread)) continue;
        if (mode == 0) state.impact_loss_j += row[13];
        const bool self = row[16] == physics_contact_articulation_self;
        WorldEvent ev;
        ev.type = self ? "articulation_self_contact" : mode == 6 ? "guardrail_tread_load" : "contact";
        ev.is_contact = !self && mode == 0;
        ev.agent_ids = {slots[static_cast<std::size_t>(row[1])].id, slots[static_cast<std::size_t>(row[2])].id};
        if (self) ev.agent_id = ev.agent_ids[0];
        for (int side = 0; side < 2; ++side) {
            const auto& slot = slots[static_cast<std::size_t>(row[1 + side])];
            if (slot.kind == Slot::Trailer) ev.contact_parts[side] = "trailer";
            else if (slot.vehicle && config.articulations.count(slot.id)) ev.contact_parts[side] = "tractor";
        }
        ev.has_position = true;
        ev.position_m = Vec3{row[4], row[5], row[6]};
        const double length = std::hypot(row[7], row[8]);
        if (length > 0.0) {
            ev.has_normal_xy = true;
            ev.normal_xy = {row[7] / length, row[8] / length};
        }
        if ((self || row[16] == physics_contact_spatial_box || row[16] == physics_contact_fallen_pole ||
            row[16] == physics_contact_anchored_pole || row[16] == physics_contact_breakaway || row[16] == physics_contact_guardrail_post ||
            row[16] == physics_contact_released_guardrail_beam || row[16] == physics_contact_supported_guardrail_beam) && row[27] != 0) {
            ev.normal_xyz = Vec3{row[7], row[8], row[26]};
        }
        static const char* const kinds[] = {"object", "pedestrian", "rear_end", "head_on", "side"};
        ev.kind = self ? "cab_trailer" : kinds[static_cast<int>(row[15])];
        ev.contact_time_ns = origin_ns + static_cast<int64_t>(std::llround(row[3] * 1e9));
        ev.relative_speed_mps = row[14];
        ev.has_closing_speed = true;
        ev.closing_speed_mps = row[12];
        ev.has_normal_impulse = true;
        ev.normal_impulse_ns = row[10];
        ev.has_tangent_impulse = true;
        ev.tangent_impulse_ns = row[11];
        ev.has_dissipated_energy = true;
        ev.dissipated_energy_j = row[13];
        if (row[25] > 0) ev.breakaway_support_damage_j = row[25];
        if (self) {
            ev.source = "articulation";
            events.push_back(std::move(ev));
            continue;
        }
        if (row[16] == physics_contact_guardrail_post) {
            static constexpr const char* parts[]{wheel_parts[0], wheel_parts[1], wheel_parts[2], wheel_parts[3], "underbody", "loose_wheel"};
            ev.source = "guardrail_post";
            ev.contact_parts = {"post", parts[static_cast<unsigned>(row[17])]};
            if (row[19] > 0) ev.guardrail_post_contact = WorldEvent::GuardrailPostContact{row[19], row[20], row[21],
                row[22] > 0 ? std::optional{row[22]} : std::nullopt, row[23] > 0 ? std::optional{row[23]} : std::nullopt};
            if (row[18] != 0) {
                objects[slots[static_cast<std::size_t>(row[1])].index].guardrail_stump_failed = true;
                ev.contact_parts[0] = "stump";
                ev.breakaway_work_j = row[13];
            }
        } else if (row[16] == physics_contact_wheel_guardrail_beam) {
            ev.source = "guardrail_wheel_beam";
        } else if (row[16] == physics_contact_released_guardrail_beam || row[16] == physics_contact_supported_guardrail_beam) {
            static constexpr const char* parts[]{wheel_parts[0], wheel_parts[1], wheel_parts[2], wheel_parts[3], "underbody", "loose_wheel"};
            const bool supported = row[16] == physics_contact_supported_guardrail_beam;
            ev.source = supported ? "supported_guardrail_beam" : "released_guardrail_beam";
            ev.contact_parts = {"beam", supported && row[17] == 4 && row[26] < 0.5 ? "chassis" : parts[static_cast<unsigned>(row[17])]};
            if (tread) ev.tyre_contact = WorldEvent::TyreContact{row[18], row[19], row[20], row[21], row[22]};
        } else if (row[16] == physics_contact_fallen_pole || row[16] == physics_contact_anchored_pole) {
            ev.source = row[16] == physics_contact_fallen_pole ? "fallen_pole" : "anchored_pole";
            const auto& first = slots[static_cast<std::size_t>(row[1])];
            const auto& second = slots[static_cast<std::size_t>(row[2])];
            const bool anchored = row[16] == physics_contact_anchored_pole;
            const bool first_pole = first.kind == Slot::Object &&
                (anchored ? objects[first.index].anchored_pole.has_value() : config.breakaway_poles.count(first.id) != 0);
            ev.object_id = first_pole ? first.id : second.id;
            if (row[17] > 0) {
                ev.contact_pulse = WorldEvent::ContactPulse{row[17], row[18],
                    row[28] != 0 ? std::nullopt : std::optional{row[19]}};
                if (!anchored && row[23] != 0) ev.contact_pulse->last_load_time_ns = std::llround(row[20] * 1e9);
                if (!anchored) ev.contact_pulse->subsequent_pole_impact = row[24] != 0;
                if (!anchored && (row[21] > 0 || row[22] > 0)) {
                    ev.permanent_shortening_m = first_pole ? std::array{0.0, row[21] + row[22]} :
                        std::array{row[21] + row[22], 0.0};
                }
            }
        } else if (row[16] == physics_contact_spatial_box) {
            ev.source = "spatial_box";
        } else if (row[16] == physics_contact_breakaway) {
            ev.source = "breakaway_pole";
            if (ev.normal_xyz) {
                const auto& first = slots[static_cast<std::size_t>(row[1])];
                const auto& second = slots[static_cast<std::size_t>(row[2])];
                ev.object_id = first.kind == Slot::Object && config.breakaway_poles.count(first.id) ? first.id : second.id;
            }
            ev.breakaway_work_j = row[17];
            if (row[18] > 0) ev.breakaway_compression_s = row[18];
        } else if (row[16] == physics_contact_guardrail || row[16] == physics_contact_guardrail_interrupted) {
            ev.source = "guardrail_deflection";
            const bool interrupted = row[16] == physics_contact_guardrail_interrupted;
            const bool dynamic = row[26] != 0;
            const bool plastic = row[26] == 2;
            const auto termination = dynamic ? static_cast<GuardrailTermination>(static_cast<int>(row[23])) : GuardrailTermination::unspecified;
            ev.guardrail_deflection = WorldEvent::GuardrailDeflection{row[17], row[18], row[20],
                !interrupted && !plastic ? std::optional<double>{row[19]} : std::nullopt,
                dynamic ? 0 : row[23], static_cast<std::size_t>(row[24]), dynamic ? std::optional{row[27]} : std::nullopt,
                plastic ? std::optional{row[28]} : std::nullopt, interrupted,
                dynamic ? std::optional{row[21]} : std::nullopt, dynamic ? std::optional{row[22]} : std::nullopt,
                termination, termination == GuardrailTermination::unspecified ? 0 : row[19]};
        } else if (row[16] != 0.0) {
            const bool coupled = row[16] == physics_contact_coupled || row[16] == physics_contact_coupled_interrupted;
            ev.source = coupled ? "campbell_coupled" : "campbell";
            const bool interrupted = row[16] == 2.0 || row[16] == physics_contact_coupled_interrupted;
            ev.contact_pulse = WorldEvent::ContactPulse{row[17], row[18],
                interrupted ? std::nullopt : std::optional<double>{row[19]}};
            if (coupled && row[28] > 0) ev.contact_pulse->tangent_friction_work_j = row[28];
            if (row[27] != 0) ev.normal_xyz = Vec3{row[7], row[8], row[26]};
            if (row[21] > 0 || row[22] > 0) ev.permanent_shortening_m = std::array<double, 2>{row[21], row[22]};
        }
        double max_dv = 0.0;
        for (int side = 0; side < 2; ++side) {
            const double* d = row + 29 + side * 6;
            ExternalPhysicsContactDamage& out = ev.contact_damage[static_cast<std::size_t>(side)];
            if (d[0] == 0.0) continue;
            out.present = true;
            out.zone = kZones[static_cast<int>(d[0]) - 1];
            out.crush_m = d[1];
            out.energy_j = d[2];
            out.delta_v_mps = d[3];
            out.disabled = d[4] != 0.0;
            out.has_newly_disabled = true;
            out.newly_disabled = d[5] != 0.0;
            max_dv = std::max(max_dv, d[3]);
        }
        if (max_dv > 0.0) ev.severity = hooks.severity(max_dv);
        ev.has_contact_damage = true;
        events.push_back(std::move(ev));
    }
    for (const auto& impact : world_step.road_impacts()) {
        const auto& slot = slots[impact.body];
        WorldEvent ev;
        const bool sprung_chassis = config.guardrail_vehicle_geometry.count(slot.id) != 0;
        const bool loose_wheel = world_step.released_wheel(impact.body) != nullptr;
        ev.type = loose_wheel ? "wheel_ground_contact" : sprung_chassis ? "vehicle_ground_contact" : "articulation_ground_contact";
        if (loose_wheel) ev.object_id = slot.id;
        else ev.agent_id = slot.id;
        ev.contact_parts[1] = loose_wheel ? "loose_wheel" : sprung_chassis ? "chassis" : slot.kind == Slot::Trailer ? "trailer" : "tractor";
        ev.kind = impact.step_face ? loose_wheel ? "wheel_road_step" : "body_road_step" : "body_road";
        ev.source = impact.step_face ? "road_step_face" : "road_support";
        ev.has_position = true;
        ev.position_m = impact.point;
        ev.normal_xyz = impact.normal;
        ev.contact_time_ns = origin_ns + static_cast<int64_t>(std::llround(impact.time * 1e9));
        ev.relative_speed_mps = impact.relative;
        ev.has_closing_speed = ev.has_normal_impulse = ev.has_tangent_impulse = ev.has_dissipated_energy = true;
        ev.closing_speed_mps = impact.closing;
        ev.normal_impulse_ns = impact.normal_impulse;
        ev.tangent_impulse_ns = impact.tangent_impulse;
        ev.dissipated_energy_j = impact.energy;
        events.push_back(std::move(ev));
    }
    for (const auto& failure : world_step.guardrail_joint_failures()) {
        const std::array<std::string, 2> sections{slots[failure.sections[0]].id, slots[failure.sections[1]].id};
        const auto ids = std::minmax(sections[0], sections[1]);
        state.failed_guardrail_joints.emplace(ids.first, ids.second);
        WorldEvent event;
        event.type = "guardrail_joint_failed";
        if (failure.released_bend || failure.spatial_bend) event.source = "released_joint_bending";
        if (failure.axial) event.source = "supported_joint_tension";
        event.has_position = true;
        event.position_m = failure.position;
        event.guardrail_joint_failure = WorldEvent::GuardrailJointFailure{sections,
            origin_ns + static_cast<int64_t>(std::llround(failure.time * 1e9)), failure.force, failure.extension, failure.stored_energy,
            failure.released_bend, failure.fracture_work, failure.spatial_bend};
        events.push_back(std::move(event));
    }
    for (const auto& fold : world_step.guardrail_panel_folds()) {
        WorldEvent event;
        event.type = "guardrail_panel_folded";
        event.object_id = slots[fold.section].id;
        event.has_position = true;
        event.position_m = fold.at;
        event.guardrail_panel_fold = WorldEvent::GuardrailPanelFoldEvent{
            origin_ns + static_cast<int64_t>(std::llround(fold.time * 1e9)), fold.work, fold.fold};
        events.push_back(std::move(event));
    }
    for (const auto& crack : world_step.guardrail_post_cracks()) {
        const auto& slot = slots[crack.section];
        objects[slot.index].guardrail_post_cracks[static_cast<std::size_t>(crack.axis)] = true;
        WorldEvent event;
        event.type = "guardrail_post_cracked";
        event.object_id = slot.id;
        event.has_position = true;
        event.position_m = crack.position;
        event.guardrail_post_crack = WorldEvent::GuardrailPostCrack{
            origin_ns + static_cast<int64_t>(std::llround(crack.time * 1e9)), crack.axis, crack.force, crack.deflection};
        events.push_back(std::move(event));
    }
    for (const auto& failure : world_step.guardrail_post_failures()) {
        const auto& slot = slots[failure.section];
        auto& object = objects[slot.index];
        if (failure.connector) object.guardrail_post_connector_failed = true;
        else object.guardrail_post_failed = true;
        WorldEvent event;
        event.type = failure.connector ? "guardrail_post_connector_failed" : "guardrail_post_failed";
        event.object_id = slot.id;
        event.has_position = true;
        event.position_m = failure.position;
        event.guardrail_post_failure = WorldEvent::GuardrailPostFailure{
            origin_ns + static_cast<int64_t>(std::llround(failure.time * 1e9)), failure.force, failure.deflection, failure.stored_energy};
        events.push_back(std::move(event));
    }
    for (const auto& release : world_step.guardrail_releases()) {
        const auto& slot = slots[release.section];
        objects[slot.index].guardrail_plastic_offset = release.plastic_offset;
        if (release.span_root) continue;
        WorldEvent event;
        event.type = "guardrail_section_released";
        event.object_id = slot.id;
        event.has_position = event.has_velocity = true;
        event.position_m = release.position;
        event.velocity_mps = release.velocity;
        event.guardrail_release = WorldEvent::GuardrailRelease{
            origin_ns + static_cast<int64_t>(std::llround(release.time * 1e9)), release.support_energy};
        events.push_back(std::move(event));
    }
    for (const auto& release : world_step.guardrail_span_releases()) {
        WorldEvent event;
        event.type = "guardrail_span_released";
        event.object_id = slots[release.sections.front()].id;
        event.has_position = event.has_velocity = true;
        event.position_m = release.position;
        event.velocity_mps = release.velocity;
        auto& row = event.guardrail_release.emplace(WorldEvent::GuardrailRelease{
            origin_ns + static_cast<int64_t>(std::llround(release.time * 1e9)), release.support_energy, {},
            release.joint_capture_loss ? std::nullopt : std::optional{release.capture_loss}, release.joint_capture_loss});
        for (const auto section : release.sections) row.section_ids.push_back(slots[section].id);
        events.push_back(std::move(event));
    }

    // 4. The agents a contact touched become physics actors; the solved state overwrites the actors.
    bool moving_pole = false;
    bool moving_guardrail = false;
    bool moving_wheel = false;
    std::map<std::size_t, std::shared_ptr<const ReleasedGuardrailRoll>> span_roll_snapshots;
    for (std::size_t i = 0; i < slots.size(); ++i) {
        if (slots[i].kind != Slot::Object) continue;
        const double* now = solved.data() + i * physics_body_stride;
        auto& object = objects[slots[i].index];
        if (const auto remaining = world_step.breakaway_remaining_work(i)) object.pole_remaining_work_j = remaining;
        const bool released = now[14] == 0.0;  // Static
        const bool rail = object.guardrail_origin.has_value();
        if (!released && !rail) continue;
        const bool newly_released = released && !object.loose_wheel && !(rail ? object.guardrail_released : object.pole_released);
        const auto previous_position = object.position_m;
        const auto previous_yaw = object.yaw_rad;
        const bool previously_moving = object.moving;
        const auto old_profile = object.guardrail_profile;
        const auto previous_pole_box = object.pole_fall ? std::optional{object.pole_fall->footprint()} : std::nullopt;
        const auto previous_wheel_box = object.released_wheel ? std::optional{object.released_wheel->envelope()} : std::nullopt;
        if (rail) object.guardrail_released = released;
        else if (object.loose_wheel) object.ignores_wheel_source = now[15] >= 0;
        else object.pole_released = released;
        object.position_m = {now[1], now[2], now[3]};
        object.yaw_rad = wrap_angle(now[4]);
        object.velocity_mps = {now[5], now[6], 0};
        object.yaw_rate_rad_s = now[8];
        object.moving = now[5] != 0 || now[6] != 0 || now[8] != 0;
        const auto* pole = world_step.pole_fall(i);
        object.pole_released_contact = world_step.released_pole_contact(i);
        const auto* wheel = world_step.released_wheel(i);
        if (wheel) {
            object.released_wheel = *wheel;
            object.velocity_mps = wheel->motion.velocity();
            object.moving = wheel->motion.moving();
        }
        if (pole) {
            object.pole_fall = *pole;
            object.anchored_pole.reset();
            object.position_m = pole->base();
            object.velocity_mps = pole->velocity_at(object.position_m);
            object.yaw_rad = pole->yaw();
            object.pitch_rad = pole->pitch();
            object.moving = pole->moving();
        }
        if (const auto* span = world_step.released_guardrail_span_roll(i)) {
            const auto root = *world_step.released_guardrail_span_root(i);
            auto& saved = span_roll_snapshots[root];
            if (!saved) saved = std::make_shared<const ReleasedGuardrailRoll>(*span);
            object.guardrail_span_roll = saved;
            const auto axes = span->motion.axes_at();
            object.velocity_mps[2] = now[7];
            object.pitch_rad = std::atan2(axes[0][2], std::hypot(axes[0][0], axes[0][1]));
            object.roll_rad = std::atan2(axes[1][2], axes[2][2]);
            object.moving = span->motion.moving();
        } else if (const auto* spatial = world_step.released_guardrail_roll(i)) {
            object.guardrail_roll = *spatial;
            const auto center = spatial->motion.center();
            const auto bounds = spatial->envelope();
            const auto axes = spatial->motion.axes_at();
            object.position_m = {center[0], center[1], bounds.z};
            object.velocity_mps = spatial->motion.velocity();
            object.pitch_rad = std::atan2(axes[0][2], std::hypot(axes[0][0], axes[0][1]));
            object.roll_rad = std::atan2(axes[1][2], axes[2][2]);
            object.moving = spatial->motion.moving();
        }
        if (rail) {
            object.guardrail_post_peak_deflection = std::max(object.guardrail_post_peak_deflection, world_step.guardrail_post_peak_deflection(i));
            if (const auto direct = world_step.guardrail_post_direct_motion(i)) {
                object.guardrail_post_direct_motion = *direct;
                moving_guardrail |= direct->weak.velocity != 0 || direct->strong.velocity != 0;
            }
            if (const auto root = world_step.released_guardrail_span_root(i)) object.guardrail_span_id = slots[*root].id;
            if (!released) {
                const auto velocity = world_step.guardrail_velocity(i);
                object.moving = velocity.has_value();
                if (velocity) object.velocity_mps = {velocity->x, velocity->y, 0};
                object.guardrail_plastic_offset = world_step.guardrail_plastic_offset(i);
            } else if (newly_released) {
                object.has_mass = true;
                object.mass_kg = 1 / now[12];
                object.inertia_kg_m2 = 1 / now[13];
            }
            object.guardrail_next_joint_plastic = released ? std::nullopt : world_step.guardrail_next_joint_plastic(i);
            object.guardrail_next_joint_tension = released ? std::nullopt : world_step.guardrail_next_joint_tension(i);
            moving_guardrail |= object.moving;
            const auto* shape = world_step.guardrail_profile(i);
            if (!shape) object.guardrail_profile.reset();
            else if (!old_profile || !(*old_profile == *shape)) object.guardrail_profile = std::make_shared<const GuardrailProfile>(*shape);
        } else if (object.loose_wheel) {
            moving_wheel |= object.moving;
        } else {
            moving_pole |= object.moving;
        }
        if (!newly_released && !previously_moving && !object.moving &&
            object.position_m == previous_position && object.yaw_rad == previous_yaw && object.guardrail_profile == old_profile) continue;
        const auto bounds = wheel ? wheel->envelope() : pole ? pole->footprint() : object.guardrail_profile ?
            guardrail_envelope(*object.guardrail_profile, object.yaw_rad, object.height_m) :
            SweepBody{now[1], now[2], now[3], object.yaw_rad, 0, 0, 0, 0, object.length_m, object.width_m, object.height_m, false, nullptr, 0};
        const Vec3 occupancy_center{bounds.x, bounds.y, bounds.z};
        world.project_box(occupancy_center, bounds.yaw, bounds.length, bounds.width, bounds.height, object.occupied, object.blocked_lane_ids);
        WorldEvent motion;
        motion.type = "physics_object_motion";
        motion.object_id = object.id;
        motion.kind = object.kind;
        motion.physics_state = object.moving ? "moving" : "settled";
        motion.has_position = true;
        motion.position_m = object.position_m;
        motion.has_velocity = true;
        motion.velocity_mps = object.velocity_mps;
        motion.blocked_lane_ids = object.blocked_lane_ids;
        if (wheel || pole || old_profile || object.guardrail_profile) {
            const auto fallback = SweepBody{previous_position[0], previous_position[1], previous_position[2],
                previous_yaw, 0, 0, 0, 0, object.length_m, object.width_m, object.height_m, false, nullptr, 0};
            const auto start = old_profile ? guardrail_envelope(*old_profile, previous_yaw, object.height_m) :
                previous_wheel_box.value_or(previous_pole_box.value_or(fallback));
            motion.swept_blocked_lane_ids = world.project_swept_lanes({start.x, start.y, start.z}, start.yaw, occupancy_center,
                bounds.yaw, std::max(start.length, bounds.length), std::max(start.width, bounds.width), std::max(start.height, bounds.height));
        } else {
            motion.swept_blocked_lane_ids = world.project_swept_lanes(previous_position, previous_yaw,
                object.position_m, object.yaw_rad, object.length_m, object.width_m, object.height_m);
        }
        events.push_back(std::move(motion));
    }
    std::vector<std::size_t> actor_of(slots.size(), std::numeric_limits<std::size_t>::max());
    for (const auto& link : links) {
        if (touched.count(link.trailer)) touched.insert(link.tractor);
        if (world_step.road_load(link.tractor) || world_step.road_load(link.trailer)) touched.insert(link.tractor);
        if (link.spec->trailer_roll && link.spec->trailer_roll->center_of_mass_height &&
            world_step.trailer_roll_state(link.trailer)->phase == TrailerRollPhase::grounded) touched.insert(link.tractor);
    }
    for (std::size_t i = 0; i < slots.size(); ++i) {
        if (slots[i].kind == Slot::Actor) actor_of[i] = slots[i].index;
        else if (slots[i].kind == Slot::Stepped && touched.count(i)) actor_of[i] = promote(slots[i].index);
    }
    std::map<std::string, ArticulatedVehicle> solved_articulations;
    bool moving_articulation = false;
    for (const auto& link : links) {
        const auto plane = road_planes.find(link.tractor);
        const bool mapped_grade = plane != road_planes.end();
        const auto body_at = [&](std::size_t index) {
            const double* row = solved.data() + index * physics_body_stride;
            return ArticulatedBody{{row[1], row[2], row[3]}, {row[5], row[6], mapped_grade ? row[7] : 0}, wrap_angle(row[4]), row[8], row[9], row[10], row[11]};
        };
        auto tractor = body_at(link.tractor);
        if (link.spec->tractor_static_axle_loads) tractor.axle_loads = world_step.vehicle_axle_loads(link.tractor);
        if (link.spec->tractor_drive_tandem) tractor.drive_axles = world_step.vehicle_drive_axles(link.tractor);
        if (link.spec->roll_hitch) tractor.tractor_roll = world_step.tractor_roll_state(link.tractor);
        auto trailer = body_at(link.trailer);
        trailer.roll = world_step.trailer_roll_state(link.trailer);
        trailer.road_pitch = world_step.trailer_pitch_state(link.trailer);
        trailer.tandem_axles = world_step.trailer_tandem_state(link.trailer);
        tractor.suspension = world_step.tractor_suspension_state(link.tractor);
        tractor.road_load = world_step.road_load(link.tractor);
        trailer.road_load = world_step.road_load(link.trailer);
        for (const auto* body : {&tractor, &trailer}) {
            if (!body->road_load) continue;
            const auto& load = *body->road_load;
            state.impact_loss_j += load.impact_energy;
            state.sustained_loss_j += load.energy - load.impact_energy;
        }
        auto hitch = world_step.articulation_hitch(link.tractor);
        const auto actor = actor_of[link.tractor];
        bool moving_suspension = false;
        if (actor != std::numeric_limits<std::size_t>::max()) {
            auto& pa = actors[actor];
            pa.profile.length_m = tractor.length;
            pa.mass_kg = link.spec->tractor_mass;
            pa.inertia_kg_m2 = link.spec->tractor_inertia;
            const auto moving = [](const ArticulatedBody& body) {
                return std::hypot(body.velocity[0], body.velocity[1]) > kRestSpeedMps || std::abs(body.yaw_rate) > kRestYawRateRadS ||
                    (body.road_pitch && body.road_pitch->inverse_inertia &&
                        (std::abs(body.velocity[2]) > 1e-4 || std::abs(body.road_pitch->rate) > 1e-4)) ||
                    (body.roll && ((body.roll->phase != TrailerRollPhase::grounded && std::abs(body.roll->angle - body.roll->road_bank) > 0.0001) ||
                        std::abs(body.roll->rate) > 0.0001));
            };
            if (tractor.suspension) {
                const auto& s = *tractor.suspension;
                const auto& v = *link.spec->vertical_hitch;
                const double force = *hitch->vertical_force;
                const double heave_residual = force - v.heave_stiffness * s.heave - v.heave_damping * s.heave_rate;
                const double arm = link.spec->tractor_hitch * (v.collision_floor ? std::cos(s.pitch) : 1);
                const double pitch_residual = arm * force - v.pitch_stiffness * (s.pitch - world_step.tractor_road_pitch(link.tractor)) - v.pitch_damping * s.pitch_rate;
                moving_suspension = std::abs(s.heave_rate) > 1e-4 || std::abs(s.pitch_rate) > 1e-4 ||
                    (!tractor.road_load && (std::abs(heave_residual) > 1e-3 * link.spec->tractor_mass ||
                        std::abs(pitch_residual) > 1e-3 * v.pitch_inertia));
            }
            if (trailer.road_pitch && trailer.road_pitch->inverse_inertia && !trailer.road_load) {
                const auto& pitch = *trailer.road_pitch;
                const auto& roll = *trailer.roll;
                const double nominal = trailer_axle_load(*link.spec);
                const double pin_force = link.spec->trailer_mass * 9.81 - nominal - *hitch->vertical_force;
                const auto pin = pitch.point(roll, {link.spec->trailer_hitch, roll.axis_offset[0], roll.axis_height + roll.axis_offset[1]});
                const double sprung_mass = pitch.sprung_inverse_mass ? 1 / pitch.sprung_inverse_mass : link.spec->trailer_mass;
                double heave_force = pin_force - sprung_mass * 9.81, pitch_moment = (pin[0] - pitch.axle) * pin_force;
                const auto pivot = roll.phase == TrailerRollPhase::suspension ? std::array{0.0, 0.0} : roll.contact_pivot();
                for (const auto& axle : *trailer.tandem_axles) {
                    const double load = axle.wheelset ? axle.wheelset->suspension_force : nominal * axle.load_fraction;
                    const auto offset = axle.wheelset ? roll.axle_offset : pivot;
                    heave_force += load;
                    pitch_moment += (pitch.point(roll, {axle.station, offset[0], offset[1]})[0] - pitch.axle) * load;
                }
                moving_suspension = moving_suspension || std::abs(heave_force) > 1e-3 * sprung_mass ||
                    std::abs(pitch_moment) * pitch.inverse_inertia > 1e-3;
            }
            if (trailer.tandem_axles) for (const auto& axle : *trailer.tandem_axles) {
                if (!axle.wheelset) continue;
                const double mass = link.spec->trailer_tandem->dynamics->unsprung->mass_per_axle;
                const double acceleration = (axle.wheelset->loads[0] + axle.wheelset->loads[1] - axle.wheelset->suspension_force) / mass - 9.81;
                moving_suspension = moving_suspension || std::abs(axle.wheelset->rate) > 1e-4 || std::abs(acceleration) > 1e-3;
            }
            if (tractor.tractor_roll && hitch && hitch->roll_moment) {
                const auto& roll = *tractor.tractor_roll;
                const auto& rig = spec_for(slots[link.tractor].type);
                const double moment = *hitch->roll_moment - rig[kSpecRollStiffness] * roll.deflection - rig[kSpecRollDamping] * roll.rate;
                moving_suspension = moving_suspension || std::abs(roll.rate) > 1e-4 || std::abs(moment) / rig[kSpecRollInertia] > 1e-3;
            }
            if (moving(tractor) || moving(trailer) || moving_suspension) moving_articulation = pa.moving = true;
            else {
                tractor.velocity = trailer.velocity = {};
                tractor.yaw_rate = trailer.yaw_rate = 0;
                if (hitch) {
                    const double tractor_z = tractor.suspension ? hitch->tractor_velocity[2] : 0;
                    const double trailer_z = tractor.suspension ? hitch->trailer_velocity[2] : 0;
                    hitch->tractor_velocity = {0, 0, tractor_z};
                    hitch->trailer_velocity = {0, 0, trailer_z};
                }
            }
        }
        std::optional<ArticulationRoadPlane> surface = mapped_grade ? std::optional{plane->second} : std::nullopt;
        std::optional<ArticulationRoadStrip> profile;
        if (const auto strip = road_strips.find(link.tractor); strip != road_strips.end()) {
            surface = strip->second.plane_at(tractor.position[0], tractor.position[1]);
            profile = std::move(strip->second);
        }
        solved_articulations.emplace(slots[link.tractor].id,
            ArticulatedVehicle{tractor, trailer, world_step.articulation_stop_state(link.tractor), hitch, moving_suspension, surface, std::move(profile)});
    }
    state.articulated = std::move(solved_articulations);
    std::vector<double> changes = world_step.damage_changes();
    for (std::size_t i = 0; i < slots.size(); ++i) {
        if (actor_of[i] == std::numeric_limits<std::size_t>::max() || !slots[i].vehicle) continue;
        auto& pa = actors[actor_of[i]];
        if (!pa.internal_physics) continue;
        const double* now = solved.data() + i * physics_body_stride + 1;  // x y z yaw vx vy vz r
        if (const auto& crush = world_step.permanent_crush(i); config.permanent_campbell_crush || crush.applied()) {
            pa.permanent_crush = crush;
            if (pa.permanent_crush.applied()) {
                const auto envelope = pa.permanent_crush.envelope(now[9]);
                pa.body_bounds = std::array<Vec3, 2>{
                    Vec3{-now[8] / 2 + envelope.rear, -now[9] / 2, 0},
                    Vec3{now[8] / 2 - envelope.front, now[9] / 2, now[10]},
                };
            }
        }
        pa.position_m = Vec3{now[0], now[1], now[2]};
        pa.yaw_rad = wrap_angle(now[3]);
        double vx = now[4], vy = now[5], rate = now[7];
        const auto wheels = world_step.guardrail_wheels(i);
        if (wheels && wheels->detached) {
            const auto shell = world_step.guardrail_vehicle_shell(i);
            pa.position_m = {shell.x, shell.y, shell.z};
            vx = shell.vx;
            vy = shell.vy;
            pa.mass_kg = 1 / now[11];
            pa.inertia_kg_m2 = 1 / now[12];
            const unsigned released = wheels->detached & ~pa.guardrail_wheels.detached;
            pa.guardrail_wheels = *wheels;
            for (unsigned part = 0; part < 4; ++part) {
                if (released & (1u << part)) pa.failed_components.emplace_back(wheel_parts[part]);
            }
        }
        if (wheels && wheels->unsprung) pa.guardrail_wheels.unsprung = wheels->unsprung;
        if (wheels && wheels->road_support) pa.guardrail_wheels.road_support = wheels->road_support;
        if (wheels && wheels->spin) pa.guardrail_wheels.spin = wheels->spin;
        const auto articulated = state.articulated.find(pa.id);
        if (articulated != state.articulated.end()) {
            vx = articulated->second.tractor.velocity[0];
            vy = articulated->second.tractor.velocity[1];
            rate = articulated->second.tractor.yaw_rate;
        } else if (std::hypot(vx, vy) <= kRestSpeedMps && std::abs(rate) <= kRestYawRateRadS &&
            std::find(active_campbell.begin(), active_campbell.end(), i) == active_campbell.end()) vx = vy = rate = 0.0;
        pa.velocity_mps = Vec3{vx, vy, 0.0};
        pa.yaw_rate_rad_s = rate;
        if (vx != 0.0 || vy != 0.0 || rate != 0.0) pa.moving = true;
        const double* tyre = output.data() + i * vehicle_output_stride;
        if (config.articulated_bodies) pa.tyre_skid = tyre[0] != 0 ? tyre[15] : 0;  // vehicle.cpp result: skid intensity 0..1
        if (tyre[0] != 0.0) std::copy(tyre + 1, tyre + 10, state.dynamics[slots[i].id].begin());
        const auto geometry = config.guardrail_vehicle_geometry.find(pa.id);
        if (tyre[0] != 0 && geometry != config.guardrail_vehicle_geometry.end() && geometry->second.chassis_follow_suspension) {
            pa.pitch_rad = -tyre[4];
            pa.roll_rad = tyre[6];
            pa.suspension_heave = world_step.guardrail_heave(i);
            pa.suspension_geometry = world_step.guardrail_suspension_geometry(i);
        }
    }
    for (std::size_t at = 0; at < changes.size();) {
        const std::size_t body = static_cast<std::size_t>(changes[at]);
        const double* d = changes.data() + at + 1;  // mass inertia disabled dv peak impacts detached bent version geometry parts
        const double* crush = d + 11 + 4;
        const double* energy = crush + 4;
        const double* width_energy = energy + 4;
        if (d[9] != 0.0 || d[10] != 0.0) throw std::logic_error("crash_physics: unexpected geometry or part change");
        at += 1 + 11 + 16;
        for (int face = 0; face < 4; ++face) at += 1 + static_cast<std::size_t>(changes[at]) * 3;
        if (actor_of[body] == std::numeric_limits<std::size_t>::max()) continue;
        auto& pa = actors[actor_of[body]];
        auto& g = pa.damage;
        double* const crush_field[] = {&g.crush_front, &g.crush_rear, &g.crush_left, &g.crush_right};
        double* const energy_field[] = {&g.energy_front, &g.energy_rear, &g.energy_left, &g.energy_right};
        double* const width_field[] = {&g.width_energy_front, &g.width_energy_rear, &g.width_energy_left, &g.width_energy_right};
        double* const share_field[] = {&g.front, &g.rear, &g.left, &g.right};
        for (int zone = 0; zone < 4; ++zone) {
            *crush_field[zone] = crush[zone];
            *energy_field[zone] = energy[zone];
            *width_field[zone] = width_energy[zone];
            *share_field[zone] = std::min(1.0, crush[zone] / hooks.stiffness(pa.type, zone)[2]);
        }
        g.max_delta_v_mps = d[4];
        g.impacts = static_cast<int64_t>(d[5]);
        g.severity = hooks.severity(g.max_delta_v_mps);
        g.disabled = g.disabled || d[2] != 0.0;
    }

    // 5. Ragdolls and riders (Task 5b): the persistent world's rows become the stream rows and events.
    static const char* const outcomes[] = {"stayed", "fell_with_bike", "thrown_over", "thrown_aside"};
    static const char* const phases[] = {"attached", "airborne", "sliding", "rest"};
    state.live = moving_pole || moving_articulation || moving_guardrail || moving_wheel || !active_campbell.empty();
    state.ragdolls.clear();
    constexpr std::size_t kRagdollRow = 5 + 37;  // index, height, mass, heading, ground z, then the PedestrianImpact state
    const auto ragdoll_rows = world_step.ragdolls();
    for (std::size_t at = 0; at + kRagdollRow <= ragdoll_rows.size(); at += kRagdollRow) {
        const double* r = ragdoll_rows.data() + at;
        const std::size_t body = static_cast<std::size_t>(r[0]);
        CrashRagdollRow row;
        row.id = slots[body].id;
        row.height = r[1];
        row.mass = r[2];
        row.heading = r[3];
        row.ground_z = r[4];
        const double* v = r + 5;  // time, clock, start, miss, settled, contact time, peak speed, five points, five previous points
        row.time = v[0];
        row.clock = v[1];
        row.start_time = v[2];
        row.miss = v[3] != 0.0;
        row.settled = v[4] != 0.0;
        row.contact_time = v[5];
        row.peak_speed = v[6];
        if (const auto* contacts = world_step.ragdoll_front_contacts(body)) {
            for (const auto& contact : *contacts) {
                if (contact.surface != RagdollSurface::Ground) row.front_contacts.push_back(contact);
            }
        }
        for (std::size_t i = 0; i < 5; ++i) {
            for (std::size_t axis = 0; axis < 3; ++axis) {
                row.points[i][axis] = v[7 + i * 3 + axis];
                row.previous[i][axis] = v[22 + i * 3 + axis];
            }
        }
        if (!row.settled) state.live = true;
        if (slots[body].kind == Slot::Actor) {  // the pedestrian follows its body (the events are the ones of a fed pedestrian)
            auto& pa = actors[slots[body].index];
            const double* now = solved.data() + body * physics_body_stride + 1;
            const bool was_moving = pa.moving;
            pa.position_m = Vec3{now[0], now[1], now[2]};
            pa.yaw_rad = now[3];
            pa.velocity_mps = Vec3{now[4], now[5], now[6]};
            pa.moving = !row.settled;
            if (config.lying_bounds && row.settled) {  // V7-04: the real body, the extent of the five joint points plus their radii
                const auto radii = ragdoll_radii();
                const double scale = row.height / 1.75;
                for (std::size_t axis = 0; axis < 3; ++axis) {
                    row.footprint_min[axis] = std::numeric_limits<double>::infinity();
                    row.footprint_max[axis] = -std::numeric_limits<double>::infinity();
                    for (std::size_t j = 0; j < 5; ++j) {
                        row.footprint_min[axis] = std::min(row.footprint_min[axis], row.points[j][axis] - radii[j] * scale);
                        row.footprint_max[axis] = std::max(row.footprint_max[axis], row.points[j][axis] + radii[j] * scale);
                    }
                }
                row.has_footprint = true;
                const Vec3 centre{(row.footprint_min[0] + row.footprint_max[0]) / 2, (row.footprint_min[1] + row.footprint_max[1]) / 2, row.footprint_min[2]};
                world.project_box(centre, 0.0, row.footprint_max[0] - row.footprint_min[0], row.footprint_max[1] - row.footprint_min[1],
                    row.footprint_max[2] - row.footprint_min[2], pa.occupied, pa.blocked_lane_ids);
            } else {
                world.project_box(pa.position_m, pa.yaw_rad, pa.profile.length_m, pa.profile.width_m, hooks.height(pa.profile), pa.occupied, pa.blocked_lane_ids);
            }
            if (pa.moving || was_moving) {
                WorldEvent ev;
                ev.type = pa.moving ? "pedestrian_physics_motion" : "pedestrian_physics_settled";
                ev.agent_id = pa.id;
                ev.has_position = true;
                ev.position_m = pa.position_m;
                ev.blocked_lane_ids = pa.blocked_lane_ids;
                events.push_back(std::move(ev));
            }
        }
        state.ragdolls.push_back(std::move(row));
    }
    state.riders.clear();
    std::set<std::string> riding;
    constexpr std::size_t kRiderRow = 13;  // index, outcome, phase, x, y, z, yaw, vx, vy, vz, pitch, roll, airtime
    const auto rider_rows = world_step.riders();
    for (std::size_t at = 0; at + kRiderRow <= rider_rows.size(); at += kRiderRow) {
        const double* r = rider_rows.data() + at;
        const auto& bike = slots[static_cast<std::size_t>(r[0])];
        const std::string outcome = outcomes[static_cast<int>(r[1])], phase = phases[static_cast<int>(r[2])];
        const auto known = state.decided.find(bike.id);
        if (known == state.decided.end() || known->second.first != outcome) {
            WorldEvent ev;
            ev.type = "rider_outcome";
            ev.agent_id = bike.id;
            ev.agent_type = bike.type;
            ev.rider_outcome = outcome;
            ev.has_position = true;
            ev.position_m = Vec3{r[3], r[4], r[5]};
            events.push_back(std::move(ev));
        }
        state.decided[bike.id] = {outcome, phase};
        riding.insert(bike.id);
        if (r[2] == 0.0) continue;  // a rider who stayed on the bike has no row of their own
        if (r[2] == 1.0 || r[2] == 2.0) state.live = true;
        CrashRiderRow row;
        row.id = bike.id + "-rider";
        row.vehicle_id = bike.id;
        row.outcome = outcome;
        row.phase = phase;
        row.position = {r[3], r[4], r[5]};
        row.yaw = r[6];
        row.velocity = {r[7], r[8], r[9]};
        row.pitch = r[10];
        row.roll = r[11];
        row.airtime = r[12];
        state.riders.push_back(std::move(row));
    }
    for (auto it = state.decided.begin(); it != state.decided.end();) it = riding.count(it->first) ? std::next(it) : state.decided.erase(it);

    if (!config.articulated_bodies) return;
    // 6. articulated-v1: persons, riders and struck motorcycles in human_body.cpp, against the vehicles this step has just moved.
    std::vector<BodyVehicle> vehicles;
    std::vector<std::size_t> vehicle_slot;
    for (std::size_t i = 0; i < slots.size(); ++i) {
        const auto& slot = slots[i];
        if ((slot.kind != Slot::Actor && slot.kind != Slot::Stepped) || slot.person) continue;
        const auto& s = slot.body;  // [0] sync flag, then x y z yaw vx vy vz r length width height
        const double* now = solved.data() + i * physics_body_stride + 1;
        const auto found = config.effect_kinds.find(slot.type);
        const int kind = found == config.effect_kinds.end() ? -1 : found->second;
        BodyVehicle v;
        v.id = slot.id;
        v.motorcycle = kind == 6;
        v.fixed = slot.fixed;
        v.x = s[1], v.y = s[2], v.z = s[3], v.yaw = s[4];
        v.end_x = now[0], v.end_y = now[1], v.end_yaw = now[3];
        v.vx = now[4], v.vy = now[5], v.rate = now[7];
        v.before_vx = s[5], v.before_vy = s[6];
        v.length = s[9], v.width = s[10];
        v.mass = slot.mass, v.inertia = slot.mass * (v.length * v.length + v.width * v.width) / 12;
        if (const auto at = closing.find(i); at != closing.end()) v.closing = at->second;
        const bodies::VehicleShape* drawn = nullptr;  // the body type the package gives this vehicle
        if (const auto* variant = world.body_variant(slot.id)) {
            if (const auto at = config.vehicle_bodies.find(*variant); at != config.vehicle_bodies.end()) drawn = &at->second;
        }
        if (drawn && kind == 6 && !drawn->spheres.empty()) v.shape = drawn;
        if (kind == 6 || kind == 7) v.profile = {{0, 0.2}, {0, 1.1}, {-v.length, 1.1}, {-v.length, 0.2}};  // a two-wheeler as a box, assumed
        else if (drawn && kind >= 0 && kind <= 2 && !drawn->profile.empty() && !config.front_landmarks.count(slot.id)) {
            v.profile = drawn->profile_at(v.length);
            v.measured = true;
        } else {
            const auto landmarks = config.front_landmarks.find(slot.id);
            const auto front = landmarks != config.front_landmarks.end() && kind >= 0 && kind <= 2 ?
                ragdoll_front(kind, landmarks->second, v.length) : ragdoll_front(kind >= 0 && kind <= 4 ? kind : 0);
            for (const auto& point : front) v.profile.push_back({point[0], point[1]});
        }
        if (slot.spec) {
            const auto& spec = *slot.spec;
            v.spec_mass = spec[kSpecMass], v.cg_height = spec[kSpecCgHeight], v.front_axle = spec[kSpecA], v.rear_axle = spec[kSpecB];
            v.roll_inertia = spec[kSpecRollInertia], v.pitch_inertia = spec[kSpecPitchInertia];
            if (kind == 6) v.inertia = spec[kSpecInertia];
        }
        vehicles.push_back(std::move(v));
        vehicle_slot.push_back(i);
    }
    std::vector<BodyPerson> people;
    struct Source { bool stepped; std::size_t index; };
    std::vector<Source> source;
    const auto add_person = [&](const std::string& id, const Vec3& at, double yaw, double vx, double vy, double height, double mass, bool is_stepped, std::size_t index) {
        BodyPerson p;
        p.id = id, p.x = at[0], p.y = at[1], p.z = at[2], p.yaw = std::hypot(vx, vy) > 0.1 ? std::atan2(vy, vx) : yaw;
        p.vx = vx, p.vy = vy, p.height = height, p.mass = mass, p.mu = std::min(0.6, config.mu_slide);  // the old ragdoll's ground friction
        people.push_back(std::move(p));
        source.push_back({is_stepped, index});
    };
    for (std::size_t i = 0; i < actors.size(); ++i) {
        const auto& pa = actors[i];
        if (pa.type == "pedestrian") {  // as the old ragdoll: a struck person is taken over whoever fed it
            add_person(pa.id, pa.position_m, pa.yaw_rad, pa.velocity_mps[0], pa.velocity_mps[1], hooks.height(pa.profile), pa.mass_kg, false, i);
        }
    }
    for (std::size_t i = 0; i < stepped.size(); ++i) {
        const auto& agent = *stepped[i].agent;
        if (agent.type != "pedestrian" || std::any_of(people.begin(), people.end(), [&](const BodyPerson& p) { return p.id == agent.id; }) ||
            std::any_of(actors.begin(), actors.end(), [&](const auto& pa) { return pa.id == agent.id; })) continue;
        const auto& from = *stepped[i].start;
        const auto& to = *stepped[i].end;
        add_person(agent.id, from.position_m, from.yaw_rad, (to.position_m[0] - from.position_m[0]) / dt, (to.position_m[1] - from.position_m[1]) / dt,
            hooks.height(agent.profile), config.mass_for(agent.id, hooks.mass(agent.type)), true, i);
    }
    std::vector<BodyContact> body_contacts;
    std::vector<BodyOutcome> body_outcomes;
    state.bodies.step(vehicles, people, dt, body_contacts, body_outcomes);

    for (std::size_t i = 0; i < vehicles.size(); ++i) {
        const auto& v = vehicles[i];
        const auto& slot = slots[vehicle_slot[i]];
        const bool pushed = std::hypot(v.dvx, v.dvy) > 1e-6 || std::abs(v.drate) > 1e-6;
        const bool struck = std::any_of(body_contacts.begin(), body_contacts.end(), [&](const BodyContact& c) { return c.vehicle == v.id; });
        std::size_t actor = actor_of[vehicle_slot[i]];
        if (actor == std::numeric_limits<std::size_t>::max()) {
            if (!struck && !v.pose) continue;
            actor = actor_of[vehicle_slot[i]] = promote(slot.index);
        }
        auto& pa = actors[actor];
        if (!pa.internal_physics) continue;
        if (v.pose) {
            const auto& pose = *v.pose;
            pa.position_m = {pose.x, pose.y, pose.z};
            pa.yaw_rad = wrap_angle(pose.yaw);
            pa.pitch_rad = pose.pitch;
            pa.roll_rad = pose.roll;
            pa.velocity_mps = pose.moving ? Vec3{pose.vx, pose.vy, 0.0} : Vec3{};
            pa.yaw_rate_rad_s = pose.moving ? pose.rate : 0;
            pa.moving = pose.moving;
            world.project_box(pa.position_m, pa.yaw_rad, pa.profile.length_m, pa.profile.width_m + hooks.height(pa.profile) * std::abs(std::sin(pose.roll)),
                hooks.height(pa.profile), pa.occupied, pa.blocked_lane_ids);
        } else if (pushed) {
            pa.velocity_mps = {pa.velocity_mps[0] + v.dvx, pa.velocity_mps[1] + v.dvy, 0.0};
            pa.yaw_rate_rad_s += v.drate;
            pa.moving = true;
        }
    }
    for (std::size_t i = 0; i < people.size(); ++i) {
        const auto& p = people[i];
        std::size_t actor = source[i].index;
        if (source[i].stepped) {
            if (!p.struck) continue;
            actor = promote(source[i].index);
        }
        auto& pa = actors[actor];
        if (!p.changed) {  // still walking: the traffic core's promoted person keeps moving
            if (!source[i].stepped && pa.internal_physics) pa.position_m = {p.x, p.y, p.z};
            continue;
        }
        const bool was_moving = pa.moving;
        pa.position_m = {p.x, p.y, p.z};
        pa.velocity_mps = p.moving ? Vec3{p.vx, p.vy, 0.0} : Vec3{};
        pa.moving = p.moving;
        const Vec3 centre{(p.min[0] + p.max[0]) / 2, (p.min[1] + p.max[1]) / 2, std::max(p.z, p.min[2])};
        world.project_box(centre, 0.0, p.max[0] - p.min[0], p.max[1] - p.min[1], p.max[2] - p.min[2], pa.occupied, pa.blocked_lane_ids);
        if (pa.moving || was_moving) {
            WorldEvent ev;
            ev.type = pa.moving ? "pedestrian_physics_motion" : "pedestrian_physics_settled";
            ev.agent_id = pa.id;
            ev.has_position = true;
            ev.position_m = pa.position_m;
            ev.blocked_lane_ids = pa.blocked_lane_ids;
            events.push_back(std::move(ev));
        }
    }
    for (const auto& contact : body_contacts) {
        WorldEvent ev;
        ev.type = "contact";
        ev.is_contact = true;
        ev.agent_ids = {contact.vehicle, contact.person};
        ev.kind = "pedestrian";
        ev.contact_time_ns = origin_ns;
        ev.closing_speed_mps = ev.relative_speed_mps = contact.closing;
        ev.normal_impulse_ns = contact.impulse;
        ev.has_closing_speed = ev.has_normal_impulse = true;
        events.push_back(std::move(ev));
    }
    for (const auto& outcome : body_outcomes) {
        WorldEvent ev;
        ev.type = "rider_outcome";
        ev.agent_id = outcome.vehicle;
        ev.agent_type = "motorcycle";
        ev.rider_outcome = outcome.outcome;
        ev.has_position = true;
        ev.position_m = outcome.at;
        events.push_back(std::move(ev));
    }
    std::vector<BodyRow> down, thrown;
    state.bodies.rows(down, thrown);
    for (auto& r : down) {
        CrashRagdollRow row;
        row.id = r.id;
        row.height = r.height, row.mass = r.mass, row.ground_z = r.ground_z, row.heading = r.yaw, row.settled = r.settled;
        row.segments = std::move(r.segments);
        state.ragdolls.push_back(std::move(row));
    }
    for (auto& r : thrown) {
        CrashRiderRow row;
        row.id = r.id;
        row.vehicle_id = r.source;
        row.phase = r.settled ? "rest" : r.position[2] - r.ground_z > 0.35 ? "airborne" : "sliding";
        const auto known = state.bodies.outcomes.find(r.source);
        row.outcome = known == state.bodies.outcomes.end() ? "separating" : known->second;  // named once at rest
        row.position = r.position, row.velocity = r.velocity, row.yaw = r.yaw, row.ground_z = r.ground_z;
        row.segments = std::move(r.segments);
        state.riders.push_back(std::move(row));
    }
    state.live = state.live || state.bodies.live();
}

}  // namespace junction::world
