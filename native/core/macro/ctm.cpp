#include "macro/ctm.h"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <string>

namespace junction::macro {

namespace {

// Relative slack that keeps an exact grid such as dx = v_f * dt from being rejected by float rounding.
constexpr double kGridSlack = 1e-9;

void require_positive(double value, const char* name) {
    if (!std::isfinite(value) || !(value > 0.0)) {
        throw std::invalid_argument(std::string(name) + " must be positive and finite");
    }
}

}  // namespace

void validate_fd(const LinkFd& fd) {
    require_positive(fd.v_f, "v_f_mps");
    require_positive(fd.w, "w_mps");
    require_positive(fd.k_j, "k_j_veh_per_m_lane");
    require_positive(fd.capacity, "capacity_veh_per_s_lane");
    const double apex = fd.v_f * fd.w * fd.k_j / (fd.v_f + fd.w);
    if (fd.capacity > apex * (1.0 + 1e-12)) {
        throw std::invalid_argument("capacity_veh_per_s_lane exceeds the triangular apex v_f*w*k_j/(v_f+w); only a triangle or a trapezoid is supported");
    }
}

CtmLink::CtmLink(const LinkFd& fd, double length_m, double dx_m, double dt_s, int lanes)
    : v_f_(fd.v_f), w_(fd.w), k_j_(fd.k_j), capacity_(fd.capacity), length_m_(length_m), dx_m_(dx_m), dt_s_(dt_s), lanes_(lanes) {
    validate_fd(fd);
    require_positive(length_m, "length_m");
    require_positive(dx_m, "dx_m");
    require_positive(dt_s, "dt_s");
    if (lanes < 1 || lanes > 16) throw std::invalid_argument("lanes must be an integer in [1, 16]");
    const double cells = length_m / dx_m;
    const double rounded = std::round(cells);
    if (rounded < 1.0 || rounded > 1e7 || std::fabs(cells - rounded) > kGridSlack * rounded) {
        throw std::invalid_argument("length_m must be a whole number of cells of dx_m");
    }
    // Courant condition (K-418): a wave must not cross more than one cell per step. Both wave speeds are checked.
    const double cfl = std::max(v_f_, w_) * dt_s / dx_m;
    if (!(cfl <= 1.0 + kGridSlack)) {
        throw std::invalid_argument("CFL violated: max(v_f, w) * dt / dx = " + std::to_string(cfl) + " exceeds 1");
    }
    k_j_ *= lanes;
    capacity_ *= lanes;
    density_.assign(static_cast<std::size_t>(rounded), 0.0);
    flow_.assign(density_.size() + 1, 0.0);
}

void CtmLink::set_density(std::size_t cell, double density_veh_per_m) {
    if (cell >= density_.size()) throw std::invalid_argument("cell index out of range");
    if (!std::isfinite(density_veh_per_m) || density_veh_per_m < 0.0 || density_veh_per_m > k_j_) {
        throw std::invalid_argument("density must be finite and within [0, k_j]");
    }
    density_[cell] = density_veh_per_m;
}

double CtmLink::sending(double k) const { return std::min(v_f_ * k, capacity_); }

double CtmLink::receiving(double k) const { return std::min(capacity_, std::max(0.0, w_ * (k_j_ - k))); }

StepFlows CtmLink::step(double inflow_limit, double outflow_limit) {
    if (!std::isfinite(inflow_limit) || inflow_limit < 0.0 || !std::isfinite(outflow_limit) || outflow_limit < 0.0) {
        throw std::invalid_argument("boundary limits must be finite and non-negative");
    }
    const std::size_t n = density_.size();
    flow_[0] = std::min(inflow_limit, receiving(density_[0]));
    for (std::size_t i = 1; i < n; ++i) flow_[i] = std::min(sending(density_[i - 1]), receiving(density_[i]));
    flow_[n] = std::min(sending(density_[n - 1]), outflow_limit);
    const double lambda = dt_s_ / dx_m_;
    for (std::size_t i = 0; i < n; ++i) density_[i] += lambda * (flow_[i] - flow_[i + 1]);
    n_in_ += flow_[0] * dt_s_;
    n_out_ += flow_[n] * dt_s_;
    ++steps_;
    return StepFlows{flow_[0], flow_[n]};
}

void CtmLink::restore_state(const std::vector<double>& density, double n_in, double n_out, std::int64_t steps) {
    if (density.size() != density_.size()) throw std::invalid_argument("restore_state: cell count differs");
    for (double k : density) {
        if (!std::isfinite(k) || k < 0.0 || k > k_j_) throw std::invalid_argument("restore_state: density must be finite and within [0, k_j]");
    }
    if (!std::isfinite(n_in) || !std::isfinite(n_out) || steps < 0) throw std::invalid_argument("restore_state: counters must be finite and non-negative");
    density_ = density;
    n_in_ = n_in;
    n_out_ = n_out;
    steps_ = steps;
}

double CtmLink::stored_veh() const {
    double total = 0.0;
    for (double k : density_) total += k * dx_m_;
    return total;
}

CtmNetwork::CtmNetwork(double dt_s) : dt_s_(dt_s) { require_positive(dt_s, "dt_s"); }

std::size_t CtmNetwork::add_link(const std::string& id, const LinkFd& fd, double length_m, double dx_m, int lanes) {
    if (id.empty()) throw std::invalid_argument("link id must not be empty");
    for (const std::string& existing : link_ids_) {
        if (existing == id) throw std::invalid_argument("duplicate link id '" + id + "'");
    }
    links_.emplace_back(fd, length_m, dx_m, dt_s_, lanes);
    link_ids_.push_back(id);
    upstream_node_.push_back(kNone);
    downstream_node_.push_back(kNone);
    last_flows_.emplace_back();
    return links_.size() - 1;
}

void CtmNetwork::add_node(const NetworkNodeSpec& spec) {
    const std::size_t n_in = spec.incoming.size();
    const std::size_t n_out = spec.outgoing.size();
    if (n_in == 0 || n_out == 0) throw std::invalid_argument("node '" + spec.id + "' needs at least one incoming and one outgoing link");
    if (spec.turning.size() != n_in) throw std::invalid_argument("node '" + spec.id + "': turning must have one row per incoming link");
    for (const auto& row : spec.turning) {
        if (row.size() != n_out) throw std::invalid_argument("node '" + spec.id + "': each turning row must have one entry per outgoing link");
    }
    if (!spec.priority.empty() && spec.priority.size() != n_in) throw std::invalid_argument("node '" + spec.id + "': priority must have one entry per incoming link");
    const std::size_t index = nodes_.size();
    for (std::size_t link : spec.incoming) {
        if (link >= links_.size()) throw std::invalid_argument("node '" + spec.id + "': unknown incoming link");
        if (downstream_node_[link] != kNone) throw std::invalid_argument("node '" + spec.id + "': link '" + link_ids_[link] + "' already has a downstream node");
    }
    for (std::size_t link : spec.outgoing) {
        if (link >= links_.size()) throw std::invalid_argument("node '" + spec.id + "': unknown outgoing link");
        if (upstream_node_[link] != kNone) throw std::invalid_argument("node '" + spec.id + "': link '" + link_ids_[link] + "' already has an upstream node");
    }
    // The same link twice in one list would also be caught here, because the first mark makes the second a duplicate.
    for (std::size_t link : spec.incoming) {
        if (downstream_node_[link] == index) throw std::invalid_argument("node '" + spec.id + "': incoming link listed twice");
        downstream_node_[link] = index;
    }
    for (std::size_t link : spec.outgoing) {
        if (upstream_node_[link] == index) throw std::invalid_argument("node '" + spec.id + "': outgoing link listed twice");
        upstream_node_[link] = index;
    }
    nodes_.push_back(spec);
    last_node_.emplace_back();
}

void CtmNetwork::step(const std::vector<double>& inflow_limit, const std::vector<double>& outflow_limit) {
    if (inflow_limit.size() != links_.size() || outflow_limit.size() != links_.size()) {
        throw std::invalid_argument("limits must have one entry per link");
    }
    // Solve every node from the state before this step; nothing moves until all nodes are solved.
    std::vector<double> in_lim = inflow_limit;
    std::vector<double> out_lim = outflow_limit;
    for (std::size_t n = 0; n < nodes_.size(); ++n) {
        const NetworkNodeSpec& spec = nodes_[n];
        NodeInput input;
        input.turning = spec.turning;
        for (std::size_t link : spec.incoming) {
            input.demand.push_back(links_[link].boundary_sending());
            input.priority.push_back(links_[link].capacity());
        }
        if (!spec.priority.empty()) input.priority = spec.priority;
        for (std::size_t link : spec.outgoing) input.supply.push_back(links_[link].boundary_receiving());
        last_node_[n] = solve_node(input);
        for (std::size_t k = 0; k < spec.incoming.size(); ++k) out_lim[spec.incoming[k]] = last_node_[n].in_flow[k];
        for (std::size_t k = 0; k < spec.outgoing.size(); ++k) in_lim[spec.outgoing[k]] = last_node_[n].out_flow[k];
    }
    for (std::size_t l = 0; l < links_.size(); ++l) last_flows_[l] = links_[l].step(in_lim[l], out_lim[l]);
}

}  // namespace junction::macro
