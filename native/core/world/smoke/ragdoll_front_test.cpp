#include "ragdoll.h"

#include <cmath>
#include <cstdio>
#include <stdexcept>

int main() {
    using junction::FrontLandmarks;
    const auto verify = [](const char* point, double value, double expected) {
        if (std::abs(value - expected) <= 1e-12) return;
        std::fprintf(stderr, "%s: got %.15g, expected %.15g\n", point, value, expected);
        throw std::runtime_error("Unexpected front landmark");
    };
    constexpr double length = 4.63;
    // In the first contour the sill is 0.7 m behind the bumper. The tape goes
    // over the bonnet leading edge: two straight legs of lengths 0.5 m and 0.5 m.
    FrontLandmarks taut_over_edge{0.3, 0.7, 1.1, 1.6, FrontLandmarks::Longitudinal{0.3, 1.4, 1.7, 1.5, 1.5}};
    // Moving the leading edge back puts it below the direct tape from the bumper
    // to the same sill. The tape after the bumper has equal rise and setback.
    FrontLandmarks taut_across_edge = taut_over_edge;
    taut_across_edge.longitudinal->bonnet_leading_edge_setback_m = 0.6;
    taut_across_edge.longitudinal->windscreen_wad_m = 0.7 + std::hypot(0.7, 0.7);
    for (unsigned kind = 0; kind <= 2; ++kind) {
        for (const auto* geometry : {&taut_over_edge, &taut_across_edge}) {
            const auto profile = junction::ragdoll_front(kind, *geometry, length);
            verify("bumper face", profile[2][0], 0);
            verify("leading edge", profile[3][0], -geometry->longitudinal->bonnet_leading_edge_setback_m);
            verify("windscreen base x", profile[4][0], -0.7);
            verify("windscreen base z", profile[4][1], 1.4);
            verify("windscreen top x", profile[5][0], -1.5);
            verify("windscreen top z", profile[5][1], 1.5);
            verify("roof height", profile[6][1], 1.6);
            verify("rear", profile.back()[0], -length);
        }
    }
}
