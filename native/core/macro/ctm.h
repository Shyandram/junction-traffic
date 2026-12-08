#pragma once
// v0.8 T5: link part of a cell transmission model (CTM, Daganzo 1994) with Lebacque's sending/receiving form.
// Standalone: this header and ctm.cpp use only the standard library, so the meso and macro libraries stay independent
// of junction_core_lib (plan D1, D20). Units: m, s, veh; flows are veh/s, densities are veh/m (totals over the lanes of
// the link). The FD is given per lane and scaled by the lane count.
#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

#include "macro/node_model.h"

namespace junction::macro {

// Per-lane fundamental diagram (register K-400): free branch v_f * k, flat top at capacity, queue branch w * (k_j - k).
// capacity <= v_f * w * k_j / (v_f + w) (the triangular apex) is required: a trapezoid or a triangle, never over the apex.
struct LinkFd {
    double v_f = 0.0;       // m/s
    double w = 0.0;         // m/s, backward wave speed
    double k_j = 0.0;       // veh/m/lane
    double capacity = 0.0;  // veh/s/lane
};

// Throws std::invalid_argument naming the bad field. Non-finite and non-positive values and an over-apex capacity are rejected.
void validate_fd(const LinkFd& fd);

struct StepFlows {
    double inflow = 0.0;   // veh/s that really crossed the upstream boundary during the step
    double outflow = 0.0;  // veh/s that really crossed the downstream boundary during the step
};

class CtmLink {
public:
    // dx_m must divide length_m (within 1e-9 relative) and the grid must satisfy the CFL condition
    // max(v_f, w) * dt <= dx (K-418); violations throw std::invalid_argument with "CFL" in the message.
    CtmLink(const LinkFd& fd, double length_m, double dx_m, double dt_s, int lanes = 1);

    std::size_t cell_count() const { return density_.size(); }
    double length_m() const { return length_m_; }
    double dx_m() const { return dx_m_; }
    double dt_s() const { return dt_s_; }
    int lanes() const { return lanes_; }
    double jam_density() const { return k_j_; }       // link total, veh/m
    double capacity() const { return capacity_; }     // link total, veh/s
    double critical_density() const { return capacity_ / v_f_; }

    // Throws when the density is not finite or outside [0, k_j].
    void set_density(std::size_t cell, double density_veh_per_m);
    const std::vector<double>& density() const { return density_; }

    // Lebacque demand and supply of a cell at density k (veh/s).
    double sending(double k) const;
    double receiving(double k) const;
    // Flow the downstream end of the link can send into a node and flow the upstream end can take from one.
    double boundary_sending() const { return sending(density_.back()); }
    double boundary_receiving() const { return receiving(density_.front()); }

    // One time step. inflow_limit and outflow_limit are upper bounds (veh/s) on what crosses the two boundaries; the flows
    // that really cross are min(limit, receiving of the first cell) and min(limit, sending of the last cell). Limits must be
    // finite and >= 0. Interior flows are min(sending upstream cell, receiving downstream cell). Order of evaluation is
    // fixed (cell 0 upwards) and nothing is hashed, so equal inputs give equal bytes.
    StepFlows step(double inflow_limit, double outflow_limit);

    // Real-valued ledger (design 6.4): vehicles that entered and left through the two boundaries, and the content.
    double n_in() const { return n_in_; }
    double n_out() const { return n_out_; }
    double stored_veh() const;
    std::int64_t step_count() const { return steps_; }

    // v0.8 T7: put the link back into a saved state (checkpoint restore). Densities must be finite and within [0, k_j]; the cell count must match.
    void restore_state(const std::vector<double>& density, double n_in, double n_out, std::int64_t steps);

private:
    double v_f_;
    double w_;
    double k_j_;
    double capacity_;
    double length_m_;
    double dx_m_;
    double dt_s_;
    int lanes_;
    std::vector<double> density_;
    std::vector<double> flow_;  // scratch: flow_[i] crosses the upstream face of cell i; flow_[n] the downstream boundary
    double n_in_ = 0.0;
    double n_out_ = 0.0;
    std::int64_t steps_ = 0;
};

// v0.8 T6: links joined by nodes of the Tampere-like class (node_model.h). Every node reads the boundary sending and receiving of its
// links BEFORE any link moves, solves its node, and the link steps then take the solved flows as boundary limits, so the result does not
// depend on the order of the nodes. A link end that no node touches is an origin (upstream end) or a destination (downstream end) and
// takes the limit passed to step(); a link end that a node touches ignores the entry for it.
struct NetworkNodeSpec {
    std::string id;
    std::vector<std::size_t> incoming;         // link indices whose downstream end is this node
    std::vector<std::size_t> outgoing;         // link indices whose upstream end is this node
    std::vector<std::vector<double>> turning;  // [incoming][outgoing], rows sum to 1
    std::vector<double> priority;              // per incoming link; empty means the link capacities (oriented capacity proportional)
};

class CtmNetwork {
public:
    explicit CtmNetwork(double dt_s);

    // All links share the network time step. Returns the link index. Ids must be unique.
    std::size_t add_link(const std::string& id, const LinkFd& fd, double length_m, double dx_m, int lanes = 1);
    // A link has at most one downstream node and at most one upstream node; sizes must agree (std::invalid_argument otherwise).
    void add_node(const NetworkNodeSpec& spec);

    std::size_t link_count() const { return links_.size(); }
    std::size_t node_count() const { return nodes_.size(); }
    CtmLink& link(std::size_t index) { return links_.at(index); }
    const CtmLink& link(std::size_t index) const { return links_.at(index); }
    const std::string& link_id(std::size_t index) const { return link_ids_.at(index); }
    const NetworkNodeSpec& node(std::size_t index) const { return nodes_.at(index); }
    bool has_upstream_node(std::size_t link_index) const { return upstream_node_.at(link_index) != kNone; }
    bool has_downstream_node(std::size_t link_index) const { return downstream_node_.at(link_index) != kNone; }
    // What the node solver returned in the last step, and the flows that really crossed each link's two ends.
    const NodeOutput& last_node_flows(std::size_t node_index) const { return last_node_.at(node_index); }
    const StepFlows& last_link_flows(std::size_t link_index) const { return last_flows_.at(link_index); }
    double dt_s() const { return dt_s_; }

    // inflow_limit / outflow_limit: one entry per link, veh/s, finite and >= 0; used for origin ends and destination ends only.
    void step(const std::vector<double>& inflow_limit, const std::vector<double>& outflow_limit);

private:
    static constexpr std::size_t kNone = static_cast<std::size_t>(-1);
    double dt_s_;
    std::vector<CtmLink> links_;
    std::vector<std::string> link_ids_;
    std::vector<NetworkNodeSpec> nodes_;
    std::vector<std::size_t> upstream_node_;    // per link: node whose outgoing list holds it
    std::vector<std::size_t> downstream_node_;  // per link: node whose incoming list holds it
    std::vector<NodeOutput> last_node_;
    std::vector<StepFlows> last_flows_;
};

}  // namespace junction::macro
