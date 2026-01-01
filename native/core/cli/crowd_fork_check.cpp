// v0.7 T3: forks a World that carries pedestrian_crowd walkers part way through a run, steps the original and the fork side by side and
// compares every agent pose and event of every step. Usage: junction_crowd_fork_check <package-dir> <fork-after-tick>
// With `--coincident` instead of the tick: admits the first two pedestrians of the package at the same point through
// PedestrianCrowd::admit (the CLI never does: K-196) and checks the distance-0 case of the force (K-198 id tie-break).
#include "world/scenario.h"
#include "world/world.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <sstream>
#include <string>

namespace {

std::string digest(const junction::world::StepResult& step, std::size_t& walker_rows) {
    std::ostringstream out;
    out.precision(17);
    out << step.observation.tick;
    for (const auto& agent : step.observation.agents) {
        out << '|' << agent.id;
        for (const double value : agent.pose.position_m) out << ',' << value;
        for (const double value : agent.pose.velocity_mps) out << ',' << value;
        out << ',' << agent.pose.yaw_rad;
        if (agent.type == "pedestrian") ++walker_rows;
    }
    for (const auto& event : step.events) out << '#' << event.type << ':' << event.agent_id;
    return out.str();
}

// Both admission orders must end at the same poses, finite, with the lower id on the + side of the crossing's left normal.
int coincident(const junction::world::Scenario& scenario) {
    using namespace junction::world;
    const std::string state = "green";
    const auto run = [&](bool reversed, double* lateral_a, double* lateral_b) {
        PedestrianCrowd crowd;
        crowd.reset(scenario.pedestrian_crowd, scenario.crosswalks.size());
        std::unordered_set<std::size_t> blocked;
        std::vector<WorldEvent> events;
        CrowdStep step;
        step.index = 0;
        step.scenario = &scenario;
        step.crossing = &scenario.crosswalks[0];
        step.dt = scenario.dt;
        step.signal_state = &state;
        step.vehicle_reserved = [](std::size_t) { return false; };
        const PedestrianRequest* first = &scenario.pedestrians[reversed ? 1 : 0];
        const PedestrianRequest* second = &scenario.pedestrians[reversed ? 0 : 1];
        crowd.admit(step, *first, 0, blocked, events);
        crowd.admit(step, *second, 0, blocked, events);
        for (int i = 0; i < 20; ++i) crowd.advance(step, blocked, events);
        for (const auto& walker : crowd.walkers(0)) {
            if (!std::isfinite(walker.s) || !std::isfinite(walker.ell) || !std::isfinite(walker.vs) || !std::isfinite(walker.vell)) return 1;
            (walker.request->id == "a" ? *lateral_a : *lateral_b) = walker.ell;
        }
        return 0;
    };
    double a1 = 0, b1 = 0, a2 = 0, b2 = 0;
    if (run(false, &a1, &b1) || run(true, &a2, &b2)) {
        std::cerr << "non-finite walker state at distance 0\n";
        return 1;
    }
    if (a1 != a2 || b1 != b2) {
        std::cerr << "admission order changed the poses\n";
        return 1;
    }
    if (!(a1 > b1)) {
        std::cerr << "the id tie-break did not put a on the + side\n";
        return 1;
    }
    std::printf("coincident ok: separated to %.3f m, lateral order a>b\n", a1 - b1);
    return 0;
}

}  // namespace

int main(int argc, char** argv) {
    try {
        if (argc != 3) {
            std::cerr << "Usage: junction_crowd_fork_check <package-dir> <fork-after-tick>\n";
            return 2;
        }
        const auto scenario = junction::world::load_scenario(argv[1]);
        if (std::string(argv[2]) == "--coincident") return coincident(scenario);
        const long fork_after = std::strtol(argv[2], nullptr, 10);
        junction::world::World world;
        world.reset(scenario);
        for (long i = 0; i < fork_after; ++i) world.step();
        junction::world::World copy = world.fork();
        std::size_t steps = 0, rows = 0;
        for (;;) {
            const auto a = world.step();
            std::size_t ignored = 0;
            const auto b = copy.step();
            if (digest(a, rows) != digest(b, ignored)) {
                std::cerr << "fork differs at tick " << a.observation.tick << '\n';
                return 1;
            }
            ++steps;
            if (a.done) break;
        }
        std::printf("fork equal: %zu steps after tick %ld, %zu walker rows\n", steps, fork_after, rows);
        return 0;
    } catch (const std::exception& ex) {
        std::cerr << ex.what() << '\n';
        return 1;
    }
}
