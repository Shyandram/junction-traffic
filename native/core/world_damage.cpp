#include "world.h"
#include "body.h"

#include <algorithm>
#include <cmath>
#include <stdexcept>

namespace junction {
namespace {

constexpr const char16_t* wheel_names[]{u"front-left", u"front-right", u"rear-left", u"rear-right"};

double crush_width(double width) {
    return std::clamp(width == 0 ? 0.6 : width, 0.3, 1.8);
}

SweepShape make_shape(const std::vector<CrushPolygon>& polygons) {
    SweepShape shape(polygons.size());
    for (std::size_t i = 0; i < polygons.size(); ++i) {
        const auto& polygon = polygons[i];
        auto& piece = shape[i];
        for (std::size_t j = 0; j < polygon.size(); ++j) {
            const auto [px, py] = polygon[j];
            const auto [qx, qy] = polygon[(j + 1) % polygon.size()];
            piece.vertices.insert(piece.vertices.end(), {px, py});
            const double length = std::hypot(qx - px, qy - py);
            if (length < 1e-9) continue;
            const double ux = (qx - px) / length, uy = (qy - py) / length;
            double covered = 0;
            for (std::size_t k = 0; k < polygons.size(); ++k) {
                if (k == i) continue;
                const auto& other = polygons[k];
                for (std::size_t l = 0; l < other.size(); ++l) {
                    const auto [rx, ry] = other[l];
                    const auto [sx, sy] = other[(l + 1) % other.size()];
                    if (std::abs((rx - px) * uy - (ry - py) * ux) > 1e-7 ||
                        std::abs((sx - px) * uy - (sy - py) * ux) > 1e-7) continue;
                    const double tr = (rx - px) * ux + (ry - py) * uy, ts = (sx - px) * ux + (sy - py) * uy;
                    if (ts < tr) covered += std::max(0.0, std::min(length, tr) - std::max(0.0, ts));
                }
            }
            if (covered >= length - 1e-7) piece.seams.push_back({uy, -ux});
        }
    }
    return shape;
}

}  // namespace

void PhysicsWorld::set_damage(std::size_t index, const double* data, std::size_t length) {
    auto& body = bodies_[index];
    if (!body.damage) body.damage = std::make_unique<Damage>();
    auto& d = *body.damage;
    d.enabled = data[0] != 0;
    d.pedestrian = data[1] != 0;
    d.mass = data[2];
    d.inertia = data[3];
    d.a = data[4];
    d.b = data[5];
    d.track = data[6];
    d.max_steer = data[7];
    d.lean = data[8] != 0;
    std::copy_n(data + 9, 3, d.wheel_part.begin());
    d.detached = static_cast<unsigned>(data[12]);
    d.bent = data[13] != 0;
    std::copy_n(data + 14, 4, d.pressure.begin());
    for (int i = 0; i < 4; ++i) std::copy_n(data + 18 + i * 3, 3, d.stiffness[i].begin());
    std::copy_n(data + 30, 4, d.crush.begin());
    std::copy_n(data + 34, 4, d.energy.begin());
    std::copy_n(data + 38, 4, d.width_energy.begin());
    d.delta_v = data[42];
    d.max_delta_v = data[43];
    d.impacts = data[44];
    d.disabled = data[45] != 0;
    d.structural = data[46] != 0;
    d.length = data[47];
    d.width = data[48];
    d.version = data[49];
    if (!d.structural || length == physics_damage_input) {
        for (auto& face : d.stations) face.clear();
        return;
    }
    std::size_t at = physics_damage_input;
    for (auto& face : d.stations) {
        if (at == length || !(data[at] >= 2 && data[at] <= (length - at - 1) / 3)) {
            throw std::invalid_argument("Incomplete structural stations");
        }
        const auto count = static_cast<std::size_t>(data[at++]);
        face.assign(2 + (std::max<std::size_t>(count, 160) + crush_station_extra) * 3, 0);
        face[0] = double(count);
        std::copy_n(data + at, count * 3, face.begin() + 2);
        at += count * 3;
    }
}

int PhysicsWorld::contact_kind(Pair pair, PlaneVector normal) const {
    const auto& a = bodies_[pair.first];
    const auto& b = bodies_[pair.second];
    if ((a.damage && a.damage->pedestrian) || (b.damage && b.damage->pedestrian)) return 1;
    if (a.support || b.support || a.state[Loose] || b.state[Loose] || !a.state[InvMass] || !b.state[InvMass]) return 0;
    const double align = std::cos(a.state[Yaw] - b.state[Yaw]);
    const double along = std::abs(normal.x * std::cos(a.state[Yaw]) + normal.y * std::sin(a.state[Yaw]));
    if (along > 0.8 && align > 0.8) return 2;
    if (along > 0.8 && align < -0.8) return 3;
    return 4;
}

void PhysicsWorld::impact_damage(ContactRow& row, Pair pair, const SweepResult& hit, double energy, double impulse, bool sustained) {
    const std::size_t indices[]{pair.first, pair.second};
    int zones[2]{};
    double lx[2]{}, ly[2]{}, softness[2]{};
    for (int i = 0; i < 2; ++i) {
        const auto& body = bodies_[indices[i]];
        const auto& s = body.state;
        if (s[Static] || !s[InvMass] || !body.damage || !body.damage->enabled) continue;
        const double c = std::cos(s[Yaw]), sn = std::sin(s[Yaw]);
        const double dx = hit.x - s[X], dy = hit.y - s[Y];
        lx[i] = dx * c + dy * sn;
        ly[i] = -dx * sn + dy * c;
        const double x = lx[i] / (s[Length] / 2), y = ly[i] / (s[Width] / 2);
        zones[i] = std::abs(x) >= std::abs(y) ? (x >= 0 ? 0 : 1) : (y >= 0 ? 2 : 3);
        softness[i] = 1 / body.damage->stiffness[zones[i]][1];
    }
    const double total = softness[0] + softness[1], width = crush_width(hit.width);
    for (int i = 0; i < 2; ++i) {
        const auto index = indices[i];
        auto& body = bodies_[index];
        if (!softness[i] || body.damage->pedestrian) continue;
        auto& d = *body.damage;
        const auto zone = zones[i];
        const auto [a, b, maximum] = d.stiffness[zone];
        const double absorbed = std::max(0.0, energy * (total > 0 ? softness[i] / total : 1));
        d.energy[zone] += absorbed;
        d.width_energy[zone] += absorbed * width;
        const double effective = d.energy[zone] > 0 ? d.width_energy[zone] / d.energy[zone] : width;
        const double before = d.crush[zone];
        const double depth = d.energy[zone] > 0 ? std::max(0.0, (std::sqrt(2 * b * d.energy[zone] / effective) - a) / b) : 0;
        d.crush[zone] = std::min(maximum, std::max(before, depth));
        const double dv = sustained ? 0 : impulse * body.state[InvMass];
        if (!sustained) {
            d.delta_v = dv;
            d.max_delta_v = std::max(d.max_delta_v, dv);
            ++d.impacts;
        }
        const bool was_disabled = d.disabled;
        d.disabled = d.disabled || d.crush[0] / d.stiffness[0][2] > 0.15 || d.crush[1] / d.stiffness[1][2] > 0.45 ||
            d.crush[2] / d.stiffness[2][2] > 0.4 || d.crush[3] / d.stiffness[3][2] > 0.4 || d.max_delta_v > 8.5;
        const double fields[]{double(zone + 1), d.crush[zone] - before, absorbed, dv, double(d.disabled),
            double(d.disabled && !was_disabled)};
        std::copy_n(fields, 6, row.begin() + 29 + i * 6);
        d.changed = true;
        if (body.vehicle && d.disabled && !was_disabled) body.vehicle->control.disabled = true;
        if (d.structural && absorbed > 0) structural_damage(index, zone, lx[i], ly[i], hit.width, absorbed,
            sustained ? time_ : time_ + elapsed_);
    }
}

void PhysicsWorld::structural_damage(std::size_t index, int zone, double lx, double ly, double width, double energy, double time) {
    auto& body = bodies_[index];
    auto& d = *body.damage;
    if (d.stations[0].empty()) {
        for (int i = 0; i < 4; ++i) {
            const double extent = i < 2 ? d.width : d.length;
            const auto count = static_cast<std::size_t>(std::max(3.0, std::ceil(extent / 0.2) + 1));
            auto& face = d.stations[i];
            face.assign(2 + (std::max<std::size_t>(count, 160) + crush_station_extra) * 3, 0);
            face[0] = double(count);
            for (std::size_t j = 0; j < count; ++j) face[2 + j * 3] = -extent / 2 + extent * j / (count - 1);
        }
    }
    auto& station = d.stations[zone];
    const auto [a, b, maximum] = d.stiffness[zone];
    const double span = crush_width(width);
    deposit_structural_crush(station.data(), static_cast<std::size_t>(station[0]),
        {zone < 2 ? ly : lx, std::max(span, width) / 2, energy / span, a, b, maximum});
    if (!(station[1] > 0)) return;
    ++d.version;
    std::array<std::vector<double>, 4> profile;
    std::array<CrushFace, 4> faces{};
    for (int i = 0; i < 4; ++i) {
        const auto& source = d.stations[i];
        const auto count = static_cast<std::size_t>(source[0]);
        for (std::size_t j = 0; j < count; ++j) {
            profile[i].insert(profile[i].end(), {source[2 + j * 3], source[4 + j * 3]});
        }
        faces[i] = {profile[i].data(), count};
    }
    if (deform_) {
        auto shape = make_shape(reconstruct_crushed_outline(faces, d.length, d.width));
        if (!body.state[Convex]) body.shape = std::move(shape);
        d.geometry_changed = !body.state[Convex];
    }
    assess_structural_components(faces, {d.length, d.width, d.a, d.b, d.lean ? 0 : d.track, d.lean}, d.parts.data());
    d.parts_changed = true;
    for (unsigned wheel = 0; wheel < (d.lean ? 2u : 4u); ++wheel) {
        const auto at = structural_part_count + wheel * structural_corner_stride;
        const double crush = d.parts[at];
        if (crush >= 0.05) {
            const double residual = std::max(0.0, 1 - crush / 0.2);
            const double previous = d.pressure[wheel];
            if (previous < 0 || residual <= previous - 0.1 || (residual == 0 && previous > 0)) {
                d.pressure[wheel] = residual;
                if (auto* vehicle = bodies_[index].vehicle.get()) {
                    if (vehicle->starts.empty() && std::isnan(vehicle->fault_max_steer)) vehicle->fault_max_steer = d.max_steer;
                    vehicle->add_fault({0, double(1u << wheel), time, 0.3, residual, 0, 0});
                }
                const ContactRow event{4, double(index), double(wheel), time, residual};
                output_.insert(output_.end(), event.begin(), event.end());
            }
        }
        if (wheel < (d.lean ? 1u : 2u) && d.parts[at + 1] < 0.5 && !d.bent) {
            d.bent = true;
            if (auto* vehicle = bodies_[index].vehicle.get()) {
                if (vehicle->starts.empty() && std::isnan(vehicle->fault_max_steer)) vehicle->fault_max_steer = d.max_steer;
                vehicle->add_fault({2, 0, time, 0, 0.5, d.max_steer * 0.5, 0});
            }
            const ContactRow event{5, double(index), 0, time, d.max_steer * 0.5};
            output_.insert(output_.end(), event.begin(), event.end());
        }
        if (detach_ && d.parts[at + 2] && !(d.detached & (1u << wheel))) detach_wheel(index, wheel, time);
        if (auto* vehicle = bodies_[index].vehicle.get()) {
            const double loss = 1 - d.parts[at + 1];
            const bool detached = (d.detached & (1u << wheel)) != 0;
            const double side = d.lean ? 0 : wheel % 2 ? -1 : 1;
            vehicle->corners[wheel] = {-side * 0.035 * loss, 1 - 0.4 * loss, detached, loss != 0 || detached};
        }
    }
}

PhysicsWorld::Balance PhysicsWorld::measure(const Body& body) const {
    const auto& s = body.state;
    if (!s[InvMass]) return {};
    const double mass = 1 / s[InvMass], px = mass * s[VX], py = mass * s[VY];
    if (body.pole) {
        double energy = body.pole->kinetic_energy();
        if (const auto& mode = body.pole->bending()) {
            const auto& state = mode->state;
            const double x = state.angle.x - state.permanent.x, y = state.angle.y - state.permanent.y;
            energy += 0.5 * mode->material.stiffness * (x * x + y * y);
        }
        return {mass, energy, px, py, body.pole->angular_momentum_z() + (s[X] - origin_x_) * py - (s[Y] - origin_y_) * px};
    }
    if (body.guardrail_roll) {
        const auto& rigid = body.guardrail_roll->motion;
        return {mass, rigid.kinetic_energy(), px, py, rigid.angular_momentum_z() + (s[X] - origin_x_) * py - (s[Y] - origin_y_) * px};
    }
    if (body.released_wheel) {
        const auto& rigid = body.released_wheel->motion;
        return {mass, rigid.kinetic_energy(), px, py, rigid.angular_momentum_z() + (s[X] - origin_x_) * py - (s[Y] - origin_y_) * px};
    }
    const double inertia = s[InvInertia] ? 1 / s[InvInertia] : 0;
    const double spin = s[InvInertia] ? s[YawRate] / s[InvInertia] : 0;
    double energy = 0.5 * mass * (s[VX] * s[VX] + s[VY] * s[VY]) + 0.5 * inertia * s[YawRate] * s[YawRate];
    if (body.has_guardrail_suspension()) {
        const auto& v = *body.vehicle;
        if (v.has_corner_suspension()) {
            energy += v.corner_suspension_potential() + 0.5 * (v.sprung_mass() * v.heave.rate * v.heave.rate +
                v.spec.pitch_inertia * v.pitch_rate * v.pitch_rate + v.spec.roll_inertia * v.roll_rate * v.roll_rate);
            if (v.unsprung_wheels) {
                for (unsigned i = 0; i < v.corners.size(); ++i) {
                    const double speed = (*v.unsprung_wheels)[i].rate;
                    if (!v.corners[i].detached) energy += 0.5 * v.wheel_assembly_mass * speed * speed;
                }
            }
            if (v.wheel_spin) {
                for (unsigned i = 0; i < v.corners.size(); ++i) {
                    const double rate = v.wheel_spin->wheels[i].rate;
                    if (!v.corners[i].detached) energy += 0.5 * v.wheel_spin->spec.inertia * rate * rate;
                }
            }
        } else if (const auto& axles = v.axle_suspension) {
            const double front = v.heave.displacement - v.spec.a * v.pitch;
            const double rear = v.heave.displacement + v.spec.b * v.pitch;
            energy += 0.5 * (axles->front_stiffness * front * front + axles->rear_stiffness * rear * rear +
                v.spec.mass * v.heave.rate * v.heave.rate + v.spec.pitch_inertia * v.pitch_rate * v.pitch_rate +
                v.spec.roll_stiffness * v.roll * v.roll + v.spec.roll_inertia * v.roll_rate * v.roll_rate);
        } else {
            energy += 0.5 * (v.spec.pitch_stiffness * v.pitch * v.pitch + v.spec.pitch_inertia * v.pitch_rate * v.pitch_rate +
                v.spec.roll_stiffness * v.roll * v.roll + v.spec.roll_inertia * v.roll_rate * v.roll_rate);
        }
    }
    if (body.vehicle && body.vehicle->hitch_roll_axis_height) {
        const auto& v = *body.vehicle;
        energy += 0.5 * (v.spec.roll_inertia * v.roll_rate * v.roll_rate + v.spec.roll_stiffness * v.roll * v.roll);
    }
    if (body.vertical_hitch) energy += body.vertical_hitch->tractor_energy();
    if (body.articulation) {
        const auto& joint = articulations_[*body.articulation];
        if (body.id == bodies_[joint.pair.second].id) energy += hitch_yaw_cushion_energy(joint);
    }
    if (body.trailer_roll) {
        const auto pose = body.trailer_roll->state();
        const bool independent_roll = body.unsprung_tandem && (*body.unsprung_tandem)[0].roll &&
            pose.phase == TrailerRollPhase::suspension;
        energy += body.trailer_roll->energy(!independent_roll);
        if (independent_roll) {
            const auto& spec = *articulations_[*body.articulation].trailer_tandem->dynamics->unsprung;
            for (const auto& axle : *body.unsprung_tandem) {
                const double twist = pose.angle - axle.roll->angle;
                energy += 0.5 * spec.roll_inertia * axle.roll->rate * axle.roll->rate +
                    0.25 * body.trailer_roll->spec().stiffness * twist * twist;
            }
        }
        if (body.articulation) {
            const auto& joint = articulations_[*body.articulation];
            const auto& tractor = bodies_[joint.pair.first];
            if (tractor.vertical_hitch) energy += tractor.vertical_hitch->coupling_energy(*body.trailer_roll);
            if (joint.roll_hitch) {
                const double twist = pose.angle - (tractor.vehicle->roll + tractor_road_bank(joint));
                energy += joint.roll_hitch->energy(twist);
            }
        }
    }
    if (body.trailer_road_pitch && body.trailer_road_pitch->inverse_inertia) {
        const auto& pitch = *body.trailer_road_pitch;
        const double sprung_mass = pitch.sprung_inverse_mass ? 1 / pitch.sprung_inverse_mass : mass;
        energy += 0.5 * (sprung_mass * s[VZ] * s[VZ] + pitch.rate * pitch.rate / pitch.inverse_inertia);
        if (body.unsprung_tandem) {
            const auto& spec = *articulations_[*body.articulation].trailer_tandem->dynamics->unsprung;
            for (const auto& axle : *body.unsprung_tandem) energy += 0.5 * spec.mass_per_axle * axle.rate * axle.rate;
        }
    }
    return {mass, energy, px, py, spin + (s[X] - origin_x_) * py - (s[Y] - origin_y_) * px};
}

void PhysicsWorld::exchange(int kind, const Balance& before, const Balance& after) {
    exchanged_[kind] = true;
    for (std::size_t i = 0; i < before.size(); ++i) exchanges_[kind][i] += after[i] - before[i];
}

void PhysicsWorld::detach_wheel(std::size_t index, unsigned wheel, double time) {
    auto& body = bodies_[index];
    auto& s = body.state;
    auto& d = *body.damage;
    const auto [mass, diameter, width] = d.wheel_part;
    if (d.lean || !mass || d.mass - mass < d.mass * 0.5) return;
    const auto prior = accounting_ ? measure(body) : Balance{};
    double split[wheel_split_size]{s[X], s[Y], s[VX], s[VY], s[YawRate], std::cos(s[Yaw]), std::sin(s[Yaw]),
        wheel < 2 ? d.a : -d.b, (wheel % 2 ? -1 : 1) * d.track / 2, d.mass, d.inertia, mass, diameter, width};
    split_detached_wheel(split);
    d.mass = split[0];
    d.inertia = split[1];
    if (body.vehicle) {
        body.vehicle->spec.mass = d.mass;
        body.vehicle->spec.inertia = d.inertia;
    }
    s[InvMass] = 1 / d.mass;
    s[InvInertia] = 1 / d.inertia;
    s[VX] = split[2];
    s[VY] = split[3];
    d.detached |= 1u << wheel;

    Body loose;
    loose.id = body.id + u":wheel-" + wheel_names[wheel];
    loose.state = {split[6], split[7], s[Z], s[Yaw], split[8], split[9], 0, s[YawRate], diameter, width, diameter,
        1 / mass, 1 / split[10], 0, double(index), 1, s[Slide], 0};
    publish_detached_wheel(index, wheel, time, mass, std::move(loose), prior);
}

std::optional<std::array<double, wheel_split_size>> PhysicsWorld::guardrail_wheel_split(const Body& body, unsigned wheel) const noexcept {
    const auto& geometry = *body.guardrail_vehicle_geometry;
    if (wheel >= 4 || !geometry.wheel_assembly || body.vehicle->spec.lean || body.vehicle->corners[wheel].detached) {
        return std::nullopt;
    }
    const auto& s = body.state;
    const auto& spec = body.vehicle->spec;
    const double mass = geometry.wheel_assembly->mass;
    const double vehicle_mass = 1 / s[InvMass];
    if (!(mass > 0 && mass < vehicle_mass && std::isfinite(vehicle_mass) && s[InvInertia] > 0)) return std::nullopt;
    std::array<double, wheel_split_size> split{s[X], s[Y], s[VX], s[VY], s[YawRate], std::cos(s[Yaw]), std::sin(s[Yaw]),
        (wheel < 2 ? spec.a : -spec.b) - body.mass_center.x,
        (wheel % 2 ? -1 : 1) * spec.track / 2 - body.mass_center.y,
        vehicle_mass, 1 / s[InvInertia], mass, geometry.wheel_diameter, geometry.wheel_width};
    split_detached_wheel(split.data());
    if (!(split[0] > 0 && split[1] > 0 && split[10] > 0) ||
        !std::isfinite(1 / split[0]) || !std::isfinite(1 / split[1]) || !std::isfinite(1 / split[10]) ||
        !std::all_of(split.begin(), split.begin() + 11, [](double value) { return std::isfinite(value); })) return std::nullopt;
    return split;
}

void PhysicsWorld::separate_guardrail_wheel(std::size_t index, unsigned wheel, double time, double remaining_step) {
    auto& body = bodies_[index];
    const auto split = guardrail_wheel_split(body, wheel);
    if (!split) return;
    auto& s = body.state;
    auto& v = *body.vehicle;
    const auto& geometry = *body.guardrail_vehicle_geometry;
    const auto prior = accounting_ ? measure(body) : Balance{};
    const double mass = geometry.wheel_assembly->mass;
    const double wheel_yaw = s[Yaw] + (wheel < 2 ? v.steer : 0) + v.corners[wheel].toe;
    std::optional<ReleasedWheel> released_wheel;
    if (geometry.wheel_assembly->spatial_release && v.unsprung_wheels) {
        const auto tyre = guardrail_beam_vehicle_part(body, wheel).body;
        const double radius = geometry.wheel_diameter / 2;
        const auto& hub = (*v.unsprung_wheels)[wheel];
        const auto spin = v.wheel_spin ? v.wheel_spin->wheels[wheel] : VehicleWheelSpinState{};
        const double spin_inertia = v.wheel_spin ? v.wheel_spin->spec.inertia : 0.5 * mass * radius * radius;
        released_wheel.emplace(ReleasedWheel::Vector{(*split)[6], (*split)[7], tyre.z + radius - v.tyre_compression(wheel)},
            ReleasedWheel::Vector{(*split)[8], (*split)[9], s[VZ] + hub.rate}, wheel_yaw, spin, s[YawRate],
            geometry.wheel_diameter, geometry.wheel_width, mass, (*split)[10], spin_inertia,
            s[Z], s[Slide], std::max(0.0, v.spec.rolling), clock_origin_ + time);
        if (const auto& road = body.wheel_release_road) released_wheel->motion.set_road_surface(road->surface, road->segment);
    }
    const double ratio = mass / (*split)[0];
    const double longitudinal = (wheel < 2 ? v.spec.a : -v.spec.b) - body.mass_center.x;
    const double lateral = (wheel % 2 ? -1 : 1) * v.spec.track / 2 - body.mass_center.y;
    const double shift_x = -ratio * longitudinal, shift_y = -ratio * lateral;
    body.mass_center.x += shift_x;
    body.mass_center.y += shift_y;
    for (auto& active : campbell_contacts_) {
        if (!active.rail || !active.rail->dynamic || !active.rail->dynamic->vehicle_contact_point) continue;
        const auto target = active.rail->side == 0 ? active.pair.second : active.pair.first;
        if (target != index) continue;
        auto& witness = *active.rail->dynamic->vehicle_contact_point;
        witness.x -= shift_x;
        witness.y -= shift_y;
    }
    for (auto& active : guardrail_post_contacts_) {
        if (active.impact.pair.second != index) continue;
        active.witness.x -= shift_x;
        active.witness.y -= shift_y;
    }
    v.mass_center_x = body.mass_center.x;
    v.mass_center_y = body.mass_center.y;
    v.spec.mass = (*split)[0];
    v.spec.inertia = (*split)[1];
    v.corners[wheel].detached = v.corners[wheel].present = true;
    s[X] = (*split)[4];
    s[Y] = (*split)[5];
    s[VX] = (*split)[2];
    s[VY] = (*split)[3];
    s[InvMass] = 1 / (*split)[0];
    s[InvInertia] = 1 / (*split)[1];
    if (body.damage) {
        body.damage->mass = v.spec.mass;
        body.damage->inertia = v.spec.inertia;
        body.damage->detached |= 1u << wheel;
        body.damage->changed = true;
    }

    Body loose;
    loose.id = body.id + u":wheel-" + wheel_names[wheel];
    loose.guardrail_loose_wheel = true;
    loose.state = {(*split)[6], (*split)[7], s[Z], wheel_yaw, (*split)[8], (*split)[9], 0, s[YawRate],
        geometry.wheel_diameter, geometry.wheel_width, geometry.wheel_diameter,
        1 / mass, 1 / (*split)[10], 0, double(index), 1, s[Slide], 0};
    if (released_wheel) {
        loose.released_wheel = std::move(released_wheel);
        loose.sync_released_wheel();
    }
    const auto loose_index = bodies_.size();
    publish_detached_wheel(index, wheel, time, mass, std::move(loose), prior, true);
    if (remaining_step <= 0) return;
    auto& parent = bodies_[index];
    advance_rigid_bodies(parent.state.data(), 1, remaining_step);
    if (parent.has_guardrail_suspension()) {
        auto& suspension = *parent.vehicle;
        suspension.pitch += suspension.pitch_rate * remaining_step;
        suspension.roll += suspension.roll_rate * remaining_step;
        suspension.heave.displacement += suspension.heave.rate * remaining_step;
        suspension.advance_unsprung_wheels(remaining_step);
    }
    auto& detached = bodies_[loose_index];
    if (!detached.released_wheel) {
        advance_rigid_bodies(detached.state.data(), 1, remaining_step);
        return;
    }
    const auto before = accounting_ ? measure(detached) : Balance{};
    detached.released_wheel->motion.advance(remaining_step, clock_origin_ + time);
    detached.sync_released_wheel();
    if (accounting_) exchange(1, before, measure(detached));
}

void PhysicsWorld::publish_detached_wheel(std::size_t index, unsigned wheel, double time, double mass,
    Body loose, const Balance& prior, bool guardrail_release) {
    if (accounting_) {
        auto after = measure(bodies_[index]);
        const auto part = measure(loose);
        for (std::size_t i = 0; i < after.size(); ++i) after[i] += part[i];
        exchange(2, prior, after);
    }
    const auto find_body = [&] {
        return std::find_if(bodies_.begin(), bodies_.end(), [&](const Body& b) { return b.id == loose.id; });
    };
    auto existing = find_body();
    if (guardrail_release) {
        while (existing != bodies_.end()) {
            loose.id += u'#';
            existing = find_body();
        }
    }
    const auto slot = static_cast<std::size_t>(existing - bodies_.begin());
    ContactRow event{3, double(index), double(slot), time, double(wheel), mass};
    if (guardrail_release) {
        const auto& s = loose.state;
        event[6] = s[X]; event[7] = s[Y]; event[8] = s[Z];
        event[9] = s[VX]; event[10] = s[VY];
        if (const auto& wheel = loose.released_wheel) {
            const auto center = wheel->motion.center(), angular = wheel->motion.angular_velocity();
            event[11] = s[VZ];
            event[12] = 1;
            std::copy(center.begin(), center.end(), event.begin() + 13);
            std::copy(angular.begin(), angular.end(), event.begin() + 16);
        }
    }
    if (existing == bodies_.end()) bodies_.push_back(std::move(loose));
    else *existing = std::move(loose);
    output_.insert(output_.end(), event.begin(), event.end());
}

const std::vector<double>& PhysicsWorld::damage_changes() {
    changes_.clear();
    for (std::size_t i = 0; i < bodies_.size(); ++i) {
        auto& body = bodies_[i];
        if (!body.damage || !body.damage->changed) continue;
        auto& d = *body.damage;
        changes_.insert(changes_.end(), {double(i), d.mass, d.inertia, double(d.disabled), d.delta_v, d.max_delta_v, d.impacts,
            double(d.detached), double(d.bent), d.version, double(d.geometry_changed), double(d.parts_changed)});
        for (const auto* values : {&d.pressure, &d.crush, &d.energy, &d.width_energy}) {
            changes_.insert(changes_.end(), values->begin(), values->end());
        }
        for (const auto& station : d.stations) {
            const auto count = station.empty() ? 0 : static_cast<std::size_t>(station[0]);
            changes_.push_back(double(count));
            if (count) changes_.insert(changes_.end(), station.begin() + 2, station.begin() + 2 + count * 3);
        }
        if (d.geometry_changed) {
            changes_.push_back(double(body.shape.size()));
            for (const auto& piece : body.shape) {
                changes_.push_back(double(piece.vertices.size() / 2));
                changes_.insert(changes_.end(), piece.vertices.begin(), piece.vertices.end());
            }
        }
        if (d.parts_changed) changes_.insert(changes_.end(), d.parts.begin(), d.parts.end());
        d.changed = d.geometry_changed = d.parts_changed = false;
    }
    return changes_;
}

}  // namespace junction
