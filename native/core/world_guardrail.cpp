#include "world.h"
#include "body.h"
#include "spatial_vector.h"

#include <algorithm>
#include <cmath>
#include <iterator>
#include <limits>
#include <stdexcept>

namespace junction {
namespace {

constexpr int samples_per_half = 8;
constexpr double panel_mid_height = (1 + guardrail_panel_base_fraction) / 2;
constexpr double beam_contact_tolerance = 0.0008;
constexpr double beam_projection_threshold = 0.001;

SpatialFrontHull mounted_tyre_hull(double radius, double width, double compression = 0) {
    constexpr unsigned sides = 24;
    constexpr double sector = 6.28318530717958647693 / sides;
    SpatialFrontHull hull;
    for (unsigned i = 0; i < sides; ++i) {
        const double angle = i * sector;
        const double level = 1 + std::sin(angle);
        for (const double lateral : {-width / 2, width / 2}) {
            hull.points.push_back({radius * std::cos(angle), lateral, radius * level - std::min(1.0, level) * compression});
        }
        const double normal = angle + sector / 2;
        if (compression == 0 && i < sides / 2) {
            hull.face_normals.push_back({std::cos(normal), 0, std::sin(normal)});
            hull.edge_directions.push_back({-std::sin(normal), 0, std::cos(normal)});
        }
    }
    if (compression > 0) {
        using namespace spatial;
        for (unsigned i = 0; i < sides; ++i) {
            const auto edge = sub(hull.points[2 * ((i + 1) % sides)], hull.points[2 * i]);
            const auto direction = scale(edge, 1 / norm(edge));
            hull.edge_directions.push_back(direction);
            hull.face_normals.push_back({direction[2], 0, -direction[0]});
        }
    }
    hull.face_normals.push_back({0, 1, 0});
    hull.edge_directions.push_back({0, 1, 0});
    return hull;
}

// Convex boundary of Studio's sampled W-beam (guardrail-section.js), including sheet thickness.
// The lateral coordinates interpolate from the right to the left station edge.
constexpr std::array<std::array<double, 2>, 18> panel_hull{{
    {0.304, 0.76}, {0.394, 0.56}, {0.410, 0.56}, {0.5140728274173807, 0.565},
    {0.590, 0.57}, {0.7107608629130968, 0.595}, {0.760, 0.62}, {0.781375, 0.645},
    {0.790, 0.67}, {0.790, 0.89}, {0.781375, 0.915}, {0.760, 0.94},
    {0.7107608629130967, 0.965}, {0.590, 0.99}, {0.5140728274173807, 0.995},
    {0.410, 1.00}, {0.394, 1.00}, {0.304, 0.80},
}};

spatial::Vector panel_point(const GuardrailProfile::Station& station, const spatial::Vector& up, double height,
    const std::array<double, 2>& sample, const GuardrailProfile& profile) {
    using namespace spatial;
    const auto& [left, right] = station;
    const double z = profile.panel_depth
        ? height - *profile.panel_depth * (1 - sample[1]) / (1 - guardrail_panel_base_fraction)
        : height * sample[1];
    return add(add(right, scale(sub(left, right), sample[0])), scale(up, z));
}

spatial::Vector rail_station_center(const GuardrailProfile::Station& ring) {
    return spatial::scale(spatial::add(ring[0], ring[1]), 0.5);
}

std::vector<double> panel_stations(const GuardrailProfile& profile) {
    if (!profile.material_stations.empty()) return profile.material_stations;
    std::vector<double> distances{0};
    for (std::size_t i = 1; i < profile.stations.size(); ++i) {
        distances.push_back(distances.back() + spatial::norm(spatial::sub(
            rail_station_center(profile.stations[i]), rail_station_center(profile.stations[i - 1]))));
    }
    return distances;
}

GuardrailProfile folded_panel_profile(const GuardrailProfile& profile, double height) {
    if (profile.panel_folds.empty()) return profile;
    using namespace spatial;
    auto distances = panel_stations(profile);
    auto samples = distances;
    for (const auto& fold : profile.panel_folds) {
        for (const double factor : {-1.0, -0.5, 0.0, 0.5, 1.0}) {
            samples.push_back(std::clamp(fold.station + factor * fold.half_span, 0.0, distances.back()));
        }
    }
    std::sort(samples.begin(), samples.end());
    samples.erase(std::unique(samples.begin(), samples.end(), [](double a, double b) { return std::abs(a - b) < 1e-9; }), samples.end());
    samples.front() = distances.front();
    samples.back() = distances.back();

    GuardrailProfile result = profile;
    result.stations.clear();
    result.station_panel_up.clear();
    std::size_t next = 1;
    const double span_height = profile.depth(height);
    for (const double distance : samples) {
        if (distance == distances.front() || distance == distances.back()) {
            const auto i = distance == distances.front() ? 0 : profile.stations.size() - 1;
            result.stations.push_back(profile.stations[i]);
            result.station_panel_up.push_back(profile.panel_direction(i));
            continue;
        }
        while (next + 1 < distances.size() && distance > distances[next]) ++next;
        const double span = distances[next] - distances[next - 1];
        const double fraction = span > 0 ? std::clamp((distance - distances[next - 1]) / span, 0.0, 1.0) : 0;
        const auto blend = [fraction](Vector a, Vector b) { return add(a, scale(sub(b, a), fraction)); };
        const auto& a = profile.stations[next - 1];
        const auto& b = profile.stations[next];
        GuardrailProfile::Station station{blend(a[0], b[0]), blend(a[1], b[1])};
        auto up = blend(profile.panel_direction(next - 1), profile.panel_direction(next));
        double lower = 0, upper = 0;
        for (const auto& fold : profile.panel_folds) {
            const double shoulder = std::max(0.0, 1 - std::abs(distance - fold.station) / fold.half_span);
            lower += fold.lower_offset * shoulder * shoulder;
            upper += fold.upper_offset * shoulder * shoulder;
        }
        if (lower != 0 || upper != 0) {
            const auto across = sub(station[0], station[1]);
            const auto lateral = scale(across, 1 / norm(across));
            const auto shear = scale(lateral, (upper - lower) / span_height);
            const auto shift = sub(scale(lateral, lower), scale(shear, profile.bottom(height)));
            for (auto& edge : station) edge = add(edge, shift);
            up = add(up, shear);
        }
        result.stations.push_back(station);
        result.station_panel_up.push_back(up);
    }
    return result;
}

double add_panel_fold(GuardrailProfile& profile, double height, spatial::Vector point, spatial::Vector inward, double energy,
    GuardrailPanelFold& updated) {
    if (!profile.fold_spec || !(energy > profile.fold_spec->yield_energy)) return 0;
    using namespace spatial;
    const auto& spec = *profile.fold_spec;
    const auto distances = panel_stations(profile);
    double nearest = INFINITY, station = 0;
    Vector across{}, datum{};
    for (std::size_t i = 1; i < profile.stations.size(); ++i) {
        const auto& a = profile.stations[i - 1], &b = profile.stations[i];
        const auto start = rail_station_center(a), end = rail_station_center(b);
        const Vector along{end[0] - start[0], end[1] - start[1], 0};
        const Vector arm{point[0] - start[0], point[1] - start[1], 0};
        const auto length_squared = dot(along, along);
        if (length_squared <= 1e-16) continue;
        const auto fraction = std::clamp(dot(arm, along) / length_squared, 0.0, 1.0);
        const auto distance = norm(sub(arm, scale(along, fraction)));
        if (distance >= nearest) continue;
        nearest = distance;
        station = distances[i - 1] + fraction * (distances[i] - distances[i - 1]);
        const auto left = add(a[0], scale(sub(b[0], a[0]), fraction));
        const auto right = add(a[1], scale(sub(b[1], a[1]), fraction));
        across = sub(left, right);
        datum = scale(add(left, right), 0.5);
    }
    if (!std::isfinite(nearest) || !(norm(across) > 1e-8)) return 0;
    const double sideways = dot(inward, scale(across, 1 / norm(across)));
    if (std::abs(sideways) < 0.5) return 0;
    const double width = std::min({spec.half_span, station, distances.back() - station});
    if (width < spec.half_span * 0.25) return 0;

    // Grow the existing crease if the new load falls in its footprint. Reverse-side impacts do not erase a permanent fold.
    auto prior = std::find_if(profile.panel_folds.begin(), profile.panel_folds.end(),
        [&](const auto& fold) { return std::abs(station - fold.station) < width + fold.half_span; });
    updated = prior == profile.panel_folds.end() ? GuardrailPanelFold{station, width, 0, 0, 0} : *prior;
    if (updated.lower_offset * sideways < 0) return 0;
    const double depth_limit = spec.max_depth - std::max(std::abs(updated.lower_offset), std::abs(updated.upper_offset));
    const double depth = std::min(depth_limit, (energy - spec.yield_energy) / spec.resistance);
    if (!(depth > 1e-9)) return 0;
    const double elevation = std::clamp(profile.panel_depth ?
        (point[2] - datum[2] - profile.bottom(height)) / *profile.panel_depth :
        ((point[2] - datum[2]) / height - guardrail_panel_base_fraction) / (1 - guardrail_panel_base_fraction), 0.0, 1.0);
    const double lower = 1 - 0.5 * elevation, upper = 0.5 + 0.5 * elevation;
    const double sign = std::copysign(depth / std::max(lower, upper), sideways);
    updated.lower_offset += sign * lower;
    updated.upper_offset += sign * upper;
    const double spent = depth * spec.resistance;
    updated.plastic_work += spent;
    if (profile.material_stations.empty()) profile.material_stations = distances;
    if (prior == profile.panel_folds.end()) profile.panel_folds.push_back(updated);
    else *prior = updated;
    return spent;
}

double dot(PlaneVector a, PlaneVector b) { return a.x * b.x + a.y * b.y; }
double cross(PlaneVector a, PlaneVector b) { return a.x * b.y - a.y * b.x; }
double smooth(double fraction) { return fraction * fraction * (3 - 2 * fraction); }

PlaneVector rotate(PlaneVector point, double yaw) {
    const double c = std::cos(yaw), s = std::sin(yaw);
    return {point.x * c - point.y * s, point.x * s + point.y * c};
}

PlaneVector station_center(const GuardrailProfile::Station& station) {
    return {(station[0][0] + station[1][0]) / 2, (station[0][1] + station[1][1]) / 2};
}

double bend_angle(double angle) {
    return std::atan2(std::sin(angle), std::cos(angle));
}

void append_guardrail_shape(SweepShape& shape, const GuardrailProfile& profile) {
    const auto& station = profile.stations.front();
    const PlaneVector across{station[0][0] - station[1][0], station[0][1] - station[1][1]};
    const double width = std::hypot(across.x, across.y);
    const PlaneVector along{across.y / width, -across.x / width};
    for (std::size_t k = 1; k < profile.stations.size(); ++k) {
        const auto& [left, right] = profile.stations[k - 1];
        const auto& [next_left, next_right] = profile.stations[k];
        auto& piece = shape.emplace_back(SweepPiece{{left[0], left[1], right[0], right[1],
            next_right[0], next_right[1], next_left[0], next_left[1]}, {}, true});
        if (k > 1 || profile.joined[0]) piece.seams.push_back({-along.x, -along.y});
        if (k + 1 < profile.stations.size() || profile.joined[1]) piece.seams.push_back(along);
    }
}

GuardrailProfile rail_local_profile(GuardrailProfile profile, PlaneVector position, double yaw) {
    for (auto& station : profile.stations) for (auto& edge : station) {
        const auto xy = rotate({edge[0] - position.x, edge[1] - position.y}, -yaw);
        edge[0] = xy.x;
        edge[1] = xy.y;
    }
    return profile;
}

struct RailCenter {
    std::array<double, 3> position;
    double length, half_width;
};

GuardrailProfile::Station sample(const RailCenter& start, const RailCenter& end, PlaneVector along, double fraction) {
    const PlaneVector across{-along.y, along.x};
    const PlaneVector travel{end.position[0] - start.position[0], end.position[1] - start.position[1]};
    const double distance = dot(along, travel) * fraction;
    const double deflection = dot(across, travel) * smooth(fraction);
    const double x = start.position[0] + along.x * distance + across.x * deflection;
    const double y = start.position[1] + along.y * distance + across.y * deflection;
    const double z = start.position[2] + fraction * (end.position[2] - start.position[2]);
    const double half_width = start.half_width + fraction * (end.half_width - start.half_width);
    return {{{x + across.x * half_width, y + across.y * half_width, z},
        {x - across.x * half_width, y - across.y * half_width, z}}};
}

}  // namespace

SweepBody guardrail_envelope(const GuardrailProfile& profile, double yaw, double height) {
    const PlaneVector along{std::cos(yaw), std::sin(yaw)}, across{-along.y, along.x};
    const auto& origin = profile.stations.front()[0];
    if (profile.panel_up || profile.panel_depth) {
        using namespace spatial;
        Vector low{INFINITY, INFINITY, INFINITY}, high{-INFINITY, -INFINITY, -INFINITY};
        for (std::size_t i = 0; i < profile.stations.size(); ++i) {
            const auto& station = profile.stations[i];
            for (const auto& sample : panel_hull) {
                const auto p = sub(panel_point(station, profile.panel_direction(i), height, sample, profile), origin);
                const Vector local{dot(along, {p[0], p[1]}), dot(across, {p[0], p[1]}), p[2]};
                for (std::size_t i = 0; i < local.size(); ++i) {
                    low[i] = std::min(low[i], local[i]);
                    high[i] = std::max(high[i], local[i]);
                }
            }
        }
        const double x = (low[0] + high[0]) / 2, y = (low[1] + high[1]) / 2;
        return {origin[0] + along.x * x + across.x * y, origin[1] + along.y * x + across.y * y, origin[2] + low[2],
            yaw, 0, 0, 0, 0, high[0] - low[0], high[1] - low[1], high[2] - low[2], false, nullptr, 0};
    }
    double low_x = 0, high_x = 0, low_y = 0, high_y = 0, low_z = 0, high_z = 0;
    for (const auto& station : profile.stations) {
        for (const auto& edge : station) {
            const PlaneVector relative{edge[0] - origin[0], edge[1] - origin[1]};
            const double x = dot(relative, along), y = dot(relative, across), z = edge[2] - origin[2];
            low_x = std::min(low_x, x);
            high_x = std::max(high_x, x);
            low_y = std::min(low_y, y);
            high_y = std::max(high_y, y);
            low_z = std::min(low_z, z);
            high_z = std::max(high_z, z);
        }
    }
    const double mid_x = (low_x + high_x) / 2, mid_y = (low_y + high_y) / 2;
    return {origin[0] + along.x * mid_x + across.x * mid_y, origin[1] + along.y * mid_x + across.y * mid_y,
        origin[2] + low_z, yaw, 0, 0, 0, 0, high_x - low_x, high_y - low_y, height + high_z - low_z,
        false, nullptr, 0};
}

ReleasedGuardrailRoll::ReleasedGuardrailRoll(std::array<double, 3> base, double yaw, std::array<double, 3> dimensions,
    double mass, double friction, GuardrailProfile profile, std::shared_ptr<const WheelRoadSurface> road)
    : motion({base[0], base[1], base[2] + profile.bottom(dimensions[2])}, yaw,
        {dimensions[0], dimensions[1], profile.depth(dimensions[2])}, mass, friction, base[2]),
      local_profile(rail_local_profile(std::move(profile), {base[0], base[1]}, yaw)), height(dimensions[2]), mass(mass) {
    for (auto& station : local_profile.stations) for (auto& edge : station) edge[2] -= motion.center()[2];
    if (road) motion.set_mapped_road_surface(std::move(road));
    set_shape();
}

ReleasedGuardrailRoll::ReleasedGuardrailRoll(PoleFall reference, std::vector<Section> parts)
    : motion(std::move(reference)) {
    using namespace spatial;
    Vector center{};
    for (const auto& part : parts) {
        mass += part.mass;
        center = add(center, scale(part.center, part.mass));
    }
    center = scale(center, 1 / mass);
    Vector inertia{};
    for (auto& part : parts) {
        part.center = sub(part.center, center);
        const auto [x, y, z] = part.center;
        const double panel = part.profile.depth(part.height);
        const double roll = part.mass * (part.width * part.width + panel * panel) / 12;
        const double pitch = part.mass * (part.length * part.length + panel * panel) / 12;
        const double c2 = std::pow(std::cos(part.yaw), 2), s2 = 1 - c2;
        inertia[0] += c2 * roll + s2 * pitch + part.mass * (y * y + z * z);
        inertia[1] += s2 * roll + c2 * pitch + part.mass * (x * x + z * z);
        inertia[2] += part.yaw_inertia + part.mass * (x * x + y * y);
        for (auto& station : part.profile.stations) for (auto& edge : station) edge = sub(edge, center);
    }
    motion.rebase(center, mass, inertia);
    sections = std::make_shared<const std::vector<Section>>(std::move(parts));
    set_shape();
}

void ReleasedGuardrailRoll::set_shape() {
    radius = 0;
    auto vertices = std::make_shared<std::vector<spatial::Vector>>();
    auto pieces = std::make_shared<SpatialHullPieces>();
    auto edges = motion.uses_mapped_road() ? std::make_shared<std::vector<PoleFall::GroundEdge>>() : nullptr;
    const auto append = [&](const GuardrailProfile& local, double panel_height) {
        const auto folded = local.panel_folds.empty() ? GuardrailProfile{} : folded_panel_profile(local, panel_height);
        const auto& profile = local.panel_folds.empty() ? local : folded;
        const auto first = vertices->size();
        for (std::size_t i = 0; i < profile.stations.size(); ++i) {
            const auto& station = profile.stations[i];
            const auto up = profile.panel_direction(i);
            for (const auto& sample : panel_hull) {
                const auto point = panel_point(station, up, panel_height, sample, profile);
                vertices->push_back(point);
                radius = std::max(radius, spatial::norm(point));
            }
        }
        if (edges) {
            const auto edge = [&](spatial::Vector a, spatial::Vector b) {
                if (a != b) edges->push_back(a < b ? PoleFall::GroundEdge{a, b} : PoleFall::GroundEdge{b, a});
            };
            for (std::size_t i = 0; i < profile.stations.size(); ++i) {
                const auto start = first + i * panel_hull.size();
                for (std::size_t j = 0; j < panel_hull.size(); ++j) {
                    edge((*vertices)[start + j], (*vertices)[start + (j + 1) % panel_hull.size()]);
                    if (i > 0) edge((*vertices)[start + j], (*vertices)[start + j - panel_hull.size()]);
                }
            }
        }
        for (std::size_t i = 1; i < profile.stations.size(); ++i) {
            const auto start = vertices->begin() + first + panel_hull.size() * (i - 1);
            auto hull = make_spatial_hull({start, start + panel_hull.size() * 2});
            if (!hull.points.empty()) pieces->push_back({std::move(hull)});
        }
    };
    if (sections) {
        for (const auto& part : *sections) append(part.profile, part.height);
        // Shared seam vertices should contribute only one set of ground constraints.
        std::sort(vertices->begin(), vertices->end());
        vertices->erase(std::unique(vertices->begin(), vertices->end()), vertices->end());
    } else append(local_profile, height);
    if (edges) {
        std::sort(edges->begin(), edges->end());
        edges->erase(std::unique(edges->begin(), edges->end()), edges->end());
        motion.set_ground_edges(std::move(edges));
    }
    hulls = std::move(pieces);
    vertices_ = vertices;
    motion.set_ground_vertices(std::move(vertices));
}

double ReleasedGuardrailRoll::yaw() const noexcept {
    const auto forward = motion.axes_at()[0];
    return std::atan2(forward[1], forward[0]);
}

const GuardrailProfile& ReleasedGuardrailRoll::profile() const {
    transform_profile(local_profile, world_profile);
    return world_profile;
}

void ReleasedGuardrailRoll::transform_profile(const GuardrailProfile& local, GuardrailProfile& world, double section_height) const {
    using namespace spatial;
    world = local.panel_folds.empty() ? local : folded_panel_profile(local, section_height > 0 ? section_height : height);
    const auto center = motion.center();
    const auto axes = motion.axes_at();
    world.panel_up = axes[2];
    for (auto& up : world.end_panel_up) {
        if (up) up = add(scale(axes[0], (*up)[0]), add(scale(axes[1], (*up)[1]), scale(axes[2], (*up)[2])));
    }
    for (auto& up : world.station_panel_up) up = add(scale(axes[0], up[0]), add(scale(axes[1], up[1]), scale(axes[2], up[2])));
    for (auto& station : world.stations) for (auto& edge : station) {
        edge = add(center, add(scale(axes[0], edge[0]), add(scale(axes[1], edge[1]), scale(axes[2], edge[2]))));
    }
}

const GuardrailProfile& ReleasedGuardrailRoll::panel(std::size_t member) const {
    return sections ? sections->at(member).profile : local_profile;
}

double ReleasedGuardrailRoll::fold_panel(std::size_t member, std::array<double, 3> point, std::array<double, 3> inward,
    double energy, GuardrailPanelFold& updated) {
    const auto axes = motion.axes_at();
    const spatial::Vector local_inward{spatial::dot(axes[0], inward), spatial::dot(axes[1], inward), spatial::dot(axes[2], inward)};
    const auto local = local_point(point);
    double spent;
    if (sections) {
        auto parts = *sections;
        auto& part = parts.at(member);
        spent = add_panel_fold(part.profile, part.height, local, local_inward, energy, updated);
        if (spent > 0) sections = std::make_shared<const std::vector<Section>>(std::move(parts));
    } else spent = add_panel_fold(local_profile, height, local, local_inward, energy, updated);
    if (spent > 0) {
        set_shape();
        motion.correct_ground_penetration();
    }
    return spent;
}

std::array<double, 3> ReleasedGuardrailRoll::world_point(std::array<double, 3> local) const {
    using namespace spatial;
    const auto axes = motion.axes_at();
    return add(motion.center(), add(scale(axes[0], local[0]), add(scale(axes[1], local[1]), scale(axes[2], local[2]))));
}

std::array<double, 3> ReleasedGuardrailRoll::local_point(std::array<double, 3> world) const {
    using namespace spatial;
    const auto axes = motion.axes_at();
    const auto delta = sub(world, motion.center());
    return {dot(axes[0], delta), dot(axes[1], delta), dot(axes[2], delta)};
}

void ReleasedGuardrailRoll::seal_end(std::size_t side, const GuardrailProfile::Station& seam, std::array<double, 3> world_up) {
    const auto axes = motion.axes_at();
    local_profile.end_panel_up[side] = spatial::Vector{
        spatial::dot(axes[0], world_up), spatial::dot(axes[1], world_up), spatial::dot(axes[2], world_up)};
    auto& end = side == 0 ? local_profile.stations.front() : local_profile.stations.back();
    for (std::size_t i = 0; i < end.size(); ++i) end[i] = local_point(seam[i]);
    local_profile.joined[side] = false;
    set_shape();
}

SweepBody ReleasedGuardrailRoll::envelope() const {
    using namespace spatial;
    SweepBody result;
    if (sections) {
        const double angle = yaw(), c = std::cos(angle), s = std::sin(angle);
        const auto axes = motion.axes_at();
        const auto center = motion.center();
        Vector low{INFINITY, INFINITY, INFINITY}, high{-INFINITY, -INFINITY, -INFINITY};
        for (const auto& p : *vertices_) {
            const auto rotated = add(scale(axes[0], p[0]), add(scale(axes[1], p[1]), scale(axes[2], p[2])));
            const Vector point{c * rotated[0] + s * rotated[1], c * rotated[1] - s * rotated[0], rotated[2]};
            for (std::size_t axis = 0; axis < point.size(); ++axis) {
                low[axis] = std::min(low[axis], point[axis]);
                high[axis] = std::max(high[axis], point[axis]);
            }
        }
        const double x = (low[0] + high[0]) / 2, y = (low[1] + high[1]) / 2;
        result = {center[0] + c * x - s * y, center[1] + s * x + c * y, center[2] + low[2], angle,
            0, 0, 0, 0, high[0] - low[0], high[1] - low[1], high[2] - low[2], false, nullptr, 0};
    } else result = guardrail_envelope(profile(), yaw(), height);
    const auto speed = motion.velocity_at({result.x, result.y, result.z + result.height / 2});
    result.vx = speed[0];
    result.vy = speed[1];
    result.vz = speed[2];
    result.yaw_rate = motion.angular_velocity()[2];
    return result;
}

void PhysicsWorld::link_guardrail_sections(std::size_t first, std::size_t second, double stiffness, double failure_force,
    std::optional<PlaneVector> run_along) {
    auto& a = bodies_[first];
    auto& b = bodies_[second];
    a.guardrail_links.push_back({second, stiffness, failure_force});
    b.guardrail_links.push_back({first, stiffness, failure_force});
    if (run_along) {
        if (!a.guardrail_curve) a.guardrail_curve.emplace(GuardrailCurve{*run_along, {}, {}, {}, 0});
        if (!b.guardrail_curve) b.guardrail_curve.emplace(GuardrailCurve{*run_along, {}, {}, {}, 0});
        a.guardrail_curve->next = second;
        b.guardrail_curve->previous = first;
    }
}

void PhysicsWorld::set_guardrail_post(std::size_t index, GuardrailPostSpec spec, PlaneVector anchor,
    double installation_z, double installation_yaw, bool failed, bool connector_failed, bool stump_failed,
    double peak_deflection, GuardrailPostMotion direct_motion, std::optional<double> installed_panel_depth,
    GuardrailPostCrackState cracks) {
    auto& section = bodies_[index];
    if (failed && !spec.fractured_stiffness) section.guardrail_post.reset();
    else section.guardrail_post = GuardrailPost{spec, anchor};
    section.guardrail_post_failed |= failed;
    section.guardrail_post_connector_failed |= connector_failed;
    section.guardrail_post_peak = peak_deflection;
    for (std::size_t axis = 0; axis < cracks.size(); ++axis) section.guardrail_post_cracks[axis] |= cracks[axis];
    if (const auto& geometry = spec.geometry) {
        const auto base = geometry->base_position({anchor.x, anchor.y, installation_z}, installation_yaw);
        const SweepBody shape{base[0], base[1], base[2],
            installation_yaw, 0, 0, 0, 0, geometry->length, geometry->width, geometry->height, true, nullptr, 0};
        const auto reference = geometry->weak_axis_contact ? geometry->weak_axis_contact->reference_height : std::nullopt;
        const auto soil_depth = geometry->weak_axis_contact ? geometry->weak_axis_contact->soil_pivot_depth : std::nullopt;
        if (reference && section.guardrail_post && spec.force_displacement_curve) {
            auto& post = *section.guardrail_post;
            const double elevation = installed_panel_depth
                ? *installed_panel_depth / 2 - geometry->base_offset
                : section.state[Z] + section.state[Height] / 2 - base[2];
            if (!(elevation > 0 && elevation <= geometry->height)) {
                throw std::invalid_argument("A height-dependent guardrail spring must attach within the exposed post");
            }
            post.rail_height_ratio = (elevation + soil_depth.value_or(0)) / (*reference + soil_depth.value_or(0));
            auto& curve = post.scaled_rail_curve.emplace(*spec.force_displacement_curve);
            if (auto& onset = curve.first_fracture_displacement) *onset *= post.rail_height_ratio;
            for (auto& point : curve.points) {
                point.displacement *= post.rail_height_ratio;
                point.force /= post.rail_height_ratio;
            }
            if (!curve.valid()) throw std::invalid_argument("Guardrail post curve is outside the numeric range at the attachment height");
        }
        guardrail_post_colliders_.push_back({index, shape, stump_failed ? 0 : geometry->stump_height, geometry->stump_failure_work,
            geometry->weak_axis_contact ? std::optional{direct_motion} : std::nullopt, std::nullopt, reference, soil_depth});
        if (!installed_panel_depth) update_attached_post_motion(index);
    }
}

void PhysicsWorld::mark_guardrail_post_crack(std::size_t index, GuardrailPostAxis axis,
    const GuardrailDynamicStep::PostCrack& crack, double start_time, const std::array<double, 3>& position) {
    auto& recorded = bodies_[index].guardrail_post_cracks[static_cast<std::size_t>(axis)];
    if (recorded) return;
    recorded = true;
    guardrail_post_cracks_.push_back({index, position, axis, start_time + crack.time, crack.deflection, crack.force});
}

double PhysicsWorld::GuardrailPostCollider::load_scale(double height) const noexcept {
    if (!reference_height) return 1;
    const double depth = soil_pivot_depth.value_or(0);
    return (std::clamp(height - shape.z, 0.0, shape.height) + depth) / (*reference_height + depth);
}

SweepBody PhysicsWorld::GuardrailPostCollider::current_shape(std::optional<double> height) const noexcept {
    auto result = shape;
    if (direct_motion) {
        const double c = std::cos(shape.yaw), s = std::sin(shape.yaw);
        const double scale = height ? load_scale(*height) : 1;
        result.x += scale * (c * direct_motion->weak.displacement - s * direct_motion->strong.displacement);
        result.y += scale * (s * direct_motion->weak.displacement + c * direct_motion->strong.displacement);
        result.vx = scale * (c * direct_motion->weak.velocity - s * direct_motion->strong.velocity);
        result.vy = scale * (s * direct_motion->weak.velocity + c * direct_motion->strong.velocity);
        if (soil_pivot_depth) {
            const auto axes = spatial_shape().tilt_pivot->axes(shape.yaw);
            result.height = std::max(0.0, axes[2][2] * (shape.height + *soil_pivot_depth) - *soil_pivot_depth +
                std::abs(axes[0][2]) * shape.length / 2 + std::abs(axes[1][2]) * shape.width / 2);
        }
    }
    return result;
}

SpatialContactShape PhysicsWorld::GuardrailPostCollider::spatial_shape() const noexcept {
    SpatialContactShape result{shape};
    const double depth = *soil_pivot_depth;
    result.tilt_pivot = guardrail_post_pivot({shape.x, shape.y, shape.z}, shape.yaw, *direct_motion, *reference_height, depth);
    result.body.z -= depth;
    result.body.height += depth;
    return result;
}

PlaneVector PhysicsWorld::GuardrailPostCollider::pivot_load(const SweepResult& hit) const noexcept {
    using namespace spatial;
    auto pivot = *spatial_shape().tilt_pivot;
    const double c = std::cos(shape.yaw), s = std::sin(shape.yaw);
    const double inverse_lever = 1 / (*reference_height + *soil_pivot_depth);
    const Vector point{hit.x, hit.y, hit.z}, normal{hit.normal.x, hit.normal.y, hit.normal_z.value_or(0)};
    pivot.lean_rate = {c * inverse_lever, s * inverse_lever};
    const double weak = -dot(normal, pivot.velocity_at(point));
    pivot.lean_rate = {-s * inverse_lever, c * inverse_lever};
    return {weak, -dot(normal, pivot.velocity_at(point))};
}

void PhysicsWorld::update_attached_post_motion(std::size_t index) {
    const auto& body = bodies_[index];
    if (body.guardrail_post_connector_failed || !body.guardrail_post || !body.guardrail_post->scaled_rail_curve) return;
    const auto found = std::find_if(guardrail_post_colliders_.begin(), guardrail_post_colliders_.end(),
        [&](const auto& collider) { return collider.section == index && collider.direct_motion; });
    if (found == guardrail_post_colliders_.end()) return;
    const auto& post = *body.guardrail_post;
    const auto& s = body.state;
    const PlaneVector across{-std::sin(found->shape.yaw), std::cos(found->shape.yaw)};
    const double displacement = dot({s[X] - post.anchor.x, s[Y] - post.anchor.y}, across) / post.rail_height_ratio;
    found->direct_motion->strong = {displacement, dot({s[VX], s[VY]}, across) / post.rail_height_ratio,
        std::max(body.guardrail_post_peak / post.rail_height_ratio, std::abs(displacement))};
}

std::optional<GuardrailPostMotion> PhysicsWorld::guardrail_post_direct_motion(std::size_t index) const {
    const auto found = std::find_if(guardrail_post_colliders_.begin(), guardrail_post_colliders_.end(),
        [&](const auto& collider) { return collider.section == index; });
    return found == guardrail_post_colliders_.end() ? std::nullopt : found->direct_motion;
}

double PhysicsWorld::guardrail_post_peak_deflection(std::size_t index) const {
    return bodies_[index].guardrail_post_peak;
}

void PhysicsWorld::set_guardrail_vehicle_geometry(std::size_t index, GuardrailVehicleGeometry geometry) {
    auto& body = bodies_[index];
    body.guardrail_vehicle_geometry = geometry;
    body.guardrail_tyre_hull.reset();
    body.compressed_tyre_hulls.reset();
    if (geometry.released_beam_contacts) {
        body.guardrail_tyre_hull = mounted_tyre_hull(geometry.wheel_diameter / 2, geometry.wheel_width);
    }
    if (body.vehicle) {
        body.vehicle->axle_suspension = geometry.axle_suspension;
        body.vehicle->wheel_assembly_mass = geometry.wheel_assembly ? geometry.wheel_assembly->mass : 0;
        body.vehicle->tyre_compliance = geometry.wheel_assembly ? geometry.wheel_assembly->tyre_compliance : std::nullopt;
        body.vehicle->four_corner_road_support = geometry.released_beam_contacts ||
            (geometry.wheel_assembly && geometry.wheel_assembly->unsprung_vertical);
        if (geometry.wheel_assembly && geometry.wheel_assembly->unsprung_vertical) {
            if (!body.vehicle->unsprung_wheels) body.vehicle->unsprung_wheels.emplace();
        } else {
            body.vehicle->unsprung_wheels.reset();
        }
        if (geometry.wheel_assembly && geometry.wheel_assembly->record_road_support) {
            if (!body.vehicle->road_support_history) body.vehicle->road_support_history.emplace();
        } else {
            body.vehicle->road_support_history.reset();
        }
        initialize_guardrail_wheel_spin(body);
        if (!geometry.axle_suspension) body.vehicle->heave = {};
    }
    refresh_guardrail_chassis_hull(body);
}

void PhysicsWorld::initialize_guardrail_wheel_spin(Body& body) {
    auto& v = *body.vehicle;
    v.wheel_spin.reset();
    if (!(v.unsprung_wheels && body.guardrail_vehicle_geometry && body.guardrail_vehicle_geometry->wheel_assembly)) return;
    const auto& geometry = *body.guardrail_vehicle_geometry;
    const auto& spin = geometry.wheel_assembly->spin_dynamics;
    if (!spin) return;
    v.wheel_spin = VehicleWheelSpin{*spin, geometry.wheel_diameter / 2};
    const auto& s = body.state;
    const auto velocity = rotate({s[VX], s[VY]}, -s[Yaw]);
    v.initialize_wheel_spin(velocity.x, velocity.y, s[YawRate]);
}

void PhysicsWorld::restore_guardrail_heave(std::size_t index, VehicleHeave state) {
    auto& vehicle = bodies_[index].vehicle;
    if (vehicle && vehicle->axle_suspension) vehicle->heave = state;
}

std::optional<VehicleHeave> PhysicsWorld::guardrail_heave(std::size_t index) const {
    const auto& vehicle = bodies_[index].vehicle;
    return vehicle && vehicle->axle_suspension ? std::optional{vehicle->heave} : std::nullopt;
}

void PhysicsWorld::restore_guardrail_wheels(std::size_t index, GuardrailWheelState state) {
    auto& body = bodies_[index];
    auto& v = *body.vehicle;
    auto& s = body.state;
    const auto offset = rotate(state.mass_center, s[Yaw]);
    s[X] += offset.x;
    s[Y] += offset.y;
    s[VX] -= s[YawRate] * offset.y;
    s[VY] += s[YawRate] * offset.x;
    body.mass_center = state.mass_center;
    v.mass_center_x = state.mass_center.x;
    v.mass_center_y = state.mass_center.y;
    if (v.unsprung_wheels && state.unsprung) v.unsprung_wheels = state.unsprung;
    if (v.road_support_history && state.road_support) v.road_support_history = state.road_support;
    if (v.wheel_spin && state.spin) v.wheel_spin->wheels = *state.spin;
    for (unsigned wheel = 0; wheel < v.corners.size(); ++wheel) {
        if (state.detached & (1u << wheel)) v.corners[wheel].present = v.corners[wheel].detached = true;
    }
    if (body.damage) body.damage->detached = state.detached;
}

std::optional<GuardrailWheelState> PhysicsWorld::guardrail_wheels(std::size_t index) const {
    const auto& body = bodies_[index];
    if (!body.vehicle || body.vehicle->wheel_assembly_mass <= 0) return std::nullopt;
    GuardrailWheelState wheels{body.mass_center};
    wheels.unsprung = body.vehicle->unsprung_wheels;
    wheels.road_support = body.vehicle->road_support_history;
    if (body.vehicle->wheel_spin) wheels.spin = body.vehicle->wheel_spin->wheels;
    for (unsigned wheel = 0; wheel < body.vehicle->corners.size(); ++wheel) {
        if (body.vehicle->corners[wheel].detached) wheels.detached |= 1u << wheel;
    }
    return wheels;
}

std::optional<GuardrailSuspensionGeometry> PhysicsWorld::guardrail_suspension_geometry(std::size_t index) const {
    const auto& body = bodies_[index];
    if (!body.has_guardrail_suspension() || !(body.guardrail_vehicle_geometry->released_beam_contacts || body.vehicle->unsprung_wheels)) {
        return std::nullopt;
    }
    const auto& geometry = *body.guardrail_vehicle_geometry;
    const auto shell = body.upright_sweep();
    GuardrailSuspensionGeometry out{{body.mass_center.x, body.mass_center.y, body.vehicle->spec.cg_height},
        geometry.wheel_diameter, geometry.wheel_width};
    if (const auto& tyre = body.vehicle->tyre_compliance) {
        out.wheel_rim_radius = geometry.wheel_diameter / 2 - tyre->max_compression;
    }
    for (unsigned i = 0; i < out.wheels.size(); ++i) {
        if (body.vehicle->corners[i].detached) continue;
        const auto shape = guardrail_beam_vehicle_part(body, i);
        const auto& wheel = shape.body;
        const auto offset = rotate({wheel.x - shell.x, wheel.y - shell.y}, -shell.yaw);
        out.wheels[i] = GuardrailSuspensionGeometry::WheelPose{{offset.x, offset.y, wheel.z - shell.z}, wheel.yaw - shell.yaw};
        if (body.vehicle->unsprung_wheels) out.wheels[i]->vertical_rate = (*body.vehicle->unsprung_wheels)[i].rate;
        if (body.vehicle->road_support_history) {
            out.wheels[i]->road_support = (*body.vehicle->road_support_history)[i];
        }
        if (body.vehicle->tyre_compliance) out.wheels[i]->tyre_compression = body.vehicle->tyre_compression(i);
        if (body.vehicle->wheel_spin) out.wheels[i]->spin = body.vehicle->wheel_spin->wheels[i];
        if (geometry.axle_suspension && geometry.axle_suspension->travel_limits) {
            out.wheels[i]->suspension_travel = body.vehicle->suspension_travel(i);
        }
        if (geometry.wheel_assembly && geometry.wheel_assembly->beam_tread_compliance) {
            out.wheels[i]->beam_tread_patch = guardrail_tread_patch(body, shape,
                geometry.wheel_assembly->beam_tread_compliance->max_compression);
        }
    }
    return out;
}

SweepBody PhysicsWorld::guardrail_vehicle_shell(std::size_t index) const {
    return bodies_[index].upright_sweep();
}

void PhysicsWorld::set_guardrail_loose_wheel(std::size_t index) {
    bodies_[index].guardrail_loose_wheel = true;
}

ReleasedWheel::ReleasedWheel(Vector center, Vector velocity, double yaw, VehicleWheelSpinState spin,
    double yaw_rate, double wheel_diameter, double wheel_width, double mass, double transverse_inertia, double spin_inertia,
    double ground_z, double friction, double rolling_resistance, double release_time)
    : motion({center[0], center[1], center[2] - wheel_diameter / 2}, yaw, {wheel_diameter, wheel_width, wheel_diameter},
        mass, friction, ground_z, release_time), diameter(wheel_diameter), width(wheel_width),
        radius(std::hypot(wheel_diameter, wheel_width) / 2) {
    auto cylinder = std::make_shared<SpatialFrontHull>(mounted_tyre_hull(diameter / 2, width));
    for (auto& point : cylinder->points) point[2] -= diameter / 2;
    motion.set_ground_vertices(std::shared_ptr<const std::vector<Vector>>(cylinder, &cylinder->points));
    hull = std::move(cylinder);
    motion.rebase({}, mass, {transverse_inertia, spin_inertia, transverse_inertia});
    motion.rotate_about_local_axle(spin.angle);
    const double axle_momentum = spin_inertia * spin.rate;
    motion.set_spatial_motion(velocity, {-std::sin(yaw) * axle_momentum, std::cos(yaw) * axle_momentum, transverse_inertia * yaw_rate});
    motion.set_wheel_rolling_resistance(rolling_resistance);
}

SweepBody ReleasedWheel::envelope() const noexcept {
    const auto center = motion.center();
    const auto axes = motion.axes_at();
    const auto axle = axes[1];
    const auto velocity = motion.velocity();
    const double yaw = std::hypot(axle[0], axle[1]) > 1e-8 ? std::atan2(-axle[0], axle[1]) :
        std::atan2(axes[0][1], axes[0][0]);
    const auto extent = [&](double projection) {
        return width * std::abs(projection) + diameter * std::sqrt(std::max(0.0, 1 - projection * projection));
    };
    const double lateral = extent(-std::sin(yaw) * axle[0] + std::cos(yaw) * axle[1]);
    const double height = extent(axle[2]);
    return {center[0], center[1], center[2] - height / 2, yaw, velocity[0], velocity[1], velocity[2],
        motion.angular_velocity()[2], diameter, lateral, height, true, nullptr, 0};
}

SpatialContactShape ReleasedWheel::shape() const noexcept {
    auto box = envelope();
    box.length = box.height = diameter;
    box.width = width;
    return {box, {}, {}, nullptr, {}, hull.get(), {}, nullptr, &motion};
}

void PhysicsWorld::restore_released_wheel(std::size_t index, const ReleasedWheel& motion) {
    auto& body = bodies_[index];
    body.released_wheel = motion;
    body.guardrail_loose_wheel = true;
    body.sync_released_wheel();
}

void PhysicsWorld::set_wheel_release_road(std::size_t index, WheelRoadLocation road) {
    bodies_[index].wheel_release_road = std::move(road);
}

const ReleasedWheel* PhysicsWorld::released_wheel(std::size_t index) const {
    const auto& wheel = bodies_[index].released_wheel;
    return wheel ? &*wheel : nullptr;
}

void PhysicsWorld::refresh_guardrail_chassis_hull(Body& vehicle) {
    vehicle.guardrail_chassis_hull.reset();
    vehicle.profiled_guardrail_chassis.clear();
    if (!vehicle.has_guardrail_suspension()) return;
    const auto& geometry = *vehicle.guardrail_vehicle_geometry;
    const auto& spec = vehicle.vehicle->spec;
    if (geometry.chassis_front_planform && vehicle.curved_front) {
        const double grade = (geometry.chassis_clearance - geometry.chassis_rear_clearance.value_or(geometry.chassis_clearance)) /
            (spec.a + spec.b);
        vehicle.profiled_guardrail_chassis = make_profiled_sprung_chassis(vehicle.upright_sweep(), vehicle.front_hull(),
            vehicle.localized_spatial_crush.empty() ? nullptr : &vehicle.localized_spatial_crush,
            geometry.chassis_clearance - grade * spec.a, grade);
        if (!vehicle.profiled_guardrail_chassis.empty()) return;
    }
    if (!geometry.chassis_rear_clearance || *geometry.chassis_rear_clearance == geometry.chassis_clearance) return;
    vehicle.guardrail_chassis_hull = make_sprung_chassis_hull(spec.a + geometry.chassis_front_extension,
        spec.b + geometry.chassis_rear_extension, geometry.chassis_width, vehicle.state[Height],
        geometry.chassis_end_clearances(spec.a, spec.b));
}

SpatialContactShape PhysicsWorld::sprung_guardrail_chassis(const Body& vehicle) {
    const auto& tyres = *vehicle.vehicle;
    const auto& geometry = *vehicle.guardrail_vehicle_geometry;
    auto body = vehicle.upright_sweep();
    const bool profiled = !vehicle.profiled_guardrail_chassis.empty();
    const double front = profiled ? body.length / 2 : tyres.spec.a + geometry.chassis_front_extension;
    const double rear = profiled ? body.length / 2 : tyres.spec.b + geometry.chassis_rear_extension;
    body.length = front + rear;
    if (!profiled) body.width = geometry.chassis_width;
    body.outline = nullptr;
    body.vertex_count = 0;
    body.front_bands = nullptr;
    SpatialContactShape shape{body};
    const auto clearances = geometry.chassis_end_clearances(tyres.spec.a, tyres.spec.b);
    if (vehicle.guardrail_chassis_hull) shape.front_hull = &*vehicle.guardrail_chassis_hull;
    if (profiled) shape.crush_pieces = &vehicle.profiled_guardrail_chassis;
    // The motion bound must contain the entire authored loft, even at the lowest point of its inclined floor.
    const double floor = profiled ? 0 : std::min(clearances[0], clearances[1]);
    shape.sprung_chassis = SprungChassisPose{-tyres.pitch, tyres.roll, -tyres.pitch_rate, tyres.roll_rate,
        tyres.spec.cg_height, floor, (front - rear) / 2,
        tyres.heave.displacement, tyres.heave.rate, vehicle.mass_center};
    return shape;
}

ContactBody PhysicsWorld::sprung_chassis_contact(const Body& vehicle, double pose_offset) noexcept {
    auto chassis = vehicle.contact();
    const auto& s = vehicle.state;
    if (s[Static] || !(s[InvMass] > 0)) return chassis;
    const auto& v = *vehicle.vehicle;
    const auto axes = sprung_chassis_axes(s[Yaw] + s[YawRate] * pose_offset, -(v.pitch + v.pitch_rate * pose_offset), 0);
    if (pose_offset != 0) {
        chassis.position.x += s[VX] * pose_offset;
        chassis.position.y += s[VY] * pose_offset;
        chassis.tilt_pivot = chassis.position;
    }
    chassis.roll_left = {-axes[0][1], axes[0][0]};
    chassis.roll_axis_vertical = axes[0][2];
    chassis.roll_axis_z = s[Z] + v.spec.cg_height + v.heave.displacement + (s[VZ] + v.heave.rate) * pose_offset;
    chassis.roll_rate = v.roll_rate;
    chassis.inverse_roll_inertia = 1 / v.spec.roll_inertia;
    chassis.guided_pitch_axis = axes[1];
    chassis.guided_pitch_pivot = {chassis.position.x, chassis.position.y, chassis.roll_axis_z};
    chassis.pitch_rate = v.pitch_rate;
    chassis.inverse_pitch_inertia = 1 / v.spec.pitch_inertia;
    if (v.axle_suspension) {
        chassis.vertical_velocity += v.heave.rate;
        chassis.inverse_vertical_mass = 1 / v.sprung_mass();
    }
    return chassis;
}

void PhysicsWorld::apply_sprung_chassis_contact(Body& vehicle, const ContactBody& solved) {
    vehicle.apply(solved);
    auto& v = *vehicle.vehicle;
    v.pitch_rate = solved.pitch_rate;
    v.roll_rate = solved.roll_rate;
    if (v.axle_suspension) v.heave.rate = solved.vertical_velocity - (vehicle.elevation_gradient ? 0 : vehicle.state[VZ]);
    if (v.uses_wheel_constraints()) {
        const auto before = accounting_ ? measure(vehicle) : Balance{};
        v.advance_unsprung_wheels(0);
        if (accounting_) exchange(0, before, measure(vehicle));
    }
}

void PhysicsWorld::solve_sprung_chassis_road(double time, bool defer_involved) {
    for (std::size_t index = 0; index < bodies_.size(); ++index) {
        auto& vehicle = bodies_[index];
        if (!vehicle.has_guardrail_suspension() || !vehicle.vehicle->has_corner_suspension() ||
            vehicle.state[Static] != 0 || (defer_involved && involved_[index])) continue;

        const auto& s = vehicle.state;
        auto& suspension = *vehicle.vehicle;
        std::array<SweepResult, 8> hits;
        auto found = sprung_chassis_flat_road_contacts(sprung_guardrail_chassis(vehicle), s[Z], hits);
        if (!found) continue;

        double depth = 0;
        for (std::size_t i = 0; i < found; ++i) depth = std::max(depth, hits[i].depth);
        if (depth > 0) {
            const auto before = accounting_ ? measure(vehicle) : Balance{};
            suspension.heave.displacement += depth;
            if (suspension.uses_wheel_constraints()) suspension.advance_unsprung_wheels(0);
            if (accounting_) exchange(0, before, measure(vehicle));
            found = sprung_chassis_flat_road_contacts(sprung_guardrail_chassis(vehicle), s[Z], hits);
            rebuild_after_move_ = true;
        }

        ContactBody local[]{{}, sprung_chassis_contact(vehicle)};
        local[0].vertical_velocity = s[VZ];
        auto& chassis = local[1];

        std::array<GroupContact, 8> contacts;
        bool closing = false;
        for (std::size_t i = 0; i < found; ++i) {
            const auto& hit = hits[i];
            auto& contact = contacts[i];
            contact = {0, 1, {hit.x, hit.y}, hit.normal, 0, s[Slide]};
            contact.height = hit.z;
            contact.normal_z = hit.normal_z;
            contact.persistent = true;
            const auto speed = spatial_contact_velocity(chassis, contact.point, contact.height);
            closing |= speed[2] - local[0].vertical_velocity < -1e-8;
        }
        if (!closing) continue;

        solve_contact_group(local, contacts.data(), found, 4 * group_iterations);
        apply_sprung_chassis_contact(vehicle, chassis);
        rebuild_after_move_ = true;
        for (std::size_t i = 0; i < found; ++i) {
            contacts[i].second = index;
            record_road_contact(contacts[i], time);
        }
    }
}

bool PhysicsWorld::guardrail_beam_pair(const Body& beam, const Body& vehicle) const noexcept {
    if (vehicle.released_wheel) return beam.dynamic_guardrail_run && !beam.guardrail_released;
    if (!vehicle.has_guardrail_suspension() || !vehicle.guardrail_vehicle_geometry->released_beam_contacts ||
        vehicle.ragdoll || vehicle.state[Static] != 0) return false;
    if (beam.guardrail_released) return beam.guardrail_roll.has_value();
    return beam.dynamic_guardrail_run && vehicle.vehicle->unsprung_wheels &&
        dynamic_guardrail_runs_[*beam.dynamic_guardrail_run].spec.supported_beam_contacts;
}

SpatialContactShape PhysicsWorld::supported_guardrail_beam(const Body& beam, PlaneVector at, SpatialHullPieces& pieces) const {
    using namespace spatial;
    const auto& s = beam.state;
    const auto& run = dynamic_guardrail_runs_[*beam.dynamic_guardrail_run];
    const auto* curve = beam.guardrail_curve ? &*beam.guardrail_curve : nullptr;
    const PlaneVector along = curve ? curve->along : PlaneVector{std::cos(s[Yaw]), std::sin(s[Yaw])};
    const RailCenter center{{s[X], s[Y], s[Z]}, s[Length], s[Width] / 2};
    const auto end = [&](double offset) {
        auto e = center;
        e.position[0] += offset * along.x;
        e.position[1] += offset * along.y;
        return sample(e, e, along, 0);
    };
    GuardrailProfile straight;
    if (!curve) straight.stations = {end(-s[Length] / 2), end(s[Length] / 2)};
    straight.panel_depth = run.spec.panel_depth;
    const auto& profile = curve ? curve->profile : straight;
    auto bounds = guardrail_envelope(profile, std::atan2(along.y, along.x), s[Height]);
    const auto load = moving_guardrail_load(run, at);
    const auto& a = bodies_[run.mounts[load.first].section].state;
    const auto& b = bodies_[run.mounts[load.second].section].state;
    bounds.vx = (1 - load.fraction) * a[VX] + load.fraction * b[VX];
    bounds.vy = (1 - load.fraction) * a[VY] + load.fraction * b[VY];
    const auto local = [&](Vector p) -> Vector {
        const PlaneVector offset{p[0] - bounds.x, p[1] - bounds.y};
        return {offset.x * along.y - offset.y * along.x, dot(offset, along), p[2] - bounds.z};
    };
    const auto emit = [&](std::size_t first, std::size_t last) {
        const auto& start = profile.stations[first];
        const auto& finish = profile.stations[last];
        std::vector<Vector> points;
        points.reserve(2 * panel_hull.size());
        for (const auto* station : {&start, &finish}) {
            for (const auto& item : panel_hull) points.push_back(local(panel_point(*station, {0, 0, 1}, s[Height], item, profile)));
        }
        SpatialFrontHull hull;
        if (norm(sub(sub(start[0], start[1]), sub(finish[0], finish[1]))) < 1e-10) {
            const auto sweep = sub(points[panel_hull.size()], points[0]);
            if (std::abs(sweep[1]) < 1e-12) return;
            const auto direction = [](Vector axis) { return scale(axis, 1 / norm(axis)); };
            hull.points = std::move(points);
            hull.face_normals.push_back({0, 1, 0});
            hull.edge_directions.push_back(direction(sweep));
            for (std::size_t i = 0; i < panel_hull.size(); ++i) {
                const auto edge = sub(hull.points[(i + 1) % panel_hull.size()], hull.points[i]);
                hull.edge_directions.push_back(direction(edge));
                hull.face_normals.push_back(direction(cross(edge, sweep)));
            }
        } else {
            hull = make_spatial_hull(points);
        }
        if (!hull.points.empty()) pieces.push_back({std::move(hull),
            {first != 0 || profile.joined[0], last + 1 != profile.stations.size() || profile.joined[1]}});
    };
    const auto& stations = profile.stations;
    const auto start = rail_station_center(stations.front()), finish = rail_station_center(stations.back());
    const auto chord = sub(finish, start);
    const auto width = sub(stations.front()[0], stations.front()[1]);
    const bool prismatic = norm(chord) > 1e-8 && std::all_of(stations.begin(), stations.end(), [&](const auto& ring) {
        return norm(sub(sub(ring[0], ring[1]), width)) < 1e-10 &&
            norm(cross(sub(rail_station_center(ring), start), chord)) < 1e-9 * norm(chord);
    });
    if (prismatic) emit(0, stations.size() - 1);
    else for (std::size_t i = 1; i < stations.size(); ++i) emit(i - 1, i);
    // The span runs along local Y so the shared longitudinal caps can be omitted by the SAT witness.
    bounds.yaw -= 1.5707963267948966;
    std::swap(bounds.length, bounds.width);
    return {bounds, {}, {}, nullptr, {}, nullptr, {}, &pieces};
}

SpatialContactShape PhysicsWorld::guardrail_beam_vehicle_part(const Body& vehicle, unsigned part, bool solid_tread) {
    if (part == 4) return sprung_guardrail_chassis(vehicle);
    const auto& v = *vehicle.vehicle;
    const auto& geometry = *vehicle.guardrail_vehicle_geometry;
    const auto shell = vehicle.upright_sweep();
    const bool front = part < 2;
    const double lateral = part % 2 ? -v.spec.track / 2 : v.spec.track / 2;
    const auto offset = rotate({front ? v.spec.a : -v.spec.b, lateral}, shell.yaw);
    const auto travel = v.unloaded_corner_travel(part);
    const double deflection = v.tyre_compression(part);
    const double free_tread = travel.displacement - v.static_tyre_compression(part);
    const double height = shell.z + std::max(0.0, free_tread);
    const bool moving_tread = v.tyre_compliance ? free_tread > 0 || (free_tread == 0 && travel.rate > 0) :
        v.unsprung_wheels || travel.displacement > 0;
    const double vertical = shell.vz + (moving_tread ? travel.rate : 0);
    const auto hub = PlaneVector{shell.x + offset.x, shell.y + offset.y};
    const double yaw = shell.yaw + (front ? v.steer : 0) + v.corners[part].toe;
    SpatialContactShape shape{{hub.x, hub.y, height, yaw, shell.vx - offset.y * shell.yaw_rate,
        shell.vy + offset.x * shell.yaw_rate, vertical, shell.yaw_rate, geometry.wheel_diameter,
        geometry.wheel_width, geometry.wheel_diameter - deflection, true, nullptr, 0}};
    if (solid_tread && !vehicle.guardrail_tyre_hull) {
        vehicle.guardrail_tyre_hull = mounted_tyre_hull(geometry.wheel_diameter / 2, geometry.wheel_width);
    }
    if (vehicle.guardrail_tyre_hull) shape.front_hull = &*vehicle.guardrail_tyre_hull;
    if (deflection > 0) {
        if (!vehicle.compressed_tyre_hulls) vehicle.compressed_tyre_hulls.emplace();
        auto& hull = (*vehicle.compressed_tyre_hulls)[part];
        const double radius = geometry.wheel_diameter / 2;
        if (hull.points.empty() || hull.points.front()[2] != radius - deflection) {
            hull = mounted_tyre_hull(radius, geometry.wheel_width, deflection);
        }
        shape.front_hull = &hull;
    }
    return shape;
}

std::optional<GuardrailSuspensionGeometry::TreadPatch> PhysicsWorld::guardrail_tread_patch(const Body& vehicle,
    const SpatialContactShape& wheel, double maximum_compression) const {
    const auto& tyre = wheel.body;
    const double radius = std::hypot(tyre.length, tyre.width) / 2;
    SweepResult deepest{};
    for (std::size_t i = 0; i < bodies_.size(); ++i) {
        const auto& rail = bodies_[i];
        if (!guardrail_beam_pair(rail, vehicle) || is_guardrail_span_follower(i)) continue;
        const auto& state = rail.state;
        const double reach = rail.guardrail_roll ? rail.guardrail_roll->radius :
            rail.guardrail_curve ? rail.guardrail_curve->radius : std::hypot(state[Length], state[Width]) / 2;
        if (std::hypot(tyre.x - state[X], tyre.y - state[Y]) > reach + radius) continue;
        SpatialHullPieces pieces;
        const auto beam = rail.guardrail_roll ? rail.spatial_box() : supported_guardrail_beam(rail, {tyre.x, tyre.y}, pieces);
        SweepResult hit{};
        if (overlap_spatial_boxes(beam, wheel, hit) && hit.depth > deepest.depth) deepest = hit;
    }
    if (!(deepest.depth > 0)) return std::nullopt;
    const auto xy = rotate(deepest.normal, -tyre.yaw);
    const spatial::Vector normal{xy.x, xy.y, deepest.normal_z.value_or(0)};
    double surface = std::numeric_limits<double>::infinity();
    for (const auto& point : wheel.front_hull->points) surface = std::min(surface, spatial::dot(normal, point));
    const double compression = std::min(deepest.depth, maximum_compression);
    return GuardrailSuspensionGeometry::TreadPatch{normal, surface + compression, compression};
}

std::optional<PhysicsWorld::GuardrailPostImpact> PhysicsWorld::next_guardrail_beam_impact(double horizon, bool overlap) const {
    std::optional<GuardrailPostImpact> first;
    for (std::size_t index = 0; index < bodies_.size(); ++index) {
        const auto& vehicle = bodies_[index];
        const bool loose = vehicle.released_wheel.has_value();
        if ((!loose && (!vehicle.has_guardrail_suspension() || !vehicle.guardrail_vehicle_geometry->released_beam_contacts)) ||
            vehicle.state[Static] != 0 || vehicle.ragdoll) continue;
        const auto& s = vehicle.state;
        double reach = std::hypot(s[VX], s[VY]) * horizon;
        if (loose) {
            reach += vehicle.released_wheel->radius;
        } else {
            const auto& v = *vehicle.vehicle;
            const auto& g = *vehicle.guardrail_vehicle_geometry;
            const bool profiled = !vehicle.profiled_guardrail_chassis.empty();
            const double fore = profiled ? vehicle.shell_length() / 2 : std::max(v.spec.a + g.chassis_front_extension, v.spec.b + g.chassis_rear_extension);
            const double side = std::max(v.spec.track + g.wheel_width, profiled ? s[Width] : g.chassis_width) / 2;
            reach += std::hypot(fore + g.wheel_diameter / 2, side, s[Height]);
        }
        for (std::size_t rail = 0; rail < bodies_.size(); ++rail) {
            const auto& beam = bodies_[rail];
            if (!guardrail_beam_pair(beam, vehicle) || is_guardrail_span_follower(rail)) continue;
            const auto& b = beam.state;
            const double beam_radius = beam.guardrail_roll ? beam.guardrail_roll->radius :
                beam.guardrail_curve ? beam.guardrail_curve->radius : std::hypot(b[Length], b[Width]) / 2;
            if (std::hypot(b[X] - s[X], b[Y] - s[Y]) > reach + beam_radius +
                std::hypot(b[VX], b[VY]) * horizon) continue;
            SpatialHullPieces pieces;
            const auto panel = beam.guardrail_roll ? beam.spatial_box() : supported_guardrail_beam(beam, {s[X], s[Y]}, pieces);
            const auto bounds = beam.guardrail_roll ? beam.guardrail_roll->envelope() : panel.body;
            const double panel_motion = beam.guardrail_roll ?
                beam_radius * spatial::norm(beam.guardrail_roll->motion.angular_velocity()) * horizon : 0;
            for (unsigned part = loose ? 5 : 0; part <= (loose ? 5u : 4u); ++part) {
                if (part < 4 && vehicle.vehicle->corners[part].detached) continue;
                const auto* assembly = part < 4 && vehicle.guardrail_vehicle_geometry->wheel_assembly ?
                    &*vehicle.guardrail_vehicle_geometry->wheel_assembly : nullptr;
                const auto* tread = assembly && assembly->beam_tread_compliance ? &*assembly->beam_tread_compliance : nullptr;
                const std::pair key{Pair{rail, index}, part};
                if (std::find(resolved_guardrail_beam_impacts_.begin(), resolved_guardrail_beam_impacts_.end(),
                    key) != resolved_guardrail_beam_impacts_.end()) continue;
                const auto shape = loose ? vehicle.spatial_box() : guardrail_beam_vehicle_part(vehicle, part);
                if (part < 4) {
                    const auto& tyre = shape.body;
                    const auto offset = rotate({tyre.x - bounds.x, tyre.y - bounds.y}, -bounds.yaw);
                    const double travel = panel_motion + std::hypot(tyre.vx - bounds.vx, tyre.vy - bounds.vy) * horizon;
                    const double radius = std::hypot(tyre.length, tyre.width) / 2 + travel + beam_contact_tolerance;
                    const double vertical = panel_motion + std::abs(tyre.vz - bounds.vz) * horizon + beam_contact_tolerance;
                    if (std::abs(offset.x) > bounds.length / 2 + radius || std::abs(offset.y) > bounds.width / 2 + radius ||
                        tyre.z > bounds.z + bounds.height + vertical || bounds.z > tyre.z + tyre.height + vertical) continue;
                }
                SweepResult hit{};
                if (overlap) {
                    if (!overlap_spatial_boxes(panel, shape, hit)) continue;
                    if (tread) hit.depth -= tread->max_compression;
                    if (hit.depth < beam_projection_threshold || (first && first->hit.depth >= hit.depth)) continue;
                } else if (tread && overlap_spatial_boxes(panel, shape, hit)) {
                    // A loaded patch can still apply force as the wheel moves away from the beam.
                    if (first && first->hit.time == 0) continue;
                } else {
                    if (!sweep_spatial_boxes(panel, shape, first ? first->hit.time : horizon, hit) ||
                        (first && first->hit.time <= hit.time)) continue;
                }
                first = GuardrailPostImpact{key.first, part, hit};
            }
        }
    }
    return first;
}

void PhysicsWorld::solve_guardrail_beam_impact(const GuardrailPostImpact& impact, bool separate) {
    if (impact.part == 5) {
        solve_released_wheel_beam(impact, separate);
        return;
    }
    using namespace spatial;
    const auto [rail_index, vehicle_index] = impact.pair;
    auto& beam = bodies_[rail_index];
    auto& vehicle = bodies_[vehicle_index];
    auto hit = impact.hit;
    const auto& s = vehicle.state;
    SpatialHullPieces pieces;
    auto* motion = beam.guardrail_roll ? &beam.guardrail_roll->motion : nullptr;
    const auto panel = motion ? beam.spatial_box() : supported_guardrail_beam(beam, {s[X], s[Y]}, pieces);
    const auto& assembly = vehicle.guardrail_vehicle_geometry->wheel_assembly;
    const auto* tread = assembly && assembly->beam_tread_compliance ? &*assembly->beam_tread_compliance : nullptr;
    resolved_guardrail_beam_impacts_.emplace_back(impact.pair, impact.part);
    if (!overlap_spatial_boxes(panel, guardrail_beam_vehicle_part(vehicle, impact.part), hit, beam_contact_tolerance)) return;
    const double interval = std::max(0.0, dt_ - elapsed_);
    if (impact.part < 4 && tread && !separate && interval <= 1e-12) return;

    const auto [restitution, friction] = material_for(impact.pair);
    const auto* span = flexible_guardrail_span(rail_index);
    std::vector<SpatialPinJoint> pins;
    if (span && span->bending->spatial) {
        for (std::size_t i = 0; i + 1 < span->sections.size(); ++i) pins.push_back(spatial_guardrail_pin(*span, i));
    }
    ContactBody local[]{beam.contact(), sprung_chassis_contact(vehicle), {}};
    local[2].vertical_velocity = vehicle.state[VZ];
    const auto* run = motion ? nullptr : &dynamic_guardrail_runs_[*beam.dynamic_guardrail_run];
    std::vector<double> rail_rates;
    if (run) {
        rail_rates.reserve(run->mounts.size());
        for (const auto& mount : run->mounts) {
            const auto& node = bodies_[mount.section].state;
            rail_rates.push_back(dot({node[VX], node[VY]}, run->across));
        }
    }
    auto& sprung = *vehicle.vehicle;
    auto& hubs = sprung.unsprung_wheels;
    std::array<GroupContact, 9> contacts;
    std::array<SweepResult, 5> witnesses;
    std::array<unsigned, 5> parts;
    std::array<double, 5> relative;
    std::size_t count = 0;
    const auto add_contact = [&](unsigned part, const SweepResult& witness) {
        const PlaneVector point{witness.x, witness.y};
        auto& contact = contacts[count];
        contact = {0, 1, point, witness.normal, separate ? 0.0 : restitution, friction};
        contact.first_pole = motion;
        contact.height = witness.z;
        contact.normal_z = witness.normal_z.value_or(0);
        contact.persistent = true;
        auto speed = spatial_contact_velocity(local[1], point, witness.z);
        if (part < 4 && hubs) {
            auto& hub = (*hubs)[part];
            contact.second_wheel = UnsprungContact{&hub.rate, 1 / sprung.wheel_assembly_mass, vehicle.state[VZ]};
            const auto& car = local[1];
            speed = {car.velocity.x - car.yaw_rate * (point.y - car.position.y),
                car.velocity.y + car.yaw_rate * (point.x - car.position.x), hub.rate + vehicle.state[VZ]};
            if (auto& spin = sprung.wheel_spin) {
                const auto tyre = guardrail_beam_vehicle_part(vehicle, part).body;
                const Vector axle{-std::sin(tyre.yaw), std::cos(tyre.yaw), 0};
                const auto arm = sub({point.x, point.y, witness.z},
                    {tyre.x, tyre.y, tyre.z + spin->radius - sprung.tyre_compression(part)});
                const auto jacobian = cross(axle, arm);
                auto& wheel = spin->wheels[part];
                contact.second_wheel->spin = UnsprungContact::Spin{&wheel.rate, 1 / spin->spec.inertia, jacobian};
                speed = add(speed, scale(jacobian, wheel.rate));
            }
            if (tread && !separate && interval > 1e-12) {
                contact.normal_compliance = NormalContactCompliance{tread->stiffness, tread->damping,
                    std::max(0.0, witness.depth), tread->max_compression, interval};
            }
        }
        Vector beam_speed{};
        if (run) {
            const auto load = moving_guardrail_load(*run, point);
            const auto node = [&](std::size_t index, double weight) {
                const auto& state = bodies_[run->mounts[index].section].state;
                return GuidedRailContact::Node{&rail_rates[index], weight, 1 / (state[Length] * run->spec.mass_per_length)};
            };
            contact.first_rail = GuidedRailContact{run->across,
                {node(load.first, 1 - load.fraction), node(load.second, load.fraction)}};
            const auto speed = contact.first_rail->velocity();
            beam_speed = {speed.x, speed.y, 0};
        } else {
            beam_speed = motion->velocity_at({witness.x, witness.y, witness.z});
        }
        relative[count] = norm(sub(speed, beam_speed));
        witnesses[count] = witness;
        parts[count++] = part;
    };
    add_contact(impact.part, hit);
    for (unsigned part = 0; part <= 4; ++part) {
        if (part == impact.part || (part < 4 && vehicle.vehicle->corners[part].detached)) continue;
        if (std::find(resolved_guardrail_beam_impacts_.begin(), resolved_guardrail_beam_impacts_.end(),
            std::pair{impact.pair, part}) != resolved_guardrail_beam_impacts_.end()) continue;
        SweepResult witness{};
        if (!overlap_spatial_boxes(panel, guardrail_beam_vehicle_part(vehicle, part), witness, beam_contact_tolerance)) continue;
        if (part < 4 && tread && (separate || interval <= 1e-12) &&
            witness.depth <= tread->max_compression + beam_projection_threshold) continue;
        add_contact(part, witness);
        if (!separate) resolved_guardrail_beam_impacts_.emplace_back(impact.pair, part);
    }
    std::size_t total = count;
    for (std::size_t i = 0; hubs && i < count; ++i) {
        const auto part = parts[i];
        if (part >= 4 || (*hubs)[part].displacement > sprung.wheel_stop_height(part) + 1e-10) continue;
        auto& road = contacts[total++];
        road = {2, 1, contacts[i].point, {}, 0, 0};
        road.height = vehicle.state[Z];
        road.normal_z = 1;
        road.persistent = true;
        road.second_wheel = contacts[i].second_wheel;
        road.second_wheel->spin.reset();
    }
    solve_contact_group(local, contacts.data(), total, group_iterations, nullptr, 0, nullptr, pins.data(), pins.size());
    apply_sprung_chassis_contact(vehicle, local[1]);
    if (motion) beam.sync_guardrail_roll();
    if (run) {
        for (std::size_t i = 0; i < rail_rates.size(); ++i) {
            auto& node = bodies_[run->mounts[i].section].state;
            node[VX] = run->across.x * rail_rates[i];
            node[VY] = run->across.y * rail_rates[i];
        }
    }
    if (span && span->bending->spatial) {
        for (const auto& section : span->sections) bodies_[section.index].sync_guardrail_roll();
    }
    const double allowed_overlap = impact.part < 4 && tread ? tread->max_compression : 0.0;
    if (separate && hit.depth > allowed_overlap + beam_projection_threshold) {
        const auto before_vehicle = accounting_ ? measure(vehicle) : Balance{};
        const auto before_beam = accounting_ ? measure(beam) : Balance{};
        const Vector direction{hit.normal.x, hit.normal.y, hit.normal_z.value_or(0)};
        const double depth = std::min(0.04, hit.depth - allowed_overlap - beam_contact_tolerance);
        const bool wheel = impact.part < 4 && hubs;
        const double vertical_mobility = wheel ? 1 / sprung.wheel_assembly_mass : 1 / sprung.sprung_mass();
        const double inverse_a = beam.state[InvMass];
        const double inverse_b = hubs ? vehicle.state[InvMass] * (1 - direction[2] * direction[2]) +
            vertical_mobility * direction[2] * direction[2] : vehicle.state[InvMass];
        double vehicle_depth = depth;
        if (motion) {
            const auto start = motion->center();
            motion->translate_supported(scale(direction, -depth * inverse_a / (inverse_a + inverse_b)));
            vehicle_depth = std::clamp(depth + dot(sub(motion->center(), start), direction), 0.0, depth);
            beam.sync_guardrail_roll();
        }
        const auto shift = scale(direction, vehicle_depth);
        vehicle.state[X] += shift[0];
        vehicle.state[Y] += shift[1];
        if (wheel) {
            auto& hub = (*hubs)[impact.part];
            hub.displacement = std::max(sprung.wheel_stop_height(impact.part), hub.displacement + shift[2]);
        } else {
            sprung.heave.displacement += shift[2];
        }
        if (sprung.uses_wheel_constraints()) sprung.advance_unsprung_wheels(0);
        if (accounting_) {
            exchange(0, before_vehicle, measure(vehicle));
            exchange(1, before_beam, measure(beam));
        }
    }
    for (std::size_t i = 0; i < count; ++i) {
        const auto& contact = contacts[i];
        const auto& rubber = contact.normal_compliance;
        if (accounting_ && rubber && rubber->elastic_energy_change != 0) {
            exchange(0, {}, {0, -rubber->elastic_energy_change, 0, 0, 0});
        }
        if (contact.normal_impulse <= 0 && (!rubber || rubber->elastic_energy_change == 0)) continue;
        const auto& witness = witnesses[i];
        const Pair owners{guardrail_witness_section(rail_index, {witness.x, witness.y, witness.z}), vehicle_index};
        const double energy = std::max(0.0, contact.dissipated_energy);
        const double closing = std::max(0.0, -contact.initial_normal_speed);
        const bool resting = closing < resting_speed || contact.normal_impulse <= 0;
        const double steel_work = rubber ? rubber->bottoming_work : contact.dissipated_normal_energy;
        if (!resting && motion) fold_released_guardrails(owners, witness, std::clamp(steel_work, 0.0, energy));
        ContactRow row{resting ? 6.0 : 0.0, double(owners.first), double(owners.second), time_ + elapsed_,
            witness.x, witness.y, witness.z, witness.normal.x, witness.normal.y, witness.width, contact.normal_impulse,
            std::abs(contact.tangent_impulse), closing, energy, relative[i], 0,
            motion ? physics_contact_released_guardrail_beam : physics_contact_supported_guardrail_beam, double(parts[i])};
        if (rubber) {
            row[18] = rubber->interval;
            row[19] = std::min(rubber->compression, rubber->limit);
            row[20] = rubber->predicted_compression;
            row[21] = rubber->elastic_energy_change;
            row[22] = rubber->bottoming_work;
        }
        row[26] = contact.normal_z.value_or(0);
        row[27] = 1;
        if (run && parts[i] == 4 && row[26] < 0.5 && !resting && damage_enabled_ &&
            contact.horizontal_work && contact.horizontal_work->energy > 0) {
            impact_damage(row, owners, witness, contact.horizontal_work->energy, contact.horizontal_work->impulse, false);
        }
        output_.insert(output_.end(), row.begin(), row.end());
    }
}

void PhysicsWorld::solve_released_wheel_beam(const GuardrailPostImpact& impact, bool separate) {
    using namespace spatial;
    const auto [rail_index, wheel_index] = impact.pair;
    auto& rail = bodies_[rail_index];
    auto& wheel = bodies_[wheel_index];
    auto& motion = wheel.released_wheel->motion;
    resolved_guardrail_beam_impacts_.emplace_back(impact.pair, impact.part);
    SpatialHullPieces pieces;
    const auto panel = supported_guardrail_beam(rail, {wheel.state[X], wheel.state[Y]}, pieces);
    SweepResult hit{};
    if (!overlap_spatial_boxes(panel, wheel.spatial_box(), hit, beam_contact_tolerance)) return;
    const auto& run = dynamic_guardrail_runs_[*rail.dynamic_guardrail_run];
    const PlaneVector point{hit.x, hit.y};
    const auto load = moving_guardrail_load(run, point);
    const std::array<std::size_t, 2> indices{run.mounts[load.first].section, run.mounts[load.second].section};
    std::array<double, 2> rates{};
    auto node = [&](unsigned i, double weight) {
        const auto& s = bodies_[indices[i]].state;
        rates[i] = dot({s[VX], s[VY]}, run.across);
        const unsigned rate_index = i == 1 && indices[0] == indices[1] ? 0 : i;
        return GuidedRailContact::Node{&rates[rate_index], weight, 1 / (s[Length] * run.spec.mass_per_length)};
    };
    const auto material = material_for(impact.pair);
    GroupContact contact{0, 1, point, hit.normal, separate ? 0.0 : material.restitution, material.friction};
    contact.height = hit.z;
    contact.normal_z = hit.normal_z;
    contact.persistent = true;
    contact.first_rail = GuidedRailContact{run.across, {node(0, 1 - load.fraction), node(1, load.fraction)}};
    contact.second_pole = &motion;
    const auto surface = contact.first_rail->velocity();
    const double relative = norm(sub(motion.velocity_at({hit.x, hit.y, hit.z}), {surface.x, surface.y, 0}));
    ContactBody local[]{rail.contact(), wheel.contact()};
    solve_contact_group(local, &contact, 1, group_iterations);
    for (unsigned i = 0; i < indices.size(); ++i) {
        if (i == 1 && indices[0] == indices[1]) break;
        auto& s = bodies_[indices[i]].state;
        s[VX] = run.across.x * rates[i];
        s[VY] = run.across.y * rates[i];
    }
    if (separate && hit.depth > beam_projection_threshold) {
        const auto before = accounting_ ? measure(wheel) : Balance{};
        const Vector normal{hit.normal.x, hit.normal.y, hit.normal_z.value_or(0)};
        motion.translate_supported(scale(normal, std::min(0.04, hit.depth - beam_contact_tolerance)), true);
        wheel.sync_released_wheel();
        if (accounting_) exchange(0, before, measure(wheel));
    } else {
        wheel.sync_released_wheel();
    }
    if (contact.normal_impulse <= 0) return;
    const double closing = std::max(0.0, -contact.initial_normal_speed);
    const Pair owners{guardrail_witness_section(rail_index, {hit.x, hit.y, hit.z}), wheel_index};
    ContactRow row{closing < resting_speed ? 6.0 : 0.0, double(owners.first), double(owners.second), time_ + elapsed_,
        hit.x, hit.y, hit.z, hit.normal.x, hit.normal.y, hit.width, contact.normal_impulse, contact.tangent_impulse,
        closing, std::max(0.0, contact.dissipated_energy), relative, 0, physics_contact_supported_guardrail_beam, 5};
    row[26] = hit.normal_z.value_or(0);
    row[27] = 1;
    output_.insert(output_.end(), row.begin(), row.end());
}

std::optional<PhysicsWorld::GuardrailPostImpact> PhysicsWorld::next_guardrail_post_impact(double horizon) const {
    if (guardrail_post_colliders_.empty()) return std::nullopt;
    std::optional<GuardrailPostImpact> first;
    for (std::size_t index = 0; index < bodies_.size(); ++index) {
        const auto& vehicle = bodies_[index];
        if (vehicle.state[Static]) continue;
        if (vehicle.guardrail_loose_wheel) {
            auto wheel = vehicle.upright_sweep();
            const double radius = wheel.height / 2;
            for (const auto& collider : guardrail_post_colliders_) {
                const Pair pair{collider.section, index};
                constexpr unsigned loose_part = 5;
                if (std::find(resolved_guardrail_post_impacts_.begin(), resolved_guardrail_post_impacts_.end(),
                    std::pair{pair, loose_part}) != resolved_guardrail_post_impacts_.end()) continue;
                if (collider.direct_motion && std::any_of(guardrail_post_contacts_.begin(), guardrail_post_contacts_.end(),
                    [&](const auto& active) { return active.impact.pair.first == collider.section; })) continue;
                const bool stump = bodies_[collider.section].guardrail_post_failed;
                if (collider.soil_pivot_depth && !stump) {
                    SweepResult hit;
                    const auto tyre = vehicle.released_wheel ? vehicle.spatial_box() : SpatialContactShape{wheel};
                    if (sweep_spatial_boxes(collider.spatial_shape(), tyre, first ? first->hit.time : horizon, hit) &&
                        hit.z >= collider.shape.z - 1e-6 && (!first || hit.time < first->hit.time)) {
                        first = GuardrailPostImpact{pair, loose_part, hit};
                    }
                    continue;
                }
                const double low = std::max(wheel.z, collider.shape.z);
                const double high = std::min(wheel.z + wheel.height, collider.shape.z + collider.shape.height);
                auto post = stump ? collider.shape : collider.current_shape((low + high) / 2);
                if (stump) post.height = collider.stump_height;
                if (vehicle.released_wheel) {
                    SweepResult hit;
                    if (post.height > 0 && sweep_spatial_boxes({post}, vehicle.spatial_box(), first ? first->hit.time : horizon, hit) &&
                        (!first || hit.time < first->hit.time)) first = GuardrailPostImpact{pair, loose_part, hit};
                    continue;
                }
                const double top = std::min(high, post.z + post.height);
                if (low >= top || post.height <= 0) continue;
                const double center = wheel.z + radius;
                const double offset = std::clamp(center, low, top) - center;
                auto patch = wheel;
                patch.length = 2 * std::sqrt(std::max(0.0, (radius + offset) * (radius - offset)));
                patch.z = low;
                patch.height = top - low;
                SweepResult hit;
                if (sweep_shape(post, {}, patch, {}, first ? first->hit.time : horizon, hit) &&
                    (!first || hit.time < first->hit.time)) first = GuardrailPostImpact{pair, loose_part, hit};
            }
            continue;
        }
        if (!vehicle.vehicle || !vehicle.guardrail_vehicle_geometry) continue;
        const auto& tyres = *vehicle.vehicle;
        const auto& s = vehicle.state;
        const auto& geometry = *vehicle.guardrail_vehicle_geometry;
        const auto shell = vehicle.upright_sweep();
        const double diameter = geometry.wheel_diameter;
        const double radius = diameter / 2;
        const bool profiled = !vehicle.profiled_guardrail_chassis.empty();
        const double half_width = std::max(tyres.spec.track + geometry.wheel_width, profiled ? s[Width] : geometry.chassis_width) / 2;
        const double chassis_front = profiled ? vehicle.shell_length() / 2 : tyres.spec.a + geometry.chassis_front_extension;
        const double chassis_rear = profiled ? vehicle.shell_length() / 2 : tyres.spec.b + geometry.chassis_rear_extension;
        const double wheel_reach = std::max(tyres.spec.a, tyres.spec.b) + radius;
        const double vertical_reach = vehicle.has_guardrail_suspension()
            ? std::max(tyres.spec.cg_height, s[Height] - tyres.spec.cg_height) : 0;
        const double reach = std::hypot(std::max({wheel_reach, chassis_front, chassis_rear}), half_width, vertical_reach) +
            horizon * std::hypot(shell.vx, shell.vy);
        for (const auto& collider : guardrail_post_colliders_) {
            const Pair pair{collider.section, index};
            const auto& section = bodies_[collider.section];
            const bool pivoted = collider.soil_pivot_depth && !section.guardrail_post_failed;
            const bool sloped = collider.reference_height && !section.guardrail_post_failed;
            const double mid_height = collider.shape.z + collider.shape.height / 2;
            auto post = section.guardrail_post_failed ? collider.shape :
                collider.current_shape(sloped ? std::optional{mid_height} : std::nullopt);
            if (section.guardrail_post_failed) post.height = collider.stump_height;
            const double extra_reach = pivoted ? post.height + *collider.soil_pivot_depth +
                std::hypot(post.x - collider.shape.x, post.y - collider.shape.y) :
                sloped ? std::hypot(post.x - collider.shape.x, post.y - collider.shape.y) : 0;
            if (post.height <= 0 ||
                std::hypot(post.x - shell.x, post.y - shell.y) > reach + std::hypot(post.length, post.width) / 2 +
                    extra_reach + (sloped ? 2 : 1) * horizon * std::hypot(post.vx, post.vy)) continue;
            const auto skip_part = [&](unsigned part) {
                if (collider.direct_motion && std::any_of(guardrail_post_contacts_.begin(), guardrail_post_contacts_.end(),
                    [&](const auto& contact) { return contact.impact.pair.first == collider.section; })) return true;
                return std::find(resolved_guardrail_post_impacts_.begin(), resolved_guardrail_post_impacts_.end(),
                    std::pair{pair, part}) != resolved_guardrail_post_impacts_.end();
            };
            const auto sweep_part = [&](unsigned part, PlaneVector center, double bottom, double top,
                double length, double width, double steer) {
                if (skip_part(part)) return;
                const auto offset = rotate(center, s[Yaw]);
                const double wheel_rate = tyres.unsprung_wheels && part < 4 ?
                    (tyres.tyre_compliance ? guardrail_beam_vehicle_part(vehicle, part).body.vz - shell.vz :
                        (*tyres.unsprung_wheels)[part].rate) : 0;
                const SweepBody shape{shell.x + offset.x, shell.y + offset.y, bottom, s[Yaw] + steer,
                    shell.vx - offset.y * s[YawRate], shell.vy + offset.x * s[YawRate], s[VZ] + wheel_rate, s[YawRate],
                    length, width, top - bottom, true, nullptr, 0};
                SweepResult hit;
                const auto slice = sloped ? collider.current_shape((bottom + top) / 2) : post;
                if (sweep_shape(slice, {}, shape, {}, first ? first->hit.time : horizon, hit) &&
                    (!first || hit.time < first->hit.time)) first = GuardrailPostImpact{pair, part, hit};
            };
            for (unsigned part = 0; part < tyres.corners.size(); ++part) {
                if (tyres.corners[part].detached) continue;
                if (pivoted) {
                    SweepResult hit;
                    if (!skip_part(part) && sweep_spatial_boxes(collider.spatial_shape(), guardrail_beam_vehicle_part(vehicle, part, true),
                        first ? first->hit.time : horizon, hit) && hit.z >= collider.shape.z - 1e-6 &&
                        (!first || hit.time < first->hit.time)) first = GuardrailPostImpact{pair, part, hit};
                    continue;
                }
                const double compression = tyres.tyre_compression(part);
                const double hub_offset = tyres.unsprung_wheels ? (*tyres.unsprung_wheels)[part].displacement : 0;
                const double base = s[Z] + (tyres.tyre_compliance ?
                    std::max(0.0, hub_offset - tyres.static_tyre_compression(part)) : hub_offset);
                const double low = std::max(base, post.z), high = std::min(base + diameter - compression, post.z + post.height);
                if (low >= high) continue;
                // A vertical post sees the widest slice of the tyre's circular sidewall within the overlapping height.
                const double wheel_center = base + radius - compression;
                double offset = std::clamp(wheel_center, low, high) - wheel_center;
                if (compression > 0 && offset < 0) offset *= radius / (radius - compression);
                const double length = 2 * std::sqrt(std::max(0.0, (radius + offset) * (radius - offset)));
                const bool front = part < 2, left = part % 2 == 0;
                sweep_part(part, {front ? tyres.spec.a : -tyres.spec.b, (left ? 1 : -1) * tyres.spec.track / 2},
                    low, high, length, geometry.wheel_width, front ? tyres.steer + tyres.corners[part].toe : tyres.corners[part].toe);
            }
            if (section.guardrail_post_failed && geometry.chassis_width > 0) {
                if (vehicle.has_guardrail_suspension()) {
                    if (std::find(resolved_guardrail_post_impacts_.begin(), resolved_guardrail_post_impacts_.end(),
                        std::pair{pair, 4u}) != resolved_guardrail_post_impacts_.end()) continue;
                    SweepResult hit;
                    if (sweep_spatial_boxes({post}, sprung_guardrail_chassis(vehicle), first ? first->hit.time : horizon, hit) &&
                        (!first || hit.time < first->hit.time)) first = GuardrailPostImpact{pair, 4, hit};
                } else {
                    const double floor = s[Z] + geometry.chassis_clearance;
                    sweep_part(4, {(chassis_front - chassis_rear) / 2, 0}, floor, s[Z] + s[Height],
                        chassis_front + chassis_rear, geometry.chassis_width, 0);
                }
            }
        }
    }
    return first;
}

void PhysicsWorld::solve_guardrail_post_impact(const GuardrailPostImpact& impact) {
    const auto [section_index, vehicle_index] = impact.pair;
    auto& section = bodies_[section_index];
    auto& vehicle = bodies_[vehicle_index];
    if (impact.part < 4 && vehicle.vehicle->corners[impact.part].detached) return;
    auto hit = impact.hit;
    const auto post = std::find_if(guardrail_post_colliders_.begin(), guardrail_post_colliders_.end(),
        [&](const auto& collider) { return collider.section == section_index; });
    if (post == guardrail_post_colliders_.end()) return;
    const bool stump = section.guardrail_post_failed;
    if (stump && post->stump_height <= 0) return;
    if (hit.normal_z) {
        const bool pivoted = post->soil_pivot_depth && !stump;
        auto shape = stump || !post->reference_height ? post->shape : post->current_shape(hit.z);
        if (stump) shape.height = post->stump_height;
        const auto moving = vehicle.released_wheel ? vehicle.spatial_box() : vehicle.guardrail_loose_wheel
            ? SpatialContactShape{vehicle.upright_sweep()}
            : pivoted && impact.part < 4 ? guardrail_beam_vehicle_part(vehicle, impact.part, true) : sprung_guardrail_chassis(vehicle);
        const auto fixed_shape = pivoted ? post->spatial_shape() : SpatialContactShape{shape};
        if (!overlap_spatial_boxes(fixed_shape, moving, hit, 0.0002) || (pivoted && hit.z < shape.z - 1e-6)) return;
    }
    resolved_guardrail_post_impacts_.emplace_back(impact.pair, impact.part);
    if (start_guardrail_post_contact(GuardrailPostImpact{impact.pair, impact.part, hit}, *post)) return;
    const PlaneVector point{hit.x, hit.y};
    const ContactBody fixed{point, {}, 0, 0, 0};
    auto* loose = vehicle.released_wheel ? &vehicle.released_wheel->motion : nullptr;
    const bool sprung = hit.normal_z && vehicle.has_guardrail_suspension();
    const auto moving = sprung ? sprung_chassis_contact(vehicle) : vehicle.contact();
    const spatial::Vector normal{hit.normal.x, hit.normal.y, hit.normal_z.value_or(0)};
    ContactResult result{};
    if (hit.normal_z) {
        const spatial::Vector witness{hit.x, hit.y, hit.z};
        const double approach = -spatial::dot(loose ? loose->velocity_at(witness) :
            spatial_contact_velocity(moving, point, hit.z), normal);
        const double mobility = loose ? loose->inverse_mass_at(witness, normal, normal) :
            contact_point_inverse_mass(moving, point, hit.z, normal, normal);
        if (!(approach > 0 && mobility > 0)) return;
        result.normal_impulse = approach / mobility;
        result.closing_speed = approach;
        result.dissipated_energy = 0.5 * result.normal_impulse * approach;
        result.second = moving;
        if (!loose) apply_contact_point_impulse(result.second, point, hit.z, spatial::scale(normal, result.normal_impulse));
    } else {
        result = solve_contact_impulse(fixed, moving, point, hit.normal, 0, 0, hit.z);
    }
    if (!(result.normal_impulse > 0)) return;
    double post_work = std::numeric_limits<double>::infinity();
    bool separate_wheel = false, stump_failed = false;
    double force = 0, limit = 0, stored_post_energy = 0;
    if (stump && section.guardrail_support_lost() && post->stump_failure_work) {
        post_work = *post->stump_failure_work;
    } else if (section.guardrail_post && !stump) {
        const auto& post = *section.guardrail_post;
        const bool detached = section.guardrail_post_connector_failed;
        const auto* curve = detached && post.spec.force_displacement_curve ? &*post.spec.force_displacement_curve : post.rail_curve();
        if (curve && post.spec.curve_end_fractures) {
            const auto& last = curve->points.back();
            force = last.force;
            limit = last.displacement;
            const double displacement = section.guardrail_post_connector_failed ? 0 : std::min(limit,
                std::hypot(section.state[X] - post.anchor.x, section.state[Y] - post.anchor.y));
            const double peak = std::clamp(section.guardrail_post_peak / (detached ? post.rail_height_ratio : 1), displacement, limit);
            const double stiffness = detached ? post.spec.stiffness : post.rail_stiffness();
            const double elastic = curve->elastic_displacement(displacement, peak, stiffness);
            const double peak_elastic = curve->force(peak) / stiffness;
            stored_post_energy = 0.5 * stiffness * elastic * elastic;
            post_work = curve->work(peak, limit) + 0.5 * stiffness * (peak_elastic - elastic) * (peak_elastic + elastic);
        } else if (!curve) {
            force = post.spec.failure_force;
            const auto stiffness = post.spec.stiffness;
            limit = force / stiffness;
            const double displacement = section.guardrail_post_connector_failed ? 0 : std::min(limit,
                std::hypot(section.state[X] - post.anchor.x, section.state[Y] - post.anchor.y));
            const double lost_stiffness = section.guardrail_post_connector_failed ? stiffness :
                stiffness - post.spec.fractured_stiffness.value_or(0);
            stored_post_energy = 0.5 * (lost_stiffness * displacement) * displacement;
            post_work = 0.5 * lost_stiffness * (limit - displacement) * (limit + displacement);
        }
    }
    double required_work = post_work;
    if (impact.part < 4) {
        const auto& assembly = vehicle.guardrail_vehicle_geometry->wheel_assembly;
        if (assembly && assembly->separation_work > 0 && assembly->separation_work < required_work &&
            guardrail_wheel_split(vehicle, impact.part)) {
            required_work = assembly->separation_work;
        }
    }
    const double available = result.normal_impulse * result.closing_speed / 2;
    if (available > 0 && std::isfinite(required_work) && available >= required_work) {
        // Limit the impulse to the work required by the component that fails first.
        const double fraction = required_work / available;
        const double impulse_fraction = fraction / (1 + std::sqrt(std::max(0.0, 1 - fraction)));
        result.normal_impulse *= impulse_fraction;
        result.dissipated_energy = required_work;
        result.second = moving;
        if (!loose) apply_contact_point_impulse(result.second, point, hit.z, spatial::scale(normal, result.normal_impulse));
        separate_wheel = required_work < post_work;
        if (!separate_wheel && stump) {
            post->stump_height = 0;
            stump_failed = true;
        } else if (!separate_wheel) {
            if (section.guardrail_post && section.guardrail_post->spec.force_displacement_curve) section.guardrail_post_peak = limit;
            fail_guardrail_supports({{section.id, std::nullopt, 0, force, limit, false, stored_post_energy}}, time_ + elapsed_);
            guardrail_post_failures_.back().position = {hit.x, hit.y, hit.z};
        }
    }
    if (loose) {
        loose->apply_impulse({hit.x, hit.y, hit.z}, spatial::scale(normal, result.normal_impulse));
        vehicle.sync_released_wheel();
    } else if (sprung) apply_sprung_chassis_contact(vehicle, result.second);
    else vehicle.apply(result.second);
    ContactRow row{0, double(section_index), double(vehicle_index), time_ + elapsed_,
        hit.x, hit.y, hit.z, hit.normal.x, hit.normal.y, hit.width, result.normal_impulse, 0,
        result.closing_speed, result.dissipated_energy, std::hypot(moving.velocity.x, moving.velocity.y), 0,
        physics_contact_guardrail_post, static_cast<double>(impact.part), stump_failed ? 1.0 : 0.0};
    if (hit.normal_z) {
        row[26] = *hit.normal_z;
        row[27] = 1;
    }
    output_.insert(output_.end(), row.begin(), row.end());
    if (separate_wheel) separate_guardrail_wheel(vehicle_index, impact.part, time_ + elapsed_);
}

bool PhysicsWorld::start_guardrail_post_contact(const GuardrailPostImpact& impact, const GuardrailPostCollider& post) {
    const auto& [post_index, vehicle_index] = impact.pair;
    const auto& section = bodies_[post_index];
    const auto& vehicle = bodies_[vehicle_index];
    const bool loose = impact.part == 5 && vehicle.guardrail_loose_wheel;
    if (!post.direct_motion || section.guardrail_post_failed || (impact.part >= 4 && !loose) ||
        (!post.soil_pivot_depth && std::abs(impact.hit.normal_z.value_or(0)) > 1e-8) ||
        (section.dynamic_guardrail_run && !section.guardrail_post_connector_failed)) return false;
    const auto& hit = impact.hit;
    if (post.soil_pivot_depth && !vehicle.released_wheel && !vehicle.has_guardrail_suspension() &&
        std::hypot(hit.normal.x, hit.normal.y) < 1e-8) return false;
    const PlaneVector axis{std::cos(post.shape.yaw), std::sin(post.shape.yaw)};
    const double projection = -dot(axis, hit.normal);
    const bool biaxial = section.guardrail_post->spec.force_displacement_curve.has_value();
    if (post.soil_pivot_depth) {
        const auto load = post.pivot_load(hit);
        const double length = std::hypot(load.x, load.y);
        if (length < 1e-9 || (!biaxial && std::abs(load.x) < 0.85 * length)) return false;
    } else if (!biaxial && std::abs(projection) < 0.85) return false;
    const double load_scale = post.load_scale(hit.z);
    if (load_scale <= 0) return false;
    const auto moving = vehicle.has_guardrail_suspension() ? sprung_chassis_contact(vehicle) : vehicle.contact();
    const auto* wheel = vehicle.released_wheel ? &vehicle.released_wheel->motion : nullptr;
    auto v = wheel ? wheel->velocity_at({hit.x, hit.y, hit.z}) :
        spatial_contact_velocity(moving, {hit.x, hit.y}, hit.z);
    if (post.soil_pivot_depth && impact.part < 4 && vehicle.vehicle->unsprung_wheels) {
        v[2] = guardrail_beam_vehicle_part(vehicle, impact.part).body.vz;
    }
    const auto current = post.current_shape(hit.z);
    const double closing = post.soil_pivot_depth ? spatial::dot(
        spatial::sub(post.spatial_shape().tilt_pivot->velocity_at({hit.x, hit.y, hit.z}), v),
        {hit.normal.x, hit.normal.y, hit.normal_z.value_or(0)}) :
        (current.vx - v[0]) * hit.normal.x + (current.vy - v[1]) * hit.normal.y;
    if (closing <= 0) return false;
    const auto& s = vehicle.state;
    guardrail_post_contacts_.push_back({impact, {section.id, vehicle.id},
        rotate({hit.x - s[X], hit.y - s[Y]}, -s[Yaw]), 0, 0, 0, 0, closing, std::hypot(s[VX], s[VY]),
        load_scale * std::hypot(post.direct_motion->weak.displacement, post.direct_motion->strong.displacement),
        wheel ? std::optional{hit.z - wheel->center()[2]} : std::nullopt});
    if (post.soil_pivot_depth) {
        const auto axes = post.spatial_shape().tilt_pivot->axes(post.shape.yaw);
        const spatial::Vector normal{hit.normal.x, hit.normal.y, hit.normal_z.value_or(0)};
        auto& contact = guardrail_post_contacts_.back();
        contact.post_local_normal = spatial::Vector{
            spatial::dot(normal, axes[0]), spatial::dot(normal, axes[1]), spatial::dot(normal, axes[2])};
        const auto tyre = impact.part < 4 ? guardrail_beam_vehicle_part(vehicle, impact.part).body :
            vehicle.released_wheel ? vehicle.released_wheel->envelope() : vehicle.upright_sweep();
        contact.tyre_height_offset = hit.z - tyre.z;
    }
    return true;
}

void PhysicsWorld::advance_guardrail_post_contacts(double dt) {
    for (auto& post : guardrail_post_colliders_) {
        auto& section = bodies_[post.section];
        if (!post.direct_motion || !section.guardrail_post || section.guardrail_post_failed) continue;
        if (post.direct_start_time && time_ + elapsed_ + 1e-12 < *post.direct_start_time) continue;
        if (post.reference_height && section.dynamic_guardrail_run && !section.guardrail_post_connector_failed) continue;
        auto& motion = *post.direct_motion;
        const auto& source = section.guardrail_post->spec;
        const auto& spec = *source.geometry->weak_axis_contact;
        const auto& strong = source.force_displacement_curve;
        const auto make_node = [&](const GuardrailPostCurve& curve, const GuardrailPostAxisMotion& state) {
            return GuardrailDynamicSection{spec.mass, 0, spec.damping, state.displacement, state.velocity,
                curve.unloading_stiffness(), std::nullopt, GuardrailDynamicSection::PostLoading{&curve, state.peak}};
        };
        std::vector<GuardrailDynamicSection> nodes{make_node(spec.curve, motion.weak)};
        const std::vector<double> joints(strong ? 1 : 0, 0);
        if (strong) nodes.push_back(make_node(*strong, motion.strong));
        const auto fracture_axis = [&]() -> std::optional<std::size_t> {
            if (nodes[0].post_loading->peak >= spec.curve.points.back().displacement) return 0;
            if (strong && source.curve_end_fractures && nodes[1].post_loading->peak >= strong->points.back().displacement) return 1;
            return std::nullopt;
        };
        auto active = std::find_if(guardrail_post_contacts_.begin(), guardrail_post_contacts_.end(),
            [&](const auto& contact) { return contact.impact.pair.first == post.section; });
        if (active != guardrail_post_contacts_.end()) {
            const auto& vehicle = bodies_[active->impact.pair.second];
            const unsigned part = active->impact.part;
            const bool present = part < 4 ? vehicle.vehicle && !vehicle.vehicle->corners[part].detached : vehicle.guardrail_loose_wheel;
            if (vehicle.state[Static] || !present) {
                guardrail_post_contacts_.erase(active);
                active = guardrail_post_contacts_.end();
            }
        }
        if (active == guardrail_post_contacts_.end() && std::all_of(nodes.begin(), nodes.end(), [](const auto& node) {
            const auto& state = *node.post_loading;
            return node.velocity == 0 && state.curve->elastic_displacement(node.displacement, state.peak, node.post_stiffness) == 0;
        })) continue;

        GuardrailDynamicContact contact{};
        ContactBody moving{}, response{};
        Body* vehicle = nullptr;
        PoleFall* spatial_wheel = nullptr;
        spatial::Vector spatial_witness{}, spatial_normal{};
        SweepResult contact_witness{};
        double hub_response = 0;
        double wheel_failure_compression = std::numeric_limits<double>::infinity();
        double wheel_work = 0;
        const PlaneVector axis{std::cos(post.shape.yaw), std::sin(post.shape.yaw)};
        std::function<bool(double, double, double)> beyond_edge;
        if (active != guardrail_post_contacts_.end()) {
            auto& hit = contact_witness;
            hit = active->impact.hit;
            vehicle = &bodies_[active->impact.pair.second];
            if (active->impact.part < 4) {
                const auto& assembly = vehicle->guardrail_vehicle_geometry->wheel_assembly;
                if (assembly && assembly->separation_work > 0 && guardrail_wheel_split(*vehicle, active->impact.part)) {
                    wheel_work = assembly->separation_work;
                    wheel_failure_compression = std::sqrt(wheel_work) * std::sqrt(2 / spec.contact_stiffness);
                }
            }
            const auto& s = vehicle->state;
            const double half = dt / 2;
            const double yaw = s[Yaw] - half * s[YawRate];
            const auto arm = rotate(active->witness, yaw);
            const PlaneVector point{s[X] - half * s[VX] + arm.x, s[Y] - half * s[VY] + arm.y};
            const auto wheel = active->impact.part < 4 ? guardrail_beam_vehicle_part(*vehicle, active->impact.part).body :
                vehicle->released_wheel ? vehicle->released_wheel->envelope() : vehicle->upright_sweep();
            if (const auto& normal = active->post_local_normal) {
                using namespace spatial;
                const auto axes = post.spatial_shape().tilt_pivot->axes(post.shape.yaw);
                const auto current = add(scale(axes[0], (*normal)[0]), add(scale(axes[1], (*normal)[1]), scale(axes[2], (*normal)[2])));
                hit.normal = {current[0], current[1]};
                hit.normal_z = current[2];
                hit.x = point.x;
                hit.y = point.y;
                hit.z = wheel.z - half * wheel.vz + active->tyre_height_offset;
            }
            if (vehicle->has_guardrail_suspension()) moving = sprung_chassis_contact(*vehicle, -half);
            else {
                moving = vehicle->contact();
                moving.position = {s[X] - half * s[VX], s[Y] - half * s[VY]};
            }
            const spatial::Vector normal{hit.normal.x, hit.normal.y, post.soil_pivot_depth ? hit.normal_z.value_or(0) : 0};
            spatial_normal = normal;
            auto chassis_normal = normal;
            if (normal[2] != 0 && active->impact.part < 4 && vehicle->vehicle->unsprung_wheels) {
                chassis_normal[2] = 0;
                hub_response = normal[2] / vehicle->vehicle->wheel_assembly_mass;
            }
            if (vehicle->released_wheel) {
                spatial_wheel = &vehicle->released_wheel->motion;
                // Use the end-of-drift rigid pose for the impulse and its mobility.
                const auto offset = rotate(active->witness, s[Yaw]);
                spatial_witness = {s[X] + offset.x, s[Y] + offset.y,
                    spatial_wheel->center()[2] + active->loose_wheel_height_offset.value_or(0)};
                if (post.soil_pivot_depth) {
                    hit.x = spatial_witness[0];
                    hit.y = spatial_witness[1];
                    hit.z = spatial_witness[2];
                }
            }
            const double inverse = spatial_wheel ? spatial_wheel->inverse_mass_at(spatial_witness, normal, normal) :
                contact_point_inverse_mass(moving, point, hit.z, chassis_normal, chassis_normal) + normal[2] * hub_response;
            auto speed = spatial_wheel ? spatial_wheel->velocity_at(spatial_witness) :
                spatial_contact_velocity(moving, point, hit.z);
            if (hub_response != 0) speed[2] = guardrail_beam_vehicle_part(*vehicle, active->impact.part).body.vz;
            contact = {{{{0, -dot(hit.normal, axis)}, {}}}, 1 / inverse, spec.contact_stiffness,
                -spatial::dot(speed, normal), active->compression};
            if (strong) {
                contact.load[1] = {1, -dot(hit.normal, {-axis.y, axis.x})};
                contact.orthogonal_load = true;
            }
            if (post.soil_pivot_depth) {
                // The same point-velocity derivatives define both gap closure and generalized force.
                const auto load = post.pivot_load(hit);
                contact.load[0].projection = load.x;
                if (strong) contact.load[1].projection = load.y;
                contact.load_scale = std::hypot(load.x, strong ? load.y : 0);
            } else {
                contact.load_scale = post.load_scale(hit.z);
                for (auto& point_load : contact.load) point_load.projection *= contact.load_scale;
            }
            response = moving;
            apply_contact_point_impulse(response, point, hit.z, chassis_normal);

            const PlaneVector wheel_offset = rotate({wheel.x - s[X], wheel.y - s[Y]}, -s[Yaw]);
            const auto post_shape = post.current_shape(hit.z);
            const double horizontal = std::hypot(hit.normal.x, hit.normal.y);
            const PlaneVector tangent = post.soil_pivot_depth && horizontal > 1e-8 ?
                PlaneVector{-hit.normal.y / horizontal, hit.normal.x / horizontal} : PlaneVector{-hit.normal.y, hit.normal.x};
            const double steer = wheel.yaw - s[Yaw];
            const double approach = contact.approach_velocity;
            const auto half_width = [tangent](double angle, double length, double width) {
                const auto direction = rotate(tangent, -angle);
                return (std::abs(direction.x) * length + std::abs(direction.y) * width) / 2;
            };
            beyond_edge = [&, wheel, wheel_offset, post_shape, tangent, steer, half_width, approach](double span, double travel, double) {
                if (post.soil_pivot_depth && contact.load_scale < 1e-9) return true;
                const auto& s = vehicle->state;
                const double drift = contact.effective_mass * (span * approach - travel);
                const double angle = s[Yaw] + (span - dt) * s[YawRate] + (response.yaw_rate - moving.yaw_rate) * drift;
                const auto offset = rotate(wheel_offset, angle);
                const PlaneVector point{s[X] + (span - dt) * s[VX] + offset.x + (response.velocity.x - moving.velocity.x) * drift,
                    s[Y] + (span - dt) * s[VY] + offset.y + (response.velocity.y - moving.velocity.y) * drift};
                const PlaneVector relative{point.x - post_shape.x - span * post_shape.vx, point.y - post_shape.y - span * post_shape.vy};
                const double bottom = wheel.z + (span - dt) * wheel.vz;
                return bottom > post_shape.z + post_shape.height || bottom + wheel.height < post_shape.z ||
                    std::abs(dot(relative, tangent)) > half_width(angle + steer, wheel.length, wheel.width) +
                        half_width(post_shape.yaw, post_shape.length, post_shape.width) + 0.0002;
            };
        }

        const auto initial = nodes;
        const auto initial_contact = contact;
        const auto solve = [&](double span) {
            nodes = initial;
            contact = initial_contact;
            return vehicle ? advance_guardrail_contact_to_edge(nodes, joints, span, contact, beyond_edge) :
                advance_guardrail_dynamics(nodes, joints, span);
        };
        const auto wheel_limit = [&](const GuardrailDynamicStep& step) {
            return step.peak_compression >= wheel_failure_compression;
        };
        const auto locate_limit = [](double& span, const auto& advance, const auto& reached) {
            auto result = advance(span);
            if (!reached(result)) return result;
            double lower = 0;
            while (span - lower > 1e-11) {
                const double trial = lower + (span - lower) / 2;
                if (reached(advance(trial))) span = trial;
                else lower = trial;
            }
            return advance(span);
        };
        double span = dt;
        const auto result = locate_limit(span, solve, [&](const auto& step) { return fracture_axis() || wheel_limit(step); });
        const auto record_cracks = [&](const GuardrailDynamicStep& step, double offset) {
            for (const auto& crack : step.post_cracks) {
                mark_guardrail_post_crack(post.section, crack.section == 0 ? GuardrailPostAxis::weak : GuardrailPostAxis::strong,
                    crack, time_ + elapsed_ + offset, {post.shape.x, post.shape.y, post.shape.z});
            }
        };
        record_cracks(result, 0);
        auto fracture = fracture_axis();
        const bool separates_wheel = !fracture && wheel_limit(result);
        const auto save_motion = [&](std::size_t i) {
            const auto& node = nodes[i];
            const auto& loading = *node.post_loading;
            const bool capped = fracture == i;
            const double peak = capped ? loading.curve->points.back().displacement : loading.peak;
            const double elastic = loading.curve->elastic_displacement(node.displacement, loading.peak, node.post_stiffness);
            const double velocity = std::abs(node.velocity) < 1e-6 && elastic < 1e-10 ? 0 : node.velocity;
            return GuardrailPostAxisMotion{node.displacement, velocity, peak};
        };
        motion.weak = save_motion(0);
        if (strong) motion.strong = save_motion(1);
        std::optional<GuardrailPostImpact> wheel_release;
        if (vehicle) {
            auto& s = vehicle->state;
            const double approach = initial_contact.approach_velocity;
            const double remaining = dt - span;
            const double drift = initial_contact.effective_mass * (span * approach - result.vehicle_travel) +
                (separates_wheel ? 0 : result.impulse * remaining);
            if (separates_wheel) {
                // The split consumes the contact spring at the threshold pose, before either mass coasts.
                s[X] -= s[VX] * remaining;
                s[Y] -= s[VY] * remaining;
                s[Z] -= s[VZ] * remaining;
                s[Yaw] -= s[YawRate] * remaining;
            }
            s[X] += (response.velocity.x - moving.velocity.x) * drift;
            s[Y] += (response.velocity.y - moving.velocity.y) * drift;
            s[Yaw] += (response.yaw_rate - moving.yaw_rate) * drift;
            auto final = moving;
            final.velocity.x += (response.velocity.x - moving.velocity.x) * result.impulse;
            final.velocity.y += (response.velocity.y - moving.velocity.y) * result.impulse;
            final.yaw_rate += (response.yaw_rate - moving.yaw_rate) * result.impulse;
            if (spatial_wheel) {
                const auto center = spatial_wheel->center();
                spatial_wheel->apply_impulse(spatial_witness, spatial::scale(spatial_normal, result.impulse));
                if (post.soil_pivot_depth) spatial_wheel->translate_supported(spatial::scale(spatial_normal, drift * s[InvMass]));
                else spatial_wheel->set_planar_position(center[0] + spatial_normal[0] * drift * s[InvMass],
                    center[1] + spatial_normal[1] * drift * s[InvMass]);
                vehicle->sync_released_wheel();
            } else if (vehicle->has_guardrail_suspension()) {
                if (separates_wheel) {
                    auto& v = *vehicle->vehicle;
                    v.pitch -= v.pitch_rate * remaining;
                    v.roll -= v.roll_rate * remaining;
                    v.heave.displacement -= v.heave.rate * remaining;
                    if (v.unsprung_wheels) {
                        for (unsigned part = 0; part < v.corners.size(); ++part) {
                            if (v.corners[part].detached) continue;
                            auto& hub = (*v.unsprung_wheels)[part];
                            hub.displacement -= hub.rate * remaining;
                            if (v.wheel_spin) {
                                auto& spin = v.wheel_spin->wheels[part];
                                spin.angle -= spin.rate * remaining;
                            }
                        }
                    }
                }
                vehicle->vehicle->pitch += (response.pitch_rate - moving.pitch_rate) * drift;
                vehicle->vehicle->roll += (response.roll_rate - moving.roll_rate) * drift;
                final.pitch_rate += (response.pitch_rate - moving.pitch_rate) * result.impulse;
                final.roll_rate += (response.roll_rate - moving.roll_rate) * result.impulse;
                if (post.soil_pivot_depth) {
                    auto& v = *vehicle->vehicle;
                    if (hub_response != 0) {
                        auto& hub = (*v.unsprung_wheels)[active->impact.part];
                        hub.displacement += hub_response * drift;
                        hub.rate += hub_response * result.impulse;
                    } else {
                        const double vertical_response = response.vertical_velocity - moving.vertical_velocity;
                        v.heave.displacement += vertical_response * drift;
                        final.vertical_velocity += vertical_response * result.impulse;
                    }
                }
                apply_sprung_chassis_contact(*vehicle, final);
            } else vehicle->apply(final);
            if (separates_wheel) {
                wheel_release = active->impact;
                if (post.soil_pivot_depth) wheel_release->hit = contact_witness;
                const auto witness = rotate(active->witness, s[Yaw]);
                wheel_release->hit.x = s[X] + witness.x;
                wheel_release->hit.y = s[Y] + witness.y;
            }
            active->compression = contact.compression;
            active->advance += result.edge_time.value_or(result.release_time.value_or(span));
            active->impulse += result.impulse;
            if (post.soil_pivot_depth) {
                active->spatial_impulse = spatial::add(active->spatial_impulse, spatial::scale(spatial_normal, result.impulse));
            }
            active->dissipation += result.contact_dissipation;
            active->peak_deflection = std::max(active->peak_deflection,
                post.load_scale(contact_witness.z) * std::hypot(motion.weak.displacement, motion.strong.displacement));
            if (result.edge_time || result.release_time || fracture || separates_wheel) {
                if (active->impulse > 0) {
                    const auto& hit = active->impact.hit;
                    const double end = result.edge_time.value_or(result.release_time.value_or(span));
                    ContactRow row{0, double(post.section), double(active->impact.pair.second), time_ + elapsed_ + end - active->advance,
                        hit.x, hit.y, hit.z, hit.normal.x, hit.normal.y, hit.width, active->impulse, 0, active->closing,
                        active->dissipation + (fracture ? contact.spring_energy() : separates_wheel ? wheel_work : 0),
                        active->relative, 0, physics_contact_guardrail_post,
                        double(active->impact.part), 0, active->advance, active->peak_deflection,
                        hit.z - post.shape.z, post.reference_height.value_or(0), separates_wheel ? wheel_work : 0};
                    const double resultant = spatial::norm(active->spatial_impulse);
                    if (post.soil_pivot_depth && resultant > 0) {
                        row[7] = active->spatial_impulse[0] / resultant;
                        row[8] = active->spatial_impulse[1] / resultant;
                        row[10] = resultant;
                        row[26] = active->spatial_impulse[2] / resultant;
                        row[27] = 1;
                    }
                    output_.insert(output_.end(), row.begin(), row.end());
                }
                resolved_guardrail_post_impacts_.emplace_back(active->impact.pair, active->impact.part);
                guardrail_post_contacts_.erase(active);
                rebuild_after_move_ = true;
            }
        }
        double fracture_time = time_ + elapsed_ + span;
        if (wheel_release && span < dt) {
            // The timber can still fracture under its retained motion before the end of the step.
            const auto after_split = nodes;
            double free_span = dt - span;
            const auto free = locate_limit(free_span, [&](double trial) {
                nodes = after_split;
                return advance_guardrail_dynamics(nodes, joints, trial);
            }, [&](const auto&) { return fracture_axis().has_value(); });
            record_cracks(free, span);
            fracture = fracture_axis();
            fracture_time += free_span;
            motion.weak = save_motion(0);
            if (strong) motion.strong = save_motion(1);
        }
        if (fracture) {
            const double fracture_height = post.shape.z + post.shape.height / 2;
            const auto at = post.current_shape(fracture_height);
            const auto& f = nodes[*fracture].post_loading->curve->points.back();
            double stored = 0;
            for (const auto& node : nodes) {
                const auto& loading = *node.post_loading;
                const double elastic = loading.curve->elastic_displacement(node.displacement, loading.peak, node.post_stiffness);
                stored += 0.5 * node.post_stiffness * elastic * elastic;
            }
            fail_guardrail_supports({{section.id, std::nullopt, 0, f.force, f.displacement, false, stored}}, fracture_time);
            guardrail_post_failures_.back().position = {at.x, at.y, at.z + at.height / 2};
            motion.weak.displacement = motion.weak.velocity = 0;
            motion.strong.displacement = motion.strong.velocity = 0;
        }
        if (wheel_release) {
            const auto loose = bodies_.size();
            separate_guardrail_wheel(wheel_release->pair.second, wheel_release->part, time_ + elapsed_ + span, dt - span);
            if (loose < bodies_.size() && !fracture) {
                wheel_release->pair.second = loose;
                wheel_release->part = 5;
                start_guardrail_post_contact(*wheel_release, post);
            }
        }
    }
}

void PhysicsWorld::set_guardrail_dynamics(std::vector<GuardrailMount> mounts, PlaneVector across, GuardrailDynamicsSpec spec,
    std::shared_ptr<const WheelRoadSurface> released_road) {
    for (const auto& mount : mounts) {
        auto& body = bodies_[mount.section];
        body.dynamic_guardrail_run = dynamic_guardrail_runs_.size();
        body.guardrail_post_failed |= mount.post_failed;
        if (body.guardrail_curve) body.guardrail_curve->profile.panel_depth = spec.panel_depth;
    }
    dynamic_guardrail_runs_.push_back({std::move(mounts), across, spec, std::move(released_road)});
}

void PhysicsWorld::restore_released_guardrail(std::size_t index) {
    bodies_[index].guardrail_released = true;
}

bool PhysicsWorld::release_unsupported_guardrail(std::size_t index, double time) {
    auto& body = bodies_[index];
    if (!body.dynamic_guardrail_run || !body.guardrail_support_lost() || !body.guardrail_links.empty() || body.guardrail_released) return false;
    const auto& run = dynamic_guardrail_runs_[*body.dynamic_guardrail_run];
    if (!run.spec.release_isolated_sections && !run.spec.release_connected_spans) return false;
    const bool roll = run.spec.isolated_section_roll;
    release_guardrail_section(index, time, std::nullopt);
    if (roll) {
        auto& s = body.state;
        GuardrailProfile profile;
        if (body.guardrail_curve && body.guardrail_curve->profile.stations.size() > 1) {
            profile = std::move(body.guardrail_curve->profile);
        } else {
            const PlaneVector along{std::cos(s[Yaw]), std::sin(s[Yaw])};
            const auto end = [&](double offset) -> RailCenter {
                return {{s[X] + offset * along.x, s[Y] + offset * along.y, s[Z]}, s[Length], s[Width] / 2};
            };
            profile.stations = {sample(end(-s[Length] / 2), end(s[Length] / 2), along, 0),
                sample(end(-s[Length] / 2), end(s[Length] / 2), along, 1)};
        }
        profile.joined = {false, false};
        profile.panel_depth = run.spec.panel_depth;
        profile.fold_spec = run.spec.released_panel_fold;
        auto& rigid = body.guardrail_roll.emplace(std::array{s[X], s[Y], s[Z]}, s[Yaw],
            std::array{s[Length], s[Width], s[Height]}, 1 / s[InvMass], s[Slide], std::move(profile), run.released_road);
        rigid.motion.set_planar_velocity(s[VX], s[VY], s[YawRate]);
        body.guardrail_curve.reset();
        body.shape.clear();
        body.sync_guardrail_roll();
    } else if (body.guardrail_curve && body.guardrail_curve->profile.stations.size() > 1) {
        restore_released_guardrail_profile(index, std::move(body.guardrail_curve->profile));
    } else if (run.spec.panel_depth) {
        if (const auto* profile = guardrail_profile(index)) restore_released_guardrail_profile(index, *profile);
    }
    return true;
}

bool PhysicsWorld::release_guardrail_section(std::size_t index, double time, std::optional<std::size_t> span_root) {
    auto& body = bodies_[index];
    const auto& run = dynamic_guardrail_runs_[*body.dynamic_guardrail_run];
    auto& s = body.state;
    const auto mount = std::find_if(run.mounts.begin(), run.mounts.end(), [&](const auto& row) { return row.section == index; });
    const double displacement = (s[X] - mount->anchor.x) * run.across.x + (s[Y] - mount->anchor.y) * run.across.y;
    const double elastic = displacement - mount->plastic_offset;
    const auto& material = *body.guardrail;
    double energy = 0.5 * material.unloading_stiffness * elastic * elastic;
    if (mount->plastic_offset != 0) {
        const double hardening = material.crush_stiffness / (1 - material.crush_stiffness / material.unloading_stiffness);
        energy += 0.5 * hardening * mount->plastic_offset * mount->plastic_offset;
    }
    const double mass = s[Length] * run.spec.mass_per_length;
    const double inertia = mass * (s[Length] * s[Length] + s[Width] * s[Width]) / 12;
    guardrail_releases_.push_back({index, {s[X], s[Y], s[Z]}, {s[VX], s[VY], s[VZ]},
        time, energy, guardrail_plastic_offset(index), span_root});

    // Keep the rail's current pose, velocity, and collision dimensions when the
    // installation support is lost. Ordinary rigid contacts can move it again.
    s[Static] = 0;
    s[InvMass] = 1 / mass;
    s[InvInertia] = 1 / inertia;
    body.guardrail_released = true;
    body.guardrail.reset();
    for (auto& active : campbell_contacts_) {
        if (!active.rail || !active.rail->dynamic) continue;
        const auto struck = active.rail->side == 0 ? active.pair.first : active.pair.second;
        if (index == struck || active.rail->dynamic->neighbor == body.id) active.rail->connection_lost = true;
    }
    for (auto& candidate : candidates_) {
        if (candidate.pair.first == index || candidate.pair.second == index) candidate.resolved = false;
    }
    rebuild_after_move_ = true;
    return true;
}

std::vector<std::vector<std::size_t>> PhysicsWorld::unsupported_guardrail_spans(const DynamicGuardrailRun& run) const {
    std::vector<std::vector<std::size_t>> spans;
    if (!run.spec.release_connected_spans) return spans;
    std::vector<std::size_t> component;
    bool unsupported = true;
    const auto finish = [&] {
        if (unsupported && component.size() > 1) spans.push_back(std::move(component));
        component.clear();
        unsupported = true;
    };
    for (const auto& mount : run.mounts) {
        const auto& body = bodies_[mount.section];
        if (body.guardrail_released) {
            finish();
            continue;
        }
        if (!component.empty() && std::none_of(body.guardrail_links.begin(), body.guardrail_links.end(),
            [&](const auto& link) { return link.section == component.back(); })) finish();
        component.push_back(mount.section);
        unsupported &= body.guardrail_support_lost();
    }
    finish();
    return spans;
}

void PhysicsWorld::release_guardrail_span(const std::vector<std::size_t>& sections, double time) {
    const auto& run = dynamic_guardrail_runs_[*bodies_[sections.front()].dynamic_guardrail_run];
    const auto& spec = run.spec;
    const auto bending = spec.released_bending;
    double support_energy = 0;
    std::vector<GuardrailProfile> profiles;
    profiles.reserve(sections.size());
    for (const auto index : sections) {
        const auto* profile = guardrail_profile(index);
        if (!profile || profile->stations.size() < 2) throw std::invalid_argument("Connected guardrail release requires continuous section profiles");
        profiles.push_back(*profile);
        if (spec.connected_span_roll || (bending && bending->spatial)) profiles.back().fold_spec = spec.released_panel_fold;
    }
    for (const auto index : sections) {
        release_guardrail_section(index, time, sections.front());
        support_energy += guardrail_releases_.back().support_energy;
    }
    if (bending) {
        const auto kinetic_energy = [&] {
            double energy = 0;
            for (const auto index : sections) {
                const auto& body = bodies_[index];
                if (body.guardrail_roll) {
                    energy += body.guardrail_roll->motion.kinetic_energy();
                    continue;
                }
                const auto& s = body.state;
                energy += 0.5 * ((s[VX] * s[VX] + s[VY] * s[VY]) / s[InvMass] + s[YawRate] * s[YawRate] / s[InvInertia]);
            }
            return energy;
        };
        const double before = kinetic_energy();
        bind_flexible_guardrail_span(sections, std::move(profiles), *bending, run.released_road);
        project_flexible_guardrail_span(released_guardrail_spans_.back(), false);
        GuardrailSpanRelease event{sections, {}, {}, time, support_energy, 0, std::max(0.0, before - kinetic_energy())};
        double total_mass = 0;
        for (const auto index : sections) {
            const auto& s = bodies_[index].state;
            const double mass = 1 / s[InvMass];
            total_mass += mass;
            for (std::size_t axis = 0; axis < 3; ++axis) {
                event.position[axis] += mass * s[X + axis];
                event.velocity[axis] += mass * s[VX + axis];
            }
        }
        for (std::size_t axis = 0; axis < 3; ++axis) {
            event.position[axis] /= total_mass;
            event.velocity[axis] /= total_mass;
        }
        guardrail_span_releases_.push_back(std::move(event));
        return;
    }
    struct ReleasePart {
        spatial::Vector center, velocity;
        double mass, yaw_inertia, yaw_rate;
    };
    std::vector<ReleasePart> before;
    if (spec.connected_span_roll) {
        for (std::size_t i = 0; i < sections.size(); ++i) {
            const auto& s = bodies_[sections[i]].state;
            const double middle = spec.panel_depth ? profiles[i].middle(s[Height]) : s[Height] * (1 + guardrail_panel_base_fraction) / 2;
            before.push_back({{s[X], s[Y], s[Z] + middle},
                {s[VX], s[VY], s[VZ]}, 1 / s[InvMass], 1 / s[InvInertia], s[YawRate]});
        }
    }
    double loss = bind_guardrail_span(sections, std::move(profiles));
    const auto& root = bodies_[sections.front()].state;
    if (spec.connected_span_roll) {
        PoleFall reference({root[X], root[Y], root[Z]}, root[Yaw], {root[Length], root[Width], root[Height]},
            1 / root[InvMass], root[Slide], root[Z]);
        if (run.released_road) reference.set_mapped_road_surface(run.released_road);
        const double z = reference.center()[2];
        auto old = std::move(released_guardrail_spans_.back());
        released_guardrail_spans_.pop_back();
        std::vector<ReleasedGuardrailRoll::Section> parts;
        parts.reserve(old.sections.size());
        for (auto& section : old.sections) {
            const double panel_center = section.z + (section.local_profile.panel_depth ? section.local_profile.middle(section.height) :
                section.height * (1 + guardrail_panel_base_fraction) / 2);
            for (auto& station : section.local_profile.stations) for (auto& edge : station) edge[2] -= z;
            parts.push_back({bodies_[section.index].id, {section.offset.x, section.offset.y, panel_center - z},
                section.yaw, section.length, section.width, section.height, 1 / section.inverse_mass,
                1 / section.inverse_inertia, std::move(section.local_profile)});
        }
        ReleasedGuardrailRoll roll(std::move(reference), std::move(parts));
        using namespace spatial;
        Vector momentum{}, angular_momentum{};
        double kinetic = 0;
        for (const auto& part : before) {
            const auto linear = scale(part.velocity, part.mass);
            momentum = add(momentum, linear);
            const auto intrinsic_yaw = part.yaw_inertia * part.yaw_rate;
            angular_momentum = add(angular_momentum, add(cross(sub(part.center, roll.motion.center()), linear), {0, 0, intrinsic_yaw}));
            kinetic += 0.5 * (dot(part.velocity, linear) + part.yaw_rate * intrinsic_yaw);
        }
        roll.motion.set_spatial_motion(scale(momentum, 1 / roll.mass), angular_momentum);
        loss = std::max(0.0, kinetic - roll.motion.kinetic_energy());
        restore_released_guardrail_span_roll(sections, roll);
    }
    for (auto& handoff : guardrail_rigid_handoffs_) {
        handoff = ordered({released_guardrail_span_root(handoff.first).value_or(handoff.first),
            released_guardrail_span_root(handoff.second).value_or(handoff.second)});
    }
    guardrail_span_releases_.push_back({sections, {root[X], root[Y], root[Z]}, {root[VX], root[VY], root[VZ]}, time,
        support_energy, loss});
}

void PhysicsWorld::restore_released_guardrail_span(const std::vector<std::size_t>& sections, std::vector<GuardrailProfile> profiles,
    std::optional<ReleasedGuardrailBending> bending) {
    if (sections.empty()) return;
    if (bending) bind_flexible_guardrail_span(sections, std::move(profiles), *bending);
    else bind_guardrail_span(sections, std::move(profiles));
}

void PhysicsWorld::restore_released_guardrail_span_roll(const std::vector<std::size_t>& indices, const ReleasedGuardrailRoll& motion) {
    const auto& original = *motion.sections;
    auto& root = bodies_[indices.front()];
    const bool complete = indices.size() == original.size() &&
        std::equal(indices.begin(), indices.end(), original.begin(), [&](auto index, const auto& part) { return bodies_[index].id == part.id; });
    if (complete) root.guardrail_roll = motion;
    else {
        std::vector<ReleasedGuardrailRoll::Section> parts;
        parts.reserve(indices.size());
        for (const auto i : indices) {
            const auto match = std::find_if(original.begin(), original.end(), [&](const auto& part) { return part.id == bodies_[i].id; });
            if (match == original.end()) throw std::invalid_argument("Missing a released spatial guardrail section");
            parts.push_back(*match);
        }
        parts.front().profile.joined[0] = false;
        parts.back().profile.joined[1] = false;
        root.guardrail_roll.emplace(motion.motion, std::move(parts));
    }
    const auto& rigid = *root.guardrail_roll;
    auto& span = released_guardrail_spans_.emplace_back();
    span.sections.reserve(indices.size());
    for (std::size_t i = 0; i < indices.size(); ++i) {
        auto& body = bodies_[indices[i]];
        const auto& part = (*rigid.sections)[i];
        span.sections.push_back({indices[i], {}, 0, part.yaw, part.length, part.width, part.height,
            1 / part.mass, 1 / part.yaw_inertia, {}, {}});
        body.released_guardrail_section = {released_guardrail_spans_.size() - 1, i};
        body.guardrail_links.clear();
        body.guardrail_curve.reset();
        body.guardrail_released = true;
    }
    const auto bounds = rigid.envelope();
    root.state[Length] = bounds.length;
    root.state[Width] = bounds.width;
    root.state[Height] = bounds.height;
    root.state[InvMass] = 1 / rigid.mass;
    root.shape.clear();
    root.sync_guardrail_roll();
}

const ReleasedGuardrailRoll* PhysicsWorld::released_guardrail_span_roll(std::size_t index) const {
    const auto root = released_guardrail_span_root(index);
    const auto* roll = root ? released_guardrail_roll(*root) : nullptr;
    return roll && roll->sections ? roll : nullptr;
}

void PhysicsWorld::restore_released_guardrail_profile(std::size_t index, GuardrailProfile profile) {
    profile.joined = {false, false};
    std::vector<GuardrailProfile> profiles;
    profiles.push_back(std::move(profile));
    bind_guardrail_span({index}, std::move(profiles), true);
}

double PhysicsWorld::bind_guardrail_span(const std::vector<std::size_t>& sections, std::vector<GuardrailProfile> profiles,
    bool isolated_section) {
    auto& root = bodies_[sections.front()];
    const double yaw = root.state[Yaw];
    double mass = 0, inertia = 0, angular_momentum = 0, energy = 0;
    double low = std::numeric_limits<double>::infinity(), high = -low;
    const auto& reference = root.state;
    PlaneVector center{}, momentum{}, reach{};
    for (const auto index : sections) {
        const auto& s = bodies_[index].state;
        const double m = 1 / s[InvMass];
        mass += m;
        center.x += (s[X] - reference[X]) * m;
        center.y += (s[Y] - reference[Y]) * m;
        momentum.x += s[VX] * m;
        momentum.y += s[VY] * m;
        low = std::min(low, s[Z]);
        high = std::max(high, s[Z] + s[Height]);
    }
    center = {reference[X] + center.x / mass, reference[Y] + center.y / mass};
    ReleasedGuardrailSpan span;
    span.isolated_section = isolated_section;
    span.sections.reserve(sections.size());
    SweepShape shape;
    for (std::size_t i = 0; i < sections.size(); ++i) {
        const auto index = sections[i];
        auto& body = bodies_[index];
        const auto& s = body.state;
        const double m = 1 / s[InvMass], own_inertia = 1 / s[InvInertia];
        const PlaneVector arm{s[X] - center.x, s[Y] - center.y};
        inertia += own_inertia + m * dot(arm, arm);
        angular_momentum += own_inertia * s[YawRate] + m * cross(arm, {s[VX], s[VY]});
        energy += 0.5 * (m * (s[VX] * s[VX] + s[VY] * s[VY]) + own_inertia * s[YawRate] * s[YawRate]);
        auto profile = std::move(profiles[i]);
        for (auto& station : profile.stations) {
            for (auto& edge : station) {
                const auto xy = rotate({edge[0] - center.x, edge[1] - center.y}, -yaw);
                edge[0] = xy.x;
                edge[1] = xy.y;
                reach.x = std::max(reach.x, std::abs(xy.x));
                reach.y = std::max(reach.y, std::abs(xy.y));
                low = std::min(low, edge[2]);
                high = std::max(high, edge[2] + s[Height]);
            }
        }
        append_guardrail_shape(shape, profile);
        span.sections.push_back({index, rotate(arm, -yaw), s[Z], s[Yaw] - yaw, s[Length], s[Width], s[Height],
            s[InvMass], s[InvInertia], std::move(profile), {}});
        body.released_guardrail_section = {released_guardrail_spans_.size(), i};
        body.guardrail_links.clear();
        body.guardrail_curve.reset();
    }
    if (!(mass > 0 && inertia > 0 && std::isfinite(mass) && std::isfinite(inertia))) {
        throw std::invalid_argument("Released guardrail span has invalid mass or inertia");
    }
    const PlaneVector velocity{momentum.x / mass, momentum.y / mass};
    const double rate = angular_momentum / inertia;
    auto& s = root.state;
    s[X] = center.x;
    s[Y] = center.y;
    s[Z] = low;
    s[VX] = velocity.x;
    s[VY] = velocity.y;
    s[YawRate] = rate;
    s[Length] = 2 * reach.x;
    s[Width] = 2 * reach.y;
    s[Height] = high - low;
    s[InvMass] = 1 / mass;
    s[InvInertia] = 1 / inertia;
    root.shape = std::move(shape);
    released_guardrail_spans_.push_back(std::move(span));
    return std::max(0.0, energy - 0.5 * (mass * dot(velocity, velocity) + inertia * rate * rate));
}

std::optional<std::size_t> PhysicsWorld::released_guardrail_span_root(std::size_t section) const {
    const auto binding = bodies_[section].released_guardrail_section;
    if (!binding) return std::nullopt;
    const auto& span = released_guardrail_spans_[binding->first];
    return span.isolated_section ? std::nullopt : std::optional{span.sections.front().index};
}

bool PhysicsWorld::is_guardrail_span_follower(std::size_t section) const {
    const auto binding = bodies_[section].released_guardrail_section;
    return binding && binding->second != 0 && !released_guardrail_spans_[binding->first].bending;
}

const PhysicsWorld::ReleasedGuardrailSpan* PhysicsWorld::flexible_guardrail_span(std::size_t section) const {
    const auto binding = bodies_[section].released_guardrail_section;
    if (!binding) return nullptr;
    const auto& span = released_guardrail_spans_[binding->first];
    return span.bending ? &span : nullptr;
}

void PhysicsWorld::bind_flexible_guardrail_span(const std::vector<std::size_t>& sections, std::vector<GuardrailProfile> profiles,
    ReleasedGuardrailBending bending, std::shared_ptr<const WheelRoadSurface> road) {
    if (!bending.valid() || sections.size() != profiles.size()) {
        throw std::invalid_argument("Released guardrail bending requires finite coefficients and a profile for each section");
    }
    ReleasedGuardrailSpan span;
    span.bending = bending;
    if (bending.plasticity && bending.plasticity->fracture_work) span.step_limit = 0.0005;
    span.sections.reserve(sections.size());
    for (std::size_t i = 0; i < sections.size(); ++i) {
        auto& body = bodies_[sections[i]];
        const auto& s = body.state;
        if (profiles[i].stations.size() < 2 || !(s[InvMass] > 0 && s[InvInertia] > 0)) {
            throw std::invalid_argument("A flexible guardrail section requires a continuous profile and positive mass and inertia");
        }
        auto local = bending.spatial ? profiles[i] : rail_local_profile(std::move(profiles[i]), {s[X], s[Y]}, s[Yaw]);
        if (bending.spatial) {
            if (!body.guardrail_roll) {
                auto& roll = body.guardrail_roll.emplace(std::array{s[X], s[Y], s[Z]}, s[Yaw],
                    std::array{s[Length], s[Width], s[Height]}, 1 / s[InvMass], s[Slide], local, road);
                roll.motion.set_planar_velocity(s[VX], s[VY], s[YawRate]);
                body.sync_guardrail_roll();
            }
            auto& roll = *body.guardrail_roll;
            roll.local_profile.joined = local.joined;
            const auto rest = local.next_joint_rest_angle;
            const auto plastic = local.next_joint_spatial_plastic;
            local = roll.local_profile;
            local.next_joint_rest_angle = rest;
            local.next_joint_spatial_plastic = plastic;
            // Bound the stable step using the most mobile of the three angular axes.
            const auto axes = roll.motion.axes_at();
            double mobility = 0;
            for (const auto& axis : axes) mobility = std::max(mobility, roll.motion.angular_inverse_mass(axis));
            const double rate = std::max(std::sqrt(2 * bending.stiffness * mobility), 2 * bending.damping * mobility);
            if (!std::isfinite(rate) || rate > 5000) {
                throw std::invalid_argument("Spatial guardrail bending is too stiff for the section inertia");
            }
            span.step_limit = std::min(span.step_limit, 1 / (8 * rate));
        }
        local.flexible_span = true;
        if (i + 1 < sections.size()) {
            const auto& next = bodies_[sections[i + 1]].state;
            if (!local.next_joint_rest_angle) local.next_joint_rest_angle = bend_angle(next[Yaw] - s[Yaw]);
            if (bending.plasticity) {
                if (bending.spatial && !local.next_joint_spatial_plastic) {
                    auto& state = local.next_joint_spatial_plastic.emplace();
                    const double half_yaw = *local.next_joint_rest_angle / 2;
                    state.previous_attitude = {std::cos(half_yaw), 0, 0, std::sin(half_yaw)};
                } else if (!bending.spatial && !local.next_joint_plastic) {
                    bending.update_plasticity(bend_angle(next[Yaw] - s[Yaw] - *local.next_joint_rest_angle),
                        local.next_joint_plastic.emplace());
                }
            }
            const double inverse = s[InvInertia] + next[InvInertia];
            const double rate = std::max(std::sqrt(bending.stiffness * inverse), bending.damping * inverse);
            if (!std::isfinite(rate) || rate > 5000) {
                throw std::invalid_argument("Released guardrail bending is too stiff for the section inertia");
            }
            span.step_limit = std::min(span.step_limit, 1 / (8 * rate));
        } else local.next_joint_rest_angle.reset();
        if (!bending.plasticity || i + 1 == sections.size()) {
            local.next_joint_plastic.reset();
            local.next_joint_spatial_plastic.reset();
        }
        span.sections.push_back({sections[i], {}, s[Z], s[Yaw], s[Length], s[Width], s[Height],
            s[InvMass], s[InvInertia], std::move(local), {}});
        body.released_guardrail_section = {released_guardrail_spans_.size(), i};
        body.guardrail_released = true;
        body.guardrail_links.clear();
        body.guardrail_curve.reset();
    }
    refresh_flexible_guardrail_span(span);
    released_guardrail_spans_.push_back(std::move(span));
}

PinJoint PhysicsWorld::guardrail_span_pin(const ReleasedGuardrailSpan& span, std::size_t seam) const {
    const auto& first = span.sections[seam], &second = span.sections[seam + 1];
    return {first.index, second.index,
        rotate(station_center(first.local_profile.stations.back()), bodies_[first.index].state[Yaw]),
        rotate(station_center(second.local_profile.stations.front()), bodies_[second.index].state[Yaw])};
}

std::array<std::array<double, 3>, 2> PhysicsWorld::spatial_guardrail_anchors(const ReleasedGuardrailSpan& span, std::size_t seam) const {
    using namespace spatial;
    const auto& a = span.sections[seam];
    const auto& b = span.sections[seam + 1];
    const double rise = panel_mid_height * (a.height + b.height) / 2;
    const auto anchor = [&](const ReleasedGuardrailSpan::Section& member, const GuardrailProfile::Station& ring) {
        auto point = scale(add(ring[0], ring[1]), 0.5);
        point[2] += member.local_profile.panel_depth ? member.local_profile.middle(member.height) : rise;
        return bodies_[member.index].guardrail_roll->world_point(point);
    };
    return {anchor(a, a.local_profile.stations.back()), anchor(b, b.local_profile.stations.front())};
}

SpatialPinJoint PhysicsWorld::spatial_guardrail_pin(const ReleasedGuardrailSpan& span, std::size_t seam) {
    const auto [a, b] = spatial_guardrail_anchors(span, seam);
    return {bodies_[span.sections[seam].index].guardrail_roll->motion,
        bodies_[span.sections[seam + 1].index].guardrail_roll->motion, a, b};
}

void PhysicsWorld::project_spatial_guardrail_span(ReleasedGuardrailSpan& span, bool position) {
    using namespace spatial;
    const auto motion = [&](std::size_t member) -> PoleFall& {
        return bodies_[span.sections[member].index].guardrail_roll->motion;
    };
    if (position && motion(0).uses_mapped_road()) {
        // With fixed section attitudes, closing all pins determines the relative translations.
        // Remove the mass-weighted mean and move the closed span up by the largest ground correction.
        std::vector<Vector> shifts(span.sections.size());
        for (std::size_t i = 1; i < shifts.size(); ++i) {
            const auto [a, b] = spatial_guardrail_anchors(span, i - 1);
            shifts[i] = add(shifts[i - 1], sub(a, b));
        }
        if (std::any_of(shifts.begin(), shifts.end(), [](Vector shift) { return dot(shift, shift) > 1e-18; })) {
            Vector sum{};
            double mass = 0;
            for (std::size_t i = 0; i < shifts.size(); ++i) {
                const double m = bodies_[span.sections[i].index].guardrail_roll->mass;
                sum = add(sum, scale(shifts[i], m));
                mass += m;
            }
            const auto mean = scale(sum, 1 / mass);
            double lift = 0;
            for (std::size_t i = 0; i < shifts.size(); ++i) {
                shifts[i] = sub(shifts[i], mean);
                lift = std::max(lift, motion(i).supported_translation(shifts[i])[2] - shifts[i][2]);
            }
            for (std::size_t i = 0; i < shifts.size(); ++i) {
                shifts[i][2] += lift;
                motion(i).translate(shifts[i], true);
            }
        }
    } else if (position) for (int iteration = 0; iteration < 64; ++iteration) {
        double max_gap = 0;
        for (std::size_t i = 0; i + 1 < span.sections.size(); ++i) {
            const auto [a, b] = spatial_guardrail_anchors(span, i);
            const auto error = sub(b, a);
            const double gap = norm(error);
            max_gap = std::max(max_gap, gap);
            if (gap < 1e-9) continue;
            auto& first = *bodies_[span.sections[i].index].guardrail_roll;
            auto& second = *bodies_[span.sections[i + 1].index].guardrail_roll;
            const auto mass = first.mass + second.mass;
            first.motion.translate_supported(scale(error, second.mass / mass), true);
            second.motion.translate_supported(scale(error, -first.mass / mass), true);
        }
        if (max_gap < 1e-8) break;
    }
    std::vector<SpatialPinJoint> pins;
    pins.reserve(span.sections.size() - 1);
    for (std::size_t i = 0; i + 1 < span.sections.size(); ++i) pins.push_back(spatial_guardrail_pin(span, i));
    solve_contact_group(nullptr, nullptr, 0, 4 * group_iterations, nullptr, 0, nullptr, pins.data(), pins.size());
    for (const auto& section : span.sections) bodies_[section.index].sync_guardrail_roll();
}

void PhysicsWorld::advance_spatial_guardrail_span(std::size_t index, double dt) {
    using namespace spatial;
    const auto bending = *released_guardrail_spans_[index].bending;
    const auto steps = static_cast<std::size_t>(std::ceil(dt / released_guardrail_spans_[index].step_limit));
    const double step = dt / steps, half = step / 2;
    const auto kick = [&](const ReleasedGuardrailSpan& span) {
        for (std::size_t i = 0; i + 1 < span.sections.size(); ++i) {
            const auto& section = span.sections[i];
            auto& a = bodies_[section.index].guardrail_roll->motion;
            auto& b = bodies_[span.sections[i + 1].index].guardrail_roll->motion;
            const auto elastic = [&] {
                if (const auto& plastic = section.local_profile.next_joint_spatial_plastic) {
                    const auto axes = a.axes_at();
                    const auto m = plastic->moment;
                    return add(scale(axes[0], m[0]), add(scale(axes[1], m[1]), scale(axes[2], m[2])));
                }
                return scale(a.relative_rotation(b, *section.local_profile.next_joint_rest_angle), bending.stiffness);
            }();
            const auto rate = sub(b.angular_velocity(), a.angular_velocity());
            const auto moment = add(elastic, scale(rate, bending.damping));
            const double norm_moment = norm(moment);
            if (norm_moment < 1e-10) continue;
            const auto direction = scale(moment, 1 / norm_moment);
            const double mobility = a.angular_inverse_mass(direction) + b.angular_inverse_mass(direction);
            const auto impulse = scale(moment, half / (1 + half * bending.damping * mobility / 2));
            a.apply_angular_impulse(impulse);
            b.apply_angular_impulse(scale(impulse, -1));
        }
    };
    std::vector<std::size_t> fragments{index};
    for (std::size_t i = 0; i < steps; ++i) {
        for (const auto id : fragments) {
            auto& span = released_guardrail_spans_[id];
            kick(span);
            project_spatial_guardrail_span(span, false);
            for (const auto& section : span.sections) bodies_[section.index].guardrail_roll->motion.advance(step);
            project_spatial_guardrail_span(span, true);
            if (!bending.plasticity) continue;
            for (std::size_t j = 0; j + 1 < span.sections.size(); ++j) {
                auto& section = span.sections[j];
                auto& plastic = *section.local_profile.next_joint_spatial_plastic;
                const auto& a = bodies_[section.index].guardrail_roll->motion;
                const auto& b = bodies_[span.sections[j + 1].index].guardrail_roll->motion;
                bending.update_plasticity(a.relative_rotation_increment(b, plastic.previous_attitude), plastic);
            }
        }
        if (bending.plasticity && bending.plasticity->fracture_work) {
            const auto count = fragments.size();
            for (std::size_t j = 0; j < count; ++j) {
                const auto separated = fracture_flexible_guardrail_span(fragments[j], time_ + elapsed_ + (i + 1) * step);
                fragments.insert(fragments.end(), separated.begin(), separated.end());
            }
        }
        for (const auto id : fragments) kick(released_guardrail_spans_[id]);
    }
    for (const auto id : fragments) {
        auto& span = released_guardrail_spans_[id];
        project_spatial_guardrail_span(span, false);
        refresh_flexible_guardrail_span(span);
    }
}

void PhysicsWorld::project_flexible_guardrail_span(ReleasedGuardrailSpan& span, bool position) {
    if (span.bending->spatial) {
        project_spatial_guardrail_span(span, position);
        return;
    }
    if (span.sections.size() < 2) return;
    if (position) for (int iteration = 0; iteration < 64; ++iteration) {
        double largest_error = 0;
        for (std::size_t i = 0; i + 1 < span.sections.size(); ++i) {
            const auto pin = guardrail_span_pin(span, i);
            auto& first = bodies_[pin.first], &second = bodies_[pin.second];
            auto& a = first.state, &b = second.state;
            const PlaneVector error{(b[X] - a[X]) + (pin.second_arm.x - pin.first_arm.x),
                (b[Y] - a[Y]) + (pin.second_arm.y - pin.first_arm.y)};
            largest_error = std::max(largest_error, std::hypot(error.x, error.y));
            const auto correction = pin_impulse(first.contact(), second.contact(), pin.first_arm, pin.second_arm, error);
            a[X] -= correction.x * a[InvMass];
            a[Y] -= correction.y * a[InvMass];
            a[Yaw] -= cross(pin.first_arm, correction) * a[InvInertia];
            b[X] += correction.x * b[InvMass];
            b[Y] += correction.y * b[InvMass];
            b[Yaw] += cross(pin.second_arm, correction) * b[InvInertia];
        }
        if (largest_error < 1e-10) break;
    }
    if (position && span.bending->plasticity) {
        for (std::size_t i = 0; i + 1 < span.sections.size(); ++i) {
            auto& section = span.sections[i];
            const auto& a = bodies_[section.index].state;
            const auto& b = bodies_[span.sections[i + 1].index].state;
            auto& plastic = *section.local_profile.next_joint_plastic;
            const double delta = bend_angle(b[Yaw] - a[Yaw] - *section.local_profile.next_joint_rest_angle - plastic.angle);
            span.bending->update_plasticity(plastic.angle + delta, plastic);
        }
    }
    std::vector<ContactBody> members;
    std::vector<PinJoint> pins;
    members.reserve(span.sections.size());
    pins.reserve(span.sections.size() - 1);
    for (const auto& section : span.sections) members.push_back(bodies_[section.index].contact());
    for (std::size_t i = 0; i + 1 < span.sections.size(); ++i) {
        auto pin = guardrail_span_pin(span, i);
        pin.first = i;
        pin.second = i + 1;
        pins.push_back(pin);
    }
    solve_contact_group(members.data(), nullptr, 0, 2 * group_iterations, pins.data(), pins.size());
    for (std::size_t i = 0; i < members.size(); ++i) bodies_[span.sections[i].index].apply(members[i]);
}

void PhysicsWorld::refresh_flexible_guardrail_span(ReleasedGuardrailSpan& span) {
    if (span.bending->spatial) {
        using namespace spatial;
        for (auto& section : span.sections) {
            const auto& rail = *bodies_[section.index].guardrail_roll;
            rail.transform_profile(section.local_profile, section.world_profile);
        }
        for (std::size_t i = 0; i + 1 < span.sections.size(); ++i) {
            auto& a = span.sections[i];
            auto& b = span.sections[i + 1];
            auto& first = a.world_profile;
            auto& second = b.world_profile;
            const auto& a_motion = bodies_[a.index].guardrail_roll->motion;
            const auto& b_motion = bodies_[b.index].guardrail_roll->motion;
            first.next_joint_rotation = a_motion.relative_rotation(b_motion, *a.local_profile.next_joint_rest_angle);
            const auto& back = first.stations.back();
            const auto& front = second.stations.front();
            const auto [a_pin, b_pin] = spatial_guardrail_anchors(span, i);
            first.next_joint_gap = norm(sub(b_pin, a_pin));
            const auto center = scale(add(a_pin, b_pin), 0.5);
            const double height = (a.height + b.height) / 2;
            auto up = add(*first.panel_up, *second.panel_up);
            if (norm(up) < 1e-9) up = *first.panel_up;
            up = scale(up, 1 / norm(up));
            const auto a_width = sub(back[0], back[1]), b_width = sub(front[0], front[1]);
            auto across = add(a_width, b_width);
            across = sub(across, scale(up, dot(across, up)));
            if (norm(across) < 1e-9) across = cross(up, a_motion.axes_at()[0]);
            across = scale(across, (norm(a_width) + norm(b_width)) / (4 * norm(across)));
            if (first.panel_depth && second.panel_depth) {
                const double depth = (*first.panel_depth + *second.panel_depth) / 2;
                const auto end = [&](GuardrailProfile& profile, double installed, std::size_t side) {
                    auto axis = scale(up, depth / *profile.panel_depth);
                    const auto base = sub(center, scale(axis, profile.middle(installed)));
                    auto& ring = side == 0 ? profile.stations.front() : profile.stations.back();
                    ring = {add(base, across), sub(base, across)};
                    profile.end_panel_up[side] = axis;
                };
                end(first, a.height, 1);
                end(second, b.height, 0);
            } else {
                const auto base = sub(center, scale(up, height * panel_mid_height));
                first.stations.back() = second.stations.front() = {add(base, across), sub(base, across)};
                first.end_panel_up[1] = scale(up, height / a.height);
                second.end_panel_up[0] = scale(up, height / b.height);
            }
        }
        return;
    }
    for (auto& section : span.sections) {
        const auto& s = bodies_[section.index].state;
        section.world_profile = section.local_profile;
        for (auto& station : section.world_profile.stations) for (auto& edge : station) {
            const auto world = rotate({edge[0], edge[1]}, s[Yaw]);
            edge[0] = s[X] + world.x;
            edge[1] = s[Y] + world.y;
        }
    }
    for (std::size_t i = 0; i + 1 < span.sections.size(); ++i) {
        auto& a = span.sections[i].world_profile.stations.back();
        auto& b = span.sections[i + 1].world_profile.stations.front();
        const auto first = station_center(a), second = station_center(b);
        const PlaneVector first_width{a[0][0] - a[1][0], a[0][1] - a[1][1]};
        const PlaneVector second_width{b[0][0] - b[1][0], b[0][1] - b[1][1]};
        const double width = (std::hypot(first_width.x, first_width.y) + std::hypot(second_width.x, second_width.y)) / 2;
        PlaneVector across{first_width.x + second_width.x, first_width.y + second_width.y};
        if (std::hypot(across.x, across.y) < 1e-8) across = first_width;
        const double scale = width / (2 * std::hypot(across.x, across.y));
        const double x = (first.x + second.x) / 2, y = (first.y + second.y) / 2;
        const auto& [left, right] = a;
        const GuardrailProfile::Station station{{{x + across.x * scale, y + across.y * scale, (left[2] + b[0][2]) / 2},
            {x - across.x * scale, y - across.y * scale, (right[2] + b[1][2]) / 2}}};
        a = b = station;
    }
    for (auto& section : span.sections) {
        auto& body = bodies_[section.index];
        const auto& s = body.state;
        const auto local = rail_local_profile(section.world_profile, {s[X], s[Y]}, s[Yaw]);
        body.shape.clear();
        append_guardrail_shape(body.shape, local);
        section.radius = 0;
        for (const auto& station : local.stations) for (const auto& edge : station) {
            section.radius = std::max(section.radius, std::hypot(edge[0], edge[1]));
        }
    }
}

std::vector<std::size_t> PhysicsWorld::fracture_flexible_guardrail_span(std::size_t index, double time) {
    auto& span = released_guardrail_spans_[index];
    if (!span.bending->plasticity || !span.bending->plasticity->fracture_work) return {};
    const auto bending = *span.bending;
    const double threshold = *bending.plasticity->fracture_work;
    std::vector<std::size_t> breaks;
    for (std::size_t i = 0; i + 1 < span.sections.size(); ++i) {
        const auto& profile = span.sections[i].local_profile;
        const double work = bending.spatial ? profile.next_joint_spatial_plastic->dissipated_energy :
            profile.next_joint_plastic->dissipated_energy;
        if (work >= threshold) breaks.push_back(i);
    }
    if (breaks.empty()) return {};

    // Cap both fragments with the same cross section at separation. Keep the
    // solved positions and velocities; the break adds no impulse.
    refresh_flexible_guardrail_span(span);
    for (const auto seam : breaks) {
        auto& first = span.sections[seam];
        auto& second = span.sections[seam + 1];
        auto& a = first.local_profile;
        auto& b = second.local_profile;
        const auto& skin = first.world_profile.stations.back();
        if (bending.spatial) {
            const auto [a_pin, b_pin] = spatial_guardrail_anchors(span, seam);
            const auto point = spatial::scale(spatial::add(a_pin, b_pin), 0.5);
            const auto plastic = *a.next_joint_spatial_plastic;
            guardrail_joint_failures_.push_back({{first.index, second.index}, point, time, 0, 0,
                bending.stored_energy(plastic), std::nullopt, threshold, plastic});
            const auto seal = [&](ReleasedGuardrailSpan::Section& section, std::size_t side) {
                auto& body = *bodies_[section.index].guardrail_roll;
                const auto& surface = side == 0 ? section.world_profile.stations.front() : section.world_profile.stations.back();
                body.seal_end(side, surface, *section.world_profile.end_panel_up[side]);
                auto& profile = section.local_profile;
                if (side == 0) profile.stations.front() = body.local_profile.stations.front();
                else profile.stations.back() = body.local_profile.stations.back();
                profile.end_panel_up[side] = body.local_profile.end_panel_up[side];
                profile.joined[side] = false;
            };
            seal(first, 1);
            seal(second, 0);
            a.next_joint_rest_angle.reset();
            a.next_joint_spatial_plastic.reset();
            continue;
        }
        const auto center = station_center(skin);
        const double z = (skin[0][2] + skin[1][2]) / 2 + (first.height + second.height) / 4;
        const auto plastic = *a.next_joint_plastic;
        const double scale = (bending.stiffness - bending.plasticity->post_yield_stiffness) / bending.stiffness;
        const double hardening = bending.plasticity->post_yield_stiffness * (plastic.permanent_angle / scale);
        const double stored_energy = 0.5 * (plastic.moment * (plastic.angle - plastic.permanent_angle) +
            hardening * plastic.permanent_angle);
        guardrail_joint_failures_.push_back({{first.index, second.index}, {center.x, center.y, z},
            time, 0, 0, stored_energy, plastic, threshold});

        const auto cap = [&](GuardrailProfile::Station& local, const Body& body) {
            local = skin;
            const auto& s = body.state;
            for (auto& edge : local) {
                const auto point = rotate({edge[0] - s[X], edge[1] - s[Y]}, -s[Yaw]);
                edge[0] = point.x;
                edge[1] = point.y;
            }
        };
        cap(a.stations.back(), bodies_[first.index]);
        cap(b.stations.front(), bodies_[second.index]);
        a.joined[1] = b.joined[0] = false;
        a.next_joint_rest_angle.reset();
        a.next_joint_plastic.reset();
    }

    auto sections = std::move(span.sections);
    const double step_limit = span.step_limit;
    breaks.push_back(sections.size() - 1);
    std::vector<std::size_t> fragments;
    std::size_t start = 0;
    for (const auto end : breaks) {
        const auto target = start == 0 ? index : released_guardrail_spans_.size();
        if (start != 0) {
            released_guardrail_spans_.emplace_back();
            fragments.push_back(target);
        }
        auto& fragment = released_guardrail_spans_[target];
        fragment.bending = bending;
        fragment.step_limit = step_limit;
        fragment.sections.assign(std::make_move_iterator(sections.begin() + start), std::make_move_iterator(sections.begin() + end + 1));
        for (std::size_t i = 0; i < fragment.sections.size(); ++i) {
            bodies_[fragment.sections[i].index].released_guardrail_section = {target, i};
        }
        start = end + 1;
    }
    rebuild_after_move_ = true;
    return fragments;
}

void PhysicsWorld::advance_flexible_guardrail_spans(double dt) {
    const auto original_count = released_guardrail_spans_.size();
    for (std::size_t index = 0; index < original_count; ++index) {
        const auto bending = released_guardrail_spans_[index].bending;
        if (!bending) continue;
        if (bending->spatial) {
            advance_spatial_guardrail_span(index, dt);
            continue;
        }
        const auto steps = std::ceil(dt / released_guardrail_spans_[index].step_limit);
        const double step = dt / steps, half = step / 2;
        const auto kick = [&](const ReleasedGuardrailSpan& span) {
            for (std::size_t i = 0; i + 1 < span.sections.size(); ++i) {
                const auto& section = span.sections[i];
                auto& a = bodies_[section.index].state;
                auto& b = bodies_[span.sections[i + 1].index].state;
                const auto& plastic = section.local_profile.next_joint_plastic;
                const double moment = plastic ? plastic->moment :
                    bending->stiffness * bend_angle(b[Yaw] - a[Yaw] - *section.local_profile.next_joint_rest_angle);
                const double relative_rate = b[YawRate] - a[YawRate];
                const double denominator = 1 + half * bending->damping * (a[InvInertia] + b[InvInertia]) / 2;
                const double impulse = half * (moment + bending->damping * relative_rate) / denominator;
                a[YawRate] += impulse * a[InvInertia];
                b[YawRate] -= impulse * b[InvInertia];
            }
        };
        std::vector<std::size_t> fragments{index};
        const auto split = [&](std::size_t span, double time) {
            const auto separated = fracture_flexible_guardrail_span(span, time);
            fragments.insert(fragments.end(), separated.begin(), separated.end());
        };
        split(index, time_ + elapsed_);
        for (double i = 0; i < steps; ++i) {
            for (const auto id : fragments) {
                auto& span = released_guardrail_spans_[id];
                kick(span);
                project_flexible_guardrail_span(span, false);
                for (const auto& section : span.sections) advance_rigid_bodies(bodies_[section.index].state.data(), 1, step);
                // Commit plastic rotation at the closed seam before applying the final elastic moment.
                if (bending->plasticity) project_flexible_guardrail_span(span, true);
            }
            const auto before = fragments.size();
            for (std::size_t f = 0; f < before; ++f) split(fragments[f], time_ + elapsed_ + (i + 1) * step);
            for (const auto id : fragments) {
                auto& span = released_guardrail_spans_[id];
                kick(span);
                project_flexible_guardrail_span(span, !bending->plasticity);
            }
        }
        for (const auto id : fragments) refresh_flexible_guardrail_span(released_guardrail_spans_[id]);
    }
}

void PhysicsWorld::write_guardrail_span_section(std::size_t index, double* s) const {
    const auto binding = bodies_[index].released_guardrail_section;
    if (!binding) return;
    const auto& span = released_guardrail_spans_[binding->first];
    if (span.bending) return;
    const auto& section = span.sections[binding->second];
    const auto& root = bodies_[span.sections.front().index];
    if (root.guardrail_roll) {
        const auto& rigid = *root.guardrail_roll;
        const auto& part = (*rigid.sections)[binding->second];
        const auto center = rigid.world_point(part.center);
        const auto axes = rigid.motion.axes_at();
        const auto forward = spatial::add(spatial::scale(axes[0], std::cos(part.yaw)), spatial::scale(axes[1], std::sin(part.yaw)));
        s[Yaw] = std::atan2(forward[1], forward[0]);
        const auto bounds = guardrail_envelope(*detached_guardrail_profile(index), s[Yaw], part.height);
        const auto speed = rigid.motion.velocity_at(center);
        s[X] = center[0];
        s[Y] = center[1];
        s[Z] = bounds.z;
        std::copy(speed.begin(), speed.end(), s + VX);
        s[YawRate] = root.state[YawRate];
    } else {
        const auto& r = root.state;
        const auto arm = rotate(section.offset, r[Yaw]);
        s[X] = r[X] + arm.x;
        s[Y] = r[Y] + arm.y;
        s[Z] = section.z;
        s[Yaw] = r[Yaw] + section.yaw;
        s[VX] = r[VX] - arm.y * r[YawRate];
        s[VY] = r[VY] + arm.x * r[YawRate];
        s[YawRate] = r[YawRate];
    }
    s[Length] = section.length;
    s[Width] = section.width;
    s[Height] = section.height;
    s[InvMass] = section.inverse_mass;
    s[InvInertia] = section.inverse_inertia;
}

const GuardrailProfile* PhysicsWorld::detached_guardrail_profile(std::size_t index) const {
    const auto binding = bodies_[index].released_guardrail_section;
    if (!binding) return nullptr;
    const auto& span = released_guardrail_spans_[binding->first];
    const auto& section = span.sections[binding->second];
    if (span.bending) return &section.world_profile;
    const auto& root_body = bodies_[span.sections.front().index];
    auto& profile = section.world_profile;
    if (root_body.guardrail_roll) {
        const auto& rigid = *root_body.guardrail_roll;
        const auto& part = (*rigid.sections)[binding->second];
        rigid.transform_profile(part.profile, profile, part.height);
        return &profile;
    }
    const auto& root = root_body.state;
    profile = section.local_profile;
    for (auto& station : profile.stations) {
        for (auto& edge : station) {
            const auto world = rotate({edge[0], edge[1]}, root[Yaw]);
            edge[0] = root[X] + world.x;
            edge[1] = root[Y] + world.y;
        }
    }
    return &profile;
}

std::size_t PhysicsWorld::guardrail_witness_section(std::size_t index, std::array<double, 3> point) const {
    const auto binding = bodies_[index].released_guardrail_section;
    if (!binding) return index;
    const auto& span = released_guardrail_spans_[binding->first];
    if (span.bending) return index;
    const auto& root_body = bodies_[span.sections.front().index];
    const auto& root = root_body.state;
    auto local = rotate({point[0] - root[X], point[1] - root[Y]}, -root[Yaw]);
    if (root_body.guardrail_roll) {
        const auto body_point = root_body.guardrail_roll->local_point(point);
        local = {body_point[0], body_point[1]};
    }
    double best = std::numeric_limits<double>::infinity();
    for (std::size_t i = 0; i < span.sections.size(); ++i) {
        const auto& section = span.sections[i];
        const auto midpoint = [](const auto& station) {
            return PlaneVector{(station[0][0] + station[1][0]) / 2, (station[0][1] + station[1][1]) / 2};
        };
        const auto& stations = root_body.guardrail_roll ? (*root_body.guardrail_roll->sections)[i].profile.stations : section.local_profile.stations;
        auto a = midpoint(stations.front());
        for (std::size_t k = 1; k < stations.size(); ++k) {
            const auto b = midpoint(stations[k]);
            const PlaneVector edge{b.x - a.x, b.y - a.y}, delta{local.x - a.x, local.y - a.y};
            const double t = std::clamp(dot(delta, edge) / dot(edge, edge), 0.0, 1.0);
            const PlaneVector distance{delta.x - t * edge.x, delta.y - t * edge.y};
            const double squared = dot(distance, distance);
            if (squared < best) {
                best = squared;
                index = section.index;
            }
            a = b;
        }
    }
    return index;
}

double PhysicsWorld::fold_released_guardrails(Pair pair, const SweepResult& hit, double work) {
    using namespace spatial;
    struct Target {
        std::size_t section, root, part;
    };
    const auto target = [&](std::size_t section) -> std::optional<Target> {
        std::size_t root = section, part = 0;
        if (const auto binding = bodies_[section].released_guardrail_section) {
            const auto& span = released_guardrail_spans_[binding->first];
            if (!span.bending) {
                root = span.sections.front().index;
                part = binding->second;
            }
        }
        const auto& roll = bodies_[root].guardrail_roll;
        if (roll && roll->panel(part).fold_spec) return Target{section, root, part};
        return std::nullopt;
    };
    const auto first = target(pair.first), second = target(pair.second);
    const double share = first && second ? work / 2 : work;
    const Vector point{hit.x, hit.y, hit.z};
    const Vector unit{hit.normal.x, hit.normal.y, hit.normal_z.value_or(0)};
    const auto apply = [&](const Target& affected, Vector inward) {
        auto& body = bodies_[affected.root];
        GuardrailPanelFold fold{};
        const auto spent = body.guardrail_roll->fold_panel(affected.part, point, inward, share, fold);
        if (spent > 0) {
            body.sync_guardrail_roll();
            rebuild_after_move_ = true;
            guardrail_panel_folds_.push_back({affected.section, point, time_ + elapsed_, spent, fold});
            if (const auto binding = body.released_guardrail_section) {
                auto& span = released_guardrail_spans_[binding->first];
                if (span.bending) {
                    auto& local = span.sections[binding->second].local_profile;
                    const auto& panel = body.guardrail_roll->local_profile;
                    local.panel_folds = panel.panel_folds;
                    local.material_stations = panel.material_stations;
                    refresh_flexible_guardrail_span(span);
                }
            }
        }
        return spent;
    };
    const double spent_first = first ? apply(*first, scale(unit, -1)) : 0;
    return spent_first + (second ? apply(*second, unit) : 0);
}

void PhysicsWorld::rebuild_dynamic_guardrail_runs() {
    auto runs = std::move(dynamic_guardrail_runs_);
    dynamic_guardrail_runs_.clear();
    for (const auto& run : runs) {
        auto first = run.mounts.begin();
        const auto flush = [&](auto end) {
            if (first != end) set_guardrail_dynamics({first, end}, run.across, run.spec);
        };
        for (auto mount = first; mount != run.mounts.end(); ++mount) {
            auto& body = bodies_[mount->section];
            if (body.guardrail_released) {
                flush(mount);
                body.dynamic_guardrail_run.reset();
                first = mount + 1;
                continue;
            }
            if (mount == first) continue;
            const auto& links = bodies_[(mount - 1)->section].guardrail_links;
            if (std::any_of(links.begin(), links.end(), [&](const auto& row) { return row.section == mount->section; })) continue;
            flush(mount);
            first = mount;
        }
        flush(run.mounts.end());
    }
    for (auto& active : campbell_contacts_) {
        if (!active.rail || !active.rail->dynamic || active.rail->connection_lost) continue;
        auto& rail = *active.rail;
        const auto struck = rail.side == 0 ? active.pair.first : active.pair.second;
        const auto& run = dynamic_guardrail_runs_[*bodies_[struck].dynamic_guardrail_run];
        rail.followers.clear();
        for (const auto& mount : run.mounts) {
            if (mount.section == struck) continue;
            const auto& member = bodies_[mount.section];
            rail.followers.push_back({mount.section, member.id, {member.state[X], member.state[Y]}, 0});
        }
    }
}

std::optional<PlaneVector> PhysicsWorld::guardrail_plastic_offset(std::size_t index) const {
    const auto& body = bodies_[index];
    if (!body.dynamic_guardrail_run) return std::nullopt;
    const auto& run = dynamic_guardrail_runs_[*body.dynamic_guardrail_run];
    if (!run.spec.plastic_support) return std::nullopt;
    const auto mount = std::find_if(run.mounts.begin(), run.mounts.end(), [&](const auto& row) { return row.section == index; });
    return PlaneVector{run.across.x * mount->plastic_offset, run.across.y * mount->plastic_offset};
}

std::optional<GuardrailJointPlasticState> PhysicsWorld::guardrail_next_joint_plastic(std::size_t index) const {
    const auto& body = bodies_[index];
    if (!body.dynamic_guardrail_run) return std::nullopt;
    const auto& run = dynamic_guardrail_runs_[*body.dynamic_guardrail_run];
    if (!run.spec.supported_joint_plasticity) return std::nullopt;
    const auto mount = std::find_if(run.mounts.begin(), run.mounts.end(), [&](const auto& row) { return row.section == index; });
    if (mount == run.mounts.end()) return std::nullopt;
    const auto next = std::next(mount);
    if (next == run.mounts.end() || std::none_of(body.guardrail_links.begin(), body.guardrail_links.end(),
        [&](const auto& link) { return link.section == next->section; })) return std::nullopt;
    return mount->next_joint_plastic;
}

std::optional<GuardrailJointTensionState> PhysicsWorld::guardrail_next_joint_tension(std::size_t index) const {
    const auto& body = bodies_[index];
    if (!body.dynamic_guardrail_run) return std::nullopt;
    const auto& run = dynamic_guardrail_runs_[*body.dynamic_guardrail_run];
    if (!run.spec.supported_joint_tension) return std::nullopt;
    const auto mount = std::find_if(run.mounts.begin(), run.mounts.end(), [&](const auto& row) { return row.section == index; });
    const auto tension = run.tension_link(static_cast<std::size_t>(mount - run.mounts.begin()));
    if (!tension) return std::nullopt;
    const auto& next = *std::next(mount);
    if (std::none_of(body.guardrail_links.begin(), body.guardrail_links.end(),
        [&](const auto& link) { return link.section == next.section; })) return std::nullopt;
    const auto& a = body.state;
    const auto& b = bodies_[next.section].state;
    const PlaneVector relative{(a[X] - mount->anchor.x) - (b[X] - next.anchor.x),
        (a[Y] - mount->anchor.y) - (b[Y] - next.anchor.y)};
    return tension->load(dot(relative, run.across));
}

void PhysicsWorld::add_guardrail_post_limit(const Body& section, double ratio, GuardrailContact& rail) const {
    const auto* post = section.attached_guardrail_post();
    if (!post || ratio <= 0) return;
    const double force = post->spec.attachment_failure_force(section.guardrail_post_failed);
    const double limit = force / section.guardrail_post_stiffness();
    const double displacement = dot({section.state[X] - post->anchor.x, section.state[Y] - post->anchor.y}, rail.outward);
    rail.failures.push_back({section.id, std::nullopt, std::max(0.0, limit - displacement) / ratio,
        force, limit, post->spec.connector_fails_first(section.guardrail_post_failed)});
}

void PhysicsWorld::fail_guardrail_supports(const std::vector<GuardrailContact::FailureLimit>& failures, double time) {
    const auto index_of = [&](const std::u16string& id) {
        return static_cast<std::size_t>(std::find_if(bodies_.begin(), bodies_.end(),
            [&](const Body& body) { return body.id == id; }) - bodies_.begin());
    };
    const auto detach = [](Body& body, std::size_t neighbor) {
        auto& links = body.guardrail_links;
        links.erase(std::remove_if(links.begin(), links.end(),
            [&](const GuardrailLink& link) { return link.section == neighbor; }), links.end());
        if (!body.guardrail_curve) return;
        auto& curve = *body.guardrail_curve;
        if (curve.previous == neighbor) curve.previous.reset();
        if (curve.next == neighbor) curve.next.reset();
        // The last joint can free this section. Keep the current profile until the release check.
    };
    bool topology_changed = false;
    for (const auto& support : failures) {
        const std::size_t first = index_of(support.section);
        auto& a = bodies_[first];
        const double energy = 0.5 * support.failure_force * support.extension;
        if (!support.neighbor) {
            if (support.connector ? !a.attached_guardrail_post() : a.guardrail_post_failed) continue;
            double released_energy = energy;
            if (!support.connector) {
                const auto* post = a.attached_guardrail_post();
                if (post && post->spec.fractured_stiffness) {
                    // The residual spring retains its share of the energy at the same deflection.
                    released_energy *= 1 - *post->spec.fractured_stiffness / post->spec.stiffness;
                } else {
                    a.guardrail_post.reset();
                }
                a.guardrail_post_failed = true;
            } else {
                if (a.guardrail_post->spec.force_displacement_curve) {
                    const auto post = std::find_if(guardrail_post_colliders_.begin(), guardrail_post_colliders_.end(),
                        [first](const auto& candidate) { return candidate.section == first && candidate.direct_motion; });
                    if (post != guardrail_post_colliders_.end()) {
                        const auto& anchor = a.guardrail_post->anchor;
                        const PlaneVector normal{-std::sin(post->shape.yaw), std::cos(post->shape.yaw)};
                        const double displacement = dot({a.state[X] - anchor.x, a.state[Y] - anchor.y}, normal);
                        const double ratio = a.guardrail_post->rail_height_ratio;
                        post->direct_motion->strong = {displacement / ratio, dot({a.state[VX], a.state[VY]}, normal) / ratio,
                            std::max(a.guardrail_post_peak, std::abs(displacement)) / ratio};
                        post->direct_start_time = time;
                    }
                }
                a.guardrail_post_connector_failed = true;
            }
            guardrail_post_failures_.push_back({first, {a.state[X], a.state[Y], a.state[Z] + a.state[Height] / 2},
                time, support.failure_force, support.extension, support.stored_energy.value_or(released_energy), support.connector});
            continue;
        }
        const std::size_t second = index_of(*support.neighbor);
        auto& b = bodies_[second];
        const double width = a.state[Length] / (a.state[Length] + b.state[Length]);
        const auto at = [&](Field field) { return a.state[field] + (b.state[field] - a.state[field]) * width; };
        guardrail_joint_failures_.push_back({{first, second}, {at(X), at(Y), at(Z) + at(Height) / 2},
            time, support.failure_force, support.extension, support.stored_energy.value_or(energy),
            std::nullopt, 0, std::nullopt, support.axial});
        detach(a, second);
        detach(b, first);
        topology_changed = true;
    }
    for (const auto& support : failures) {
        release_unsupported_guardrail(index_of(support.section), time);
        if (support.neighbor) release_unsupported_guardrail(index_of(*support.neighbor), time);
    }
    if (topology_changed) update_guardrail_profiles();
    rebuild_after_move_ = true;
}

const GuardrailProfile* PhysicsWorld::guardrail_profile(std::size_t index) const {
    if (const auto* span = flexible_guardrail_span(index); span && span->bending->spatial) return detached_guardrail_profile(index);
    if (const auto* roll = released_guardrail_roll(index); roll && !roll->sections) return &roll->profile();
    const auto& body = bodies_[index];
    if (body.guardrail_curve) return &body.guardrail_curve->profile;
    if (const auto* detached = detached_guardrail_profile(index)) return detached;
    if (!body.dynamic_guardrail_run) return nullptr;
    const auto depth = dynamic_guardrail_runs_[*body.dynamic_guardrail_run].spec.panel_depth;
    if (!depth) return nullptr;
    const auto& s = body.state;
    auto& profile = body.straight_panel_profile ? *body.straight_panel_profile : body.straight_panel_profile.emplace();
    profile.panel_depth = depth;
    const PlaneVector along{std::cos(s[Yaw]), std::sin(s[Yaw])};
    const auto end = [&](double offset) {
        const RailCenter station{{s[X] + offset * along.x, s[Y] + offset * along.y, s[Z]}, s[Length], s[Width] / 2};
        return sample(station, station, along, 0);
    };
    profile.stations = {end(-s[Length] / 2), end(s[Length] / 2)};
    return &profile;
}

void PhysicsWorld::update_guardrail_profiles() {
    for (std::size_t i = 0; i < bodies_.size(); ++i) update_guardrail_profile(i);
}

void PhysicsWorld::update_guardrail_profile(std::size_t i) {
    const auto center = [&](std::size_t index) {
        const auto& s = bodies_[index].state;
        return RailCenter{{s[X], s[Y], s[Z]}, s[Length], s[Width] / 2};
    };
    auto& body = bodies_[i];
    if (!body.guardrail_curve) return;
    auto& curve = *body.guardrail_curve;
    if (!curve.previous && !curve.next) {
        body.guardrail_curve.reset();
        body.shape.clear();
        return;
    }
    auto& profile = curve.profile;
    const RailCenter current = center(i);
    const auto along = curve.along;
    const auto end = [&](double side) {
        auto free = current;
        free.position[0] += side * along.x * current.length / 2;
        free.position[1] += side * along.y * current.length / 2;
        return free;
    };
    const auto previous = curve.previous ? center(*curve.previous) : end(-1);
    const auto next = curve.next ? center(*curve.next) : end(1);
    const double left_fraction = curve.previous ? previous.length / (previous.length + current.length) : 0;
    const double right_fraction = curve.next ? current.length / (current.length + next.length) : 1;
    profile.stations.resize(2 * samples_per_half + 1);
    profile.joined = {curve.previous.has_value(), curve.next.has_value()};
    for (int k = 0; k < samples_per_half; ++k) {
        const double t = static_cast<double>(k) / samples_per_half;
        profile.stations[k] = sample(previous, current, along, left_fraction + (1 - left_fraction) * t);
        profile.stations[k + samples_per_half] = sample(current, next, along, right_fraction * t);
    }
    profile.stations.back() = sample(current, next, along, right_fraction);

    const double c = std::cos(body.state[Yaw]), s = std::sin(body.state[Yaw]);
    const auto local = [&](const auto& point) {
        const double x = point[0] - current.position[0], y = point[1] - current.position[1];
        return PlaneVector{c * x + s * y, -s * x + c * y};
    };
    std::array<std::array<PlaneVector, 2>, 2 * samples_per_half + 1> outline;
    double radius_squared = 0;
    bool rectangular = true;
    for (std::size_t k = 0; k < outline.size(); ++k) {
        auto& [left, right] = outline[k];
        left = local(profile.stations[k][0]);
        right = local(profile.stations[k][1]);
        radius_squared = std::max({radius_squared, dot(left, left), dot(right, right)});
        constexpr double tolerance = 1e-9;
        rectangular &= std::abs(left.y - current.half_width) < tolerance && std::abs(right.y + current.half_width) < tolerance &&
            std::abs(left.x - right.x) < tolerance && std::abs(left.x) <= current.length / 2 + tolerance;
    }
    rectangular &= std::abs(outline.front()[0].x + current.length / 2) < 1e-9 &&
        std::abs(outline.back()[0].x - current.length / 2) < 1e-9;
    curve.radius = std::sqrt(radius_squared);
    const PlaneVector forward{c * along.x + s * along.y, -s * along.x + c * along.y};
    body.shape.resize(rectangular ? 1 : outline.size() - 1);
    for (std::size_t k = 0; k < body.shape.size(); ++k) {
        const auto [left, right] = outline[k];
        const auto [next_left, next_right] = outline[rectangular ? outline.size() - 1 : k + 1];
        auto& piece = body.shape[k];
        piece.vertices = {left.x, left.y, right.x, right.y, next_right.x, next_right.y, next_left.x, next_left.y};
        piece.seams.clear();
        if (k > 0 || profile.joined[0]) piece.seams.push_back({-forward.x, -forward.y});
        if (k + 1 < body.shape.size() || profile.joined[1]) piece.seams.push_back(forward);
        piece.omit_swept_seams = true;
    }
}

std::pair<std::optional<std::size_t>, double> PhysicsWorld::guardrail_neighbor_weight(const Body& section, PlaneVector point) const {
    if (!section.guardrail_curve) return {std::nullopt, 0};
    const auto& curve = *section.guardrail_curve;
    const double station = dot({point.x - section.state[X], point.y - section.state[Y]}, curve.along);
    const auto neighbor = station < 0 ? curve.previous : curve.next;
    if (!neighbor) return {std::nullopt, 0};
    const auto& s = bodies_[*neighbor].state;
    const double spacing = dot({s[X] - section.state[X], s[Y] - section.state[Y]}, curve.along);
    return {neighbor, smooth(std::clamp(station / spacing, 0.0, 1.0))};
}

double PhysicsWorld::guardrail_contact_participation(const Body& section, const GuardrailContact& rail, PlaneVector point) const {
    const auto [neighbor, fraction] = guardrail_neighbor_weight(section, point);
    if (!neighbor) return 1;
    const auto response = std::find_if(rail.followers.begin(), rail.followers.end(),
        [&](const auto& follower) { return follower.index == *neighbor; });
    if (response == rail.followers.end()) return 1;
    return 1 + (response->ratio - 1) * fraction;
}

}  // namespace junction
