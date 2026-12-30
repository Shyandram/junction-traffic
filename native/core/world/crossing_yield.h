#pragma once
// closed_loop.behaviour.yield_at_crossing (at-crossing-v1; off without the key, which the importer writes for the real places; rule sheet question 12): a turner at a light judges
// the ones he gives way to at the place where the two paths cross, not by their whole paths and their stop lines. This is the
// geometry: for two movements and the reach of two bodies, the stretch of each path on which the bodies can meet.
#include <algorithm>
#include <cmath>
#include <cstddef>
#include <map>
#include <optional>
#include <tuple>
#include <unordered_map>
#include <utility>
#include <vector>

namespace junction {

struct CrossingStretch {
    double mine_in = 0, mine_out = 0;    // metres along the turner's movement
    double other_in = 0, other_out = 0;  // metres along the other's movement
};

class CrossingGeometry {
public:
    static constexpr double step_m = 0.25;
    // Points every step_m from the start of the movement (and its end), by the permit's key.
    void add(std::size_t key, std::vector<std::pair<double, double>> points) { paths_[key] = std::move(points); }

    // `reach`: the two centre lines closer than this and the bodies can meet. None where the paths do not cross: they never come
    // that close, they end together (a merge) or start together (a fork); there the rule without this option holds.
    std::optional<CrossingStretch> stretch(std::size_t mine, std::size_t other, double reach) const {
        const int rounded = static_cast<int>(std::ceil(reach * 10));  // rounded up, to a tenth of a metre
        const auto id = std::make_tuple(mine, other, rounded);
        if (const auto known = known_.find(id); known != known_.end()) return known->second;
        const auto a = paths_.find(mine), b = paths_.find(other);
        std::optional<CrossingStretch> found;
        if (a != paths_.end() && b != paths_.end()) {
            const auto met = [&](const auto& path, const auto& against) {
                std::pair<std::size_t, std::size_t> range{path.size(), 0};
                for (std::size_t i = 0; i < path.size(); ++i) {
                    for (const auto& q : against) {
                        if (std::hypot(path[i].first - q.first, path[i].second - q.second) < rounded / 10.0) {
                            range.first = std::min(range.first, i);
                            range.second = i;
                            break;
                        }
                    }
                }
                return range;
            };
            const auto on_a = met(a->second, b->second), on_b = met(b->second, a->second);
            const bool merge = on_a.second + 1 >= a->second.size() || on_b.second + 1 >= b->second.size();
            const bool fork = on_a.first == 0 && on_b.first == 0;
            if (on_a.first < a->second.size() && !merge && !fork) {
                found = CrossingStretch{on_a.first * step_m, on_a.second * step_m, on_b.first * step_m, on_b.second * step_m};
            }
        }
        known_[id] = found;
        return found;
    }

private:
    std::unordered_map<std::size_t, std::vector<std::pair<double, double>>> paths_;
    mutable std::map<std::tuple<std::size_t, std::size_t, int>, std::optional<CrossingStretch>> known_;
};

}  // namespace junction
