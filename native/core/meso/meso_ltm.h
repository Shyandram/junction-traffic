// C++ port of research/meso-ltm-network.mjs (MesoLtmNetwork): a per-vehicle link-transmission meso model with
// travelling holes (Corthout 2012 A.1-A.4; Ni, Kouvelas and Makridis 2026, Algorithm 1). One tick order, exactly as
// the JS network: (1) holes that reached the upstream end become space, (2) exits and transfers, downstream section
// first, with a round-robin grant among the approaches of a merge, (3) one pending entry per section that received
// no transfer. Integer ticks only; ties resolve by section list (topological) order, never by hash order.
// "Lanes" are only a scale on capacity and storage (plan D5): there is no lane-level dynamics.
// The class does not touch the traffic core: it links nothing from junction_core_lib (plan D1, D20).
#pragma once

#include <cstdint>
#include <deque>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "meso/json.h"

namespace junction::meso {

struct Trip {
    std::string id;
    std::string type;
    bool has_request_tick = false;
    std::int64_t request_tick = 0;
    bool has_route = false;
    std::vector<std::string> route;   // section ids, entry first
    std::vector<int> route_idx;       // resolved by the network when it accepts the trip
    // T3 speed class (register K-431, K-443b): the vehicle's desired speed. Absent = it drives at the section's v_f.
    bool has_desired = false;
    double desired_mps = 0;
};
using TripPtr = std::shared_ptr<const Trip>;

// Flat scalar descriptor (JS DESCRIPTOR_KEYS). A key that is absent in JS is absent here too.
struct SectionDescriptor {
    std::string id;
    bool list_form = false;                 // true: successor_ids; false: successor_id (possibly null)
    std::vector<std::string> successors;    // the list, or the single successor (empty = null)
    std::optional<std::int64_t> storage;    // nullopt = null = an unbounded external source
    std::int64_t travel_ticks = 0;
    std::int64_t headway_ticks = 0;
    std::optional<std::int64_t> hole_ticks; // nullopt = null = holes off
    std::vector<std::string> turn_successors;
    std::int64_t turn_headway_ticks = 0;    // present iff turn_successors is non-empty
    bool has_blocked_headway = false;       // R15 hook: key present
    std::optional<std::int64_t> blocked_headway_ticks;
    std::optional<std::string> fd_sha256;
    // T3 extensions (register K-443), all absent by default and then the section behaves exactly as in T2.
    bool overtaking = false;                // true: the queue is ordered by (ready_tick, id), see MesoLtmNetwork::enter
    bool has_basis = false;                 // length_m, v_f_mps and dt_s present: per-vehicle travel ticks for desired_mps
    double length_m = 0, v_f_mps = 0, dt_s = 0;
};

struct Arrival {
    TripPtr trip;
    std::string entry_section_id;
};

struct StepInput {
    std::vector<Arrival> arrivals;
    std::int64_t outlet_capacity = 0;
    std::vector<std::string> closed_sections;
    std::vector<std::string> held_exits; // sections that release nothing this tick (a red signal)
};

struct ExitEvent {
    TripPtr trip;
    std::size_t section = 0;
};
struct Transfer {
    TripPtr trip;
    std::size_t from = 0;
    std::size_t to = 0;
};
struct StepResult {
    std::int64_t tick = 0;
    std::vector<TripPtr> departures;
    std::vector<Transfer> transfers;
    std::vector<ExitEvent> exits;       // every release, transfer or departure, in event order
    std::vector<std::size_t> entered;   // sections that took a vehicle this tick (transfer or pending entry)
};

struct SectionObservation {
    std::string id;
    std::optional<std::int64_t> storage;
    std::int64_t travel_ticks = 0, headway_ticks = 0;
    std::optional<std::int64_t> hole_ticks;
    std::int64_t occupancy = 0, holes = 0, pending = 0;
    bool entry_closed = false;
    bool ready = false;
    std::optional<std::int64_t> entry_slots; // nullopt = null (unbounded or n/a)
};
struct Observation {
    std::int64_t tick = 0;
    std::int64_t pending = 0, in_sections = 0, holes = 0;
    std::vector<SectionObservation> sections;
};

class MesoLtmNetwork {
public:
    MesoLtmNetwork(const std::vector<SectionDescriptor>& sections, std::int64_t tick = 0);

    // Throws std::runtime_error with the JS message text on invalid input; the network is unchanged then.
    StepResult step(const StepInput& input);
    Observation observe() const;

    // Version 2 checkpoint, compact JSON in the key order of the JS checkpoint() (so one finite case can be compared
    // as bytes); and the matching restore. Extra keys on trips (anything beyond id, type, request_tick, route) are
    // not carried: the case runner never writes any.
    std::string checkpoint() const;
    static MesoLtmNetwork from_checkpoint(const Json& snapshot, bool migrated = false);

    std::int64_t tick() const { return tick_; }
    std::size_t section_count() const { return sections_.size(); }
    const SectionDescriptor& descriptor(std::size_t index) const { return sections_[index].d; }
    std::size_t index_of(const std::string& id) const; // throws when unknown
    std::int64_t queue_size(std::size_t index) const { return static_cast<std::int64_t>(sections_[index].queue.size()); }
    std::int64_t pending_size(std::size_t index) const { return static_cast<std::int64_t>(sections_[index].pending.size()); }
    std::int64_t hole_count(std::size_t index) const { return static_cast<std::int64_t>(sections_[index].holes.size()); }

private:
    struct Row {
        TripPtr trip;
        std::int64_t ready_tick = 0;
        int hop = -1; // -1: unrouted trip
    };
    struct Section {
        SectionDescriptor d;
        std::vector<int> successors;
        std::vector<int> turns;
        std::deque<Row> queue;
        std::deque<std::int64_t> holes;
        std::deque<TripPtr> pending;
        std::int64_t last_exit = -1, last_entry = -1, blocked_since = -1; // -1 = null
    };

    void link_upstream();
    TripPtr resolve(const TripPtr& trip, std::size_t entry) const;
    void validate_route(const std::string& id, std::size_t entry, const Trip& trip) const;
    int next_hop(const Section& section, const Row& row) const;
    std::vector<char> flags(const std::vector<std::string>& ids, const char* message) const;

    std::vector<Section> sections_;
    std::vector<std::vector<int>> upstream_;
    std::unordered_map<std::string, std::size_t> index_;
    std::vector<char> closed_;
    std::vector<std::string> closed_order_;
    std::vector<int> last_grant_; // per receiving section: index of the approach granted last, -1 none
    std::vector<int> grant_order_; // receivers in the order their grant was first set (JS Map insertion order)
    std::unordered_set<std::string> ids_;
    std::int64_t tick_ = 0;
};

// Travel ticks of one vehicle on one section: ceil(snap6(L / min(v_f, desired) / dt)) for a vehicle with a desired speed
// on a section with a travel basis, else the section's travel_ticks (K-431, K-443b).
std::int64_t travel_ticks_for(const SectionDescriptor& descriptor, bool has_desired, double desired_mps);
// Validates a descriptor (JS normaliseDescriptor) and returns it unchanged; throws the JS message on failure.
void validate_descriptor(const SectionDescriptor& descriptor);
// Descriptor from a JSON object (JS: only DESCRIPTOR_KEYS are read, anything else is dropped).
SectionDescriptor descriptor_from_json(const Json& row);

} // namespace junction::meso
