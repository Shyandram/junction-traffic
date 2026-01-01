#include "world.h"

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
    if (a.state[Loose] || b.state[Loose] || !a.state[InvMass] || !b.state[InvMass]) return 0;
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
    const double inertia = s[InvInertia] ? 1 / s[InvInertia] : 0;
    const double spin = s[InvInertia] ? s[YawRate] / s[InvInertia] : 0;
    const double energy = 0.5 * mass * (s[VX] * s[VX] + s[VY] * s[VY]) + 0.5 * inertia * s[YawRate] * s[YawRate];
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
    if (accounting_) {
        auto after = measure(body);
        const auto part = measure(loose);
        for (std::size_t i = 0; i < after.size(); ++i) after[i] += part[i];
        exchange(2, prior, after);
    }
    const auto existing = std::find_if(bodies_.begin(), bodies_.end(), [&](const Body& b) { return b.id == loose.id; });
    const auto slot = static_cast<std::size_t>(existing - bodies_.begin());
    if (existing == bodies_.end()) bodies_.push_back(std::move(loose));
    else *existing = std::move(loose);
    const ContactRow event{3, double(index), double(slot), time, double(wheel), mass};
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
