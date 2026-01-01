#include "world.h"

#include "body.h"
#include "components.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <stdexcept>

namespace junction {
namespace {

constexpr double simultaneous = 2e-4;
constexpr double resting_speed = 0.25;
constexpr int max_toi = 32;
constexpr int group_iterations = 200;
constexpr double cell_size = 12;
constexpr int pedestrian = 5, motorcycle = 6, bicycle = 7;

double rider_draw(std::uint32_t& state) {
    // Mulberry32, with an independent stream for each motorcycle crash.
    std::uint32_t draw = (state += 0x6d2b79f5U);
    draw = (draw ^ (draw >> 15)) * (draw | 1);
    draw ^= draw + (draw ^ (draw >> 7)) * (draw | 61);
    return (draw ^ (draw >> 14)) / 4294967296.0;
}

}  // namespace

SweepBody PhysicsWorld::Body::sweep() const noexcept {
    const auto& s = state;
    return {s[X], s[Y], s[Z], s[Yaw], s[VX], s[VY], s[VZ], s[YawRate], s[Length], s[Width], s[Height],
        s[Convex] != 0, nullptr, 0};
}

ContactBody PhysicsWorld::Body::contact() const noexcept {
    const auto& s = state;
    return {{s[X], s[Y]}, {s[VX], s[VY]}, s[YawRate], s[InvMass], s[InvInertia]};
}

void PhysicsWorld::Body::apply(const ContactBody& result) noexcept {
    state[VX] = result.velocity.x;
    state[VY] = result.velocity.y;
    state[YawRate] = result.yaw_rate;
}

void PhysicsWorld::set_ids(const std::vector<std::u16string>& ids) {
    if (!finished_) throw std::invalid_argument("Cannot replace bodies during a rigid substep");
    std::map<std::u16string, Body*> effects;
    auto old_bodies = std::move(bodies_);
    for (auto& body : old_bodies) if (body.ragdoll || body.rider) effects.emplace(body.id, &body);
    bodies_.resize(ids.size());
    for (std::size_t i = 0; i < ids.size(); ++i) {
        bodies_[i].id = ids[i];
        auto old = effects.find(ids[i]);
        if (old != effects.end()) {
            if (old->second->ragdoll) bodies_[i].state = old->second->state;
            bodies_[i].ragdoll = std::move(old->second->ragdoll);
            bodies_[i].rider = std::move(old->second->rider);
        }
    }
}

void PhysicsWorld::set_effect_kind(std::size_t index, int kind) {
    bodies_[index].effect_kind = kind;
}

void PhysicsWorld::clear_effects(std::size_t index) {
    bodies_[index].ragdoll.reset();
    bodies_[index].rider.reset();
}

void PhysicsWorld::start_pedestrian_impact(RagdollSpec spec) {
    pedestrian_impact_ = std::make_unique<PedestrianImpact>(std::move(spec));
}

std::vector<double> PhysicsWorld::advance_pedestrian_impact(double time, bool run, const double* points) {
    if (!pedestrian_impact_) throw std::invalid_argument("No pedestrian impact was configured");
    auto& impact = *pedestrian_impact_;
    if (points) impact.set_points(points);
    if (run) impact.run(time);
    else impact.step_to(time);
    std::vector<double> out;
    impact.append_state(out, true);
    return out;
}

std::vector<double> PhysicsWorld::ragdolls() const {
    std::vector<double> rows;
    for (std::size_t i = 0; i < bodies_.size(); ++i) {
        if (const auto* impact = bodies_[i].ragdoll.get()) {
            const auto& spec = impact->spec;
            rows.insert(rows.end(), {double(i), spec.height, spec.mass, spec.heading, spec.ground_z});
            impact->append_state(rows, false);
        }
    }
    return rows;
}

std::vector<double> PhysicsWorld::riders() const {
    std::vector<double> rows;
    for (std::size_t i = 0; i < bodies_.size(); ++i) {
        if (const auto* r = bodies_[i].rider.get()) {
            rows.insert(rows.end(), {double(i), double(r->outcome), double(r->phase), r->x, r->y, r->z,
                r->yaw, r->vx, r->vy, r->vz, r->pitch, r->roll, r->airtime});
        }
    }
    return rows;
}

void PhysicsWorld::set_shape(std::size_t index, SweepShape shape) {
    bodies_[index].shape = std::move(shape);
}

void PhysicsWorld::sync(const double* states) {
    for (auto& body : bodies_) {
        if (states[0] != 0) {
            if (body.ragdoll && (states[1 + Static] || !std::equal(states + 1, states + 1 + Length, body.state.begin()))) {
                body.ragdoll.reset();
            }
            std::copy_n(states + 1, body.state.size(), body.state.begin());
        }
        states += physics_body_stride;
    }
}

void PhysicsWorld::read(double* states) const {
    for (const auto& body : bodies_) {
        std::copy_n(body.state.data(), rigid_body_stride, states + 1);
        std::copy_n(body.state.data() + rigid_body_stride, body.state.size() - rigid_body_stride, states + 1 + rigid_body_stride);
        states += physics_body_stride;
    }
}

void PhysicsWorld::begin_step(double restitution, double friction, bool accounting, const double* rows, std::size_t count, const double* config) {
    material_ = {restitution, friction};
    accounting_ = accounting;
    damage_enabled_ = config[0] != 0;
    deform_ = config[1] != 0;
    detach_ = config[2] != 0;
    time_ = config[3];
    origin_x_ = config[4];
    origin_y_ = config[5];
    materials_.clear();
    sustained_.clear();
    for (std::size_t i = 0; i < count; ++i, rows += physics_material_stride) {
        Pair pair{static_cast<std::size_t>(rows[0]), static_cast<std::size_t>(rows[1])};
        if (pair.second < pair.first) std::swap(pair.first, pair.second);
        materials_[pair] = {rows[2], rows[3]};
    }
}

void PhysicsWorld::sync_vehicles(const double* rows) {
    for (auto& body : bodies_) {
        if (rows[0]) {
            if (!body.vehicle) body.vehicle = std::make_unique<VehicleState>();
            body.vehicle->sync(rows);
        } else {
            body.vehicle.reset();
        }
        rows += vehicle_input_stride;
    }
}

void PhysicsWorld::read_vehicles(double* rows) const {
    for (const auto& body : bodies_) {
        if (body.vehicle && body.vehicle->stepped) {
            const auto& data = body.vehicle->output;
            std::copy(data.begin(), data.end(), rows);
        } else rows[0] = 0;
        rows += vehicle_output_stride;
    }
}

bool PhysicsWorld::set_vehicle_faults(std::size_t index, const double* rows, std::size_t count) {
    auto* vehicle = bodies_[index].vehicle.get();
    if (!vehicle) return false;
    vehicle->set_faults(rows, count);
    return true;
}

bool PhysicsWorld::step_vehicle(double dt, double time, bool integrate) {
    if (bodies_.size() != 1 || !bodies_.front().vehicle) return false;
    auto& body = bodies_.front();
    if (dt != 0) body.vehicle->step(body.state.data(), dt, time, integrate);
    return true;
}

void PhysicsWorld::advance_dynamics(double dt, bool tyres) {
    for (auto& body : bodies_) {
        const auto& s = body.state;
        if (s[Static] != 0 || body.ragdoll) continue;
        if (s[Loose] != 0) {
            const auto before = accounting_ ? measure(body) : Balance{};
            double wheel[]{s[VX], s[VY], s[YawRate], std::cos(s[Yaw]), std::sin(s[Yaw]), s[Slide]};
            advance_loose_wheels(wheel, 1, dt, 9.81);
            body.state[VX] = wheel[0];
            body.state[VY] = wheel[1];
            body.state[YawRate] = wheel[2];
            if (accounting_) exchange(1, before, measure(body));
        } else if (tyres && dt != 0 && body.vehicle) {
            const auto before = accounting_ ? measure(body) : Balance{};
            body.vehicle->step(body.state.data(), dt, time_, false);
            if (accounting_) exchange(0, before, measure(body));
        }
    }
}

const std::vector<double>& PhysicsWorld::step_world(double dt, double substep, bool tyres) {
    const auto steps = static_cast<std::size_t>(std::max(1.0, std::floor(dt / substep + 0.5)));
    const double h = dt / steps;
    step_output_.assign(5, 0);
    exchanged_.fill(false);
    exchanges_.fill({});
    for (std::size_t i = 0; i < steps; ++i) {
        step_output_[4] = time_;
        advance_dynamics(h, tyres);
        step_output_[0] = double(begin_substep(h));
        const auto& records = advance_substep();
        step_output_[1] += records[1];
        step_output_[2] += records[2];
        step_output_.insert(step_output_.end(), records.begin() + 3, records.end());
    }
    const auto& sustained = sustained_contacts();
    step_output_.insert(step_output_.end(), sustained.begin(), sustained.end());
    step_output_[3] = time_;
    for (std::size_t i = 0; i < exchanges_.size(); ++i) {
        if (!exchanged_[i]) continue;
        ContactRow event{7, double(i)};
        std::copy(exchanges_[i].begin(), exchanges_[i].end(), event.begin() + 2);
        step_output_.insert(step_output_.end(), event.begin(), event.end());
    }
    for (std::size_t i = 0; i < bodies_.size(); ++i) {
        auto* vehicle = bodies_[i].vehicle.get();
        if (!vehicle || vehicle->starts.empty()) continue;
        auto& starts = vehicle->starts;
        due_faults_.resize(starts.size());
        const double detected = time_ + 1e-9;
        const auto count = select_due_vehicle_faults(starts.data(), starts.size(), detected, due_faults_.data());
        for (std::size_t j = 0; j < count; ++j) {
            const auto fault = static_cast<std::size_t>(due_faults_[j]);
            starts[fault] = std::numeric_limits<double>::infinity();
            const ContactRow event{8, double(i), double(fault), detected};
            step_output_.insert(step_output_.end(), event.begin(), event.end());
        }
    }
    return step_output_;
}

PhysicsWorld::Material PhysicsWorld::material_for(Pair pair) const {
    if (pair.second < pair.first) std::swap(pair.first, pair.second);
    const auto found = materials_.find(pair);
    return found == materials_.end() ? material_ : found->second;
}

PhysicsWorld::Pair PhysicsWorld::ordered(Pair pair) const {
    if (bodies_[pair.second].id < bodies_[pair.first].id) std::swap(pair.first, pair.second);
    return pair;
}

std::size_t PhysicsWorld::begin_substep(double dt) {
    dt_ = dt;
    elapsed_ = 0;
    iterations_ = 0;
    resweep_ = false;
    finished_ = false;
    candidates_.clear();
    hits_.clear();
    broad_phase_rows_.clear();
    for (const auto& body : bodies_) {
        const auto& s = body.state;
        const double radius = std::hypot(s[Length], s[Width]) / 2 + std::hypot(s[VX], s[VY]) * dt + 0.05;
        const double row[]{s[X], s[Y], s[Z], s[Height], s[VZ], radius, s[Static], s[Ignore]};
        broad_phase_rows_.insert(broad_phase_rows_.end(), std::begin(row), std::end(row));
    }
    collect_candidate_pairs(broad_phase_rows_.data(), bodies_.size(), cell_size, broad_phase_);
    const auto& pairs = broad_phase_.pairs;
    for (std::size_t i = 0; i < pairs.size(); i += 3) {
        const Pair pair{pairs[i], pairs[i + 1]};
        auto& a = bodies_[pair.first];
        auto& b = bodies_[pair.second];
        if (a.ragdoll || b.ragdoll) continue;
        Body* loose = a.state[Ignore] == pair.second ? &a : b.state[Ignore] == pair.first ? &b : nullptr;
        if (loose) {
            SweepResult overlap;
            if (overlap_shape(a.sweep(), a.shape, b.sweep(), b.shape, overlap)) continue;
            loose->state[Ignore] = -1;
        }
        const auto gate = pairs[i + 2];
        if (gate == 0) continue;
        if (gate == 2 && std::hypot(a.state[X] - b.state[X], a.state[Y] - b.state[Y]) >
            broad_phase_rows_[pair.first * broad_phase_input_stride + 5] + broad_phase_rows_[pair.second * broad_phase_input_stride + 5]) continue;
        const auto key = ordered(pair);
        candidates_.push_back({pair, bodies_[key.first].id + u"|" + bodies_[key.second].id});
        sweep_pair(candidates_.size() - 1);
    }
    return candidates_.size();
}

void PhysicsWorld::move(double dt) {
    if (dt <= 0) return;
    for (auto& body : bodies_) {
        if (body.rider) {
            const double peak = body.vehicle ? body.vehicle->env.peak : 0.9;
            step_rider(*body.rider, dt, rider_slide_mu * std::clamp(peak / 0.9, 0.12, 1.15));
        }
        if (body.ragdoll) {
            const auto before = accounting_ ? measure(body) : Balance{};
            auto& impact = *body.ragdoll;
            impact.step_to(impact.clock + dt);
            const auto center = impact.center(), velocity = impact.velocity();
            auto& state = body.state;
            state[X] = center[0];
            state[Y] = center[1];
            state[Z] = impact.base();
            state[Yaw] = impact.spec.heading;
            state[VX] = velocity[0];
            state[VY] = velocity[1];
            state[VZ] = velocity[2];
            state[YawRate] = 0;
            if (accounting_) exchange(3, before, measure(body));
        } else if (body.state[Static] == 0) advance_rigid_bodies(body.state.data(), 1, dt);
    }
}

void PhysicsWorld::sweep_pair(std::size_t index) {
    const auto& candidate = candidates_[index];
    const auto& a = bodies_[candidate.pair.first];
    const auto& b = bodies_[candidate.pair.second];
    if (a.ragdoll || b.ragdoll) return;
    SweepResult hit;
    if (sweep_shape(a.sweep(), a.shape, b.sweep(), b.shape, dt_ - elapsed_ + simultaneous, hit) &&
        (!candidate.resolved || hit.time > 0)) {
        hits_.push_back({index, elapsed_ + hit.time, hit});
    }
}

void PhysicsWorld::sustain(Pair pair, const SweepResult& hit, double jn, double jt, double energy) {
    if (!(energy > 0)) return;
    auto& row = sustained_[ordered(pair)];
    const double width = std::max(row.hit.width, hit.width);
    row.hit = hit;
    row.hit.width = width;
    row.energy += energy;
    row.impulse += std::hypot(jn, jt);
}

void PhysicsWorld::record(Pair pair, const SweepResult& hit, double jn, double jt, double closing, double energy, double relative) {
    if (!(jn > 0)) return;
    const bool resting = closing < resting_speed;
    if (resting) {
        sustain(pair, hit, jn, jt, energy);
        if (!accounting_) return;
    }
    ContactRow row{resting ? 1.0 : 0.0, double(pair.first), double(pair.second), time_ + elapsed_,
        hit.x, hit.y, hit.z, hit.normal.x, hit.normal.y, hit.width, jn, jt, closing, energy, relative, double(contact_kind(pair, hit.normal))};
    if (!resting && damage_enabled_) impact_damage(row, pair, hit, energy, std::hypot(jn, jt), false);
    output_.insert(output_.end(), row.begin(), row.end());
}

void PhysicsWorld::start_ragdoll(Pair pair, PlaneVector normal, double closing, PlaneVector first, PlaneVector second) {
    if (closing < resting_speed) return;
    if (bodies_[pair.first].effect_kind == pedestrian) {
        std::swap(pair.first, pair.second);
        std::swap(first, second);
        normal = {-normal.x, -normal.y};
    }
    const auto& vehicle = bodies_[pair.first];
    auto& person = bodies_[pair.second];
    if (person.effect_kind != pedestrian || person.ragdoll || person.state[Static] || vehicle.effect_kind < 0 || vehicle.effect_kind > 4) return;
    const auto& car = vehicle.state;
    const auto& ped = person.state;
    const double c = std::cos(car[Yaw]), s = std::sin(car[Yaw]);
    const double speed = first.x * c + first.y * s;
    if (normal.x * c + normal.y * s < 0.6 || speed < resting_speed || std::abs(car[Z] - ped[Z]) > 0.3 ||
        ped[Height] <= 0 || ped[InvMass] <= 0) return;
    const double dx = ped[X] - car[X], dy = ped[Y] - car[Y];
    if (std::abs(-dx * s + dy * c) > car[Width] / 2 + 0.14 * ped[Height] / 1.75) return;
    RagdollSpec spec;
    spec.front = {car[X] + c * car[Length] / 2, car[Y] + s * car[Length] / 2};
    spec.profile = ragdoll_front(vehicle.effect_kind);
    spec.heading = car[Yaw];
    spec.speed = speed;
    spec.width = car[Width];
    spec.origin = {ped[X], ped[Y], 0};
    spec.walk = {second.x, second.y, 0};
    spec.height = ped[Height];
    spec.mass = 1 / ped[InvMass];
    spec.ground_z = ped[Z];
    spec.ground_mu = std::min(0.6, ped[Slide]);
    spec.side_on = std::abs(std::cos(ped[Yaw] - car[Yaw])) < 0.6;
    spec.skip_approach = false;
    person.ragdoll = std::make_unique<PedestrianImpact>(std::move(spec));
}

void PhysicsWorld::start_rider(Body& bike, const Body& other, PlaneVector toward, double closing,
    PlaneVector before, PlaneVector after) {
    if (bike.effect_kind != motorcycle || bike.state[Static] || closing < resting_speed ||
        (bike.rider && bike.rider->phase != RiderPhase::Attached)) return;
    const double yaw = bike.state[Yaw];
    const double forward = std::cos(yaw) * toward.x + std::sin(yaw) * toward.y;
    const auto impact = forward > 0.6 ? RiderImpact::Front : forward < -0.6 ? RiderImpact::Rear : RiderImpact::Side;
    RiderOther kind = RiderOther::Vehicle;
    if (other.state[Static]) kind = RiderOther::Object;
    else if (other.effect_kind == pedestrian) kind = RiderOther::Pedestrian;
    else if (other.effect_kind == motorcycle || other.effect_kind == bicycle) kind = RiderOther::TwoWheeler;
    else if (other.effect_kind == 3 || other.effect_kind == 4 || other.state[Height] > 2.4) kind = RiderOther::Heavy;
    if (!bike.rider) bike.rider = std::make_unique<RiderState>();
    auto& person = *bike.rider;
    std::uint32_t random = 2166136261U;
    for (char16_t ch : bike.id) random = (random ^ ch) * 16777619U;
    random ^= ++person.crashes * 0x9e3779b1U;
    const auto outcome = choose_rider_outcome(closing, impact, kind, rider_draw(random));
    person.x = bike.state[X];
    person.y = bike.state[Y];
    person.ground_z = bike.state[Z];
    person.yaw = yaw;
    launch_rider(person, outcome, before, after, {-toward.x, -toward.y}, closing,
        {rider_draw(random), rider_draw(random), rider_draw(random)});
}

void PhysicsWorld::solve_group() {
    if (group_.size() == 1) {
        const auto& hit = group_.front();
        const auto pair = candidates_[hit.candidate].pair;
        auto& a = bodies_[pair.first];
        auto& b = bodies_[pair.second];
        const auto [restitution, friction] = material_for(pair);
        const double relative = std::hypot(a.state[VX] - b.state[VX], a.state[VY] - b.state[VY]);
        const auto first = a.contact(), second = b.contact();
        const auto result = solve_contact_impulse(first, second, {hit.geometry.x, hit.geometry.y},
            hit.geometry.normal, restitution, friction);
        a.apply(result.first);
        b.apply(result.second);
        if (result.normal_impulse > 0) {
            start_ragdoll(pair, hit.geometry.normal, result.closing_speed, first.velocity, second.velocity);
            const auto normal = hit.geometry.normal;
            start_rider(a, b, normal, result.closing_speed, first.velocity, result.first.velocity);
            start_rider(b, a, {-normal.x, -normal.y}, result.closing_speed, second.velocity, result.second.velocity);
        }
        record(pair, hit.geometry, result.normal_impulse, result.tangent_impulse, result.closing_speed,
            result.dissipated_energy, relative);
        return;
    }

    contact_bodies_.resize(bodies_.size());
    constraints_.clear();
    relative_.clear();
    for (const auto& hit : group_) {
        const auto pair = candidates_[hit.candidate].pair;
        const auto& a = bodies_[pair.first];
        const auto& b = bodies_[pair.second];
        const auto [restitution, friction] = material_for(pair);
        contact_bodies_[pair.first] = a.contact();
        contact_bodies_[pair.second] = b.contact();
        constraints_.push_back({pair.first, pair.second, {hit.geometry.x, hit.geometry.y},
            hit.geometry.normal, restitution, friction});
        relative_.push_back(std::hypot(a.state[VX] - b.state[VX], a.state[VY] - b.state[VY]));
    }
    solve_contact_group(contact_bodies_.data(), constraints_.data(), constraints_.size(), group_iterations);
    for (const auto& constraint : constraints_) {
        if (constraint.active && constraint.normal_impulse > 0) {
            const Pair pair{constraint.first, constraint.second};
            auto& a = bodies_[pair.first];
            auto& b = bodies_[pair.second];
            const auto normal = constraint.normal;
            const double closing = -constraint.initial_normal_speed;
            const auto first = a.contact().velocity, second = b.contact().velocity;
            start_ragdoll(pair, normal, closing, first, second);
            start_rider(a, b, normal, closing, first, contact_bodies_[pair.first].velocity);
            start_rider(b, a, {-normal.x, -normal.y}, closing, second, contact_bodies_[pair.second].velocity);
        }
    }
    for (const auto& constraint : constraints_) {
        bodies_[constraint.first].apply(contact_bodies_[constraint.first]);
        bodies_[constraint.second].apply(contact_bodies_[constraint.second]);
    }
    for (std::size_t i = 0; i < group_.size(); ++i) {
        const auto& constraint = constraints_[i];
        const Pair pair{constraint.first, constraint.second};
        if (!constraint.active) continue;
        record(pair, group_[i].geometry, constraint.normal_impulse, constraint.tangent_impulse,
            -constraint.initial_normal_speed, constraint.dissipated_energy, relative_[i]);
    }
}

void PhysicsWorld::separate() {
    for (const auto& candidate : candidates_) {
        const auto pair = candidate.pair;
        auto& a = bodies_[pair.first];
        auto& b = bodies_[pair.second];
        if (a.ragdoll || b.ragdoll) continue;
        SweepResult hit;
        if (!overlap_shape(a.sweep(), a.shape, b.sweep(), b.shape, hit) || hit.depth < 0.005) continue;
        const double total = a.state[InvMass] + b.state[InvMass];
        if (total <= 0) continue;
        const auto prior_a = a.contact(), prior_b = b.contact();
        const double correction = (hit.depth - 0.004) * 0.8;
        const auto [nx, ny] = hit.normal;
        a.state[X] -= nx * correction * a.state[InvMass] / total;
        a.state[Y] -= ny * correction * a.state[InvMass] / total;
        b.state[X] += nx * correction * b.state[InvMass] / total;
        b.state[Y] += ny * correction * b.state[InvMass] / total;
        shape_contact_point(a.sweep(), a.shape, b.sweep(), b.shape, hit);
        const PlaneVector point{hit.x, hit.y};
        ContactResult result{};
        if (normal_speed_at(a.sweep(), b.sweep(), point, hit.normal) < 0) {
            result = solve_contact_impulse(a.contact(), b.contact(), point, hit.normal, 0, material_.friction);
            a.apply(result.first);
            b.apply(result.second);
            sustain(pair, hit, result.normal_impulse, result.tangent_impulse, result.dissipated_energy);
        }
        if (accounting_) {
            const ContactRow row{2, double(pair.first), double(pair.second), 0, hit.x, hit.y, hit.z, nx, ny,
                hit.width, result.normal_impulse, result.tangent_impulse, 0, 0, 0,
                prior_a.position.x, prior_a.position.y, a.state[X], a.state[Y],
                prior_b.position.x, prior_b.position.y, b.state[X], b.state[Y],
                prior_a.velocity.x, prior_a.velocity.y, prior_a.yaw_rate,
                prior_b.velocity.x, prior_b.velocity.y, prior_b.yaw_rate,
                prior_a.inverse_mass, prior_a.inverse_inertia, prior_b.inverse_mass, prior_b.inverse_inertia};
            output_.insert(output_.end(), row.begin(), row.end());
        }
    }
}

const std::vector<double>& PhysicsWorld::advance_substep() {
    output_.assign(3, 0);
    const auto touches_group = [&](Pair pair) { return involved_[pair.first] || involved_[pair.second]; };
    while (!finished_) {
        if (resweep_) {
            hits_.erase(std::remove_if(hits_.begin(), hits_.end(), [&](const Hit& hit) {
                return touches_group(candidates_[hit.candidate].pair);
            }), hits_.end());
            for (std::size_t i = 0; i < candidates_.size(); ++i) {
                if (touches_group(candidates_[i].pair)) sweep_pair(i);
            }
            resweep_ = false;
        }
        double earliest = std::numeric_limits<double>::infinity();
        for (const auto& hit : hits_) earliest = std::min(earliest, hit.at);
        if (iterations_ == max_toi || earliest > dt_) {
            move(dt_ - elapsed_);
            separate();
            finished_ = true;
            time_ += dt_;
            break;
        }
        group_.clear();
        involved_.assign(bodies_.size(), 0);
        for (const auto& hit : hits_) {
            if (hit.at > earliest + simultaneous) continue;
            auto& candidate = candidates_[hit.candidate];
            candidate.resolved = true;
            involved_[candidate.pair.first] = involved_[candidate.pair.second] = 1;
            group_.push_back(hit);
        }
        std::stable_sort(group_.begin(), group_.end(), [&](const Hit& a, const Hit& b) {
            return candidates_[a.candidate].key < candidates_[b.candidate].key;
        });
        move(earliest - elapsed_);
        elapsed_ = earliest;
        ++iterations_;
        ++output_[1];
        if (group_.size() > 1) ++output_[2];
        solve_group();
        resweep_ = true;

    }
    output_[0] = finished_ ? 1 : 0;
    return output_;
}

const std::vector<double>& PhysicsWorld::sustained_contacts() {
    output_.clear();
    for (const auto& [pair, row] : sustained_) {
        const auto& hit = row.hit;
        ContactRow fields{6, double(pair.first), double(pair.second), 0, hit.x, hit.y, hit.z, 0, 0, hit.width,
            row.impulse, 0, 0, row.energy};
        if (damage_enabled_) impact_damage(fields, pair, hit, row.energy, 0, true);
        output_.insert(output_.end(), fields.begin(), fields.end());
    }
    return output_;
}

}  // namespace junction
