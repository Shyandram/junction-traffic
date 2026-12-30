#pragma once

#include "world/merge_guard.h"

#include <cstdint>
#include <functional>

namespace junction::world {

struct Agent;

struct MergeArbitrationZone {
    MergeZoneInput zone;
    std::unordered_map<std::string, double> safe_lines;
    VehicleProfile car;  // the largest car of the scenario: the body the zone's lines are laid out for
};

std::vector<MergeArbitrationZone> compile_merge_arbitration(
    const std::vector<MergeZoneInput>& zones, const LaneNetwork& network, const std::vector<LaneInput>& lanes,
    const VehicleProfile& car);

class MergeArbiter {
public:
    struct Lock {
        bool brake = false;
        double line = 0.0;
        std::vector<std::string> predecessors;

        bool operator==(const Lock& other) const {
            return brake == other.brake && line == other.line && predecessors == other.predecessors;
        }
    };
    using Locks = std::unordered_map<std::string, Lock>;
    using Members = std::unordered_set<std::string>;

    enum class Endpoint { Unknown, Clear, HeldRest };
    struct Verification {
        Endpoint endpoint = Endpoint::Unknown;
        int64_t end_tick = 0;
    };
    using Verify = std::function<Verification(const MergeArbitrationZone&, const Locks&, bool revalidate)>;

    void reset() { locks_.clear(); verified_.clear(); members_.clear(); }
    void install(const std::string& target, const Locks& locks, Verification result);
    void invalidate() { verified_.clear(); }
    const Members& members() const { return members_; }
    bool same_locks(const MergeArbiter& other) const { return locks_ == other.locks_; }

    std::unordered_map<std::string, double> caps(
        const std::vector<MergeArbitrationZone>& zones, const std::vector<Agent>& agents, double dt,
        int64_t tick, const Verify& verify = {});

private:
    std::unordered_map<std::string, Verification> verified_;
    Members members_;
    std::unordered_map<std::string, std::unordered_map<std::string, Lock>> locks_;
};

}  // namespace junction::world
