#include "macro/handoff.h"

#include <algorithm>
#include <cmath>
#include <set>
#include <utility>

#include "meso/meso_case.h"

namespace junction::macro {

namespace {

using meso::Json;

[[noreturn]] void fail(const std::string& message) { throw std::runtime_error("hybrid: " + message); }

void only_keys(const Json& obj, const std::set<std::string>& allowed, const std::string& where) {
    if (!obj.is_object()) fail(where + " must be an object");
    for (const auto& member : obj.members) {
        if (!allowed.count(member.first)) fail(where + ": unknown key '" + member.first + "'");
    }
}

double number_of(const Json& obj, const std::string& key, const std::string& where, bool required, double fallback = 0.0) {
    const Json* v = obj.find(key);
    if (!v) {
        if (required) fail(where + ": missing '" + key + "'");
        return fallback;
    }
    if (!v->is_number() || !std::isfinite(v->number)) fail(where + ": '" + key + "' must be a finite number");
    return v->number;
}

std::string string_of(const Json& obj, const std::string& key, const std::string& where) {
    const Json* v = obj.find(key);
    if (!v || !v->is_string() || v->text.empty()) fail(where + ": '" + key + "' must be a non-empty string");
    return v->text;
}

const Json& need(const Json& obj, const std::string& key, const std::string& where) {
    const Json* v = obj.find(key);
    if (!v) fail(where + ": missing '" + key + "'");
    return *v;
}

std::string num(double value) { return meso::js_number(value); }
std::string num(std::int64_t value) { return std::to_string(value); }

template <typename T>
std::string array_of(const std::vector<T>& values) {
    std::string out = "[";
    for (std::size_t i = 0; i < values.size(); ++i) {
        if (i) out += ',';
        out += num(values[i]);
    }
    return out + "]";
}

std::int64_t whole_of(const Json& obj, const std::string& key, const std::string& where) {
    const double v = number_of(obj, key, where, true);
    if (!meso::is_integer(v)) fail(where + ": '" + key + "' must be an integer");
    return static_cast<std::int64_t>(v);
}

std::vector<double> doubles_of(const Json& v, const std::string& where) {
    if (!v.is_array()) fail(where + " must be an array");
    std::vector<double> out;
    for (const Json& item : v.items) {
        if (!item.is_number() || !std::isfinite(item.number)) fail(where + " must hold finite numbers");
        out.push_back(item.number);
    }
    return out;
}

CompensatedSum pair_of(const Json& v, const std::string& where) {
    const std::vector<double> parts = doubles_of(v, where);
    if (parts.size() != 2) fail(where + " must hold [sum, compensation]");
    CompensatedSum out;
    out.sum = parts[0];
    out.comp = parts[1];
    return out;
}

std::vector<std::int64_t> wholes_of(const Json& v, const std::string& where) {
    std::vector<std::int64_t> out;
    for (double d : doubles_of(v, where)) {
        if (!meso::is_integer(d)) fail(where + " must hold integers");
        out.push_back(static_cast<std::int64_t>(d));
    }
    return out;
}

}  // namespace

HybridSpec parse_hybrid_spec(const Json& root) {
    only_keys(root, {"schema", "dt_s", "fd", "ctm_capacity", "meso_capacity_scale", "segments", "station_m", "source_veh_per_s",
                     "sink_veh_per_s", "epsilon_veh", "real_ledger_abs_veh", "density_report_veh_per_m", "steps", "record_stride_ticks"},
              "case");
    if (string_of(root, "schema", "case") != "junction-macro-hybrid-v1") fail("case: schema must be 'junction-macro-hybrid-v1'");
    HybridSpec spec;
    spec.dt_s = number_of(root, "dt_s", "case", true);
    const Json& fd = need(root, "fd", "case");
    only_keys(fd, {"v_f_mps", "w_mps", "k_j_veh_per_m_lane", "capacity_veh_per_s_lane"}, "fd");
    spec.fd.v_f = number_of(fd, "v_f_mps", "fd", true);
    spec.fd.w = number_of(fd, "w_mps", "fd", true);
    spec.fd.k_j = number_of(fd, "k_j_veh_per_m_lane", "fd", true);
    spec.fd.capacity = number_of(fd, "capacity_veh_per_s_lane", "fd", true);
    const std::string basis = string_of(root, "ctm_capacity", "case");
    if (basis != "effective" && basis != "nominal") fail("case: ctm_capacity must be 'effective' or 'nominal'");
    spec.ctm_effective_capacity = basis == "effective";
    spec.meso_capacity_scale = number_of(root, "meso_capacity_scale", "case", false, 1.0);
    if (!(spec.meso_capacity_scale > 0.0 && spec.meso_capacity_scale <= 1.0)) fail("case: meso_capacity_scale must be in (0, 1]");
    const Json& segments = need(root, "segments", "case");
    if (!segments.is_array() || segments.items.empty()) fail("case: segments must be a non-empty array");
    std::set<std::string> ids;
    for (const Json& item : segments.items) {
        only_keys(item, {"kind", "id", "length_m"}, "segment");
        HybridSegmentSpec seg;
        seg.kind = string_of(item, "kind", "segment");
        if (seg.kind != "ctm" && seg.kind != "meso") fail("segment: kind must be 'ctm' or 'meso'");
        seg.id = string_of(item, "id", "segment");
        if (!ids.insert(seg.id).second) fail("segment: duplicate id '" + seg.id + "'");
        seg.length_m = number_of(item, "length_m", "segment", true);
        if (!(seg.length_m > 0.0)) fail("segment: length_m must be positive");
        if (!spec.segments.empty() && spec.segments.back().kind == seg.kind) {
            fail("segment: two neighbouring segments of kind '" + seg.kind + "' (merge them into one)");
        }
        spec.segments.push_back(seg);
    }
    spec.station_m = number_of(root, "station_m", "case", true);
    if (!(spec.station_m > 0.0)) fail("case: station_m must be positive");
    spec.source_veh_per_s = number_of(root, "source_veh_per_s", "case", true);
    if (spec.source_veh_per_s < 0.0) fail("case: source_veh_per_s must be non-negative");
    if (root.find("sink_veh_per_s")) {
        const double sink = number_of(root, "sink_veh_per_s", "case", true);
        if (sink < 0.0) fail("case: sink_veh_per_s must be non-negative");
        spec.sink_veh_per_s = sink;
        if (spec.segments.back().kind == "meso") fail("case: a sink limit is only supported behind a CTM segment");
    }
    spec.epsilon_veh = number_of(root, "epsilon_veh", "case", true);
    spec.real_ledger_abs_veh = number_of(root, "real_ledger_abs_veh", "case", true);
    spec.density_report_veh_per_m = number_of(root, "density_report_veh_per_m", "case", true);
    spec.steps = whole_of(root, "steps", "case");
    spec.record_stride_ticks = whole_of(root, "record_stride_ticks", "case");
    if (spec.steps < 1 || spec.steps > 100000000 || spec.record_stride_ticks < 1) fail("case: steps and record_stride_ticks must be positive integers");
    if (!(spec.epsilon_veh > 0.0 && spec.epsilon_veh < 0.5) || !(spec.real_ledger_abs_veh > 0.0)) fail("case: epsilon_veh and real_ledger_abs_veh must be small and positive");
    return spec;
}

void CompensatedSum::add(double x) {
    const double t = sum + x;
    if (std::fabs(sum) >= std::fabs(x)) comp += (sum - t) + x;
    else comp += (x - t) + sum;
    sum = t;
}

TransmissionPort::TransmissionPort(Kind kind, std::string label, double epsilon_veh)
    : kind_(kind), label_(std::move(label)), epsilon_(epsilon_veh) {}

std::string TransmissionPort::vehicle_id(std::int64_t index) const { return label_ + "-" + std::to_string(index); }

std::int64_t TransmissionPort::cross(double veh) {
    if (kind_ != Kind::RealToInteger) throw std::logic_error("cross() on an integer-to-real port");
    if (!std::isfinite(veh) || veh < 0.0) throw std::invalid_argument("crossing flow must be finite and non-negative");
    crossed_.add(veh);
    residual_ += veh;
    std::int64_t made = 0;
    while (residual_ >= 1.0 - epsilon_) {
        residual_ -= 1.0;
        ++arrived_;
        ++made;
    }
    return made;
}

void TransmissionPort::restore_real_to_integer(double residual, const CompensatedSum& crossed, std::int64_t arrived) {
    residual_ = residual;
    crossed_ = crossed;
    arrived_ = arrived;
}

void TransmissionPort::restore_integer_to_real(std::int64_t released, const CompensatedSum& absorbed) {
    released_ = released;
    absorbed_ = absorbed;
}

HybridChain::HybridChain(const HybridSpec& spec) : spec_(spec) {
    validate_fd(spec.fd);
    if (!std::isfinite(spec.dt_s) || !(spec.dt_s > 0.0)) throw std::invalid_argument("dt_s must be positive and finite");
    const std::size_t n = spec.segments.size();
    nominal_capacity_ = spec.fd.capacity;
    // Meso headway of one lane (K-418): the capacity left after the headway is rounded up to whole ticks.
    headway_ticks_ = meso::to_ticks(1.0 / spec.fd.capacity, spec.dt_s);
    const double effective = 1.0 / (static_cast<double>(headway_ticks_) * spec.dt_s);
    ctm_capacity_ = spec.ctm_effective_capacity ? effective : nominal_capacity_;
    const std::int64_t scaled_ticks = meso::to_ticks(1.0 / (spec.fd.capacity * spec.meso_capacity_scale), spec.dt_s);
    meso_capacity_ = 1.0 / (static_cast<double>(scaled_ticks) * spec.dt_s);
    LinkFd ctm_fd = spec.fd;
    ctm_fd.capacity = ctm_capacity_;
    double position = 0.0;
    for (std::size_t s = 0; s < n; ++s) {
        const HybridSegmentSpec& ss = spec.segments[s];
        Segment seg;
        seg.id = ss.id;
        seg.is_ctm = ss.kind == "ctm";
        seg.stats.id = ss.id;
        seg.stats.kind = ss.kind;
        const double stations = ss.length_m / spec.station_m;
        const double rounded = std::round(stations);
        if (rounded < 1.0 || std::fabs(stations - rounded) > 1e-9) throw std::invalid_argument("segment '" + ss.id + "': length_m must be a whole number of stations");
        const std::size_t count = static_cast<std::size_t>(rounded);
        if (seg.is_ctm) {
            const double dx = spec.fd.v_f * spec.dt_s;  // CFL equal to 1 (K-418)
            seg.ctm = std::make_unique<CtmLink>(ctm_fd, ss.length_m, dx, spec.dt_s, 1);
            const double per = spec.station_m / dx;
            if (std::fabs(per - std::round(per)) > 1e-9) throw std::invalid_argument("station_m must be a whole number of cells");
            seg.cells_per_station = static_cast<std::size_t>(std::round(per));
        } else {
            meso::MesoCase mc;
            mc.dt_s = spec.dt_s;
            for (std::size_t k = 0; k < count; ++k) {
                meso::CaseSection section;
                section.id = ss.id + "-" + std::to_string(k + 1);
                section.length_m = spec.station_m;
                section.lanes = 1;
                section.external = false;
                if (k + 1 < count) section.successors = {ss.id + "-" + std::to_string(k + 2)};
                section.fd.v_f_mps = spec.fd.v_f;
                section.fd.w_mps = spec.fd.w;
                section.fd.k_j_veh_per_m_lane = spec.fd.k_j;
                section.fd.capacity_veh_per_s_lane = spec.fd.capacity * spec.meso_capacity_scale;
                section.fd.source = "v08 handoff";
                section.fd.shape = "trapezoid";
                seg.route.push_back(section.id);
                mc.sections.push_back(std::move(section));
            }
            seg.meso = std::make_unique<meso::MesoLtmNetwork>(meso::ltm_descriptors(mc, false));
            seg.stats.max_section_occupancy.assign(count, 0);
        }
        for (std::size_t k = 0; k < count; ++k) {
            stations_.push_back({ss.id, ss.kind, position + static_cast<double>(k) * spec.station_m, position + static_cast<double>(k + 1) * spec.station_m});
        }
        position += ss.length_m;
        segs_.push_back(std::move(seg));
    }
    ports_.resize(n + 1);
    pending_arrivals_.resize(n);
    for (std::size_t b = 0; b <= n; ++b) {
        const bool up_meso = b > 0 && !segs_[b - 1].is_ctm;
        const bool down_meso = b < n && !segs_[b].is_ctm;
        const std::string label = "b" + std::to_string(b);
        if (down_meso) ports_[b].emplace(TransmissionPort::Kind::RealToInteger, label, spec.epsilon_veh);
        else if (up_meso && b < n) ports_[b].emplace(TransmissionPort::Kind::IntegerToReal, label, spec.epsilon_veh);
    }
}

double HybridChain::meso_receiving(const Segment& seg, const TransmissionPort& port) const {
    const meso::SectionDescriptor& d = seg.meso->descriptor(0);
    const double capacity = 1.0 / (static_cast<double>(d.headway_ticks) * spec_.dt_s);
    double room = 1e300;
    if (d.storage) {
        room = static_cast<double>(*d.storage) - static_cast<double>(seg.meso->queue_size(0) + seg.meso->hole_count(0)) -
               static_cast<double>(seg.meso->pending_size(0)) - port.residual();
    }
    return std::min(capacity, std::max(0.0, room) / spec_.dt_s);
}

std::vector<meso::Arrival> HybridChain::make_arrivals(const Segment& seg, TransmissionPort& port, std::int64_t count) const {
    std::vector<meso::Arrival> out;
    for (std::int64_t k = 0; k < count; ++k) {
        auto trip = std::make_shared<meso::Trip>();
        trip->id = port.vehicle_id(port.arrived() - count + k);
        trip->type = "car";
        trip->has_request_tick = true;
        trip->request_tick = tick_;
        trip->has_route = true;
        trip->route = seg.route;
        out.push_back({trip, seg.route.front()});
    }
    return out;
}

void HybridChain::violation(const std::string& what) const { throw LedgerViolation("tick " + std::to_string(tick_) + ": " + what); }

void HybridChain::step() {
    ++tick_;
    const double dt = spec_.dt_s;
    const std::size_t n = segs_.size();
    for (auto& pending : pending_arrivals_) pending.clear();
    for (std::size_t s = 0; s < n; ++s) {
        Segment& seg = segs_[s];
        if (seg.is_ctm) {
            double in_limit = spec_.source_veh_per_s;
            if (s > 0) in_limit = std::max(0.0, ports_[s]->buffer()) / dt;
            double out_limit = seg.ctm->capacity();
            if (s + 1 == n) {
                if (spec_.sink_veh_per_s) out_limit = *spec_.sink_veh_per_s;
            } else {
                out_limit = meso_receiving(segs_[s + 1], *ports_[s + 1]);
            }
            StepFlows flows = seg.ctm->step(in_limit, out_limit);
            // A cell can hold about -1e-19 veh/m after rounding (v_f * dt = dx is only exact to one ulp); its flow is then -1e-19 veh/s.
            // That is rounding noise: treat it as zero, but a real negative flow is a model error and stops the run.
            for (double* flow : {&flows.inflow, &flows.outflow}) {
                if (*flow < -1e-12) violation("segment '" + seg.id + "' returned a negative boundary flow");
                *flow = std::max(0.0, *flow);
            }
            if (s == 0) source_sum_.add(flows.inflow * dt);
            if (s + 1 == n) sink_sum_.add(flows.outflow * dt);
            if (s > 0) ports_[s]->absorbed(flows.inflow * dt);
            if (s + 1 < n) {
                const std::int64_t made = ports_[s + 1]->cross(flows.outflow * dt);
                pending_arrivals_[s + 1] = make_arrivals(segs_[s + 1], *ports_[s + 1], made);
            }
            double peak = 0.0;
            for (double k : seg.ctm->density()) peak = std::max(peak, k);
            seg.stats.max_cell_density = std::max(seg.stats.max_cell_density, peak);
            if (seg.stats.first_tick_above_report < 0 && peak > spec_.density_report_veh_per_m) seg.stats.first_tick_above_report = tick_;
        } else {
            std::vector<meso::Arrival> arrivals = std::move(pending_arrivals_[s]);
            if (s == 0) {
                const double q = std::min(spec_.source_veh_per_s, meso_receiving(seg, *ports_[0]));
                const std::int64_t made = ports_[0]->cross(q * dt);
                arrivals = make_arrivals(seg, *ports_[0], made);
            }
            meso::StepInput input;
            input.arrivals = std::move(arrivals);
            input.outlet_capacity = (s + 1 == n || ports_[s + 1]->release_allowed()) ? 1 : 0;
            const meso::StepResult result = seg.meso->step(input);
            const TransmissionPort& entry_port = *ports_[s];
            for (const meso::TripPtr& trip : result.departures) {
                // The route is a single chain, so departures leave in arrival order: the k-th departure is the k-th arrival.
                if (trip->id != entry_port.vehicle_id(seg.departed)) violation("segment '" + seg.id + "' released '" + trip->id + "' out of order");
                ++seg.departed;
                seg.stats.departure_ticks.push_back(tick_);
            }
            const std::int64_t departed_now = static_cast<std::int64_t>(result.departures.size());
            if (s + 1 < n) ports_[s + 1]->released(departed_now);
            else sink_departed_ += departed_now;
            for (std::size_t k = 0; k < seg.stats.max_section_occupancy.size(); ++k) {
                seg.stats.max_section_occupancy[k] = std::max(seg.stats.max_section_occupancy[k], seg.meso->queue_size(k));
            }
        }
    }
    check_ledgers();
}

double HybridChain::source_total() const {
    const Segment& first = segs_.front();
    return first.is_ctm ? source_sum_.value() : ports_[0]->real_crossed();
}

double HybridChain::sink_total() const {
    const Segment& last = segs_.back();
    return last.is_ctm ? sink_sum_.value() : static_cast<double>(sink_departed_);
}

void HybridChain::check_ledgers() {
    const double eps = spec_.epsilon_veh;
    double content = 0.0;
    for (std::size_t s = 0; s < segs_.size(); ++s) {
        const Segment& seg = segs_[s];
        if (seg.is_ctm) {
            content += seg.ctm->stored_veh();
        } else {
            std::int64_t inside = 0;
            for (std::size_t k = 0; k < seg.meso->section_count(); ++k) inside += seg.meso->queue_size(k) + seg.meso->pending_size(k);
            content += static_cast<double>(inside);
            const TransmissionPort& entry = *ports_[s];
            // Integer ledger: arrived = inside + departed, exactly.
            if (entry.arrived() != inside + seg.departed) {
                violation("integer ledger of '" + seg.id + "': arrived " + std::to_string(entry.arrived()) + " != inside " + std::to_string(inside) +
                          " + departed " + std::to_string(seg.departed));
            }
        }
    }
    for (std::size_t b = 0; b < ports_.size(); ++b) {
        if (!ports_[b]) continue;
        const TransmissionPort& port = *ports_[b];
        if (port.kind() == TransmissionPort::Kind::RealToInteger) {
            content += port.residual();
            if (!(port.residual() >= -eps && port.residual() < 1.0)) violation("port " + port.label() + ": residual " + num(port.residual()) + " outside [-eps, 1)");
            if (std::fabs(port.real_crossed() - static_cast<double>(port.arrived()) - port.residual()) > spec_.real_ledger_abs_veh) {
                violation("port " + port.label() + ": crossed != arrived + residual");
            }
        } else {
            const double m = port.buffer();
            content += m;
            if (!(m >= -eps && m < 2.0)) violation("port " + port.label() + ": buffer " + num(m) + " outside [-eps, 2)");
        }
    }
    const double error = (source_total() - sink_total()) - content;
    if (std::fabs(error) > spec_.real_ledger_abs_veh) violation("real ledger error " + num(error) + " veh");
    max_real_error_ = std::max(max_real_error_, std::fabs(error));
    for (const auto& port : ports_) {
        if (!port) continue;
        if (port->kind() == TransmissionPort::Kind::RealToInteger) {
            max_residual_ = std::max(max_residual_, port->residual());
            min_residual_ = std::min(min_residual_, port->residual());
        } else {
            max_buffer_ = std::max(max_buffer_, port->buffer());
            min_buffer_ = std::min(min_buffer_, port->buffer());
        }
    }
}

std::vector<double> HybridChain::station_occupancy() const {
    std::vector<double> out;
    for (const Segment& seg : segs_) {
        if (seg.is_ctm) {
            const std::vector<double>& density = seg.ctm->density();
            for (std::size_t first = 0; first < density.size(); first += seg.cells_per_station) {
                double sum = 0.0;
                for (std::size_t i = first; i < first + seg.cells_per_station; ++i) sum += density[i];
                out.push_back(sum * seg.ctm->dx_m());
            }
        } else {
            for (std::size_t k = 0; k < seg.meso->section_count(); ++k) out.push_back(static_cast<double>(seg.meso->queue_size(k)));
        }
    }
    return out;
}

HybridReport HybridChain::report() const {
    HybridReport r;
    r.nominal_capacity_veh_per_s = nominal_capacity_;
    r.headway_ticks = headway_ticks_;
    r.effective_capacity_veh_per_s = 1.0 / (static_cast<double>(headway_ticks_) * spec_.dt_s);
    r.effective_over_nominal = r.effective_capacity_veh_per_s / nominal_capacity_;
    r.ctm_capacity_veh_per_s = ctm_capacity_;
    r.meso_capacity_veh_per_s = meso_capacity_;
    r.max_residual_veh = max_residual_;
    r.min_residual_veh = min_residual_;
    r.max_buffer_veh = max_buffer_;
    r.min_buffer_veh = min_buffer_;
    r.max_real_ledger_error_veh = max_real_error_;
    r.source_total_veh = source_total();
    r.sink_total_veh = sink_total();
    for (std::size_t s = 0; s < segs_.size(); ++s) {
        SegmentReport sr = segs_[s].stats;
        if (!segs_[s].is_ctm) {
            sr.arrived = ports_[s]->arrived();
            sr.entry_crossed_veh = ports_[s]->real_crossed();
            sr.entry_residual_veh = ports_[s]->residual();
        }
        r.segments.push_back(std::move(sr));
    }
    return r;
}

std::string HybridChain::checkpoint() const {
    std::string out = "{\"version\":1,\"tick\":" + num(tick_) + ",\"sink_departed\":" + num(sink_departed_) + ",\"source_sum\":[" + num(source_sum_.sum) + "," + num(source_sum_.comp) +
                      "],\"sink_sum\":[" + num(sink_sum_.sum) + "," + num(sink_sum_.comp) + "],\"stats\":{\"max_residual\":" +
                      num(max_residual_) + ",\"min_residual\":" + num(min_residual_) + ",\"max_buffer\":" + num(max_buffer_) + ",\"min_buffer\":" +
                      num(min_buffer_) + ",\"max_real_error\":" + num(max_real_error_) + "},\"segments\":[";
    for (std::size_t s = 0; s < segs_.size(); ++s) {
        const Segment& seg = segs_[s];
        if (s) out += ',';
        out += "{\"id\":" + meso::js_string(seg.id) + ",\"max_cell_density\":" + num(seg.stats.max_cell_density) + ",\"first_tick_above_report\":" +
               num(seg.stats.first_tick_above_report);
        if (seg.is_ctm) {
            out += ",\"kind\":\"ctm\",\"density\":" + array_of(seg.ctm->density()) + ",\"n_in\":" + num(seg.ctm->n_in()) + ",\"n_out\":" +
                   num(seg.ctm->n_out()) + ",\"steps\":" + num(seg.ctm->step_count()) + "}";
        } else {
            out += ",\"kind\":\"meso\",\"departed\":" + num(seg.departed) + ",\"max_section_occupancy\":" + array_of(seg.stats.max_section_occupancy) +
                   ",\"departure_ticks\":" + array_of(seg.stats.departure_ticks) + ",\"network\":" + seg.meso->checkpoint() + "}";
        }
    }
    out += "],\"ports\":[";
    for (std::size_t b = 0; b < ports_.size(); ++b) {
        if (b) out += ',';
        if (!ports_[b]) {
            out += "null";
        } else if (ports_[b]->kind() == TransmissionPort::Kind::RealToInteger) {
            out += "{\"kind\":\"real_to_integer\",\"residual\":" + num(ports_[b]->residual()) + ",\"crossed\":[" + num(ports_[b]->crossed_sum().sum) + "," + num(ports_[b]->crossed_sum().comp) + "]" +
                   ",\"arrived\":" + num(ports_[b]->arrived()) + "}";
        } else {
            out += "{\"kind\":\"integer_to_real\",\"released\":" + num(ports_[b]->release_count()) + ",\"absorbed\":[" + num(ports_[b]->absorbed_sum().sum) + "," + num(ports_[b]->absorbed_sum().comp) + "]}";
        }
    }
    out += "]}";
    return out;
}

void HybridChain::restore(const Json& snapshot) {
    if (number_of(snapshot, "version", "checkpoint", true) != 1.0) fail("checkpoint: unsupported version");
    tick_ = whole_of(snapshot, "tick", "checkpoint");
    sink_departed_ = whole_of(snapshot, "sink_departed", "checkpoint");
    source_sum_ = pair_of(need(snapshot, "source_sum", "checkpoint"), "source_sum");
    sink_sum_ = pair_of(need(snapshot, "sink_sum", "checkpoint"), "sink_sum");
    const Json& stats = need(snapshot, "stats", "checkpoint");
    max_residual_ = number_of(stats, "max_residual", "stats", true);
    min_residual_ = number_of(stats, "min_residual", "stats", true);
    max_buffer_ = number_of(stats, "max_buffer", "stats", true);
    min_buffer_ = number_of(stats, "min_buffer", "stats", true);
    max_real_error_ = number_of(stats, "max_real_error", "stats", true);
    const Json& segments = need(snapshot, "segments", "checkpoint");
    if (!segments.is_array() || segments.items.size() != segs_.size()) fail("checkpoint: segment count differs from the case");
    for (std::size_t s = 0; s < segs_.size(); ++s) {
        Segment& seg = segs_[s];
        const Json& item = segments.items[s];
        if (string_of(item, "id", "checkpoint segment") != seg.id) fail("checkpoint: segment id differs from the case");
        seg.stats.max_cell_density = number_of(item, "max_cell_density", "checkpoint segment", true);
        seg.stats.first_tick_above_report = whole_of(item, "first_tick_above_report", "checkpoint segment");
        if (seg.is_ctm) {
            const std::vector<double> density = doubles_of(need(item, "density", "checkpoint segment"), "density");
            if (density.size() != seg.ctm->cell_count()) fail("checkpoint: cell count differs from the case");
            seg.ctm->restore_state(density, number_of(item, "n_in", "checkpoint segment", true), number_of(item, "n_out", "checkpoint segment", true),
                                   whole_of(item, "steps", "checkpoint segment"));
        } else {
            seg.departed = whole_of(item, "departed", "checkpoint segment");
            seg.stats.max_section_occupancy = wholes_of(need(item, "max_section_occupancy", "checkpoint segment"), "max_section_occupancy");
            seg.stats.departure_ticks = wholes_of(need(item, "departure_ticks", "checkpoint segment"), "departure_ticks");
            seg.meso = std::make_unique<meso::MesoLtmNetwork>(meso::MesoLtmNetwork::from_checkpoint(need(item, "network", "checkpoint segment")));
        }
    }
    const Json& ports = need(snapshot, "ports", "checkpoint");
    if (!ports.is_array() || ports.items.size() != ports_.size()) fail("checkpoint: port count differs from the case");
    for (std::size_t b = 0; b < ports_.size(); ++b) {
        const Json& item = ports.items[b];
        if (!ports_[b]) {
            if (!item.is_null()) fail("checkpoint: a port the case does not have");
        } else if (ports_[b]->kind() == TransmissionPort::Kind::RealToInteger) {
            ports_[b]->restore_real_to_integer(number_of(item, "residual", "port", true), pair_of(need(item, "crossed", "port"), "crossed"), whole_of(item, "arrived", "port"));
        } else {
            ports_[b]->restore_integer_to_real(whole_of(item, "released", "port"), pair_of(need(item, "absorbed", "port"), "absorbed"));
        }
    }
}

}  // namespace junction::macro
