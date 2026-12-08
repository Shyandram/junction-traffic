// junction_macro_cli: command line of the v0.8 macroscopic (CTM) library.
//   junction_macro_cli case <case.json | ->      one link, one case (this file documents the format in native/core/macro/README.md)
//   junction_macro_cli node <nodes.json | ->     a batch of single nodes (Tampere-like node model, T6)
//   junction_macro_cli network <net.json | ->    links joined by nodes (T6)
// The result is one JSON document on stdout; every error is one line on stderr and exit code 1, with nothing on stdout.
#include "macro/ctm.h"
#include "macro/node_model.h"
#include "macro/handoff.h"
#include "meso/json.h"

#include <charconv>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <fstream>
#include <iostream>
#include <iterator>
#include <map>
#include <memory>
#include <set>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

#include "yyjson.h"

namespace {

using junction::macro::CtmLink;
using junction::macro::CtmNetwork;
using junction::macro::LinkFd;
using junction::macro::NetworkNodeSpec;
using junction::macro::NodeInput;
using junction::macro::NodeOutput;

const char* kUsage =
    "Usage: junction_macro_cli case <case.json | ->\n"
    "       junction_macro_cli node <nodes.json | ->\n"
    "       junction_macro_cli network <network.json | ->\n"
    "       junction_macro_cli hybrid <case.json | -> [--roundtrip-at <tick>] [--checkpoint-at <tick> --checkpoint-out <file>]\n"
    "       junction_macro_cli --help\n";

constexpr const char* kCaseSchema = "junction-macro-case-v1";
constexpr const char* kResultSchema = "junction-macro-result-v1";
constexpr const char* kNodeSchema = "junction-macro-node-v1";
constexpr const char* kNodeResultSchema = "junction-macro-node-result-v1";
constexpr const char* kNetworkSchema = "junction-macro-network-v1";
constexpr const char* kNetworkResultSchema = "junction-macro-network-result-v1";

[[noreturn]] void fail(const std::string& message) { throw std::runtime_error(message); }

void only_keys(yyjson_val* obj, const std::set<std::string>& allowed, const std::string& where) {
    if (!yyjson_is_obj(obj)) fail(where + ": expected an object");
    size_t idx, max;
    yyjson_val *key, *val;
    yyjson_obj_foreach(obj, idx, max, key, val) {
        const std::string name(yyjson_get_str(key), yyjson_get_len(key));
        if (!allowed.count(name)) fail(where + ": unknown key '" + name + "'");
    }
}

double finite_number(yyjson_val* obj, const char* key, const std::string& where, bool required, double fallback = 0.0) {
    yyjson_val* v = yyjson_obj_get(obj, key);
    if (!v) {
        if (required) fail(where + ": missing '" + key + "'");
        return fallback;
    }
    if (!yyjson_is_num(v)) fail(where + ": '" + key + "' must be a number");
    const double value = yyjson_get_num(v);
    if (!std::isfinite(value)) fail(where + ": '" + key + "' must be finite");
    return value;
}

std::int64_t whole_number(yyjson_val* obj, const char* key, const std::string& where, bool required, std::int64_t fallback) {
    yyjson_val* v = yyjson_obj_get(obj, key);
    if (!v) {
        if (required) fail(where + ": missing '" + key + "'");
        return fallback;
    }
    if (!yyjson_is_int(v)) fail(where + ": '" + key + "' must be an integer");
    return yyjson_get_sint(v);
}

std::string read_all(const std::string& path) {
    if (path == "-") return std::string(std::istreambuf_iterator<char>(std::cin), std::istreambuf_iterator<char>());
    std::ifstream in(path, std::ios::binary);
    if (!in) fail("cannot read " + path);
    return std::string(std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>());
}

// Shortest decimal text that parses back to the same double (locale independent, so the output bytes are reproducible).
void put_number(std::string& out, double value) {
    char buffer[64];
    const auto result = std::to_chars(buffer, buffer + sizeof buffer, value);
    out.append(buffer, result.ptr);
}

void put_density(std::string& out, const std::vector<double>& density) {
    out += '[';
    for (std::size_t i = 0; i < density.size(); ++i) {
        if (i) out += ',';
        put_number(out, density[i]);
    }
    out += ']';
}

std::string run_link_case(const std::string& text) {
    yyjson_read_err err{};
    yyjson_doc* raw = yyjson_read_opts(const_cast<char*>(text.data()), text.size(), YYJSON_READ_NOFLAG, nullptr, &err);
    if (!raw) fail(std::string("invalid JSON (") + (err.msg ? err.msg : "parse error") + ")");
    std::shared_ptr<yyjson_doc> doc(raw, yyjson_doc_free);
    yyjson_val* root = yyjson_doc_get_root(raw);
    only_keys(root, {"schema", "fd", "link", "initial", "inflow_veh_per_s", "outflow_veh_per_s", "steps", "record_stride"}, "case");
    yyjson_val* schema = yyjson_obj_get(root, "schema");
    if (!yyjson_is_str(schema) || std::string(yyjson_get_str(schema)) != kCaseSchema) fail(std::string("case: schema must be '") + kCaseSchema + "'");

    yyjson_val* fd_obj = yyjson_obj_get(root, "fd");
    only_keys(fd_obj, {"v_f_mps", "w_mps", "k_j_veh_per_m_lane", "capacity_veh_per_s_lane"}, "fd");
    LinkFd fd;
    fd.v_f = finite_number(fd_obj, "v_f_mps", "fd", true);
    fd.w = finite_number(fd_obj, "w_mps", "fd", true);
    fd.k_j = finite_number(fd_obj, "k_j_veh_per_m_lane", "fd", true);
    fd.capacity = finite_number(fd_obj, "capacity_veh_per_s_lane", "fd", true);

    yyjson_val* link_obj = yyjson_obj_get(root, "link");
    only_keys(link_obj, {"length_m", "dx_m", "dt_s", "lanes"}, "link");
    const double length = finite_number(link_obj, "length_m", "link", true);
    const double dx = finite_number(link_obj, "dx_m", "link", true);
    const double dt = finite_number(link_obj, "dt_s", "link", true);
    const std::int64_t lanes = whole_number(link_obj, "lanes", "link", false, 1);
    if (lanes < 1 || lanes > 16) fail("link: lanes must be an integer in [1, 16]");

    CtmLink link(fd, length, dx, dt, static_cast<int>(lanes));

    // Initial density: consecutive segments from x = 0; each ends at "to_m", a multiple of dx, the last at the link length.
    yyjson_val* initial = yyjson_obj_get(root, "initial");
    if (!yyjson_is_arr(initial) || yyjson_arr_size(initial) == 0) fail("initial: expected a non-empty array of segments");
    std::size_t cell = 0;
    size_t idx, max;
    yyjson_val* seg;
    yyjson_arr_foreach(initial, idx, max, seg) {
        only_keys(seg, {"to_m", "density_veh_per_m"}, "initial segment");
        const double to_m = finite_number(seg, "to_m", "initial segment", true);
        const double density = finite_number(seg, "density_veh_per_m", "initial segment", true);
        const double to_cell = to_m / dx;
        const double rounded = std::round(to_cell);
        if (std::fabs(to_cell - rounded) > 1e-9 * std::max(1.0, rounded) || rounded <= static_cast<double>(cell) || rounded > static_cast<double>(link.cell_count())) {
            fail("initial segment: to_m must be increasing multiples of dx_m within the link");
        }
        if (!(density >= 0.0 && density <= link.jam_density())) fail("initial segment: density must lie within [0, k_j]");
        for (; cell < static_cast<std::size_t>(rounded); ++cell) link.set_density(cell, density);
    }
    if (cell != link.cell_count()) fail("initial: the last segment's to_m must equal length_m");

    // Boundary limits (veh/s, link totals). Absent means unlimited: the physical limits of the end cells still apply.
    const double unlimited = link.capacity();
    const double inflow = finite_number(root, "inflow_veh_per_s", "case", false, unlimited);
    const double outflow = finite_number(root, "outflow_veh_per_s", "case", false, unlimited);
    if (inflow < 0.0 || outflow < 0.0) fail("case: boundary flows must be non-negative");
    const std::int64_t steps = whole_number(root, "steps", "case", true, 0);
    if (steps < 1 || steps > 10000000) fail("case: steps must be an integer in [1, 10000000]");
    const std::int64_t stride = whole_number(root, "record_stride", "case", false, 1);
    if (stride < 1) fail("case: record_stride must be a positive integer");

    std::string out;
    out += "{\"schema\":\"";
    out += kResultSchema;
    out += "\",\"cells\":" + std::to_string(link.cell_count()) + ",\"dx_m\":";
    put_number(out, link.dx_m());
    out += ",\"dt_s\":";
    put_number(out, link.dt_s());
    out += ",\"records\":[";
    junction::macro::StepFlows flows;
    auto record = [&](std::int64_t step) {
        if (step != 0) out += ',';
        out += "{\"step\":" + std::to_string(step) + ",\"t_s\":";
        put_number(out, static_cast<double>(step) * link.dt_s());
        out += ",\"density\":";
        put_density(out, link.density());
        out += ",\"q_in\":";
        put_number(out, flows.inflow);
        out += ",\"q_out\":";
        put_number(out, flows.outflow);
        out += ",\"n_in\":";
        put_number(out, link.n_in());
        out += ",\"n_out\":";
        put_number(out, link.n_out());
        out += '}';
    };
    record(0);
    for (std::int64_t step = 1; step <= steps; ++step) {
        flows = link.step(inflow, outflow);
        if (step % stride == 0 || step == steps) record(step);
    }
    out += "]}\n";
    return out;
}

std::shared_ptr<yyjson_doc> parse_json(const std::string& text) {
    yyjson_read_err err{};
    yyjson_doc* raw = yyjson_read_opts(const_cast<char*>(text.data()), text.size(), YYJSON_READ_NOFLAG, nullptr, &err);
    if (!raw) fail(std::string("invalid JSON (") + (err.msg ? err.msg : "parse error") + ")");
    return std::shared_ptr<yyjson_doc>(raw, yyjson_doc_free);
}

void expect_schema(yyjson_val* root, const char* schema, const std::string& where) {
    yyjson_val* value = yyjson_obj_get(root, "schema");
    if (!yyjson_is_str(value) || std::string(yyjson_get_str(value)) != schema) fail(where + ": schema must be '" + schema + "'");
}

std::vector<double> number_array(yyjson_val* arr, const std::string& where) {
    if (!yyjson_is_arr(arr)) fail(where + ": expected an array of numbers");
    std::vector<double> values;
    size_t idx, max;
    yyjson_val* item;
    yyjson_arr_foreach(arr, idx, max, item) {
        if (!yyjson_is_num(item)) fail(where + ": expected numbers");
        const double value = yyjson_get_num(item);
        if (!std::isfinite(value)) fail(where + ": numbers must be finite");
        values.push_back(value);
    }
    return values;
}

std::vector<std::vector<double>> number_matrix(yyjson_val* arr, const std::string& where) {
    if (!yyjson_is_arr(arr)) fail(where + ": expected an array of rows");
    std::vector<std::vector<double>> rows;
    size_t idx, max;
    yyjson_val* row;
    yyjson_arr_foreach(arr, idx, max, row) rows.push_back(number_array(row, where));
    return rows;
}

void put_array(std::string& out, const std::vector<double>& values) {
    out += '[';
    for (std::size_t i = 0; i < values.size(); ++i) {
        if (i) out += ',';
        put_number(out, values[i]);
    }
    out += ']';
}

// A batch of independent nodes: {"schema": "junction-macro-node-v1", "nodes": [{demand, supply, turning, priority}, ...]}.
std::string run_node_batch(const std::string& text) {
    auto doc = parse_json(text);
    yyjson_val* root = yyjson_doc_get_root(doc.get());
    only_keys(root, {"schema", "nodes"}, "nodes");
    expect_schema(root, kNodeSchema, "nodes");
    yyjson_val* nodes = yyjson_obj_get(root, "nodes");
    if (!yyjson_is_arr(nodes)) fail("nodes: expected an array");
    std::string out = std::string("{\"schema\":\"") + kNodeResultSchema + "\",\"results\":[";
    size_t idx, max;
    yyjson_val* item;
    yyjson_arr_foreach(nodes, idx, max, item) {
        const std::string where = "node " + std::to_string(idx);
        only_keys(item, {"demand", "supply", "turning", "priority"}, where);
        NodeInput input;
        input.demand = number_array(yyjson_obj_get(item, "demand"), where + ".demand");
        input.supply = number_array(yyjson_obj_get(item, "supply"), where + ".supply");
        input.turning = number_matrix(yyjson_obj_get(item, "turning"), where + ".turning");
        input.priority = number_array(yyjson_obj_get(item, "priority"), where + ".priority");
        NodeOutput result;
        try {
            result = junction::macro::solve_node(input);
        } catch (const std::exception& error) {
            fail(where + ": " + error.what());
        }
        if (idx) out += ',';
        out += "{\"in_flow\":";
        put_array(out, result.in_flow);
        out += ",\"out_flow\":";
        put_array(out, result.out_flow);
        out += ",\"alpha\":";
        put_array(out, result.alpha);
        out += '}';
    }
    out += "]}\n";
    return out;
}

std::size_t link_index(const std::map<std::string, std::size_t>& by_id, yyjson_val* id, const std::string& where) {
    if (!yyjson_is_str(id)) fail(where + ": link ids must be strings");
    const auto found = by_id.find(std::string(yyjson_get_str(id), yyjson_get_len(id)));
    if (found == by_id.end()) fail(where + ": unknown link '" + std::string(yyjson_get_str(id)) + "'");
    return found->second;
}

LinkFd read_fd(yyjson_val* fd_obj, const std::string& where) {
    only_keys(fd_obj, {"v_f_mps", "w_mps", "k_j_veh_per_m_lane", "capacity_veh_per_s_lane"}, where);
    LinkFd fd;
    fd.v_f = finite_number(fd_obj, "v_f_mps", where, true);
    fd.w = finite_number(fd_obj, "w_mps", where, true);
    fd.k_j = finite_number(fd_obj, "k_j_veh_per_m_lane", where, true);
    fd.capacity = finite_number(fd_obj, "capacity_veh_per_s_lane", where, true);
    return fd;
}

// Links joined by nodes. Boundary ends take constant limits ("origins" for upstream ends, "destinations" for downstream ends).
std::string run_network_case(const std::string& text) {
    auto doc = parse_json(text);
    yyjson_val* root = yyjson_doc_get_root(doc.get());
    only_keys(root, {"schema", "dt_s", "fd", "links", "nodes", "origins", "destinations", "steps", "record_stride", "record_density"}, "network");
    expect_schema(root, kNetworkSchema, "network");
    const double dt = finite_number(root, "dt_s", "network", true);
    const LinkFd default_fd = read_fd(yyjson_obj_get(root, "fd"), "fd");
    CtmNetwork network(dt);
    std::map<std::string, std::size_t> by_id;
    std::vector<double> initial_density;
    yyjson_val* links = yyjson_obj_get(root, "links");
    if (!yyjson_is_arr(links) || yyjson_arr_size(links) == 0) fail("links: expected a non-empty array");
    size_t idx, max;
    yyjson_val* item;
    yyjson_arr_foreach(links, idx, max, item) {
        const std::string where = "link " + std::to_string(idx);
        only_keys(item, {"id", "length_m", "dx_m", "lanes", "fd", "initial_density_veh_per_m"}, where);
        yyjson_val* id = yyjson_obj_get(item, "id");
        if (!yyjson_is_str(id)) fail(where + ": id must be a string");
        const std::string name(yyjson_get_str(id), yyjson_get_len(id));
        const std::int64_t lanes = whole_number(item, "lanes", where, false, 1);
        if (lanes < 1 || lanes > 16) fail(where + ": lanes must be an integer in [1, 16]");
        yyjson_val* own_fd = yyjson_obj_get(item, "fd");
        const LinkFd fd = own_fd ? read_fd(own_fd, where + ".fd") : default_fd;
        try {
            by_id[name] = network.add_link(name, fd, finite_number(item, "length_m", where, true), finite_number(item, "dx_m", where, true), static_cast<int>(lanes));
        } catch (const std::exception& error) {
            fail(where + ": " + error.what());
        }
        initial_density.push_back(finite_number(item, "initial_density_veh_per_m", where, false, 0.0));
        CtmLink& link = network.link(by_id[name]);
        if (!(initial_density.back() >= 0.0 && initial_density.back() <= link.jam_density())) fail(where + ": initial density must lie within [0, k_j]");
        for (std::size_t cell = 0; cell < link.cell_count(); ++cell) link.set_density(cell, initial_density.back());
    }
    yyjson_val* nodes = yyjson_obj_get(root, "nodes");
    if (nodes && !yyjson_is_arr(nodes)) fail("nodes: expected an array");
    if (nodes) {
        yyjson_arr_foreach(nodes, idx, max, item) {
            const std::string where = "node " + std::to_string(idx);
            only_keys(item, {"id", "incoming", "outgoing", "turning", "priority"}, where);
            NetworkNodeSpec spec;
            yyjson_val* id = yyjson_obj_get(item, "id");
            spec.id = yyjson_is_str(id) ? std::string(yyjson_get_str(id), yyjson_get_len(id)) : where;
            for (const char* key : {"incoming", "outgoing"}) {
                yyjson_val* list = yyjson_obj_get(item, key);
                if (!yyjson_is_arr(list)) fail(where + ": '" + key + "' must be an array of link ids");
                size_t k, kmax;
                yyjson_val* link_id;
                yyjson_arr_foreach(list, k, kmax, link_id) {
                    (std::string(key) == "incoming" ? spec.incoming : spec.outgoing).push_back(link_index(by_id, link_id, where));
                }
            }
            spec.turning = number_matrix(yyjson_obj_get(item, "turning"), where + ".turning");
            if (yyjson_val* priority = yyjson_obj_get(item, "priority")) spec.priority = number_array(priority, where + ".priority");
            try {
                network.add_node(spec);
            } catch (const std::exception& error) {
                fail(where + ": " + error.what());
            }
        }
    }
    // Constant boundary limits. An origin or destination without an entry is limited only by its end cell.
    std::vector<double> inflow(network.link_count()), outflow(network.link_count());
    for (std::size_t l = 0; l < network.link_count(); ++l) inflow[l] = outflow[l] = network.link(l).capacity();
    for (const char* key : {"origins", "destinations"}) {
        yyjson_val* list = yyjson_obj_get(root, key);
        if (!list) continue;
        if (!yyjson_is_arr(list)) fail(std::string(key) + ": expected an array");
        const bool origin = std::string(key) == "origins";
        yyjson_arr_foreach(list, idx, max, item) {
            const std::string where = std::string(key) + " " + std::to_string(idx);
            only_keys(item, {"link", "veh_per_s"}, where);
            const std::size_t l = link_index(by_id, yyjson_obj_get(item, "link"), where);
            if (origin ? network.has_upstream_node(l) : network.has_downstream_node(l)) fail(where + ": the link end is attached to a node");
            const double value = finite_number(item, "veh_per_s", where, true);
            if (value < 0.0) fail(where + ": veh_per_s must be non-negative");
            (origin ? inflow : outflow)[l] = value;
        }
    }
    const std::int64_t steps = whole_number(root, "steps", "network", true, 0);
    if (steps < 1 || steps > 10000000) fail("network: steps must be an integer in [1, 10000000]");
    const std::int64_t stride = whole_number(root, "record_stride", "network", false, 1);
    if (stride < 1) fail("network: record_stride must be a positive integer");
    yyjson_val* density_flag = yyjson_obj_get(root, "record_density");
    const bool with_density = density_flag && yyjson_is_true(density_flag);

    std::vector<double> initial_stored;
    for (std::size_t l = 0; l < network.link_count(); ++l) initial_stored.push_back(network.link(l).stored_veh());
    std::string out = std::string("{\"schema\":\"") + kNetworkResultSchema + "\",\"dt_s\":";
    put_number(out, dt);
    out += ",\"links\":[";
    for (std::size_t l = 0; l < network.link_count(); ++l) {
        if (l) out += ',';
        out += "{\"id\":\"" + network.link_id(l) + "\",\"cells\":" + std::to_string(network.link(l).cell_count()) + ",\"initial_stored\":";
        put_number(out, initial_stored[l]);
        out += '}';
    }
    out += "],\"records\":[";
    auto record = [&](std::int64_t step) {
        out += "{\"step\":" + std::to_string(step) + ",\"t_s\":";
        put_number(out, static_cast<double>(step) * dt);
        out += ",\"links\":[";
        for (std::size_t l = 0; l < network.link_count(); ++l) {
            const CtmLink& link = network.link(l);
            if (l) out += ',';
            out += "{\"q_in\":";
            put_number(out, network.last_link_flows(l).inflow);
            out += ",\"q_out\":";
            put_number(out, network.last_link_flows(l).outflow);
            out += ",\"n_in\":";
            put_number(out, link.n_in());
            out += ",\"n_out\":";
            put_number(out, link.n_out());
            out += ",\"stored\":";
            put_number(out, link.stored_veh());
            if (with_density) {
                out += ",\"density\":";
                put_density(out, link.density());
            }
            out += '}';
        }
        out += "],\"nodes\":[";
        for (std::size_t n = 0; n < network.node_count(); ++n) {
            if (n) out += ',';
            const NodeOutput& flows = network.last_node_flows(n);
            out += "{\"in_flow\":";
            put_array(out, flows.in_flow);
            out += ",\"out_flow\":";
            put_array(out, flows.out_flow);
            out += ",\"alpha\":";
            put_array(out, flows.alpha);
            out += '}';
        }
        out += "]}";
    };
    // Step 0 has no flows yet: the node and link flow arrays are empty or zero, so print the state only.
    {
        out += "{\"step\":0,\"t_s\":0,\"links\":[";
        for (std::size_t l = 0; l < network.link_count(); ++l) {
            const CtmLink& link = network.link(l);
            if (l) out += ',';
            out += "{\"q_in\":0,\"q_out\":0,\"n_in\":0,\"n_out\":0,\"stored\":";
            put_number(out, link.stored_veh());
            if (with_density) {
                out += ",\"density\":";
                put_density(out, link.density());
            }
            out += '}';
        }
        out += "],\"nodes\":[";
        for (std::size_t n = 0; n < network.node_count(); ++n) {
            if (n) out += ',';
            out += "{\"in_flow\":[],\"out_flow\":[],\"alpha\":[]}";
        }
        out += "]}";
    }
    for (std::int64_t step = 1; step <= steps; ++step) {
        network.step(inflow, outflow);
        if (step % stride == 0 || step == steps) {
            out += ',';
            record(step);
        }
    }
    out += "]}\n";
    return out;
}

// v0.8 T7: CTM | meso | CTM chain (design docs/superpowers/research/2026-12-11-v08-handoff-design.md). Exit code 3 on a ledger break.
class HybridLedgerBreak : public std::runtime_error {
public:
    using std::runtime_error::runtime_error;
};

std::string run_hybrid_case(const std::string& text, std::int64_t roundtrip_at, std::int64_t checkpoint_at, const std::string& checkpoint_out) {
    using junction::macro::HybridChain;
    const junction::meso::Json root = junction::meso::parse_json(text);
    const junction::macro::HybridSpec spec = junction::macro::parse_hybrid_spec(root);
    HybridChain chain(spec);
    std::string out;
    out += "{\"schema\":\"junction-macro-hybrid-result-v1\",\"dt_s\":";
    put_number(out, spec.dt_s);
    out += ",\"steps\":" + std::to_string(spec.steps) + ",\"record_stride_ticks\":" + std::to_string(spec.record_stride_ticks) + ",\"stations\":[";
    const auto& stations = chain.stations();
    for (std::size_t i = 0; i < stations.size(); ++i) {
        if (i) out += ',';
        out += "{\"segment\":\"" + stations[i].segment + "\",\"kind\":\"" + stations[i].kind + "\",\"from_m\":";
        put_number(out, stations[i].from_m);
        out += ",\"to_m\":";
        put_number(out, stations[i].to_m);
        out += '}';
    }
    out += "],\"samples\":[";
    bool first = true;
    auto sample = [&]() {
        if (!first) out += ',';
        first = false;
        out += "{\"tick\":" + std::to_string(chain.tick()) + ",\"occupancy\":";
        put_density(out, chain.station_occupancy());
        out += ",\"source_total\":";
        put_number(out, chain.source_total());
        out += ",\"sink_total\":";
        put_number(out, chain.sink_total());
        out += '}';
    };
    sample();
    for (std::int64_t tick = 1; tick <= spec.steps; ++tick) {
        try {
            chain.step();
        } catch (const junction::macro::LedgerViolation& error) {
            throw HybridLedgerBreak(error.what());
        }
        if (tick == checkpoint_at && !checkpoint_out.empty()) {
            std::ofstream file(checkpoint_out, std::ios::binary);
            file << chain.checkpoint() << '\n';
            if (!file) fail("cannot write " + checkpoint_out);
        }
        if (tick == roundtrip_at) {
            const std::string saved = chain.checkpoint();
            HybridChain restored(spec);
            restored.restore(junction::meso::parse_json(saved));
            if (restored.checkpoint() != saved) fail("checkpoint round trip changed the state");
            chain = std::move(restored);
        }
        if (tick % spec.record_stride_ticks == 0 || tick == spec.steps) sample();
    }
    const junction::macro::HybridReport report = chain.report();
    auto field = [&](const char* name, double value) {
        out += ",\"";
        out += name;
        out += "\":";
        put_number(out, value);
    };
    out += "],\"report\":{\"headway_ticks\":" + std::to_string(report.headway_ticks);
    field("nominal_capacity_veh_per_s", report.nominal_capacity_veh_per_s);
    field("effective_capacity_veh_per_s", report.effective_capacity_veh_per_s);
    field("effective_over_nominal", report.effective_over_nominal);
    field("ctm_capacity_veh_per_s", report.ctm_capacity_veh_per_s);
    field("meso_capacity_veh_per_s", report.meso_capacity_veh_per_s);
    field("max_residual_veh", report.max_residual_veh);
    field("min_residual_veh", report.min_residual_veh);
    field("max_buffer_veh", report.max_buffer_veh);
    field("min_buffer_veh", report.min_buffer_veh);
    field("max_real_ledger_error_veh", report.max_real_ledger_error_veh);
    field("source_total_veh", report.source_total_veh);
    field("sink_total_veh", report.sink_total_veh);
    out += ",\"segments\":[";
    for (std::size_t i = 0; i < report.segments.size(); ++i) {
        const auto& seg = report.segments[i];
        if (i) out += ',';
        out += "{\"id\":\"" + seg.id + "\",\"kind\":\"" + seg.kind + "\"";
        if (seg.kind == "ctm") {
            field("max_cell_density", seg.max_cell_density);
            out += ",\"first_tick_above_report\":" + std::to_string(seg.first_tick_above_report);
        } else {
            out += ",\"arrived\":" + std::to_string(seg.arrived);
            field("entry_crossed_veh", seg.entry_crossed_veh);
            field("entry_residual_veh", seg.entry_residual_veh);
            out += ",\"max_section_occupancy\":[";
            for (std::size_t k = 0; k < seg.max_section_occupancy.size(); ++k) out += (k ? "," : "") + std::to_string(seg.max_section_occupancy[k]);
            out += "],\"departure_ticks\":[";
            for (std::size_t k = 0; k < seg.departure_ticks.size(); ++k) out += (k ? "," : "") + std::to_string(seg.departure_ticks[k]);
            out += "]";
        }
        out += '}';
    }
    out += "]}}\n";
    return out;
}

}  // namespace

int main(int argc, char** argv) {
    try {
        if (argc == 2 && (std::string(argv[1]) == "--help" || std::string(argv[1]) == "-h")) {
            std::cout << kUsage;
            return 0;
        }
        const std::string mode = argc >= 3 ? argv[1] : "";
        if (mode == "hybrid") {
            std::int64_t roundtrip_at = -1, checkpoint_at = -1;
            std::string checkpoint_out;
            for (int i = 3; i < argc; ++i) {
                const std::string flag = argv[i];
                if ((flag == "--roundtrip-at" || flag == "--checkpoint-at" || flag == "--checkpoint-out") && i + 1 < argc) {
                    const std::string value = argv[++i];
                    if (flag == "--checkpoint-out") checkpoint_out = value;
                    else (flag == "--roundtrip-at" ? roundtrip_at : checkpoint_at) = std::stoll(value);
                } else {
                    std::cerr << kUsage;
                    return 1;
                }
            }
            if (checkpoint_at >= 0 && checkpoint_out.empty()) fail("--checkpoint-at needs --checkpoint-out");
            try {
                std::cout << run_hybrid_case(read_all(argv[2]), roundtrip_at, checkpoint_at, checkpoint_out);
            } catch (const HybridLedgerBreak& error) {
                std::cerr << "junction_macro_cli: ledger violation at " << error.what() << '\n';
                return 3;
            }
            return 0;
        }
        if (argc != 3 || (mode != "case" && mode != "node" && mode != "network")) {
            std::cerr << kUsage;
            return 1;
        }
        const std::string input = read_all(argv[2]);
        const std::string result = mode == "case" ? run_link_case(input) : mode == "node" ? run_node_batch(input) : run_network_case(input);
        std::cout << result;
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "junction_macro_cli: " << error.what() << '\n';
        return 1;
    }
}
