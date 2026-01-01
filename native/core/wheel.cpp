#include "wheel.h"

#include <algorithm>
#include <array>
#include <cmath>

namespace junction {
namespace {

std::array<double, wheel_output_stride> solve_wheel(const double* row) noexcept {
    const double demand = row[0], slip_angle = row[1], cornering = row[2], load = row[3];
    const double mu_peak = row[4], mu_slide = row[5], grip_scale = row[6], cornering_scale = row[7];
    const bool braking = row[8] != 0.0, abs_enabled = row[9] != 0.0;
    const bool regulated_abs = row[9] == regulated_abs_mode;
    const double patch_u = row[10], patch_v = row[11], hub_mu = row[12];

    if (hub_mu > 0.0) {
        const double norm = std::hypot(patch_u, patch_v);
        const bool sliding = norm > 0.05;
        const double drag = sliding ? hub_mu * load / norm : 0.0;
        return {-drag * patch_u, -drag * patch_v, 1.0, 0.0, sliding ? 1.0 : 0.0, 1.0};
    }

    const double lateral = -cornering * slip_angle * cornering_scale;
    const double peak = mu_peak * grip_scale * load * (braking && regulated_abs ? 0.92 : 1.0);
    const double slide_mu = mu_slide * grip_scale;
    const double total = std::hypot(demand, lateral);
    const double saturation = peak > 0.0 ? total / peak : 0.0;
    if (!(saturation > 1.0)) return {demand, lateral, saturation, 0.0, 0.0, 0.0};

    if (braking && regulated_abs) {
        // Pressure modulation keeps the tyre on the effective grip ellipse.
        const double scale = peak / total;
        return {demand * scale, lateral * scale, 1.0, 0.0, 0.0, 0.0};
    }
    if (braking && !abs_enabled) {
        const double slide = slide_mu * load;
        double norm = std::hypot(patch_u, patch_v);
        if (norm == 0.0 || std::isnan(norm)) norm = 1.0;
        return {-slide * patch_u / norm, -slide * patch_v / norm, 1.0, 1.0, 1.0, 1.0};
    }

    const double over = std::min(1.0, (saturation - 1.0) * 2.0);
    const double limit = peak * (1.0 - over) + slide_mu * load * over;
    const double scale = (braking && abs_enabled ? 0.92 : 1.0) * limit / total;
    return {demand * scale, lateral * scale, 1.0, 0.0, over > 0.3 ? 1.0 : 0.0, 0.0};
}

}  // namespace

void solve_wheel_forces(const double* input, double* output, std::size_t count) noexcept {
    for (std::size_t index = 0; index < count; ++index) {
        const auto solved = solve_wheel(input + index * wheel_input_stride);
        std::copy(solved.begin(), solved.end(), output + index * wheel_output_stride);
    }
}

}  // namespace junction
