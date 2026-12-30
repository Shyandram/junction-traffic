// Which lane joins which, and who gives way: connections() of research/site-osm.mjs with site-turn-lanes.mjs, site-priority-controls.mjs,
// site-sign-controls.mjs and site-roundabout-controls.mjs, and the single-lane roads of site-single-lane.mjs.
#include <algorithm>
#include <cmath>
#include <map>

#include "js_text.h"
#include "site_model.h"

namespace junction::map::site {

std::string join_id(const Lane& from, const Lane& to) { return "join:" + from.id + ">" + to.id; }

namespace {

double turn_angle(const Lane& input, const Lane& output) { return wrap_angle(heading(*output.line, false) - heading(*input.line, true)); }
double segment_heading(const Segment* segment, Direction direction, bool at_end) {
    const bool backward = direction == BACKWARD;
    return heading(segment->mapped ? *segment->mapped : *segment->points, at_end != backward) + (backward ? js::PI : 0);
}
bool kept_for_buses(const Lane* lane) { return !lane->allows("car") && lane->allows("bus"); }
bool freeway(const Road* road) { return road->tags.is("highway", "motorway") || road->tags.is("highway", "motorway_link"); }

// ---- site-turn-lanes.mjs
struct Arrow { const char* name; double sign, min, max, ideal; };
constexpr Arrow ARROWS[]{{"through", 0, 0, 0.60, 0}, {"slight_left", 1, 0.12, 1.10, 0.45}, {"left", 1, 0.60, 2.50, js::PI / 2}, {"sharp_left", 1, 1.65, 2.50, 2.10},
    {"slight_right", -1, 0.12, 1.10, 0.45}, {"right", -1, 0.60, 2.50, js::PI / 2}, {"sharp_right", -1, 1.65, 2.50, 2.10}};
const Arrow* arrow_of(std::string_view name) { for (const Arrow& arrow : ARROWS) if (name == arrow.name) return &arrow; return nullptr; }
using Lists = std::vector<std::vector<std::string>>;
struct TurnLanes { std::string key; Lists lists; std::vector<Value> values; };

std::optional<TurnLanes> osm_turn_lanes(const Road* road, const Lane& input, const Diagnose& diagnose) {
    const std::string direction = name_of(input.direction);
    std::string key;
    for (const std::string& name : {"turn:lanes:" + direction + ":conditional", std::string("turn:lanes:conditional"), "turn:motorcar:lanes:" + direction, std::string("turn:motorcar:lanes"),
            "turn:motor_vehicle:lanes:" + direction, std::string("turn:motor_vehicle:lanes"), "turn:motorcycle:lanes:" + direction, std::string("turn:motorcycle:lanes")}) {
        if (road->tags.has(name)) { key = name; break; }
    }
    const bool unsupported = !key.empty();
    if (!unsupported) for (const std::string& name : {"turn:lanes:" + direction, std::string("turn:lanes")}) if (road->tags.has(name)) { key = name; break; }
    if (key.empty()) return std::nullopt;
    const std::string_view raw = *road->tags.get(key);
    TurnLanes out{key, {}, {}};
    bool known = true;
    for (const std::string_view cell : split(raw, '|')) {
        std::vector<std::string> list;
        if (!cell.empty() && cell != "none") for (const std::string_view turn : split(cell, ';')) {
            if (std::find(list.begin(), list.end(), turn) != list.end()) continue;
            list.emplace_back(turn);
            known = known && arrow_of(turn);
        }
        out.values.push_back(texts(list));
        out.lists.push_back(std::move(list));
    }
    if (unsupported || (road->both_ways && key == "turn:lanes") || static_cast<int>(out.lists.size()) != input.count || !known) {
        diagnose("blocking", "osm_turn_lanes_unresolved", {{"way_id", number(static_cast<double>(road->way->id))}, {"direction", text(direction)}, {"key", text(key)}, {"value", text(std::string(raw))}});
        return std::nullopt;
    }
    return out;
}

struct Way_ { Segment* segment = nullptr; std::vector<Lane*> lanes; }; // the lanes of one exit
struct Mark { int side, rank, of; }; // side: 1 left, -1 right, 0 through
using Marks = std::map<const Way_*, Mark>;

Marks marked_targets(const Lists& arrows, std::size_t index, const std::vector<const Way_*>& targets, const std::function<double(const Way_*)>& angle_for,
    const Diagnose& diagnose, const Fields& detail) {
    Marks result;
    for (const std::string& indication : arrows[index]) {
        const Arrow& arrow = *arrow_of(indication);
        struct Match { const Way_* way; double error; };
        std::vector<Match> matches;
        for (const Way_* way : targets) {
            const double angle = angle_for(way), magnitude = std::fabs(angle);
            if ((arrow.sign == 0 || js::sign(angle) == arrow.sign) && magnitude >= arrow.min && magnitude <= arrow.max) matches.push_back({way, std::fabs(magnitude - arrow.ideal)});
        }
        std::stable_sort(matches.begin(), matches.end(), [](const Match& a, const Match& b) { return a.error < b.error; });
        const auto tell = [&](const char* level, const char* code) { Fields fields = detail; append(fields, {{"indication", text(indication)}}); diagnose(level, code, std::move(fields)); };
        if (matches.size() > 1 && matches[1].error - matches[0].error < 0.10) { tell("blocking", "osm_turn_lanes_branch_unresolved"); continue; }
        if (matches.empty()) { tell("approximation", "osm_turn_lanes_exit_not_found"); continue; }
        int rank = 0, of = 0;
        for (std::size_t i = 0; i < arrows.size(); ++i) if (std::find(arrows[i].begin(), arrows[i].end(), indication) != arrows[i].end()) {
            ++of;
            if (arrow.sign > 0 ? i < index : i > index) ++rank;
        }
        result[matches[0].way] = {arrow.sign > 0 ? 1 : arrow.sign < 0 ? -1 : 0, rank, of};
    }
    return result;
}

// ---- which exit lane: chooseExitLane() and what goes round it. place, count: of the input, or as counted without the bus lanes.
struct Input { Lane* lane; int place, count; };

Lane* choose_exit_lane(const Input& input, const std::vector<Lane*>& candidates, bool left_hand, const Mark* mark, bool only) {
    const int size = static_cast<int>(candidates.size()), last = size - 1;
    const auto at = [&](int index) -> Lane* { require(index >= 0 && index < size, "an exit lane that is not there"); return candidates[static_cast<std::size_t>(index)]; };
    if (mark && mark->side == 1) return at(std::min(mark->rank, last));
    if (mark && mark->side == -1) return at(last - std::min(mark->rank, last));
    const double turn = mark ? 0 : turn_angle(*input.lane, *candidates[0]);
    if (std::fabs(turn) > 2.5) return nullptr;
    if (only && turn > 0.6) return at(std::min(input.place, last));
    if (only && turn < -0.6) return at(last - std::min(input.count - 1 - input.place, last));
    if (turn > 0.6) return input.place == 0 ? candidates[0] : nullptr;
    if (turn < -0.6) return input.place == input.count - 1 ? candidates.back() : nullptr;
    const int inside = left_hand ? input.count - 1 - input.place : input.place, spare = input.count - size;
    int matched;
    if (mark && mark->of <= size) {
        const int inner = left_hand ? mark->rank : mark->of - 1 - mark->rank;
        matched = inner + std::min(inside - inner, size - mark->of);
    } else if (spare > 0 && !mark && !input.lane->turn) {
        matched = size - 1 - static_cast<int>(std::floor(static_cast<double>((input.count - 1 - inside) * size) / input.count));
    } else matched = std::min(inside, size - 1);
    return at(left_hand ? size - 1 - matched : matched);
}

std::vector<Lane*> kept_exit_lanes(Lane* input, const std::vector<Lane*>& peers, const std::vector<const Way_*>& exits,
    const std::map<const Way_*, std::vector<Lane*>>& open_lanes, bool left_hand, bool only) {
    std::vector<Lane*> buses, general, out;
    for (Lane* lane : peers) (kept_for_buses(lane) ? buses : general).push_back(lane);
    const auto place_in = [&](const std::vector<Lane*>& rows) { const auto at = std::find(rows.begin(), rows.end(), input); return at == rows.end() ? -1 : static_cast<int>(at - rows.begin()); };
    // No mark of the arrows is ever found there: they are kept by the array of an exit's lanes, and the filter before this makes new arrays.
    for (const Way_* way : exits) {
        const std::vector<Lane*>& candidates = open_lanes.at(way);
        std::vector<Lane*> own, open;
        for (Lane* lane : candidates) (kept_for_buses(lane) ? own : open).push_back(lane);
        Lane* lane = nullptr;
        if (kept_for_buses(input)) {
            const Input view = !own.empty() && std::fabs(turn_angle(*input, *own[0])) <= 0.6 ? Input{input, place_in(buses), static_cast<int>(buses.size())} : Input{input, input->place, input->count};
            lane = choose_exit_lane(view, !own.empty() ? own : candidates, left_hand, nullptr, only);
        } else {
            if (open.empty()) continue;
            const double turn = turn_angle(*input, *open[0]);
            const bool on_left = kept_for_buses(peers[0]) || kept_for_buses(candidates[0]);
            const int extra = std::fabs(turn) <= 0.6 ? std::max(0, static_cast<int>(open.size()) - static_cast<int>(general.size())) : 0;
            lane = choose_exit_lane({input, place_in(general) + (on_left ? extra : 0), static_cast<int>(general.size()) + extra}, open, left_hand, nullptr, only);
        }
        if (lane) out.push_back(lane);
    }
    return out;
}

std::vector<Lane*> beside_kept_lanes(const Lane* input, const std::vector<Lane*>& peers, const std::vector<Lane*>& candidates, const std::vector<Lane*>& chosen, bool plain) {
    std::vector<Lane*> general, open, out;
    for (Lane* lane : peers) if (!kept_for_buses(lane)) general.push_back(lane);
    for (Lane* lane : candidates) if (!kept_for_buses(lane)) open.push_back(lane);
    const auto had = [&](const Lane* lane) { return std::find(chosen.begin(), chosen.end(), lane) != chosen.end(); };
    const bool on_left = kept_for_buses(peers[0]) || kept_for_buses(candidates[0]);
    const int extra = static_cast<int>(open.size()) - static_cast<int>(general.size());
    if (extra <= 0 || general.empty() || input != (on_left ? general.front() : general.back()) || std::none_of(open.begin(), open.end(), had)) return {};
    if (std::fabs(turn_angle(*input, *open[0])) > 0.6) return {};
    if (!plain && extra > static_cast<int>(peers.size() - general.size()) - static_cast<int>(candidates.size() - open.size())) return {};
    for (std::size_t i = 0; i < static_cast<std::size_t>(extra); ++i) if (Lane* lane = on_left ? open[i] : open[open.size() - static_cast<std::size_t>(extra) + i]; !had(lane)) out.push_back(lane);
    return out;
}

std::vector<Lane*> added_lanes(const Lane* input, const std::vector<Lane*>& candidates, bool left_hand, const std::vector<Lane*>& chosen) {
    const auto had = [&](const Lane* lane) { return std::find(chosen.begin(), chosen.end(), lane) != chosen.end(); };
    const auto at = std::find_if(candidates.begin(), candidates.end(), had);
    if (input->place != (left_hand ? 0 : input->count - 1) || at == candidates.end() || static_cast<int>(candidates.size()) <= input->count) return {};
    const Tags& tags = candidates[0]->road->tags;
    if (!tags.has("lanes") && !tags.has("lanes:forward") && !tags.has("lanes:backward")) return {};
    std::vector<Lane*> out;
    for (auto row = left_hand ? candidates.begin() : at + 1; row != (left_hand ? at : candidates.end()); ++row) {
        if (!had(*row) && std::any_of((*row)->types->begin(), (*row)->types->end(), [&](const std::string& type) { return input->allows(type); })) out.push_back(*row);
    }
    return out;
}

Lane* u_turn_lane(const Input& input, const std::vector<Lane*>& candidates, bool left_hand, const std::vector<std::string>* indications) {
    if (input.place != (left_hand ? input.count - 1 : 0)) return nullptr;
    if (indications && !indications->empty() && std::none_of(indications->begin(), indications->end(), [&](const std::string& turn) {
            return left_hand ? turn == "right" || turn == "sharp_right" : turn == "left" || turn == "sharp_left"; })) return nullptr;
    const Pt end = input.lane->line->back();
    const double angle = heading(*input.lane->line, true);
    Lane* lane = nullptr;
    for (Lane* row : candidates) if (std::any_of(row->types->begin(), row->types->end(), [&](const std::string& type) { return input.lane->allows(type); })) { lane = row; if (!left_hand) break; }
    if (!lane) return nullptr;
    const Pt start = lane->line->front();
    const double side = js::cos(angle) * (start->y - end->y) - js::sin(angle) * (start->x - end->x);
    return (left_hand ? -side : side) > 0 ? lane : nullptr;
}

// ---- site-priority-controls.mjs: whether the bodies on two paths can overlap
constexpr double BODY_L = 4.63, BODY_W = 1.85 + 0.2, BODY_STEP_M = 0.5;
struct Body { double x, y, z, ux, uy; };
struct Swept { std::vector<Body> poses; double x0 = js::INF, y0 = js::INF, x1 = -js::INF, y1 = -js::INF; };

Swept sweep(const Points& path) {
    struct Spot { double x, y, z; };
    const auto beyond = [](Pt end, Pt inner) {
        const double by = BODY_L / 2 / js::hypot(end->x - inner->x, end->y - inner->y);
        return Spot{end->x + (end->x - inner->x) * by, end->y + (end->y - inner->y) * by, end->z};
    };
    std::vector<Spot> line{beyond(path[0], path[1])};
    for (const Pt p : path) line.push_back({p->x, p->y, p->z});
    line.push_back(beyond(path.back(), path[path.size() - 2]));
    Swept out;
    for (std::size_t i = 1; i < line.size(); ++i) {
        const Spot &a = line[i - 1], &b = line[i];
        const double length = js::hypot(b.x - a.x, b.y - a.y);
        if (length == 0 || std::isnan(length)) continue;
        const double n = std::ceil(length / BODY_STEP_M);
        for (double k = 0; k <= n; ++k) out.poses.push_back({a.x + (b.x - a.x) * k / n, a.y + (b.y - a.y) * k / n, a.z + (b.z - a.z) * k / n, (b.x - a.x) / length, (b.y - a.y) / length});
    }
    for (const Body& p : out.poses) { out.x0 = js::min(out.x0, p.x); out.y0 = js::min(out.y0, p.y); out.x1 = js::max(out.x1, p.x); out.y1 = js::max(out.y1, p.y); }
    return out;
}
bool overlap(const Body& a, const Body& b) {
    const double dx = b.x - a.x, dy = b.y - a.y;
    if (dx * dx + dy * dy > js::square(BODY_L) + js::square(BODY_W) || std::fabs(a.z - b.z) >= 2) return false;
    const auto apart = [&](double x, double y) {
        return !(std::fabs(dx * x + dy * y) <= (BODY_L * std::fabs(a.ux * x + a.uy * y) + BODY_W * std::fabs(a.ux * y - a.uy * x)) / 2 +
            (BODY_L * std::fabs(b.ux * x + b.uy * y) + BODY_W * std::fabs(b.ux * y - b.uy * x)) / 2);
    };
    return !apart(a.ux, a.uy) && !apart(-a.uy, a.ux) && !apart(b.ux, b.uy) && !apart(-b.uy, b.ux);
}

class Meetings {
public:
    bool paths_meet(const Movement& a, const Movement& b) { return a.from != b.from && (a.to == b.to || near(a.path, b.path)); }
    bool excludes(const Movement& a, const Movement& b) { return a.from == b.from || paths_meet(a, b); }

private:
    const Swept& bodies(Line path) {
        const auto at = swept_.find(path);
        return at != swept_.end() ? at->second : swept_.emplace(path, sweep(*path)).first->second;
    }
    bool near(Line first, Line second) {
        auto& known = known_[std::min(first, second)];
        const auto at = known.find(std::max(first, second));
        if (at != known.end()) return at->second;
        return known[std::max(first, second)] = meeting(bodies(first), bodies(second));
    }
    static bool meeting(const Swept& first, const Swept& second) {
        const double reach = js::hypot(BODY_L, BODY_W) + 1e-6;
        for (const Body& a : first.poses) {
            if (a.x < second.x0 - reach || a.x > second.x1 + reach || a.y < second.y0 - reach || a.y > second.y1 + reach) continue;
            for (std::size_t i = 0; i < second.poses.size(); ++i) {
                const Body& b = second.poses[i];
                const double off = js::square(b.x - a.x) + js::square(b.y - a.y);
                if (off > reach * reach) i += static_cast<std::size_t>(js::max(0, std::floor((std::sqrt(off) - reach) / (BODY_STEP_M + 1e-9)) - 1));
                else if (overlap(a, b)) return true;
            }
        }
        return false;
    }
    std::unordered_map<Line, Swept> swept_;
    std::unordered_map<Line, std::unordered_map<Line, bool>> known_;
};

const char* turn_of(const Lane& input, const Lane& output) {
    const Pt a = (*input.line)[input.line->size() - 2], b = input.line->back(), c = (*output.line)[0], d = (*output.line)[1];
    const double ux = b->x - a->x, uy = b->y - a->y, vx = d->x - c->x, vy = d->y - c->y, angle = js::atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return std::fabs(angle) <= js::PI / 4 ? "through" : angle > 0 ? "left" : "right";
}
int class_rank(const Lane& lane) {
    if (lane.ring()) return 9;
    std::string_view name = *lane.road->tags.get("highway");
    if (name.size() > 5 && name.substr(name.size() - 5) == "_link") name.remove_suffix(5);
    return name == "motorway" ? 6 : name == "trunk" ? 5 : name == "primary" ? 4 : name == "secondary" ? 3 : name == "tertiary" ? 2 : name == "unclassified" || name == "residential" || name == "road" ? 1 : 0;
}

struct Record { // one junction
    Id node;
    bool uses_signal, intersection;
    std::vector<Lane*> approaches;
    std::vector<Movement*> local;
    OrderedMap<const Segment*, std::vector<Movement*>> arms;
};
std::vector<std::string> names_of(const std::vector<Movement*>& rows) { std::vector<std::string> out; for (const Movement* row : rows) out.push_back(row->id); return out; }
Value movement_names(const std::vector<Movement*>& rows) { return texts(names_of(rows)); }

class Connecting {
public:
    Connecting(Store& store, Topology& topology, const Snapshot& map, const NodeRules& rules, const Diagnose& diagnose, const Settings& settings,
        const std::unordered_map<Id, Id>& crossing_controls, const Clusters& clusters, const Connector& geometry, const ConnectOptions& options)
        : store_(store), topology_(topology), map_(map), rules_(rules), diagnose_(diagnose), settings_(settings), crossings_(crossing_controls), clusters_(clusters),
          geometry_(geometry), options_(options), left_(settings.left_hand) {}

    Network run() {
        for (const auto& [node, approaches] : topology_.incoming.rows()) at_node(node, approaches);
        if (!tight_.empty()) diagnose_("approximation", "junction_path_radius_below_vehicle_minimum", {{"movements", array(tight_)}});
        if (!kinked_.empty()) diagnose_("approximation", "junction_path_not_tangent", {{"movements", array(kinked_)}});
        signs();
        ring();
        out_.yields = std::move(merge_yields_);
        out_.yields.insert(out_.yields.end(), ring_yields_.begin(), ring_yields_.end());
        for (const auto& row : sign_yields_) if (!ringed_.count(row.movement->node)) out_.yields.push_back(row.value);
        yields_ = std::move(merging_all_);
        yields_.insert(yields_.end(), ring_rows_.begin(), ring_rows_.end());
        for (const auto& row : sign_yields_) if (!ringed_.count(row.movement->node)) yields_.push_back(row);
        for (const auto& row : controlled_.rows()) control(row.second);
        // two lanes that end in one lane
        for (std::size_t i = 0; i < yields_.size(); ++i) for (const Movement* over : yields_[i].over) {
            Movement *movement = const_cast<Movement*>(yields_[i].movement), *other = const_cast<Movement*>(over);
            if (movement->from == other->from || movement->to != other->to) continue;
            declare(movement, {other->id});
            declare(other, {movement->id});
        }
        if (options_.lane_drop_turns) mark_lane_drops();
        for (Movement* movement : out_order_) out_.movements.push_back(std::move(*movement));
        return std::move(out_);
    }

private:
    static void declare(Movement* movement, const std::vector<std::string>& more) {
        std::vector<std::string> all = movement->conflicts ? *movement->conflicts : std::vector<std::string>{};
        all.insert(all.end(), more.begin(), more.end());
        const OrderedSet<std::string> unique(all.begin(), all.end());
        movement->conflicts = unique.rows();
    }

    bool goes_on_over(const Movement* a, const Movement* b) const {
        const Lane *lanes[2]{a->from, b->from}, *out = a->to;
        if (lanes[0] == lanes[1] || lanes[0]->way != lanes[1]->way || lanes[0]->direction != lanes[1]->direction) return false;
        if (a->to != b->to) {
            const Lane* exits[2]{a->to, b->to};
            bool stays[2];
            double turns[2];
            for (int i = 0; i < 2; ++i) {
                const auto *name = exits[i]->road->tags.get("name"), *own = lanes[i]->road->tags.get("name");
                stays[i] = exits[i]->way == lanes[i]->way || (name && !name->empty() && own && *name == *own);
                turns[i] = std::fabs(turn_angle(*lanes[i], *exits[i]));
            }
            if (stays[0] != stays[1]) return stays[0];
            return turns[0] <= 0.6 && turns[1] > 0.6;
        }
        const Pt start = out->line->front();
        const auto shift = [&](const Lane* lane) {
            const Pt end = lane->line->back();
            const double angle = heading(*lane->line, true);
            return std::fabs(js::cos(angle) * (start->y - end->y) - js::sin(angle) * (start->x - end->x));
        };
        return shift(lanes[0]) < shift(lanes[1]) - 1e-9 && std::fabs(turn_angle(*lanes[0], *out)) <= std::fabs(turn_angle(*lanes[1], *out)) + 1e-9;
    }

    void merge_yields(const std::vector<Movement*>& group, const std::function<bool(const Movement&, const Movement&)>& meet) {
        std::vector<Movement*> ordered = group;
        std::stable_sort(ordered.begin(), ordered.end(), [&](const Movement* a, const Movement* b) { return left_ ? a->from->place > b->from->place : a->from->place < b->from->place; });
        for (std::size_t index = 0; index < ordered.size(); ++index) {
            Movement* movement = ordered[index];
            std::vector<const Movement*> inside;
            std::vector<std::string> names;
            for (std::size_t at = 0; at < ordered.size(); ++at) {
                const Movement* other = ordered[at];
                if (other == movement || !meet(*movement, *other) || !(goes_on_over(other, movement) || (at < index && !goes_on_over(movement, other)))) continue;
                inside.push_back(other);
                names.push_back(other->id);
            }
            for (std::size_t at = 0; at < index; ++at) {
                const Movement* other = ordered[at];
                const Lane *a = movement->from, *b = other->from;
                if (a != b && a->way == b->way && a->direction == b->direction && meet(*movement, *other) && other->to == movement->to && !goes_on_over(other, movement) && !goes_on_over(movement, other)) {
                    diagnose_("approximation", "lane_merge_straight_on_unclear", {{"node_id", store_.id(movement->node)}, {"movement_ids", texts({other->id, movement->id})}});
                }
            }
            if (inside.empty()) continue;
            const Value rule = object({{"id", text("yield:" + movement->id)}, {"movement_id", text(movement->id)}, {"priority_movement_ids", texts(names)}, {"min_gap_s", number(2)}, {"priority_lookahead_m", number(20)}});
            (after_ ? out_.yields : merge_yields_).push_back(rule);
            const Yield row{"yield:" + movement->id, movement, inside, rule};
            (after_ ? yields_ : merging_all_).push_back(row);
            merging_.push_back(row);
        }
    }

    Value stop_line_for(const Lane* lane) {
        const std::string id = "stop:" + lane->id;
        if (stop_ids_.insert(id).second) {
            const Pt end = lane->line->back();
            const double angle = heading(*lane->line, true), dx = -js::sin(angle) * lane->width / 2, dy = js::cos(angle) * lane->width / 2;
            const auto spot = [&](double x, double y) { return array({number(x), number(y), number(end->z)}); };
            out_.stop_lines.push_back(object({{"id", text(id)}, {"lane_id", text(lane->id)}, {"line_m", array({spot(end->x - dx, end->y - dy), spot(end->x + dx, end->y + dy)})}}));
            out_.stopped.push_back(lane);
        }
        return text(id);
    }
    Value stop_lines_of(const std::vector<Movement*>& rows) {
        std::vector<Value> ids;
        std::unordered_set<const Lane*> had;
        for (const Movement* movement : rows) if (had.insert(movement->from).second) ids.push_back(stop_line_for(movement->from));
        return array(std::move(ids));
    }

    void at_node(Id node, const std::vector<Lane*>& approaches) {
        const auto* exits = topology_.outgoing.find(node);
        if (!exits) return;
        const MapNode* mapped = map_.node(node);
        const Tags* tag = mapped ? &mapped->tags : nullptr;
        const Junction* merged = clusters_.at(node);
        const auto& arms = *topology_.arms_at(node);
        const bool uses_signal = merged || (tag && tag->is("highway", "traffic_signals")), sign = priority_sign(tag), crossed = crossings_.count(node) != 0;
        const auto signalled = merged ? std::nullopt : directed_signal(node, arms, map_);
        const bool intersection = arms.size() > 2 || uses_signal;
        const bool freeway_node = intersection && !uses_signal && !sign && !crossed && std::all_of(arms.begin(), arms.end(), [](const Segment* arm) { return freeway(arm->road); });
        const bool junction = !freeway_node && (intersection || sign);
        Record record{node, uses_signal, intersection, approaches, {}, {}};
        std::unordered_map<std::string, std::optional<TurnLanes>> turns;
        for (Lane* input : approaches) {
            const Segment* segment = input->segment;
            OrderedMap<const Segment*, Way_> targets;
            std::optional<OrderedMap<std::string, Exit>> reachable;
            if (merged) reachable = reachable_exits(const_cast<Segment*>(segment), input->direction, *merged, clusters_, rules_);
            std::vector<NodeRule> rules;
            if (!merged) if (const auto at = rules_.find(node); at != rules_.end()) for (const NodeRule& rule : at->second) if (rule.from == input->way) rules.push_back(rule);
            for (Lane* exit : *exits) {
                if (exit->segment == segment || (reachable && !reachable->has(exit->segment_id + ":" + name_of(exit->direction)))) continue;
                Way_& way = targets[exit->segment];
                way.segment = const_cast<Segment*>(exit->segment);
                way.lanes.push_back(exit);
            }
            const Road* road = segment->road;
            const Id end_of_way = input->direction == FORWARD ? road->way->nodes.back() : road->way->nodes.front();
            const std::string approach = segment->key + ":" + name_of(input->direction);
            if (junction && (merged ? merged->nodes.has(end_of_way) : end_of_way == node) && !turns.count(approach)) turns.emplace(approach, osm_turn_lanes(road, *input, diagnose_));
            const auto found = turns.find(approach);
            const TurnLanes* tags = found != turns.end() && found->second ? &*found->second : nullptr;
            const std::vector<std::string>* indications = tags ? &tags->lists[static_cast<std::size_t>(input->place)] : nullptr;
            if (tags) {
                input->turn = object({{"way_id", number(static_cast<double>(input->way))}, {"key", text(tags->key)}, {"indications", tags->values[static_cast<std::size_t>(input->place)]}});
                input->turn_marks = *indications;
            }
            std::vector<const Way_*> by_exit;
            for (const auto& row : targets.rows()) by_exit.push_back(&row.second);
            const double approach_heading = tags ? segment_heading(segment, input->direction, true) : 0;
            const std::function<double(const Way_*)> angle_to = [&](const Way_* way) { return wrap_angle(segment_heading(way->segment, way->lanes[0]->direction, false) - approach_heading); };
            const Fields detail{{"way_id", number(static_cast<double>(input->way))}, {"node_id", store_.id(node)}, {"lane_id", text(input->id)}};
            std::optional<Marks> marked;
            if (indications && !indications->empty()) marked = marked_targets(tags->lists, static_cast<std::size_t>(input->place), by_exit, angle_to, diagnose_, detail);
            const auto allowed = [&](const Lane* lane) { return std::none_of(rules.begin(), rules.end(), [&](const NodeRule& rule) { return rule.only ? rule.to != lane->way : rule.to == lane->way; }); };
            const auto allowed_of = [&](const Way_* way) { std::vector<Lane*> rows; for (Lane* lane : way->lanes) if (allowed(lane)) rows.push_back(lane); return rows; };
            std::vector<const Way_*> u_turns, onward;
            for (const Way_* way : by_exit) (merged && std::fabs(turn_angle(*input, *way->lanes[0])) > 2.5 ? u_turns : onward).push_back(way);
            const bool only = merged && onward.size() == 1;
            std::vector<Lane*> peers, general;
            for (Lane* lane : approaches) if (lane->segment == segment && lane->direction == input->direction) peers.push_back(lane);
            std::stable_sort(peers.begin(), peers.end(), [](const Lane* a, const Lane* b) { return a->place < b->place; });
            for (Lane* lane : peers) if (!kept_for_buses(lane)) general.push_back(lane);
            bool kept = std::any_of(peers.begin(), peers.end(), kept_for_buses);
            for (const Way_* way : onward) kept = kept || std::any_of(way->lanes.begin(), way->lanes.end(), kept_for_buses);
            const bool bus_lane = kept_for_buses(input);
            std::optional<Marks> own = marked;
            std::vector<const Way_*> open;
            std::map<const Way_*, std::vector<Lane*>> open_lanes;
            if (kept) {
                std::vector<const Way_*> lost;
                if (!bus_lane && tags) {
                    Lists arrows;
                    for (const Lane* lane : general) arrows.push_back(tags->lists[static_cast<std::size_t>(lane->place)]);
                    const auto marks = [&](const Lists& lists, std::size_t index) -> std::optional<Marks> {
                        if (lists[index].empty()) return std::nullopt;
                        return marked_targets(lists, index, by_exit, angle_to, [](const char*, const char*, Fields) {}, detail);
                    };
                    own = marks(arrows, static_cast<std::size_t>(std::find(general.begin(), general.end(), input) - general.begin()));
                    if (std::all_of(arrows.begin(), arrows.end(), [](const auto& list) { return !list.empty(); })) for (const Way_* way : onward) {
                        bool from_bus = false, from_general = false;
                        for (std::size_t i = 0; i < peers.size() && !from_bus; ++i) if (kept_for_buses(peers[i])) { const auto row = marks(tags->lists, i); from_bus = row && row->count(way); }
                        for (std::size_t i = 0; i < arrows.size() && from_bus && !from_general; ++i) { const auto row = marks(arrows, i); from_general = row && row->count(way); }
                        if (from_bus && !from_general) lost.push_back(way);
                    }
                    if (!lost.empty()) diagnose_("approximation", "turn_only_from_bus_lane", detail);
                }
                for (const Way_* way : onward) {
                    if (!(only || !own || own->count(way) || std::find(lost.begin(), lost.end(), way) != lost.end())) continue;
                    auto rows = allowed_of(way);
                    if (rows.empty()) continue;
                    open.push_back(way);
                    open_lanes.emplace(way, std::move(rows));
                }
            }
            std::vector<Lane*> outputs;
            if (kept) outputs = kept_exit_lanes(input, peers, open, open_lanes, left_, only);
            else for (const Way_* way : onward) {
                const Mark* mark = nullptr;
                if (marked) { const auto at = marked->find(way); if (at != marked->end()) mark = &at->second; }
                if (!only && marked && !mark) continue;
                const auto candidates = allowed_of(way);
                if (candidates.empty()) continue;
                if (Lane* lane = choose_exit_lane({input, input->place, input->count}, candidates, left_, only ? nullptr : mark, only)) outputs.push_back(lane);
            }
            const bool plain = !merged && !crossed && ((!junction && arms.size() == 2) || (kept && !uses_signal &&
                std::count_if(arms.begin(), arms.end(), [](const Segment* arm) { return std::any_of(arm->road->allowed.begin(), arm->road->allowed.end(), [](Types types) {
                    return std::find(types->begin(), types->end(), "car") != types->end(); }); }) == 2));
            const auto add = [&](const std::vector<Lane*>& more) { outputs.insert(outputs.end(), more.begin(), more.end()); };
            if (kept && !bus_lane) for (const Way_* way : open) add(beside_kept_lanes(input, peers, open_lanes.at(way), outputs, plain));
            else if (!kept && plain) for (const Way_* way : onward) {
                const auto candidates = allowed_of(way);
                if (!candidates.empty()) add(added_lanes(input, candidates, left_, outputs));
            }
            const Input nearest = !kept || bus_lane ? Input{input, input->place, input->count} :
                Input{input, static_cast<int>(std::find(general.begin(), general.end(), input) - general.begin()), static_cast<int>(general.size())};
            for (const Way_* way : u_turns) {
                const Exit* exit = reachable->find(way->segment->key + ":" + name_of(way->lanes[0]->direction));
                if (exit->gentle) if (Lane* lane = u_turn_lane(nearest, way->lanes, left_, indications)) outputs.push_back(lane);
            }
            if (junction && kept && !bus_lane && kept_for_buses(peers.front()) != kept_for_buses(peers.back())) for (const Lane* output : outputs) {
                const double angle = turn_angle(*input, *output);
                if (std::fabs(angle) > 0.6 && (angle > 0) == kept_for_buses(peers[0]) && !(indications && !indications->empty())) {
                    Fields fields = detail;
                    append(fields, {{"to_way_id", number(static_cast<double>(output->way))}});
                    diagnose_("approximation", "turn_across_bus_lane", std::move(fields));
                }
            }
            for (Lane* output : outputs) {
                const Pt a = input->line->back(), b = output->line->front();
                input->successors.push_back(output);
                const double gap = js::hypot(a->x - b->x, a->y - b->y, a->z - b->z);
                if (gap < 0.0001 && !junction) continue;
                if (gap < 0.0001) {
                    input->successors.pop_back();
                    diagnose_("blocking", "degenerate_controlled_movement", {{"way_id", number(static_cast<double>(input->way))}, {"node_id", store_.id(node)}, {"lane_id", text(input->id)}});
                    continue;
                }
                Movement movement{join_id(*input, *output), input, output, nullptr, node, std::nullopt, std::nullopt, {}};
                std::optional<double> kink;
                geometry_(*input, *output, movement.path, movement.radius, kink);
                if (kink) kinked_.push_back(object({{"movement_id", text(movement.id)}, {"heading_step_rad", number(*kink)}}));
                if (movement.radius) {
                    std::vector<Value> classes;
                    for (const auto& [type, minimum] : settings_.class_radius) if (*movement.radius < minimum && input->allows(type) && output->allows(type)) {
                        classes.push_back(object({{"type", text(type)}, {"min_radius_m", number(minimum)}}));
                    }
                    if (!classes.empty()) tight_.push_back(object({{"movement_id", text(movement.id)}, {"radius_m", number(*movement.radius)}, {"classes", array(std::move(classes))}}));
                }
                made_.push_back(std::move(movement));
                if (signalled && input->direction != *signalled) { out_order_.push_back(&made_.back()); continue; }
                record.local.push_back(&made_.back());
                record.arms[segment].push_back(&made_.back());
            }
        }
        out_order_.insert(out_order_.end(), record.local.begin(), record.local.end());
        if (crossed) {
            const Value ids = stop_lines_of(record.local);
            out_.signal_groups.push_back(object({{"id", text("phase:crossing-road:" + std::to_string(crossings_.at(node)))}, {"source_node_id", store_.id(node)},
                {"movement_ids", movement_names(record.local)}, {"stop_line_ids", ids}, {"crossing_role", text("motor")}}));
        }
        if (!junction) {
            OrderedMap<const Lane*, std::vector<Movement*>> receivers;
            for (Movement* movement : record.local) receivers[movement->to].push_back(movement);
            for (const auto& row : receivers.rows()) if (row.second.size() >= 2) merge_yields(row.second, [](const Movement&, const Movement&) { return true; });
        }
        if (junction && !record.local.empty()) controlled_.set(node, std::move(record));
    }

    // ---- compileSiteSignControls()
    static double turn_to(const Movement* movement) { return wrap_angle(heading(*movement->to->line, false) - heading(*movement->from->line, true)); }
    struct Downstream { const Record* record; const Lane* lane; };
    std::optional<Downstream> downstream(const Lane* lane) const {
        std::unordered_set<const Lane*> visited;
        double length = 0;
        while (lane && visited.insert(lane).second) {
            length += road_length(*lane->line);
            if (length > 30) return std::nullopt;
            const Record* record = controlled_.find(lane->end);
            if (record && record->intersection) return Downstream{record, lane};
            if (lane->successors.size() != 1) return std::nullopt;
            lane = lane->successors[0];
        }
        return std::nullopt;
    }
    void signs() {
        OrderedMap<Id, OrderedMap<const Lane*, Value>> minor_by_node;
        const auto stop = [&](const Movement* movement, const Value& source) {
            out_.stop_controls.push_back(object({{"id", text("osm-stop:" + movement->id)}, {"movement_id", text(movement->id)}, {"stop_line_id", stop_line_for(movement->from)},
                {"min_stop_s", number(0)}, {"source_osm_sign", source}}));
        };
        for (const auto& [node, record] : controlled_.rows()) {
            const MapNode* mapped = map_.node(node);
            if (!mapped || !priority_sign(&mapped->tags)) continue;
            const Tags& tags = mapped->tags;
            const std::string kind(*tags.get("highway")), direction_key = kind + ":direction";
            const Value source = object({{"node_id", store_.id(node)}, {"kind", text(kind)}});
            const auto *own = tags.get(direction_key), *general = tags.get("direction"), *direction = own ? own : general;
            const auto unresolved = [&] { diagnose_("approximation", "osm_priority_sign_unresolved", source->fields); };
            if (tags.has("except") || std::any_of(tags.rows().begin(), tags.rows().end(), [](const auto& row) { return row.first.size() >= 12 && row.first.substr(row.first.size() - 12) == ":conditional"; }) ||
                (own && general && *own != *general)) { unresolved(); continue; }
            std::unordered_set<const Lane*> incoming;
            for (const Movement* movement : record.local) incoming.insert(movement->from);
            const bool all = tags.is("stop", "all");
            if (kind == "stop" && all && record.intersection && !record.uses_signal && (!direction || *direction == "both") && incoming.size() >= 2) {
                for (const Movement* movement : record.local) stop(movement, source);
                out_.all_way_stops.push_back(object({{"id", text("osm-all-way-stop:" + store_.id_text(node))}, {"movement_ids", movement_names(record.local)}, {"source_osm_sign", source}}));
                all_way_.insert(node);
                signed_.insert(node);
                continue;
            }
            std::unordered_set<Id> ways;
            bool one_way = true;
            for (const Lane* lane : record.approaches) { ways.insert(lane->way); one_way = one_way && !lane->road->both_ways; }
            if (record.intersection || all || ways.size() != 1 || (!(direction && (*direction == "forward" || *direction == "backward")) && !(!direction && one_way))) { unresolved(); continue; }
            std::vector<const Movement*> held;
            std::unordered_set<const Lane*> held_lanes;
            for (const Movement* movement : record.local) if (!direction || *direction == name_of(movement->from->direction)) { held.push_back(movement); held_lanes.insert(movement->from); }
            if (held.empty() || held_lanes.size() != held.size()) { unresolved(); continue; }
            signed_.insert(node);
            for (const Movement* movement : held) {
                if (kind == "stop") stop(movement, source);
                const auto next = downstream(movement->to);
                if (!next || next->record->uses_signal) { diagnose_("approximation", "osm_priority_junction_unresolved", source->fields); continue; }
                minor_by_node[next->record->node].set(next->lane, source);
            }
        }
        std::vector<std::pair<Id, const Movement*>> priority_movements;
        for (const auto& [node, minor] : minor_by_node.rows()) {
            if (signed_.count(node)) continue;
            const Record& record = *controlled_.find(node);
            std::vector<const Movement*> priority, yielding;
            std::vector<std::string> names;
            for (const Movement* movement : record.local) if (minor.has(movement->from)) yielding.push_back(movement); else { priority.push_back(movement); names.push_back(movement->id); }
            if (priority.empty() || yielding.empty()) { diagnose_("approximation", "osm_priority_junction_unresolved", {{"node_id", store_.id(node)}}); continue; }
            signed_.insert(node);
            for (const Movement* movement : priority) priority_movements.emplace_back(node, movement);
            const Value over = texts(names); // one array for all of them
            for (const Movement* movement : yielding) sign_yields_.push_back({"osm-yield:" + movement->id, movement, priority, object({{"id", text("osm-yield:" + movement->id)}, {"movement_id", text(movement->id)},
                {"priority_movement_ids", over}, {"min_gap_s", number(3)}, {"priority_lookahead_m", number(30)}, {"source_osm_sign", *minor.find(movement->from)}})});
        }
        if (options_.signed_turn_yields) signed_turn_yields(priority_movements);
    }
    void signed_turn_yields(const std::vector<std::pair<Id, const Movement*>>& priority) {
        const auto across = [&](const Movement* movement) { return (left_ ? -1 : 1) * turn_to(movement) > js::PI / 4; };
        const auto in_heading = [](const Movement* movement) { return heading(*movement->from->line, true); };
        const auto is_short = [](const Lane* lane) { return road_length(*lane->line) < CAR_LENGTH_M; };
        std::unordered_map<Id, std::unordered_set<Id>> near;
        for (const auto& row : priority) near[row.first] = {row.first};
        for (const auto& [node, movement] : priority) {
            const Id end = movement->to->end;
            if (is_short(movement->to) && near.count(end)) { near[node].insert(end); near[end].insert(node); }
        }
        for (const auto& [node, turner] : priority) {
            if (!across(turner)) continue;
            std::vector<const Movement*> oncoming, crossed, list;
            for (const auto& [at, other] : priority) if (near[node].count(at) && !across(other) && std::fabs(wrap_angle(in_heading(other) - in_heading(turner))) >= 150 * js::PI / 180) oncoming.push_back(other);
            for (const Movement* other : oncoming) if (meetings_.paths_meet(*turner, *other)) crossed.push_back(other);
            list = crossed;
            for (const Movement* other : oncoming) if (is_short(other->to) && std::find(crossed.begin(), crossed.end(), other) == crossed.end() &&
                std::any_of(crossed.begin(), crossed.end(), [&](const Movement* next) { return next->from == other->to; })) list.push_back(other);
            if (list.empty()) continue;
            std::vector<std::string> names;
            for (const Movement* other : list) names.push_back(other->id);
            sign_yields_.push_back({"osm-turn-yield:" + turner->id, turner, list, object({{"id", text("osm-turn-yield:" + turner->id)}, {"movement_id", text(turner->id)},
                {"priority_movement_ids", texts(names)}, {"min_gap_s", number(3)}, {"priority_lookahead_m", number(30)}})});
        }
    }

    // ---- compileSiteRoundaboutControls()
    void ring() {
        std::unordered_set<const Movement*> signed_movements;
        for (const Yield& row : sign_yields_) signed_movements.insert(row.movement);
        for (const auto& [node, record] : controlled_.rows()) {
            if (record.uses_signal || all_way_.count(node)) continue;
            const auto& local = record.local;
            OrderedSet<const Lane*> connected;
            std::vector<Movement*> circulating, entering;
            for (Movement* row : local) {
                if (row->from->ring()) connected.add(row->from);
                if (row->to->ring()) connected.add(row->to);
                if (row->to->ring()) (row->from->ring() ? circulating : entering).push_back(row);
            }
            if (!connected.size()) continue;
            Movement* priority = circulating.empty() ? nullptr : circulating[0];
            if (std::any_of(local.begin(), local.end(), [&](const Movement* row) { return row->from->ring() && signed_movements.count(row); })) continue;
            if (entering.empty() && circulating.size() == 1 && std::all_of(local.begin(), local.end(), [&](const Movement* row) { return row->from == priority->from; })) { ringed_.insert(node); continue; }
            const bool single = circulating.size() == 1 && std::all_of(connected.rows().begin(), connected.rows().end(), [](const Lane* lane) { return lane->count == 1; }) &&
                std::all_of(local.begin(), local.end(), [](const Movement* row) { return row->from->ring() || row->to->ring(); });
            const bool narrowing = circulating.size() == 2 && !entering.empty() && local.size() == circulating.size() + entering.size() &&
                std::all_of(circulating.begin(), circulating.end(), [&](const Movement* row) { const Lane *lane = row->from, *first = priority->from;
                    return lane->count == 2 && lane->segment == first->segment && lane->direction == first->direction; }) && circulating[0]->from != circulating[1]->from && priority->to->count == 1;
            const auto elsewhere = [&](const Movement* row) { return row->to != priority->to; };
            if ((!single && !narrowing) || std::any_of(circulating.begin(), circulating.end(), elsewhere) || std::any_of(entering.begin(), entering.end(), elsewhere)) {
                diagnose_("approximation", "osm_roundabout_entry_unresolved", {{"node_id", store_.id(node)}});
                continue;
            }
            ringed_.insert(node);
            const auto& conflicts = narrowing ? local : entering;
            if (conflicts.size() > 1) for (Movement* row : conflicts) {
                std::vector<std::string> names;
                for (const Movement* other : conflicts) if (other != row) names.push_back(other->id);
                row->conflicts = std::move(names);
            }
            const auto add = [&](const Movement* row, std::vector<const Movement*> over, Value value) { ring_yields_.push_back(value); ring_rows_.push_back({"", row, std::move(over), value}); };
            if (narrowing && options_.ring_drop_outer) {
                const Points& line = *circulating[0]->from->line;
                const Pt p = line[line.size() - 2], q = line.back(), end = circulating[1]->from->line->back();
                const bool second_is_left = (q->x - p->x) * (end->y - q->y) - (q->y - p->y) * (end->x - q->x) > 0;
                const bool swapped = second_is_left == !left_;
                const Movement *inner = circulating[swapped ? 1 : 0], *outer = circulating[swapped ? 0 : 1];
                add(outer, {inner}, object({{"id", text("osm-ring-drop-yield:" + outer->id)}, {"movement_id", text(outer->id)}, {"priority_movement_ids", texts({inner->id})}, {"min_gap_s", number(3)},
                    {"priority_lookahead_m", number(24)}, {"source_osm_ring_drop", object({{"node_id", store_.id(node)}})}}));
            }
            for (const Movement* row : entering) {
                add(row, {circulating.begin(), circulating.end()}, object({{"id", text("osm-roundabout-yield:" + row->id)}, {"movement_id", text(row->id)}, {"priority_movement_ids", movement_names(circulating)},
                    {"min_gap_s", number(3)}, {"priority_lookahead_m", number(24)}, {"priority_lookahead_mode", single ? text("roundabout") : nullptr},
                    {"source_osm_roundabout", object({{"node_id", store_.id(node)}, {"circulating_way_id", number(static_cast<double>(priority->from->way))}})}}));
            }
        }
    }

    // ---- compileSitePriorityControls()
    struct Unsignalled { Value basis_rule, country, assumed, junction; };
    std::optional<Unsignalled> priority_controls(const Record& record) {
        if (record.arms.size() < 2) return std::nullopt;
        std::size_t conflicts = 0;
        for (Movement* movement : record.local) {
            std::vector<std::string> names;
            for (const Movement* other : record.local) if (meetings_.paths_meet(*movement, *other)) names.push_back(other->id);
            conflicts += names.size();
            if (!names.empty()) movement->conflicts = std::move(names);
        }
        if (!conflicts) return std::nullopt;
        std::vector<Value> approaches, movements;
        std::vector<int> ranks;
        for (const auto& row : record.arms.rows()) {
            OrderedSet<std::string> lanes;
            int rank = 0;
            for (const Movement* movement : row.second) { lanes.add(movement->from->id); rank = std::max(rank, class_rank(*movement->from)); }
            ranks.push_back(rank);
            approaches.push_back(object({{"lane_ids", texts(lanes.rows())}, {"road_rank", number(rank)}}));
        }
        const bool ring = std::find(ranks.begin(), ranks.end(), 9) != ranks.end(), classed = std::any_of(ranks.begin(), ranks.end(), [&](int rank) { return rank != ranks[0]; });
        const std::string rule = ring ? "give_way_by_class" : settings_.priority_law ? *settings_.priority_law : classed ? settings_.priority_by_class : "give_way_by_class";
        for (const Movement* movement : record.local) movements.push_back(object({{"movement_id", text(movement->id)}, {"turn", text(turn_of(*movement->from, *movement->to))}}));
        return Unsignalled{text(rule), text(settings_.country ? *settings_.country : "unknown"), settings_.country ? nullptr : boolean(true),
            object({{"id", text("priority:" + store_.id_text(record.node))}, {"rule", text(rule)}, {"source_node_id", store_.id(record.node)}, {"min_gap_s", number(3)}, {"priority_lookahead_m", number(30)},
                {"take_turns", boolean(true)}, {"approaches", array(std::move(approaches))}, {"movements", array(std::move(movements))}})};
    }

    void exclude(const Record& record) {
        for (Movement* movement : record.local) {
            std::vector<std::string> names;
            for (const Movement* other : record.local) if (other != movement && meetings_.excludes(*movement, *other)) names.push_back(other->id);
            movement->conflicts = std::move(names);
        }
    }

    void control(const Record& record) {
        after_ = true;
        const Id node = record.node;
        if (ringed_.count(node)) return;
        if (signed_.count(node)) {
            if (!options_.bare && record.intersection) exclude(record);
            return;
        }
        if (!record.uses_signal && !crossings_.count(node)) {
            if (options_.bare) return;
            std::optional<Unsignalled> made;
            if (record.intersection) made = priority_controls(record);
            diagnose_("approximation", "junction_priority_unverified", made ? Fields{{"node_id", store_.id(node)}, {"rule", made->basis_rule}, {"country", made->country}, {"assumed", made->assumed}} : Fields{{"node_id", store_.id(node)}});
            if (made) out_.unsignalized.push_back(made->junction);
            if (record.intersection) for (const auto& row : record.arms.rows()) {
                const auto& group = row.second;
                merge_yields(group, [&](const Movement& a, const Movement& b) { return meetings_.paths_meet(a, b); });
                for (Movement* movement : group) {
                    std::vector<std::string> meeting;
                    for (const Movement* other : group) if (meetings_.paths_meet(*movement, *other)) meeting.push_back(other->id);
                    if (!meeting.empty()) declare(movement, meeting);
                }
            }
            return;
        }
        if (record.uses_signal) {
            Fields fields{{"node_id", store_.id(node)}};
            if (const Junction* merged = clusters_.at(node)) {
                std::vector<Id> nodes = merged->nodes.rows();
                std::stable_sort(nodes.begin(), nodes.end());
                fields.emplace_back("merged_node_ids", ids(nodes));
            }
            diagnose_("approximation", "traffic_signals_without_timing", std::move(fields));
        } else diagnose_("approximation", "junction_priority_unverified", {{"node_id", store_.id(node)}});
        for (const auto& [segment, group] : record.arms.rows()) {
            const Value stops = stop_lines_of(group);
            out_.signal_groups.push_back(object({{"id", text("phase:" + store_.id_text(node) + ":" + segment->key)}, {"source_node_id", store_.id(node)}, {"movement_ids", movement_names(group)}, {"stop_line_ids", stops}}));
        }
        if (!options_.bare) exclude(record);
    }

    void mark_lane_drops() {
        std::unordered_map<const Lane*, std::vector<const Movement*>> exits;
        for (const Movement* row : out_order_) exits[row->from].push_back(row);
        const auto goes_only_into = [&](const Lane* lane, const Lane* out) {
            return std::all_of(exits[lane].begin(), exits[lane].end(), [&](const Movement* row) { return row->to == out || std::fabs(turn_angle(*lane, *row->to)) > 0.6; });
        };
        const auto turns = [](const Lane* lane) {
            return lane->turn && std::any_of(lane->turn_marks.begin(), lane->turn_marks.end(), [](const std::string& turn) { return turn == "left" || turn == "right" || turn == "sharp_left" || turn == "sharp_right"; });
        };
        for (const Yield& rule : merging_) {
            if (rule.over.size() != 1) continue;
            const Movement *mine = rule.movement, *over = rule.over[0];
            const Lane *from = mine->from, *other = over->from, *out = mine->to;
            if (from == other || out != over->to || from->way != other->way || from->direction != other->direction) continue;
            bool skip = false;
            for (const Lane* lane : {from, other}) skip = skip || turns(lane) || std::fabs(turn_angle(*lane, *out)) > 0.6 || !goes_only_into(lane, out);
            if (skip) continue;
            if (settings_.lane_drop_country) set(rule.value, "lane_drop_turns", boolean(true));
            else diagnose_("approximation", "lane_drop_turns_not_applied", {{"node_id", store_.id(mine->node)}, {"movement_id", text(mine->id)}, {"country", settings_.country ? text(*settings_.country) : null()}});
        }
    }

    Store& store_;
    Topology& topology_;
    const Snapshot& map_;
    const NodeRules& rules_;
    const Diagnose& diagnose_;
    const Settings& settings_;
    const std::unordered_map<Id, Id>& crossings_;
    const Clusters& clusters_;
    const Connector& geometry_;
    const ConnectOptions options_;
    const bool left_;
    Meetings meetings_;
    Network out_;
    std::deque<Movement> made_;
    std::vector<Movement*> out_order_;
    std::unordered_set<std::string> stop_ids_;
    std::vector<Value> tight_, kinked_, merge_yields_, ring_yields_;
    std::vector<Yield> merging_, merging_all_, ring_rows_, sign_yields_, yields_;
    OrderedMap<Id, Record> controlled_;
    std::unordered_set<Id> signed_, all_way_, ringed_;
    bool after_ = false;
};

} // namespace

Network connect(Store& store, Topology& topology, const Snapshot& map, const NodeRules& rules, const Diagnose& diagnose, const Settings& settings,
    const std::unordered_map<Id, Id>& crossing_controls, const Clusters& clusters, const Connector& geometry, const ConnectOptions& options) {
    return Connecting(store, topology, map, rules, diagnose, settings, crossing_controls, clusters, geometry, options).run();
}

// ---- site-single-lane.mjs
namespace {

struct Portal { Lane *entry, *exit; const Segment* segment; };
bool facing(Pt a, Pt b, Pt c, Pt d) {
    const double dx = b->x - a->x, dy = b->y - a->y, ux = d->x - c->x, uy = d->y - c->y;
    return dx * ux + dy * uy >= 0.90 * js::hypot(dx, dy) * js::hypot(ux, uy);
}
bool accessible(const Lane* input, const Lane* output, Types allowed) {
    bool car = false;
    for (const std::string& type : *input->types) {
        if (!output->allows(type)) continue;
        car = car || type == "car";
        if (std::find(allowed->begin(), allowed->end(), type) == allowed->end()) return false;
    }
    return car;
}
bool filled(const Tags& tags, std::string_view key) { const auto* value = tags.get(key); return value && !value->empty(); }

} // namespace

std::vector<Value> connect_shared_roads(Store& store, const std::vector<Road*>& shared, const Snapshot& map, const std::unordered_map<Id, Pt>& projected,
    const Extent& bound, Topology& topology, Network& network, const std::unordered_map<Id, const Heights*>& profiles, const Diagnose& diagnose) {
    std::vector<Value> sections;
    if (shared.empty()) return sections;
    std::unordered_map<Id, OrderedSet<Id>> incidence;
    for (const Road* road : shared) for (const Id id : road->way->nodes) incidence[id];
    for (const Way& way : map.ways) for (const Id id : way.nodes) if (const auto at = incidence.find(id); at != incidence.end()) at->second.add(way.id);
    std::unordered_set<Id> restricted_ways, restricted_nodes;
    for (const Relation& relation : map.relations) for (const Member& member : relation.members) {
        if (member.type == "way") restricted_ways.insert(member.ref);
        if (member.type == "node") restricted_nodes.insert(member.ref);
    }
    const auto portal = [&](Id id, Id way) -> std::optional<Portal> {
        const auto &connected = incidence.at(id);
        const auto *approaches = topology.incoming.find(id), *exits = topology.outgoing.find(id);
        const auto* arms = topology.arms_at(id);
        if (connected.size() != 2 || !approaches || approaches->size() != 1 || !exits || exits->size() != 1 || !arms || arms->size() != 1) return std::nullopt;
        Lane *entry = (*approaches)[0], *exit = (*exits)[0];
        const Road* road = entry->road;
        if (entry->segment != exit->segment || !connected.has(road->way->id) || !connected.has(way) || road->kind == "tunnel" || road->layer != 0 || filled(road->tags, "junction") ||
            !entry->successors.empty() || js::min(road_length(*entry->line), road_length(*exit->line)) < 38) return std::nullopt;
        return Portal{entry, exit, entry->segment};
    };
    // the section, or what keeps it from being one
    const auto connect_one = [&](const Road* road, Value& made) -> const char* {
        const Way* way = road->way;
        const Tags& tags = road->tags;
        const auto& nodes = way->nodes;
        const Id first = nodes.front(), last = nodes.back();
        const double width = width_of(tags, false).value_or(0);
        if (width < 2.65 || width > 4.2) return "unresolved_width";
        if (road->kind == "tunnel" || filled(tags, "junction") || filled(tags, "lanes:both_ways") || std::any_of(tags.rows().begin(), tags.rows().end(), [](const auto& row) {
                if (row.first.find("conditional") != std::string_view::npos) return true;
                for (const std::string_view start : {"turn:", "change:", "traffic_sign", "priority", "maxspeed:", "maxweight", "maxwidth", "maxheight"}) if (row.first.substr(0, start.size()) == start) return true;
                return false; })) return "unresolved_controls";
        const auto controlled = [&](Id id) {
            const Tags& at = map.node(id)->tags;
            const auto* highway = at.get("highway");
            return (highway && (*highway == "traffic_signals" || *highway == "stop" || *highway == "give_way" || *highway == "passing_place" || *highway == "crossing")) || filled(at, "railway") ||
                filled(at, "barrier") || filled(at, "traffic_sign") || filled(at, "crossing") || filled(at, "traffic_signals:direction");
        };
        if (restricted_ways.count(way->id) || std::any_of(nodes.begin(), nodes.end(), [&](Id id) { return restricted_nodes.count(id) || controlled(id); })) return "unresolved_controls";
        if (OrderedSet<Id>(nodes.begin(), nodes.end()).size() != nodes.size() || std::any_of(nodes.begin() + 1, nodes.end() - 1, [&](Id id) { return incidence.at(id).size() > 1; })) return "branch_or_repeated_node";
        Points points;
        for (const Id id : nodes) points.push_back(projected.at(id));
        if (std::any_of(points.begin(), points.end(), [&](Pt p) { return !in_extent(p, bound); })) return "cropped_section";
        const auto a = portal(first, way->id), b = portal(last, way->id);
        if (!a || !b || a->segment == b->segment || restricted_ways.count(a->entry->way) || restricted_ways.count(b->entry->way)) return "unsupported_portal";
        if (!accessible(a->entry, b->exit, road->allowed[0]) || !accessible(b->entry, a->exit, road->allowed[1])) return "incompatible_access";
        const Points from_in = trim_road(store, *a->entry->line, 0, 10), from_out = trim_road(store, *a->exit->line, 10, 0);
        const Points to_in = trim_road(store, *b->entry->line, 0, 10), to_out = trim_road(store, *b->exit->line, 10, 0);
        const std::size_t n = points.size();
        if (!facing(from_in[from_in.size() - 2], from_in.back(), points[0], points[1]) || !facing(points[n - 2], points[n - 1], to_out[0], to_out[1])) return "sharp_portal";
        const double length = road_length(points);
        bool steps = length < 3 || length > 180, bends = false;
        for (std::size_t i = 1; i < n; ++i) { steps = steps || road_length({points[i - 1], points[i]}) < 0.02; bends = bends || !facing(points[i - 1], points[i], points[0], points[n - 1]); }
        if (steps) return "unsupported_length";
        if (bends) return "unsupported_alignment";
        const auto same_level = [](Pt p, Pt q) { return std::fabs(p->z - q->z) <= 0.05; };
        const double start_z = a->entry->line->back()->z, end_z = b->entry->line->back()->z;
        if (!same_level(a->entry->line->back(), a->exit->line->front()) || !same_level(b->entry->line->back(), b->exit->line->front())) return "grade_seam";
        const auto found = profiles.find(way->id);
        const Heights* profile = found == profiles.end() ? nullptr : found->second;
        const auto height = [&](Id id) { return profile->heights.at(id); };
        if (profile && (std::fabs(height(first) - start_z) > 0.05 || std::fabs(height(last) - end_z) > 0.05)) return "grade_seam";
        double station = 0;
        Points path;
        for (std::size_t i = 0; i < n; ++i) {
            if (i > 0) station += road_length({points[i - 1], points[i]});
            path.push_back(store.point(points[i]->x, points[i]->y, i == 0 ? start_z : i == n - 1 ? end_z : profile ? height(nodes[i]) : start_z + (end_z - start_z) * station / length));
        }
        for (std::size_t i = 1; i < n; ++i) if (std::fabs(path[i]->z - path[i - 1]->z) > 0.20 * road_length({path[i - 1], path[i]})) return "unsupported_grade";
        const auto joined = [&](Points before, const Points& after) { before.insert(before.end(), after.begin(), after.end()); return store.line(std::move(before)); };
        a->entry->line = joined(from_in, {path[0]});
        a->exit->line = joined({path[0]}, from_out);
        b->entry->line = joined(to_in, {path[n - 1]});
        b->exit->line = joined({path[n - 1]}, to_out);
        const std::string id = "osm-shared:" + std::to_string(way->id);
        std::vector<std::string> names;
        const auto move = [&](Lane* input, Lane* output, Points along, const char* direction) {
            input->successors.push_back(output);
            const std::string name = id + ":" + direction;
            names.push_back(name);
            network.movements.push_back({name, input, output, store.line(std::move(along)), 0, std::nullopt, std::nullopt, {{"width_m", number(width)}, {"road_class", text(road->kind)},
                {"speed_limit_mps", number(js::min(road->speed.value_or(6), 8))}, {"source_osm_way_id", number(static_cast<double>(way->id))}, {"vertical_profile_source_ids", profile ? given(profile->sources) : nullptr}}});
        };
        move(a->entry, b->exit, path, "forward");
        move(b->entry, a->exit, reversed(path), "backward");
        made = object({{"id", text(id)}, {"movement_ids", texts(names)}, {"control_source", text("uncontrolled")}, {"approach_distance_m", number(25)}, {"yield_setback_m", number(14)},
            {"exit_clearance_m", number(12)}, {"clearance_ticks", number(2)}});
        return nullptr;
    };
    for (const Road* road : shared) {
        Value made;
        const Value way = number(static_cast<double>(road->way->id));
        if (const char* cause = connect_one(road, made)) {
            diagnose("approximation", "shared_single_lane_omitted", {{"way_id", way}, {"cause", text(cause)}});
            if (road->alternating) diagnose("blocking", "variable_oneway", {{"way_id", way}});
        } else {
            sections.push_back(made);
            diagnose("approximation", "shared_single_lane_controls_unverified", {{"way_id", way}, {"section_id", made->fields[0].second}});
        }
    }
    return sections;
}

} // namespace junction::map::site
