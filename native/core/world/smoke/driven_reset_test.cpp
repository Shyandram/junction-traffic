// Usage: junction_driven_reset_test <package-dir> <driven-id> <ticks>
// A world that has run one episode with the driven car's pedals gives, after reset, the same second episode as a new world:
// with pedals again from the start, and without them.
#include "world/world.h"

#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <string>

namespace {

using namespace junction::world;

std::string episode(World& world, const Scenario& scenario, bool pedals, long ticks) {
    world.reset(scenario);
    std::string rows;
    bool on_road = false;
    for (long tick = 0; tick < ticks; ++tick) {
        StepActions actions;
        if (pedals && on_road) actions.driven_controls.emplace(scenario.driven_id, DrivenControl{0.05, 0.3, 0});
        const auto result = world.step(actions);
        on_road = false;
        for (const auto& agent : result.observation.agents) {
            if (agent.id == scenario.driven_id) on_road = true;
            char row[256];
            std::snprintf(row, sizeof row, "%ld %s %.17g %.17g %.17g %.17g\n", tick, agent.id.c_str(),
                agent.pose.position_m[0], agent.pose.position_m[1], agent.pose.yaw_rad, agent.pose.velocity_mps[0]);
            rows += row;
        }
    }
    return rows;
}

}  // namespace

int main(int argc, char** argv) {
    try {
        if (argc != 4) {
            std::cerr << "Usage: junction_driven_reset_test <package-dir> <driven-id> <ticks>\n";
            return 2;
        }
        auto scenario = load_scenario(argv[1]);
        scenario.driven_id = argv[2];
        const long ticks = std::strtol(argv[3], nullptr, 10);
        std::size_t compared = 0;
        for (const bool second : {true, false}) {
            World fresh, used;
            const auto expected = episode(fresh, scenario, second, ticks);
            episode(used, scenario, true, ticks);
            const auto got = episode(used, scenario, second, ticks);
            if (expected != got) {
                std::cerr << "the second episode " << (second ? "with" : "without") << " pedals differs from a new world's\n";
                return 1;
            }
            compared += expected.size();
        }
        World fresh, driven;
        if (episode(fresh, scenario, false, ticks) == episode(driven, scenario, true, ticks)) {
            std::cerr << "the pedals changed nothing: the test drives no car\n";
            return 1;
        }
        std::printf("driven reset ok: %zu bytes compared\n", compared);
        return 0;
    } catch (const std::exception& ex) {
        std::cerr << ex.what() << '\n';
        return 1;
    }
}
