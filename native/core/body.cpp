#include "body.h"

#include <algorithm>
#include <cmath>

namespace junction {
namespace {

enum StateField {
    X, Y, Yaw, YawRate, Pitch, PitchRate, Roll, RollRate, Ax, Ay, Vx, Vy,
    U, V, Fx, Fy, Moment, Mass, Inertia, Step, CosYaw, SinYaw, TanSteer, Wheelbase,
    PitchStiffness, PitchDamping, PitchInertia, RollStiffness, RollDamping, RollInertia, CgHeight,
    Holding, Braking, Lean, IntegratePose, BlendSpeed, Gravity, StateFieldCount,
};
static_assert(StateFieldCount == vehicle_body_state_size, "vehicle body packet size");

void integrate_suspension(double& angle, double& rate, double moment, double stiffness,
    double damping, double inertia, double step) noexcept {
    const double acceleration = (moment - stiffness * angle - damping * rate) / inertia;
    rate += acceleration * step;
    angle += rate * step;
}

}  // namespace

void integrate_vehicle_body(double* state, bool use_planar_speed) noexcept {
    double u = state[U], v = state[V];
    double& yaw_rate = state[YawRate];
    const double step = state[Step];
    double du = state[Fx] / state[Mass];
    double dv = state[Fy] / state[Mass];
    double dr = state[Moment] / state[Inertia];
    if (state[Holding] != 0.0) {
        u = 0.0;
        du = 0.0;
        const double decay = std::max(0.0, 1.0 - 8.0 * step);
        v *= decay;
        yaw_rate *= decay;
        dv = 0.0;
        dr = 0.0;
    }

    const double speed = use_planar_speed ? std::hypot(u, v) : std::abs(u);
    const double blend = state[BlendSpeed] > 0 ? std::max(0.0, 1.0 - speed / state[BlendSpeed]) : 0;
    const double yaw_kinematic = u * state[TanSteer] / state[Wheelbase];
    const double u_next = u + du * step;
    const bool crossed_zero = u != 0.0 && (u_next == 0.0 || std::signbit(u_next) != std::signbit(u) || std::isnan(u_next));
    const double u_final = state[Braking] != 0.0 && crossed_zero ? 0.0 : u_next;
    const double v_next = (v + dv * step) * (1.0 - blend) + v * blend * std::max(0.0, 1.0 - 10.0 * step);
    yaw_rate = (yaw_rate + dr * step) * (1.0 - blend) + yaw_kinematic * blend;
    state[Ax] = (u_final - u) / step;
    state[Ay] = dv * (1.0 - blend) + u_final * yaw_rate * blend;

    if (state[PitchStiffness] != 0.0) {
        const double moment = -state[Mass] * state[Ax] * state[CgHeight] * 0.35;
        integrate_suspension(state[Pitch], state[PitchRate], moment, state[PitchStiffness],
            state[PitchDamping], state[PitchInertia], step);
    }
    if (state[Lean] != 0.0) {
        const double lean = std::atan2(state[Ay], state[Gravity]);
        state[Roll] += (lean - state[Roll]) * std::min(1.0, step * 6.0);
    } else if (state[RollStiffness] != 0.0) {
        const double moment = state[Mass] * state[Ay] * state[CgHeight] * 0.4;
        integrate_suspension(state[Roll], state[RollRate], moment, state[RollStiffness],
            state[RollDamping], state[RollInertia], step);
    }

    state[Vx] = u_final * state[CosYaw] - v_next * state[SinYaw];
    state[Vy] = u_final * state[SinYaw] + v_next * state[CosYaw];
    if (state[IntegratePose] != 0.0) {
        state[X] += state[Vx] * step;
        state[Y] += state[Vy] * step;
        state[Yaw] += yaw_rate * step;
    }
}

void advance_rigid_bodies(double* states, std::size_t count, double seconds) noexcept {
    for (std::size_t index = 0; index < count; ++index) {
        double* row = states + index * rigid_body_stride;
        for (std::size_t field = 0; field < rigid_body_stride / 2; ++field) {
            row[field] += row[field + rigid_body_stride / 2] * seconds;
        }
    }
}

void sample_suspension_modes(double* modes, std::size_t count) noexcept {
    for (std::size_t index = 0; index < count; ++index) {
        double* row = modes + index * suspension_mode_stride;
        const double w = row[2], t = row[6];
        if (t == 0) continue;
        // Exact critically damped response to a quadratic equilibrium target.
        const double p2 = row[5], p1 = row[4] - 4 * p2 / w, p0 = row[3] - 2 * p1 / w - 2 * p2 / (w * w);
        const double displacement = row[0] - p0, rate = row[1] - p1;
        const double transient = rate + w * displacement;
        const double decay = std::exp(-w * t);
        row[0] = p0 + t * (p1 + t * p2) + (decay == 0 ? 0 : (displacement + transient * t) * decay);
        row[1] = p1 + 2 * p2 * t + (decay == 0 ? 0 : (rate - w * transient * t) * decay);
    }
}

}  // namespace junction
