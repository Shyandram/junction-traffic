#include "guardrail_dynamics.h"
#include "spatial_vector.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>
#include <utility>

namespace junction {

bool GuardrailJointPlasticity::valid(double stiffness) const noexcept {
    return std::isfinite(stiffness) && std::isfinite(yield_force) && yield_force > 0 &&
        std::isfinite(yield_force / stiffness) && post_yield_stiffness >= 0 && post_yield_stiffness < stiffness;
}

bool GuardrailJointTensionSpec::valid() const noexcept {
    if (!(stiffness > 0 && std::isfinite(stiffness) && std::isfinite(1 / stiffness) && slack >= 0 && std::isfinite(slack))) return false;
    if (!failure_tension) return true;
    const double extension = *failure_tension / stiffness;
    return *failure_tension > 0 && extension > 0 && std::isfinite(slack + extension) &&
        std::isfinite(0.5 * *failure_tension * extension);
}

bool GuardrailTensionLink::valid() const noexcept {
    const double length = std::hypot(chord.x, chord.y);
    return law.valid() && length > 0 && std::isfinite(length);
}

double GuardrailTensionLink::extension(double difference, double length) const noexcept {
    const double installed = std::hypot(chord.x, chord.y);
    return difference * ((chord.y + difference) / (length + installed) + chord.y / (length + installed));
}

GuardrailJointTensionState GuardrailTensionLink::load(double difference) const noexcept {
    const double stretch = extension(difference, std::hypot(chord.x, chord.y + difference));
    const double loaded = std::max(0.0, stretch - law.slack);
    const double tension = law.stiffness * loaded;
    return {stretch, tension, 0.5 * tension * loaded};
}

double GuardrailTensionLink::average_transverse_force(double difference, double travel) const noexcept {
    const double start_y = chord.y + difference, end_y = start_y + travel;
    const double start_length = std::hypot(chord.x, start_y), end_length = std::hypot(chord.x, end_y);
    const double start = extension(difference, start_length) - law.slack;
    const double end = extension(difference + travel, end_length) - law.slack;
    const double high = std::max(start, end), low = std::min(start, end);
    if (high <= 0) return 0;
    // The secant of stored energy gives the mean force, even across slack take-up.
    const double stretch = low >= 0 ? high / 2 + low / 2 : (high / 2) * (high / (high - low));
    const double projection = (start_y + end_y) / (start_length + end_length);
    return law.stiffness * stretch * projection;
}

bool GuardrailPostCurve::valid() const noexcept {
    if (points.size() < 2 || points.front().displacement != 0 || points.front().force != 0 || !(points[1].force > 0)) return false;
    if (first_fracture_displacement && !(*first_fracture_displacement > 0 &&
        *first_fracture_displacement < points.back().displacement)) return false;
    for (std::size_t i = 1; i < points.size(); ++i) {
        const auto p = points[i];
        if (!(p.displacement > points[i - 1].displacement && p.force >= 0) || !std::isfinite(p.displacement) || !std::isfinite(p.force)) return false;
    }
    return unloading_stiffness() > 0 && std::isfinite(slope_bound()) && std::isfinite(work(0, points.back().displacement));
}

double GuardrailPostCurve::force(double displacement) const noexcept {
    if (displacement <= 0) return 0;
    const auto upper = std::upper_bound(points.begin(), points.end(), displacement,
        [](double d, const Point& point) { return d < point.displacement; });
    if (upper == points.end()) return points.back().force;
    const auto& lower = *(upper - 1);
    const double fraction = (displacement - lower.displacement) / (upper->displacement - lower.displacement);
    return lower.force + fraction * (upper->force - lower.force);
}

double GuardrailPostCurve::work(double from, double to) const noexcept {
    double energy = 0;
    double left_force = force(from);
    for (const auto right : points) {
        if (right.displacement <= from || right.displacement >= to) continue;
        energy += (right.displacement - from) * (left_force + right.force) / 2;
        from = right.displacement;
        left_force = right.force;
    }
    return energy + (to - from) * (left_force + force(to)) / 2;
}

double GuardrailPostCurve::unloading_stiffness() const noexcept {
    double stiffness = 0;
    for (std::size_t i = 1; i < points.size(); ++i) {
        const auto& a = points[i - 1];
        const auto& b = points[i];
        stiffness = std::max(stiffness, (b.force - a.force) / (b.displacement - a.displacement));
    }
    return stiffness;
}

double GuardrailPostCurve::elastic_displacement(double displacement, double peak, double stiffness) const noexcept {
    const double permanent = std::max(0.0, peak - force(peak) / stiffness);
    return std::max(0.0, std::abs(displacement) - permanent);
}

double GuardrailPostCurve::slope_bound() const noexcept {
    double bound = 0;
    for (std::size_t i = 1; i < points.size(); ++i) {
        const auto& a = points[i - 1];
        const auto& b = points[i];
        bound = std::max(bound, std::abs(b.force - a.force) / (b.displacement - a.displacement));
    }
    return bound;
}

std::optional<double> GuardrailPostCurve::first_displacement_at_force(double load) const noexcept {
    for (std::size_t i = 1; i < points.size(); ++i) {
        const auto& b = points[i];
        if (b.force < load) continue;
        const auto& a = points[i - 1];
        return a.displacement + (b.displacement - a.displacement) * ((load - a.force) / (b.force - a.force));
    }
    return std::nullopt;
}

bool ReleasedGuardrailBending::valid() const noexcept {
    if (!(stiffness > 0 && damping >= 0 && std::isfinite(stiffness + damping))) return false;
    return !plasticity || (plasticity->yield_moment > 0 && std::isfinite(plasticity->yield_moment / stiffness) &&
        plasticity->post_yield_stiffness >= 0 && plasticity->post_yield_stiffness < stiffness &&
        (!plasticity->fracture_work || (*plasticity->fracture_work > 0 && std::isfinite(*plasticity->fracture_work))));
}

void ReleasedGuardrailBending::update_plasticity(double angle, ReleasedGuardrailPlasticState& state) const noexcept {
    if (plasticity) {
        // The overstress is the elastic moment minus the kinematic backstress.
        // Return it to the signed yield surface and charge only permanent rotation as work.
        const double scale = (stiffness - plasticity->post_yield_stiffness) / stiffness;
        const double yield = plasticity->yield_moment;
        const double trial = stiffness * (angle - state.permanent_angle / scale);
        const double overstress = trial - std::clamp(trial, -yield, yield);
        const double increment = scale * (overstress / stiffness);
        state.permanent_angle += increment;
        state.dissipated_energy += yield * std::abs(increment);
    }
    state.angle = angle;
    state.moment = stiffness * (angle - state.permanent_angle);
}

void ReleasedGuardrailBending::update_plasticity(std::array<double, 3> increment, SpatialGuardrailPlasticState& state) const noexcept {
    using namespace spatial;
    state.angle = add(state.angle, increment);
    if (plasticity) {
        const double fraction = 1 - plasticity->post_yield_stiffness / stiffness;
        const auto trial = scale(sub(state.angle, scale(state.permanent_angle, 1 / fraction)), stiffness);
        const double excess = norm(trial) - plasticity->yield_moment;
        if (excess > 0) {
            const double plastic_turn = fraction * excess / stiffness;
            state.permanent_angle = add(state.permanent_angle, scale(trial, plastic_turn / (excess + plasticity->yield_moment)));
            state.dissipated_energy += plasticity->yield_moment * plastic_turn;
        }
    }
    state.moment = scale(sub(state.angle, state.permanent_angle), stiffness);
}

double ReleasedGuardrailBending::stored_energy(const SpatialGuardrailPlasticState& state) const noexcept {
    using namespace spatial;
    const auto elastic = sub(state.angle, state.permanent_angle);
    const double hardening = plasticity ? plasticity->post_yield_stiffness / (1 - plasticity->post_yield_stiffness / stiffness) : 0;
    return 0.5 * (stiffness * dot(elastic, elastic) + hardening * dot(state.permanent_angle, state.permanent_angle));
}

std::optional<PlaneVector> guardrail_surface_witness(const std::vector<PlaneVector>& outline,
    const std::vector<GuardrailSurfaceStation>& stations, PlaneVector previous) {
    std::optional<PlaneVector> witness;
    double deepest = -std::numeric_limits<double>::infinity();
    double nearest = std::numeric_limits<double>::infinity();
    for (std::size_t i = 0; i < outline.size(); ++i) {
        auto first = outline[i], second = outline[(i + 1) % outline.size()];
        if (second.x < first.x) std::swap(first, second);
        const double span = second.x - first.x;
        const double edge_slope = span > 0 ? (second.y - first.y) / span : 0;
        for (std::size_t j = 1; j < stations.size(); ++j) {
            const auto& left = stations[j - 1];
            const auto& right = stations[j];
            const double low = std::max(left.station, first.x);
            const double high = std::min(right.station, second.x);
            if (low > high) continue;
            const double spacing = right.station - left.station;
            const double bend = right.center - left.center;
            const double taper = right.half_width - left.half_width;
            const double from = (low - left.station) / spacing, to = (high - left.station) / spacing;
            const auto consider = [&](double fraction) {
                const double x = left.station + fraction * spacing;
                const double y = span > 0 ? first.y + (x - first.x) * edge_slope : std::max(first.y, second.y);
                const double smooth = fraction * fraction * (3 - 2 * fraction);
                const double gap = y - (left.center + bend * smooth - left.half_width - taper * fraction);
                const double distance = std::hypot(x - previous.x, y - previous.y);
                constexpr double tie = 1e-10;
                if (gap > deepest + tie || (gap >= deepest - tie && distance < nearest)) {
                    witness = PlaneVector{x, y};
                    deepest = gap;
                    nearest = distance;
                }
            };
            consider(from);
            consider(to);
            consider(std::clamp((previous.x - left.station) / spacing, from, to));
            // Along a straight vehicle edge the gap is cubic between adjacent supports.
            if (bend == 0) continue;
            const double root_term = 1 - 4 * (edge_slope * spacing + taper) / (6 * bend);
            if (!(root_term > 0 && root_term < 1)) continue;
            const double root = std::sqrt(root_term);
            for (const double stationary : {(1 - root) / 2, (1 + root) / 2}) {
                if (stationary > from && stationary < to) consider(stationary);
            }
        }
    }
    return witness;
}

namespace {

struct MidpointStep {
    std::vector<double> velocities;
    double force = 0, vehicle_velocity = 0, compression = 0;
    double tangent_force = 0, tangent_velocity = 0, slip = 0;
};

struct PlasticFlow { double offset_increment = 0, force_correction = 0; };

PlasticFlow plastic_flow(double displacement, double travel, double stiffness, double yield, double loading, double offset) {
    if (travel == 0) return {};
    const double scale = (stiffness - loading) / stiffness;
    const double backstress = loading * (offset / scale);
    const double stress = std::clamp(stiffness * (displacement - offset) - backstress, -yield, yield);
    const double yield_travel = (std::copysign(yield, travel) - stress) / stiffness;
    if (std::abs(travel) <= std::abs(yield_travel)) return {};
    const double plastic_travel = travel - yield_travel;
    const double increment = scale * plastic_travel;
    // Integrate the bilinear force over the span. The work is the change in
    // elastic and hardening energy plus yield_force times plastic travel.
    return {increment, -0.5 * stiffness * increment * (plastic_travel / travel)};
}

PlasticFlow plastic_flow(const GuardrailDynamicSection& section, double travel) {
    if (!section.plastic) return {};
    const auto& plastic = *section.plastic;
    return plastic_flow(section.displacement, travel, section.stiffness,
        plastic.yield_force, plastic.post_yield_stiffness, plastic.offset);
}

PlasticFlow joint_flow(const GuardrailDynamicSection& a, const GuardrailDynamicSection& b, double stiffness, double travel) {
    if (!a.next_joint_plastic || stiffness <= 0) return {};
    const auto& joint = *a.next_joint_plastic;
    return plastic_flow(a.displacement - b.displacement, travel, stiffness, joint.law.yield_force,
        joint.law.post_yield_stiffness, joint.state.permanent_offset);
}

struct PostFlow { double peak = 0, force_correction = 0, dissipated = 0; };

PostFlow post_flow(const GuardrailDynamicSection& section, double travel) {
    if (!section.post_loading) return {};
    const auto& loading = *section.post_loading;
    const double end = section.displacement + travel;
    const double peak = std::max(loading.peak, std::abs(end));
    const auto& curve = *loading.curve;
    const double stiffness = section.post_stiffness;
    const double start_elastic = curve.elastic_displacement(section.displacement, loading.peak, stiffness);
    const double entry_elastic = curve.elastic_displacement(std::min(std::abs(end), loading.peak), loading.peak, stiffness);
    const double elastic_work = 0.5 * stiffness * (entry_elastic - start_elastic) * (entry_elastic + start_elastic);
    const double envelope_work = curve.work(loading.peak, peak);
    double average;
    if (peak == loading.peak && ((start_elastic > 0 && entry_elastic > 0 && section.displacement * end > 0) || end == section.displacement)) {
        average = std::copysign(0.5 * stiffness * (start_elastic + entry_elastic), section.displacement);
    } else {
        average = (elastic_work + envelope_work) / (end - section.displacement);
    }
    // The unloading slope bounds every rising tangent. As the envelope advances,
    // the stress-free range can grow and the lost work is never returned.
    const double new_elastic = curve.force(peak) / stiffness;
    const double damage = peak == loading.peak ? 0 :
        envelope_work - 0.5 * stiffness * (new_elastic - entry_elastic) * (new_elastic + entry_elastic);
    return {peak, average - stiffness * (section.displacement + travel / 2), std::max(0.0, damage)};
}

MidpointStep elastic_midpoint(const std::vector<GuardrailDynamicSection>& sections, const std::vector<double>& joints,
    double dt, const GuardrailDynamicContact* contact, const std::vector<double>& force_corrections) {
    const auto count = sections.size();
    const double half = dt / 2;
    MidpointStep step{std::vector<double>(count)};
    std::vector<double> pivot(count), lower(count), response(contact ? count : 0);
    if (contact) {
        for (const auto& point : contact->load) {
            if (point.projection != 0) response[point.section] += half * point.projection;
        }
    }
    // Factor M + h*C/2 + h²*K/4. Both the unforced velocity and the contact's
    // unit-force response use the same tridiagonal factors.
    for (std::size_t i = 0; i < count; ++i) {
        const auto& section = sections[i];
        const double left = i == 0 ? 0 : joints[i - 1];
        const double right = i + 1 == count ? 0 : joints[i];
        const double support = section.post_stiffness + section.stiffness;
        double elastic = support * section.displacement;
        if (section.plastic) elastic -= section.stiffness * section.plastic->offset;
        if (!force_corrections.empty()) elastic += force_corrections[i];
        if (left > 0) {
            const auto& previous = sections[i - 1];
            double extension = section.displacement - previous.displacement;
            if (previous.next_joint_plastic) extension += previous.next_joint_plastic->state.permanent_offset;
            elastic += left * extension;
        }
        if (right > 0) {
            double extension = section.displacement - sections[i + 1].displacement;
            if (section.next_joint_plastic) extension -= section.next_joint_plastic->state.permanent_offset;
            elastic += right * extension;
        }
        const double off = -half * (half * left);
        pivot[i] = section.mass + half * section.damping + half * (half * (support + left + right));
        step.velocities[i] = section.mass * section.velocity - half * elastic;
        if (left > 0) {
            lower[i] = off / pivot[i - 1];
            pivot[i] -= lower[i] * off;
            step.velocities[i] -= lower[i] * step.velocities[i - 1];
            if (contact) response[i] -= lower[i] * response[i - 1];
        }
        if (!(pivot[i] > 0) || !std::isfinite(pivot[i]) || !std::isfinite(step.velocities[i])) {
            throw std::overflow_error("Guardrail midpoint system exceeds the numeric range");
        }
    }
    for (std::size_t i = count; i-- > 0;) {
        step.velocities[i] /= pivot[i];
        if (contact) response[i] /= pivot[i];
        if (i + 1 < count) {
            step.velocities[i] -= lower[i + 1] * step.velocities[i + 1];
            if (contact) response[i] -= lower[i + 1] * response[i + 1];
        }
    }
    if (!contact) return step;

    double rail_velocity = 0, rail_response = 0;
    for (const auto& point : contact->load) {
        if (point.projection == 0) continue;
        rail_velocity += point.projection * step.velocities[point.section];
        rail_response += point.projection * response[point.section];
    }
    const double vehicle_response = half / contact->effective_mass;
    const double free_compression = contact->compression + half * (contact->approach_velocity - rail_velocity);
    const double normal_compliance = 1 / contact->stiffness + half * (vehicle_response + rail_response);
    step.force = std::max(0.0, free_compression) / normal_compliance;
    double vehicle_reaction = vehicle_response * step.force;
    double rail_force = step.force;
    if (const auto& friction = contact->friction) {
        const double ratio = friction->rail_projection_ratio;
        const double cross_response = half * friction->cross_inverse_mass;
        const double tangent_response = half * friction->inverse_mass;
        const double relative_cross = cross_response + ratio * rail_response;
        const double relative_tangent = tangent_response + ratio * ratio * rail_response;
        const double free_slip = friction->velocity - ratio * rail_velocity;
        const double slip_under_normal_load = free_slip - relative_cross * step.force;
        if (step.force > 0) {
            // Use velocity regularization scaled to the midpoint mobility. An isolated sliding
            // degree of freedom stops without reversing when the Coulomb limit permits it.
            const double tangent_compliance = 2 * relative_tangent -
                half * relative_cross * relative_cross / normal_compliance;
            const double regularized_force = slip_under_normal_load / tangent_compliance;
            const double regularized_normal = step.force - half * relative_cross * regularized_force / normal_compliance;
            if (regularized_normal > 0 && std::abs(regularized_force) / regularized_normal <= friction->force_ratio) {
                step.force = regularized_normal;
                step.tangent_force = regularized_force;
            } else {
                const double sliding_ratio = std::copysign(friction->force_ratio, slip_under_normal_load);
                step.force = free_compression / (normal_compliance + half * relative_cross * sliding_ratio);
                step.tangent_force = sliding_ratio * step.force;
            }
        }
        vehicle_reaction = vehicle_response * step.force + cross_response * step.tangent_force;
        rail_force = step.force + ratio * step.tangent_force;
        step.tangent_velocity = friction->velocity - cross_response * step.force - tangent_response * step.tangent_force;
        step.slip = step.tangent_velocity - ratio * (rail_velocity + rail_response * rail_force);
    }
    step.vehicle_velocity = contact->approach_velocity - vehicle_reaction;
    step.compression = contact->compression + dt * (step.vehicle_velocity - rail_velocity - rail_response * rail_force);
    for (std::size_t i = 0; i < count; ++i) step.velocities[i] += response[i] * rail_force;
    return step;
}

MidpointStep midpoint(const std::vector<GuardrailDynamicSection>& sections, const std::vector<double>& joints,
    double dt, const GuardrailDynamicContact* contact) {
    auto step = elastic_midpoint(sections, joints, dt, contact, {});
    if (std::none_of(sections.begin(), sections.end(), [](const auto& section) {
        return section.plastic || section.post_loading || section.next_joint_plastic || section.next_joint_tension;
    })) return step;
    std::vector<double> correction(sections.size()), proposed(sections.size());
    for (int iteration = 0; iteration < 16; ++iteration) {
        for (std::size_t i = 0; i < sections.size(); ++i) {
            const double travel = dt * step.velocities[i];
            proposed[i] = plastic_flow(sections[i], travel).force_correction + post_flow(sections[i], travel).force_correction;
        }
        for (std::size_t i = 0; i < joints.size(); ++i) {
            const auto& section = sections[i];
            if (!section.next_joint_plastic && !section.next_joint_tension) continue;
            const double travel = dt * (step.velocities[i] - step.velocities[i + 1]);
            double force = joint_flow(section, sections[i + 1], joints[i], travel).force_correction;
            if (section.next_joint_tension) {
                force += section.next_joint_tension->average_transverse_force(section.displacement - sections[i + 1].displacement, travel);
            }
            proposed[i] += force;
            proposed[i + 1] -= force;
        }
        bool changed = false;
        for (std::size_t i = 0; i < sections.size(); ++i) {
            changed |= std::abs(proposed[i] - correction[i]) > 1e-12 * std::max(1.0, std::abs(proposed[i]));
        }
        if (!changed) return step;
        correction.swap(proposed);
        step = elastic_midpoint(sections, joints, dt, contact, correction);
    }
    // The phase bound keeps the inelastic correction contractive.
    throw std::runtime_error("Guardrail support response did not converge");
}

void apply(std::vector<GuardrailDynamicSection>& sections, const std::vector<double>& joints, const MidpointStep& step, double dt, double offset,
    GuardrailDynamicStep& result) {
    for (std::size_t i = 0; i < joints.size(); ++i) {
        auto& section = sections[i];
        if (!section.next_joint_plastic) continue;
        const double travel = dt * (step.velocities[i] - step.velocities[i + 1]);
        const double flow = joint_flow(section, sections[i + 1], joints[i], travel).offset_increment;
        auto& joint = *section.next_joint_plastic;
        const double work = joint.law.yield_force * std::abs(flow);
        joint.state.permanent_offset += flow;
        joint.state.dissipated_energy += work;
        result.plastic_work_j += work;
        result.support_dissipation += work;
    }
    for (std::size_t i = 0; i < sections.size(); ++i) {
        const auto v = step.velocities[i];
        auto& section = sections[i];
        const double travel = dt * v;
        const double flow = plastic_flow(section, travel).offset_increment;
        const double work = section.plastic ? section.plastic->yield_force * std::abs(flow) : 0;
        const auto post = post_flow(section, travel);
        if (section.plastic) section.plastic->offset += flow;
        const double before = section.displacement;
        section.displacement += travel;
        if (section.post_loading) {
            // Keep the history consistent with the committed displacement, including a rounded fused update.
            auto& loading = *section.post_loading;
            const auto onset = loading.curve->first_fracture_displacement;
            const double reached = std::abs(section.displacement);
            if (onset && loading.peak < *onset && reached >= *onset) {
                // The committed midpoint trajectory drifts at a constant speed over this interval.
                const double crossing = std::copysign(*onset, section.displacement);
                const double fraction = (crossing - before) / (section.displacement - before);
                result.post_cracks.push_back({i, offset + dt * fraction, *onset, loading.curve->force(*onset)});
            }
            loading.peak = std::max(post.peak, reached);
        }
        result.plastic_work_j += work;
        result.support_dissipation += dt * section.damping * v * v + work + post.dissipated;
        section.velocity = 2 * v - section.velocity;
    }
}

GuardrailDynamicStep advance_span(std::vector<GuardrailDynamicSection>& sections,
    const std::vector<double>& joints, double dt, GuardrailDynamicContact* contact,
    const GuardrailSupportLimit& support_limit) {
    GuardrailDynamicStep result;
    const auto commit = [&](const MidpointStep& step, double span, double offset = 0) {
        const auto before = support_limit && !result.support_limit_reached ? sections : std::vector<GuardrailDynamicSection>{};
        apply(sections, joints, step, span, offset, result);
        if (!before.empty() && support_limit(before, sections, span)) result.support_limit_reached = true;
    };
    if (!contact) {
        commit(midpoint(sections, joints, dt, nullptr), dt);
        return result;
    }
    double projected_velocity = 0;
    for (const auto& point : contact->load) {
        if (point.projection == 0) continue;
        projected_velocity += point.projection * sections[point.section].velocity;
    }
    if (contact->compression == 0 && contact->approach_velocity <= projected_velocity) {
        commit(midpoint(sections, joints, dt, nullptr), dt);
        result.vehicle_travel = dt * contact->approach_velocity;
        if (contact->friction) result.tangent_travel = dt * contact->friction->velocity;
        result.release_time = 0;
        return result;
    }

    double span = dt;
    auto step = midpoint(sections, joints, dt, contact);
    if (step.compression <= 0) {
        // Locate the first unloaded state within this substep. Only the rail moves under
        // the structural forces during the remainder after the contact spring opens.
        double lower = 0;
        for (int i = 0; i < 40; ++i) {
            const double trial = lower + (span - lower) / 2;
            auto next = midpoint(sections, joints, trial, contact);
            if (next.compression > 0) lower = trial;
            else {
                span = trial;
                step = std::move(next);
            }
        }
        result.release_time = span;
    }
    commit(step, span);
    result.contact_dissipation = result.support_dissipation;
    result.contact_plastic_work_j = result.plastic_work_j;
    result.impulse = span * step.force;
    result.vehicle_travel = span * step.vehicle_velocity;
    if (auto& friction = contact->friction) {
        result.tangent_impulse = span * step.tangent_force;
        result.tangent_travel = span * step.tangent_velocity;
        result.contact_dissipation += std::max(0.0, result.tangent_impulse * step.slip);
        friction->velocity = 2 * step.tangent_velocity - friction->velocity;
    }
    contact->approach_velocity = 2 * step.vehicle_velocity - contact->approach_velocity;
    result.peak_compression = std::max(contact->compression, step.compression);
    contact->compression = std::max(0.0, step.compression);
    if (span < dt) {
        const double remaining = dt - span;
        commit(midpoint(sections, joints, remaining, nullptr), remaining, span);
        result.vehicle_travel += remaining * contact->approach_velocity;
        if (contact->friction) result.tangent_travel += remaining * contact->friction->velocity;
    }
    return result;
}

void append_post_cracks(GuardrailDynamicStep& total, const GuardrailDynamicStep& part, double offset) {
    for (auto crack : part.post_cracks) {
        crack.time += offset;
        total.post_cracks.push_back(crack);
    }
}

}  // namespace

GuardrailDynamicStep advance_guardrail_dynamics(std::vector<GuardrailDynamicSection>& sections,
    const std::vector<double>& joints, double dt, GuardrailDynamicContact* contact,
    const GuardrailSupportLimit& support_limit) {
    const auto nonnegative = [](double value) { return std::isfinite(value) && value >= 0; };
    if (sections.empty() || joints.size() != sections.size() - 1 || !(dt > 0) || !std::isfinite(dt) ||
        !std::all_of(joints.begin(), joints.end(), nonnegative)) {
        throw std::invalid_argument("Guardrail dynamics requires adjacent joints and a positive time step");
    }

    double structural_rate = 0;
    for (std::size_t i = 0; i < sections.size(); ++i) {
        const auto& section = sections[i];
        if (!(section.mass > 0) || !std::isfinite(1 / section.mass) || !std::isfinite(section.mass) ||
            !nonnegative(section.stiffness) || !nonnegative(section.post_stiffness) || !nonnegative(section.damping) ||
            !std::isfinite(section.displacement) || !std::isfinite(section.velocity)) {
            throw std::invalid_argument("Invalid guardrail section mass, support or state");
        }
        if (section.plastic) {
            const auto& plastic = *section.plastic;
            if (!nonnegative(plastic.yield_force) || !nonnegative(plastic.post_yield_stiffness) ||
                !(plastic.post_yield_stiffness < section.stiffness) || !std::isfinite(plastic.offset)) {
                throw std::invalid_argument("Invalid guardrail yield force, post-yield stiffness or plastic offset");
            }
        }
        const double left = i == 0 ? 0 : joints[i - 1];
        const double right = i + 1 == sections.size() ? 0 : joints[i];
        if (const auto& joint = section.next_joint_plastic; joint &&
            (!joint->law.valid(right) || !std::isfinite(joint->state.permanent_offset) || !nonnegative(joint->state.dissipated_energy))) {
            throw std::invalid_argument("Invalid guardrail joint yield force, post-yield stiffness or history");
        }
        if (const auto& tension = section.next_joint_tension; tension && (right <= 0 || !tension->valid())) {
            throw std::invalid_argument("Invalid guardrail tension link or installation chord");
        }
        const auto stiffness_bound = [](const GuardrailDynamicSection& owner) {
            return owner.next_joint_tension ? owner.next_joint_tension->law.stiffness : 0;
        };
        const double tension_left = i == 0 ? 0 : stiffness_bound(sections[i - 1]);
        const double tension_right = stiffness_bound(section);
        double post_slope = section.post_stiffness;
        if (const auto& post = section.post_loading) {
            if (!post->curve || !post->curve->valid() || !std::isfinite(post->peak) || post->peak < std::abs(section.displacement)) {
                throw std::invalid_argument("Invalid guardrail post curve or peak deflection");
            }
            post_slope = std::max(post_slope, post->curve->slope_bound());
        }
        structural_rate = std::max(structural_rate,
            (section.stiffness + post_slope + 2 * (left + right + tension_left + tension_right)) / section.mass);
    }

    double contact_rate = 0;
    if (contact) {
        if (!(contact->effective_mass > 0 && contact->stiffness > 0) || !std::isfinite(contact->effective_mass) ||
            !std::isfinite(contact->stiffness) || !std::isfinite(1 / contact->effective_mass) ||
            !std::isfinite(1 / contact->stiffness) || !nonnegative(contact->compression) ||
            !std::isfinite(contact->approach_velocity) || !(contact->load_scale > 0) || !std::isfinite(contact->load_scale)) {
            throw std::invalid_argument("Invalid guardrail contact mass, stiffness or state");
        }
        double total_projection = 0, scaled_projection = 0;
        for (const auto& point : contact->load) {
            if (point.projection == 0) continue;
            if (point.section >= sections.size() || !std::isfinite(point.projection)) {
                throw std::invalid_argument("Invalid guardrail load point");
            }
            const double projection = point.projection / contact->load_scale;
            total_projection += contact->orthogonal_load ? projection * projection : std::abs(projection);
            scaled_projection += std::abs(point.projection) / std::sqrt(sections[point.section].mass);
        }
        if (!(total_projection > 0 && total_projection <= 1 + 1e-12)) {
            throw std::invalid_argument("Guardrail load must project a nonzero fraction of the vehicle normal");
        }
        contact_rate = contact->stiffness * (1 / contact->effective_mass + scaled_projection * scaled_projection);
        if (const auto& friction = contact->friction) {
            const double mobility_limit = std::sqrt(friction->inverse_mass) / std::sqrt(contact->effective_mass);
            if (!nonnegative(friction->force_ratio) || !(friction->inverse_mass > 0) || !std::isfinite(friction->inverse_mass) ||
                !std::isfinite(friction->velocity) || !std::isfinite(friction->rail_projection_ratio) ||
                !std::isfinite(friction->cross_inverse_mass) || std::abs(friction->cross_inverse_mass) > mobility_limit * (1 + 1e-12)) {
                throw std::invalid_argument("Invalid guardrail friction coefficient or tangent mobility");
            }
        }
    }

    // Midpoint is stable for the elastic modes. Limit their phase advance per span
    // to resolve the force history and avoid stepping across a whole pulse at once.
    constexpr double phase_limit = 0.1;
    const double spans = std::max(1.0, std::ceil(dt * std::sqrt(structural_rate + contact_rate) / phase_limit));
    if (!std::isfinite(spans) || spans >= static_cast<double>(std::numeric_limits<std::size_t>::max())) {
        throw std::overflow_error("Guardrail dynamic substep count exceeds the numeric range");
    }
    const auto count = static_cast<std::size_t>(spans);
    if (count == 1) return advance_span(sections, joints, dt, contact, support_limit);

    GuardrailDynamicStep total;
    const double h = dt / spans;
    for (std::size_t i = 0; i < count; ++i) {
        const auto step = advance_span(sections, joints, h, total.release_time ? nullptr : contact, support_limit);
        total.support_limit_reached |= step.support_limit_reached;
        total.impulse += step.impulse;
        total.support_dissipation += step.support_dissipation;
        total.contact_dissipation += step.contact_dissipation;
        total.plastic_work_j += step.plastic_work_j;
        total.contact_plastic_work_j += step.contact_plastic_work_j;
        total.peak_compression = std::max(total.peak_compression, step.peak_compression);
        append_post_cracks(total, step, i * h);
        total.vehicle_travel += contact && total.release_time ? h * contact->approach_velocity : step.vehicle_travel;
        total.tangent_impulse += step.tangent_impulse;
        total.tangent_travel += contact && contact->friction && total.release_time
            ? h * contact->friction->velocity : step.tangent_travel;
        if (step.release_time) total.release_time = i * h + *step.release_time;
    }
    return total;
}

GuardrailDynamicStep advance_guardrail_contact_to_edge(std::vector<GuardrailDynamicSection>& sections,
    const std::vector<double>& joints, double dt, GuardrailDynamicContact& contact,
    const std::function<bool(double, double, double)>& beyond_edge, const GuardrailSupportLimit& support_limit) {
    if (!(dt > 0) || !std::isfinite(dt)) throw std::invalid_argument("Guardrail edge tracking requires a positive time step");
    const auto cut_at_edge = [&](GuardrailDynamicStep result, double span) {
        const double remaining = dt - span;
        if (remaining > 0) {
            const auto rest = advance_guardrail_dynamics(sections, joints, remaining, nullptr, support_limit);
            result.support_limit_reached |= rest.support_limit_reached;
            result.support_dissipation += rest.support_dissipation;
            result.plastic_work_j += rest.plastic_work_j;
            append_post_cracks(result, rest, span);
            result.vehicle_travel += remaining * contact.approach_velocity;
            if (contact.friction) result.tangent_travel += remaining * contact.friction->velocity;
        }
        result.edge_spring_loss = contact.spring_energy();
        result.contact_dissipation += result.edge_spring_loss;
        contact.compression = 0;
        result.release_time.reset();
        result.edge_time = span;
        return result;
    };
    if (beyond_edge(0, 0, 0)) {
        if (!(contact.compression >= 0 && contact.stiffness > 0) || !std::isfinite(contact.compression) ||
            !std::isfinite(contact.stiffness) || !std::isfinite(contact.approach_velocity)) {
            throw std::invalid_argument("Invalid guardrail edge contact spring or approach velocity");
        }
        return cut_at_edge({}, 0);
    }

    const auto initial_sections = sections;
    const auto initial_contact = contact;
    auto result = advance_guardrail_dynamics(sections, joints, dt, &contact, support_limit);
    const auto edge_reached = [&](const GuardrailDynamicStep& step, double trial) {
        const double loaded = step.release_time.value_or(trial);
        const double coast = trial - loaded;
        const double tangent_velocity = contact.friction ? contact.friction->velocity : 0;
        return beyond_edge(loaded, step.vehicle_travel - coast * contact.approach_velocity,
            step.tangent_travel - coast * tangent_velocity);
    };
    if (!edge_reached(result, dt)) return result;

    double lower = 0, upper = result.release_time.value_or(dt);
    if (upper <= 0) return result;
    for (int i = 0; i < 24; ++i) {
        const double trial = lower + (upper - lower) / 2;
        sections = initial_sections;
        contact = initial_contact;
        const auto step = advance_guardrail_dynamics(sections, joints, trial, &contact);
        if (edge_reached(step, trial)) upper = trial;
        else lower = trial;
    }
    sections = initial_sections;
    contact = initial_contact;
    result = advance_guardrail_dynamics(sections, joints, upper, &contact, support_limit);
    return cut_at_edge(result, upper);
}

}  // namespace junction
