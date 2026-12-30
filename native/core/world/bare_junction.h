#pragma once

#include <functional>
#include <map>
#include <optional>
#include <set>
#include <string>
#include <tuple>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace junction::world {

struct Agent;
struct Scenario;
struct WorldEvent;

struct BareJunctionLeader {
    double rear_gap;
    std::string id;
    double preferred_braking;
    double headway;
};

struct BareJunctionDecision {
    std::unordered_map<std::string, double> caps;
    std::vector<std::pair<const Agent*, double>> sweeps;
};

// The phase-1b unsigned-junction rule (research/corridor-bare-junction.mjs).
// Decisions use only step-start bodies; the world applies the caps and prewrites the sweeps.
class BareJunction {
public:
    BareJunctionDecision plan(const Scenario& scenario, const std::vector<Agent>& agents,
        const std::unordered_set<std::string>& closed,
        const std::function<double(const Agent&)>& braking_for,
        const std::function<std::optional<BareJunctionLeader>(const Agent&, double)>& leader_of,
        std::vector<WorldEvent>& events,
        const std::set<std::pair<std::string, std::string>>& unseen = {});  // {ahead, behind}: record_only contacts

private:
    struct Planner;
    using Path = std::vector<std::size_t>;
    std::map<std::tuple<Path, Path, double, double, double, double, double, double, double>, double> static_backs_;
    std::map<std::tuple<Path, Path, double>, double> shared_strips_;
    std::set<std::pair<std::string, std::vector<std::string>>> standoffs_;
};

}  // namespace junction::world
