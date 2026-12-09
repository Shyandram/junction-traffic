#include "world/behaviour/sampler.h"

#include "world/behaviour/normal.h"
#include "world/engine_streams.h"

#include <cmath>
#include <stdexcept>

namespace junction::world::behaviour {

double StreamKey::uniform(std::string_view purpose, std::string_view vehicle_id) const {
    if (zero_variance) return 0.5;
    return keyed_uniform(version, seed, purpose, vehicle_id);
}

double Latents::get(int index) {
    if (index < 0 || index > 3) throw std::runtime_error("latent dimension must be 0..3");
    if (!have_[static_cast<std::size_t>(index)]) {
        const std::string purpose = "latent.z" + std::to_string(index + 1);
        value_[static_cast<std::size_t>(index)] = ppnd16(stream_.uniform(purpose, id_));
        have_[static_cast<std::size_t>(index)] = true;
    }
    return value_[static_cast<std::size_t>(index)];
}

double realise(const Param& param, Latents& latents, double u) {
    if (!(u > 0 && u < 1)) throw std::runtime_error("u must be in (0, 1)");
    // shiftBase: the loadings in DIMENSIONS order, only the non-zero ones (compose.js).
    double shift_base = 0;
    for (int k = 0; k < 4; ++k) {
        const double loading = param.loadings[static_cast<std::size_t>(k)];
        if (loading != 0) shift_base += loading * latents.get(k);
    }
    const double sigma_eff = param.sigma;
    double theta;
    if (param.family == Family::TruncNormal) {
        const double m = shift_base == 0 ? param.median : param.median + shift_base;
        theta = sigma_eff == 0 ? m : m + sigma_eff * truncated_standard_normal((param.lo - m) / sigma_eff, (param.hi - m) / sigma_eff, u);
    } else {
        const double epsilon = sigma_eff == 0 ? 0 : ppnd16(u);
        const double shift = shift_base + sigma_eff * epsilon;
        theta = shift == 0 ? param.median : from_link(param.family, to_link(param.family, param.median) + shift);
    }
    return theta < param.lo ? param.lo : (theta > param.hi ? param.hi : theta);
}

double draw_value(const StreamKey& stream, const Param& param, std::string_view purpose, std::string_view vehicle_id, Latents& latents) {
    return realise(param, latents, stream.uniform(purpose, vehicle_id));
}

}  // namespace junction::world::behaviour
