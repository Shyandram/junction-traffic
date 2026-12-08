#include "macro/node_model.h"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <string>

namespace junction::macro {

namespace {

constexpr double kRowSumSlack = 1e-9;

[[noreturn]] void bad(const std::string& message) { throw std::invalid_argument("node: " + message); }

}  // namespace

NodeOutput solve_node(const NodeInput& input) {
    const std::size_t n_in = input.demand.size();
    const std::size_t n_out = input.supply.size();
    if (n_in == 0 || n_out == 0) bad("needs at least one incoming and one outgoing link");
    if (input.turning.size() != n_in) bad("turning must have one row per incoming link");
    if (input.priority.size() != n_in) bad("priority must have one entry per incoming link");
    for (std::size_t i = 0; i < n_in; ++i) {
        if (!std::isfinite(input.demand[i]) || input.demand[i] < 0.0) bad("demand must be finite and non-negative");
        if (!std::isfinite(input.priority[i]) || !(input.priority[i] > 0.0)) bad("priority must be finite and positive");
        if (input.turning[i].size() != n_out) bad("each turning row must have one entry per outgoing link");
    }
    for (std::size_t j = 0; j < n_out; ++j) {
        if (!std::isfinite(input.supply[j]) || input.supply[j] < 0.0) bad("supply must be finite and non-negative");
    }
    // Turning fractions are normalised by their row sum (after the 1e-9 check) so that sum in = sum out holds to rounding.
    std::vector<std::vector<double>> f = input.turning;
    for (std::size_t i = 0; i < n_in; ++i) {
        double row = 0.0;
        for (std::size_t j = 0; j < n_out; ++j) {
            if (!std::isfinite(f[i][j]) || f[i][j] < 0.0) bad("turning fractions must be finite and non-negative");
            row += f[i][j];
        }
        if (!(std::fabs(row - 1.0) <= kRowSumSlack)) bad("each turning row must sum to 1");
        for (std::size_t j = 0; j < n_out; ++j) f[i][j] /= row;
    }

    NodeOutput out;
    out.in_flow.assign(n_in, 0.0);
    out.out_flow.assign(n_out, 0.0);
    out.alpha.assign(n_out, 1.0);

    std::vector<double> reduced = input.supply;  // R_j'
    std::vector<char> fixed(n_in, 0);
    std::size_t open = n_in;
    auto fix = [&](std::size_t i, double q) {
        out.in_flow[i] = q;
        fixed[i] = 1;
        --open;
        for (std::size_t j = 0; j < n_out; ++j) reduced[j] -= f[i][j] * q;
    };
    // An approach without demand is demand constrained at any alpha; fixing it first keeps it out of every share.
    for (std::size_t i = 0; i < n_in; ++i) {
        if (input.demand[i] == 0.0) fix(i, 0.0);
    }
    std::vector<double> alpha(n_out);
    while (open > 0) {
        // alpha_j over the open approaches that feed exit j; an exit without open approaches has no alpha.
        std::size_t star = n_out;
        for (std::size_t j = 0; j < n_out; ++j) {
            double share = 0.0;
            for (std::size_t i = 0; i < n_in; ++i) {
                if (!fixed[i]) share += f[i][j] * input.priority[i];
            }
            if (share > 0.0) {
                alpha[j] = std::max(0.0, reduced[j]) / share;
                if (star == n_out || alpha[j] < alpha[star]) star = j;
            }
        }
        if (star == n_out) bad("internal: an open approach feeds no exit");  // cannot happen after validation
        bool demand_constrained = false;
        std::vector<std::size_t> batch;
        for (std::size_t i = 0; i < n_in; ++i) {
            if (!fixed[i] && f[i][star] > 0.0 && input.demand[i] <= alpha[star] * input.priority[i]) batch.push_back(i);
        }
        if (!batch.empty()) {
            demand_constrained = true;
            for (std::size_t i : batch) fix(i, input.demand[i]);
        }
        if (!demand_constrained) {
            // Step 4b: every open approach of the exit is supply constrained and gets its share alpha * priority.
            out.alpha[star] = alpha[star];
            for (std::size_t i = 0; i < n_in; ++i) {
                if (!fixed[i] && f[i][star] > 0.0) fix(i, std::min(input.demand[i], alpha[star] * input.priority[i]));
            }
        }
    }
    for (std::size_t j = 0; j < n_out; ++j) {
        double total = 0.0;
        for (std::size_t i = 0; i < n_in; ++i) total += f[i][j] * out.in_flow[i];
        out.out_flow[j] = total;
    }
    return out;
}

}  // namespace junction::macro
