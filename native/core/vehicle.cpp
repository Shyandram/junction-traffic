#include "vehicle.h"

#include "body.h"
#include "spatial_vector.h"
#include "wheel.h"

#include <algorithm>
#include <cmath>
#include <limits>

namespace junction {
namespace {

constexpr double gravity = 9.81;
constexpr double air = 1.225;
constexpr double low_speed = 1.2;
constexpr double relax_length = 0.45;
constexpr double front_roll_share = 0.55;
constexpr double detached_mu = 0.5;

double sign(double x) { return x > 0 ? 1 : x < 0 ? -1 : 0; }

using spatial::Vector;

struct RollingPatch {
    Vector arm{};
    double radius = 0, force_response = 0, force_limit = 0, brake_limit = 0;
    double traction = 0, braking = 0;
};

void solve_rolling_patches(VehicleWheelSpin& spin, std::array<RollingPatch, 4>& patches, Vector& rates,
    double inverse_mass, double inverse_yaw_inertia) noexcept {
    const double inverse_wheel_inertia = 1 / spin.spec.inertia;
    for (unsigned iteration = 0; iteration < 16; ++iteration) {
        double change = 0;
        for (unsigned i = 0; i < patches.size(); ++i) {
            auto& patch = patches[i];
            if (!(patch.radius > 0)) continue;
            auto& wheel = spin.wheels[i];
            const double mobility = inverse_mass + patch.arm[2] * patch.arm[2] * inverse_yaw_inertia +
                patch.radius * patch.radius * inverse_wheel_inertia;
            const double slip = patch.radius * wheel.rate - spatial::dot(patch.arm, rates);
            const double free_slip = slip + mobility * patch.traction;
            const double traction = std::clamp(patch.force_response * free_slip / (1 + mobility * patch.force_response),
                -patch.force_limit, patch.force_limit);
            const double impulse = traction - patch.traction;
            patch.traction = traction;
            rates[0] += inverse_mass * patch.arm[0] * impulse;
            rates[1] += inverse_mass * patch.arm[1] * impulse;
            rates[2] += inverse_yaw_inertia * patch.arm[2] * impulse;
            wheel.rate -= inverse_wheel_inertia * patch.radius * impulse;
            const double braking = std::clamp(patch.braking - spin.spec.inertia * wheel.rate,
                -patch.brake_limit, patch.brake_limit);
            const double axle_impulse = braking - patch.braking;
            patch.braking = braking;
            wheel.rate += inverse_wheel_inertia * axle_impulse;
            change = std::max({change, std::abs(impulse), std::abs(axle_impulse) / patch.radius});
        }
        if (change < 1e-9) break;
    }
}

struct CornerSupport {
    Vector arm;
    double stiffness, damping, preload;
};

CornerSupport corner_support(const VehicleState& v, unsigned corner, double weight) noexcept {
    const auto& springs = *v.axle_suspension;
    const bool front = corner < 2;
    const double x = front ? v.spec.a : -v.spec.b;
    const double y = (corner % 2 ? -1 : 1) * v.spec.track / 2;
    const double axle_share = (front ? v.spec.b : v.spec.a) / (v.spec.a + v.spec.b);
    return {{1, v.mass_center_x - x, y - v.mass_center_y},
        0.5 * (front ? springs.front_stiffness : springs.rear_stiffness),
        0.5 * (front ? springs.front_damping : springs.rear_damping), 0.5 * axle_share * weight};
}

double supported_weight(const VehicleState& v) noexcept {
    const auto released = std::count_if(v.corners.begin(), v.corners.end(), [](const auto& corner) { return corner.detached; });
    return (v.spec.mass + released * v.wheel_assembly_mass) * gravity * std::max(0.0, std::cos(v.env.grade));
}

template<std::size_t N>
using CornerVector = std::array<double, N>;

template<std::size_t N>
using CornerMatrix = std::array<CornerVector<N>, N>;

template<std::size_t N>
CornerVector<N> solve_corner_rates(CornerMatrix<N> matrix, CornerVector<N> rhs) noexcept {
    // The mass matrix plus active spring outer products is symmetric positive definite.
    for (unsigned i = 0; i < N; ++i) {
        for (unsigned k = i + 1; k < N; ++k) {
            const double ratio = matrix[k][i] / matrix[i][i];
            for (unsigned j = i + 1; j < N; ++j) matrix[k][j] -= ratio * matrix[i][j];
            rhs[k] -= ratio * rhs[i];
        }
    }
    for (int i = static_cast<int>(N) - 1; i >= 0; --i) {
        for (unsigned j = i + 1; j < N; ++j) rhs[i] -= matrix[i][j] * rhs[j];
        rhs[i] /= matrix[i][i];
    }
    return rhs;
}

struct AxleRollCoupling {
    unsigned left;
    double stiffness, damping;
};

using AxleRollCouplings = std::array<std::optional<AxleRollCoupling>, 2>;

AxleRollCouplings axle_roll_couplings(const VehicleState& v) noexcept {
    AxleRollCouplings result{};
    const auto& spring = *v.axle_suspension;
    if (!spring.anti_roll_front_share || !v.has_corner_suspension()) return result;
    const double track_squared = v.spec.track * v.spec.track;
    // A left-right force couple acts through the full track. The independent
    // springs already supply their share of roll stiffness and damping.
    for (unsigned axle = 0; axle < result.size(); ++axle) {
        const unsigned left = 2 * axle;
        if (v.corners[left].detached || v.corners[left + 1].detached) continue;
        const double share = axle == 0 ? *spring.anti_roll_front_share : 1 - *spring.anti_roll_front_share;
        const double stiffness = share * std::max(0.0, v.spec.roll_stiffness / track_squared -
            0.25 * (spring.front_stiffness + spring.rear_stiffness));
        const double damping = share * std::max(0.0, v.spec.roll_damping / track_squared -
            0.25 * (spring.front_damping + spring.rear_damping));
        if (stiffness > 0 || damping > 0) result[axle] = AxleRollCoupling{left, stiffness, damping};
    }
    return result;
}

template<std::size_t N>
void set_pair_compliance(CornerMatrix<N>& matrix, unsigned left, unsigned right, double spring, double coupling) noexcept {
    // The pair has equal coil rates. Its common and differential modes have
    // rates spring and spring + 2 * coupling, respectively.
    const double common = 0.5 / spring;
    const double differential = 0.5 / (spring + 2 * coupling);
    matrix[left][left] = matrix[right][right] = common + differential;
    matrix[left][right] = matrix[right][left] = common - differential;
}

template<std::size_t N>
double corner_dot(const CornerVector<N>& a, const CornerVector<N>& b) noexcept {
    if constexpr (N == 3) return spatial::dot(a, b);
    double result = 0;
    for (unsigned i = 0; i < N; ++i) result += a[i] * b[i];
    return result;
}

using WheelVector = CornerVector<7>;
using WheelMatrix = CornerMatrix<7>;

WheelVector suspension_arm(CornerSupport support, unsigned corner) noexcept {
    WheelVector arm{};
    std::copy(support.arm.begin(), support.arm.end(), arm.begin());
    arm[corner + 3] = -1;
    return arm;
}

WheelVector road_arm(unsigned corner) noexcept {
    WheelVector arm{};
    arm[corner + 3] = 1;
    return arm;
}

WheelVector opposite(WheelVector arm) noexcept {
    for (double& value : arm) value = -value;
    return arm;
}

// Each constraint drives a generalized rate towards a lower bound. A compliant
// tread row adds the Kelvin–Voigt compliance to the diagonal of its impulse solve.
struct WheelConstraints {
    struct Row {
        WheelVector arm, response{};
        double target, softness, mobility = 0, impulse = 0;
        unsigned road_corner;
    };
    std::array<Row, 16> rows{};
    unsigned count = 0;

    void add(WheelVector arm, double target, double softness = 0, unsigned road_corner = 4) noexcept {
        rows[count++] = {arm, {}, target, softness, 0, 0, road_corner};
    }

    std::array<double, 4> solve(const WheelMatrix& matrix, WheelVector& rates) noexcept {
        for (unsigned i = 0; i < count; ++i) {
            auto& row = rows[i];
            row.response = solve_corner_rates(matrix, row.arm);
            row.mobility = corner_dot(row.arm, row.response) + row.softness;
        }
        for (unsigned iteration = 0; iteration < 128 && count; ++iteration) {
            double change = 0;
            for (unsigned i = 0; i < count; ++i) {
                auto& row = rows[i];
                const double residual = row.target - corner_dot(row.arm, rates) - row.softness * row.impulse;
                const double next = std::max(0.0, row.impulse + residual / row.mobility);
                const double applied = next - row.impulse;
                row.impulse = next;
                change = std::max(change, std::abs(applied) * row.mobility);
                for (unsigned j = 0; j < rates.size(); ++j) rates[j] += row.response[j] * applied;
            }
            if (change < 1e-10) break;
        }
        std::array<double, 4> road{};
        for (unsigned i = 0; i < count; ++i) {
            if (rows[i].road_corner < road.size()) road[rows[i].road_corner] += rows[i].impulse;
        }
        return road;
    }
};

template<std::size_t N>
CornerVector<N> nonnegative_loads(const CornerMatrix<N>& matrix, CornerVector<N> rhs, unsigned count) noexcept {
    CornerVector<N> loads{};
    double best_error = std::numeric_limits<double>::infinity();
    for (unsigned active = (1u << count) - 1;; --active) {
        auto restricted = matrix;
        auto target = rhs;
        for (unsigned i = 0; i < N; ++i) {
            if (active & (1u << i)) continue;
            for (unsigned j = 0; j < N; ++j) restricted[i][j] = restricted[j][i] = 0;
            restricted[i][i] = 1;
            target[i] = 0;
        }
        const auto trial = solve_corner_rates(restricted, target);
        double error = 0;
        for (unsigned i = 0; i < count; ++i) {
            const double violation = active & (1u << i) ? -trial[i] :
                (rhs[i] - corner_dot(matrix[i], trial)) / matrix[i][i];
            error = std::max(error, violation);
        }
        if (error < best_error) {
            best_error = error;
            for (unsigned i = 0; i < count; ++i) loads[i] = std::max(0.0, trial[i]);
        }
        if (error <= 1e-9 || !active) return loads;
    }
}

double coupled_spring_potential(CornerSupport left, CornerSupport right, double anti_roll,
    Vector displacement) noexcept {
    const Vector travel{spatial::dot(left.arm, displacement), spatial::dot(right.arm, displacement), 0};
    const Vector preload{left.preload, right.preload, 0};
    std::array<Vector, 3> compliance{};
    set_pair_compliance(compliance, 0, 1, left.stiffness, anti_roll);
    const Vector rhs{spatial::dot(compliance[0], preload) - travel[0],
        spatial::dot(compliance[1], preload) - travel[1], 0};
    const auto loads = nonnegative_loads(compliance, rhs, 2);
    const auto spring_force = spatial::sub(preload, loads);
    const Vector equilibrium{spatial::dot(compliance[0], spring_force),
        spatial::dot(compliance[1], spring_force), 0};
    // Use the same relaxed position of each unloaded wheel as the force solve.
    return -0.5 * spatial::dot(equilibrium, spatial::add(preload, loads));
}

template<std::size_t N>
std::array<double, 4> kick_coupled_corners(VehicleState& v, const AxleRollCouplings& bars, double dt,
    Vector displacement, Vector momentum, double weight) noexcept {
    std::array<CornerSupport, N> supports{};
    std::array<unsigned, N> corners{};
    std::array<unsigned, 4> indices{};
    CornerVector<N> trial_force{}, travel{};
    CornerMatrix<N> compliance{};
    unsigned count = 0;
    for (unsigned i = 0; i < v.corners.size(); ++i) {
        if (v.corners[i].detached) continue;
        indices[i] = count;
        auto& support = supports[count];
        support = corner_support(v, i, weight);
        travel[count] = spatial::dot(support.arm, displacement);
        trial_force[count] = support.preload - support.stiffness * travel[count];
        compliance[count][count] = 1 / (support.damping + dt * support.stiffness);
        corners[count++] = i;
    }
    for (const auto& bar : bars) {
        if (!bar) continue;
        const unsigned left = indices[bar->left], right = left + 1;
        const double bar_force = bar->stiffness * (travel[left] - travel[right]);
        trial_force[left] -= bar_force;
        trial_force[right] += bar_force;
        set_pair_compliance(compliance, left, right, supports[left].damping + dt * supports[left].stiffness,
            bar->damping + dt * bar->stiffness);
    }

    const Vector inverse_mass{1 / v.spec.mass, 1 / v.spec.pitch_inertia, 1 / v.spec.roll_inertia};
    auto rates = Vector{inverse_mass[0] * momentum[0], inverse_mass[1] * momentum[1], inverse_mass[2] * momentum[2]};
    auto matrix = compliance;
    CornerVector<N> rhs{};
    // Backward Euler in load space. An unloaded wheel can rise relative to
    // the road. A positive normal load fixes its height at the road surface.
    for (unsigned i = 0; i < count; ++i) {
        const auto arm = supports[i].arm;
        rhs[i] = corner_dot(compliance[i], trial_force) - spatial::dot(arm, rates);
        const Vector mobility{arm[0] * inverse_mass[0], arm[1] * inverse_mass[1], arm[2] * inverse_mass[2]};
        for (unsigned j = 0; j < count; ++j) matrix[i][j] += dt * spatial::dot(mobility, supports[j].arm);
    }
    const auto loads = nonnegative_loads(matrix, rhs, count);
    std::array<double, 4> result{};
    for (unsigned i = 0; i < count; ++i) {
        result[corners[i]] = loads[i];
        for (unsigned j = 0; j < 3; ++j) rates[j] += dt * inverse_mass[j] * loads[i] * supports[i].arm[j];
    }
    v.heave.rate = rates[0];
    v.pitch_rate = rates[1];
    v.roll_rate = rates[2];
    return result;
}

}  // namespace

bool VehicleAxleLoads::valid() const noexcept {
    return front > 0 && rear > 0 && std::isfinite(front + rear);
}

bool TandemTyres::valid(double axle, double rear_limit, double front_limit) const noexcept {
    const auto [front, rear] = stations(axle);
    return std::isfinite(spacing) && front_load_fraction > 0 && front_load_fraction < 1 &&
        rear >= rear_limit && rear < axle && axle < front && front < front_limit;
}

std::optional<DriveAxles> VehicleState::drive_axles() const noexcept {
    if (!drive_tandem || !static_axle_loads) return std::nullopt;
    const auto& [tyres, slip] = *drive_tandem;
    const auto [front, rear] = tyres.stations(-spec.b);
    const double weight = stepped ? axle_loads().rear : static_axle_loads->rear;
    return DriveAxles{{{front, weight * tyres.front_load_fraction, slip[0]},
        {rear, weight * (1 - tyres.front_load_fraction), slip[1]}}};
}

void VehicleState::advance_hitch_roll(double dt, double lateral_acceleration) noexcept {
    const double moment = spec.mass * lateral_acceleration * (spec.cg_height - *hitch_roll_axis_height);
    const double half = dt / 2;
    const double midpoint = (roll_rate + half * (moment - spec.roll_stiffness * roll) / spec.roll_inertia) /
        (1 + half * (spec.roll_damping + half * spec.roll_stiffness) / spec.roll_inertia);
    roll += dt * midpoint;
    roll_rate = 2 * midpoint - roll_rate;
}

void VehicleState::sync(const double* row) {
    spec = {row[1], row[2], row[3], row[4], row[5], row[6], row[7], row[8], row[9], row[10], row[11], row[12],
        row[13], row[14], row[15], row[16], row[17], row[18], row[19], row[20], row[21], row[22], row[23], row[24]};
    steer = row[25]; alpha_front = row[26]; alpha_rear = row[27];
    pitch = row[28]; pitch_rate = row[29]; roll = row[30]; roll_rate = row[31]; ax = row[32]; ay = row[33];
    env = {row[34], row[35], row[36], row[37], row[38], row[39]};
    control = {row[40], row[41], row[42], row[43], row[44] != 0, row[45] != 0, row[46] != 0};
    fault_max_steer = row[47];
    for (unsigned i = 0; i < corners.size(); ++i) {
        const auto at = 48 + i * 4;
        corners[i] = {row[at], row[at + 1], row[at + 2] != 0, row[at + 3] != 0};
    }
    stepped = false;
}

void VehicleState::set_faults(const double* rows, std::size_t count) {
    faults.clear();
    starts.clear();
    for (std::size_t i = 0; i < count; ++i, rows += world_fault_stride) {
        faults.insert(faults.end(), rows, rows + fault_input_stride);
        starts.push_back(rows[fault_input_stride] ? std::numeric_limits<double>::infinity() : rows[2]);
    }
}

void VehicleState::add_fault(const std::array<double, fault_input_stride>& fault) {
    faults.insert(faults.end(), fault.begin(), fault.end());
    starts.push_back(fault[2]);
}

VehicleAxleLoads VehicleState::axle_loads() const noexcept {
    const auto load = [&](std::size_t corner) { return output[vehicle_wheel_output_offset + corner * vehicle_wheel_stride]; };
    return output[0] == 2 ? VehicleAxleLoads{load(0), load(1)} : VehicleAxleLoads{load(0) + load(1), load(2) + load(3)};
}

bool VehicleState::has_corner_suspension() const noexcept {
    return axle_suspension && wheel_assembly_mass > 0 &&
        (four_corner_road_support || std::any_of(corners.begin(), corners.end(), [](const auto& corner) { return corner.detached; }));
}

double VehicleState::sprung_mass() const noexcept {
    if (!unsprung_wheels) return spec.mass;
    const auto mounted = std::count_if(corners.begin(), corners.end(), [](const auto& corner) { return !corner.detached; });
    return spec.mass - mounted * wheel_assembly_mass;
}

bool VehicleState::uses_wheel_constraints() const noexcept {
    return unsprung_wheels && axle_suspension && (tyre_compliance || axle_suspension->travel_limits);
}

double VehicleState::static_tyre_compression(unsigned corner) const noexcept {
    if (!tyre_compliance) return 0;
    const auto support = corner_support(*this, corner, sprung_mass() * gravity);
    return (support.preload + wheel_assembly_mass * gravity) / tyre_compliance->stiffness;
}

double VehicleState::tyre_compression(unsigned corner) const noexcept {
    if (!tyre_compliance) return 0;
    return std::clamp(static_tyre_compression(corner) - (*unsprung_wheels)[corner].displacement, 0.0, tyre_compliance->max_compression);
}

double VehicleState::wheel_stop_height(unsigned corner) const noexcept {
    return tyre_compliance ? static_tyre_compression(corner) - tyre_compliance->max_compression : 0;
}

double VehicleState::suspension_travel(unsigned corner) const noexcept {
    const auto support = corner_support(*this, corner, 0);
    return spatial::dot(support.arm, {heave.displacement, pitch, roll}) - (*unsprung_wheels)[corner].displacement;
}

void VehicleState::initialize_wheel_spin(double u, double v, double yaw_rate) noexcept {
    if (!wheel_spin) return;
    for (unsigned i = 0; i < corners.size(); ++i) {
        const double angle = (i < 2 ? steer : 0) + corners[i].toe;
        const double px = (i < 2 ? spec.a : -spec.b) - mass_center_x;
        const double py = (i % 2 ? -1 : 1) * spec.track / 2 - mass_center_y;
        const double forward = (u - py * yaw_rate) * std::cos(angle) + (v + px * yaw_rate) * std::sin(angle);
        wheel_spin->wheels[i] = {0, forward / (wheel_spin->radius - tyre_compression(i))};
    }
}

double VehicleState::next_wheel_boundary() const noexcept {
    double earliest = std::numeric_limits<double>::infinity();
    if (!unsprung_wheels) return earliest;
    const bool constrained = uses_wheel_constraints();
    const auto to_boundary = [&](double delta, double rate) {
        if (std::abs(delta) > 1e-10 && delta * rate > 0) earliest = std::min(earliest, delta / rate);
    };
    for (unsigned i = 0; i < corners.size(); ++i) {
        if (corners[i].detached) continue;
        const auto [height, rate] = (*unsprung_wheels)[i];
        if (!constrained) {
            if (height > 0 && rate < 0) earliest = std::min(earliest, -height / rate);
            continue;
        }
        const double rim = wheel_stop_height(i);
        if (rate < 0) to_boundary(rim - height, rate);
        if (tyre_compliance) to_boundary(static_tyre_compression(i) - height, rate);
        if (axle_suspension->travel_limits) {
            const auto support = corner_support(*this, i, 0);
            const auto [bump, droop] = (*axle_suspension->travel_limits)[i / 2];
            const double speed = spatial::dot(support.arm, {heave.rate, pitch_rate, roll_rate}) - rate;
            const double travel = suspension_travel(i);
            if (speed > 0) to_boundary(droop - travel, speed);
            else to_boundary(-bump - travel, speed);
        }
    }
    return earliest;
}

void VehicleState::advance_unsprung_wheels(double dt, std::optional<double> step_start_s) noexcept {
    if (!unsprung_wheels) return;
    const bool constrained = uses_wheel_constraints();
    const bool record = road_support_history && step_start_s && dt > 0;
    std::array<double, 4> initial_gap{}, initial_rate{};
    const auto update_road_support = [&] {
        if (!record) return;
        constexpr double tolerance = 1e-9;
        for (unsigned i = 0; i < corners.size(); ++i) {
            if (corners[i].detached) continue;
            auto& history = (*road_support_history)[i];
            const double gap = (*unsprung_wheels)[i].displacement - static_tyre_compression(i);
            const bool airborne = gap > tolerance;
            if (airborne == history.airborne) continue;
            double offset = dt;
            if ((initial_gap[i] > tolerance) == airborne) offset = 0;
            else if ((airborne && initial_rate[i] > 0) || (!airborne && initial_rate[i] < 0)) {
                offset = std::clamp(-initial_gap[i] / initial_rate[i], 0.0, dt);
            }
            const double time = *step_start_s + offset;
            history.airborne = airborne;
            if (airborne) history.normal_force = 0;
            history.last_transition_s = time;
            auto& first = airborne ? history.first_liftoff_s : history.first_touchdown_s;
            if (!first) first = time;
            if (airborne) ++history.liftoffs;
            else ++history.touchdowns;
        }
    };
    for (unsigned i = 0; i < corners.size(); ++i) {
        if (corners[i].detached) continue;
        auto& wheel = (*unsprung_wheels)[i];
        if (record) {
            initial_gap[i] = wheel.displacement - static_tyre_compression(i);
            initial_rate[i] = wheel.rate;
        }
        wheel.displacement += dt * wheel.rate;
        if (wheel_spin) wheel_spin->wheels[i].angle += dt * wheel_spin->wheels[i].rate;
        if (!constrained && wheel.displacement <= 1e-10 && wheel.rate < 0) wheel = {};
    }
    if (!constrained) {
        update_road_support();
        return;
    }

    WheelVector position{heave.displacement, pitch, roll}, rate{heave.rate, pitch_rate, roll_rate};
    WheelMatrix mass{};
    mass[0][0] = sprung_mass();
    mass[1][1] = spec.pitch_inertia;
    mass[2][2] = spec.roll_inertia;
    WheelConstraints limits;
    bool outside = false;
    for (unsigned i = 0; i < corners.size(); ++i) {
        mass[i + 3][i + 3] = wheel_assembly_mass;
        if (corners[i].detached) continue;
        position[i + 3] = (*unsprung_wheels)[i].displacement;
        rate[i + 3] = (*unsprung_wheels)[i].rate;
        outside |= position[i + 3] < wheel_stop_height(i);
        limits.add(road_arm(i), wheel_stop_height(i));
        if (axle_suspension->travel_limits) {
            const auto arm = suspension_arm(corner_support(*this, i, 0), i);
            const auto [bump, droop] = (*axle_suspension->travel_limits)[i / 2];
            const double travel = suspension_travel(i);
            outside |= travel < -bump || travel > droop;
            limits.add(arm, -bump);
            limits.add(opposite(arm), -droop);
        }
    }
    if (outside) limits.solve(mass, position);
    WheelConstraints active;
    for (unsigned i = 0; i < limits.count; ++i) {
        const auto& row = limits.rows[i];
        if (corner_dot(row.arm, position) <= row.target + 1e-10) active.add(row.arm, 0);
    }
    if (!outside && std::none_of(active.rows.begin(), active.rows.begin() + active.count,
        [&](const auto& row) { return corner_dot(row.arm, rate) < 0; })) {
        update_road_support();
        return;
    }
    active.solve(mass, rate);
    heave = {position[0], rate[0]};
    pitch = position[1];
    roll = position[2];
    pitch_rate = rate[1];
    roll_rate = rate[2];
    for (unsigned i = 0; i < corners.size(); ++i) {
        if (!corners[i].detached) (*unsprung_wheels)[i] = {position[i + 3], rate[i + 3]};
    }
    update_road_support();
}

VehicleHeave VehicleState::unloaded_corner_travel(unsigned corner) const noexcept {
    if (unsprung_wheels) return (*unsprung_wheels)[corner];
    const double weight = supported_weight(*this);
    const auto support = corner_support(*this, corner, weight);
    const Vector displacement{heave.displacement, pitch, roll}, rates{heave.rate, pitch_rate, roll_rate};
    const double travel = spatial::dot(support.arm, displacement), rate = spatial::dot(support.arm, rates);
    const auto bar = axle_roll_couplings(*this)[corner / 2];
    if (!bar || bar->stiffness == 0) return {travel - support.preload / support.stiffness, rate};

    const auto other = corner_support(*this, corner ^ 1u, weight);
    const Vector preload{support.preload, other.preload, 0};
    CornerMatrix<3> compliance{};
    set_pair_compliance(compliance, 0, 1, support.stiffness, bar->stiffness);
    const auto loads = nonnegative_loads(compliance, Vector{spatial::dot(compliance[0], preload) - travel,
        spatial::dot(compliance[1], preload) - spatial::dot(other.arm, displacement), 0}, 2);
    if (loads[0] > 0) return {};
    const double gap = travel - spatial::dot(compliance[0], spatial::sub(preload, loads));
    const double other_load_rate = loads[1] > 0 ? -spatial::dot(other.arm, rates) / compliance[1][1] : 0;
    return {gap, rate + compliance[0][1] * other_load_rate};
}

double VehicleState::corner_suspension_potential() const noexcept {
    const double weight = supported_weight(*this);
    const Vector displacement{heave.displacement, pitch, roll};
    if (unsprung_wheels) {
        const double g = gravity * std::max(0.0, std::cos(env.grade));
        double energy = sprung_mass() * g * heave.displacement;
        std::array<double, 4> travels{};
        for (unsigned i = 0; i < corners.size(); ++i) {
            if (corners[i].detached) continue;
            const auto support = corner_support(*this, i, sprung_mass() * g);
            const auto wheel = (*unsprung_wheels)[i];
            const double travel = spatial::dot(support.arm, displacement) - wheel.displacement;
            travels[i] = travel;
            energy += travel * (0.5 * support.stiffness * travel - support.preload) + wheel_assembly_mass * g * wheel.displacement;
            if (tyre_compliance) {
                const double neutral = static_tyre_compression(i);
                const double compression = tyre_compression(i);
                energy += 0.5 * tyre_compliance->stiffness * (compression * compression - neutral * neutral);
            }
        }
        for (const auto& bar : axle_roll_couplings(*this)) {
            if (!bar) continue;
            const double twist = travels[bar->left] - travels[bar->left + 1];
            energy += 0.5 * bar->stiffness * twist * twist;
        }
        return energy;
    }
    double energy = spec.mass * gravity * std::max(0.0, std::cos(env.grade)) * heave.displacement;
    const auto bars = axle_roll_couplings(*this);
    for (const auto& bar : bars) {
        if (!bar) continue;
        energy += coupled_spring_potential(corner_support(*this, bar->left, weight),
            corner_support(*this, bar->left + 1, weight), bar->stiffness, displacement);
    }
    for (unsigned i = 0; i < corners.size(); ++i) {
        if (corners[i].detached || bars[i / 2]) continue;
        const auto support = corner_support(*this, i, weight);
        const double travel = spatial::dot(support.arm, displacement);
        const double spring_travel = travel * support.stiffness > support.preload ? support.preload / support.stiffness : travel;
        // Shift each retained spring's potential to zero at the original body pose.
        energy += spring_travel * (0.5 * support.stiffness * spring_travel - support.preload);
    }
    return energy;
}

std::array<double, 4> VehicleState::kick_corner_suspension(double dt, double pitch_moment, double roll_moment) noexcept {
    if (unsprung_wheels) {
        const auto loads = kick_unsprung_suspension(dt, pitch_moment, roll_moment);
        if (road_support_history) {
            for (unsigned i = 0; i < loads.size(); ++i) {
                (*road_support_history)[i].normal_force = loads[i];
            }
        }
        return loads;
    }
    const double weight = supported_weight(*this);
    const Vector displacement{heave.displacement, pitch, roll};
    const Vector momentum{spec.mass * (heave.rate - dt * gravity * std::max(0.0, std::cos(env.grade))),
        spec.pitch_inertia * pitch_rate + dt * pitch_moment, spec.roll_inertia * roll_rate + dt * roll_moment};
    const auto bars = axle_roll_couplings(*this);
    if (bars[0] || bars[1]) {
        if (std::any_of(corners.begin(), corners.end(), [](const auto& corner) { return corner.detached; })) {
            return kick_coupled_corners<3>(*this, bars, dt, displacement, momentum, weight);
        }
        return kick_coupled_corners<4>(*this, bars, dt, displacement, momentum, weight);
    }
    std::array<CornerSupport, 4> supports{};
    std::array<double, 4> force_at_zero_rate{}, rate_coefficient{};
    unsigned mounted = 0;
    for (unsigned i = 0; i < corners.size(); ++i) {
        if (corners[i].detached) continue;
        mounted |= 1u << i;
        supports[i] = corner_support(*this, i, weight);
        const auto& support = supports[i];
        force_at_zero_rate[i] = support.preload - support.stiffness * spatial::dot(support.arm, displacement);
        rate_coefficient[i] = support.damping + dt * support.stiffness;
    }

    Vector rates{};
    std::array<double, 4> loads{};
    double best_error = std::numeric_limits<double>::infinity();
    // Try the installed springs' active sets for the backward-Euler compression-only solution.
    for (unsigned active = mounted;; active = (active - 1) & mounted) {
        std::array<Vector, 3> matrix{{{spec.mass, 0, 0}, {0, spec.pitch_inertia, 0}, {0, 0, spec.roll_inertia}}};
        Vector rhs = momentum;
        for (unsigned i = 0; i < corners.size(); ++i) {
            if (!(active & (1u << i))) continue;
            const auto& arm = supports[i].arm;
            for (unsigned j = 0; j < 3; ++j) {
                rhs[j] += dt * force_at_zero_rate[i] * arm[j];
                for (unsigned k = 0; k < 3; ++k) matrix[j][k] += dt * rate_coefficient[i] * arm[j] * arm[k];
            }
        }
        const auto candidate = solve_corner_rates(matrix, rhs);
        std::array<double, 4> forces{};
        double error = 0;
        for (unsigned i = 0; i < corners.size(); ++i) {
            if (!(mounted & (1u << i))) continue;
            const double force = force_at_zero_rate[i] - rate_coefficient[i] * spatial::dot(supports[i].arm, candidate);
            forces[i] = std::max(0.0, force);
            error = std::max(error, active & (1u << i) ? -force : force);
        }
        if (error < best_error) {
            best_error = error;
            rates = candidate;
            loads = forces;
        }
        if (error == 0 || active == 0) break;
    }
    heave.rate = rates[0];
    pitch_rate = rates[1];
    roll_rate = rates[2];
    return loads;
}

std::array<double, 4> VehicleState::kick_unsprung_suspension(double dt, double pitch_moment, double roll_moment) noexcept {
    std::array<double, 4> loads{};
    if (dt <= 0) return loads;
    const double g = gravity * std::max(0.0, std::cos(env.grade)), mass = sprung_mass();
    CornerVector<7> displacement{heave.displacement, pitch, roll};
    CornerMatrix<7> matrix{};
    matrix[0][0] = mass;
    matrix[1][1] = spec.pitch_inertia;
    matrix[2][2] = spec.roll_inertia;
    CornerVector<7> momentum{mass * (heave.rate - dt * g),
        spec.pitch_inertia * pitch_rate + dt * pitch_moment, spec.roll_inertia * roll_rate + dt * roll_moment};
    std::array<CornerSupport, 4> supports{};
    std::array<CornerVector<7>, 4> arms{};
    unsigned grounded = 0;
    for (unsigned i = 0; i < corners.size(); ++i) {
        matrix[i + 3][i + 3] = wheel_assembly_mass;
        if (corners[i].detached) continue;
        const auto& wheel = (*unsprung_wheels)[i];
        supports[i] = corner_support(*this, i, mass * g);
        arms[i] = suspension_arm(supports[i], i);
        displacement[i + 3] = wheel.displacement;
        momentum[i + 3] = wheel_assembly_mass * (wheel.rate - dt * g);
        if (wheel.displacement <= 0) grounded |= 1u << i;
    }
    const auto couple = [&](const auto& arm, double stiffness, double damping, double preload) {
        const double force = preload - stiffness * corner_dot(arm, displacement);
        const double coefficient = dt * (damping + dt * stiffness);
        for (unsigned i = 0; i < arm.size(); ++i) {
            momentum[i] += dt * force * arm[i];
            for (unsigned j = 0; j < arm.size(); ++j) matrix[i][j] += coefficient * arm[i] * arm[j];
        }
    };
    for (unsigned i = 0; i < corners.size(); ++i) {
        if (corners[i].detached) continue;
        const auto& support = supports[i];
        couple(arms[i], support.stiffness, support.damping, support.preload);
    }
    for (const auto& bar : axle_roll_couplings(*this)) {
        if (!bar) continue;
        auto arm = arms[bar->left];
        for (unsigned j = 0; j < arm.size(); ++j) arm[j] -= arms[bar->left + 1][j];
        couple(arm, bar->stiffness, bar->damping, 0);
    }

    if (uses_wheel_constraints()) {
        WheelConstraints constraints;
        constexpr double contact_tolerance = 1e-10;
        for (unsigned i = 0; i < corners.size(); ++i) {
            if (corners[i].detached) continue;
            const auto road = road_arm(i);
            const double height = displacement[i + 3];
            // Newly reached stops are resolved during drift at the boundary time.
            if (height <= wheel_stop_height(i) + contact_tolerance) constraints.add(road, 0, 0, i);
            if (tyre_compliance && height <= static_tyre_compression(i) + contact_tolerance) {
                const double velocity_factor = tyre_compliance->damping + dt * tyre_compliance->stiffness;
                const double spring_force = tyre_compliance->stiffness * tyre_compression(i);
                constraints.add(road, spring_force / velocity_factor, 1 / (dt * velocity_factor), i);
            }
            if (axle_suspension->travel_limits) {
                const auto [bump, droop] = (*axle_suspension->travel_limits)[i / 2];
                const double travel = corner_dot(arms[i], displacement);
                if (travel <= -bump + contact_tolerance) constraints.add(arms[i], 0);
                if (travel >= droop - contact_tolerance) constraints.add(opposite(arms[i]), 0);
            }
        }
        auto rates = solve_corner_rates(matrix, momentum);
        loads = constraints.solve(matrix, rates);
        heave.rate = rates[0];
        pitch_rate = rates[1];
        roll_rate = rates[2];
        for (unsigned i = 0; i < corners.size(); ++i) {
            if (!corners[i].detached) (*unsprung_wheels)[i].rate = rates[i + 3];
            loads[i] /= dt;
        }
        return loads;
    }

    // Backward Euler for the four hub masses and sprung modes, with a unilateral flat-road constraint.
    // Airborne wheels can reach the road during the drift, at their computed landing time.
    CornerVector<7> rates{};
    double best_error = std::numeric_limits<double>::infinity();
    for (unsigned mask = grounded;; mask = (mask - 1) & grounded) {
        auto constrained = matrix;
        auto rhs = momentum;
        for (unsigned i = 0; i < corners.size(); ++i) {
            if (!(mask & (1u << i))) continue;
            const unsigned wheel = i + 3;
            for (unsigned j = 0; j < rhs.size(); ++j) constrained[wheel][j] = constrained[j][wheel] = 0;
            constrained[wheel][wheel] = 1;
            rhs[wheel] = 0;
        }
        const auto trial = solve_corner_rates(constrained, rhs);
        std::array<double, 4> reactions{};
        double error = 0;
        for (unsigned i = 0; i < corners.size(); ++i) {
            if (!(grounded & (1u << i))) continue;
            const unsigned wheel = i + 3;
            if (mask & (1u << i)) {
                const double impulse = corner_dot(matrix[wheel], trial) - momentum[wheel];
                reactions[i] = std::max(0.0, impulse / dt);
                error = std::max(error, -impulse / matrix[wheel][wheel]);
            } else {
                error = std::max(error, -trial[wheel]);
            }
        }
        if (error < best_error) {
            best_error = error;
            rates = trial;
            loads = reactions;
        }
        if (error <= 1e-10 || !mask) break;
    }
    heave.rate = rates[0];
    pitch_rate = rates[1];
    roll_rate = rates[2];
    for (unsigned i = 0; i < corners.size(); ++i) {
        if (!corners[i].detached) (*unsprung_wheels)[i].rate = rates[i + 3];
    }
    return loads;
}

void VehicleState::kick_axle_suspension(double dt, double pitch_moment) noexcept {
    const auto& spring = *axle_suspension;
    const auto& s = spec;
    // Positive pitch is nose-down, so front and rear spring travel are h - a*p and h + b*p.
    const double front = spring.front_stiffness * (heave.displacement - s.a * pitch);
    const double rear = spring.rear_stiffness * (heave.displacement + s.b * pitch);
    const double front_step = dt * (spring.front_damping + dt * spring.front_stiffness);
    const double rear_step = dt * (spring.rear_damping + dt * spring.rear_stiffness);
    const double vertical = s.mass + front_step + rear_step;
    const double coupling = -s.a * front_step + s.b * rear_step;
    const double vertical_rhs = s.mass * heave.rate - dt * (front + rear);
    const double pitch_rhs = s.pitch_inertia * pitch_rate + dt * (pitch_moment + s.a * front - s.b * rear);
    // Backward Euler for the two axle springs. The world drifts the resulting rates to the next contact.
    const double elimination = coupling / vertical;
    const double front_arm = s.a + elimination, rear_arm = s.b - elimination;
    const double reduced_inertia = s.pitch_inertia + s.mass * elimination * elimination +
        front_step * front_arm * front_arm + rear_step * rear_arm * rear_arm;
    pitch_rate = (pitch_rhs - elimination * vertical_rhs) / reduced_inertia;
    heave.rate = (vertical_rhs - coupling * pitch_rate) / vertical;
}

void VehicleState::step(double* pose, double dt, double time, bool integrate, bool wreck_planar_speed,
    std::optional<VehicleSuspensionReaction> suspension_reaction, double wreck_brake) {
    const auto& s = spec;
    const double yaw = pose[3], yaw_rate = pose[7];
    const double c = std::cos(yaw), sn = std::sin(yaw);
    const double u = pose[4] * c + pose[5] * sn, v = -pose[4] * sn + pose[5] * c;
    const double abs_u = std::abs(u);
    const unsigned wheel_count = s.lean ? 2 : 4;
    double effects[fault_steer_effect_size + 4 * fault_wheel_effect_stride];
    evaluate_vehicle_fault_effects(faults.data(), starts.size(), wheel_count, time, fault_max_steer, effects);
    const auto [wanted_ax, target, throttle, brake, pedals, has_ax, disabled] = control;
    const double max_steer = std::max(0.0, std::min(s.max_steer, effects[0]));
    if (!effects[2]) {
        const double target_angle = std::clamp(disabled ? steer : target, -max_steer, max_steer);
        const double step = std::max(0.0, s.steer_rate * effects[1] * dt);
        steer += std::clamp(target_angle - steer, -step, step);
        steer = std::clamp(steer, -max_steer, max_steer);
    }

    const bool corner_suspension = has_corner_suspension();
    std::array<double, 4> support_loads{};
    if (corner_suspension) {
        const double sprung = sprung_mass();
        support_loads = kick_corner_suspension(dt, -sprung * ax * s.cg_height * 0.35, sprung * ay * s.cg_height * 0.4);
    }
    const double drag = 0.5 * air * s.cda * u * abs_u;
    const double rolling = abs_u <= 0.05 ? 0 : corner_suspension ?
        sign(u) * s.rolling * ((support_loads[0] + support_loads[1]) + (support_loads[2] + support_loads[3])) :
        sign(u) * s.rolling * s.mass * gravity;
    const double grade = s.mass * gravity * std::sin(env.grade);
    double demand, reverse_brake = 0;
    if (disabled || pedals) {
        const double drive = (disabled ? 0 : throttle) * std::min(s.power / std::max(abs_u, 3.0), s.mass * gravity * 0.9);
        const double braking_force = (disabled ? wreck_brake : brake) * s.mass * gravity * 1.15;
        if (u < -0.05 && braking_force > 0) {
            reverse_brake = braking_force;
            demand = drive;
        } else {
            demand = drive - sign(u == 0 ? 1 : u) * braking_force * (abs_u > 0.05 ? 1 : 0);
            if (abs_u <= 0.05 && braking_force > 0) demand = std::max(0.0, demand - braking_force);
        }
    } else {
        demand = s.mass * wanted_ax + drag + rolling + grade;
        if (wanted_ax > 0) demand = std::min(demand, s.power / std::max(abs_u, 3.0) + drag + rolling + std::max(0.0, grade));
    }
    const bool braking = demand < 0 || reverse_brake > 0;
    const double speed = std::hypot(u, v);
    const bool use_planar_speed = wreck_planar_speed && disabled;
    const double hold_speed = use_planar_speed ? speed : abs_u;
    const bool holding = hold_speed < 0.15 && (braking || demand == 0) &&
        (disabled ? -wreck_brake : has_ax ? wanted_ax : -brake) <= 0;

    const double grade_normal = std::cos(env.grade);
    const double normal_factor = std::max(0.0, grade_normal);
    double weight = static_axle_loads ? (static_axle_loads->front + static_axle_loads->rear) * normal_factor
        : s.mass * gravity * grade_normal;
    const double transfer = s.mass * ax * s.cg_height / s.wheelbase;
    double fz_front = static_axle_loads ? std::clamp(static_axle_loads->front * normal_factor - transfer, 0.0, weight)
        : std::max(0.05 * weight, weight * s.front - transfer);
    double fz_rear = static_axle_loads ? weight - fz_front : std::max(0.05 * weight, weight * (1 - s.front) + transfer);
    if (static_axle_loads && suspension_reaction) {
        const auto [up, nose_up] = *suspension_reaction;
        const double front = (up * s.b + nose_up) / (s.a + s.b);
        weight = std::max(0.0, weight + up * normal_factor);
        fz_front = std::clamp((static_axle_loads->front + front) * normal_factor - transfer, 0.0, weight);
        fz_rear = weight - fz_front;
    }
    if (corner_suspension) {
        fz_front = support_loads[0] + support_loads[1];
        fz_rear = support_loads[2] + support_loads[3];
    }
    const double fx_front = demand >= 0 ? (s.drive_front ? demand : 0) : demand * s.brake_front;
    const double fx_rear = demand >= 0 ? (s.drive_front ? 0 : demand) : demand * (1 - s.brake_front);
    const bool reverse_drive = wheel_spin && !disabled && !pedals && has_ax && u < -0.05 && wanted_ax < 0 && demand < 0;

    const double u_sign = u < 0 ? -1 : 1, u_safe = std::max(abs_u, low_speed);
    const double relax = std::min(1.0, std::max(speed, 0.5) * dt / relax_length);
    const double target_front = std::atan2(v + (s.a - mass_center_x) * yaw_rate, u_safe) - steer * u_sign;
    const double target_rear = std::atan2(v - (s.b + mass_center_x) * yaw_rate, u_safe);
    alpha_front += (target_front - alpha_front) * relax;
    std::array<double, 2> drive_stations{};
    if (drive_tandem) {
        auto& [tyres, slip] = *drive_tandem;
        drive_stations = tyres.stations(-s.b);
        for (std::size_t axle = 0; axle < drive_stations.size(); ++axle) {
            const double target_slip = std::atan2(v + (drive_stations[axle] - mass_center_x) * yaw_rate, u_safe);
            slip[axle] += (target_slip - slip[axle]) * relax;
        }
        alpha_rear = slip[0] * tyres.front_load_fraction + slip[1] * (1 - tyres.front_load_fraction);
    } else {
        alpha_rear += (target_rear - alpha_rear) * relax;
    }

    const double roll_transfer = hitch_roll_axis_height ?
        2 * (s.roll_stiffness * roll + s.roll_damping * roll_rate + s.mass * ay * *hitch_roll_axis_height) / s.track :
        s.lean ? 0 : 2 * s.mass * ay * s.cg_height / std::max(0.3, s.track);
    const double floor = hitch_roll_axis_height ? 0 : 0.02 * weight;
    const double half_track = s.lean ? 0 : s.track / 2;
    const double cs = std::cos(steer), ss = std::sin(steer);
    double fx = -drag - rolling - grade, fy = 0, mz = 0;
    if (env.wind) {
        const double dx = -std::cos(env.wind_from) * env.wind - pose[4];
        const double dy = -std::sin(env.wind_from) * env.wind - pose[5];
        const double rx = dx * c + dy * sn, ry = -dx * sn + dy * c;
        const double beta = std::atan2(ry, std::abs(rx) + 1e-6);
        const double side_area = pose[8] * pose[10] * 0.85;
        fy = 0.5 * air * side_area * (1.1 * std::sin(beta)) * (rx * rx + ry * ry);
        mz = fy * pose[8] * 0.12;
    }
    double saturation = 0;
    bool sliding = false, locked = false;
    std::array<RollingPatch, 4> patches{};
    for (unsigned i = 0; i < wheel_count; ++i) {
        const bool front = i < (s.lean ? 1u : 2u), left = i % 2 == 0;
        const double axle_load = front ? fz_front : fz_rear;
        const double limit = std::max(0.0, axle_load / 2 - floor);
        const double shift = std::clamp(roll_transfer * (front ? front_roll_share : 1 - front_roll_share) / 2, -limit, limit);
        const double left_load = axle_load / 2 - shift, right_load = axle_load / 2 + shift;
        const double fz = corner_suspension ? support_loads[i] : s.lean ? axle_load : left ? left_load : right_load;
        const double share = fz / std::max(1e-9, corner_suspension || s.lean ? axle_load : left_load + right_load);
        const auto& corner = corners[i];
        if (wheel_assembly_mass > 0 && corner.detached) {
            auto out = output.begin() + vehicle_wheel_output_offset + i * vehicle_wheel_stride;
            std::fill_n(out, vehicle_wheel_stride, 0.0);
            out[12] = 2;
            continue;
        }
        const auto* effect = effects + fault_steer_effect_size + i * fault_wheel_effect_stride;
        const double axle_fx = front ? fx_front : fx_rear;
        const double axle_brake = axle_fx < 0 ? axle_fx : reverse_brake * (front ? s.brake_front : 1 - s.brake_front);
        const double side = s.lean ? 1 : 0.5;
        const double applied_brake = axle_brake * side * effect[4];
        const double px = (front ? s.a : -s.b) - mass_center_x;
        const double py = (s.lean || left ? half_track : -half_track) - mass_center_y;
        const double alpha = front ? alpha_front : alpha_rear;
        const double angle = corner.detached ? 0 : (front ? steer : 0) + corner.toe;
        const double input[]{std::max(0.0, axle_fx) * side + applied_brake, alpha - corner.toe * u_sign,
            (front ? s.cornering_front : s.cornering_rear) * share, fz, env.peak, env.slide,
            effect[2], effect[1] * corner.cornering_scale, double(applied_brake != 0), env.abs_mode,
            u - py * yaw_rate, v + px * yaw_rate, corner.detached ? detached_mu : 0};
        const double tyre_drag = !corner.detached && effect[3] && abs_u > 0.05 ? -sign(u) * effect[3] * fz : 0;
        const auto forces = [&](const double* tyre, double drag_force) {
            const double wx = corner.detached ? tyre[0] : tyre[0] + drag_force, wy = tyre[1];
            if (angle == 0 || tyre[5]) return std::array{wx, wy, wx, wy};
            const double ca = angle == steer ? cs : std::cos(angle), sa = angle == steer ? ss : std::sin(angle);
            return std::array{wx, wy, wx * ca - wy * sa, wx * sa + wy * ca};
        };
        double tyre[wheel_output_stride]{};
        std::array<double, 4> wheel_force{};
        double extra_yaw_moment = 0;
        if (!front && drive_tandem) {
            const auto& [tyres, slip] = *drive_tandem;
            for (std::size_t axle = 0; axle < drive_stations.size() && fz > 0; ++axle) {
                const double fraction = axle == 0 ? tyres.front_load_fraction : 1 - tyres.front_load_fraction;
                const double arm = drive_stations[axle] - mass_center_x;
                const double axle_input[]{input[0] * fraction, slip[axle] - corner.toe * u_sign, input[2] * fraction, fz * fraction,
                    input[4], input[5], input[6], input[7], input[8], input[9], input[10], v + arm * yaw_rate, input[12]};
                double patch[wheel_output_stride];
                solve_wheel_forces(axle_input, patch, 1);
                const auto force = forces(patch, tyre_drag * fraction);
                for (std::size_t component = 0; component < wheel_force.size(); ++component) wheel_force[component] += force[component];
                extra_yaw_moment += (arm - px) * force[3];
                for (std::size_t flag = 2; flag <= 4; ++flag) tyre[flag] = std::max(tyre[flag], patch[flag]);
            }
        } else if (wheel_spin) {
            const double radius = wheel_spin->radius - tyre_compression(i);
            const double bearing_u = (u - py * yaw_rate) * std::cos(angle) + (v + px * yaw_rate) * std::sin(angle);
            const double tyre_u = wheel_spin->wheels[i].rate * radius;
            const double drive_limit = s.power * side / std::max(3.0, std::abs(tyre_u));
            const double desired_drive = reverse_drive ? ((front == (s.drive_front != 0)) ? demand * side : 0) :
                std::max(0.0, axle_fx) * side;
            const double driving = std::clamp(desired_drive, -drive_limit, drive_limit);
            wheel_spin->wheels[i].rate += dt * radius * driving / wheel_spin->spec.inertia;
            double lateral_input[wheel_input_stride];
            std::copy(std::begin(input), std::end(input), lateral_input);
            lateral_input[0] = 0;
            lateral_input[8] = 0;
            if (fz > 0) solve_wheel_forces(lateral_input, tyre, 1);
            const double ca = std::cos(angle), sa = std::sin(angle);
            const double grip = fz * env.peak * effect[2];
            const double lateral = std::min(std::abs(tyre[1]), grip);
            const double available = std::sqrt((grip - lateral) * (grip + lateral));
            double brake_force = reverse_drive ? 0 : std::abs(applied_brake);
            if (fz > 0 && env.abs_mode > 0) brake_force = std::min(brake_force, 0.92 * available);
            patches[i] = {{ca, sa, px * sa - py * ca}, radius,
                dt * wheel_spin->spec.longitudinal_stiffness / std::max({low_speed, std::abs(bearing_u), std::abs(tyre_u)}),
                dt * available, dt * radius * brake_force};
        } else if ((!static_axle_loads && !corner_suspension && !hitch_roll_axis_height) || fz > 0) {
            solve_wheel_forces(input, tyre, 1);
        }
        if (front || !drive_tandem) wheel_force = forces(tyre, tyre_drag);
        const auto [wx, wy, bx, by] = wheel_force;
        fx += bx;
        fy += by;
        mz += px * by - py * bx;
        if (!front && drive_tandem) mz += extra_yaw_moment;
        saturation = std::max(saturation, tyre[2]);
        locked = locked || tyre[3];
        sliding = sliding || tyre[4];
        const double wheel[]{fz, wx, wy, bx, by, alpha, effect[0], effect[4], tyre[2], tyre[3], tyre[4],
            corner.toe, corner.present ? (corner.detached ? 2.0 : 1.0) : 0};
        std::copy(std::begin(wheel), std::end(wheel), output.begin() + vehicle_wheel_output_offset + i * vehicle_wheel_stride);
    }

    if (wheel_spin) {
        Vector rates{u + dt * fx / s.mass, v + dt * fy / s.mass, yaw_rate + dt * mz / s.inertia};
        solve_rolling_patches(*wheel_spin, patches, rates, 1 / s.mass, 1 / s.inertia);
        for (unsigned i = 0; i < patches.size(); ++i) {
            const auto& patch = patches[i];
            if (!(patch.radius > 0)) continue;
            const double force = patch.traction / dt;
            fx += patch.arm[0] * force;
            fy += patch.arm[1] * force;
            mz += patch.arm[2] * force;
            auto* wheel = output.data() + vehicle_wheel_output_offset + i * vehicle_wheel_stride;
            wheel[1] += force;
            wheel[3] += patch.arm[0] * force;
            wheel[4] += patch.arm[1] * force;
            const double patch_speed = spatial::dot(patch.arm, rates);
            const double tread_speed = patch.radius * wheel_spin->wheels[i].rate;
            const double grip = env.peak * wheel[0] * effects[fault_steer_effect_size + i * fault_wheel_effect_stride + 2];
            if (grip > 0) {
                wheel[8] = std::max(wheel[8], std::hypot(force, wheel[2]) / grip);
                wheel[9] = patch.brake_limit > 0 && std::abs(tread_speed) < 0.05 && std::abs(patch_speed) > 0.4;
                wheel[10] = wheel[10] != 0 || (wheel[8] >= 0.99 && std::abs(tread_speed - patch_speed) > 0.15);
                saturation = std::max(saturation, wheel[8]);
                locked = locked || wheel[9];
                sliding = sliding || wheel[10];
            }
        }
    }

    double body[vehicle_body_state_size]{pose[0], pose[1], yaw, yaw_rate, pitch, pitch_rate, roll, roll_rate, ax, ay, pose[4], pose[5],
        u, v, fx, fy, mz, s.mass, s.inertia, dt, c, sn, std::tan(steer), s.wheelbase,
        axle_suspension ? 0 : s.pitch_stiffness, s.pitch_damping, s.pitch_inertia,
        corner_suspension || hitch_roll_axis_height ? 0 : s.roll_stiffness, s.roll_damping, s.roll_inertia, s.cg_height,
        double(holding && !wheel_spin), double(braking && !wheel_spin), s.lean, double(integrate), wheel_spin ? 0 : low_speed * 2, gravity};
    integrate_vehicle_body(body, use_planar_speed);
    pose[0] = body[0]; pose[1] = body[1]; pose[3] = body[2]; pose[7] = body[3];
    pitch = body[4]; pitch_rate = body[5]; roll = body[6]; roll_rate = body[7]; ax = body[8]; ay = body[9];
    if (axle_suspension && !corner_suspension) kick_axle_suspension(dt, -s.mass * ax * s.cg_height * 0.35);
    pose[4] = body[10]; pose[5] = body[11];
    const double skid = speed > 3 && (sliding || saturation > 0.97) ?
        std::min(1.0, (sliding ? 0.6 : 0.3) + speed / 40) : 0;
    const double load = fz_front + fz_rear;
    const double front_load_share = (static_axle_loads || corner_suspension) && load == 0 ? 0 : fz_front / load;
    const double result[]{double(wheel_count), steer, alpha_front, alpha_rear, pitch, pitch_rate, roll, roll_rate, ax, ay,
        saturation, double(sliding), double(locked), env.peak, front_load_share, skid};
    std::copy(std::begin(result), std::end(result), output.begin());
    stepped = true;
}

}  // namespace junction
