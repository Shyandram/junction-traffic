#include "world.h"
#include "body.h"
#include "spatial_vector.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <numeric>
#include <stdexcept>

namespace junction {
namespace {

PlaneVector vehicle_witness(PlaneVector origin, double yaw, PlaneVector point) {
    const double c = std::cos(yaw), s = std::sin(yaw);
    return {origin.x + c * point.x - s * point.y, origin.y + s * point.x + c * point.y};
}

PlaneVector vehicle_local_witness(PlaneVector origin, double yaw, PlaneVector point) {
    return vehicle_witness({}, -yaw, {point.x - origin.x, point.y - origin.y});
}

constexpr double face_tolerance = 1e-7;

SweepBody drift_sweep(SweepBody body, double time) noexcept {
    body.x += body.vx * time;
    body.y += body.vy * time;
    body.z += body.vz * time;
    body.yaw += body.yaw_rate * time;
    return body;
}

PlaneVector guardrail_gap_gradient(PlaneVector across, double reference_projection, double slope) {
    // The sweep normal sets the compression scale. The current profile determines the direction.
    return {reference_projection * (across.x - slope * across.y),
        reference_projection * (across.y + slope * across.x)};
}

struct SprungRailArms {
    double pitch = 0, roll = 0;

    double speed(const VehicleState& v) const {
        return pitch * v.pitch_rate + roll * v.roll_rate;
    }

    double mobility(const VehicleState& v, SprungRailArms other) const {
        return pitch * other.pitch / v.spec.pitch_inertia + roll * other.roll / v.spec.roll_inertia;
    }
};

SprungRailArms sprung_rail_arms(double yaw, double nose_down_pitch, spatial::Vector offset, PlaneVector direction) {
    const auto axes = sprung_chassis_axes(yaw, -nose_down_pitch, 0);
    const spatial::Vector force{direction.x, direction.y, 0};
    return {spatial::dot(spatial::cross(axes[1], offset), force), spatial::dot(spatial::cross(axes[0], offset), force)};
}

double projected_extent(const SweepBody& body, PlaneVector axis) {
    if (body.front_bands) {
        double extent = -std::numeric_limits<double>::infinity();
        for (const auto& band : *body.front_bands) {
            const auto section = sweep_band_at(body, body.z + (band.lower + band.upper) / 2);
            extent = std::max(extent, projected_extent(section, axis));
        }
        return extent;
    }
    const double c = std::cos(body.yaw), s = std::sin(body.yaw);
    if (body.vertex_count != 0) {
        const double x = c * axis.x + s * axis.y, y = -s * axis.x + c * axis.y;
        double extent = -std::numeric_limits<double>::infinity();
        for (std::size_t i = 0; i < body.vertex_count; ++i) {
            extent = std::max(extent, body.outline[2 * i] * x + body.outline[2 * i + 1] * y);
        }
        return extent;
    }
    return (body.length * std::abs(c * axis.x + s * axis.y) +
        body.width * std::abs(-s * axis.x + c * axis.y)) / 2;
}

std::array<double, 2> projected_footprint(const SweepBody& face, const SweepBody& other, PlaneVector local_tangent) {
    const auto tangent = vehicle_witness({}, face.yaw, local_tangent);
    const double offset = (other.x - face.x) * tangent.x + (other.y - face.y) * tangent.y;
    return {offset - projected_extent(other, {-tangent.x, -tangent.y}), offset + projected_extent(other, tangent)};
}

double contact_extent(const SweepBody& body, const SpatialFrontHull* hull, PlaneVector axis, const SweepResult& hit) {
    if (!hull || !hit.normal_z) return projected_extent(sweep_band_at(body, hit.z), axis);
    const double c = std::cos(body.yaw), s = std::sin(body.yaw);
    const double x = c * axis.x + s * axis.y, y = -s * axis.x + c * axis.y;
    double extent = -std::numeric_limits<double>::infinity();
    for (const auto& point : hull->points) extent = std::max(extent, point[0] * x + point[1] * y);
    return extent;
}

double average_force(const CampbellMaterial& material, double lo, double hi, double peak, double residual) {
    // Integrate force over the proposed displacement. This keeps the impulse work consistent with
    // the two bodies' midpoint velocities, including a step that crosses yield or zero force.
    const double elastic = material.unloading_stiffness;
    const double yield = material.yield_force / elastic;
    const bool loading = hi > lo;
    if (!loading) std::swap(lo, hi);
    const double travel = hi - lo;
    if (travel <= 1e-12 * std::max(1.0, std::abs(hi))) return elastic * std::max(0.0, lo - residual);

    const double branch = loading ? std::max(yield, peak) : hi;
    const double elastic_low = std::max(lo, residual);
    const double elastic_high = std::min(hi, branch);
    double work = 0;
    if (elastic_high > elastic_low) {
        work += 0.5 * elastic * (elastic_high - elastic_low) * ((elastic_low - residual) + (elastic_high - residual));
    }
    if (hi > branch) {
        const double lower = std::max(lo, branch);
        const auto& drop = material.load_drop;
        const double upper = drop ? std::min(hi, drop->compression) : hi;
        if (upper > lower) {
            work += (upper - lower) * (material.yield_force + 0.5 * material.crush_stiffness * ((lower - yield) + (upper - yield)));
        }
        if (drop && hi > drop->compression) {
            const double from = std::max(lower, drop->compression);
            const double after = drop->retained_force_fraction *
                (material.yield_force + material.crush_stiffness * (drop->compression - yield));
            work += (hi - from) * (after + 0.5 * material.crush_stiffness * ((from - drop->compression) + (hi - drop->compression)));
        }
    }
    return work / travel;
}

double loading_time(const CampbellContact& pulse, double compression) {
    double lo = 0, hi = pulse.peak_time();
    for (int i = 0; i < 64; ++i) {
        const double middle = lo + (hi - lo) / 2;
        if (pulse.at(middle).compression < compression) lo = middle;
        else hi = middle;
    }
    return hi;
}

}  // namespace

void PhysicsWorld::copy_campbell_contacts(const PhysicsWorld& other) {
    campbell_material_ = other.campbell_material_;
    campbell_width_scaling_ = other.campbell_width_scaling_;
    campbell_friction_ = other.campbell_friction_;
    coupled_campbell_ = other.coupled_campbell_;
    permanent_campbell_crush_ = other.permanent_campbell_crush_;
    localized_campbell_crush_ = other.localized_campbell_crush_;
    height_local_campbell_crush_ = other.height_local_campbell_crush_;
    moving_campbell_crush_ = other.moving_campbell_crush_;
    profiled_campbell_faces_ = other.profiled_campbell_faces_;
    permanent_crush_face_stiffness_ = other.permanent_crush_face_stiffness_;
    campbell_contacts_ = other.campbell_contacts_;
    guardrail_post_contacts_ = other.guardrail_post_contacts_;
    released_pole_contacts_ = other.released_pole_contacts_;
}

bool PhysicsWorld::ActiveCampbell::involves(std::size_t index) const {
    return index == pair.first || index == pair.second ||
        (rail && std::any_of(rail->followers.begin(), rail->followers.end(),
            [&](const GuardrailFollower& section) { return section.index == index; }));
}

std::vector<std::size_t> PhysicsWorld::active_campbell_bodies() const {
    std::vector<std::size_t> result;
    for (const auto& contact : campbell_contacts_) {
        result.push_back(contact.pair.first);
        result.push_back(contact.pair.second);
        if (contact.articulated) for (const auto index : {contact.pair.first, contact.pair.second}) {
            if (index >= bodies_.size()) continue;
            const auto link = bodies_[index].articulation;
            if (!link || *link >= articulations_.size()) continue;
            const auto [a, b] = articulations_[*link].pair;
            result.push_back(index == a ? b : a);
        }
        if (contact.rail) {
            for (const auto& follower : contact.rail->followers) result.push_back(follower.index);
        }
    }
    for (const auto& post : guardrail_post_contacts_) {
        result.push_back(post.impact.pair.first);
        result.push_back(post.impact.pair.second);
    }
    for (const auto& contact : released_pole_contacts_) {
        result.push_back(contact.pair.first);
        result.push_back(contact.pair.second);
        const auto vehicle = contact.pole_side == 0 ? contact.pair.second : contact.pair.first;
        if (const auto link = bodies_[vehicle].articulation) {
            const auto [tractor, trailer] = articulations_[*link].pair;
            result.push_back(vehicle == tractor ? trailer : tractor);
        }
    }
    return result;
}

void PhysicsWorld::reindex_campbell_contacts(const std::vector<std::u16string>& ids) {
    released_pole_contacts_.erase(std::remove_if(released_pole_contacts_.begin(), released_pole_contacts_.end(), [&](auto& contact) {
        const auto first = std::find(ids.begin(), ids.end(), contact.ids[0]);
        const auto second = std::find(ids.begin(), ids.end(), contact.ids[1]);
        if (first == ids.end() || second == ids.end()) return true;
        contact.pair = {static_cast<std::size_t>(first - ids.begin()), static_cast<std::size_t>(second - ids.begin())};
        return false;
    }), released_pole_contacts_.end());
    guardrail_post_contacts_.erase(std::remove_if(guardrail_post_contacts_.begin(), guardrail_post_contacts_.end(), [&](auto& contact) {
        const auto first = std::find(ids.begin(), ids.end(), contact.ids[0]);
        const auto second = std::find(ids.begin(), ids.end(), contact.ids[1]);
        if (first == ids.end() || second == ids.end()) return true;
        contact.impact.pair = {static_cast<std::size_t>(first - ids.begin()), static_cast<std::size_t>(second - ids.begin())};
        return false;
    }), guardrail_post_contacts_.end());
    auto contact = campbell_contacts_.begin();
    while (contact != campbell_contacts_.end()) {
        const auto first = std::find(ids.begin(), ids.end(), contact->ids[0]);
        const auto second = std::find(ids.begin(), ids.end(), contact->ids[1]);
        if (first == ids.end() || second == ids.end()) {
            contact = campbell_contacts_.erase(contact);
        } else {
            contact->pair = {static_cast<std::size_t>(first - ids.begin()), static_cast<std::size_t>(second - ids.begin())};
            if (contact->rail) {
                auto& rail = *contact->rail;
                auto follower = rail.followers.begin();
                while (follower != rail.followers.end()) {
                    const auto found = std::find(ids.begin(), ids.end(), follower->id);
                    if (found == ids.end()) {
                        rail.connection_lost = true;
                        follower = rail.followers.erase(follower);
                    } else {
                        follower->index = static_cast<std::size_t>(found - ids.begin());
                        ++follower;
                    }
                }
            }
            ++contact;
        }
    }
}

bool PhysicsWorld::shares_campbell_body(Pair pair) const {
    return std::any_of(campbell_contacts_.begin(), campbell_contacts_.end(), [&](const auto& contact) {
        const auto linked = [&](std::size_t index) {
            const auto joint = bodies_[index].articulation;
            return contact.articulated && joint &&
                (bodies_[contact.pair.first].articulation == joint || bodies_[contact.pair.second].articulation == joint);
        };
        return contact.involves(pair.first) || contact.involves(pair.second) || linked(pair.first) || linked(pair.second);
    });
}

bool PhysicsWorld::is_campbell_pair(Pair pair, std::optional<std::size_t> fixed_piece) const {
    if (std::any_of(released_pole_contacts_.begin(), released_pole_contacts_.end(), [&](const auto& contact) {
        return ordered(contact.pair) == ordered(pair);
    })) return true;
    return std::any_of(campbell_contacts_.begin(), campbell_contacts_.end(), [&](const auto& contact) {
        if (contact.pair == pair || contact.pair == Pair{pair.second, pair.first}) {
            return !fixed_piece || !contact.hit.fixed_piece || !contact.pole_compression || !contact.pole_compression->shared ||
                contact.hit.fixed_piece == fixed_piece;
        }
        if (!contact.rail || !contact.rail->dynamic || !contact.rail->dynamic->vehicle_contact_point) return false;
        const auto vehicle = contact.rail->side == 0 ? contact.pair.second : contact.pair.first;
        return (pair.first == vehicle && contact.involves(pair.second)) || (pair.second == vehicle && contact.involves(pair.first));
    });
}

bool PhysicsWorld::collect_guardrail_support(std::size_t index, GuardrailContact& rail) const {
    struct Section { GuardrailLink link; double ratio = 0, joint_load_per_m = 0; };
    for (const auto& link : bodies_[index].guardrail_links) {
        std::vector<Section> path;
        auto previous = index;
        auto next = link;
        while (true) {
            const auto& body = bodies_[next.section];
            if (!body.guardrail || shares_campbell_body({next.section, next.section})) return false;
            path.push_back({next});
            const auto continuation = std::find_if(body.guardrail_links.begin(), body.guardrail_links.end(),
                [&](const auto& edge) { return edge.section != previous; });
            if (continuation == body.guardrail_links.end()) break;
            previous = next.section;
            next = *continuation;
        }

        // Condense the elastic sections back towards the hit. A joint sees the post stiffness
        // in parallel with the rest of its chain, and that support in series with the joint.
        double further_support = 0;
        for (auto it = path.rbegin(); it != path.rend(); ++it) {
            const auto& body = bodies_[it->link.section];
            double support = body.guardrail->unloading_stiffness + further_support;
            support += body.guardrail_post_stiffness();
            const double joint = it->link.stiffness;
            it->ratio = joint / (joint + support);
            further_support = joint * (support / (joint + support));
            it->joint_load_per_m = further_support;
        }
        rail.adjacent_stiffness += further_support;
        double cumulative = 1.0;
        auto parent = index;
        for (const auto& section : path) {
            const auto& body = bodies_[section.link.section];
            const double load_per_m = cumulative * section.joint_load_per_m;
            if (section.link.failure_force > 0 && load_per_m > 0) {
                rail.failures.push_back({bodies_[parent].id, body.id, section.link.failure_force / load_per_m,
                    section.link.failure_force, section.link.failure_force / section.link.stiffness});
            }
            cumulative *= section.ratio;
            add_guardrail_post_limit(body, cumulative, rail);
            rail.followers.push_back({section.link.section, body.id, {body.state[X], body.state[Y]}, cumulative});
            parent = section.link.section;
        }
    }
    rail.linked_count = rail.followers.size();
    return true;
}

std::optional<PlaneVector> PhysicsWorld::moving_guardrail_witness(const DynamicGuardrailRun& run, SweepBody vehicle,
    PlaneVector previous, double side, double height, double prediction_time) const {
    vehicle = sweep_band_at(vehicle, height);
    const auto& origin = run.mounts.front().anchor;
    const auto& end = run.mounts.back().anchor;
    const PlaneVector forward{run.across.y, -run.across.x};
    const double span = (end.x - origin.x) * forward.x + (end.y - origin.y) * forward.y;
    const double direction = std::copysign(1.0, span);
    const PlaneVector along{direction * forward.x, direction * forward.y};
    const PlaneVector inward{side * run.across.x, side * run.across.y};
    const auto project = [&](PlaneVector point) {
        const double x = point.x - origin.x, y = point.y - origin.y;
        return PlaneVector{x * along.x + y * along.y, x * inward.x + y * inward.y};
    };
    std::vector<GuardrailSurfaceStation> stations;
    stations.reserve(run.mounts.size() + 2);
    for (const auto& mount : run.mounts) {
        const auto& s = bodies_[mount.section].state;
        const auto center = project({s[X] + prediction_time * s[VX], s[Y] + prediction_time * s[VY]});
        stations.push_back({project(mount.anchor).x, center.y, s[Width] / 2});
    }
    auto first = stations.front(), last = stations.back();
    first.station -= bodies_[run.mounts.front().section].state[Length] / 2;
    last.station += bodies_[run.mounts.back().section].state[Length] / 2;
    stations.insert(stations.begin(), first);
    stations.push_back(last);

    const auto rectangle = LongitudinalCrush{}.outline(vehicle.length, vehicle.width);
    const auto* vertices = vehicle.vertex_count ? vehicle.outline : rectangle.data();
    const auto count = vehicle.vertex_count ? vehicle.vertex_count : rectangle.size() / 2;
    std::vector<PlaneVector> outline;
    outline.reserve(count);
    for (std::size_t i = 0; i < count; ++i) {
        outline.push_back(project(vehicle_witness({vehicle.x, vehicle.y}, vehicle.yaw, {vertices[2 * i], vertices[2 * i + 1]})));
    }
    const auto witness = guardrail_surface_witness(outline, stations, project(previous));
    if (!witness) return std::nullopt;
    return PlaneVector{origin.x + witness->x * along.x + witness->y * inward.x, origin.y + witness->x * along.y + witness->y * inward.y};
}

PhysicsWorld::GuardrailLoad PhysicsWorld::moving_guardrail_load(const DynamicGuardrailRun& run, PlaneVector point,
    double prediction_time, double surface_side) const {
    const PlaneVector along{run.across.y, -run.across.x};
    const auto& origin = run.mounts.front().anchor;
    const auto projected = [&](PlaneVector value) { return (value.x - origin.x) * along.x + (value.y - origin.y) * along.y; };
    const auto last = run.mounts.size() - 1;
    const double end = projected(run.mounts[last].anchor);
    const double direction = std::copysign(1.0, end);
    const double station = projected(point);
    const double half_first = bodies_[run.mounts.front().section].state[Length] / 2;
    const double half_last = bodies_[run.mounts[last].section].state[Length] / 2;
    const bool outside = station * direction < -half_first || (station - end) * direction > half_last;
    if (station * direction <= 0) return {0, 0, 0, 0, outside};
    if ((station - end) * direction >= 0) return {last, last, 0, 0, outside};
    const auto right = std::upper_bound(run.mounts.begin(), run.mounts.end(), station * direction,
        [&](double x, const GuardrailMount& mount) { return x < projected(mount.anchor) * direction; });
    const auto index = static_cast<std::size_t>(right - run.mounts.begin());
    const auto& left = run.mounts[index - 1];
    const double left_station = projected(left.anchor);
    const double gap = projected(right->anchor) - left_station;
    const double fraction = std::clamp((station - left_station) / gap, 0.0, 1.0);
    const auto displacement = [&](const GuardrailMount& mount) {
        const auto& state = bodies_[mount.section].state;
        const auto& reference = surface_side != 0 ? origin : mount.anchor;
        const double position = (state[X] - reference.x) * run.across.x + (state[Y] - reference.y) * run.across.y;
        const double velocity = state[VX] * run.across.x + state[VY] * run.across.y;
        return position + prediction_time * velocity;
    };
    double slope = (displacement(*right) - displacement(left)) * (6 * fraction * (1 - fraction) / gap);
    if (surface_side != 0) {
        slope -= surface_side * (bodies_[right->section].state[Width] - bodies_[left.section].state[Width]) / (2 * gap);
    }
    return {index - 1, index, fraction * fraction * (3 - 2 * fraction), slope, outside};
}

bool PhysicsWorld::solve_wheel_guardrail_beam(Pair pair, const SweepResult& hit, bool project_overlap) {
    const bool wheel_first = bodies_[pair.first].guardrail_loose_wheel;
    if (!wheel_first && !bodies_[pair.second].guardrail_loose_wheel) return false;
    auto& wheel = bodies_[wheel_first ? pair.first : pair.second];
    const auto& rail = bodies_[wheel_first ? pair.second : pair.first];
    if (!rail.dynamic_guardrail_run || rail.guardrail_released || hit.normal_z) return false;

    const auto& run = dynamic_guardrail_runs_[*rail.dynamic_guardrail_run];
    const PlaneVector normal = wheel_first ? PlaneVector{-hit.normal.x, -hit.normal.y} : hit.normal;
    const PlaneVector point{hit.x, hit.y};
    const auto load = moving_guardrail_load(run, point);
    const double projection = normal.x * run.across.x + normal.y * run.across.y;
    const std::array<std::size_t, 2> indices{run.mounts[load.first].section, run.mounts[load.second].section};
    const std::array<double, 2> weights{1 - load.fraction, load.fraction};
    std::array<double, 2> mobilities{};
    double surface_speed = 0, rail_mobility = 0;
    for (std::size_t i = 0; i < indices.size(); ++i) {
        const auto& s = bodies_[indices[i]].state;
        mobilities[i] = weights[i] * projection / (s[Length] * run.spec.mass_per_length);
        rail_mobility += weights[i] * projection * mobilities[i];
        surface_speed += weights[i] * (s[VX] * normal.x + s[VY] * normal.y);
    }
    auto moving = wheel.contact();
    const auto speed = contact_point_velocity(moving, point, hit.z);
    const double closing = surface_speed - (speed.x * normal.x + speed.y * normal.y);
    const spatial::Vector direction{normal.x, normal.y, 0};
    const double mobility = rail_mobility + contact_point_inverse_mass(moving, point, hit.z, direction, direction);
    if (closing > 0 && mobility > 0) {
        // A wheel contact produces an inelastic impulse on the beam's guided lateral masses.
        // Keep the vehicle's active contact spring, which reads the new nodal velocities at the next solve.
        const double impulse = closing / mobility;
        apply_contact_point_impulse(moving, point, hit.z, spatial::scale(direction, impulse));
        wheel.apply(moving);
        for (std::size_t i = 0; i < indices.size(); ++i) {
            auto& s = bodies_[indices[i]].state;
            s[VX] -= run.across.x * mobilities[i] * impulse;
            s[VY] -= run.across.y * mobilities[i] * impulse;
        }
        const double loss = 0.5 * impulse * closing;
        if (closing >= resting_speed) {
            const ContactRow row{0, double(pair.first), double(pair.second), time_ + (project_overlap ? dt_ : elapsed_),
                hit.x, hit.y, hit.z, hit.normal.x, hit.normal.y, hit.width, impulse, 0, closing, loss, closing,
                0, physics_contact_wheel_guardrail_beam};
            output_.insert(output_.end(), row.begin(), row.end());
        } else {
            sustain(pair, hit, impulse, 0, loss, HorizontalContactWork{0, 0});
        }
    }
    if (project_overlap) {
        const double correction = 0.8 * std::max(0.0, hit.depth - 0.004);
        wheel.state[X] += correction * normal.x;
        wheel.state[Y] += correction * normal.y;
    } else {
        rebuild_after_move_ = true;
    }
    return true;
}

bool PhysicsWorld::start_dynamic_guardrail(Pair pair, const SweepResult& hit, double relative, std::size_t side) {
    const auto index = side == 0 ? pair.first : pair.second;
    const auto& section = bodies_[index];
    const auto& run = dynamic_guardrail_runs_[*section.dynamic_guardrail_run];
    const auto& vehicle = bodies_[side == 0 ? pair.second : pair.first];
    const double sign = side == 0 ? -1.0 : 1.0;
    const PlaneVector toward{sign * hit.normal.x, sign * hit.normal.y};
    const double projection = toward.x * run.across.x + toward.y * run.across.y;
    const double longitudinal = std::abs(toward.x * run.across.y - toward.y * run.across.x);
    if (longitudinal > (section.guardrail_curve ? 0.6 : 1e-8)) return false;
    const PlaneVector point{hit.x, hit.y};
    const auto [neighbor, weight] = guardrail_neighbor_weight(section, point);
    const double surface_side = run.spec.follow_vehicle_surface ? std::copysign(1.0, projection) : 0;
    const auto moving = run.spec.follow_contact ? std::optional{moving_guardrail_load(run, point, 0, surface_side)} : std::nullopt;
    if (moving && moving->outside) return false;
    const PlaneVector gradient = moving ? guardrail_gap_gradient(run.across, projection, moving->slope) : toward;
    double rail_velocity = 0;
    double installation_origin_offset = 0, installation_peak = 0;
    GuardrailContact rail{side, {section.state[X], section.state[Y]},
        {std::copysign(1.0, projection) * run.across.x, std::copysign(1.0, projection) * run.across.y},
        section.state[Width], 0, {}, 0, false, 1, {}, std::nullopt};
    for (std::size_t i = 0; i < run.mounts.size(); ++i) {
        const auto& mount = run.mounts[i];
        const auto& member = bodies_[mount.section];
        if (shares_campbell_body({mount.section, mount.section})) return false;
        const double coefficient = moving ? (i == moving->first ? 1 - moving->fraction : 0) + (i == moving->second ? moving->fraction : 0) :
            mount.section == index ? 1 - weight : mount.section == neighbor ? weight : 0;
        if (coefficient != 0) rail_velocity += coefficient * (member.state[VX] * toward.x + member.state[VY] * toward.y);
        installation_peak = std::max(installation_peak, (member.state[X] - mount.anchor.x) * rail.outward.x +
            (member.state[Y] - mount.anchor.y) * rail.outward.y);
        if (mount.section == index) {
            installation_origin_offset = (point.x - mount.anchor.x) * rail.outward.x + (point.y - mount.anchor.y) * rail.outward.y +
                projected_extent(member.upright_sweep(), rail.outward);
        } else {
            rail.followers.push_back({mount.section, member.id, {member.state[X], member.state[Y]}, 0});
        }
    }
    const auto arm = [&](const Body& body) {
        return (point.x - body.state[X]) * hit.normal.y - (point.y - body.state[Y]) * hit.normal.x;
    };
    const double lever = (point.x - vehicle.state[X]) * gradient.y - (point.y - vehicle.state[Y]) * gradient.x;
    const double inverse_translation = moving ? vehicle.state[InvMass] * (gradient.x * gradient.x + gradient.y * gradient.y) : vehicle.state[InvMass];
    double inverse_mass = inverse_translation + lever * lever * vehicle.state[InvInertia];
    double approach = vehicle.state[VX] * gradient.x + vehicle.state[VY] * gradient.y + lever * vehicle.state[YawRate];
    if (vehicle.has_guardrail_suspension()) {
        const auto& v = *vehicle.vehicle;
        const auto arms = sprung_rail_arms(vehicle.state[Yaw], v.pitch,
            {point.x - vehicle.state[X], point.y - vehicle.state[Y],
                hit.z - vehicle.state[Z] - v.spec.cg_height - v.heave.displacement}, gradient);
        inverse_mass += arms.mobility(v, arms);
        approach += arms.speed(v);
    }
    const double mass = 1 / inverse_mass;
    const double closing = approach - rail_velocity;
    if (closing < resting_speed) return false;
    GuardrailDynamicContact contact{{{{0, projection * (1 - weight)}, {0, projection * weight}}},
        mass, run.spec.contact_stiffness, approach};
    rail.dynamic = GuardrailContact::DynamicPulse{contact,
        !moving && neighbor && weight > 0 ? std::optional{bodies_[*neighbor].id} : std::nullopt};
    if (moving) {
        const auto& s = vehicle.state;
        rail.dynamic->vehicle_contact_point = vehicle_local_witness({s[X], s[Y]}, s[Yaw], point);
    }
    if (run.spec.plastic_support || run.spec.supported_joint_plasticity) rail.dynamic->plastic_work_j = 0;
    rail.dynamic->installation_origin_offset = installation_origin_offset;
    rail.dynamic->installation_peak = installation_peak;
    rail.linked_count = rail.followers.size();
    const auto& a = bodies_[pair.first];
    const auto& b = bodies_[pair.second];
    campbell_contacts_.push_back({pair, {a.id, b.id}, hit, CampbellContact(mass, closing, *section.guardrail),
        mass, closing, relative, {arm(a), arm(b)}, 0, std::move(rail), std::nullopt});
    if (run.spec.record_contact_start) {
        const auto vehicle_index = side == 0 ? pair.second : pair.first;
        const ContactRow row{physics_guardrail_contact_start_row, double(vehicle_index), double(index), time_ + elapsed_,
            hit.x, hit.y, hit.z, closing, relative};
        output_.insert(output_.end(), row.begin(), row.end());
    }
    return true;
}

double PhysicsWorld::next_dynamic_guardrail_failure(double horizon) {
    if (horizon <= 0 || !advance_dynamic_guardrails(horizon, true)) {
        return std::numeric_limits<double>::infinity();
    }
    // Each trial takes its own midpoint sample of the sliding contact Jacobian.
    // Keep the crossed side of the bracket so move() executes the support change.
    double lower = 0, upper = horizon;
    while (upper - lower > 1e-11) {
        const double middle = lower + (upper - lower) / 2;
        if (advance_dynamic_guardrails(middle, true)) upper = middle;
        else lower = middle;
    }
    return upper;
}

bool PhysicsWorld::advance_dynamic_guardrails(double dt, bool preview) {
    bool joint_failed = false;
    const auto releases_before = guardrail_releases_.size();
    for (std::size_t run_id = 0; run_id < dynamic_guardrail_runs_.size(); ++run_id) {
        auto& run = dynamic_guardrail_runs_[run_id];
        const bool timed_tension_failure = run.spec.supported_joint_tension && run.spec.supported_joint_tension->failure_tension;
        const bool timed_failure = run.spec.event_timed_support_failure || timed_tension_failure;
        if (preview && !timed_failure) continue;
        auto active = std::find_if(campbell_contacts_.begin(), campbell_contacts_.end(), [&](const ActiveCampbell& contact) {
            if (!contact.rail || !contact.rail->dynamic) return false;
            const auto section = contact.rail->side == 0 ? contact.pair.first : contact.pair.second;
            return bodies_[section].dynamic_guardrail_run == run_id;
        });
        const bool loaded = active != campbell_contacts_.end();
        if (!loaded && std::none_of(run.mounts.begin(), run.mounts.end(), [&](const auto& mount) {
            const auto& s = bodies_[mount.section].state;
            return mount.moving || s[X] != mount.anchor.x || s[Y] != mount.anchor.y || s[VX] != 0 || s[VY] != 0;
        })) continue;
        const auto& across = run.across;
        struct PostLimit { double force, deflection; bool connector; };
        std::vector<GuardrailDynamicSection> nodes;
        std::vector<std::optional<PostLimit>> post_limits(run.mounts.size());
        std::vector<double> joints, joint_limits;
        nodes.reserve(run.mounts.size());
        joints.reserve(run.mounts.size() - 1);
        joint_limits.reserve(run.mounts.size() - 1);
        for (std::size_t i = 0; i < run.mounts.size(); ++i) {
            const auto& mount = run.mounts[i];
            const auto& body = bodies_[mount.section];
            const auto& s = body.state;
            const double displacement = (s[X] - mount.anchor.x) * across.x + (s[Y] - mount.anchor.y) * across.y;
            const double velocity = s[VX] * across.x + s[VY] * across.y;
            const double support = body.guardrail_post_stiffness();
            const auto& material = *body.guardrail;
            const auto plastic = run.spec.plastic_support && material.crush_stiffness < material.unloading_stiffness
                ? std::optional{GuardrailDynamicSection::PlasticSupport{material.yield_force, material.crush_stiffness, mount.plastic_offset}}
                : std::nullopt;
            nodes.push_back({s[Length] * run.spec.mass_per_length, material.unloading_stiffness,
                run.spec.support_damping, displacement, velocity, support, plastic});
            if (const auto* post = body.attached_guardrail_post()) {
                if (const auto* curve = post->rail_curve()) {
                    const double peak = std::max(body.guardrail_post_peak, std::abs(displacement));
                    const auto connector = post->spec.connector_failure_force ?
                        curve->first_displacement_at_force(*post->spec.connector_failure_force) : std::nullopt;
                    nodes.back().post_loading.emplace(GuardrailDynamicSection::PostLoading{curve, peak});
                    if (connector || post->spec.curve_end_fractures) {
                        const double limit = connector.value_or(curve->points.back().displacement);
                        post_limits[i] = PostLimit{curve->force(limit), limit, connector.has_value()};
                    }
                } else {
                    post_limits[i] = PostLimit{post->spec.attachment_failure_force(body.guardrail_post_failed), 0,
                        post->spec.connector_fails_first(body.guardrail_post_failed)};
                }
            }
            if (i + 1 == run.mounts.size()) continue;
            const auto edge = std::find_if(body.guardrail_links.begin(), body.guardrail_links.end(), [&](const GuardrailLink& link) {
                return link.section == run.mounts[i + 1].section;
            });
            joints.push_back(edge == body.guardrail_links.end() ? 0 : edge->stiffness);
            joint_limits.push_back(edge == body.guardrail_links.end() ? 0 : edge->failure_force);
            if (joints.back() > 0) nodes.back().next_joint_tension = run.tension_link(i);
            if (joints.back() > 0 && run.spec.supported_joint_plasticity) {
                nodes.back().next_joint_plastic.emplace(GuardrailDynamicSection::JointPlastic{
                    *run.spec.supported_joint_plasticity, mount.next_joint_plastic});
            }
        }
        const auto past_post_limit = [&](std::size_t i, const GuardrailDynamicSection& node, double displacement) {
            const auto& limit = post_limits[i];
            return limit && (node.post_loading ? node.post_loading->peak >= limit->deflection :
                std::abs(displacement) * node.post_stiffness >= limit->force);
        };
        const auto past_joint_limit = [&](std::size_t i, double extension) {
            return joint_limits[i] > 0 && joints[i] * extension >= joint_limits[i];
        };
        const auto past_tension_limit = [&](std::size_t i, double relative) {
            const auto& axial = nodes[i].next_joint_tension;
            return axial && axial->law.failure_tension && axial->load(relative).tension >= *axial->law.failure_tension;
        };
        const auto joint_extension = [](const auto& state, std::size_t i) {
            const auto& section = state[i];
            const double extension = section.displacement - state[i + 1].displacement;
            return section.next_joint_plastic ? extension - section.next_joint_plastic->state.permanent_offset : extension;
        };
        GuardrailSupportLimit support_limit;
        if (preview) {
            if (std::none_of(post_limits.begin(), post_limits.end(), [](const auto& post) { return post.has_value(); }) &&
                std::none_of(joint_limits.begin(), joint_limits.end(), [](double force) { return force > 0; }) &&
                (!timed_tension_failure || std::none_of(nodes.begin(), nodes.end(), [](const auto& node) { return node.next_joint_tension.has_value(); }))) continue;
            support_limit = [&](const auto& before, const auto& state, double span) {
                // Midpoint's average velocity also defines a quadratic path with the
                // two endpoint speeds. Check its turning point for a brief overload.
                const auto peak = [span](double x0, double x1, double v0, double v1) {
                    const double endpoints = std::max(std::abs(x0), std::abs(x1));
                    if (v0 == 0 || v1 == 0 || std::signbit(v0) == std::signbit(v1)) return endpoints;
                    const double fraction = std::abs(v0) / (std::abs(v0) + std::abs(v1));
                    return std::max(endpoints, std::abs(x0 + (span / 2) * fraction * v0));
                };
                for (std::size_t i = 0; i < state.size(); ++i) {
                    const auto& a = before[i];
                    const auto& b = state[i];
                    if (const auto& limit = post_limits[i]; limit && run.spec.event_timed_support_failure) {
                        const double extension = peak(a.displacement, b.displacement, a.velocity, b.velocity);
                        if (b.post_loading ? std::max(extension, b.post_loading->peak) >= limit->deflection :
                            extension * b.post_stiffness >= limit->force) return true;
                    }
                    if (i == joints.size()) continue;
                    const auto& next_a = before[i + 1];
                    const auto& next_b = state[i + 1];
                    const double x0 = a.displacement - next_a.displacement, x1 = b.displacement - next_b.displacement;
                    const double v0 = a.velocity - next_a.velocity, v1 = b.velocity - next_b.velocity;
                    if (const auto& link = b.next_joint_tension; link && link->law.failure_tension) {
                        const double initial_span = link->chord.y;
                        if (past_tension_limit(i, peak(x0 + initial_span, x1 + initial_span, v0, v1) - initial_span)) return true;
                    }
                    if (joint_limits[i] <= 0 || !run.spec.event_timed_support_failure) continue;
                    if (b.next_joint_plastic) {
                        // Committed midpoint travel is linear, and the joint law is monotone on that travel.
                        if (past_joint_limit(i, std::max(std::abs(joint_extension(before, i)), std::abs(joint_extension(state, i))))) return true;
                        continue;
                    }
                    if (past_joint_limit(i, peak(x0, x1, v0, v1))) return true;
                }
                return false;
            };
        }
        const auto has_offset = [&] {
            return std::any_of(nodes.begin(), nodes.end(), [](const auto& node) {
                return (node.plastic && node.plastic->offset != 0) ||
                    (node.next_joint_plastic && node.next_joint_plastic->state.permanent_offset != 0);
            });
        };
        const auto at_rest = [&](bool deformed) {
            constexpr double position_tolerance = 1e-6, speed_tolerance = 1e-5;
            for (std::size_t i = 0; i < nodes.size(); ++i) {
                const auto& node = nodes[i];
                if (std::abs(node.velocity) >= speed_tolerance) return false;
                if (!deformed) {
                    if (std::abs(node.displacement) >= position_tolerance) return false;
                    continue;
                }
                const double offset = node.plastic ? node.plastic->offset : 0;
                const double post_extension = node.post_loading ? std::copysign(node.post_loading->curve->elastic_displacement(
                    node.displacement, node.post_loading->peak, node.post_stiffness), node.displacement) : node.displacement;
                double force = node.stiffness * (node.displacement - offset) + node.post_stiffness * post_extension;
                if (i != 0) force += joints[i - 1] * -joint_extension(nodes, i - 1);
                if (i + 1 < nodes.size()) force += joints[i] * joint_extension(nodes, i);
                if (i != 0 && nodes[i - 1].next_joint_tension) {
                    force -= nodes[i - 1].next_joint_tension->average_transverse_force(nodes[i - 1].displacement - node.displacement, 0);
                }
                if (node.next_joint_tension) {
                    force += node.next_joint_tension->average_transverse_force(node.displacement - nodes[i + 1].displacement, 0);
                }
                if (std::abs(force) >= node.stiffness * position_tolerance) return false;
            }
            return true;
        };
        if (!loaded && (run.spec.plastic_support || run.spec.supported_joint_plasticity) &&
            std::none_of(run.mounts.begin(), run.mounts.end(), [](const auto& mount) { return mount.moving; }) &&
            at_rest(has_offset())) continue;
        GuardrailDynamicContact* contact = nullptr;
        std::optional<GuardrailContact::DynamicPulse> trial_pulse;
        Body* vehicle = nullptr;
        decltype(Body::state) trial_state;
        VehicleState* sprung = nullptr;
        const PlaneVector* local_witness = nullptr;
        PlaneVector toward{}, tangent{}, start_position{};
        SprungRailArms normal_arms{}, tangent_arms{};
        double lever = 0, tangent_lever = 0, approach = 0, slip = 0, start_yaw = 0;
        std::size_t center = 0;
        if (loaded) {
            auto& rail = *active->rail;
            if (preview) trial_pulse = rail.dynamic;
            auto& dynamic = preview ? *trial_pulse : *rail.dynamic;
            contact = &dynamic.contact;
            const auto index = rail.side == 0 ? active->pair.first : active->pair.second;
            for (std::size_t i = 0; i < run.mounts.size(); ++i) {
                const auto section = run.mounts[i].section;
                if (section == index) contact->load[0].section = center = i;
                if (dynamic.neighbor && bodies_[section].id == *dynamic.neighbor) contact->load[1].section = i;
            }
            vehicle = &bodies_[rail.side == 0 ? active->pair.second : active->pair.first];
            if (preview) {
                trial_state = vehicle->state;
                if (!(vehicle->unsprung_tandem && has_tyre_step_edges(articulations_[*vehicle->articulation]))) {
                    advance_rigid_bodies(trial_state.data(), 1, dt);
                }
                if (vehicle->trailer_road_pitch && vehicle->trailer_road_pitch->inverse_inertia) trial_state[Z] = vehicle->state[Z];
            }
            const auto& s = preview ? trial_state : vehicle->state;
            sprung = vehicle->has_guardrail_suspension() ? vehicle->vehicle.get() : nullptr;
            const double sign = rail.side == 0 ? -1.0 : 1.0;
            toward = {sign * active->hit.normal.x, sign * active->hit.normal.y};
            lever = sign * active->arms[1 - rail.side];
            const double half = dt / 2;
            const PlaneVector midpoint{s[X] - half * s[VX], s[Y] - half * s[VY]};
            const double midpoint_yaw = s[Yaw] - half * s[YawRate];
            PlaneVector point{active->hit.x, active->hit.y};
            const auto suspension_arms = [&](PlaneVector direction) {
                const auto at_midpoint = [&](double displacement, double rate) {
                    if (preview) displacement += dt * rate;
                    return displacement - half * rate;
                };
                const double heave = at_midpoint(sprung->heave.displacement, sprung->heave.rate);
                return sprung_rail_arms(midpoint_yaw, at_midpoint(sprung->pitch, sprung->pitch_rate),
                    {point.x - midpoint.x, point.y - midpoint.y, active->hit.z - s[Z] - sprung->spec.cg_height - heave}, direction);
            };
            if (dynamic.vehicle_contact_point) {
                // move() has drifted the vehicle through dt. Reconstruct its start for edge detection
                // and use both bodies' predicted midpoint for the contact Jacobian.
                local_witness = &*dynamic.vehicle_contact_point;
                start_position = {s[X] - dt * s[VX], s[Y] - dt * s[VY]};
                start_yaw = s[Yaw] - dt * s[YawRate];
                point = vehicle_witness(midpoint, midpoint_yaw, *local_witness);
                const double projection = toward.x * across.x + toward.y * across.y;
                const double surface_side = run.spec.follow_vehicle_surface ? std::copysign(1.0, projection) : 0;
                if (surface_side != 0) {
                    auto outline = vehicle->upright_sweep();
                    outline.x = midpoint.x;
                    outline.y = midpoint.y;
                    outline.yaw = midpoint_yaw;
                    outline.z = s[Z];
                    if (const auto witness = moving_guardrail_witness(run, outline, point, surface_side, active->hit.z, half)) {
                        point = *witness;
                        *dynamic.vehicle_contact_point = vehicle_local_witness(midpoint, midpoint_yaw, point);
                    }
                }
                const auto load = moving_guardrail_load(run, point, half, surface_side);
                contact->load = {{{load.first, projection * (1 - load.fraction)}, {load.second, projection * load.fraction}}};
                // The same slope enters the relative speed and the vehicle impulse.
                toward = guardrail_gap_gradient(across, projection, load.slope);
                lever = (point.x - midpoint.x) * toward.y - (point.y - midpoint.y) * toward.x;
                contact->effective_mass = 1 / (s[InvMass] * (toward.x * toward.x + toward.y * toward.y) + lever * lever * s[InvInertia]);
                if (run.spec.contact_friction > 0) {
                    const double normal_scale = std::hypot(toward.x, toward.y);
                    tangent = {-toward.y / normal_scale, toward.x / normal_scale};
                    tangent_lever = (point.x - midpoint.x) * tangent.y - (point.y - midpoint.y) * tangent.x;
                    slip = s[VX] * tangent.x + s[VY] * tangent.y + tangent_lever * s[YawRate];
                    const double inverse = s[InvMass] + tangent_lever * tangent_lever * s[InvInertia];
                    const double cross = lever * tangent_lever * s[InvInertia];
                    const double ratio = (tangent.x * across.x + tangent.y * across.y) / projection;
                    contact->friction = GuardrailDynamicContact::Friction{
                        run.spec.contact_friction * normal_scale, slip, inverse, cross, ratio};
                }
            }
            approach = s[VX] * toward.x + s[VY] * toward.y + lever * s[YawRate];
            if (sprung) {
                normal_arms = suspension_arms(toward);
                const double normal_translation = s[InvMass] * (toward.x * toward.x + toward.y * toward.y);
                contact->effective_mass = 1 / (normal_translation + lever * lever * s[InvInertia] +
                    normal_arms.mobility(*sprung, normal_arms));
                approach += normal_arms.speed(*sprung);
                if (auto& friction = contact->friction) {
                    tangent_arms = suspension_arms(tangent);
                    slip += tangent_arms.speed(*sprung);
                    friction->velocity = slip;
                    friction->inverse_mass += tangent_arms.mobility(*sprung, tangent_arms);
                    friction->cross_inverse_mass += normal_arms.mobility(*sprung, tangent_arms);
                }
            }
            contact->approach_velocity = approach;
        }

        const auto drift_correction = [&](double span, double travel, double tangent_travel) {
            const double normal = travel - span * approach;
            if (!contact->friction) return PlaneVector{normal * contact->effective_mass, 0};
            const auto& friction = *contact->friction;
            const double tangential = tangent_travel - span * slip;
            const double ratio = friction.cross_inverse_mass / friction.inverse_mass;
            const double normal_correction = (normal - ratio * tangential) /
                (1 / contact->effective_mass - ratio * friction.cross_inverse_mass);
            return PlaneVector{normal_correction, tangential / friction.inverse_mass - ratio * normal_correction};
        };
        const auto beyond_edge = [&](double span, double travel, double tangent_travel) {
            const auto& s = preview ? trial_state : vehicle->state;
            const auto correction = drift_correction(span, travel, tangent_travel);
            PlaneVector position{start_position.x + span * s[VX] + s[InvMass] * toward.x * correction.x,
                start_position.y + span * s[VY] + s[InvMass] * toward.y * correction.x};
            double yaw = start_yaw + span * s[YawRate] + s[InvInertia] * lever * correction.x;
            if (contact->friction) {
                position.x += s[InvMass] * tangent.x * correction.y;
                position.y += s[InvMass] * tangent.y * correction.y;
                yaw += s[InvInertia] * tangent_lever * correction.y;
            }
            if (!run.spec.follow_vehicle_surface) {
                return moving_guardrail_load(run, vehicle_witness(position, yaw, *local_witness)).outside;
            }
            const auto& first = run.mounts.front();
            const auto& last = run.mounts.back();
            const PlaneVector forward{across.y, -across.x};
            const double length = (last.anchor.x - first.anchor.x) * forward.x + (last.anchor.y - first.anchor.y) * forward.y;
            const double direction = std::copysign(1.0, length);
            const PlaneVector along{direction * forward.x, direction * forward.y};
            const double station = (position.x - first.anchor.x) * along.x + (position.y - first.anchor.y) * along.y;
            auto geometry = vehicle->upright_sweep();
            geometry.z = s[Z];
            auto outline = sweep_band_at(geometry, active->hit.z);
            outline.yaw = yaw;
            const double low = -bodies_[first.section].state[Length] / 2;
            const double high = std::abs(length) + bodies_[last.section].state[Length] / 2;
            return station + projected_extent(outline, along) < low ||
                station - projected_extent(outline, {-along.x, -along.y}) > high;
        };
        const auto initial = !preview && timed_failure ? nodes : std::vector<GuardrailDynamicSection>{};
        const auto result = local_witness ? advance_guardrail_contact_to_edge(nodes, joints, dt, *contact, beyond_edge, support_limit) :
            advance_guardrail_dynamics(nodes, joints, dt, contact, support_limit);
        if (preview) {
            if (result.support_limit_reached) return true;
            continue;
        }
        for (const auto& crack : result.post_cracks) {
            const auto& mount = run.mounts[crack.section];
            const auto& body = bodies_[mount.section];
            const auto& limit = post_limits[crack.section];
            if (limit && limit->deflection < crack.deflection) continue;
            mark_guardrail_post_crack(mount.section, GuardrailPostAxis::strong, crack, time_ + elapsed_,
                {mount.anchor.x, mount.anchor.y, body.state[Z] + body.state[Height] / 2});
        }
        const bool following_load = local_witness != nullptr;
        const bool deformed = has_offset();
        const bool settled = !loaded && run.spec.support_damping > 0 && at_rest(deformed);
        std::vector<GuardrailContact::FailureLimit> failures;
        double released_structural_energy = 0;
        for (std::size_t i = 0; i < nodes.size(); ++i) {
            auto& mount = run.mounts[i];
            const auto& node = nodes[i];
            auto& body = bodies_[mount.section];
            const double displacement = settled && !deformed ? 0 : node.displacement;
            const double velocity = settled ? 0 : node.velocity;
            mount.plastic_offset = node.plastic ? node.plastic->offset : 0;
            mount.next_joint_plastic = node.next_joint_plastic ? node.next_joint_plastic->state : GuardrailJointPlasticState{};
            mount.moving = !settled && (displacement != 0 || velocity != 0);
            body.state[X] = mount.anchor.x + across.x * displacement;
            body.state[Y] = mount.anchor.y + across.y * displacement;
            body.state[VX] = across.x * velocity;
            body.state[VY] = across.y * velocity;
            const auto& loading = node.post_loading;
            if (loading) body.guardrail_post_peak = post_limits[i] ? std::min(loading->peak, post_limits[i]->deflection) : loading->peak;
            update_attached_post_motion(mount.section);
            if (const auto& limit = post_limits[i]) {
                const bool overloaded = past_post_limit(i, node, displacement) ||
                    (!initial.empty() && past_post_limit(i, initial[i], initial[i].displacement));
                if (loading) {
                    const auto& curve = *loading->curve;
                    if (overloaded) {
                        const double elastic = curve.elastic_displacement(displacement, loading->peak, node.post_stiffness);
                        const double stored = 0.5 * node.post_stiffness * elastic * elastic;
                        released_structural_energy += stored;
                        failures.push_back({body.id, std::nullopt, 0, limit->force, limit->deflection, limit->connector, stored});
                    }
                } else {
                    const double extension = std::abs(displacement);
                    const double load = extension * node.post_stiffness;
                    if (overloaded) {
                        failures.push_back({body.id, std::nullopt, 0, load, extension, limit->connector});
                    }
                }
            }
            if (i < joints.size()) {
                const double relative = node.displacement - nodes[i + 1].displacement;
                const double extension = std::abs(joint_extension(nodes, i));
                const double load = joints[i] * extension;
                const double start_relative = initial.empty() ? relative : initial[i].displacement - initial[i + 1].displacement;
                const bool tension_failure = past_tension_limit(i, relative) || past_tension_limit(i, start_relative);
                if (tension_failure || past_joint_limit(i, extension) || (!initial.empty() &&
                    past_joint_limit(i, std::abs(joint_extension(initial, i))))) {
                    std::optional<double> stored;
                    if (const auto& plastic = node.next_joint_plastic) {
                        const double k = joints[i], h = plastic->law.post_yield_stiffness / (1 - plastic->law.post_yield_stiffness / k);
                        const double offset = plastic->state.permanent_offset;
                        stored = 0.5 * (load * extension + h * offset * offset);
                    }
                    double failure_load = load, failure_extension = std::abs(relative);
                    if (const auto& link = node.next_joint_tension) {
                        const auto end = link->load(relative);
                        stored = stored.value_or(0.5 * load * extension) + end.stored_energy;
                        if (tension_failure) {
                            const auto start = link->load(start_relative);
                            const auto reached = start.tension > end.tension ? start : end;
                            failure_load = reached.tension;
                            failure_extension = reached.extension;
                        }
                    }
                    if (stored) released_structural_energy += *stored;
                    failures.push_back({body.id, bodies_[run.mounts[i + 1].section].id, 0, failure_load,
                        failure_extension, false, stored, tension_failure});
                    joint_failed = true;
                }
            }
        }
        for (const auto& mount : run.mounts) update_guardrail_profile(mount.section);
        const double failure_time = time_ + elapsed_ + dt;
        const bool can_release = run.spec.release_isolated_sections || run.spec.release_connected_spans;
        if (can_release || following_load) {
            if (!failures.empty()) fail_guardrail_supports(failures, failure_time);
        } else if (std::any_of(failures.begin(), failures.end(), [](const auto& failure) { return failure.axial; })) {
            failures.erase(std::remove_if(failures.begin(), failures.end(), [](const auto& failure) { return !failure.axial; }), failures.end());
            released_structural_energy = 0;
            for (const auto& failure : failures) released_structural_energy += failure.stored_energy.value_or(0);
            fail_guardrail_supports(failures, failure_time);
        }
        const auto spans = failures.empty() ? std::vector<std::vector<std::size_t>>{} : unsupported_guardrail_spans(run);
        if (loaded) {
            auto& s = vehicle->state;
            auto& rail = *active->rail;
            auto& pulse = *rail.dynamic;
            const auto correction = drift_correction(dt, result.vehicle_travel, result.tangent_travel);
            s[X] += s[InvMass] * toward.x * correction.x;
            s[Y] += s[InvMass] * toward.y * correction.x;
            s[Yaw] += s[InvInertia] * lever * correction.x;
            s[VX] -= s[InvMass] * toward.x * result.impulse;
            s[VY] -= s[InvMass] * toward.y * result.impulse;
            s[YawRate] -= s[InvInertia] * lever * result.impulse;
            pulse.impulse += result.impulse;
            pulse.dissipated += result.contact_dissipation + released_structural_energy;
            if (pulse.plastic_work_j) *pulse.plastic_work_j += result.contact_plastic_work_j;
            pulse.work += result.impulse * (approach + pulse.contact.approach_velocity) / 2;
            if (contact->friction) {
                s[X] += s[InvMass] * tangent.x * correction.y;
                s[Y] += s[InvMass] * tangent.y * correction.y;
                s[Yaw] += s[InvInertia] * tangent_lever * correction.y;
                s[VX] -= s[InvMass] * tangent.x * result.tangent_impulse;
                s[VY] -= s[InvMass] * tangent.y * result.tangent_impulse;
                s[YawRate] -= s[InvInertia] * tangent_lever * result.tangent_impulse;
                pulse.tangent_impulse += result.tangent_impulse;
                pulse.work += result.tangent_impulse * (slip + contact->friction->velocity) / 2;
            }
            if (sprung) {
                sprung->pitch += (normal_arms.pitch * correction.x + tangent_arms.pitch * correction.y) / sprung->spec.pitch_inertia;
                sprung->roll += (normal_arms.roll * correction.x + tangent_arms.roll * correction.y) / sprung->spec.roll_inertia;
                sprung->pitch_rate -= (normal_arms.pitch * result.impulse + tangent_arms.pitch * result.tangent_impulse) / sprung->spec.pitch_inertia;
                sprung->roll_rate -= (normal_arms.roll * result.impulse + tangent_arms.roll * result.tangent_impulse) / sprung->spec.roll_inertia;
            }
            const auto& struck = bodies_[run.mounts[center].section];
            pulse.peak = std::max(pulse.peak, (struck.state[X] - rail.origin.x) * rail.outward.x +
                (struck.state[Y] - rail.origin.y) * rail.outward.y);
            const auto outward = [&](double x, double y) {
                return (x - active->hit.x) * rail.outward.x + (y - active->hit.y) * rail.outward.y;
            };
            double current_width = outward(s[X], s[Y]) + projected_extent(vehicle->sweep(), rail.outward);
            for (const auto& mount : run.mounts) {
                const auto& member = bodies_[mount.section];
                const auto& ms = member.state;
                pulse.installation_peak = std::max(pulse.installation_peak, (ms[X] - mount.anchor.x) * rail.outward.x +
                    (ms[Y] - mount.anchor.y) * rail.outward.y);
                if (const auto* profile = guardrail_profile(mount.section)) {
                    for (const auto& station : profile->stations) for (const auto& edge : station) {
                        current_width = std::max(current_width, outward(edge[0], edge[1]));
                    }
                } else {
                    current_width = std::max(current_width, outward(ms[X], ms[Y]) + projected_extent(member.sweep(), rail.outward));
                }
            }
            rail.working_width = std::max(rail.working_width, current_width);
            pulse.installation_working_width = std::max(pulse.installation_working_width, current_width + pulse.installation_origin_offset);
            const PlaneVector along{across.y, -across.x};
            const double station = (s[X] - struck.state[X]) * along.x + (s[Y] - struck.state[Y]) * along.y;
            const bool ended = !pulse.vehicle_contact_point &&
                std::abs(station) > struck.state[Length] / 2 + projected_extent(vehicle->sweep(), along);
            const bool surface_cut = pulse.neighbor && std::any_of(failures.begin(), failures.end(), [&](const auto& failure) {
                return (failure.section == struck.id && failure.neighbor == pulse.neighbor) ||
                    (failure.section == *pulse.neighbor && failure.neighbor == struck.id);
            });
            const bool span_cut = std::any_of(spans.begin(), spans.end(), [&](const auto& sections) {
                return std::any_of(sections.begin(), sections.end(), [&](std::size_t section) {
                    return section == run.mounts[center].section || pulse.neighbor == bodies_[section].id;
                });
            });
            bool support_interrupted = can_release ? rail.connection_lost || surface_cut || span_cut : !failures.empty();
            if (local_witness && !failures.empty()) {
                // A failed post changes the stiffness. The contact spring only loses its surface
                // when the loaded rail has detached or the load crosses a disconnected joint.
                const auto load = moving_guardrail_load(run, vehicle_witness({s[X], s[Y]}, s[Yaw], *local_witness));
                std::size_t first = std::min(center, load.fraction < 1 ? load.first : load.second);
                std::size_t last = std::max(center, load.fraction > 0 ? load.second : load.first);
                for (const auto& point : pulse.contact.load) {
                    if (point.projection == 0) continue;
                    first = std::min(first, point.section);
                    last = std::max(last, point.section);
                }
                support_interrupted = rail.connection_lost || span_cut;
                for (std::size_t i = first; i <= last && !support_interrupted; ++i) {
                    const auto& member = bodies_[run.mounts[i].section];
                    support_interrupted = member.guardrail_released || (i < last &&
                        std::none_of(member.guardrail_links.begin(), member.guardrail_links.end(),
                            [&](const auto& link) { return link.section == run.mounts[i + 1].section; }));
                }
            }
            const bool interrupted = result.edge_time.has_value() || (!result.release_time && (ended || support_interrupted));
            const double span = result.edge_time.value_or(result.release_time.value_or(dt));
            active->age += span;
            if (result.release_time || interrupted) {
                if (result.edge_time) {
                    pulse.termination = GuardrailTermination::rail_end;
                    pulse.edge_spring_loss = result.edge_spring_loss;
                } else if (interrupted && support_interrupted && pulse.vehicle_contact_point) {
                    pulse.termination = GuardrailTermination::support_failure;
                }
                finish_campbell(*active, elapsed_ + span, interrupted);
                if (interrupted) {
                    guardrail_rigid_handoffs_.push_back(ordered(active->pair));
                    if (pulse.vehicle_contact_point) {
                        const auto vehicle_index = rail.side == 0 ? active->pair.second : active->pair.first;
                        for (const auto& member : rail.followers) guardrail_rigid_handoffs_.push_back(ordered({member.index, vehicle_index}));
                    }
                }
                campbell_contacts_.erase(active);
                rebuild_after_move_ = true;
            }
        }
        if (!can_release && !following_load && !failures.empty()) fail_guardrail_supports(failures, failure_time);
        for (const auto& span : spans) release_guardrail_span(span, failure_time);
    }
    // Update connectivity before any later contact in the same traffic tick.
    if (joint_failed || guardrail_releases_.size() != releases_before) rebuild_dynamic_guardrail_runs();
    return false;
}

std::optional<PhysicsWorld::CampbellFace> PhysicsWorld::find_campbell_face(const SweepBody& body, const SweepBody& other,
    const SweepResult& hit, PlaneVector outward) {
    const auto* band = front_band_at(body, hit.z);
    if (!band || hit.width <= face_tolerance) return std::nullopt;
    const auto normal = vehicle_witness({}, -body.yaw, outward);
    const PlaneVector local_tangent{-normal.y, normal.x};
    const auto point = vehicle_local_witness({body.x, body.y}, body.yaw, {hit.x, hit.y});
    const double plane = point.x * normal.x + point.y * normal.y;
    const auto [right, left] = projected_footprint(body, other, local_tangent);
    const auto interval = [&](const auto& boundary) -> std::optional<std::array<double, 2>> {
        std::vector<std::array<double, 2>> spans;
        for (std::size_t i = 0; i < boundary.size(); i += 2) {
            const auto j = (i + 2) % boundary.size();
            const PlaneVector a{boundary[i], boundary[i + 1]}, b{boundary[j], boundary[j + 1]};
            const double dx = b.x - a.x, dy = b.y - a.y, length = std::hypot(dx, dy);
            if (length <= face_tolerance || (dy * normal.x - dx * normal.y) / length < 1 - 1e-10 ||
                std::abs(a.x * normal.x + a.y * normal.y - plane) > 1e-5) continue;
            const double start = a.x * local_tangent.x + a.y * local_tangent.y;
            const double end = b.x * local_tangent.x + b.y * local_tangent.y;
            spans.push_back({std::min(start, end), std::max(start, end)});
        }
        std::sort(spans.begin(), spans.end());
        std::optional<std::array<double, 2>> merged;
        for (const auto& span : spans) {
            if (merged && span[0] <= (*merged)[1] + face_tolerance) (*merged)[1] = std::max((*merged)[1], span[1]);
            else {
                if (merged && (*merged)[0] + face_tolerance < right && left < (*merged)[1] - face_tolerance) return merged;
                merged = span;
            }
        }
        if (merged && (*merged)[0] + face_tolerance < right && left < (*merged)[1] - face_tolerance) return merged;
        return std::nullopt;
    };
    const auto face_span = [&](const FrontSweepBand& section) {
        return section.recessed_boundary.empty() ? interval(section.outline) : interval(section.recessed_boundary);
    };
    const auto initial = face_span(*band);
    if (!initial) return std::nullopt;
    CampbellFace face{local_tangent, (*initial)[0], (*initial)[1], band->lower, band->upper};
    const auto merge = [&](const FrontSweepBand& section) {
        const auto span = face_span(section);
        if (!span) return false;
        face.right = std::max(face.right, (*span)[0]);
        face.left = std::min(face.left, (*span)[1]);
        return true;
    };
    const auto& bands = *body.front_bands;
    for (auto* section = band; section != bands.data() && merge(*(section - 1)); --section) face.lower = (section - 1)->lower;
    for (auto* section = band + 1; section != bands.data() + bands.size() && merge(*section); ++section) face.upper = section->upper;
    const double lower = std::max(0.0, other.z - body.z), upper = std::min(body.height, other.z + other.height - body.z);
    if (lower < face.lower - face_tolerance || upper > face.upper + face_tolerance || upper - lower <= face_tolerance) return std::nullopt;
    return face;
}

bool PhysicsWorld::tracks_campbell_face(const ActiveCampbell& contact) const noexcept {
    return contact.has_profiled_face() || (campbell_friction_ > 0 && contact.coupled && !contact.pole_compression);
}

bool PhysicsWorld::retains_campbell_faces(const ActiveCampbell& contact, double time) const {
    if (!tracks_campbell_face(contact)) return true;
    if (contact.spatial_face) {
        const auto owner = contact.spatial_face_owner == 0 ? contact.pair.first : contact.pair.second;
        const auto incident = contact.spatial_face_owner == 0 ? contact.pair.second : contact.pair.first;
        return retains_spatial_contact_face(*contact.spatial_face, bodies_[owner].spatial_box(), bodies_[incident].spatial_box(), time);
    }
    const std::array<SweepBody, 2> geometry{drift_sweep(bodies_[contact.pair.first].sweep(), time),
        drift_sweep(bodies_[contact.pair.second].sweep(), time)};
    if (!contact.has_profiled_face()) {
        // A sliding pair of ordinary shells can run out of opposing surface
        // before the compressive spring would otherwise finish unloading.
        const auto a = sweep_band_at(geometry[0], contact.hit.z);
        const auto b = sweep_band_at(geometry[1], contact.hit.z);
        const PlaneVector t{-contact.hit.normal.y, contact.hit.normal.x}, opposite{-t.x, -t.y};
        const double gap = (b.x - a.x) * t.x + (b.y - a.y) * t.y;
        return gap < projected_extent(a, t) + projected_extent(b, opposite) &&
            -gap < projected_extent(a, opposite) + projected_extent(b, t);
    }
    for (std::size_t side = 0; side < 2; ++side) {
        const auto& face = contact.profiled_faces[side];
        if (!face) continue;
        const auto& body = geometry[side];
        const auto& other = geometry[1 - side];
        const auto [right, left] = projected_footprint(body, other, face->local_tangent);
        const double lower = std::max(0.0, other.z - body.z), upper = std::min(body.height, other.z + other.height - body.z);
        if (right <= face->right + face_tolerance || left >= face->left - face_tolerance ||
            lower < face->lower - face_tolerance || upper > face->upper + face_tolerance || upper - lower <= face_tolerance) return false;
    }
    return true;
}

bool PhysicsWorld::start_campbell(Pair pair, const SweepResult& hit, double relative, bool coupled) {
    const bool inclined = std::abs(hit.normal_z.value_or(0)) > 1e-9;
    if (deform_ || (coupled ? is_campbell_pair(pair) : shares_campbell_body(pair))) return false;
    const auto& a = bodies_[pair.first];
    const auto& b = bodies_[pair.second];
    const bool articulated = !a.guardrail && !b.guardrail && (a.articulation || b.articulation);
    if (articulated && (!coupled || !profiled_campbell_faces_ || a.articulation == b.articulation)) return false;
    const bool sprung = hit.normal_z && (a.has_profiled_sprung_chassis() || b.has_profiled_sprung_chassis());
    const bool spatial = inclined || sprung || (articulated && hit.normal_z);
    const auto eligible = [](const Body& body) { return body.articulation || (body.effect_kind >= 0 && body.effect_kind <= 2); };
    if ((!a.shape.empty() && !a.guardrail_curve) || (!b.shape.empty() && !b.guardrail_curve) || a.pole || b.pole) return false;
    const auto* material = campbell_material_ ? &*campbell_material_ : nullptr;
    const Body* guardrail = a.guardrail ? &a : b.guardrail ? &b : nullptr;
    const Body* vehicle = guardrail == &a ? &b : &a;
    const double horizontal = std::hypot(hit.normal.x, hit.normal.y);
    const PlaneVector heading = spatial && horizontal > 1e-9 ? PlaneVector{hit.normal.x / horizontal, hit.normal.y / horizontal} : hit.normal;
    std::optional<SpatialContactFace> spatial_face;
    std::size_t spatial_owner = 0;
    if (spatial) {
        // The analytic pulse requires fixed vertical support. A sprung body uses the coupled solver.
        const auto constrained = [coupled](const Body& body) {
            if (body.articulation) return body.supports_spatial_box();
            return body.supports_spatial_box() && (!body.has_guardrail_suspension() || (coupled && body.has_profiled_sprung_chassis())) &&
                !body.has_spatial_roll() &&
                !body.trailer_road_pitch && !body.has_spatial_pitch() && !body.elevation_gradient && std::abs(body.state[VZ]) <= 1e-9;
        };
        if (!profiled_campbell_faces_ || guardrail || (!articulated && horizontal <= 1e-9) || !constrained(a) || !constrained(b)) return false;
        const auto first = a.spatial_box(), second = b.spatial_box();
        const spatial::Vector normal{hit.normal.x, hit.normal.y, *hit.normal_z}, point{hit.x, hit.y, hit.z};
        spatial_face = spatial_contact_face(first, second, normal, point);
        if (!spatial_face) {
            spatial_owner = 1;
            spatial_face = spatial_contact_face(second, first, spatial::scale(normal, -1), point);
        }
        if (!spatial_face) return false;
    }
    std::array<std::optional<CampbellFace>, 2> profiled_faces{};
    const std::array<SweepBody, 2> geometry{a.upright_sweep(), b.upright_sweep()};
    for (std::size_t side = 0; side < 2 && !spatial; ++side) {
        const auto& body = geometry[side];
        const auto* band = front_band_at(body, hit.z);
        if (!band || band->pieces.empty()) continue;
        if (!profiled_campbell_faces_ || guardrail || hit.normal_z) return false;
        const auto normal = side == 0 ? hit.normal : PlaneVector{-hit.normal.x, -hit.normal.y};
        // Contain the opposing footprint on one exposed plane through its overlapping height.
        // A wide bumper spanning both shoulders cannot qualify by sharing their resultant.
        profiled_faces[side] = find_campbell_face(body, geometry[1 - side], hit, normal);
        if (!profiled_faces[side]) return false;
    }
    if (guardrail) {
        if (coupled) return false;
        if (std::find(guardrail_rigid_handoffs_.begin(), guardrail_rigid_handoffs_.end(), ordered(pair)) != guardrail_rigid_handoffs_.end()) return false;
        if (!guardrail->state[Static] || vehicle->state[Static] || !vehicle->damage || !vehicle->damage->enabled) return false;
        if (guardrail->dynamic_guardrail_run) return start_dynamic_guardrail(pair, hit, relative, guardrail == &a ? 0 : 1);
        material = &*guardrail->guardrail;
    } else {
        if (coupled != coupled_campbell_) return false;
        if (coupled && std::any_of(campbell_contacts_.begin(), campbell_contacts_.end(), [&](const auto& contact) {
                const auto [i, j] = contact.pair;
                if (contact.pole_compression && contact.coupled) {
                    const auto link = pole_compression_joint(contact);
                    return i == pair.first || i == pair.second || j == pair.first || j == pair.second ||
                        (link && (a.articulation == link || b.articulation == link));
                }
                return !contact.coupled && (i == pair.first || i == pair.second || j == pair.first || j == pair.second);
            })) return false;
        if (!material || !eligible(a) || !eligible(b) || a.state[Static] || b.state[Static]) return false;
        const auto kind = contact_kind(pair, heading);
        if (kind != 2 && kind != 3 && !(articulated && kind == 4)) return false;
    }
    SweepResult overlap{};
    const bool overlaps = hit.normal_z ? overlap_spatial_boxes(a.spatial_box(), b.spatial_box(), overlap) :
        overlap_shape(a.sweep(), a.shape, b.sweep(), b.shape, overlap);
    if (overlaps && overlap.depth > (coupled ? 0.005 : 1e-6)) return false;

    const PlaneVector point{hit.x, hit.y};
    const auto [closing, mass] = [&]() -> std::array<double, 2> {
        if (!sprung && !articulated) {
            const auto probe = solve_contact_impulse(a.contact(), b.contact(), point, hit.normal, 0, 0);
            return probe.applied ? std::array{probe.closing_speed, probe.normal_impulse / probe.closing_speed} : std::array{0.0, 0.0};
        }
        const auto first = campbell_contact_body(pair.first), second = campbell_contact_body(pair.second);
        const spatial::Vector normal{hit.normal.x, hit.normal.y, hit.normal_z.value_or(0)};
        const auto incoming = spatial::sub(spatial_contact_velocity(first, point, hit.z), spatial_contact_velocity(second, point, hit.z));
        const auto response = [&](std::size_t index, ContactBody body, double sign) {
            body.velocity = {};
            body.yaw_rate = body.vertical_velocity = body.roll_rate = body.pitch_rate = 0;
            apply_contact_point_impulse(body, point, hit.z, spatial::scale(normal, sign));
            if (const auto link = bodies_[index].articulation) {
                auto pin = hitch(articulations_[*link]);
                const bool second_side = pin.second == index;
                auto mate = campbell_contact_body(second_side ? pin.first : pin.second);
                mate.velocity = {};
                mate.yaw_rate = mate.vertical_velocity = mate.roll_rate = mate.pitch_rate = 0;
                std::array members{second_side ? mate : body, second_side ? body : mate};
                pin.first = 0;
                pin.second = 1;
                double stop = 0;
                solve_pin_stop_velocity(members.data(), pin, stop);
                body = members[second_side];
            }
            return sign * spatial::dot(spatial_contact_velocity(body, point, hit.z), normal);
        };
        const double mobility = articulated ? response(pair.first, first, -1) + response(pair.second, second, 1) :
            contact_point_inverse_mass(first, point, hit.z, normal, normal) + contact_point_inverse_mass(second, point, hit.z, normal, normal);
        return {spatial::dot(incoming, normal), mobility > 0 ? 1 / mobility : 0};
    }();
    if (closing < resting_speed || !(mass > 0)) return false;
    const auto arm = [&](const Body& body) {
        return (point.x - body.state[X]) * hit.normal.y - (point.y - body.state[Y]) * hit.normal.x;
    };
    auto effective = *material;
    const bool scale_vehicle_width = !guardrail && campbell_width_scaling_.has_value();
    if (scale_vehicle_width) {
        const auto& scaling = *campbell_width_scaling_;
        if (!(hit.width >= scaling.minimum_width)) return false;
        const double fraction = hit.width / scaling.reference_width;
        effective.yield_force *= fraction;
        effective.crush_stiffness *= fraction;
        effective.unloading_stiffness *= fraction;
        if (!(effective.crush_stiffness > 0 && std::isfinite(effective.yield_force) &&
            std::isfinite(effective.unloading_stiffness))) return false;
    }
    std::optional<GuardrailContact> rail;
    if (guardrail) {
        const auto& s = guardrail->state;
        const auto& curve = guardrail->guardrail_curve;
        const PlaneVector along = curve ? curve->along : PlaneVector{std::cos(s[Yaw]), std::sin(s[Yaw])};
        const double longitudinal = std::abs(along.x * hit.normal.x + along.y * hit.normal.y);
        if (longitudinal > (curve ? 0.6 : 1e-8)) return false;
        const bool first = guardrail == &a;
        const double sign = first ? -1 : 1;
        rail = GuardrailContact{first ? 0U : 1U, {s[X], s[Y]}, {sign * hit.normal.x, sign * hit.normal.y},
            s[Width], 0, {}, 0, false, 1, {}, std::nullopt};
        double normal_projection = 1;
        if (curve) {
            const PlaneVector across{-along.y, along.x};
            normal_projection = across.x * rail->outward.x + across.y * rail->outward.y;
            const double side = std::copysign(1.0, normal_projection);
            rail->outward = {side * across.x, side * across.y};
        }
        if (!collect_guardrail_support(first ? pair.first : pair.second, *rail)) return false;
        double additional_stiffness = rail->adjacent_stiffness;
        additional_stiffness += guardrail->guardrail_post_stiffness();
        add_guardrail_post_limit(*guardrail, 1, *rail);
        if (additional_stiffness > 0) {
            const double yield_displacement = effective.yield_force / effective.unloading_stiffness;
            effective.unloading_stiffness += additional_stiffness;
            effective.crush_stiffness += additional_stiffness;
            effective.yield_force = effective.unloading_stiffness * yield_displacement;
        }
        if (curve) {
            const double participation = std::abs(normal_projection) * guardrail_contact_participation(*guardrail, *rail, point);
            if (!(participation >= 0.1)) return false;
            // The contact point travels by participation times the section's lateral
            // displacement. Transform the force law by virtual work at that point.
            rail->motion_per_compression = 1 / participation;
            effective.yield_force *= rail->motion_per_compression;
            effective.crush_stiffness *= rail->motion_per_compression * rail->motion_per_compression;
            effective.unloading_stiffness *= rail->motion_per_compression * rail->motion_per_compression;
        }
    }
    CampbellContact pulse(mass, closing, effective);
    if (rail) {
        auto& failures = rail->failures;
        if (!failures.empty()) {
            const auto first = std::min_element(failures.begin(), failures.end(),
                [](const auto& a, const auto& b) { return a.center_deflection < b.center_deflection; });
            const double limit = first->center_deflection;
            if (limit / rail->motion_per_compression <= pulse.peak_compression()) {
                rail->failure_age = loading_time(pulse, limit / rail->motion_per_compression);
                failures.erase(std::remove_if(failures.begin(), failures.end(),
                    [&](const auto& support) { return support.center_deflection - limit > 1e-12 * limit; }), failures.end());
            } else {
                failures.clear();
            }
        }
        const auto& s = guardrail->state;
        const auto& v = vehicle->state;
        const PlaneVector along{std::cos(s[Yaw]), std::sin(s[Yaw])};
        // Leave enough length for the contact through unloading.
        const double station = (point.x - s[X]) * along.x + (point.y - s[Y]) * along.y;
        const double tangent_speed = v[VX] * along.x + v[VY] * along.y;
        const double contact_horizon = rail->failure_age.value_or(pulse.duration());
        const double rotation = std::abs(v[YawRate]) * contact_horizon +
            std::abs(arm(*vehicle)) * v[InvInertia] * mass * contact_horizon *
            (closing - pulse.at(contact_horizon).closing);
        const double end_station = station + tangent_speed * contact_horizon;
        const double radius = std::hypot(v[Length], v[Width]) / 2;
        if (std::max(std::abs(station), std::abs(end_station)) + radius * std::min(2.0, rotation) >= s[Length] / 2) return false;
    }
    campbell_contacts_.push_back({pair, {a.id, b.id}, hit,
        pulse, mass, closing, relative, {arm(a), arm(b)}, 0, std::move(rail), std::nullopt});
    auto& contact = campbell_contacts_.back();
    contact.profiled_faces = profiled_faces;
    contact.spatial_face = std::move(spatial_face);
    contact.spatial_face_owner = spatial_owner;
    contact.spatial_dynamics = sprung || (articulated && spatial);
    contact.articulated = articulated;
    if (scale_vehicle_width) contact.width_scaled_material = effective;
    if (coupled) contact.coupled.emplace();
    if (permanent_campbell_crush_ && !contact.rail) {
        const auto along = [&](const Body& body) {
            return std::cos(body.state[Yaw]) * hit.normal.x + std::sin(body.state[Yaw]) * hit.normal.y;
        };
        contact.face_alignment = {along(a), -along(b)};
        if (std::abs(contact.face_alignment[0]) >= 0.8 && std::abs(contact.face_alignment[1]) >= 0.8) {
            // Sample the support interval at onset. The impulse point can be at an edge of
            // that interval when a rotating body is closing there and opening at its center.
            auto patch = hit;
            if (!contact.spatial_face) shape_contact_point(a.sweep(), a.shape, b.sweep(), b.shape, patch);
            if (height_local_campbell_crush_) {
                if (contact.spatial_face) {
                    const auto owner = contact.spatial_face_owner;
                    const auto& first = owner == 0 ? a : b;
                    const auto& second = owner == 0 ? b : a;
                    const auto intervals = spatial_face_footprint(*contact.spatial_face, first.spatial_box(), second.spatial_box()).height;
                    for (std::size_t side = 0; side < intervals.size(); ++side) {
                        if (intervals[side][1] - intervals[side][0] > 1e-8) {
                            contact.initial_contact_heights[(owner + side) % 2] = intervals[side];
                        }
                    }
                } else {
                    const std::array bounds{a.sweep(), b.sweep()};
                    const double low = std::max(bounds[0].z, bounds[1].z);
                    const double high = std::min(bounds[0].z + bounds[0].height, bounds[1].z + bounds[1].height);
                    for (std::size_t side = 0; side < bounds.size(); ++side) {
                        const auto& face = profiled_faces[side];
                        const double bottom = std::max(low - bounds[side].z, face ? face->lower : 0);
                        const double top = std::min(high - bounds[side].z, face ? face->upper : bounds[side].height);
                        if (top - bottom > 1e-8) contact.initial_contact_heights[side] = std::array{bottom, top};
                    }
                }
            }
            for (std::size_t side = 0; side < 2; ++side) {
                const auto& state = bodies_[side == 0 ? pair.first : pair.second].state;
                const auto local = vehicle_local_witness({state[X], state[Y]}, state[Yaw], {patch.x, patch.y});
                // Patch width is measured on the horizontal tangent even for an inclined face.
                const double lateral_projection = std::abs(contact.face_alignment[side]) / (contact.spatial_face ? horizontal : 1.0);
                const double half_span = patch.width * lateral_projection / 2;
                const double low = std::max(-state[Width] / 2, local.y - half_span);
                const double high = std::min(state[Width] / 2, local.y + half_span);
                if (high - low > 1e-9) contact.initial_contact_spans[side] = LongitudinalCrush::LateralSpan{low, high};
            }
        }
    }
    return true;
}

bool PhysicsWorld::start_coupled_group() {
    if (!coupled_campbell_) return false;
    const auto activated = [&](std::size_t from) {
        for (; from < campbell_contacts_.size(); ++from) {
            const auto& contact = campbell_contacts_[from];
            if (!contact.articulated) continue;
            for (const auto index : {contact.pair.first, contact.pair.second}) {
                if (const auto joint = bodies_[index].articulation) articulations_[*joint].guided = false;
            }
        }
    };
    const auto start = [&](const Hit& hit) {
        const auto pair = candidates_[hit.candidate].pair;
        const auto& a = bodies_[pair.first].state;
        const auto& b = bodies_[pair.second].state;
        const double relative = std::hypot(a[VX] - b[VX], a[VY] - b[VY]);
        return !hit.settling && start_campbell(pair, hit.geometry, relative, true);
    };
    if (group_.size() == 1) {
        const auto count = campbell_contacts_.size();
        if (!start(group_.front())) return false;
        activated(count);
        group_.clear();
        return true;
    }

    std::vector<std::size_t> parent(bodies_.size());
    std::iota(parent.begin(), parent.end(), 0);
    const auto root = [&](std::size_t i) {
        while (i != parent[i]) {
            parent[i] = parent[parent[i]];
            i = parent[i];
        }
        return i;
    };
    for (const auto& contact : campbell_contacts_) {
        if (contact.coupled) parent[root(contact.pair.second)] = root(contact.pair.first);
    }
    if (profiled_campbell_faces_) for (const auto& joint : articulations_) {
        parent[root(joint.pair.second)] = root(joint.pair.first);
    }
    for (const auto& hit : group_) {
        const auto [a, b] = candidates_[hit.candidate].pair;
        parent[root(b)] = root(a);
    }
    std::map<std::size_t, std::vector<Hit>> components;
    for (const auto& hit : group_) components[root(candidates_[hit.candidate].pair.first)].push_back(hit);
    std::vector<Hit> rigid;
    for (const auto& [body, component] : components) {
        const auto count = campbell_contacts_.size();
        if (!std::all_of(component.begin(), component.end(), start)) {
            campbell_contacts_.erase(campbell_contacts_.begin() + count, campbell_contacts_.end());
            rigid.insert(rigid.end(), component.begin(), component.end());
        } else activated(count);
    }
    if (rigid.size() == group_.size()) return false;
    group_ = std::move(rigid);
    std::stable_sort(group_.begin(), group_.end(), [&](const Hit& a, const Hit& b) {
        return candidates_[a.candidate].key < candidates_[b.candidate].key;
    });
    involved_.assign(bodies_.size(), 0);
    for (const auto& hit : group_) {
        const auto [a, b] = candidates_[hit.candidate].pair;
        involved_[a] = involved_[b] = 1;
    }
    return true;
}

void PhysicsWorld::mark_coupled_component(std::vector<unsigned char>& selected) const {
    bool grew;
    do {
        grew = false;
        for (const auto& contact : campbell_contacts_) {
            if (!contact.coupled) continue;
            const auto [a, b] = contact.pair;
            if (contact.articulated) for (const auto index : {a, b}) {
                const auto link = bodies_[index].articulation;
                if (!link) continue;
                const auto [first, second] = articulations_[*link].pair;
                if (selected[first] == selected[second]) continue;
                selected[first] = selected[second] = 1;
                grew = true;
            }
            if (selected[a] != selected[b]) {
                selected[a] = selected[b] = 1;
                grew = true;
            }
        }
    } while (grew);
}

std::optional<PlaneVector> PhysicsWorld::guardrail_velocity(std::size_t index) const {
    const auto& body = bodies_[index];
    if (body.dynamic_guardrail_run) {
        const auto& mounts = dynamic_guardrail_runs_[*body.dynamic_guardrail_run].mounts;
        const auto anchor = std::find_if(mounts.begin(), mounts.end(), [&](const auto& mount) { return mount.section == index; });
        if (anchor->moving) {
            return PlaneVector{body.state[VX], body.state[VY]};
        }
    }
    for (const auto& contact : campbell_contacts_) {
        if (!contact.rail) continue;
        const auto& rail = *contact.rail;
        double ratio = 1;
        if (index != (rail.side == 0 ? contact.pair.first : contact.pair.second)) {
            const auto found = std::find_if(rail.followers.begin(), rail.followers.end(),
                [&](const auto& section) { return section.index == index; });
            if (found == rail.followers.end()) continue;
            ratio = found->ratio;
        }
        if (rail.dynamic) return PlaneVector{body.state[VX], body.state[VY]};
        const double speed = ratio * rail.motion_per_compression * contact.pulse.at(contact.age).closing;
        return PlaneVector{rail.outward.x * speed, rail.outward.y * speed};
    }
    return std::nullopt;
}

double PhysicsWorld::next_campbell_release() const {
    double remaining = std::numeric_limits<double>::infinity();
    for (const auto& contact : campbell_contacts_) {
        if (contact.rail && contact.rail->connection_lost) return elapsed_;
        if (tracks_campbell_face(contact)) {
            if (!retains_campbell_faces(contact)) return elapsed_;
            const double horizon = std::min(remaining, dt_ - elapsed_);
            double before = 0;
            for (int sample = 1; sample <= 4; ++sample) {
                double after = horizon * sample / 4;
                if (retains_campbell_faces(contact, after)) {
                    before = after;
                    continue;
                }
                for (int iteration = 0; iteration < 36; ++iteration) {
                    const double trial = before + (after - before) / 2;
                    if (retains_campbell_faces(contact, trial)) before = trial;
                    else after = trial;
                }
                remaining = std::min(remaining, after);
                break;
            }
        }
        if (contact.coupled || (contact.rail && contact.rail->dynamic)) continue;
        remaining = std::min(remaining, contact.release_age() - contact.age);
    }
    remaining = std::min(remaining, next_shared_pole_release(std::min(remaining, dt_ - elapsed_)));
    return elapsed_ + remaining;
}

void PhysicsWorld::advance_campbell(double dt) {
    auto contact = campbell_contacts_.begin();
    while (contact != campbell_contacts_.end()) {
        if (contact->pole_compression && contact->pole_compression->hitch_response && !pole_compression_joint(*contact)) {
            finish_campbell(*contact, elapsed_, true);
            contact = campbell_contacts_.erase(contact);
            rebuild_after_move_ = true;
            continue;
        }
        if (contact->rail && contact->rail->connection_lost) {
            finish_campbell(*contact, elapsed_, true);
            contact = campbell_contacts_.erase(contact);
            continue;
        }
        if (contact->coupled || (contact->rail && contact->rail->dynamic)) {
            ++contact;
            continue;
        }
        const bool support_failure = contact->rail && contact->rail->failure_age.has_value();
        const double duration = contact->release_age();
        const double remaining = duration - contact->age;
        const bool done = dt + 1e-12 >= remaining;
        const double next = done ? duration : contact->age + dt;
        const double span = next - contact->age;
        const auto before = contact->sample(contact->age), after = contact->sample(next);
        const double impulse = contact->mass * (before.closing - after.closing);
        // move() has already drifted the rigid poses. Add the integral of the pulse's velocity
        // change and retain its final increment for any time remaining after release.
        const double drift = contact->mass * (before.closing * span - (after.compression - before.compression)) +
            impulse * std::max(0.0, dt - span);
        const bool spatial_pole = contact->pole_compression && contact->pole_compression->spatial_response;
        if (spatial_pole) {
            advance_spatial_pole_compression(*contact, drift, impulse);
        } else {
            const auto normal = contact->hit.normal;
            for (std::size_t side = 0; side < 2; ++side) {
                auto& body = bodies_[side == 0 ? contact->pair.first : contact->pair.second];
                auto& s = body.state;
                const double sign = side == 0 ? -1 : 1;
                const double mass_factor = sign * s[InvMass];
                const double yaw_factor = sign * contact->arms[side] * s[InvInertia];
                s[X] += mass_factor * normal.x * drift;
                s[Y] += mass_factor * normal.y * drift;
                s[Yaw] += yaw_factor * drift;
                s[VX] += mass_factor * normal.x * impulse;
                s[VY] += mass_factor * normal.y * impulse;
                s[YawRate] += yaw_factor * impulse;
            }
        }
        if (contact->rail) {
            auto& rail = *contact->rail;
            const auto [first, second] = contact->pair;
            auto& struck = bodies_[rail.side == 0 ? first : second];
            auto& section = struck.state;
            const auto vehicle = bodies_[rail.side == 0 ? second : first].sweep();
            const double deflection = rail.motion_per_compression * after.compression;
            section[X] = rail.origin.x + rail.outward.x * deflection;
            section[Y] = rail.origin.y + rail.outward.y * deflection;
            const auto projection = [&](double x, double y) {
                const double origin_x = struck.guardrail_curve ? contact->hit.x : rail.origin.x;
                const double origin_y = struck.guardrail_curve ? contact->hit.y : rail.origin.y;
                return (x - origin_x) * rail.outward.x + (y - origin_y) * rail.outward.y;
            };
            const double reach = projection(vehicle.x, vehicle.y) + projected_extent(vehicle, rail.outward) +
                (struck.guardrail_curve ? 0 : section[Width] / 2);
            rail.working_width = std::max(rail.working_width, reach);
            for (const auto& member : rail.followers) {
                auto& neighbor = bodies_[member.index];
                auto& s = neighbor.state;
                s[X] = member.origin.x + rail.outward.x * member.ratio * deflection;
                s[Y] = member.origin.y + rail.outward.y * member.ratio * deflection;
                if (!struck.guardrail_curve) {
                    const double edge = projection(s[X], s[Y]) + projected_extent(neighbor.sweep(), rail.outward) + section[Width] / 2;
                    rail.working_width = std::max(rail.working_width, edge);
                }
            }
            if (struck.guardrail_curve) {
                update_guardrail_profiles();
                const auto measure = [&](const Body& body) {
                    if (!body.guardrail_curve) return;
                    for (const auto& station : body.guardrail_curve->profile.stations) {
                        for (const auto& edge : station) rail.working_width = std::max(rail.working_width, projection(edge[0], edge[1]));
                    }
                };
                measure(struck);
                for (const auto& member : rail.followers) measure(bodies_[member.index]);
            }
        }
        contact->age = next;
        const bool left_face = spatial_pole ? !retains_spatial_pole_piece(*contact) : !retains_campbell_faces(*contact);
        if (done || left_face) {
            const double offset = elapsed_ + std::min(span, dt);
            const bool interrupted = left_face && (!done || (spatial_pole && contact->pole_compression->fractures));
            finish_campbell(*contact, offset, support_failure || interrupted);
            rebuild_after_move_ |= left_face;
            if (support_failure) {
                fail_guardrail_supports(contact->rail->failures, time_ + offset);
                const auto handoff = ordered(contact->pair);
                guardrail_rigid_handoffs_.push_back(handoff);
                for (auto& candidate : candidates_) if (ordered(candidate.pair) == handoff) candidate.resolved = false;
            }
            contact = campbell_contacts_.erase(contact);
        } else {
            ++contact;
        }
    }
    finish_shared_poles(elapsed_ + dt);
    if (dt > 0 && (coupled_campbell_ || std::any_of(campbell_contacts_.begin(), campbell_contacts_.end(),
        [](const auto& contact) { return contact.coupled && contact.pole_compression; }))) advance_coupled(dt);
    for (auto active = campbell_contacts_.begin(); active != campbell_contacts_.end();) {
        const bool left = active->coupled && (active->pole_compression ? !retains_spatial_pole_piece(*active) :
            coupled_campbell_ && !retains_campbell_faces(*active));
        if (!left) {
            ++active;
            continue;
        }
        finish_campbell(*active, elapsed_ + dt, true);
        active = campbell_contacts_.erase(active);
        rebuild_after_move_ = true;
    }
}

ContactBody PhysicsWorld::campbell_contact_body(std::size_t index, double pose_offset) const {
    const auto& actor = bodies_[index];
    if (actor.has_profiled_sprung_chassis()) return sprung_chassis_contact(actor, pose_offset);
    auto body = actor.contact();
    if (pose_offset != 0) {
        body.position.x += body.velocity.x * pose_offset;
        body.position.y += body.velocity.y * pose_offset;
    }
    if (actor.trailer_roll && actor.trailer_roll->grounded()) body.inverse_roll_inertia = 0;
    return body;
}

std::optional<SpatialFaceGeometry> PhysicsWorld::campbell_spatial_geometry(const ActiveCampbell& contact, double pose_offset) const {
    const auto& a = bodies_[contact.pair.first];
    const auto& b = bodies_[contact.pair.second];
    if (contact.spatial_face_owner == 0) return spatial_face_geometry(*contact.spatial_face, a.spatial_box(), b.spatial_box(), pose_offset);
    auto result = spatial_face_geometry(*contact.spatial_face, b.spatial_box(), a.spatial_box(), pose_offset);
    if (result) result->normal = spatial::scale(result->normal, -1);
    return result;
}

void PhysicsWorld::advance_coupled(double dt) {
    enum MotionAxis { AlongX, AlongY, Turning, Vertical, Rolling, Pitching };
    using Motion = std::array<double, 6>;
    struct ContactJacobian {
        std::array<Motion, 2> direction, response;
        spatial::Vector normal;
    };
    struct FrictionEquation {
        std::array<ContactJacobian, 2> tangent;
        PlaneVector impulse{}, slip{}, end_slip{};
        double mobility_bound = 0;
    };
    struct Equation {
        ActiveCampbell* contact;
        CampbellMaterial material;
        CampbellMaterial material_before_drop;
        double closing = 0, end_closing = 0, impulse = 0, next = 0;
        std::optional<ContactJacobian> kinematics = std::nullopt;
        std::optional<FrictionEquation> friction = std::nullopt;
        bool inelastic_pole = false;
    };
    struct PulsePin { std::size_t joint; PinJoint pin; double stop_impulse = 0; };
    std::vector<Equation> equations;
    std::vector<PulsePin> pins;
    std::vector<bool> joint_active(articulations_.size(), false);
    std::map<std::size_t, std::vector<std::size_t>> pole_rows;
    double unloading_stiffness_bound = 0;
    for (auto& contact : campbell_contacts_) {
        if (!contact.coupled) continue;
        const auto* pole = contact.pole_compression ? &*contact.pole_compression : nullptr;
        const double rebound = pole ? pole->material.restitution : 0;
        const double unload = pole && rebound > 0 ? pole->stiffness / (rebound * rebound) : 0;
        const bool inelastic = pole && (!(unload > 0) || !std::isfinite(unload));
        const auto material = pole ? CampbellMaterial{0, pole->stiffness, inelastic ? pole->stiffness : unload} :
            contact.width_scaled_material ? *contact.width_scaled_material : *campbell_material_;
        unloading_stiffness_bound = std::max(unloading_stiffness_bound, material.unloading_stiffness);
        auto before_drop = material;
        before_drop.load_drop.reset();
        if (pole) pole_rows[pole->side == 0 ? contact.pair.first : contact.pair.second].push_back(equations.size());
        auto& equation = equations.emplace_back(Equation{&contact, material, before_drop});
        equation.inelastic_pole = inelastic;
        if (contact.articulated) for (const auto index : {contact.pair.first, contact.pair.second}) {
            const auto joint = bodies_[index].articulation;
            if (joint && !joint_active[*joint]) {
                joint_active[*joint] = true;
                pins.push_back({*joint, hitch(articulations_[*joint])});
            }
        }
        const bool friction = !pole && campbell_friction_ > 0;
        if (contact.spatial_dynamics || contact.articulated || friction) {
            // move() has already drifted the bodies. Linearize the force at the midpoint of that drift.
            const double offset = -dt / 2;
            SpatialFaceGeometry geometry{{contact.hit.normal.x, contact.hit.normal.y, contact.hit.normal_z.value_or(0)},
                {contact.hit.x, contact.hit.y, contact.hit.z}, 0};
            if (contact.spatial_face) {
                geometry = campbell_spatial_geometry(contact, offset).value_or(geometry);
            } else if (friction) {
                const auto& a = bodies_[contact.pair.first];
                const auto& b = bodies_[contact.pair.second];
                auto patch = contact.hit;
                shape_contact_point(drift_sweep(a.upright_sweep(), offset), a.shape,
                    drift_sweep(b.upright_sweep(), offset), b.shape, patch);
                geometry.point = {patch.x, patch.y, patch.z};
            }
            const PlaneVector point{geometry.point[0], geometry.point[1]};
            const std::array sides{campbell_contact_body(contact.pair.first, offset), campbell_contact_body(contact.pair.second, offset)};
            const auto jacobian = [&](spatial::Vector direction) {
                ContactJacobian result{};
                result.normal = direction;
                for (std::size_t side = 0; side < sides.size(); ++side) {
                    const auto& body = sides[side];
                    const auto& arm = result.direction[side] = contact_normal_jacobian(body, point, geometry.point[2], direction);
                    const Motion inverse{body.inverse_mass, body.inverse_mass, body.inverse_inertia,
                        body.inverse_vertical_mass, body.inverse_roll_inertia, body.inverse_pitch_inertia};
                    for (std::size_t j = 0; j < inverse.size(); ++j) result.response[side][j] = arm[j] * inverse[j];
                }
                return result;
            };
            equation.kinematics = jacobian(geometry.normal);
            if (friction) {
                const auto& n = geometry.normal;
                const double horizontal = std::hypot(n[0], n[1]);
                const spatial::Vector tangent = horizontal > 1e-9 ?
                    spatial::Vector{-n[1] / horizontal, n[0] / horizontal, 0} : spatial::Vector{0, 1, 0};
                equation.friction.emplace(FrictionEquation{{jacobian(tangent), jacobian(spatial::cross(n, tangent))}});
            }
        }
    }
    if (equations.empty()) return;

    // Bound the row sums of the normal effective inverse-mass matrix using each body's incident contacts.
    // The bound also limits the midpoint iteration's stiffness, including at a central car in a pile-up.
    std::vector<double> degree(bodies_.size()), arms(bodies_.size());
    std::vector<Motion> suspension_response(bodies_.size());
    const auto for_bodies = [](const Equation& equation, const auto& visit) {
        const auto& contact = *equation.contact;
        visit(contact.pair.first, std::size_t{0}, -1.0);
        visit(contact.pair.second, std::size_t{1}, 1.0);
    };
    const auto yaw_arm = [](const Equation& equation, std::size_t side) {
        return equation.kinematics ? equation.kinematics->direction[side][Turning] : equation.contact->arms[side];
    };
    for (const auto& equation : equations) {
        for_bodies(equation, [&](std::size_t i, std::size_t side, double) {
            degree[i]++;
            arms[i] += std::abs(yaw_arm(equation, side));
            if (equation.kinematics) for (std::size_t j = Vertical; j <= Pitching; ++j) {
                suspension_response[i][j] += std::abs(equation.kinematics->response[side][j]);
            }
        });
    }
    double inverse_mass_bound = 0;
    for (const auto& equation : equations) {
        double row = 0;
        for_bodies(equation, [&](std::size_t i, std::size_t side, double) {
            const auto& s = bodies_[i].state;
            row += degree[i] * s[InvMass] + arms[i] * std::abs(yaw_arm(equation, side)) * s[InvInertia];
            if (equation.kinematics) for (std::size_t j = Vertical; j <= Pitching; ++j) {
                row += std::abs(equation.kinematics->direction[side][j]) * suspension_response[i][j];
            }
        });
        inverse_mass_bound = std::max(inverse_mass_bound, row);
    }
    if (!pins.empty()) {
        // Pin reactions can couple rows on different bodies, but their projected mobility cannot
        // exceed the free mobility in the mass metric. Cauchy–Schwarz bounds each coupled row sum.
        double sum = 0, largest = 0;
        for (const auto& equation : equations) {
            double mobility = 0;
            for_bodies(equation, [&](std::size_t i, std::size_t side, double) {
                if (const auto& j = equation.kinematics) {
                    mobility += std::inner_product(j->direction[side].begin(), j->direction[side].end(), j->response[side].begin(), 0.0);
                } else {
                    const auto& s = bodies_[i].state;
                    const auto n = equation.contact->hit.normal;
                    const double arm = equation.contact->arms[side];
                    mobility += s[InvMass] * (n.x * n.x + n.y * n.y) + s[InvInertia] * arm * arm;
                }
            });
            const double root = std::sqrt(mobility);
            sum += root;
            largest = std::max(largest, root);
        }
        inverse_mass_bound = std::max(inverse_mass_bound, largest * sum);
    }
    double tangent_bound = 0, pinned_tangent_bound = 0;
    for (auto& equation : equations) {
        if (!equation.friction) continue;
        auto& friction = *equation.friction;
        for_bodies(equation, [&](std::size_t i, std::size_t side, double) {
            for (const auto& tangent : friction.tangent) {
                const auto& direction = tangent.direction[side];
                const double mobility = std::inner_product(direction.begin(), direction.end(), tangent.response[side].begin(), 0.0);
                friction.mobility_bound += degree[i] * mobility;
                pinned_tangent_bound += mobility;
            }
        });
        tangent_bound = std::max(tangent_bound, friction.mobility_bound);
    }
    if (!pins.empty()) {
        // A projected hitch can couple contacts on different members. The free
        // tangential mobility trace is an upper bound after enforcing the pins.
        for (auto& equation : equations) if (equation.friction) {
            equation.friction->mobility_bound = std::max(equation.friction->mobility_bound, pinned_tangent_bound);
        }
        tangent_bound = std::max(tangent_bound, pinned_tangent_bound);
    }
    if (tangent_bound > 0) inverse_mass_bound += campbell_friction_ * std::sqrt(inverse_mass_bound) * std::sqrt(tangent_bound);
    const double subdivisions = std::max(1.0, std::ceil(2 * dt * std::sqrt(unloading_stiffness_bound) * std::sqrt(inverse_mass_bound)));
    if (subdivisions > 4096) throw std::runtime_error("coupled compliant contact stiffness exceeds the supported integration range");
    const auto count = static_cast<std::size_t>(subdivisions);
    const double h = dt / count;
    std::vector<Motion> change(bodies_.size());
    for (const auto& link : pins) {
        degree[link.pin.first] = std::max(1.0, degree[link.pin.first]);
        degree[link.pin.second] = std::max(1.0, degree[link.pin.second]);
    }
    const auto projected_speed = [](const ContactJacobian& j, const Motion& a, const Motion& b) {
        return std::inner_product(a.begin(), a.end(), j.direction[0].begin(), 0.0) -
            std::inner_product(b.begin(), b.end(), j.direction[1].begin(), 0.0);
    };
    const auto sliding_speed = [&](const FrictionEquation& friction, const Motion& a, const Motion& b) {
        return PlaneVector{projected_speed(friction.tangent[0], a, b), projected_speed(friction.tangent[1], a, b)};
    };
    const auto closing_speed = [&](const Equation& equation, const Motion& a, const Motion& b) {
        if (equation.kinematics) return projected_speed(*equation.kinematics, a, b);
        const auto& contact = *equation.contact;
        const auto normal = contact.hit.normal;
        return (a[AlongX] - b[AlongX]) * normal.x + (a[AlongY] - b[AlongY]) * normal.y +
            a[Turning] * contact.arms[0] - b[Turning] * contact.arms[1];
    };
    const auto rates = [](const ContactBody& body) -> Motion {
        return {body.velocity.x, body.velocity.y, body.yaw_rate, body.vertical_velocity, body.roll_rate, body.pitch_rate};
    };
    const auto set_rates = [](ContactBody& body, const Motion& v) {
        body.velocity = {v[AlongX], v[AlongY]};
        body.yaw_rate = v[Turning];
        body.vertical_velocity = v[Vertical];
        body.roll_rate = v[Rolling];
        body.pitch_rate = v[Pitching];
    };
    const auto accumulate = [&] {
        std::fill(change.begin(), change.end(), Motion{});
        for (const auto& equation : equations) {
            const auto& contact = *equation.contact;
            if (contact.coupled->released) continue;
            for_bodies(equation, [&](std::size_t i, std::size_t side, double sign) {
                const auto& s = bodies_[i].state;
                const double impulse = sign * equation.impulse;
                if (const auto& kinematics = equation.kinematics) {
                    for (std::size_t j = 0; j < change[i].size(); ++j) change[i][j] += impulse * kinematics->response[side][j];
                    if (const auto& f = equation.friction) {
                        for (std::size_t j = 0; j < change[i].size(); ++j) {
                            change[i][j] += sign * (f->impulse.x * f->tangent[0].response[side][j] +
                                f->impulse.y * f->tangent[1].response[side][j]);
                        }
                    }
                    return;
                }
                change[i][AlongX] += impulse * s[InvMass] * contact.hit.normal.x;
                change[i][AlongY] += impulse * s[InvMass] * contact.hit.normal.y;
                change[i][Turning] += impulse * s[InvInertia] * contact.arms[side];
            });
        }
        for (auto& link : pins) {
            auto pin = link.pin;
            const std::array indices{pin.first, pin.second};
            std::array members{campbell_contact_body(pin.first), campbell_contact_body(pin.second)};
            const std::array before{rates(members[0]), rates(members[1])};
            for (std::size_t side = 0; side < 2; ++side) {
                auto trial = before[side];
                for (std::size_t j = 0; j < trial.size(); ++j) trial[j] += change[indices[side]][j];
                set_rates(members[side], trial);
            }
            pin.first = 0;
            pin.second = 1;
            link.stop_impulse = 0;
            solve_pin_stop_velocity(members.data(), pin, link.stop_impulse);
            for (std::size_t side = 0; side < 2; ++side) {
                const auto after = rates(members[side]);
                auto& delta = change[indices[side]];
                for (std::size_t j = 0; j < delta.size(); ++j) delta[j] = after[j] - before[side][j];
            }
        }
    };
    const auto separates = [&](const Equation& equation) {
        const auto& state = *equation.contact->coupled;
        return !state.released && equation.end_closing <= 0 && (equation.inelastic_pole || equation.next <= state.residual);
    };
    const auto before_load_drop = [](const Equation& equation) {
        const auto& drop = equation.material.load_drop;
        return drop && equation.contact->coupled->peak < drop->compression;
    };
    const auto changes_branch = [&](const Equation& equation) {
        const auto& state = *equation.contact->coupled;
        if (state.released) return false;
        constexpr double speed_tolerance = 1e-7;
        const bool turns = (equation.closing > speed_tolerance && equation.end_closing <= 0) ||
            (equation.closing < -speed_tolerance && equation.end_closing >= 0);
        const bool reaches_drop = before_load_drop(equation) && equation.next >= equation.material.load_drop->compression;
        const auto& f = equation.friction;
        const bool reverses_slip = f && f->slip.x * f->end_slip.x + f->slip.y * f->end_slip.y < -speed_tolerance * speed_tolerance;
        return turns || reaches_drop || reverses_slip || separates(equation);
    };
    const auto work_in_span = [](const Equation& equation) {
        return equation.impulse * (equation.closing + equation.end_closing) / 2;
    };
    const auto fractures = [&](std::size_t pole, const std::vector<std::size_t>& rows) {
        const auto& body = bodies_[pole];
        if (!body.has_anchored_spatial_pole()) return false;
        double work = 0;
        for (const auto index : rows) {
            const auto& equation = equations[index];
            const auto& state = *equation.contact->coupled;
            if (!state.released) work += std::max(0.0, state.work + work_in_span(equation));
        }
        return work >= body.support->remaining_work;
    };
    const auto solve_span = [&](double span) {
        for (auto& equation : equations) {
            equation.impulse = 0;
            if (equation.friction) equation.friction->impulse = {};
        }
        const int iterations = tangent_bound > 0 ? 40 : 14;
        for (int iteration = 0; iteration < iterations; ++iteration) {
            accumulate();
            for (auto& equation : equations) {
                const auto& contact = *equation.contact;
                const auto& state = *contact.coupled;
                if (state.released) continue;
                const double delta = closing_speed(equation, change[contact.pair.first], change[contact.pair.second]);
                const double compression = state.compression + span * (equation.closing + 0.5 * delta);
                const auto& law = before_load_drop(equation) ? equation.material_before_drop : equation.material;
                // Zero rebound ends at the first turning point. Keep its loading law
                // through the trial span so the event search can bracket that point.
                const double force = equation.inelastic_pole ? law.crush_stiffness * std::max(0.0, (state.compression + compression) / 2) :
                    average_force(law, state.compression, compression, state.peak, state.residual);
                equation.impulse = span * force;
                if (auto& f = equation.friction; f && f->mobility_bound > 0) {
                    const auto delta_slip = sliding_speed(*f, change[contact.pair.first], change[contact.pair.second]);
                    auto& j = f->impulse;
                    j.x += (f->slip.x + delta_slip.x) / f->mobility_bound;
                    j.y += (f->slip.y + delta_slip.y) / f->mobility_bound;
                    const double limit = campbell_friction_ * equation.impulse;
                    const double magnitude = std::hypot(j.x, j.y);
                    if (magnitude > limit) j = {j.x * limit / magnitude, j.y * limit / magnitude};
                }
            }
        }
        accumulate();
        for (auto& equation : equations) {
            const auto& contact = *equation.contact;
            const auto& state = *contact.coupled;
            if (state.released) continue;
            const double delta = closing_speed(equation, change[contact.pair.first], change[contact.pair.second]);
            equation.end_closing = equation.closing + delta;
            equation.next = state.compression + span * (equation.closing + 0.5 * delta);
            if (auto& f = equation.friction) {
                const auto delta_slip = sliding_speed(*f, change[contact.pair.first], change[contact.pair.second]);
                f->end_slip = {f->slip.x + delta_slip.x, f->slip.y + delta_slip.y};
            }
        }
        return std::any_of(equations.begin(), equations.end(), changes_branch) ||
            std::any_of(pole_rows.begin(), pole_rows.end(), [&](const auto& entry) { return fractures(entry.first, entry.second); });
    };
    std::vector<std::pair<ActiveCampbell*, double>> releases;
    std::size_t cut_contacts = 0;
    double elapsed = 0;
    for (std::size_t step = 0; step < count && releases.size() + cut_contacts < equations.size(); ++step) {
        const double boundary = step + 1 == count ? dt : (step + 1) * h;
        while (elapsed < boundary && releases.size() + cut_contacts < equations.size()) {
            for (auto& equation : equations) {
                const auto& contact = *equation.contact;
                if (contact.coupled->released) continue;
                const auto first = rates(campbell_contact_body(contact.pair.first));
                const auto second = rates(campbell_contact_body(contact.pair.second));
                equation.closing = closing_speed(equation, first, second);
                if (equation.friction) equation.friction->slip = sliding_speed(*equation.friction, first, second);
            }
            double span = boundary - elapsed;
            if (solve_span(span)) {
                // Resolve the earliest turning point, load drop or release before changing
                // any of the contact laws. The remaining contacts stay coupled throughout.
                double lower = 0;
                for (int iteration = 0; iteration < 24; ++iteration) {
                    const double trial = lower + (span - lower) / 2;
                    if (solve_span(trial)) span = trial;
                    else lower = trial;
                }
                solve_span(span);
            }
            const double remaining = dt - (elapsed + span / 2);
            elapsed = std::min(boundary, elapsed + span);
            std::vector<bool> cutting;
            if (!pole_rows.empty()) {
                cutting.resize(equations.size());
                for (const auto& [pole, rows] : pole_rows) if (fractures(pole, rows)) {
                    for (const auto index : rows) cutting[index] = !equations[index].contact->coupled->released;
                }
            }
            for (std::size_t i = 0; i < bodies_.size(); ++i) {
                if (degree[i] == 0.0) continue;
                auto& actor = bodies_[i];
                auto& s = actor.state;
                const auto& d = change[i];
                s[X] += d[AlongX] * remaining;
                s[Y] += d[AlongY] * remaining;
                s[Yaw] += d[Turning] * remaining;
                s[VX] += d[AlongX];
                s[VY] += d[AlongY];
                s[YawRate] += d[Turning];
                if (d[Vertical] == 0 && d[Rolling] == 0 && d[Pitching] == 0) continue;
                if (actor.has_profiled_sprung_chassis()) {
                    auto& v = *actor.vehicle;
                    v.heave.displacement += d[Vertical] * remaining;
                    v.roll += d[Rolling] * remaining;
                    v.pitch += d[Pitching] * remaining;
                    auto result = sprung_chassis_contact(actor);
                    result.vertical_velocity += d[Vertical];
                    result.roll_rate += d[Rolling];
                    result.pitch_rate += d[Pitching];
                    apply_sprung_chassis_contact(actor, result);
                } else if (actor.articulation) {
                    if (actor.has_spatial_pitch()) {
                        auto& hitch = actor.vertical_hitch->state;
                        hitch.heave += d[Vertical] * remaining;
                        hitch.pitch += d[Rolling] * remaining;
                    }
                    if (actor.trailer_roll) actor.trailer_roll->project_angle(d[Rolling] * remaining);
                    if (actor.trailer_road_pitch && actor.trailer_road_pitch->inverse_inertia) {
                        s[Z] += d[Vertical] * remaining;
                        actor.trailer_road_pitch->angle += d[Pitching] * remaining;
                    }
                    auto result = actor.contact();
                    result.vertical_velocity += d[Vertical];
                    result.roll_rate += d[Rolling];
                    result.pitch_rate += d[Pitching];
                    actor.apply(result);
                }
            }
            for (const auto& link : pins) articulations_[link.joint].stop_impulse += link.stop_impulse;
            for (std::size_t index = 0; index < equations.size(); ++index) {
                const auto& equation = equations[index];
                auto& contact = *equation.contact;
                auto& state = *contact.coupled;
                if (state.released) continue;
                const bool released = separates(equation) && (cutting.empty() || !cutting[index]);
                const double mid_compression = (state.compression + equation.next) / 2;
                state.compression = equation.next;
                state.peak = std::max(state.peak, state.compression);
                const double previous_residual = state.residual;
                state.residual = equation.inelastic_pole ? state.peak : equation.material.residual_at_peak(state.peak);
                if (moving_campbell_crush_ && state.residual > previous_residual) {
                    sample_crush_path(contact, state.residual - previous_residual, mid_compression, -remaining);
                }
                state.impulse += equation.impulse;
                if (contact.spatial_dynamics) state.spatial_impulse = spatial::add(state.spatial_impulse,
                    spatial::scale(equation.kinematics->normal, equation.impulse));
                state.work += work_in_span(equation);
                if (const auto& f = equation.friction) {
                    const auto impulse = spatial::add(spatial::scale(f->tangent[0].normal, f->impulse.x),
                        spatial::scale(f->tangent[1].normal, f->impulse.y));
                    state.tangent_impulse = spatial::add(state.tangent_impulse, impulse);
                    state.tangent_work += (f->impulse.x * (f->slip.x + f->end_slip.x) +
                        f->impulse.y * (f->slip.y + f->end_slip.y)) / 2;
                }
                contact.age += span;
                if (released) {
                    state.released = true;
                    releases.emplace_back(&contact, elapsed_ + elapsed);
                }
            }
            std::vector<ActiveCampbell*> participants;
            for (std::size_t index = 0; index < cutting.size(); ++index) if (cutting[index]) {
                auto* contact = equations[index].contact;
                contact->coupled->released = true;
                participants.push_back(contact);
            }
            if (!participants.empty()) {
                finish_coupled_poles(participants, elapsed_ + elapsed, dt - elapsed);
                cut_contacts += participants.size();
            }
        }
    }
    if (!releases.empty()) {
        for (const auto& release : releases) commit_permanent_crush(*release.first);
        project_coupled_release();
        for (const auto& [contact, at] : releases) finish_campbell(*contact, at, false);
    }
    if (!releases.empty() || cut_contacts > 0) {
        campbell_contacts_.erase(std::remove_if(campbell_contacts_.begin(), campbell_contacts_.end(), [](const auto& contact) {
            return contact.coupled && contact.coupled->released;
        }), campbell_contacts_.end());
        rebuild_after_move_ = true;
    }
}

void PhysicsWorld::project_coupled_release() {
    std::vector<unsigned char> connected(bodies_.size(), 0);
    for (const auto& contact : campbell_contacts_) {
        if (!contact.coupled || !contact.coupled->released) continue;
        connected[contact.pair.first] = connected[contact.pair.second] = 1;
    }
    mark_coupled_component(connected);
    const auto joined_inverse_mass = [&](const Body& body) {
        if (!body.articulation) return body.state[InvMass];
        const auto [a, b] = articulations_[*body.articulation].pair;
        const double first = bodies_[a].state[InvMass], second = bodies_[b].state[InvMass];
        return first > 0 && second > 0 ? 1 / (1 / first + 1 / second) : 0.0;
    };
    const auto translate = [&](std::size_t index, PlaneVector n, double amount, bool joined) {
        const auto apply = [&](std::size_t i) {
            bodies_[i].state[X] += amount * n.x;
            bodies_[i].state[Y] += amount * n.y;
        };
        if (const auto link = bodies_[index].articulation; joined && link) {
            const auto [a, b] = articulations_[*link].pair;
            apply(a);
            apply(b);
        } else apply(index);
    };
    for (int iteration = 0; iteration < 64; ++iteration) {
        double largest = 0;
        for (const auto& contact : campbell_contacts_) {
            if (!contact.coupled || !connected[contact.pair.first]) continue;
            if (contact.pole_compression) {
                const auto pole = contact.pole_compression->side == 0 ? contact.pair.first : contact.pair.second;
                if (!contact.coupled->released || !bodies_[pole].has_anchored_spatial_pole()) continue;
            }
            if (contact.coupled->released && contact.spatial_dynamics) {
                SweepResult overlap;
                const auto piece = contact.pole_compression ? contact.hit.fixed_piece : std::nullopt;
                if (overlap_spatial_boxes(bodies_[contact.pair.first].spatial_box(), bodies_[contact.pair.second].spatial_box(), overlap, 0, piece) &&
                    overlap.depth > 0.0005) {
                    project_spatial_overlap(contact.pair, overlap, piece);
                    largest = std::max(largest, overlap.depth);
                }
                continue;
            }
            if (contact.coupled->released && !contact.articulated) {
                if (const auto local = project_profiled_overlap(contact.pair, contact.has_profiled_face())) {
                    largest = std::max(largest, *local);
                    continue;
                }
            }
            auto& a = bodies_[contact.pair.first];
            auto& b = bodies_[contact.pair.second];
            auto n = contact.hit.normal;
            const double permitted = contact.coupled->released ? 0.0 : std::max(0.0, contact.coupled->compression);
            double correction;
            if (contact.spatial_face) {
                const auto geometry = campbell_spatial_geometry(contact);
                if (!geometry) continue;
                n = {geometry->normal[0], geometry->normal[1]};
                correction = -geometry->gap - permitted;
            } else if (contact.articulated && contact.coupled->released && contact.has_profiled_face()) {
                SweepResult hit;
                if (!overlap_shape(a.sweep(), a.shape, b.sweep(), b.shape, hit)) continue;
                n = hit.normal;
                correction = hit.depth + 1e-8;
            } else {
                const double gap = (b.state[X] - a.state[X]) * n.x + (b.state[Y] - a.state[Y]) * n.y;
                correction = contact_extent(a.sweep(), a.front_hull(), n, contact.hit) +
                    contact_extent(b.sweep(), b.front_hull(), {-n.x, -n.y}, contact.hit) - gap - permitted;
            }
            if (correction <= 0) continue;
            const double first = contact.articulated ? joined_inverse_mass(a) : a.state[InvMass];
            const double second = contact.articulated ? joined_inverse_mass(b) : b.state[InvMass];
            const double total = first + second;
            const double horizontal = contact.spatial_face ? n.x * n.x + n.y * n.y : 1.0;
            if (!(total > 0) || horizontal < 1e-8) continue;
            largest = std::max(largest, correction);
            const double shift = correction / (total * horizontal);
            translate(contact.pair.first, n, -shift * first, contact.articulated);
            translate(contact.pair.second, n, shift * second, contact.articulated);
        }
        if (largest <= 1e-8) break;
    }
}

std::optional<double> PhysicsWorld::project_profiled_overlap(Pair pair, bool profiled) {
    const auto has_local_face = [](const Body& body) {
        return body.crush.has_local_face(true, body.state[Width]) || body.crush.has_local_face(false, body.state[Width]);
    };
    auto& a = bodies_[pair.first];
    auto& b = bodies_[pair.second];
    if (!profiled && !has_local_face(a) && !has_local_face(b)) return std::nullopt;
    SweepResult overlap;
    const bool spatial = (a.requests_spatial_front() || b.requests_spatial_front()) &&
        a.supports_spatial_box() && b.supports_spatial_box();
    const double mobility = a.state[InvMass] + b.state[InvMass];
    if (mobility <= 0) return 0;
    const bool touching = spatial ? overlap_spatial_boxes(a.spatial_box(), b.spatial_box(), overlap) :
        overlap_shape(a.sweep(), a.shape, b.sweep(), b.shape, overlap);
    if (!touching) return 0;
    const double correction = overlap.depth + 1e-8;
    const auto [nx, ny] = overlap.normal;
    const double planar_mobility = spatial ? mobility * (nx * nx + ny * ny) : mobility;
    if (planar_mobility < 1e-8 * mobility) return 0;
    const double first = correction * a.state[InvMass] / planar_mobility;
    const double second = correction * b.state[InvMass] / planar_mobility;
    a.state[X] -= first * nx;
    a.state[Y] -= first * ny;
    b.state[X] += second * nx;
    b.state[Y] += second * ny;
    return correction;
}

void PhysicsWorld::interrupt_campbell(Pair pair, double offset) {
    std::vector<unsigned char> connected;
    if (coupled_campbell_ || std::any_of(campbell_contacts_.begin(), campbell_contacts_.end(),
        [](const auto& contact) { return contact.coupled.has_value(); })) {
        connected.assign(bodies_.size(), 0);
        connected[pair.first] = connected[pair.second] = 1;
        mark_coupled_component(connected);
    }
    auto contact = campbell_contacts_.begin();
    while (contact != campbell_contacts_.end()) {
        const auto [a, b] = contact->pair;
        bool involved = contact->coupled ? connected[a] || connected[b] :
            contact->involves(pair.first) || contact->involves(pair.second);
        if (const auto joint = pole_compression_joint(*contact)) {
            const auto [front, rear] = articulations_[*joint].pair;
            involved |= pair.first == front || pair.second == front || pair.first == rear || pair.second == rear;
        }
        if (!involved) {
            ++contact;
            continue;
        }
        finish_campbell(*contact, offset, true);
        contact = campbell_contacts_.erase(contact);
    }
}

bool PhysicsWorld::interrupt_campbell_group() {
    mark_coupled_component(involved_);
    bool interrupted = false;
    auto contact = campbell_contacts_.begin();
    while (contact != campbell_contacts_.end()) {
        auto [a, b] = contact->pair;
        const bool linked_hit = contact->rail && std::any_of(contact->rail->followers.begin(), contact->rail->followers.end(),
            [&](const auto& section) { return involved_[section.index] != 0; });
        const auto joint = pole_compression_joint(*contact);
        const bool rig_hit = joint && (involved_[articulations_[*joint].pair.first] || involved_[articulations_[*joint].pair.second]);
        if (!involved_[a] && !involved_[b] && !linked_hit && !rig_hit) {
            ++contact;
            continue;
        }
        interrupted = true;
        if (contact->rail) {
            for (const auto& section : contact->rail->followers) involved_[section.index] = 1;
        }
        finish_campbell(*contact, elapsed_, true);
        auto hit = contact->hit;
        const bool spatial = contact->spatial_face || (contact->pole_compression && contact->pole_compression->spatial_response);
        contact = campbell_contacts_.erase(contact);
        const auto unordered_pair = std::minmax(a, b);
        const Pair pair{unordered_pair.first, unordered_pair.second};
        if (a != pair.first) {
            std::swap(a, b);
            hit.normal = {-hit.normal.x, -hit.normal.y};
            if (spatial) hit.normal_z = -*hit.normal_z;
        }
        const auto& first = bodies_[a];
        const auto& second = bodies_[b];
        const auto found = std::find_if(candidates_.begin(), candidates_.end(), [&](const auto& candidate) {
            return pair == candidate.pair && (!candidate.fixed_piece || candidate.fixed_piece == hit.fixed_piece);
        });
        const auto index = static_cast<std::size_t>(found - candidates_.begin());
        const auto piece = found == candidates_.end() ? std::nullopt : found->fixed_piece;
        SweepResult overlap{};
        if (spatial) {
            if (!overlap_spatial_boxes(first.spatial_box(), second.spatial_box(), hit, 0, piece)) continue;
        } else {
            if (!overlap_shape(first.sweep(), first.shape, second.sweep(), second.shape, overlap)) continue;
            shape_contact_point(first.sweep(), first.shape, second.sweep(), second.shape, hit);
        }
        if (found == candidates_.end()) {
            const auto key = ordered(pair);
            candidates_.push_back({pair, bodies_[key.first].id + u"|" + bodies_[key.second].id, false, nullptr, spatial});
        }
        candidates_[index].resolved = true;
        involved_[a] = involved_[b] = 1;
        group_.push_back({index, elapsed_, hit, true});
    }
    if (interrupted) {
        std::stable_sort(group_.begin(), group_.end(), [&](const Hit& a, const Hit& b) {
            return candidates_[a.candidate].key < candidates_[b.candidate].key;
        });
    }
    return interrupted;
}

double PhysicsWorld::ActiveCampbell::CrushPatch::distance(const CrushPatch& other) const noexcept {
    double distance = 0;
    for (const auto& [start, end] : {std::pair{&lateral, &other.lateral}, std::pair{&height, &other.height}}) {
        for (std::size_t i = 0; i < start->size(); ++i) {
            const auto& a = (*start)[i];
            const auto& b = (*end)[i];
            if (a.has_value() != b.has_value()) return std::numeric_limits<double>::infinity();
            if (a) distance = std::max({distance, std::abs((*a)[0] - (*b)[0]), std::abs((*a)[1] - (*b)[1])});
        }
    }
    return distance;
}

void PhysicsWorld::sample_crush_path(ActiveCampbell& contact, double shortening, double compression, double offset) const {
    if (!permanent_campbell_crush_ || contact.rail || contact.pole_compression ||
        std::abs(contact.face_alignment[0]) < 0.8 || std::abs(contact.face_alignment[1]) < 0.8) return;
    auto& path = contact.crush_path;
    auto patch = path.empty()
        ? ActiveCampbell::CrushPatch{contact.initial_contact_spans, contact.initial_contact_heights, shortening}
        : path.back();
    patch.shortening = shortening;
    const auto& a = bodies_[contact.pair.first];
    const auto& b = bodies_[contact.pair.second];
    const auto retain = [](auto& span, std::array<double, 2> measured) {
        if (measured[1] - measured[0] > 1e-8) span = measured;
    };
    if (contact.spatial_face) {
        const auto owner = contact.spatial_face_owner;
        const auto first = owner == 0 ? a.spatial_box() : b.spatial_box();
        const auto second = owner == 0 ? b.spatial_box() : a.spatial_box();
        if (retains_spatial_contact_face(*contact.spatial_face, first, second, offset)) {
            const auto actual = spatial_face_footprint(*contact.spatial_face, first, second, offset);
            for (std::size_t side = 0; side < 2; ++side) {
                const auto index = (owner + side) % 2;
                retain(patch.lateral[index], actual.lateral[side]);
                if (height_local_campbell_crush_) retain(patch.height[index], actual.height[side]);
            }
        }
    } else {
        const std::array shells{drift_sweep(a.sweep(), offset), drift_sweep(b.sweep(), offset)};
        auto hit = contact.hit;
        // Each deformed shell contributes the part of its face reached by
        // half of the virtual normal compression.
        shape_contact_point(shells[0], a.shape, shells[1], b.shape, hit, compression / 2);
        const double lower = std::max(shells[0].z, shells[1].z);
        const double upper = std::min(shells[0].z + shells[0].height, shells[1].z + shells[1].height);
        if (upper > lower && hit.width > 1e-8) for (std::size_t side = 0; side < 2; ++side) {
            const auto& shell = shells[side];
            const auto local = vehicle_local_witness({shell.x, shell.y}, shell.yaw, {hit.x, hit.y});
            const double span = hit.width * std::abs(contact.face_alignment[side]) / 2;
            retain(patch.lateral[side], {std::max(-shell.width / 2, local.y - span), std::min(shell.width / 2, local.y + span)});
            if (height_local_campbell_crush_) {
                const auto& face = contact.profiled_faces[side];
                retain(patch.height[side], {std::max(lower - shell.z, face ? face->lower : 0),
                    std::min(upper - shell.z, face ? face->upper : shell.height)});
            }
        }
    }
    constexpr double resolution = 0.025;
    constexpr std::size_t max_patches = 32;
    if (!path.empty() && patch.distance(path.back()) <= resolution) {
        path.back().shortening += shortening;
        return;
    }
    path.push_back(patch);
    if (path.size() <= max_patches) return;

    // Keep the generated surface bounded. Merge the neighbors that displace the
    // least permanent travel, retaining the representative with the larger share.
    auto merge = path.begin();
    double least = std::numeric_limits<double>::infinity();
    for (auto current = path.begin(); current + 1 != path.end(); ++current) {
        const auto& next = *(current + 1);
        const double cost = current->distance(next) * std::min(current->shortening, next.shortening);
        if (cost < least) {
            least = cost;
            merge = current;
        }
    }
    const auto next = merge + 1;
    const double total = merge->shortening + next->shortening;
    if (next->shortening > merge->shortening) *merge = *next;
    merge->shortening = total;
    path.erase(next);
}

void PhysicsWorld::commit_permanent_crush(ActiveCampbell& contact) {
    if (!permanent_campbell_crush_ || contact.rail || contact.pole_compression) return;
    const auto& material = contact.width_scaled_material ? *contact.width_scaled_material : *campbell_material_;
    const double peak = contact.coupled ? contact.coupled->peak :
        contact.pulse.at(std::min(contact.age, contact.pulse.peak_time())).compression;
    const double shortening = material.residual_at_peak(peak);
    if (shortening <= 0) return;

    const std::size_t indices[] = {contact.pair.first, contact.pair.second};
    double softness[2]{}, available[2]{}, depth_limits[2]{};
    for (std::size_t side = 0; side < 2; ++side) {
        const auto& body = bodies_[indices[side]];
        const double alignment = contact.face_alignment[side];
        if (!body.damage || !body.damage->enabled || std::abs(alignment) < 0.8) return;
        const bool front = alignment > 0;
        const double depth = localized_campbell_crush_
            ? body.crush.peak_across_height(front, body.state[Width], contact.initial_contact_spans[side], contact.initial_contact_heights[side])
            : front ? body.crush.front : body.crush.rear;
        const auto face = front ? 0 : 1;
        const auto& stiffness = body.damage->stiffness[face];
        const auto configured = permanent_crush_face_stiffness_.find(body.id);
        const double configured_stiffness = configured == permanent_crush_face_stiffness_.end() ? 0 : configured->second[face];
        const double allocation_stiffness = configured_stiffness > 0 ? configured_stiffness : stiffness[1];
        if (!(allocation_stiffness > 0 && std::isfinite(1 / allocation_stiffness))) return;
        const double half = body.state[Length] / 2;
        const double limit = std::min(stiffness[2], half - std::min(0.005, half * 0.01));
        depth_limits[side] = limit;
        softness[side] = 1 / allocation_stiffness;
        available[side] = std::max(0.0, limit - depth) * std::abs(alignment);
    }
    if (!std::isfinite(softness[0] + softness[1])) {
        const double scale = std::max(softness[0], softness[1]);
        softness[0] /= scale;
        softness[1] /= scale;
    }
    const double first_share = softness[0] / (softness[0] + softness[1]);
    const auto allocate = [&](double requested, const auto& remaining) {
        const double first = std::min(remaining[0], std::max(requested * first_share, requested - remaining[1]));
        return std::array{first, std::min(remaining[1], requested - first)};
    };
    if (!contact.crush_path.empty()) {
        std::array crush{bodies_[indices[0]].crush, bodies_[indices[1]].crush};
        const std::array projected{std::abs(contact.face_alignment[0]), std::abs(contact.face_alignment[1])};
        const std::array front{contact.face_alignment[0] > 0, contact.face_alignment[1] > 0};
        const std::array width{bodies_[indices[0]].state[Width], bodies_[indices[1]].state[Width]};
        const std::array share{first_share, 1 - first_share};
        for (auto& shape : crush) shape.localized = true;
        for (const auto& patch : contact.crush_path) {
            std::array<double, 2> room{};
            for (std::size_t side = 0; side < 2; ++side) {
                const double depth = crush[side].peak_across_height(front[side], width[side], patch.lateral[side], patch.height[side]);
                room[side] = std::max(0.0, depth_limits[side] - depth) * projected[side];
            }
            const auto allocated = allocate(patch.shortening, room);
            for (std::size_t side = 0; side < 2; ++side) {
                if (allocated[side] <= 0) continue;
                const double depth = allocated[side] / projected[side];
                // Use an event-scale transition so subdividing a pulse does
                // not produce a sharper edge around each small increment.
                const auto transition = contact.crush_path.size() > 1
                    ? std::optional{std::max(depth, shortening * share[side] / projected[side])} : std::nullopt;
                crush[side].add_height_shortening(front[side], width[side], patch.lateral[side], patch.height[side],
                    depth, depth_limits[side], transition);
                contact.permanent_shortening[side] += allocated[side];
            }
        }
        for (std::size_t side = 0; side < 2; ++side) {
            if (contact.permanent_shortening[side] <= 0) continue;
            set_permanent_crush(indices[side], crush[side]);
            rebuild_after_move_ = true;
        }
        return;
    }
    contact.permanent_shortening = allocate(shortening, available);
    for (std::size_t side = 0; side < 2; ++side) {
        if (contact.permanent_shortening[side] <= 0) continue;
        const auto alignment = contact.face_alignment[side];
        const auto index = indices[side];
        auto crush = bodies_[index].crush;
        crush.localized = localized_campbell_crush_;
        const bool front = alignment > 0;
        const double width = bodies_[index].state[Width];
        crush.add_height_shortening(front, width, contact.initial_contact_spans[side], contact.initial_contact_heights[side],
            contact.permanent_shortening[side] / std::abs(alignment), depth_limits[side]);
        const bool localized = !crush.height_layers.empty() || crush.has_local_face(true, width) || crush.has_local_face(false, width);
        set_permanent_crush(index, crush);
        rebuild_after_move_ |= localized;
    }
}

void PhysicsWorld::finish_campbell(ActiveCampbell& contact, double offset, bool interrupted) {
    const auto pair = contact.pair;
    auto& a = bodies_[pair.first];
    auto& b = bodies_[pair.second];
    auto hit = contact.hit;
    const bool curved_rail = contact.rail && (a.guardrail_curve || b.guardrail_curve);
    const auto* dynamic = contact.rail && contact.rail->dynamic ? &*contact.rail->dynamic : nullptr;
    const bool moving_load = dynamic && dynamic->vehicle_contact_point.has_value();
    const bool spatial_pole = contact.pole_compression && contact.pole_compression->spatial_response;
    if (!contact.coupled || interrupted) commit_permanent_crush(contact);
    if (spatial_pole && !interrupted && !contact.coupled) {
        restore_spatial_pole_clearance(contact);
        rebuild_after_move_ = true;
    } else if (!interrupted && moving_load) {
        auto& vehicle = contact.rail->side == 0 ? b : a;
        const auto& struck = contact.rail->side == 0 ? a : b;
        const auto restore_clearance = [&](const Body& section) {
            SweepResult overlap;
            if (!overlap_shape(section.sweep(), section.shape, vehicle.sweep(), vehicle.shape, overlap)) return false;
            const double correction = overlap.depth + 1e-8;
            vehicle.state[X] += overlap.normal.x * correction;
            vehicle.state[Y] += overlap.normal.y * correction;
            return true;
        };
        for (int iteration = 0; iteration < 4; ++iteration) {
            bool corrected = restore_clearance(struck);
            for (const auto& section : contact.rail->followers) corrected |= restore_clearance(bodies_[section.index]);
            if (!corrected) break;
        }
    } else if (!interrupted && curved_rail) {
        SweepResult overlap;
        for (int iteration = 0; iteration < 4 && overlap_shape(a.sweep(), a.shape, b.sweep(), b.shape, overlap); ++iteration) {
            const double correction = overlap.depth + 1e-8;
            auto& vehicle = contact.rail->side == 0 ? b.state : a.state;
            const double sign = contact.rail->side == 0 ? 1 : -1;
            vehicle[X] += sign * overlap.normal.x * correction;
            vehicle[Y] += sign * overlap.normal.y * correction;
        }
    } else if (!interrupted && !contact.coupled) {
        // The traffic adapter uses rigid envelopes. Restore clearance at release so the old
        // penetration is not treated as a second impact by the rigid solver.
        if (auto local = project_profiled_overlap(pair, contact.has_profiled_face())) {
            for (int pass = 1; pass < 16 && *local > 1e-8; ++pass) local = project_profiled_overlap(pair, contact.has_profiled_face());
        } else {
            const double gap = (b.state[X] - a.state[X]) * hit.normal.x + (b.state[Y] - a.state[Y]) * hit.normal.y;
            const double correction = std::max(0.0, contact_extent(a.sweep(), a.front_hull(), hit.normal, hit) +
                contact_extent(b.sweep(), b.front_hull(), {-hit.normal.x, -hit.normal.y}, hit) - gap);
            const double total = a.state[InvMass] + b.state[InvMass];
            const double shift_a = correction * a.state[InvMass] / total;
            const double shift_b = correction * b.state[InvMass] / total;
            a.state[X] -= shift_a * hit.normal.x;
            a.state[Y] -= shift_a * hit.normal.y;
            b.state[X] += shift_b * hit.normal.x;
            b.state[Y] += shift_b * hit.normal.y;
        }
    }
    if (hit.normal_z && !spatial_pole) {
        SweepResult point;
        if (overlap_spatial_boxes(a.spatial_box(), b.spatial_box(), point, 0.0002)) {
            hit.x = point.x;
            hit.y = point.y;
            hit.z = point.z;
        }
    } else if (!hit.normal_z && !moving_load) shape_contact_point(a.sweep(), a.shape, b.sweep(), b.shape, hit);
    hit.width = contact.hit.width;
    if (contact.pole_compression && contact.pole_compression->fractures && !interrupted) {
        finish_breakaway_compression(contact, hit, offset);
        return;
    }
    const auto state = contact.sample(contact.age);
    double impulse = dynamic ? dynamic->impulse :
        contact.coupled ? contact.coupled->impulse : contact.mass * (contact.closing - state.closing);
    if (contact.spatial_dynamics) {
        const auto vector = contact.coupled->spatial_impulse;
        impulse = spatial::norm(vector);
        if (impulse > 0) {
            hit.normal = {vector[0] / impulse, vector[1] / impulse};
            hit.normal_z = vector[2] / impulse;
        }
    }
    if (impulse <= 0) return;
    const double interrupted_spring_loss = moving_load && interrupted ? dynamic->contact.spring_energy() : 0;
    const double energy = dynamic ? dynamic->dissipated + interrupted_spring_loss :
        std::max(0.0, contact.coupled ? contact.coupled->work : 0.5 * impulse * (contact.closing + state.closing));
    const bool anchored_pole = contact.pole_compression && !interrupted;
    double coupled_tangent = 0, coupled_tangent_loss = 0;
    if (contact.coupled && campbell_friction_ > 0) {
        const auto& j = contact.coupled->tangent_impulse;
        coupled_tangent = hit.normal_z ? spatial::norm(j) : hit.normal.x * j[1] - hit.normal.y * j[0];
        coupled_tangent_loss = std::max(0.0, contact.coupled->tangent_work);
    }
    const auto [tangent_impulse, tangent_loss] = anchored_pole ? finish_anchored_pole_friction(contact, hit, impulse) :
        std::array<double, 2>{dynamic && dynamic->contact.friction ? -dynamic->tangent_impulse : coupled_tangent, coupled_tangent_loss};
    double support_damage = 0;
    if (anchored_pole) {
        if (const auto pole = damageable_breakaway_support(pair)) support_damage = consume_breakaway_damage(*bodies_[*pole].support, energy);
    }
    const double horizontal = std::hypot(hit.normal.x, hit.normal.y);
    const auto heading = (contact.spatial_face || spatial_pole) && horizontal > 1e-9
        ? PlaneVector{hit.normal.x / horizontal, hit.normal.y / horizontal} : hit.normal;
    ContactRow row{0, double(pair.first), double(pair.second), time_ + offset, hit.x, hit.y, hit.z, hit.normal.x,
        hit.normal.y, hit.width, impulse, tangent_impulse, contact.closing, energy + tangent_loss, contact.relative,
        double(contact_kind(pair, heading)), interrupted ? 2.0 : 1.0, contact.age,
        contact.sample(std::min(contact.age, contact.pulse.peak_time())).compression};
    if (contact.spatial_face || spatial_pole) {
        row[26] = *hit.normal_z;
        row[27] = 1;
    }
    if (spatial_pole) {
        row[16] = physics_contact_anchored_pole;
        row[28] = interrupted;
    }
    row[25] = support_damage;
    if (!interrupted) row[19] = contact.pulse.residual_compression();
    if (contact.coupled) {
        if (!spatial_pole) row[16] = interrupted ? physics_contact_coupled_interrupted : physics_contact_coupled;
        row[18] = contact.coupled->peak;
        if (!interrupted) row[19] = contact.coupled->residual;
        if (!spatial_pole) row[28] = coupled_tangent_loss;
    }
    if (contact.rail) {
        row[16] = interrupted ? physics_contact_guardrail_interrupted : physics_contact_guardrail;
        const auto& section = contact.rail->side == 0 ? a : b;
        row[18] *= contact.rail->motion_per_compression;
        row[19] *= contact.rail->motion_per_compression;
        row[20] = curved_rail ? contact.rail->working_width : std::max(contact.rail->working_width, section.state[Width] + row[18]);
        row[23] = contact.rail->adjacent_stiffness;
        row[24] = static_cast<double>(contact.rail->linked_count);
        if (dynamic) {
            row[18] = dynamic->peak;
            row[19] = 0;
            row[20] = contact.rail->working_width;
            row[26] = dynamic->plastic_work_j ? 2 : 1;
            row[27] = dynamic->work;
            row[28] = dynamic->plastic_work_j.value_or(0);
            if (moving_load) {
                const auto termination = dynamic->termination == GuardrailTermination::unspecified ?
                    (interrupted ? GuardrailTermination::interrupted : GuardrailTermination::unloaded) : dynamic->termination;
                // Dynamic contacts do not report residual deflection or static adjacent stiffness in these columns.
                row[19] = dynamic->edge_spring_loss + interrupted_spring_loss;
                row[23] = static_cast<double>(termination);
            }
        }
    }
    // A dynamic rail has no vehicle shortening. These columns carry measurements from the installation baseline for that source.
    row[21] = dynamic ? dynamic->installation_peak : contact.permanent_shortening[0];
    row[22] = dynamic ? dynamic->installation_working_width : contact.permanent_shortening[1];
    if (damage_enabled_) impact_damage(row, pair, hit, contact.rail ? 0.0 : energy + tangent_loss - support_damage, impulse, false);
    output_.insert(output_.end(), row.begin(), row.end());
}

}  // namespace junction
