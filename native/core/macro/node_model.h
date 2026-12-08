#pragma once
// v0.8 T6: node model of the "Tampere-like" class for the CTM (plan D6, register K-416).
//
// "Tampere-like" is a label, not a claim of equivalence: the full text of Tampere et al. (2011) could not be read (abstract only), and
// Daganzo (1995) could not be read either. The rule below follows Corthout (2012), doctoral dissertation, KU Leuven, chapter 4
// (oriented capacity proportional node model, eqs 4.7-4.9 and 4.14-4.17, solution algorithm section 4.3), which states that with two
// incoming and one outgoing link it reduces to the merge model of Daganzo (1995) and with one incoming and two outgoing links to the
// diverge model. See research/v08/node-examples.json for the sources and the hand calculations the tests use.
//
// Standalone (standard library only), a pure function of its input: no state, no hashing, fixed iteration order.
// Units: any consistent flow unit (veh/s in the CTM, veh/h in the hand examples); the rule is scale free.
#include <cstddef>
#include <vector>

namespace junction::macro {

struct NodeInput {
    std::vector<double> demand;                // S_i >= 0, what incoming link i can send (veh/s)
    std::vector<double> supply;                // R_j >= 0, what outgoing link j can receive (veh/s)
    std::vector<std::vector<double>> turning;  // f_ij >= 0, one row per incoming link, rows sum to 1 (within 1e-9)
    std::vector<double> priority;              // p_i > 0 per incoming link; the CTM passes the link capacities (oriented capacity proportional)
};

struct NodeOutput {
    std::vector<double> in_flow;   // q_i, 0 <= q_i <= S_i
    std::vector<double> out_flow;  // sum_i f_ij q_i <= R_j
    std::vector<double> alpha;     // reduction factor of exit j when it binds a supply-constrained approach, otherwise 1
};

// Throws std::invalid_argument naming the bad field. Rules:
//   * oriented priority P_ij = f_ij p_i; for every exit j with a set U_j of approaches not yet fixed,
//     alpha_j = R_j' / sum_{i in U_j} P_ij (R_j' = supply minus what the fixed approaches send there);
//   * take the exit j* with the smallest alpha; approaches of U_j* with S_i <= alpha_j* p_i are demand constrained (q_i = S_i), fixed
//     first; if there is none, every approach of U_j* is supply constrained: q_i = alpha_j* p_i;
//   * a fixed approach leaves all U_j and its flow is taken off R_j' of every exit it feeds (so all its flows keep the turning
//     fractions: FIFO), and the step repeats until no approach is left;
//   * one approach and one exit reduce to min(S, R); a restricted merge shares the supply in the ratio of the priorities when every
//     demand is at least its share.
NodeOutput solve_node(const NodeInput& input);

}  // namespace junction::macro
