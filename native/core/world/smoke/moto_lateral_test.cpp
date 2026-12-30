// v10 T1: native checks of the motorcycle-lateral zone derivation (world/moto_lateral.{h,cpp}).
//
//   junction_moto_lateral_test --behaviour     T2: the checks of the behaviour pieces (D1 leader classes, D3 return guard, D4 open end, D5 ease), same JSON line
//   junction_moto_lateral_test                 unit checks on synthetic lanes; prints one JSON line {"ok": bool, "checks": {...}}, exit 1 on a failure
//   junction_moto_lateral_test --package <dir> loads a scenario package and prints one JSON line with the switch, the coverage report and every zone
//                                              (lane ids, stations, sides and counts only; nothing of the package's other contents)
//   junction_moto_lateral_test --counts <dir>  the same load, printing counts and booleans only (no ids, no stations): for packages built from field data,
//                                              the coverage of the derivation and the static reasons a package leaves the batch path
//
// research/v10/moto-lateral-derive.test.mjs runs both forms and asserts on the printed report.
#include "world/lane_change.h"
#include "world/moto_lateral.h"
#include "world/scenario.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <functional>
#include <map>
#include <string>
#include <vector>

namespace {

using namespace junction::world;

struct Check {
    std::string name;
    bool ok = true;
    std::string detail;
};

std::vector<Check> checks;
Check* current = nullptr;

void expect(bool condition, const std::string& what) {
    if (!condition && current) {
        current->ok = false;
        if (current->detail.empty()) current->detail = what;
    }
}

void check(const std::string& name, const std::function<void()>& body) {
    checks.push_back(Check{name, true, ""});
    current = &checks.back();
    body();
    current = nullptr;
}

bool near(double a, double b, double tolerance = 1e-6) { return std::abs(a - b) <= tolerance; }

MotoLane lane(const std::string& id, std::vector<Vec3> points, double width = 3.5, bool moto = true) {
    MotoLane out;
    out.id = id;
    out.centerline = std::move(points);
    out.has_width = width > 0;
    out.width_m = width;
    out.allows_motorcycle = moto;
    return out;
}

MotoLane straight(const std::string& id, double y, double x0, double x1, double width = 3.5, bool moto = true) {
    return lane(id, {{x0, y, 0}, {x1, y, 0}}, width, moto);
}

const MotoLaneZones* zones_of(const std::vector<MotoLaneZones>& all, const std::string& id) {
    for (const auto& entry : all) {
        if (entry.lane_id == id) return &entry;
    }
    return nullptr;
}

std::size_t zone_count(const std::vector<MotoLaneZones>& all, const std::string& id) {
    const auto* entry = zones_of(all, id);
    return entry ? entry->zones.size() : 0;
}

std::vector<Vec3> arc(double radius, double degrees, int steps, double lead = 0.0) {
    std::vector<Vec3> points;
    if (lead > 0) points.push_back({-lead, 0, 0});
    const double pi = 3.14159265358979323846;
    for (int k = 0; k <= steps; ++k) {
        const double angle = degrees * pi / 180.0 * k / steps;
        points.push_back({radius * std::sin(angle), radius * (1 - std::cos(angle)), 0});
    }
    return points;
}

void unit_checks() {
    check("straight_run_threshold_15m", [] {
        expect(derive_moto_zones({straight("a", 0, 0, 14.9)}).empty(), "14.9 m must not zone");
        expect(derive_moto_zones({straight("a", 0, 0, 15.0)}).size() == 1, "15.0 m must zone");
        const auto run = longest_straight_run({{0, 0, 0}, {40, 0, 0}});
        expect(near(run.first, 0) && near(run.second, 40), "run of a 2-point lane is the lane");
    });
    check("edge_zone_single_lane", [] {
        MotoLateralReport report;
        const auto zones = derive_moto_zones({straight("a", 0, 0, 60)}, &report);
        expect(zones.size() == 1 && zones[0].zones.size() == 1, "one lane, one zone");
        const auto& z = zones[0].zones[0];
        expect(z.side == -1 && z.seam_lane.empty() && near(z.start, 0) && near(z.end, 60) && near(z.lane_width, 3.5), "right edge over the lane");
        expect(!z.open_end, "no junction successor: closed end");
        expect(report.edge_zones == 1 && report.seam_pairs == 0 && report.lanes_zoned == 1 && near(report.zone_length_m, 60), "report");
    });
    check("lane_prerequisites", [] {
        auto no_width = straight("a", 0, 0, 60, 0.0);
        auto car_only = straight("b", 10, 0, 60, 3.5, false);
        auto hand_written = straight("c", 20, 0, 60);
        hand_written.excluded = true;
        auto switched_off = straight("d", 30, 0, 60);
        switched_off.off = true;
        MotoLateralReport report;
        const auto zones = derive_moto_zones({no_width, car_only, hand_written, switched_off}, &report);
        expect(zones.empty(), "no width, car-only, excluded or off lanes get no zone");
        expect(report.lanes == 4 && report.lanes_motorcycle == 3 && report.lanes_motorcycle_width == 2 && report.lanes_straight == 2 &&
            report.lanes_excluded == 2 && report.lanes_usable == 0, "report counts the prerequisites");
    });
    check("car_only_package_derives_nothing", [] {
        MotoLateralReport report;
        const auto zones = derive_moto_zones({straight("a", 0, 0, 100, 3.5, false), straight("b", 3.5, 0, 100, 3.5, false)}, &report);
        expect(zones.empty() && report.lanes_motorcycle == 0 && report.lanes_zoned == 0 && report.seam_pairs == 0, "nothing derived");
    });
    check("curve_gets_no_zone_straight_part_does", [] {
        expect(derive_moto_zones({lane("curve", arc(30, 90, 90))}).empty(), "a 30 m radius quarter circle has no straight run of 15 m");
        auto mixed = arc(30, 60, 60, 40.0);  // 40 m straight lead-in, then the arc
        const auto zones = derive_moto_zones({lane("mixed", mixed)});
        expect(zones.size() == 1 && near(zones[0].zones[0].start, 0, 1e-6) && zones[0].zones[0].end >= 40 - 1e-6 && zones[0].zones[0].end <= 43,
            "only the straight lead-in is zoned");
    });
    check("junction_interior_has_no_lane", [] {
        // A junction interior is a movement path, never a lane of the derivation; a lane that is a roundabout ring is excluded by the caller.
        auto ring = straight("ring", 0, 0, 60);
        ring.excluded = true;
        expect(derive_moto_zones({ring}).empty(), "excluded lane");
    });
    check("slope_lane_gets_no_zone", [] {
        expect(derive_moto_zones({lane("hill", {{0, 0, 0}, {40, 0, 1.0}})}).empty(), "2.5 percent grade is not level");
        expect(derive_moto_zones({lane("flat", {{0, 0, 0}, {40, 0, 0.04}})}).size() == 1, "4 cm over the run is level");
        expect(derive_moto_zones({lane("flat", {{0, 0, 0}, {40, 0, 0.06}})}).empty(), "6 cm over the run is not");
    });
    check("kink_tolerance", [] {
        expect(derive_moto_zones({lane("bend", {{0, 0, 0}, {30, 0.03, 0}, {60, 0, 0}})}).size() == 1, "3 cm offset: one straight run");
        const auto kinked = derive_moto_zones({lane("bend", {{0, 0, 0}, {30, 0.2, 0}, {60, 0, 0}})});
        expect(kinked.size() == 1 && kinked[0].zones[0].end <= 30.1, "20 cm kink: only the first 30 m straight piece is zoned");
    });
    check("seam_between_two_same_direction_lanes", [] {
        MotoLateralReport report;
        const auto zones = derive_moto_zones({straight("low", 0, 0, 60), straight("high", 3.5, 0, 60)}, &report);
        expect(report.seam_pairs == 1, "one seam pair");
        const auto* low = zones_of(zones, "low");
        const auto* high = zones_of(zones, "high");
        expect(low && high, "both lanes zoned");
        if (!low || !high) return;
        // Direction +x: y = 3.5 is on the left of y = 0.
        expect(low->zones.size() == 2 && low->zones[0].side == 1 && low->zones[0].seam_lane == "high" && near(low->zones[0].across, 3.5) &&
            low->zones[0].start == 0 && low->zones[0].end == 60, "low: left seam first");
        expect(low->zones[1].side == -1 && low->zones[1].seam_lane.empty(), "low: right edge second (nothing on its right)");
        expect(high->zones.size() == 1 && high->zones[0].side == -1 && high->zones[0].seam_lane == "low" && near(high->zones[0].across, -3.5),
            "high: right seam only, no edge because a lane sits on its right, no left edge ever");
    });
    check("three_lanes_middle_has_both_seams", [] {
        const auto zones = derive_moto_zones({straight("r", 0, 0, 80), straight("m", 3.5, 0, 80), straight("l", 7.0, 0, 80)});
        const auto* mid = zones_of(zones, "m");
        expect(mid && mid->zones.size() == 2 && mid->zones[0].side == -1 && mid->zones[0].seam_lane == "r" &&
            mid->zones[1].side == 1 && mid->zones[1].seam_lane == "l", "middle: right seam then left seam");
        expect(zone_count(zones, "r") == 2 && zone_count(zones, "l") == 1, "right lane: left seam + right edge; left lane: right seam");
    });
    check("right_edge_only_without_right_neighbour", [] {
        const auto zones = derive_moto_zones({straight("low", 0, 0, 60), straight("high", 3.5, 0, 60)});
        const auto* high = zones_of(zones, "high");
        expect(high && std::none_of(high->zones.begin(), high->zones.end(), [](const auto& z) { return z.seam_lane.empty(); }), "no edge on the upper lane");
        // A car-only lane on the right is still a neighbour: no seam (it forbids motorcycles) and no edge zone.
        const auto blocked = derive_moto_zones({straight("a", 0, 0, 60), straight("cars", -3.5, 0, 60, 3.5, false)});
        expect(blocked.empty(), "a car-only right neighbour blocks both the seam and the edge");
        // A neighbour beside only the first 30 m leaves the rest of the lane its edge.
        const auto partial = derive_moto_zones({straight("a", 0, 0, 90), straight("pocket", -3.5, 0, 30, 3.5, false)});
        const auto* a = zones_of(partial, "a");
        expect(a && a->zones.size() == 1 && a->zones[0].start >= 29 && near(a->zones[0].end, 90), "edge zone only past the neighbour");
    });
    check("seam_spacing_and_alignment_tolerances", [] {
        const auto too_far = derive_moto_zones({straight("a", 0, 0, 60), straight("b", 3.65, 0, 60)});
        expect(too_far.size() == 1 && too_far[0].lane_id == "a" && too_far[0].zones.size() == 1 && too_far[0].zones[0].seam_lane.empty(),
            "15 cm off the mean width: no seam; a keeps its edge, b has a neighbour on its right and gets nothing");
        const auto near_ok = derive_moto_zones({straight("a", 0, 0, 60), straight("b", 3.58, 0, 60)});
        expect(near_ok.size() == 2 && near(near_ok[0].zones[0].across, 3.58), "8 cm off: seam, the measured spacing is kept");
        const auto shifted = derive_moto_zones({straight("a", 0, 0, 60), straight("b", 3.5, 1.0, 61)});
        expect(zone_count(shifted, "a") <= 1 && zone_count(shifted, "b") == 0, "stations 1 m apart: no seam");
        const auto angled = derive_moto_zones({straight("a", 0, 0, 60), lane("b", {{0, 3.5, 0}, {60, 4.5, 0}})});
        expect(zone_count(angled, "a") <= 1, "diverging lanes: no seam");
    });
    check("opposite_direction_neighbour_has_no_seam", [] {
        MotoLateralReport report;
        const auto zones = derive_moto_zones({straight("out", 0, 0, 60), lane("back", {{60, 3.5, 0}, {0, 3.5, 0}})}, &report);
        expect(report.seam_pairs == 0, "no seam with an opposing lane");
        expect(zone_count(zones, "out") == 1 && zone_count(zones, "back") == 1, "each keeps its own right edge");
    });
    check("open_end_needs_junction_successor", [] {
        auto to_junction = straight("a", 0, 0, 60);
        to_junction.ends_at_junction = true;
        auto to_lane = straight("b", 10, 0, 60);
        auto early = straight("c", 20, 0, 60);
        early.ends_at_junction = true;
        early.centerline = {{0, 20, 0}, {58.5, 20, 0}, {60, 20.0, 0}};  // run to the end, still straight
        const auto zones = derive_moto_zones({to_junction, to_lane, early});
        expect(zones_of(zones, "a")->zones[0].open_end, "junction successor and run to the end");
        expect(!zones_of(zones, "b")->zones[0].open_end, "lane successor");
        expect(zones_of(zones, "c")->zones[0].open_end, "within 0.5 m of the end");
    });
    check("derivation_is_deterministic", [] {
        const std::vector<MotoLane> lanes = {straight("r", 0, 0, 80), straight("m", 3.5, 0, 80), straight("l", 7.0, 0, 80), lane("c", arc(40, 90, 90))};
        const auto first = derive_moto_zones(lanes);
        const auto second = derive_moto_zones(lanes);
        bool same = first.size() == second.size();
        for (std::size_t i = 0; same && i < first.size(); ++i) {
            same = first[i].lane_id == second[i].lane_id && first[i].zones.size() == second[i].zones.size();
            for (std::size_t j = 0; same && j < first[i].zones.size(); ++j) {
                same = first[i].zones[j].start == second[i].zones[j].start && first[i].zones[j].end == second[i].zones[j].end &&
                    first[i].zones[j].seam_lane == second[i].zones[j].seam_lane && first[i].zones[j].across == second[i].zones[j].across;
            }
        }
        expect(same, "same input, same zones");
    });
}


// --- T2 behaviour checks (design D1, D3, D4, D5): the pure pieces, straight on choose_motorcycle_filtering and return_blocked ----------------------------

struct Row {
    double owner, from, until, lat_min, lat_max, code, speed;
};

// One rider (owner 0) at station `station`, length 1.8, width 0.7, on a lane of `lane_width`; the rows are the others.
struct Decision {
    double offset, leader, completed, gate, limit;
};

Decision decide(junction::FilteringInput input, const std::vector<Row>& rows, double tracked = -1) {
    std::vector<double> flat;
    for (const auto& row : rows) flat.insert(flat.end(), {row.owner, row.from, row.until, row.lat_min, row.lat_max, 0.0, row.code, row.speed});
    const std::vector<std::u16string> labels = {u"r0", u"r1", u"r2", u"r3", u"r4", u"r5"};
    double out[junction::filtering_result_size]{};
    junction::choose_motorcycle_filtering(input, flat.data(), rows.size(), 0, tracked, labels, out);
    return {out[0], out[1], out[2], out[3], out[4]};
}

junction::FilteringInput rider(double station, double offset = 0.0, double lane_width = 4.5) {
    junction::FilteringInput input{};
    input.lane_width = lane_width;
    input.side = -1;
    input.start = 0;
    input.end = 60;
    input.return_margin = 4;
    input.edge_clearance = 0.1;
    input.lateral_clearance = 0.15;
    input.longitudinal_clearance = 0.45;
    input.max_lateral_speed = 0.8;
    input.max_speed = 4;
    input.lookahead = 9;
    input.speed_advantage = 0.5;
    input.station = station;
    input.length = 1.8;
    input.width = 0.7;
    input.speed = 2;
    input.cruise = 10;
    input.offset = offset;
    input.dt = 0.1;
    return input;
}

OccupancyIntervalInfo info(const std::string& id, double from, double until, double lat_min, double lat_max, double speed = 0, double braking = 0, double gap = 0) {
    OccupancyIntervalInfo row;
    row.id = id;
    row.from = from;
    row.until = until;
    row.min_lateral = lat_min;
    row.max_lateral = lat_max;
    row.speed_mps = speed;
    row.braking_mps2 = braking;
    row.gap_m = gap;
    return row;
}

void behaviour_checks() {
    check("d1_leader_codes_and_masks", [] {
        expect(leader_class_code("car") == 1 && leader_class_code("motorcycle") == 2 && leader_class_code("bus") == 3 &&
            leader_class_code("heavy_vehicle") == 3 && leader_class_code("articulated_vehicle") == 3 && leader_class_code("bicycle") == 4 &&
            leader_class_code("pedestrian") == 0 && leader_class_code("incident") == 0, "class codes");
        // A stopped vehicle 5 m ahead, centred; the rider may take the right edge of a 4.5 m lane next to any width (1.8 m car, 2.5 m heavy: 1.8 - 0.35 = 1.45 >= 1.25 + 0.15).
        for (int code = 0; code <= 4; ++code) {
            const double half = code == 3 ? 1.25 : code == 2 ? 0.35 : code == 4 ? 0.325 : 0.89;
            const std::vector<Row> rows = {{1, 6.5, 11, -half, half, static_cast<double>(code), 0.0}};
            auto car_only = rider(5.0);  // mask defaults to cars
            const auto old_rule = decide(car_only, rows);
            expect((old_rule.offset != 0) == (code == 1), "default mask passes cars only, code " + std::to_string(code));
            auto all = rider(5.0);
            all.leader_mask = junction::leader_any_vehicle;
            const auto new_rule = decide(all, rows);
            expect((new_rule.offset != 0) == (code != 0) && (code == 0 || new_rule.leader == 1.0), "derived mask passes every vehicle class, code " + std::to_string(code));
        }
        auto js_row = rider(5.0);  // a JS-written row carries 0 or 1 in the same column
        expect(decide(js_row, {{1, 6.5, 11, -0.89, 0.89, 1.0, 0.0}}).offset != 0, "a JS car row (1) is still a car");
    });
    check("d4_open_end_keeps_offset_to_the_line", [] {
        // Riding beside a stopped leader (owner 1, rows 54 to 58.8; the rider at station 56.2, front 57.1): a closed zone ends at 60 and returns from 56 on, an open one does not.
        const std::vector<Row> rows = {{1, 54.0, 58.8, -0.89, 0.89, 1.0, 0.0}};
        auto closed = rider(56.2, -1.8);
        closed.end = 60;
        const auto back = decide(closed, rows, 1);
        expect(near(back.offset, -1.72), "closed end: heads back to centre inside the return margin");
        auto open = closed;
        open.open_end = true;
        const auto stay = decide(open, rows, 1);
        expect(near(stay.offset, -1.8), "open end: holds the offset until the leader is passed");
        expect(std::isinf(stay.gate) && stay.limit == 4, "no end gate: the stop line or signal gate holds the rider, not the zone end");
        auto closed_gate = decide(closed, rows, 1);
        expect(near(closed_gate.gate, 60 - 57.1), "a closed zone keeps its end gate");
        auto derived = closed;
        derived.derived = true;  // a derived zone ends where the lane's geometry does, not at anything a rider has to stop for
        expect(near(decide(derived, rows, 1).gate, 60 - 57.1), "a derived closed zone keeps its end gate");
        // held at the end beside another standing rider on the centre side: neither could ever be in the centre while the other stays
        derived.speed = 0;
        const std::vector<Row> partner = {{1, 56.0, 57.8, -0.805, -0.105, 2.0, 0.0}};
        expect(std::isinf(decide(derived, partner, -1).gate), "a rider held abreast of another is let go");
        const std::vector<Row> centred = {{1, 56.0, 57.8, -0.35, 0.35, 2.0, 0.0}};
        expect(std::isfinite(decide(derived, centred, -1).gate), "a rider in the centre is not held: it can leave, so the gate stays");
        auto hand = derived;
        hand.derived = false;
        expect(std::isfinite(decide(hand, partner, -1).gate), "a hand-written zone is unchanged");
        derived.station = 60;  // past the end
        expect(std::isinf(decide(derived, {}, -1).gate), "no gate for a rider past a derived end");
        // Starting a ride inside the return margin is not allowed in either form (the margin is the room to stop at the gate).
        auto late_closed = rider(57.2), late_open = rider(57.2);
        late_open.open_end = true;
        const std::vector<Row> ahead = {{1, 59.0, 63.0, -0.89, 0.89, 1.0, 0.0}};
        expect(decide(late_closed, ahead).offset == 0 && decide(late_open, ahead).offset == 0, "no start inside the return margin");
        // At the line itself the open zone holds the offset (it goes on onto the movement with it and eases back there); a closed zone would return.
        auto at_gate = rider(59.1, -1.8);
        at_gate.open_end = true;
        const auto held = decide(at_gate, {}, -1);
        expect(near(held.offset, -1.8) && std::isinf(held.gate), "at the line: the offset is held and nothing gates the rider");
        auto short_of = rider(58.0, -1.8);
        short_of.open_end = true;
        expect(near(decide(short_of, {}, -1).offset, -1.72), "short of the line with nothing to pass: eases back at 0.8 m/s");
    });
    check("d3_return_blocked", [] {
        const auto stopping = [](double gap, double speed, double decel) { return gap + speed * 0.1 + speed * speed / (2 * decel); };
        ReturnProbe probe{-1.0, -0.92, 0.35, 10.0, 11.8, 0.15, 1.0, 2.0, 3.5};
        // A row ahead that overlaps the new lateral range but not the old one, closer than the rider's stopping distance (1 + 0.2 + 0.57 = 1.77 m).
        const std::vector<OccupancyIntervalInfo> near_ahead = {info("a", 12.9, 17, -0.45, 0.45)};
        const std::vector<OccupancyIntervalInfo> far_ahead = {info("a", 14.0, 17, -0.45, 0.45)};
        expect(return_blocked(near_ahead.data(), near_ahead.size(), "me", probe, stopping), "a close row ahead blocks the return");
        expect(!return_blocked(far_ahead.data(), far_ahead.size(), "me", probe, stopping), "a row beyond the stopping distance does not");
        // A follower that cannot stop behind the returning rider: gap 1 + 9 / 7 = 2.29 m; its front is 1.5 m behind the rider's rear.
        const std::vector<OccupancyIntervalInfo> follower = {info("f", 3, 8.5, -0.45, 0.45, 3.0, 3.5, 1.0)};
        const std::vector<OccupancyIntervalInfo> parked = {info("f", 3, 8.5, -0.45, 0.45, 0.0, 0.0, 1.0)};
        expect(return_blocked(follower.data(), follower.size(), "me", probe, stopping), "a follower without stopping room blocks");
        const std::vector<OccupancyIntervalInfo> far_follower = {info("f", 3, 7.0, -0.45, 0.45, 3.0, 3.5, 1.0)};
        expect(!return_blocked(far_follower.data(), far_follower.size(), "me", probe, stopping), "a follower that can stop in its gap and braking distance (2.29 m) does not");
        expect(!return_blocked(parked.data(), parked.size(), "me", probe, stopping), "a row with no braking is not a follower");
        const std::vector<OccupancyIntervalInfo> waiting = {info("f", 3, 8.5, -0.45, 0.45, 0.0, 3.5, 1.0)};
        expect(!return_blocked(waiting.data(), waiting.size(), "me", probe, stopping), "a follower standing still is not endangered");
        // A row that already overlaps the old range is not a new conflict; the rider's own row is skipped; unknown lateral bounds overlap both ranges.
        const std::vector<OccupancyIntervalInfo> beside = {info("a", 12.9, 17, -1.2, -0.7)};
        expect(!return_blocked(beside.data(), beside.size(), "me", probe, stopping), "already overlapping: not new");
        const std::vector<OccupancyIntervalInfo> self = {info("me", 12.9, 17, -0.45, 0.45)};
        expect(!return_blocked(self.data(), self.size(), "me", probe, stopping), "own row skipped");
        const std::vector<OccupancyIntervalInfo> unknown = {info("a", 12.9, 17, std::nan(""), std::nan(""))};
        expect(!return_blocked(unknown.data(), unknown.size(), "me", probe, stopping), "unknown bounds overlap the old range too: not new");
        // The same test guards a move out (an increase of the offset) the same way.
        ReturnProbe out_probe{-0.4, -0.48, 0.35, 10.0, 11.8, 0.15, 1.0, 2.0, 3.5};
        const std::vector<OccupancyIntervalInfo> to_the_right = {info("a", 12.9, 17, -1.2, -0.95)};
        expect(return_blocked(to_the_right.data(), to_the_right.size(), "me", out_probe, stopping), "a row entering the swept band ahead blocks a move out");
    });
    check("d5_ease_zone", [] {
        auto zone = ease_zone();
        zone.station = 10;
        zone.length = 1.8;
        zone.width = 0.7;
        zone.speed = 2;
        zone.cruise = 10;
        zone.dt = 0.1;
        zone.offset = -1.0;
        const auto step = decide(zone, {});
        expect(near(step.offset, -0.92) && step.leader < 0 && step.limit == 4 && std::isinf(step.gate), "-1.0 -> -0.92 at 0.8 m/s, 4 m/s cap, no gate");
        zone.offset = -0.05;
        expect(decide(zone, {}).offset == 0, "the last step lands on zero");
        zone.offset = -1.0;
        const std::vector<Row> beside = {{1, 9.0, 12.5, -0.89, 0.89, 1.0, 0.0}};
        expect(decide(zone, beside).offset == -1.0, "a vehicle beside blocks the ease");
        zone.offset = 0;
        const std::vector<Row> slow = {{1, 14.0, 18.0, -0.89, 0.89, 1.0, 0.0}};
        expect(decide(zone, slow).offset == 0 && std::isinf(decide(zone, slow).limit), "an ease zone never starts a ride");
    });
}

std::string quote(const std::string& text) {
    std::string out = "\"";
    for (const char c : text) {
        if (c == '"' || c == '\\') out += '\\';
        out += c;
    }
    return out + "\"";
}

std::string number(double value) {
    if (!std::isfinite(value)) return "null";  // T2: the end of a zone on a route's last lane is infinite
    char buffer[40];
    std::snprintf(buffer, sizeof buffer, "%.9g", value);
    return buffer;
}

std::string zones_json(const std::map<std::string, junction::FilteringInput>& filtering, const std::map<std::string, SeamFilteringZone>& seams) {
    std::string out = "[";
    bool first = true;
    for (const auto& [id, settings] : filtering) {
        if (!first) out += ",";
        first = false;
        out += "{\"lane\":" + quote(id) + ",\"side\":" + number(settings.side) + ",\"start\":" + number(settings.start) + ",\"end\":" + number(settings.end) +
            ",\"lane_width\":" + number(settings.lane_width) + ",\"derived\":" + (settings.derived ? "true" : "false") +
            ",\"open_end\":" + (settings.open_end ? "true" : "false") + ",\"leader_mask\":" + number(settings.leader_mask);
        const auto seam = seams.find(id);
        if (seam != seams.end()) out += ",\"seam_lane\":" + quote(seam->second.adjacent_lane) + ",\"shift\":" + number(seam->second.shift);
        out += "}";
    }
    return out + "]";
}

int counts_report(const std::string& path) {
    try {
        const Scenario scenario = load_scenario(path);
        const auto& r = scenario.moto_report;
        const std::size_t motorcycles = static_cast<std::size_t>(std::count_if(scenario.requests.begin(), scenario.requests.end(),
            [](const auto& request) { return request.type == "motorcycle"; }));
        const auto flag = [](bool value) { return value ? "true" : "false"; };
        // The static conditions that keep an agent off the batch path (world.cpp can_batch); any true one means the package runs on the scalar path anyway.
        const bool scalar_static = !scenario.path_conflicts.empty() || !scenario.rail_crossings.empty() || !scenario.emergency_passages.empty() ||
            scenario.has_yield_rules || scenario.stop_compliance.has_value() || !scenario.crosswalks.empty() || !scenario.single_lanes.empty() ||
            !scenario.waiting_areas.empty() || !scenario.junctions.empty() || scenario.signal_stop != nullptr || scenario.start_response != nullptr ||
            scenario.yellow_decision != nullptr ||
            (scenario.merge_guard && !scenario.merge_guard->empty() && scenario.phase_1b);
        std::printf("{\"ok\":true,\"mode\":\"%s\",\"derived\":%s,\"requests\":%zu,\"motorcycle_requests\":%zu,\"lanes\":%zu,\"lanes_motorcycle\":%zu,"
            "\"lanes_motorcycle_width\":%zu,\"lanes_straight\":%zu,\"lanes_excluded\":%zu,\"lanes_usable\":%zu,\"lanes_zoned\":%zu,\"edge_zones\":%zu,"
            "\"seam_pairs\":%zu,\"zone_length_m\":%s,\"first_zones\":%zu,\"second_zones\":%zu,\"hand_written_zones\":%zu,"
            "\"path_conflicts\":%zu,\"crosswalks\":%zu,\"junction_groups\":%zu,\"waiting_areas\":%zu,\"single_lanes\":%zu,\"rail_crossings\":%zu,"
            "\"merge_guard\":%s,\"signal_stop\":%s,\"start_response\":%s,\"yellow_decision\":%s,\"yield_rules\":%s,\"scalar_by_static_conditions\":%s}\n",
            scenario.moto_lateral == MotoLateralMode::Off ? "off" : scenario.moto_lateral == MotoLateralMode::On ? "on" : "default", flag(r.derived),
            scenario.requests.size(), motorcycles, r.lanes, r.lanes_motorcycle, r.lanes_motorcycle_width, r.lanes_straight, r.lanes_excluded, r.lanes_usable,
            r.lanes_zoned, r.edge_zones, r.seam_pairs, number(r.zone_length_m).c_str(), scenario.lane_filtering.size(), scenario.lane_filtering_second.size(),
            static_cast<std::size_t>(std::count_if(scenario.lane_filtering.begin(), scenario.lane_filtering.end(), [](const auto& item) { return !item.second.derived; })),
            scenario.path_conflicts.size(), scenario.crosswalks.size(), scenario.junctions.size(), scenario.waiting_areas.size(), scenario.single_lanes.size(),
            scenario.rail_crossings.size(), flag(scenario.merge_guard && !scenario.merge_guard->empty()), flag(static_cast<bool>(scenario.signal_stop)), flag(static_cast<bool>(scenario.start_response)),
            flag(static_cast<bool>(scenario.yellow_decision)), flag(scenario.has_yield_rules), flag(scalar_static));
        return 0;
    } catch (const std::exception& error) {
        std::printf("{\"ok\":false,\"error\":%s}\n", quote(error.what()).c_str());
        return 2;
    }
}

int package_report(const std::string& path) {
    try {
        const Scenario scenario = load_scenario(path);
        std::map<std::string, junction::FilteringInput> first(scenario.lane_filtering.begin(), scenario.lane_filtering.end());
        std::map<std::string, junction::FilteringInput> second(scenario.lane_filtering_second.begin(), scenario.lane_filtering_second.end());
        std::map<std::string, SeamFilteringZone> seams(scenario.seam_filtering.begin(), scenario.seam_filtering.end());
        std::map<std::string, SeamFilteringZone> seams_second(scenario.seam_filtering_second.begin(), scenario.seam_filtering_second.end());
        const auto& report = scenario.moto_report;
        const char* mode = scenario.moto_lateral == MotoLateralMode::Off ? "off" : scenario.moto_lateral == MotoLateralMode::On ? "on" : "default";
        std::printf("{\"ok\":true,\"mode\":\"%s\",\"report\":{\"derived\":%s,\"lanes\":%zu,\"lanes_motorcycle\":%zu,\"lanes_motorcycle_width\":%zu,"
            "\"lanes_straight\":%zu,\"lanes_excluded\":%zu,\"lanes_usable\":%zu,\"lanes_zoned\":%zu,\"edge_zones\":%zu,\"seam_pairs\":%zu,"
            "\"zone_length_m\":%s},\"first\":%s,\"second\":%s}\n",
            mode, report.derived ? "true" : "false", report.lanes, report.lanes_motorcycle, report.lanes_motorcycle_width, report.lanes_straight,
            report.lanes_excluded, report.lanes_usable, report.lanes_zoned, report.edge_zones, report.seam_pairs, number(report.zone_length_m).c_str(),
            zones_json(first, seams).c_str(), zones_json(second, seams_second).c_str());
        return 0;
    } catch (const std::exception& error) {
        std::printf("{\"ok\":false,\"error\":%s}\n", quote(error.what()).c_str());
        return 2;
    }
}

}  // namespace

int main(int argc, char** argv) {
    if (argc == 3 && std::string(argv[1]) == "--package") return package_report(argv[2]);
    if (argc == 3 && std::string(argv[1]) == "--counts") return counts_report(argv[2]);
    if (argc == 2 && std::string(argv[1]) == "--behaviour") behaviour_checks();  // T2: the behaviour checks have their own run (research/v10/moto-behaviour.test.mjs)
    else unit_checks();
    bool ok = true;
    std::string out = "{\"ok\":";
    std::string body;
    for (const auto& item : checks) {
        ok = ok && item.ok;
        if (!body.empty()) body += ",";
        body += quote(item.name) + ":{\"ok\":" + (item.ok ? "true" : "false") + ",\"detail\":" + quote(item.detail) + "}";
    }
    std::printf("%s%s,\"count\":%zu,\"checks\":{%s}}\n", out.c_str(), ok ? "true" : "false", checks.size(), body.c_str());
    return ok ? 0 : 1;
}
