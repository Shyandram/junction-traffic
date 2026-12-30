#include "ragdoll.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>
#include <utility>

namespace junction {
namespace {

constexpr double gravity = 9.81;
constexpr int iterations = 4, probes_per_segment = 4;
constexpr double infinity = std::numeric_limits<double>::infinity();
constexpr double minimum_panel_span = 1e-6;
// Winter's standing joint heights and lumped masses, in foot-to-head order.
constexpr std::array<double, 5> heights{0.03, 0.285, 0.53, 0.845, 1 - 0.095 / 1.75};
constexpr std::array<double, 5> masses{0.061, 0.161, 0.399, 0.314, 0.065};
constexpr std::array<double, 5> radii{0.055, 0.065, 0.14, 0.12, 0.095};
constexpr std::array<double, 4> segment_radii{0.055, 0.08, 0.16, 0.095};
constexpr std::array<double, 3> side_limits{0.3, 0.8, 0.9};
constexpr std::array<double, 3> front_back_limits{2.2, 1.9, 1.1};
using Surface = RagdollSurface;

RagdollPoint subtract(const RagdollPoint& a, const RagdollPoint& b) {
    return {a[0] - b[0], a[1] - b[1], a[2] - b[2]};
}

double length(const RagdollPoint& p) {
    return std::hypot(p[0], p[1], p[2]);
}

double dot(const RagdollPoint& a, const RagdollPoint& b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

double bend(const RagdollPoint& u, const RagdollPoint& w) {
    return std::atan2(length({u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2],
        u[0] * w[1] - u[1] * w[0]}), dot(u, w));
}

struct Silhouette {
    bool inside = false;
    double distance = infinity;
    double x = 0, z = 0, nx = 0, nz = 0;
    std::size_t edge = 0;
};

std::array<double, 2> edge_normal(const FrontProfile& profile, std::size_t edge) {
    const auto [ax, az] = profile[edge];
    const auto [bx, bz] = profile[(edge + 1) % profile.size()];
    const double len = std::hypot(bx - ax, bz - az);
    return {(bz - az) / len, -(bx - ax) / len};
}

Silhouette silhouette(const FrontProfile& profile, double x, double z) {
    Silhouette hit;
    for (std::size_t i = 0, j = profile.size() - 1; i < profile.size(); j = i++) {
        const auto [ax, az] = profile[j];
        const auto [bx, bz] = profile[i];
        if ((az > z) != (bz > z) && x < (bx - ax) * (z - az) / (bz - az) + ax) hit.inside = !hit.inside;
        const double ex = bx - ax, ez = bz - az;
        const double t = std::clamp(((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez), 0.0, 1.0);
        const double px = ax + ex * t, pz = az + ez * t;
        const double distance = std::hypot(x - px, z - pz);
        if (distance < hit.distance) {
            hit.distance = distance;
            hit.x = px;
            hit.z = pz;
            hit.edge = j;
        }
    }
    const double ox = hit.inside ? hit.x - x : x - hit.x;
    const double oz = hit.inside ? hit.z - z : z - hit.z;
    const double len = std::hypot(ox, oz);
    const auto normal = len > 1e-9 ? std::array<double, 2>{ox / len, oz / len} : edge_normal(profile, hit.edge);
    hit.nx = normal[0];
    hit.nz = normal[1];
    return hit;
}

Surface surface_at(const FrontProfile& profile, double x, double z) {
    if (profile[1][1] - profile[0][1] > 1.5) return x > -0.3 ? Surface::Front : Surface::Roof;
    if (z < profile[2][1] + 0.02 && x > -0.2) return Surface::Bumper;
    if (x > profile[4][0] - 0.02) {
        return z < profile[3][1] + 0.05 && x > -0.25 ? Surface::BonnetLeadingEdge : Surface::Bonnet;
    }
    return profile.size() > 5 && x > profile[5][0] ? Surface::Windscreen : Surface::Roof;
}

Surface landmark_surface(const FrontProfile& profile, std::size_t edge) {
    constexpr std::array<Surface, 5> front{Surface::Bumper, Surface::Bumper, Surface::BonnetLeadingEdge, Surface::Bonnet, Surface::Windscreen};
    if (edge < front.size()) return front[edge];
    return edge < profile.size() - 2 ? Surface::Roof : Surface::Front;
}

double taut_tape(const FrontProfile& profile, std::size_t edge, std::array<double, 2> endpoint) {
    // Start at the ground below the bumper face. Retain only the convex turns
    // between the anchor and the point where the tape ends.
    FrontProfile path{{0, 0}};
    const auto extend = [&](const std::array<double, 2>& end) {
        while (path.size() > 1) {
            const auto [ax, az] = path[path.size() - 2];
            const auto [bx, bz] = path.back();
            if ((bx - ax) * (end[1] - bz) > (bz - az) * (end[0] - bx)) break;
            path.pop_back();
        }
        path.push_back(end);
    };
    for (std::size_t i = 1; i <= edge; ++i) extend(profile[i]);
    extend(endpoint);
    double distance = 0;
    for (std::size_t i = 1; i < path.size(); ++i) {
        distance += std::hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
    }
    return distance;
}

}  // namespace

double front_windscreen_base_setback(const FrontLandmarks& heights) {
    const auto& shape = heights.longitudinal.value();
    const double bumper_to_base = shape.windscreen_base_height_m - heights.bumper_top_m;
    const double tape_after_bumper = shape.windscreen_wad_m - heights.bumper_top_m;
    const auto horizontal_leg = [](double length, double rise) {
        if (!(length > rise)) throw std::invalid_argument("windscreen_wad_m is too short to reach the windscreen base");
        return std::sqrt((length - rise) * (length + rise));
    };
    double base = horizontal_leg(tape_after_bumper, bumper_to_base);
    const double lead = shape.bonnet_leading_edge_setback_m;
    const double bumper_to_lead = heights.bonnet_leading_edge_m - heights.bumper_top_m;
    if (base * bumper_to_lead > lead * bumper_to_base) {
        const double tape_after_lead = tape_after_bumper - std::hypot(lead, bumper_to_lead);
        base = lead + horizontal_leg(tape_after_lead, bumper_to_base - bumper_to_lead);
    }
    if (!(base - lead >= minimum_panel_span && shape.windscreen_top_setback_m - base >= minimum_panel_span)) {
        throw std::invalid_argument("windscreen_wad_m must place the base between the bonnet leading edge and windscreen top");
    }
    return base;
}

const FrontProfile& ragdoll_front(unsigned kind) {
    static const std::array<FrontProfile, 5> profiles{{
        {{-0.06, 0.16}, {0, 0.32}, {0, 0.52}, {-0.12, 0.74}, {-1.05, 0.93}, {-1.85, 1.38}, {-3.2, 1.42}, {-4.4, 1.0}, {-4.45, 0.18}},
        {{-0.06, 0.22}, {0, 0.4}, {0, 0.62}, {-0.08, 0.98}, {-1.0, 1.12}, {-1.7, 1.62}, {-3.6, 1.68}, {-4.7, 1.62}, {-4.75, 0.24}},
        {{-0.04, 0.22}, {0, 0.42}, {0, 0.65}, {-0.1, 1.05}, {-0.6, 1.25}, {-1.25, 1.95}, {-4.9, 2.0}, {-5.0, 0.25}},
        {{0, 0.35}, {0, 2.55}, {-0.25, 2.95}, {-2.3, 2.95}, {-2.3, 1.35}, {-9.0, 1.35}, {-9.0, 0.35}},
        {{0, 0.3}, {0, 2.85}, {-0.2, 3.05}, {-12.0, 3.05}, {-12.0, 0.3}},
    }};
    return profiles.at(kind);
}

FrontProfile ragdoll_front(unsigned kind, const FrontLandmarks& landmarks, double vehicle_length) {
    if (kind > 2) throw std::invalid_argument("Front landmarks require a hooded vehicle profile");
    FrontProfile profile = ragdoll_front(kind);
    // Hooded profiles use the same landmark order. Interpolate the other heights between their neighbours.
    const std::array<double, 5> original{0, profile[1][1], profile[2][1], profile[3][1], profile[6][1]};
    const std::array<double, 5> specified{0, landmarks.bumper_bottom_m, landmarks.bumper_top_m,
        landmarks.bonnet_leading_edge_m, landmarks.roof_height_m};
    for (auto& point : profile) {
        const auto upper = std::lower_bound(original.begin() + 1, original.end() - 1, point[1]);
        const auto i = static_cast<std::size_t>(upper - original.begin());
        const double fraction = (point[1] - original[i - 1]) / (original[i] - original[i - 1]);
        point[1] = specified[i - 1] + fraction * (specified[i] - specified[i - 1]);
    }
    if (landmarks.longitudinal) {
        const auto& shape = *landmarks.longitudinal;
        const double base = front_windscreen_base_setback(landmarks);
        const double top = shape.windscreen_top_setback_m;
        if (!(vehicle_length - top >= minimum_panel_span)) {
            throw std::invalid_argument("windscreen top setback must be shorter than the vehicle length");
        }
        const double reference_top = profile[5][0], reference_rear = profile.back()[0];
        for (std::size_t i = 6; i < profile.size(); ++i) {
            const double fraction = (profile[i][0] - reference_top) / (reference_rear - reference_top);
            profile[i][0] = -top - fraction * (vehicle_length - top);
        }
        profile[3][0] = -shape.bonnet_leading_edge_setback_m;
        profile[4] = {-base, shape.windscreen_base_height_m};
        profile[5] = {-top, shape.windscreen_top_height_m};
    }
    return profile;
}

PedestrianImpact::PedestrianImpact(RagdollSpec options)
    : spec(std::move(options)), cos_(std::cos(spec.heading)), sin_(std::sin(spec.heading)) {
    for (int i = 0; i < 5; ++i) {
        radius_[i] = radii[i] * spec.height / 1.75;
        inverse_mass_[i] = 1 / (masses[i] * spec.mass);
        const double z = spec.ground_z + (i == 0 ? radius_[i] : heights[i] * spec.height);
        position_[i] = {spec.origin[0], spec.origin[1], z};
        previous_[i] = {spec.origin[0] - spec.walk[0] * substep, spec.origin[1] - spec.walk[1] * substep, z};
    }
    std::size_t count = 0;
    for (int i = 0; i < 4; ++i) {
        rest_[i] = length(subtract(position_[i + 1], position_[i]));
        for (int k = i == 0 ? 0 : 1; k <= probes_per_segment; ++k) {
            const int part = k == probes_per_segment ? i + 1 : k == 0 ? 0 : i == 3 ? 4 : i + 5;
            probes_[count++] = {i, part, double(k) / probes_per_segment, segment_radii[i] * spec.height / 1.75};
        }
    }
    advance_to_contact();
    clock = time_;
}

PedestrianImpact::Vehicle PedestrianImpact::vehicle_at(double t) const {
    const double braking = contact_time_ < 0 ? 0 : std::max(0.0, t - contact_time_ - spec.brake_delay);
    const double stop = spec.speed / std::max(1e-6, spec.brake);
    const double brake_time = std::min(braking, stop);
    const double distance = spec.speed * (t - braking) + spec.speed * brake_time - spec.brake * brake_time * brake_time / 2;
    return {spec.front[0] + cos_ * distance, spec.front[1] + sin_ * distance,
        braking >= stop ? 0 : spec.speed - spec.brake * brake_time};
}

RagdollPoint PedestrianImpact::local(const RagdollPoint& p, Vehicle vehicle) const {
    const double dx = p[0] - vehicle.x, dy = p[1] - vehicle.y;
    return {dx * cos_ + dy * sin_, p[2] - spec.ground_z, -dx * sin_ + dy * cos_};
}

void PedestrianImpact::advance_to_contact() {
    const auto start = vehicle_at(0);
    double gap = infinity;
    for (int i = 0; i < 5; ++i) gap = std::min(gap, local(position_[i], start)[0] - radius_[i]);
    const double closing = spec.speed - (spec.walk[0] * cos_ + spec.walk[1] * sin_);
    const double lateral_walk = -spec.walk[0] * sin_ + spec.walk[1] * cos_;
    const double t = gap > 0.02 ? (closing > 0 ? (gap - 0.02) / closing : infinity) : 0;
    miss_ = true;
    if (std::isfinite(t)) {
        for (int i = 0; i < 5; ++i) {
            if (std::abs(local(position_[i], start)[2] + lateral_walk * (t + 0.05)) <= spec.width / 2 + radius_[i]) miss_ = false;
        }
    }
    if (spec.skip_approach && t > 0 && !miss_) {
        time_ = t;
        for (int i = 0; i < 5; ++i) {
            for (int axis = 0; axis < 2; ++axis) {
                position_[i][axis] += spec.walk[axis] * t;
                previous_[i][axis] += spec.walk[axis] * t;
            }
        }
    }
    start_ = time_;
}

void PedestrianImpact::step_to(double time) {
    clock = std::max(clock, time);
    while (!settled_ && time_ + substep <= clock + 1e-9) step_once();
    if (settled_) time_ = clock;
}

void PedestrianImpact::run(double until) {
    while (!settled_ && time_ < until) step_once();
    clock = std::max(clock, time_);
}

void PedestrianImpact::step_once() {
    constexpr double h = substep, damp = 1 - 0.02 * h;
    const auto before = position_;
    std::array<double, 3> prior_bend;
    for (int i = 0; i < 3; ++i) prior_bend[i] = bend(subtract(before[i + 1], before[i]), subtract(before[i + 2], before[i + 1]));
    for (int i = 0; i < 5; ++i) {
        auto& p = position_[i];
        const auto d = subtract(p, previous_[i]);
        p[0] += d[0] / h * h * damp;
        p[1] += d[1] / h * h * damp;
        p[2] += (d[2] / h * damp - gravity * h) * h;
    }
    time_ += h;
    const auto vehicle = vehicle_at(time_), prior = vehicle_at(time_ - h);
    for (int iteration = 0; iteration < iterations; ++iteration) {
        segments();
        joints(prior_bend);
        vehicle_contacts(vehicle, prior, before);
        ground_contacts(before);
    }
    const double cap = (2 * spec.speed + 5) * h;
    double speed = 0, ahead = infinity;
    bool grounded = true;
    for (int i = 0; i < 5; ++i) {
        auto& p = position_[i];
        const auto displacement = subtract(p, before[i]);
        const double distance = length(displacement);
        if (distance > cap) for (int axis = 0; axis < 3; ++axis) p[axis] = before[i][axis] + displacement[axis] * cap / distance;
        speed = std::max(speed, length(subtract(p, before[i])) / h);
        grounded &= p[2] - spec.ground_z < radius_[i] + 0.25;
        const auto [x, z, lateral] = local(p, vehicle);
        if (std::abs(lateral) <= spec.width / 2 + radius_[i]) ahead = std::min(ahead, x - radius_[i]);
    }
    previous_ = before;
    if (contact_time_ >= 0) {
        double total = 0, vx = 0, vy = 0;
        for (int i = 0; i < 5; ++i) {
            total += 1 / inverse_mass_[i];
            vx += (position_[i][0] - before[i][0]) / inverse_mass_[i];
            vy += (position_[i][1] - before[i][1]) / inverse_mass_[i];
        }
        peak_speed_ = std::max(peak_speed_, std::hypot(vx / total / h, vy / total / h));
    }
    rest_time_ = speed < 0.05 && (vehicle.speed == 0 || (grounded && ahead > 0.3)) ? rest_time_ + h : 0;
    if (rest_time_ > 0.3) {
        settled_ = true;
        previous_ = position_;
    }
}

void PedestrianImpact::segments() {
    for (int i = 0; i < 4; ++i) {
        auto& a = position_[i];
        auto& b = position_[i + 1];
        const auto d = subtract(b, a);
        const double len = length(d);
        if (len < 1e-9) continue;
        const double wi = inverse_mass_[i], wj = inverse_mass_[i + 1];
        const double correction = (len - rest_[i]) / len / (wi + wj);
        for (int axis = 0; axis < 3; ++axis) {
            a[axis] += d[axis] * correction * wi;
            b[axis] -= d[axis] * correction * wj;
        }
    }
}

void PedestrianImpact::joints(const std::array<double, 3>& prior_bend) {
    const auto& limits = spec.side_on ? side_limits : front_back_limits;
    for (int i = 0; i < 3; ++i) {
        const auto u = subtract(position_[i + 1], position_[i]);
        const auto w = subtract(position_[i + 2], position_[i + 1]);
        const double lu = length(u), lw = length(w);
        if (lu < 1e-6 || lw < 1e-6) continue;
        const double angle = bend(u, w);
        const double excess = std::min(angle - limits[i], std::max(0.0, angle - prior_bend[i]) + 0.0002);
        if (excess <= 0) continue;
        const double c = std::cos(angle), s = std::max(1e-6, std::sin(angle));
        RagdollPoint gradient[3];
        for (int axis = 0; axis < 3; ++axis) {
            const double uh = u[axis] / lu, wh = w[axis] / lw;
            const double gu = -(wh - c * uh) / (lu * s), gw = -(uh - c * wh) / (lw * s);
            gradient[0][axis] = -gu;
            gradient[1][axis] = gu - gw;
            gradient[2][axis] = gw;
        }
        double denominator = 0;
        for (int k = 0; k < 3; ++k) denominator += inverse_mass_[i + k] * dot(gradient[k], gradient[k]);
        if (denominator < 1e-12) continue;
        const double lambda = excess / denominator;
        for (int k = 0; k < 3; ++k) {
            for (int axis = 0; axis < 3; ++axis) position_[i + k][axis] -= inverse_mass_[i + k] * gradient[k][axis] * lambda;
        }
    }
}

RagdollPoint PedestrianImpact::point(const Probe& probe, const RagdollPoints& points) const {
    const auto& a = points[probe.segment];
    const auto& b = points[probe.segment + 1];
    return {a[0] + (b[0] - a[0]) * probe.t, a[1] + (b[1] - a[1]) * probe.t, a[2] + (b[2] - a[2]) * probe.t};
}

void PedestrianImpact::apply_probe(const Probe& probe, const RagdollPoint& delta) {
    const int i = probe.segment, j = i + 1;
    const double t = probe.t, wi = inverse_mass_[i] * (1 - t), wj = inverse_mass_[j] * t;
    const double norm = (1 - t) * wi + t * wj;
    if (norm <= 0) return;
    for (int axis = 0; axis < 3; ++axis) {
        position_[i][axis] += delta[axis] * wi / norm;
        position_[j][axis] += delta[axis] * wj / norm;
    }
}

void PedestrianImpact::vehicle_contacts(Vehicle vehicle, Vehicle prior, const RagdollPoints& before) {
    struct Correction { const Probe* probe = nullptr; RagdollPoint delta{}; double depth = 0; };
    std::array<Correction, 4> deepest{};
    const double half_width = spec.width / 2;
    for (const auto& probe : probes_) {
        const auto p = point(probe, position_);
        const auto [x, z, lateral] = local(p, vehicle);
        const double max_z = spec.has_longitudinal_front ? 4 + probe.radius : 4;
        if (x < spec.profile.back()[0] - 0.5 || x > 0.5 || z > max_z || std::abs(lateral) > half_width + probe.radius) continue;
        const auto hit = silhouette(spec.profile, x, z);
        double depth = probe.radius + (hit.inside ? hit.distance : -hit.distance);
        if (depth <= 0) continue;
        double nx = hit.nx, nz = hit.nz;
        RagdollPoint normal;
        Surface surface;
        std::optional<std::size_t> contour_edge;
        const auto q = point(probe, before);
        const auto [qx, qz, qlat] = local(q, prior);
        if (std::abs(qlat) > half_width + probe.radius) {
            const double side = lateral < 0 ? -1 : 1;
            depth = half_width + probe.radius - std::abs(lateral);
            normal = {-sin_ * side, cos_ * side, 0};
            surface = Surface::Side;
        } else {
            std::size_t edge = hit.edge;
            // Keep a crossing probe on the face it entered through.
            if (hit.inside) {
                const auto entry = silhouette(spec.profile, qx, qz);
                if (!entry.inside) {
                    const auto [ax, az] = spec.profile[entry.edge];
                    const auto [ex, ez] = edge_normal(spec.profile, entry.edge);
                    const double distance = (x - ax) * ex + (z - az) * ez;
                    if (distance < probe.radius) {
                        nx = ex;
                        nz = ez;
                        depth = probe.radius - distance;
                        edge = entry.edge;
                    }
                }
            }
            if (nz < -0.2) { nx = 1; nz = 0; }
            normal = {nx * cos_, nx * sin_, nz};
            if (spec.has_longitudinal_front) {
                surface = landmark_surface(spec.profile, edge);
                if (edge + 1 < spec.profile.size()) contour_edge = edge;
            } else {
                surface = surface_at(spec.profile, hit.x, hit.z);
            }
        }
        if (depth <= 0) continue;
        const RagdollPoint slip{p[0] - q[0] - (vehicle.x - prior.x), p[1] - q[1] - (vehicle.y - prior.y), p[2] - q[2]};
        const double along = dot(slip, normal);
        depth = std::min(depth, std::max(0.0, -along) + 0.00002);
        const RagdollPoint tangent{slip[0] - normal[0] * along, slip[1] - normal[1] * along, slip[2] - normal[2] * along};
        const double tl = length(tangent), scale = tl > 1e-12 ? std::min(1.0, spec.vehicle_mu * depth / tl) : 0;
        auto& correction = deepest[probe.segment];
        if (depth > correction.depth) {
            correction = {&probe, {normal[0] * depth - tangent[0] * scale, normal[1] * depth - tangent[1] * scale,
                normal[2] * depth - tangent[2] * scale}, depth};
        }
        record(probe, surface, &vehicle, normal, p, q, contour_edge);
    }
    for (const auto& correction : deepest) if (correction.probe) apply_probe(*correction.probe, correction.delta);
}

void PedestrianImpact::ground_contacts(const RagdollPoints& before) {
    for (const auto& probe : probes_) {
        const auto p = point(probe, position_);
        const double depth = spec.ground_z + probe.radius - p[2];
        if (depth <= 0) continue;
        const auto q = point(probe, before);
        const double sx = p[0] - q[0], sy = p[1] - q[1], sl = std::hypot(sx, sy);
        const double limit = spec.ground_mu * std::min(depth, std::max(0.0, q[2] - p[2]) + 0.0001);
        const double scale = sl > 1e-12 ? std::min(1.0, limit / sl) : 0;
        apply_probe(probe, {-sx * scale, -sy * scale, depth});
        if (contact_time_ >= 0) record(probe, Surface::Ground, nullptr, {0, 0, 1}, p, q);
    }
}

void PedestrianImpact::record(const Probe& probe, Surface surface, const Vehicle* vehicle, const RagdollPoint& normal,
    const RagdollPoint& p, const RagdollPoint& q, std::optional<std::size_t> contour_edge) {
    if (vehicle && contact_time_ < 0) contact_time_ = time_;
    auto& touched = touched_[probe.part][static_cast<std::size_t>(surface)];
    if (touched) return;
    touched = true;
    auto relative = subtract(p, q);
    for (auto& v : relative) v /= substep;
    if (vehicle) {
        relative[0] -= vehicle->speed * cos_;
        relative[1] -= vehicle->speed * sin_;
    }
    const double tape_distance = vehicle ? wrap(local(p, *vehicle), contour_edge) : 0;
    contacts_.push_back({probe.part, surface, time_, p, std::abs(dot(relative, normal)), tape_distance});
}

double PedestrianImpact::wrap(const RagdollPoint& p, std::optional<std::size_t> contour_edge) const {
    const auto& profile = spec.profile;
    double total = profile.front()[1], best = infinity, along = 0;
    std::size_t closest_edge = 0;
    std::array<double, 2> closest_point{};
    const std::size_t end = contour_edge ? *contour_edge + 1 : profile.size() - 1;
    for (std::size_t i = contour_edge.value_or(0); i < end; ++i) {
        const auto [ax, az] = profile[i];
        const double ex = profile[i + 1][0] - ax, ez = profile[i + 1][1] - az, len = std::hypot(ex, ez);
        const double t = std::clamp(((p[0] - ax) * ex + (p[1] - az) * ez) / (len * len), 0.0, 1.0);
        const double distance = std::hypot(p[0] - ax - ex * t, p[1] - az - ez * t);
        if (distance < best) {
            best = distance;
            along = total + len * t;
            closest_edge = i;
            closest_point = {ax + ex * t, az + ez * t};
        }
        total += len;
    }
    return spec.has_longitudinal_front ? taut_tape(profile, closest_edge, closest_point) : along;
}

RagdollPoint PedestrianImpact::center() const {
    RagdollPoint result{};
    double total = 0;
    for (int i = 0; i < 5; ++i) {
        const double mass = 1 / inverse_mass_[i];
        total += mass;
        for (int axis = 0; axis < 3; ++axis) result[axis] += position_[i][axis] * mass;
    }
    for (auto& coordinate : result) coordinate /= total;
    return result;
}

RagdollPoint PedestrianImpact::velocity() const {
    RagdollPoint result{};
    if (settled_) return result;
    double total = 0;
    for (int i = 0; i < 5; ++i) {
        const double mass = 1 / inverse_mass_[i];
        total += mass;
        for (int axis = 0; axis < 3; ++axis) result[axis] += (position_[i][axis] - previous_[i][axis]) * mass;
    }
    for (auto& coordinate : result) coordinate = coordinate / total / substep;
    return result;
}

double PedestrianImpact::base() const {
    double low = infinity;
    for (int i = 0; i < 5; ++i) low = std::min(low, position_[i][2] - radius_[i]);
    return std::max(spec.ground_z, low);
}

void PedestrianImpact::set_points(const double* points) {
    for (auto* chain : {&position_, &previous_}) {
        for (auto& p : *chain) {
            std::copy_n(points, 3, p.begin());
            points += 3;
        }
    }
}

std::array<double, 5> ragdoll_radii() { return radii; }

void PedestrianImpact::append_state(std::vector<double>& out, bool contacts) const {
    out.insert(out.end(), {time_, clock, start_, double(miss_), double(settled_), contact_time_, peak_speed_});
    for (const auto* chain : {&position_, &previous_}) {
        for (const auto& p : *chain) out.insert(out.end(), p.begin(), p.end());
    }
    if (contacts) {
        for (const auto& c : contacts_) out.insert(out.end(), {double(c.part), double(c.surface), c.time,
            c.point[0], c.point[1], c.point[2], c.closing, c.wrap});
    }
}

}  // namespace junction
