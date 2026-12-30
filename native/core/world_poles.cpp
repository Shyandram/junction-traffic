#include "world.h"
#include "spatial_vector.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <numeric>
#include <set>

namespace junction {
namespace {

using Vector = PoleFall::Vector;

double dot(Vector a, Vector b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

// How far behind the uncrushed nose (or tail) a height band's face sits, counting its own setback.
std::array<double, 2> band_heights(const std::vector<FrontPlanformBand>& bands, std::size_t band, double roof) {
    return {band == 0 ? 0.0 : bands[band - 1].upper_height, band + 1 == bands.size() ? roof : bands[band].upper_height};
}

double band_recession(const std::vector<FrontPlanformBand>& bands, std::size_t band, const LongitudinalCrush& crush,
    bool front, double width, double roof) {
    return (front ? bands[band].nose_setback + bands[band].corners.front_inset + bands[band].corners.rear_outset : bands[band].rear_setback) +
        crush.peak_across_height(front, width, std::nullopt, band_heights(bands, band, roof));
}

// The adjoining vehicle or obstacle still responds in its existing planar
// degrees of freedom. The pole's contribution uses all three angular axes.
struct PoleContactSide {
    ContactBody planar;
    PoleFall* pole;

    double inverse_mass(Vector point, Vector direction, Vector impulse_direction) const {
        if (pole) return pole->inverse_mass_at(point, direction, impulse_direction);
        return contact_point_inverse_mass(planar, {point[0], point[1]}, point[2], direction, impulse_direction);
    }

    double speed(Vector point, Vector direction) const {
        if (pole) return dot(pole->velocity_at(point), direction);
        const auto velocity = contact_point_velocity(planar, {point[0], point[1]}, point[2]);
        return velocity.x * direction[0] + velocity.y * direction[1];
    }

    double energy() const {
        if (pole) return pole->kinetic_energy();
        const auto [vx, vy] = planar.velocity;
        const double kinetic = (planar.inverse_mass ? (vx * vx + vy * vy) / (2 * planar.inverse_mass) : 0) +
            (planar.inverse_inertia ? planar.yaw_rate * planar.yaw_rate / (2 * planar.inverse_inertia) : 0);
        return planar.inverse_roll_inertia ? kinetic + planar.roll_rate * planar.roll_rate / (2 * planar.inverse_roll_inertia) : kinetic;
    }

    void apply(Vector point, Vector impulse) {
        if (pole) {
            pole->apply_impulse(point, impulse);
            const auto velocity = pole->velocity();
            planar.velocity = {velocity[0], velocity[1]};
            planar.yaw_rate = pole->angular_velocity()[2];
        } else {
            apply_contact_point_impulse(planar, {point[0], point[1]}, point[2], impulse);
        }
    }
};

}  // namespace

bool PhysicsWorld::start_breakaway_compression(Pair pair, const SweepResult& hit, double relative, Material material, bool shared) {
    const auto& a = bodies_[pair.first];
    const auto& b = bodies_[pair.second];
    const auto anchored = [](const Body& body) {
        return body.state[Static] && body.support && body.support->compression_stiffness > 0;
    };
    const bool first = anchored(a);
    if (deform_ || hit.depth > 1e-6 || first == anchored(b)) return false;
    const auto vehicle_index = first ? pair.second : pair.first;
    if (!shared && shares_campbell_body(pair)) return false;
    const auto& pole = first ? a : b;
    const auto& vehicle = first ? b : a;
    const auto linked = hit.normal_z ? vehicle.articulation : std::nullopt;
    if (vehicle.state[Static] || vehicle.pole || (!linked && (vehicle.effect_kind < 0 || vehicle.effect_kind > 4))) return false;
    if (hit.normal_z && (!pole.has_anchored_spatial_pole() || vehicle.released_wheel || vehicle.guardrail_roll)) return false;
    const auto mate = [&] {
        if (!linked) return vehicle_index;
        const auto [front, rear] = articulations_[*linked].pair;
        return vehicle_index == front ? rear : front;
    }();
    if (linked && (bodies_[mate].state[Static] || (!shared && shares_campbell_body({mate, mate})))) return false;

    const PlaneVector point{hit.x, hit.y};
    std::optional<ContactBody> response, hitch_response;
    const auto [closing, mass, available] = [&]() -> std::array<double, 3> {
        if (!hit.normal_z) {
            const auto probe = solve_contact_impulse(a.contact(), b.contact(), point, hit.normal, 0, 0);
            return {probe.closing_speed, probe.applied ? probe.normal_impulse / probe.closing_speed : 0,
                0.5 * probe.normal_impulse * probe.closing_speed};
        }
        const auto body = campbell_contact_body(vehicle_index);
        const Vector outward = spatial::scale({hit.normal.x, hit.normal.y, *hit.normal_z}, first ? 1 : -1);
        const auto stationary = [](ContactBody body) {
            body.velocity = {};
            body.yaw_rate = body.vertical_velocity = body.roll_rate = body.pitch_rate = 0;
            return body;
        };
        response = stationary(body);
        apply_contact_point_impulse(*response, point, hit.z, outward);
        double mobility;
        if (linked) {
            std::array members{*response, stationary(campbell_contact_body(mate))};
            const auto pin = pole_compression_pin(vehicle_index, 0, 1);
            double stop = 0;
            solve_pin_stop_velocity(members.data(), *pin, stop);
            response = members[0];
            hitch_response = members[1];
            mobility = dot(spatial_contact_velocity(*response, point, hit.z), outward);
        } else mobility = contact_point_inverse_mass(body, point, hit.z, outward, outward);
        if (!(mobility > 0)) return {};
        const double speed = -dot(spatial_contact_velocity(body, point, hit.z), outward);
        return {speed, 1 / mobility, (0.5 / mobility) * speed * speed};
    }();
    const auto& support = *pole.support;
    if (closing < resting_speed || !(available > 0) || !std::isfinite(available)) return false;
    const double stiffness = support.compression_stiffness;
    const bool fractures = !shared && available > support.remaining_work;
    double end_age;
    if (fractures) {
        const double frequency = std::sqrt(stiffness) / std::sqrt(mass);
        // For a linear spring the fraction of normal kinetic energy stored at t is sin²(ωt).
        const double fraction = support.remaining_work / available;
        end_age = std::asin(std::sqrt(fraction)) / frequency;
    } else {
        const double frequency = std::sqrt(stiffness / mass);
        if (!(frequency > 0 && std::isfinite(frequency) && std::isfinite(closing / frequency))) return false;
        end_age = (1.57079632679489661923 / frequency) * (1 + material.restitution);
    }
    if (!(end_age > 0 && std::isfinite(end_age))) return false;

    const auto arm = [&](const Body& body) {
        return (point.x - body.state[X]) * hit.normal.y - (point.y - body.state[Y]) * hit.normal.x;
    };
    const double elastic_peak_force = std::sqrt(stiffness) * std::sqrt(mass) * closing;
    if (!(elastic_peak_force > 0) || !std::isfinite(elastic_peak_force)) return false;
    // Setting yield at the elastic peak gives a linear spring up to release.
    campbell_contacts_.push_back({pair, {a.id, b.id}, hit,
        CampbellContact(mass, closing, elastic_peak_force, stiffness, stiffness),
        mass, closing, relative, {arm(a), arm(b)}, 0, std::nullopt, std::nullopt});
    auto& contact = campbell_contacts_.back();
    contact.pole_compression = ActiveCampbell::PoleCompression{
        first ? 0U : 1U, end_age, stiffness, material, fractures, response, shared, hitch_response};
    contact.articulated = linked.has_value();
    return true;
}

std::optional<std::size_t> PhysicsWorld::pole_compression_joint(const ActiveCampbell& contact) const {
    if (!contact.pole_compression || !contact.pole_compression->hitch_response) return std::nullopt;
    return bodies_[contact.pole_compression->side == 0 ? contact.pair.second : contact.pair.first].articulation;
}

std::optional<PinJoint> PhysicsWorld::pole_compression_pin(std::size_t body, std::size_t local_body, std::size_t local_mate) const {
    const auto link = bodies_[body].articulation;
    if (!link) return std::nullopt;
    auto pin = hitch(articulations_[*link]);
    const bool first = pin.first == body;
    pin.first = first ? local_body : local_mate;
    pin.second = first ? local_mate : local_body;
    return pin;
}

bool PhysicsWorld::start_shared_pole_compression() {
    const auto eligible = [](const Body& body) {
        return body.has_anchored_spatial_pole() && body.support && body.support->group_release && body.support->compression_stiffness > 0;
    };
    using Index = std::optional<std::size_t>;
    std::vector<Index> incoming(group_.size());
    for (std::size_t i = 0; i < group_.size(); ++i) {
        const auto& hit = group_[i];
        if (hit.settling || !hit.geometry.normal_z) continue;
        const auto [a, b] = candidates_[hit.candidate].pair;
        if (eligible(bodies_[a])) incoming[i] = a;
        else if (eligible(bodies_[b])) incoming[i] = b;
    }
    if (std::none_of(incoming.begin(), incoming.end(), [](const auto& pole) { return pole.has_value(); })) return false;

    // Spring rows sharing a vehicle, hitch or support enter or fall back as one component.
    std::vector<std::size_t> parent(bodies_.size()), degree(bodies_.size());
    std::iota(parent.begin(), parent.end(), 0);
    const auto root = [&](std::size_t index) {
        while (index != parent[index]) {
            parent[index] = parent[parent[index]];
            index = parent[index];
        }
        return index;
    };
    const auto link = [&](Pair pair) { parent[root(pair.second)] = root(pair.first); };
    for (const auto& articulation : articulations_) link(articulation.pair);
    const auto count = campbell_contacts_.size();
    std::vector<Index> loading(count);
    const auto vehicle = [&](Pair pair, std::size_t pole) {
        const auto index = pair.first == pole ? pair.second : pair.first;
        const auto hitch = bodies_[index].articulation;
        return hitch ? articulations_[*hitch].pair.first : index;
    };
    for (std::size_t i = 0; i < count; ++i) {
        const auto& contact = campbell_contacts_[i];
        if (!contact.pole_compression || !contact.pole_compression->shared || !contact.pole_compression->spatial_response) continue;
        const auto pole = contact.pole_compression->side == 0 ? contact.pair.first : contact.pair.second;
        if (!eligible(bodies_[pole])) continue;
        loading[i] = pole;
        link(contact.pair);
        ++degree[vehicle(contact.pair, pole)];
    }
    for (std::size_t i = 0; i < group_.size(); ++i) if (incoming[i]) {
        const auto pair = candidates_[group_[i].candidate].pair;
        link(pair);
        ++degree[vehicle(pair, *incoming[i])];
    }

    struct Component {
        std::vector<std::size_t> incoming, loading;
        bool blocked = false, dependent = false;
    };
    std::map<std::size_t, Component> components;
    for (std::size_t i = 0; i < group_.size(); ++i) if (incoming[i]) {
        const auto pair = candidates_[group_[i].candidate].pair;
        auto& component = components[root(*incoming[i])];
        component.incoming.push_back(i);
        component.dependent |= degree[vehicle(pair, *incoming[i])] > 1;
    }
    const auto block = [&](std::size_t index) {
        const auto found = components.find(root(index));
        if (found != components.end()) found->second.blocked = true;
    };
    for (std::size_t i = 0; i < group_.size(); ++i) if (!incoming[i]) {
        const auto [a, b] = candidates_[group_[i].candidate].pair;
        block(a);
        block(b);
    }
    for (std::size_t i = 0; i < count; ++i) {
        const auto& contact = campbell_contacts_[i];
        if (loading[i]) {
            const auto found = components.find(root(*loading[i]));
            if (found == components.end()) continue;
            found->second.loading.push_back(i);
            found->second.dependent |= contact.coupled.has_value() || degree[vehicle(contact.pair, *loading[i])] > 1;
        } else {
            block(contact.pair.first);
            block(contact.pair.second);
            if (contact.rail) for (const auto& section : contact.rail->followers) block(section.index);
        }
    }

    std::vector<bool> started(group_.size());
    for (auto& [_, component] : components) {
        if (component.blocked) continue;
        const auto before = campbell_contacts_.size();
        const bool accepted = std::all_of(component.incoming.begin(), component.incoming.end(), [&](std::size_t i) {
            const auto& hit = group_[i];
            const auto pair = candidates_[hit.candidate].pair;
            const auto& a = bodies_[pair.first].state;
            const auto& b = bodies_[pair.second].state;
            return start_breakaway_compression(pair, hit.geometry, std::hypot(a[VX] - b[VX], a[VY] - b[VY]), material_for(pair), true);
        });
        if (!accepted) {
            campbell_contacts_.erase(campbell_contacts_.begin() + before, campbell_contacts_.end());
            continue;
        }
        for (std::size_t i = before; i < campbell_contacts_.size(); ++i) component.loading.push_back(i);
        for (const auto i : component.loading) {
            auto& contact = campbell_contacts_[i];
            if (const auto link = pole_compression_joint(contact)) articulations_[*link].guided = false;
            if (component.dependent && !contact.coupled) {
                const auto phase = contact.sample(contact.age);
                auto& state = contact.coupled.emplace();
                state.compression = phase.compression;
                state.peak = contact.sample(std::min(contact.age, contact.pulse.peak_time())).compression;
                const double rebound = contact.pole_compression->material.restitution;
                state.residual = state.peak * (1 - rebound * rebound);
                state.impulse = contact.mass * (contact.closing - phase.closing);
                state.work = contact.normal_work(contact.age);
                state.spatial_impulse = spatial::scale({contact.hit.normal.x, contact.hit.normal.y, *contact.hit.normal_z}, state.impulse);
                contact.spatial_dynamics = true;
            }
        }
        for (const auto i : component.incoming) started[i] = true;
    }
    if (std::none_of(started.begin(), started.end(), [](bool value) { return value; })) return false;
    std::size_t other = 0;
    involved_.assign(bodies_.size(), 0);
    for (std::size_t i = 0; i < group_.size(); ++i) {
        if (started[i]) continue;
        const auto [a, b] = candidates_[group_[i].candidate].pair;
        involved_[a] = involved_[b] = 1;
        group_[other++] = group_[i];
    }
    group_.resize(other);
    return true;
}

std::map<std::size_t, std::vector<std::size_t>> PhysicsWorld::shared_pole_contacts() const {
    std::map<std::size_t, std::vector<std::size_t>> result;
    for (std::size_t i = 0; i < campbell_contacts_.size(); ++i) {
        const auto& contact = campbell_contacts_[i];
        if (!contact.pole_compression || !contact.pole_compression->shared || contact.coupled) continue;
        const auto pole = contact.pole_compression->side == 0 ? contact.pair.first : contact.pair.second;
        if (bodies_[pole].has_anchored_spatial_pole()) result[pole].push_back(i);
    }
    return result;
}

double PhysicsWorld::next_shared_pole_release(double horizon) const {
    double release = std::numeric_limits<double>::infinity();
    for (const auto& [pole, indices] : shared_pole_contacts()) {
        const double budget = bodies_[pole].support->remaining_work;
        double curvature_bound = 0;
        for (const auto index : indices) {
            const auto& contact = campbell_contacts_[index];
            curvature_bound += contact.pole_compression->stiffness * contact.closing * contact.closing;
        }
        const auto bound = [&](double lower, double upper) {
            double work = 0;
            for (const auto index : indices) {
                const auto& contact = campbell_contacts_[index];
                // Before the turning point normal work rises, then unloading returns part of it.
                const double age = std::clamp(contact.pulse.peak_time(), contact.age + lower, contact.age + upper);
                work += contact.normal_work(age);
            }
            return work;
        };
        const auto first_crossing = [&](const auto& find, double lower, double upper, double before, double after) -> double {
            if (before >= budget) return lower;
            const double span = upper - lower;
            // The curvature bound also rejects intervals where one spring unloads as another loads.
            if (after < budget && std::max(before, after) + (0.125 * curvature_bound * span) * span <= budget * (1 + 1e-12)) {
                return std::numeric_limits<double>::infinity();
            }
            if (bound(lower, upper) < budget) return std::numeric_limits<double>::infinity();
            if (span < 1e-10) return after >= budget ? upper : std::numeric_limits<double>::infinity();
            const double middle = lower + (upper - lower) / 2;
            const double work = bound(middle, middle);
            const double earlier = find(find, lower, middle, before, work);
            return std::isfinite(earlier) ? earlier : find(find, middle, upper, work, after);
        };
        const double upper = std::min(horizon, release);
        if (upper > 0) release = std::min(release, first_crossing(first_crossing, 0, upper, bound(0, 0), bound(upper, upper)));
    }
    return release;
}

void PhysicsWorld::advance_spatial_pole_compression(const ActiveCampbell& contact, double drift, double impulse) {
    const auto& compression = *contact.pole_compression;
    const auto vehicle = compression.side == 0 ? contact.pair.second : contact.pair.first;
    const auto apply = [&](std::size_t index, const ContactBody& response) {
        auto& body = bodies_[index];
        auto& s = body.state;
        s[X] += response.velocity.x * drift;
        s[Y] += response.velocity.y * drift;
        s[Yaw] += response.yaw_rate * drift;
        if (body.elevation_gradient) {
            s[Z] += drift * (body.elevation_gradient->x * response.velocity.x + body.elevation_gradient->y * response.velocity.y +
                body.elevation_yaw_arm * response.yaw_rate);
        }
        const bool sprung = body.has_profiled_sprung_chassis();
        if (sprung) {
            auto& v = *body.vehicle;
            v.heave.displacement += response.vertical_velocity * drift;
            v.pitch += response.pitch_rate * drift;
            v.roll += response.roll_rate * drift;
        }
        if (body.has_spatial_pitch()) {
            body.vertical_hitch->state.heave += response.vertical_velocity * drift;
            body.vertical_hitch->state.pitch += response.roll_rate * drift;
        }
        if (body.trailer_roll) body.trailer_roll->project_angle(response.roll_rate * drift);
        if (body.trailer_road_pitch && body.trailer_road_pitch->inverse_inertia) {
            s[Z] += response.vertical_velocity * drift;
            body.trailer_road_pitch->angle += response.pitch_rate * drift;
        }
        if (impulse == 0) return;
        auto result = campbell_contact_body(index);
        result.velocity.x += response.velocity.x * impulse;
        result.velocity.y += response.velocity.y * impulse;
        result.yaw_rate += response.yaw_rate * impulse;
        result.vertical_velocity += response.vertical_velocity * impulse;
        result.pitch_rate += response.pitch_rate * impulse;
        if (!body.trailer_roll || !body.trailer_roll->grounded()) result.roll_rate += response.roll_rate * impulse;
        if (sprung) apply_sprung_chassis_contact(body, result);
        else body.apply(result);
    };
    apply(vehicle, *compression.spatial_response);
    if (const auto link = pole_compression_joint(contact)) {
        const auto [front, rear] = articulations_[*link].pair;
        apply(vehicle == front ? rear : front, *compression.hitch_response);
    }
}

void PhysicsWorld::restore_spatial_pole_clearance(const ActiveCampbell& contact) {
    const auto [first, second] = contact.pair;
    const auto& a = bodies_[first];
    const auto& b = bodies_[second];
    SweepResult overlap{};
    const auto penetrates = [&] {
        return overlap_spatial_boxes(a.spatial_box(), b.spatial_box(), overlap) && overlap.depth > 1e-7;
    };
    if (!penetrates()) return;

    // Use only the required displacement along the loading Jacobian. The suspension
    // and motion across the curved housing may have already relieved part of the overlap.
    double low = 0, high = contact.mass * contact.sample(contact.age).compression;
    double applied = high;
    advance_spatial_pole_compression(contact, applied, 0);
    if (penetrates()) {
        project_spatial_overlap(contact.pair, overlap);
        return;
    }
    for (int i = 0; i < 22; ++i) {
        const double trial = (low + high) / 2;
        advance_spatial_pole_compression(contact, trial - applied, 0);
        applied = trial;
        if (penetrates()) low = trial;
        else high = trial;
    }
    advance_spatial_pole_compression(contact, high - applied, 0);
}

bool PhysicsWorld::retains_spatial_pole_piece(const ActiveCampbell& contact) const {
    const auto [first, second] = contact.pair;
    auto a = bodies_[first].spatial_box(), b = bodies_[second].spatial_box();
    auto& pole = contact.pole_compression->side == 0 ? a : b;
    if (const auto piece = contact.hit.fixed_piece) {
        if (!pole.crush_pieces || *piece >= pole.crush_pieces->size()) return false;
        pole.front_hull = &(*pole.crush_pieces)[*piece].hull;
        pole.crush_pieces = nullptr;
    }
    SweepResult overlap{};
    return overlap_spatial_boxes(a, b, overlap, 0.0002);
}

void PhysicsWorld::finish_coupled_poles(const std::vector<ActiveCampbell*>& contacts, double offset, double remaining) {
    std::map<std::size_t, std::vector<ActiveCampbell*>> by_support;
    std::vector<std::size_t> vehicles;
    for (auto* contact : contacts) {
        const auto [pole, vehicle] = contact->pole_and_vehicle();
        by_support[pole].push_back(contact);
        vehicles.push_back(vehicle);
        if (const auto link = pole_compression_joint(*contact)) {
            const auto [front, rear] = articulations_[*link].pair;
            vehicles.push_back(front);
            vehicles.push_back(rear);
        }
    }
    std::sort(vehicles.begin(), vehicles.end());
    vehicles.erase(std::unique(vehicles.begin(), vehicles.end()), vehicles.end());
    const auto drift = [&](double time) {
        for (const auto i : vehicles) {
            auto& body = bodies_[i];
            auto& s = body.state;
            s[X] += time * s[VX];
            s[Y] += time * s[VY];
            s[Z] += time * s[VZ];
            s[Yaw] += time * s[YawRate];
            if (body.has_profiled_sprung_chassis()) {
                auto& spring = *body.vehicle;
                spring.heave.displacement += time * spring.heave.rate;
                spring.pitch += time * spring.pitch_rate;
                spring.roll += time * spring.roll_rate;
            }
            if (body.vertical_hitch) {
                auto& hitch = body.vertical_hitch->state;
                hitch.heave += time * hitch.heave_rate;
                hitch.pitch += time * hitch.pitch_rate;
            }
            if (body.trailer_roll) body.trailer_roll->project_angle(time * body.trailer_roll->rate);
            if (body.trailer_road_pitch) body.trailer_road_pitch->angle += time * body.trailer_road_pitch->rate;
        }
    };

    // move() has already drifted the vehicles to the end of the substep.
    drift(-remaining);
    std::vector<const ActiveCampbell*> releasing;
    for (auto it = by_support.begin(); it != by_support.end();) {
        const auto& rows = it->second;
        if (std::all_of(rows.begin(), rows.end(), [&](const auto* contact) { return retains_spatial_pole_piece(*contact); })) {
            releasing.insert(releasing.end(), rows.begin(), rows.end());
            ++it;
        } else {
            for (auto* contact : rows) finish_campbell(*contact, offset, true);
            it = by_support.erase(it);
        }
    }

    std::map<std::size_t, std::size_t> first_support;
    std::set<std::size_t> coupled_supports;
    const auto track_support = [&](const ActiveCampbell& contact) {
        const auto [pole, vehicle] = contact.pole_and_vehicle();
        const auto joint = pole_compression_joint(contact);
        const auto rig = joint ? articulations_[*joint].pair.first : vehicle;
        const auto [it, inserted] = first_support.try_emplace(rig, pole);
        if (!inserted && it->second != pole) {
            coupled_supports.insert(it->second);
            coupled_supports.insert(pole);
        }
    };
    for (const auto* contact : releasing) track_support(*contact);
    for (const auto& contact : campbell_contacts_) {
        if (contact.pole_compression && contact.coupled && !contact.coupled->released) track_support(contact);
    }

    for (const auto& [index, rows] : by_support) {
        if (coupled_supports.count(index)) continue;
        for (int pass = 0; pass < 12; ++pass) {
            bool overlap = false;
            for (const auto* contact : rows) {
                const auto [a, b] = contact->pair;
                SweepResult hit{};
                if (overlap_spatial_boxes(bodies_[a].spatial_box(), bodies_[b].spatial_box(), hit) && hit.depth > 0.0005) {
                    project_spatial_overlap(contact->pair, hit);
                    overlap = true;
                }
            }
            if (!overlap) break;
        }
    }
    if (!releasing.empty()) {
        std::stable_sort(releasing.begin(), releasing.end(), [&](const auto* left, const auto* right) {
            return bodies_[left->pole_and_vehicle().first].id < bodies_[right->pole_and_vehicle().first].id;
        });
        release_spatial_poles(releasing, offset);
    }

    for (const auto& [index, rows] : by_support) {
        auto& pole = bodies_[index];
        const auto before = accounting_ ? measure(pole) : Balance{};
        if (coupled_supports.count(index)) {
            // Clear the just-freed geometry without moving the vehicle through another
            // spring's compression. The recoil was evaluated at the anchored witnesses.
            for (int pass = 0; pass < 12; ++pass) {
                bool shifted = false;
                for (const auto* contact : rows) {
                    const auto [a, b] = contact->pair;
                    auto first = bodies_[a].spatial_box(), second = bodies_[b].spatial_box();
                    (a == index ? first : second).fixed_pose = true;
                    SweepResult hit{};
                    if (!overlap_spatial_boxes(first, second, hit, 0, contact->hit.fixed_piece) || hit.depth <= 1e-8) continue;
                    const auto& clamps = pole.pole->slipbase_clamp_history();
                    if (clamps && clamps->engaged()) {
                        project_spatial_overlap({a, b}, hit, contact->hit.fixed_piece);
                    } else {
                        const Vector normal{hit.normal.x, hit.normal.y, hit.normal_z.value_or(0)};
                        // Leave a narrow gap for the rigid resweep after fracture.
                        pole.pole->translate_supported(spatial::scale(normal, (a == index ? -1 : 1) * (hit.depth + 2e-6)), true);
                    }
                    shifted = true;
                }
                if (!shifted) break;
            }
        }
        if (remaining > 0) pole.pole->advance(remaining, clock_origin_ + time_ + offset);
        pole.sync_pole();
        if (accounting_) exchange(1, before, measure(pole));
    }
    drift(remaining);
    rebuild_after_move_ = true;
}

void PhysicsWorld::finish_shared_poles(double offset) {
    const auto supports = shared_pole_contacts();
    if (supports.empty()) return;
    std::vector<bool> released(campbell_contacts_.size());
    bool changed = false;
    for (const auto& [index, rows] : supports) {
        const auto& pole = bodies_[index];
        double total = 0;
        for (const auto row : rows) {
            const auto& contact = campbell_contacts_[row];
            total += contact.normal_work(contact.age);
        }
        const double budget = pole.support->remaining_work;
        if (!(total > 0) || total < budget * (1 - 1e-12)) continue;

        std::vector<const ActiveCampbell*> contacts;
        contacts.reserve(rows.size());
        for (const auto row : rows) {
            restore_spatial_pole_clearance(campbell_contacts_[row]);
            contacts.push_back(&campbell_contacts_[row]);
            released[row] = true;
        }
        release_spatial_poles(contacts, offset);
        changed = true;
    }
    if (changed) {
        std::size_t next = 0;
        for (std::size_t i = 0; i < campbell_contacts_.size(); ++i) {
            if (released[i]) continue;
            if (next != i) campbell_contacts_[next] = std::move(campbell_contacts_[i]);
            ++next;
        }
        campbell_contacts_.erase(campbell_contacts_.begin() + next, campbell_contacts_.end());
        rebuild_after_move_ = true;
    }
}

void PhysicsWorld::release_spatial_poles(const std::vector<const ActiveCampbell*>& contacts, double offset) {
    struct Release {
        double budget = 0, unassigned = 0, stored = 0;
        std::size_t contacts = 0;
    };
    std::map<std::size_t, Release> supports;
    std::vector<ContactBody> bodies;
    std::vector<std::size_t> indices;
    std::vector<GroupContact> constraints;
    std::vector<std::optional<std::size_t>> rigid_rows;
    std::vector<PinJoint> pins;
    std::vector<std::size_t> joints;
    const auto add_body = [&](std::size_t body) {
        const auto found = std::find(indices.begin(), indices.end(), body);
        if (found != indices.end()) return static_cast<std::size_t>(found - indices.begin());
        const auto local = bodies.size();
        bodies.push_back(campbell_contact_body(body));
        indices.push_back(body);
        return local;
    };
    const auto stored_work = [](const ActiveCampbell& contact) {
        return contact.coupled ? std::max(0.0, contact.coupled->work) : contact.normal_work(contact.age);
    };
    for (const auto* contact : contacts) {
        const auto index = contact->pole_and_vehicle().first;
        auto [it, inserted] = supports.try_emplace(index);
        auto& release = it->second;
        if (inserted) {
            auto& pole = bodies_[index];
            release.budget = release.unassigned = pole.support->remaining_work;
            activate_breakaway(pole, clock_origin_ + time_ + offset);
            if (!pole.support->released_contact) add_body(index);
        }
        release.stored += stored_work(*contact);
        ++release.contacts;
    }
    for (const auto* contact : contacts) {
        const auto& compression = *contact->pole_compression;
        const auto [index, vehicle] = contact->pole_and_vehicle();
        if (bodies_[index].support->released_contact) {
            rigid_rows.emplace_back();
            continue;
        }
        rigid_rows.emplace_back(constraints.size());
        const auto local_pole = add_body(index), local = add_body(vehicle);
        if (const auto joint = pole_compression_joint(*contact); joint && std::find(joints.begin(), joints.end(), *joint) == joints.end()) {
            const auto [a, b] = articulations_[*joint].pair;
            const auto mate = vehicle == a ? b : a;
            const auto local_mate = add_body(mate);
            pins.push_back(*pole_compression_pin(vehicle, local, local_mate));
            joints.push_back(*joint);
        }
        const auto& hit = contact->hit;
        auto& result = constraints.emplace_back(GroupContact{compression.side == 0 ? local_pole : local,
            compression.side == 0 ? local : local_pole, {hit.x, hit.y}, hit.normal, compression.material.restitution, compression.material.friction});
        result.height = hit.z;
        result.normal_z = hit.normal_z;
        if (compression.side == 0) result.first_pole = &*bodies_[index].pole;
        else result.second_pole = &*bodies_[index].pole;
    }
    std::vector<double> stops(pins.size());
    if (!constraints.empty()) solve_contact_group(bodies.data(), constraints.data(), constraints.size(),
        contacts.size() > 1 || !pins.empty() ? 4 * group_iterations : group_iterations, pins.data(), pins.size(), stops.data());
    for (std::size_t i = 0; i < joints.size(); ++i) articulations_[joints[i]].stop_impulse += stops[i];
    for (std::size_t i = 0; i < bodies.size(); ++i) {
        auto& body = bodies_[indices[i]];
        if (supports.count(indices[i])) body.sync_pole();
        else if (body.has_profiled_sprung_chassis()) apply_sprung_chassis_contact(body, bodies[i]);
        else body.apply(bodies[i]);
    }
    for (std::size_t i = 0; i < contacts.size(); ++i) {
        const auto& contact = *contacts[i];
        const auto [pole, vehicle] = contact.pole_and_vehicle();
        auto& release = supports.at(pole);
        const double work = --release.contacts == 0 ? release.unassigned :
            std::min(release.unassigned, release.budget * (stored_work(contact) / release.stored));
        release.unassigned -= work;
        const double preload = contact.coupled ? contact.coupled->impulse : contact.mass * (contact.closing - contact.sample(contact.age).closing);
        if (rigid_rows[i]) {
            const auto& impulse = constraints[*rigid_rows[i]];
            record(contact.pair, contact.hit, preload + impulse.normal_impulse, impulse.tangent_impulse, contact.closing,
                work + impulse.dissipated_energy, contact.relative, work, 0, std::nullopt, BreakawayTiming{offset, contact.age});
            continue;
        }
        const auto& compression = *contact.pole_compression;
        const auto& point = contact.hit;
        const auto& support = *bodies_[pole].support;
        const Vector outward = spatial::scale({point.normal.x, point.normal.y, *point.normal_z}, compression.side == 0 ? 1 : -1);
        const auto velocity = spatial_contact_velocity(campbell_contact_body(vehicle), {point.x, point.y}, point.z);
        const auto pole_velocity = bodies_[pole].pole->velocity_at({point.x, point.y, point.z});
        const double closing = std::max(0.0, dot(spatial::sub(pole_velocity, velocity), outward));
        begin_released_pole_contact(contact.pair, compression.side, point, contact.relative, compression.material,
            *support.released_contact, clock_origin_ + time_ + offset, closing);
        auto& released = released_pole_contacts_.back();
        if (support.group_release) released.pole_piece = point.fixed_piece;
        released.integrate_release_remainder = support.group_release || contact.articulated;
        record(contact.pair, point, preload, 0, contact.closing, work, contact.relative, work, 0, std::nullopt,
            BreakawayTiming{offset, contact.age});
    }
    rebuild_after_move_ = true;
}

void PhysicsWorld::finish_breakaway_compression(const ActiveCampbell& contact, const SweepResult& hit, double offset) {
    const auto pair = contact.pair;
    auto& a = bodies_[pair.first];
    auto& b = bodies_[pair.second];
    const auto& compression = *contact.pole_compression;
    auto& pole = compression.side == 0 ? a : b;
    const double work = pole.support->remaining_work;
    if (compression.spatial_response) {
        release_spatial_poles({&contact}, offset);
        return;
    }
    const auto remaining = contact.pulse.at(contact.age);
    const double preload = contact.mass * (contact.closing - remaining.closing);
    activate_breakaway(pole, clock_origin_ + time_ + offset);
    const auto result = pole.pole ? solve_pole_contact(pair, a.contact(), b.contact(), hit, compression.material) :
        solve_contact_impulse(a.contact(), b.contact(), {hit.x, hit.y}, hit.normal, compression.material.restitution, compression.material.friction);
    a.apply(result.first);
    b.apply(result.second);
    record(pair, hit, preload + result.normal_impulse, result.tangent_impulse, contact.closing, work + result.dissipated_energy,
        contact.relative, work, 0, std::nullopt, BreakawayTiming{offset, contact.age});
    rebuild_after_move_ = true;
}

void PhysicsWorld::begin_released_pole_contact(Pair pair, std::size_t pole_side, const SweepResult& hit, double relative,
    Material material, const ReleasedPoleContactSpec& spec, double start_time, double closing) {
    released_pole_contacts_.push_back({pair, {bodies_[pair.first].id, bodies_[pair.second].id}, hit, spec, material, pole_side,
        {start_time, 0, 0, {hit.x, hit.y, hit.z}}, closing, relative});
    if (spec.crush) released_pole_contacts_.back().state.crush.emplace();
}

bool PhysicsWorld::start_subsequent_pole_contact(Pair pair, const SweepResult& hit, Material material) {
    const bool pole_first = bodies_[pair.first].has_spatial_pole();
    if (pole_first == bodies_[pair.second].has_spatial_pole()) return false;
    const auto pole_index = pole_first ? pair.first : pair.second;
    const auto vehicle_index = pole_first ? pair.second : pair.first;
    const auto& pole = bodies_[pole_index];
    const auto& vehicle = bodies_[vehicle_index];
    if (!pole.support || !pole.support->released_contact || !pole.support->released_contact->subsequent_impacts ||
        vehicle.state[Static] || (!vehicle.articulation && (vehicle.effect_kind < 0 || vehicle.effect_kind > 4)) ||
        vehicle.ragdoll || vehicle.pole || vehicle.guardrail_roll || vehicle.released_wheel) return false;
    if (released_pole_contact(pole_index)) return false;

    const auto normal = spatial::scale({hit.normal.x, hit.normal.y, *hit.normal_z}, pole_first ? 1 : -1);
    const auto vehicle_speed = spatial_contact_velocity(campbell_contact_body(vehicle_index), {hit.x, hit.y}, hit.z);
    const auto pole_speed = pole.pole->velocity_at({hit.x, hit.y, hit.z});
    const auto relative = spatial::sub(pole_speed, vehicle_speed);
    const double closing = dot(relative, normal);
    if (!(closing >= resting_speed)) return false;
    begin_released_pole_contact(pair, pole_first ? 0 : 1, hit, spatial::norm(relative), material, *pole.support->released_contact,
        clock_origin_ + time_ + elapsed_, closing);
    released_pole_contacts_.back().state.subsequent_impact = true;
    return true;
}

std::optional<ReleasedPoleContactState> PhysicsWorld::released_pole_contact(std::size_t index) const {
    std::optional<ReleasedPoleContactState> result;
    double strongest = 0;
    for (const auto& active : released_pole_contacts_) {
        if ((active.pole_side == 0 ? active.pair.first : active.pair.second) != index) continue;
        const auto& state = active.state;
        const double force = spatial::norm(state.normal_force_on_pole);
        if (!result) {
            result = state;
            strongest = force;
            continue;
        }
        ++result->active_patches;
        if (force > strongest) {
            result->point = state.point;
            strongest = force;
        }
        result->start_time_s = std::min(result->start_time_s, state.start_time_s);
        result->last_load_time_s = std::max(result->last_load_time_s, state.last_load_time_s);
        result->compression = std::max(result->compression, state.compression);
        result->peak_compression = std::max(result->peak_compression, state.peak_compression);
        result->normal_force_on_pole = spatial::add(result->normal_force_on_pole, state.normal_force_on_pole);
        result->normal_impulse_on_pole = spatial::add(result->normal_impulse_on_pole, state.normal_impulse_on_pole);
        if (state.crush) {
            if (!result->crush) result->crush.emplace();
            auto& sum = *result->crush;
            sum.elastic_compression = std::max(sum.elastic_compression, state.crush->elastic_compression);
            sum.plastic_work += state.crush->plastic_work;
            sum.bottoming_impulse += state.crush->bottoming_impulse;
            for (std::size_t side : {0U, 1U}) sum.permanent_shortening[side] += state.crush->permanent_shortening[side];
        }
    }
    return result;
}

void PhysicsWorld::advance_released_pole_contacts(double dt, std::optional<std::size_t> first_new) {
    if (!(dt > 0)) return;
    const double offset = elapsed_ + dt;
    const double now = clock_origin_ + time_ + offset;
    struct Patch {
        std::size_t index;
        SweepResult hit;
        double alignment = 0, maximum_end_shortening = 0;
        bool front = true;
        // Height bands the contacting pole piece has reached, with how far behind the uncrushed end it is there.
        std::vector<std::pair<std::size_t, double>> bands{};
    };
    std::vector<Patch> patches;
    std::vector<GroupContact> constraints;
    std::vector<std::size_t> indices, joints;
    std::vector<ContactBody> bodies;
    std::vector<PinJoint> pins;
    std::vector<bool> ended(released_pole_contacts_.size());
    const auto add_body = [&](std::size_t index) {
        const auto found = std::find(indices.begin(), indices.end(), index);
        if (found != indices.end()) return static_cast<std::size_t>(found - indices.begin());
        indices.push_back(index);
        bodies.push_back(campbell_contact_body(index));
        return indices.size() - 1;
    };
    const auto finish = [&](std::size_t index, bool interrupted = false) {
        auto& active = released_pole_contacts_[index];
        const auto& state = active.state;
        const double impulse = spatial::norm(state.normal_impulse_on_pole);
        if (impulse > 0) {
            const auto direction = spatial::scale(state.normal_impulse_on_pole, (active.pole_side == 0 ? -1 : 1) / impulse);
            active.hit.normal = {direction[0], direction[1]};
            active.hit.normal_z = direction[2];
            record(active.pair, active.hit, impulse, active.tangent_impulse, active.closing,
                active.dissipated, active.relative, 0, 0, std::nullopt,
                BreakawayTiming{offset, now - state.start_time_s, state.peak_compression, interrupted, state.last_load_time_s,
                    state.crush ? state.crush->permanent_shortening : std::array<double, 2>{},
                    active.plastic_normal_depth[0] + active.plastic_normal_depth[1], state.subsequent_impact});
        }
        rebuild_after_move_ = true;
        ended[index] = true;
    };

    for (std::size_t i = first_new.value_or(0); i < released_pole_contacts_.size(); ++i) {
        auto& active = released_pole_contacts_[i];
        const auto& state = active.state;
        const double span = first_new ? std::min(dt, now - state.start_time_s) : dt;
        if (first_new && (!active.integrate_release_remainder || span <= 1e-12)) continue;
        const auto [first, second] = active.pair;
        auto& a = bodies_[first];
        auto& b = bodies_[second];
        auto& pole = active.pole_side == 0 ? a : b;
        auto& vehicle = active.pole_side == 0 ? b : a;
        const auto vehicle_index = active.pole_side == 0 ? second : first;
        if (!pole.has_spatial_pole() || vehicle.state[Static] || vehicle.ragdoll) {
            finish(i, true);
            continue;
        }
        auto first_shape = a.spatial_box(), second_shape = b.spatial_box();
        // Identify each former anchored patch on the moving pole, even when two on the
        // same pair share the same rigid body. The pose is sampled at this instant.
        if (active.pole_piece) (active.pole_side == 0 ? first_shape : second_shape).fixed_pose = true;
        SweepResult hit;
        if (!overlap_spatial_boxes(first_shape, second_shape, hit, 0.0002, active.pole_piece) || !hit.normal_z) {
            finish(i);
            continue;
        }

        const auto local_first = add_body(first), local_second = add_body(second);
        if (const auto joint = vehicle.articulation; joint && std::find(joints.begin(), joints.end(), *joint) == joints.end()) {
            const auto [tractor, trailer] = articulations_[*joint].pair;
            const auto mate = add_body(vehicle_index == tractor ? trailer : tractor);
            const auto local_vehicle = active.pole_side == 0 ? local_second : local_first;
            pins.push_back(*pole_compression_pin(vehicle_index, local_vehicle, mate));
            joints.push_back(*joint);
        }
        auto& face = constraints.emplace_back(GroupContact{local_first, local_second, {hit.x, hit.y}, hit.normal, 0, active.material.friction});
        auto& patch = patches.emplace_back(Patch{i, hit});
        face.persistent = hit.depth > 0;
        face.height = hit.z;
        face.normal_z = hit.normal_z;
        (active.pole_side == 0 ? face.first_pole : face.second_pole) = &*pole.pole;
        const auto& spec = active.spec;
        face.normal_compliance = NormalContactCompliance{spec.stiffness, spec.damping, std::max(0.0, hit.depth),
            spec.compression_limit, span};
        if (spec.crush && (!vehicle.has_profiled_sprung_chassis() || vehicle.guardrail_vehicle_geometry->chassis_front_planform)) {
            const auto& shape = active.pole_side == 0 ? second_shape : first_shape;
            const double pitch = shape.sprung_chassis ? shape.sprung_chassis->pitch : 0;
            const auto forward = sprung_chassis_axes(shape.body.yaw, pitch, 0)[0];
            const Vector normal{hit.normal.x, hit.normal.y, *hit.normal_z};
            const double orientation = active.pole_side == 0 ? -1 : 1;
            const double facing = dot(forward, normal) * orientation;
            patch.alignment = std::abs(facing);
            patch.front = facing >= 0;
            if (patch.alignment >= 0.8) {
                const double half_length = vehicle.state[Length] / 2;
                patch.maximum_end_shortening = half_length - std::min(0.005, 0.01 * half_length);
                const auto side = patch.front ? 0 : 1;
                double prior_shortening = patch.front ? vehicle.crush.front : vehicle.crush.rear;
                const double permanent_depth = active.plastic_normal_depth[side];
                if (spec.crush->height_banded && vehicle.curved_front && !vehicle.curved_front->bands.empty()) {
                    // One contact keeps one permanent depth. The bands only decide which faces it pushes back.
                    const auto& bands = vehicle.curved_front->bands;
                    const auto& pole_shape = active.pole_side == 0 ? first_shape : second_shape;
                    const double half_width = shape.body.width / 2, end = shape.body.length / 2;
                    const double applied = patch.front ? vehicle.crush.front : vehicle.crush.rear;
                    // A band is reached when the contacting piece, taken only within that band's height, has passed
                    // its current face. Rounding can leave none past a face at first touch; the nearest one then counts.
                    std::vector<double> gaps(bands.size(), std::numeric_limits<double>::infinity());
                    std::vector<double> reach(bands.size());
                    for (std::size_t band = 0; band < bands.size(); ++band) {
                        const double recession = band_recession(bands, band, vehicle.crush, patch.front,
                            vehicle.state[Width], vehicle.state[Height]);
                        for (const auto& piece : spatial_piece_bounds(shape, pole_shape,
                            band_heights(bands, band, vehicle.state[Height]), active.pole_piece)) {
                            if (!(piece[1][0] < half_width && piece[1][1] > -half_width)) continue;
                            const double gap = (patch.front ? piece[0][0] : -piece[0][1]) - (end + applied - recession);
                            if (gap < gaps[band]) {
                                gaps[band] = gap;
                                reach[band] = recession - gap;
                            }
                        }
                    }
                    const double nearest = *std::min_element(gaps.begin(), gaps.end());
                    double foremost = std::numeric_limits<double>::infinity();
                    for (std::size_t band = 0; band < bands.size(); ++band) {
                        if (!std::isfinite(gaps[band]) || gaps[band] > std::max(0.0002, nearest)) continue;
                        patch.bands.push_back({band, reach[band]});
                        foremost = std::min(foremost, band_recession(bands, band, vehicle.crush, patch.front,
                            vehicle.state[Width], vehicle.state[Height]));
                    }
                    prior_shortening = active.face_plane[side].value_or(foremost);
                }
                face.normal_compliance->compression += permanent_depth;
                face.normal_compliance->plasticity = NormalContactCompliance::Plasticity{spec.crush->yield_force, spec.crush->loading_stiffness,
                    permanent_depth, permanent_depth + patch.alignment * std::max(0.0, patch.maximum_end_shortening - prior_shortening)};
            }
        }
    }

    std::vector<double> stops(pins.size());
    if (!constraints.empty()) solve_contact_group(bodies.data(), constraints.data(), constraints.size(),
        patches.size() > 1 || !pins.empty() ? 4 * group_iterations : group_iterations, pins.data(), pins.size(), stops.data());
    std::vector<bool> loaded(bodies.size());
    for (const auto& face : constraints) {
        if (face.normal_impulse > 0) loaded[face.first] = loaded[face.second] = true;
    }
    for (std::size_t i = 0; i < pins.size(); ++i) {
        const auto& pin = pins[i];
        if (!loaded[pin.first] && !loaded[pin.second]) continue;
        loaded[pin.first] = loaded[pin.second] = true;
        articulations_[joints[i]].stop_impulse += stops[i];
    }
    for (std::size_t i = 0; i < bodies.size(); ++i) {
        if (!loaded[i]) continue;
        auto& body = bodies_[indices[i]];
        if (body.has_spatial_pole()) body.sync_pole();
        else if (body.has_profiled_sprung_chassis()) apply_sprung_chassis_contact(body, bodies[i]);
        else body.apply(bodies[i]);
    }

    std::map<std::size_t, LongitudinalCrush> crush_updates;
    for (std::size_t i = 0; i < patches.size(); ++i) {
        const auto& patch = patches[i];
        const auto& face = constraints[i];
        const auto& hit = patch.hit;
        const auto& spring = *face.normal_compliance;
        auto& active = released_pole_contacts_[patch.index];
        auto& state = active.state;
        const Vector normal{hit.normal.x, hit.normal.y, *hit.normal_z};
        const auto on_pole = spatial::scale(normal, active.pole_side == 0 ? -face.normal_impulse : face.normal_impulse);
        state.point = {hit.x, hit.y, hit.z};
        state.compression = std::clamp(spring.compression, 0.0, active.spec.compression_limit);
        if (state.crush) {
            state.crush->elastic_compression = std::clamp(hit.depth, 0.0, active.spec.compression_limit);
            state.crush->bottoming_impulse += spring.bottoming_impulse;
        }
        state.normal_force_on_pole = spatial::scale(on_pole, 1 / spring.interval);
        if (!(face.normal_impulse > 0)) {
            if (hit.depth <= 1e-7) finish(patch.index);
            continue;
        }
        state.last_load_time_s = now;
        if (const auto& plastic = spring.plasticity; plastic && plastic->predicted_permanent_compression > plastic->permanent_compression) {
            const auto vehicle_index = active.pole_side == 0 ? active.pair.second : active.pair.first;
            const auto& vehicle = bodies_[vehicle_index];
            const auto staged = crush_updates.find(vehicle_index);
            const auto& before = staged == crush_updates.end() ? vehicle.crush : staged->second;
            const double width = vehicle.state[Width];
            double prior = patch.front ? before.front : before.rear;
            double deepest_reach = 0;
            if (!patch.bands.empty()) {
                double foremost = std::numeric_limits<double>::infinity();
                deepest_reach = -std::numeric_limits<double>::infinity();
                for (const auto& [band, reached] : patch.bands) {
                    foremost = std::min(foremost, band_recession(vehicle.curved_front->bands, band, before, patch.front,
                        width, vehicle.state[Height]));
                    deepest_reach = std::max(deepest_reach, reached);
                }
                prior = active.face_plane[patch.front ? 0 : 1].value_or(foremost);
            }
            const double change = plastic->predicted_permanent_compression - plastic->permanent_compression;
            const double requested = change / patch.alignment;
            const double shortening = std::min(requested, std::max(0.0, patch.maximum_end_shortening - prior));
            if (shortening > 0) {
                auto& crush = crush_updates.try_emplace(vehicle_index, before).first->second;
                if (patch.bands.empty()) {
                    crush.add_height_shortening(patch.front, width, std::nullopt, std::nullopt, shortening,
                        patch.maximum_end_shortening);
                } else {
                    // The permanent travel moves a plane back from the furthest-crushed face. Every reached face follows
                    // the pole's shape, staying behind that plane by as much as the pole lags at its height.
                    const double plane = prior + shortening;
                    active.face_plane[patch.front ? 0 : 1] = plane;
                    const auto& bands = vehicle.curved_front->bands;
                    for (const auto& [band, reached] : patch.bands) {
                        const double target = plane - (deepest_reach - reached);
                        const double depth = target - band_recession(bands, band, crush, patch.front, width, vehicle.state[Height]);
                        if (depth <= 0) continue;
                        crush.add_height_shortening(patch.front, width, std::nullopt,
                            band_heights(bands, band, vehicle.state[Height]), depth, patch.maximum_end_shortening);
                    }
                }
                const auto side = patch.front ? 0 : 1;
                const double fraction = shortening / requested;
                const double permanent_depth = plastic->permanent_compression + change * fraction;
                active.plastic_normal_depth[side] = permanent_depth;
                state.crush->elastic_compression = std::max(0.0, spring.predicted_compression - permanent_depth);
                state.crush->permanent_shortening[side] += shortening;
                state.crush->plastic_work += plastic->plastic_work * fraction;
                rebuild_after_move_ = true;
            }
        }
        if (spatial::norm(state.normal_impulse_on_pole) == 0) active.hit = hit;
        state.normal_impulse_on_pole = spatial::add(state.normal_impulse_on_pole, on_pole);
        active.tangent_impulse += face.tangent_impulse;
        active.dissipated += std::max(0.0, face.dissipated_energy);
        state.peak_compression = std::max({state.peak_compression, state.compression, spring.predicted_compression});
    }
    for (const auto& [vehicle, crush] : crush_updates) set_permanent_crush(vehicle, crush);
    std::size_t retained = 0;
    for (std::size_t i = 0; i < released_pole_contacts_.size(); ++i) {
        if (ended[i]) continue;
        if (retained != i) released_pole_contacts_[retained] = std::move(released_pole_contacts_[i]);
        ++retained;
    }
    released_pole_contacts_.erase(released_pole_contacts_.begin() + retained, released_pole_contacts_.end());
}

std::array<double, 2> PhysicsWorld::finish_anchored_pole_friction(const ActiveCampbell& contact, const SweepResult& hit,
    double normal_impulse) {
    const double friction = contact.pole_compression->material.friction;
    if (!(friction > 0 && normal_impulse > 0)) return {};
    auto& a = bodies_[contact.pair.first];
    auto& b = bodies_[contact.pair.second];
    if (contact.pole_compression->spatial_response) {
        std::array indices{contact.pair.first, contact.pair.second, std::size_t{0}};
        std::array states{campbell_contact_body(indices[0]), campbell_contact_body(indices[1]), ContactBody{}};
        const auto joint = pole_compression_joint(contact);
        std::optional<PinJoint> pin;
        if (joint) {
            const auto [front, rear] = articulations_[*joint].pair;
            const auto vehicle = 1 - contact.pole_compression->side;
            indices[2] = indices[vehicle] == front ? rear : front;
            states[2] = campbell_contact_body(indices[2]);
            pin = pole_compression_pin(indices[vehicle], vehicle, 2);
        }
        GroupContact result{0, 1, {hit.x, hit.y}, hit.normal, 0, friction};
        result.height = hit.z;
        result.normal_z = hit.normal_z;
        double stop = 0;
        solve_spatial_contact_friction(states.data(), result, normal_impulse, pin ? 4 * group_iterations : group_iterations,
            pin ? &*pin : nullptr, &stop);
        if (joint) articulations_[*joint].stop_impulse += stop;
        for (std::size_t i = 0; i < (joint ? 3U : 2U); ++i) {
            auto& body = bodies_[indices[i]];
            if (body.has_profiled_sprung_chassis()) apply_sprung_chassis_contact(body, states[i]);
            else body.apply(states[i]);
        }
        return {result.tangent_impulse, std::max(0.0, result.dissipated_energy)};
    }
    PoleContactSide first{a.contact(), nullptr}, second{b.contact(), nullptr};
    const Vector point{hit.x, hit.y, hit.z}, tangent{-hit.normal.y, hit.normal.x, 0};
    const double inverse = first.inverse_mass(point, tangent, tangent) + second.inverse_mass(point, tangent, tangent);
    const double slip = second.speed(point, tangent) - first.speed(point, tangent);
    if (!(inverse > 0) || !std::isfinite(inverse) || !std::isfinite(slip)) return {};
    const double limit = friction * normal_impulse;
    const double tangent_impulse = std::clamp(-slip / inverse, -limit, limit);
    const Vector impulse{tangent_impulse * tangent[0], tangent_impulse * tangent[1], 0};
    first.apply(point, {-impulse[0], -impulse[1], 0});
    second.apply(point, impulse);
    a.apply(first.planar);
    b.apply(second.planar);
    return {tangent_impulse, std::max(0.0, -0.5 * tangent_impulse * (2 * slip + inverse * tangent_impulse))};
}

void PhysicsWorld::activate_breakaway(Body& pole, double time) {
    auto& support = *pole.support;
    auto& s = pole.state;
    if (support.allow_fall) {
        pole.pole.emplace(Vector{s[X], s[Y], s[Z]}, s[Yaw], Vector{s[Length], s[Width], s[Height]},
            1 / support.inverse_mass, s[Slide], support.ground_z, time, support.tip_diameter, support.attachments, support.upper_plate);
        if (support.fall_road) pole.pole->set_mapped_road_surface(support.fall_road);
        if (support.slipbase_size) pole.pole->set_slipbase({s[X], s[Y], s[Z]}, s[Yaw], *support.slipbase_size, support.slipbase_clamps);
        if (support.bend) pole.pole->enable_bending(*support.bend, support.attachments, support.upper_plate);
        if (support.ground_compliance) pole.pole->set_ground_compliance(*support.ground_compliance);
        if (!pole.pole->spatial_contacts() && (pole.has_anchored_spatial_pole() || support.fall_spatial_contacts ||
                std::any_of(support.attachments.begin(), support.attachments.end(), [](const auto& part) { return part.has_surface(); }))) {
            pole.pole->enable_spatial_contacts(support.attachments);
        }
    }
    s[Static] = 0;
    s[InvMass] = support.inverse_mass;
    s[InvInertia] = support.inverse_inertia;
    support.remaining_work = 0;
}

std::optional<std::size_t> PhysicsWorld::damageable_breakaway_support(Pair pair) const {
    const auto eligible = [](const Body& pole, const Body& other) {
        return pole.state[Static] && !other.state[Static] && pole.support && pole.support->damage_work_fraction > 0;
    };
    const auto& first = bodies_[pair.first];
    const auto& second = bodies_[pair.second];
    if (eligible(first, second)) return pair.first;
    if (eligible(second, first)) return pair.second;
    return std::nullopt;
}

double PhysicsWorld::consume_breakaway_damage(BreakawaySupport& support, double dissipated_normal_work) {
    const double before = support.remaining_work;
    if (!(dissipated_normal_work > 0) || !(before > 0)) return 0;
    const double damage = std::min(before, dissipated_normal_work) * support.damage_work_fraction;
    double remaining = std::max(before - damage, std::numeric_limits<double>::denorm_min());
    if (before - remaining > dissipated_normal_work) remaining = std::nextafter(remaining, before);
    support.remaining_work = remaining;
    return before - support.remaining_work;
}

double PhysicsWorld::damage_breakaway_support(Pair pair, const SweepResult& hit, const ContactResult& result) {
    const auto pole = damageable_breakaway_support(pair);
    if (!pole || result.closing_speed < resting_speed || !(result.dissipated_energy > 0)) return 0;
    const auto point_speed = [&](const Body& body) {
        if (!body.pole) return contact_point_velocity(body.contact(), {hit.x, hit.y}, hit.z);
        const auto actual = body.pole->velocity_at({hit.x, hit.y, hit.z});
        return PlaneVector{actual[0], actual[1]};
    };
    const auto a = point_speed(bodies_[pair.first]), b = point_speed(bodies_[pair.second]);
    const double closing = (a.x - b.x) * hit.normal.x + (a.y - b.y) * hit.normal.y;
    const double work = 0.5 * result.normal_impulse * (result.closing_speed + closing);
    return consume_breakaway_damage(*bodies_[*pole].support, std::clamp(work, 0.0, result.dissipated_energy));
}

std::vector<double> PhysicsWorld::damage_breakaway_group(const std::vector<BreakawayPreload>& preloads) {
    struct ContactWork { std::size_t index; double work; };
    struct Damage { std::vector<ContactWork> contacts; double total = 0; };
    std::map<std::size_t, Damage> by_support;
    for (std::size_t i = 0; i < constraints_.size(); ++i) {
        const auto& contact = constraints_[i];
        const auto pole = damageable_breakaway_support({contact.first, contact.second});
        if (contact.persistent || !pole) continue;
        const auto preload = preloads.empty() ? BreakawayPreload{} : preloads[i];
        const double closing = preload.impulse > 0 ? preload.closing : -contact.initial_normal_speed;
        if (closing < resting_speed) continue;
        const double work = std::min(preload.work + contact.dissipated_normal_energy,
            preload.work + contact.dissipated_energy);
        if (!(work > 0)) continue;
        auto& damage = by_support[*pole];
        damage.contacts.push_back({i, work});
        damage.total += work;
    }
    if (by_support.empty()) return {};
    std::vector<double> result(constraints_.size(), 0);
    for (const auto& [pole, damage] : by_support) {
        const double amount = consume_breakaway_damage(*bodies_[pole].support, damage.total);
        for (const auto& contact : damage.contacts) result[contact.index] = amount * (contact.work / damage.total);
    }
    return result;
}

bool PhysicsWorld::preload_breakaway_group(std::vector<BreakawayPreload>& preloads) {
    const auto breakable = [&](std::size_t i) {
        const auto& body = bodies_[i];
        return body.state[Static] && body.support && (body.support->group_release || body.has_anchored_spatial_pole());
    };
    const std::size_t no_pole = bodies_.size();
    struct Impact { std::size_t constraint, pole; };
    std::vector<Impact> impacts;
    for (std::size_t i = 0; i < constraints_.size(); ++i) {
        const auto& contact = constraints_[i];
        if (contact.persistent) continue;
        const auto pole = breakable(contact.first) ? contact.first : breakable(contact.second) ? contact.second : no_pole;
        if (pole == no_pole || (!bodies_[pole].support->group_release && !contact.normal_z)) continue;
        const auto other = pole == contact.first ? contact.second : contact.first;
        if (bodies_[other].state[Static] || bodies_[other].pole) continue;
        impacts.push_back({i, pole});
    }
    if (impacts.empty()) return false;

    struct WorkCurve {
        double linear = 0, quadratic = 0;
        double at(double fraction) const { return fraction * (linear + fraction * quadratic); }
    };
    std::vector<double> paid(bodies_.size(), 0), thresholds(bodies_.size());
    const std::size_t no_contact = constraints_.size();
    std::vector<std::size_t> triggers(bodies_.size(), no_contact);
    std::vector<WorkCurve> support_work(bodies_.size()), contact_work;
    std::vector<ContactBody> trial;
    std::vector<GroupContact> compression;
    std::vector<std::size_t> active;
    std::vector<double> stop_impulses(contact_pins_.size());
    const auto closing = [](const std::vector<ContactBody>& bodies, const GroupContact& contact) {
        if (contact.normal_z) {
            const auto a = spatial_contact_velocity(bodies[contact.first], contact.point, contact.height);
            const auto b = spatial_contact_velocity(bodies[contact.second], contact.point, contact.height);
            return spatial::dot(spatial::sub(a, b), {contact.normal.x, contact.normal.y, *contact.normal_z});
        }
        const auto a = contact_point_velocity(bodies[contact.first], contact.point, contact.height);
        const auto b = contact_point_velocity(bodies[contact.second], contact.point, contact.height);
        return (a.x - b.x) * contact.normal.x + (a.y - b.y) * contact.normal.y;
    };
    preloads.resize(constraints_.size());
    for (const auto& impact : impacts) preloads[impact.constraint].closing = closing(contact_bodies_, constraints_[impact.constraint]);
    bool released = false;
    while (true) {
        trial = contact_bodies_;
        compression.clear();
        active.clear();
        for (std::size_t i = 0; i < impacts.size(); ++i) {
            const auto& impact = impacts[i];
            if (!breakable(impact.pole)) continue;
            auto contact = constraints_[impact.constraint];
            contact.restitution = contact.friction = 0;
            compression.push_back(contact);
            active.push_back(i);
        }
        if (active.empty()) break;
        solve_contact_group(trial.data(), compression.data(), compression.size(),
            contact_pins_.empty() ? group_iterations : 4 * group_iterations,
            contact_pins_.data(), contact_pins_.size(), stop_impulses.empty() ? nullptr : stop_impulses.data());

        std::fill(support_work.begin(), support_work.end(), WorkCurve{});
        contact_work.resize(active.size());
        for (std::size_t i = 0; i < active.size(); ++i) {
            const auto& hit = compression[i];
            const double initial = -hit.initial_normal_speed, final = closing(trial, hit);
            const WorkCurve work{hit.normal_impulse * initial, 0.5 * hit.normal_impulse * (final - initial)};
            contact_work[i] = work;
            auto& total = support_work[impacts[active[i]].pole];
            total.linear += work.linear;
            total.quadratic += work.quadratic;
        }
        const auto fraction_needed = [](const WorkCurve& work, double remaining) {
            if (!(work.at(1) > remaining)) return 2.0;
            double lo = 0, hi = 1;
            for (int k = 0; k < 52; ++k) {
                const double mid = (lo + hi) / 2;
                if (work.at(mid) < remaining) lo = mid;
                else hi = mid;
            }
            return hi;
        };
        std::fill(thresholds.begin(), thresholds.end(), 2);
        std::fill(triggers.begin(), triggers.end(), no_contact);
        for (std::size_t i = 0; i < bodies_.size(); ++i) {
            if (!breakable(i) || !bodies_[i].support->group_release) continue;
            const double remaining = bodies_[i].support->remaining_work - paid[i];
            thresholds[i] = fraction_needed(support_work[i], remaining);
        }
        for (std::size_t i = 0; i < active.size(); ++i) {
            const auto& impact = impacts[active[i]];
            const auto& support = *bodies_[impact.pole].support;
            if (support.group_release) continue;
            const double at = fraction_needed(contact_work[i], support.remaining_work - preloads[impact.constraint].work);
            if (at < thresholds[impact.pole]) {
                thresholds[impact.pole] = at;
                triggers[impact.pole] = impact.constraint;
            }
        }
        const double earliest = *std::min_element(thresholds.begin(), thresholds.end());
        if (earliest > 1) break;

        // Interpolate along the anchored normal impulse solution. The work along
        // that path is quadratic, so each release uses only its required work.
        const bool spatial_load = std::any_of(compression.begin(), compression.end(), [](const auto& hit) { return hit.normal_z.has_value(); });
        for (std::size_t i = 0; i < trial.size(); ++i) {
            auto& state = contact_bodies_[i];
            const auto& goal = trial[i];
            state.velocity.x += earliest * (goal.velocity.x - state.velocity.x);
            state.velocity.y += earliest * (goal.velocity.y - state.velocity.y);
            state.yaw_rate += earliest * (goal.yaw_rate - state.yaw_rate);
            state.roll_rate += earliest * (goal.roll_rate - state.roll_rate);
            if (spatial_load) {
                state.vertical_velocity += earliest * (goal.vertical_velocity - state.vertical_velocity);
                state.pitch_rate += earliest * (goal.pitch_rate - state.pitch_rate);
            }
        }
        for (std::size_t i = 0; i < stop_impulses.size(); ++i) {
            if (const auto joint = bodies_[contact_pins_[i].first].articulation) {
                articulations_[*joint].stop_impulse += earliest * stop_impulses[i];
            }
        }
        for (std::size_t i = 0; i < active.size(); ++i) {
            const auto& impact = impacts[active[i]];
            const double work = contact_work[i].at(earliest);
            auto& row = preloads[impact.constraint];
            row.impulse += earliest * compression[i].normal_impulse;
            row.work += work;
            paid[impact.pole] += work;
            if (thresholds[impact.pole] <= earliest + 1e-12 &&
                (triggers[impact.pole] == no_contact || triggers[impact.pole] == impact.constraint)) row.fracture = row.work;
        }
        for (std::size_t i = 0; i < thresholds.size(); ++i) {
            if (thresholds[i] > earliest + 1e-12) continue;
            activate_breakaway(bodies_[i], clock_origin_ + time_ + elapsed_);
            contact_bodies_[i] = bodies_[i].contact();
            released = true;
        }
    }
    return released;
}

ContactResult PhysicsWorld::solve_pole_contact(Pair pair, ContactBody first, ContactBody second,
    const SweepResult& hit, Material material) {
    auto& a = bodies_[pair.first];
    auto& b = bodies_[pair.second];
    const auto spatial = [](Body& body) -> PoleFall* {
        if (body.guardrail_roll) return &body.guardrail_roll->motion;
        if (body.released_wheel) return &body.released_wheel->motion;
        return body.pole ? &*body.pole : nullptr;
    };
    PoleContactSide side_a{first, spatial(a)}, side_b{second, spatial(b)};
    const Vector point{hit.x, hit.y, hit.z}, normal{hit.normal.x, hit.normal.y, 0}, tangent{-normal[1], normal[0], 0};
    const double closing = side_a.speed(point, normal) - side_b.speed(point, normal);
    const auto inverse_mass = [&](Vector direction, Vector impulse_direction) {
        return side_a.inverse_mass(point, direction, impulse_direction) + side_b.inverse_mass(point, direction, impulse_direction);
    };
    const double normal_inverse_mass = inverse_mass(normal, normal);
    if (!(closing > 0 && normal_inverse_mass > 0)) return {0, 0, std::max(0.0, closing), 0, false, first, second};

    const double jn = (1 + material.restitution) * closing / normal_inverse_mass;
    double jt = 0;
    const double tangent_inverse_mass = inverse_mass(tangent, tangent);
    if (material.friction > 0 && tangent_inverse_mass > 0) {
        const double slip = side_b.speed(point, tangent) - side_a.speed(point, tangent) + inverse_mass(tangent, normal) * jn;
        const double limit = material.friction * jn;
        jt = std::clamp(-slip / tangent_inverse_mass, -limit, limit);
    }
    const double before = side_a.energy() + side_b.energy();
    const Vector impulse{jn * normal[0] + jt * tangent[0], jn * normal[1] + jt * tangent[1], 0};
    side_a.apply(point, {-impulse[0], -impulse[1], 0});
    side_b.apply(point, impulse);
    return {jn, jt, closing, std::max(0.0, before - (side_a.energy() + side_b.energy())), true, side_a.planar, side_b.planar};
}

}  // namespace junction
