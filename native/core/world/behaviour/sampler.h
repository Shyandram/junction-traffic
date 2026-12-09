#pragma once

#include "world/behaviour/families.h"

#include <array>
#include <cstdint>
#include <string>
#include <string_view>

namespace junction::world::behaviour {

// Port of library/behaviour/{sampler,compose}.js (v0.9 T10): the latent draws and the layer composition theta = clip(g^-1(g(median) + shift + sigma * eps)).
// A draw is a pure function of its five hash fields [modelVersion, seed, purpose, vehicleId, eventKey] (world/engine_streams.h keyed_uniform): nothing
// here depends on call order, on another draw, or on a time step. Per-vehicle draws only (D10 a): the event key is always empty.
//
// Not ported, on purpose: the situation (gamma, gammaSigma) and dynamic-state (delta) layers. They need inputs a C++ arrival does not have yet
// (rain, night, waiting time ...) and compileParameterSet already rejects every non-zero gammaSigma and delta; the C++ loader also rejects a non-zero gamma.

// The random stream of one parameter set: the version text, the seed, and the D19 zero-variance switch (every uniform is then 0.5).
struct StreamKey {
    std::string version;
    std::int64_t seed = 0;
    bool zero_variance = false;
    double uniform(std::string_view purpose, std::string_view vehicle_id) const;
};

// One compiled entry reduced to what composition needs. loadings[k] is the loading on z(k+1); an unused dimension is 0.
struct Param {
    Family family = Family::LogNormal;
    double median = 0;
    double sigma = 0;
    std::array<double, 4> loadings{};
    double lo = 0;
    double hi = 0;
};

// The latent normals z1..z4 of one vehicle, drawn on first use: z_k = ppnd16(u) with u from purpose "latent.z<k>" (sampler.js drawLatents).
class Latents {
public:
    Latents(const StreamKey& stream, std::string_view vehicle_id) : stream_(stream), id_(vehicle_id) {}
    double get(int index);  // index 0..3
private:
    const StreamKey& stream_;
    std::string id_;
    std::array<double, 4> value_{};
    std::array<bool, 4> have_{};
};

// compose.js realise() for one trait: u in (0, 1) is the uniform of purpose "trait.<engine>.<quantity>".
double realise(const Param& param, Latents& latents, double u);

// sampler.js drawValue() with D10 (a): the per-vehicle trait of `purpose` ("trait.corridor.acceleration" ...).
double draw_value(const StreamKey& stream, const Param& param, std::string_view purpose, std::string_view vehicle_id, Latents& latents);

}  // namespace junction::world::behaviour
