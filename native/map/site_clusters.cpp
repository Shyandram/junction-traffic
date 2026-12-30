// Several OSM nodes that are one junction (research/site-signal-clusters.mjs), and the turn rules of the map: restrictionsFor() of
// site-osm.mjs and site-via-restrictions.mjs.
#include <algorithm>
#include <cmath>

#include "js_text.h"
#include "site_model.h"

namespace junction::map::site {
namespace {

constexpr double STUB_MAX_M = 40, LINK_MAX_M = 30, SHARP_RAD = 2.5;

double turn_between(double from, double to) { return wrap_angle(to - from); }
double travel_heading(const Segment* segment, Direction direction, bool end) { // headingOf(travelPoints())
    const Points& p = *segment->points;
    const std::size_t n = p.size();
    if (direction == FORWARD) return end ? chord(p[n - 2], p[n - 1]) : chord(p[0], p[1]);
    return end ? chord(p[1], p[0]) : chord(p[n - 1], p[n - 2]);
}
std::string_view tag_or(const Tags& tags, std::string_view key) { const auto* value = tags.get(key); return value ? *value : std::string_view{}; }
bool same_road(const Road* a, const Road* b) {
    const auto name_a = tag_or(a->tags, "name"), name_b = tag_or(b->tags, "name"), ref_a = tag_or(a->tags, "ref"), ref_b = tag_or(b->tags, "ref");
    if (!name_a.empty() || !ref_a.empty() || !name_b.empty() || !ref_b.empty()) return (!name_a.empty() && name_a == name_b) || (!ref_a.empty() && ref_a == ref_b);
    return tag_or(a->tags, "highway") == tag_or(b->tags, "highway");
}
bool signal(const Snapshot& map, Id id) { const auto* node = map.node(id); return node && node->tags.is("highway", "traffic_signals"); }
// 0 null, else 1 + direction
int signal_direction(const MapNode* node, const Road* road) {
    if (!node || !node->tags.is("highway", "traffic_signals")) return 0;
    const auto* tag = node->tags.get("traffic_signals:direction");
    if (tag && *tag == "forward") return road->lanes[0] > 0 ? 1 : 0;
    if (tag && *tag == "backward") return road->lanes[1] > 0 ? 2 : 0;
    if (tag && *tag != "both") return 0;
    return !tag && !road->both_ways ? (road->lanes[0] ? 1 : 2) : 0;
}
bool travels(const Segment* segment, Direction direction) { return segment->road->lanes[direction] > 0 && !segment->road->allowed[direction]->empty(); }
Id end_node(const Segment* segment, Direction direction) { return direction == FORWARD ? segment->last : segment->first; }
Id start_node(const Segment* segment, Direction direction) { return direction == FORWARD ? segment->first : segment->last; }

} // namespace

std::optional<Direction> directed_signal(Id id, const std::vector<Segment*>& arms, const Snapshot& map) {
    if (arms.size() != 2) return std::nullopt;
    const Segment *a = arms[0], *b = arms[1];
    if (!((a->last == id && b->first == id) || (a->first == id && b->last == id))) return std::nullopt;
    const int direction = signal_direction(map.node(id), a->road);
    if (!direction || direction != signal_direction(map.node(id), b->road)) return std::nullopt;
    return static_cast<Direction>(direction - 1);
}

Clusters signal_clusters(const std::vector<Segment*>& segments, const Snapshot& map, const ClusterOptions& options, const Diagnose& diagnose) {
    Clusters out;
    auto& arms = out.arms;
    for (Segment* segment : segments) { arms[segment->first].push_back(segment); arms[segment->last].push_back(segment); }
    const auto flat = [](const Segment* segment) { return segment->road->kind == "road" && segment->road->layer == 0; };
    const auto at_centre = [&](Id id) { return signal(map, id) && !map.node(id)->tags.has("traffic_signals:direction") && arms.find(id)->size() >= 3; };
    const auto before = [&](Id id, const std::vector<Segment*>& pair) -> std::optional<Direction> {
        if (!signal(map, id) || map.node(id)->tags.has("traffic_signals:direction") || pair.size() != 2) return std::nullopt;
        std::vector<const Segment*> near;
        for (const Segment* segment : pair) if (at_centre(segment->first == id ? segment->last : segment->first) && road_length(*segment->points) <= LINK_MAX_M) near.push_back(segment);
        if (near.size() != 1) return std::nullopt;
        return near[0]->first == id ? FORWARD : BACKWARD;
    };
    std::vector<Stub> stubs;
    for (const auto& [id, pair] : arms.rows()) {
        auto direction = directed_signal(id, pair, map);
        if (!direction) direction = before(id, pair);
        if (!direction) continue;
        Stub stub{id, id, {}};
        double length = 0;
        const Segment* from = nullptr;
        do {
            Segment* segment = nullptr;
            for (Segment* arm : *arms.find(stub.centre)) if (from ? arm != from : start_node(arm, *direction) == id) { segment = arm; break; }
            const Direction way = segment && segment->first == stub.centre ? FORWARD : BACKWARD;
            if (!segment || !travels(segment, way) || !flat(segment) || (stub.centre != id && signal(map, stub.centre))) { length = js::INF; break; }
            stub.pieces.push_back({segment, way});
            length += road_length(*segment->points);
            stub.centre = end_node(segment, way);
            from = segment;
        } while (arms.find(stub.centre)->size() == 2 && stub.centre != id && length <= STUB_MAX_M);
        if (length > STUB_MAX_M || stub.centre == id || arms.find(stub.centre)->size() < 3) continue;
        stubs.push_back(std::move(stub));
    }
    OrderedMap<Id, std::vector<const Stub*>> served;
    for (const Stub& stub : stubs) served[stub.centre].push_back(&stub);
    const auto plain = [&](Id id) {
        const auto* node = map.node(id);
        return arms.find(id)->size() >= 3 && !(node && (node->tags.is("highway", "traffic_signals") || node->tags.is("highway", "stop") || node->tags.is("highway", "give_way")));
    };
    std::unordered_set<const Segment*> between;
    std::vector<const Segment*> between_rows;
    for (const Segment* segment : segments) {
        if (segment->first == segment->last || !flat(segment) || road_length(*segment->points) > LINK_MAX_M) continue;
        for (const auto& [centre, other] : {std::pair<Id, Id>{segment->first, segment->last}, {segment->last, segment->first}}) {
            if (at_centre(centre) && (at_centre(other) || (plain(other) && options.crossing_from(segment, other) < options.room))) {
                between.insert(segment);
                between_rows.push_back(segment);
                break;
            }
        }
    }
    for (const Segment* segment : between_rows) for (const Id id : {segment->first, segment->last}) served[id];
    std::unordered_map<Id, Id> parent;
    for (const auto& row : served.rows()) parent[row.first] = row.first;
    const auto root = [&](Id id) { while (parent.at(id) != id) id = parent.at(id); return id; };
    struct Carriageway { const Road* road; double heading; };
    const auto one_way = [&](Id id) {
        std::vector<Carriageway> rows;
        for (const Segment* segment : *arms.find(id)) {
            if (segment->road->both_ways) continue;
            const Direction direction = segment->road->lanes[0] ? FORWARD : BACKWARD;
            rows.push_back({segment->road, travel_heading(segment, direction, end_node(segment, direction) == id)});
        }
        return rows;
    };
    std::vector<Segment*> links;
    for (Segment* segment : segments) {
        const Id first = segment->first, last = segment->last;
        if (first == last || !served.has(first) || !served.has(last) || !flat(segment) || road_length(*segment->points) > LINK_MAX_M) continue;
        if (!between.count(segment)) {
            const auto a = one_way(first), b = one_way(last);
            if (std::none_of(a.begin(), a.end(), [&](const Carriageway& p) { return std::any_of(b.begin(), b.end(), [&](const Carriageway& q) {
                    return js::cos(p.heading - q.heading) < -0.82 && same_road(p.road, q.road); }); })) continue;
        }
        links.push_back(segment);
        const Id a = root(first), b = root(last);
        parent[std::max(a, b)] = std::min(a, b);
    }
    OrderedMap<Id, std::vector<Id>> groups;
    for (const auto& row : served.rows()) groups[root(row.first)].push_back(row.first);
    for (const auto& [id, centres] : groups.rows()) {
        std::vector<const Stub*> own;
        for (const Id centre : centres) { const auto& rows = *served.find(centre); own.insert(own.end(), rows.begin(), rows.end()); }
        const bool tagged = std::any_of(centres.begin(), centres.end(), [&](Id centre) { return signal(map, centre); });
        if (own.size() < 2 && !tagged) continue;
        const std::unordered_set<Id> inner(centres.begin(), centres.end());
        Junction junction;
        junction.id = id;
        for (const Stub* stub : own) for (const Piece& piece : stub->pieces) junction.pieces.push_back(piece.segment);
        for (Segment* segment : links) if (inner.count(segment->first) && inner.count(segment->last)) junction.pieces.push_back(segment);
        for (const Id centre : centres) junction.nodes.add(centre);
        for (const Stub* stub : own) junction.nodes.add(stub->stop);
        for (const Segment* piece : junction.pieces) { junction.nodes.add(piece->first); junction.nodes.add(piece->last); }
        const auto member = [&](Id node) { return junction.nodes.has(node); };
        const bool held = std::any_of(junction.nodes.rows().begin(), junction.nodes.rows().end(), [&](Id node) { return options.held.count(node) != 0; }) ||
            std::any_of(options.via.begin(), options.via.end(), [&](const std::vector<Id>& via) {
                return std::any_of(via.begin(), via.end(), member) && (!own.empty() || !std::all_of(via.begin(), via.end(), [&](Id node) { return member(node) || !arms.has(node); })); });
        if (held) {
            std::vector<Id> sorted = junction.nodes.rows();
            std::stable_sort(sorted.begin(), sorted.end());
            diagnose("approximation", "signal_cluster_not_merged", {{"node_ids", ids(sorted)}});
            continue;
        }
        for (const Id node : junction.nodes.rows()) out.junction_of[node] = id;
        out.inside.insert(junction.pieces.begin(), junction.pieces.end());
        for (const Stub* stub : own) junction.stops.set(stub->stop, *stub);
        out.junctions.set(id, std::move(junction));
    }
    return out;
}

OrderedMap<std::string, Exit> reachable_exits(Segment* segment, Direction direction, const Junction& junction, const Clusters& clusters, const NodeRules& rules) {
    const auto allowed = [&](Id node, Id from, Id to) {
        const auto at = rules.find(node);
        if (at != rules.end()) for (const NodeRule& rule : at->second) if (rule.from == from && (rule.only ? rule.to != to : rule.to == to)) return false;
        return true;
    };
    OrderedMap<std::string, Exit> exits;
    std::unordered_set<std::string> seen;
    const std::function<void(Segment*, Direction, bool)> visit = [&](Segment* from, Direction travel, bool gentle) {
        const Id node = end_node(from, travel);
        if (!seen.insert(from->key + ">" + std::to_string(node) + ">" + (gentle ? "1" : "0")).second) return;
        const double arrival = travel_heading(from, travel, true);
        const auto* arms = clusters.arms.find(node);
        require(arms != nullptr, "a node without arms");
        for (Segment* next : *arms) {
            if (next == from) continue;
            for (const Direction way : DIRECTIONS) {
                if (start_node(next, way) != node || !travels(next, way) || !allowed(node, from->road->way->id, next->road->way->id)) continue;
                const bool still = gentle && std::fabs(turn_between(arrival, travel_heading(next, way, false))) <= SHARP_RAD;
                if (std::find(junction.pieces.begin(), junction.pieces.end(), next) != junction.pieces.end()) visit(next, way, still);
                else {
                    const std::string key = next->key + ":" + name_of(way);
                    const Exit* had = exits.find(key);
                    exits.set(key, {next, way, still || (had && had->gentle)});
                }
            }
        }
    };
    visit(segment, direction, true);
    return exits;
}

std::vector<Across> rule_across(const TurnRule& rule, const Junction& junction, const Clusters& clusters, const NodeRules& rules) {
    NodeRules banned = rules;
    banned[rule.node].push_back({rule.from, rule.to, rule.only});
    OrderedSet<Segment*> approaches;
    for (const Id node : junction.nodes.rows()) if (const auto* arms = clusters.arms.find(node)) for (Segment* segment : *arms) if (!clusters.inside.count(segment)) approaches.add(segment);
    std::vector<Across> out;
    for (Segment* segment : approaches.rows()) for (const Direction direction : DIRECTIONS) {
        if (!junction.nodes.has(end_node(segment, direction)) || !travels(segment, direction)) continue;
        const auto after = reachable_exits(segment, direction, junction, clusters, banned);
        Across row{segment, direction, {}};
        const auto all = reachable_exits(segment, direction, junction, clusters, rules);
        for (const auto& [key, exit] : all.rows()) if (!after.has(key)) row.exits.push_back(exit);
        if (!row.exits.empty()) out.push_back(std::move(row));
    }
    return out;
}

// ---- turn rules
namespace {

const char* vehicle_type(std::string_view mode) { // TURN_VEHICLE_TYPES
    return mode == "motorcar" ? "car" : mode == "motorcycle" ? "motorcycle" : mode == "bus" || mode == "psv" ? "bus" : mode == "bicycle" ? "bicycle" : mode == "hgv" ? "heavy_vehicle" : nullptr;
}
bool turn_restriction(std::string_view value) {
    static const std::unordered_set<std::string_view> known{"no_left_turn", "no_right_turn", "no_straight_on", "no_u_turn", "no_entry", "no_exit",
        "only_left_turn", "only_right_turn", "only_straight_on", "only_u_turn"};
    return known.count(value) != 0;
}
constexpr std::string_view PREFIX = "restriction:", CONDITIONAL = ":conditional";
bool ends_with(std::string_view text, std::string_view end) { return text.size() >= end.size() && text.substr(text.size() - end.size()) == end; }

struct Scope { bool only, always, psv, moped; Fields fields; };
std::optional<Scope> scope_of(const Tags& tags) {
    const bool legacy = tags.has("day_on") || tags.has("day_off") || tags.has("hour_on") || tags.has("hour_off");
    std::vector<std::pair<std::string_view, const std::string_view*>> typed;
    for (const auto& row : tags.rows()) if (row.first.substr(0, PREFIX.size()) == PREFIX) typed.emplace_back(row.first.substr(PREFIX.size()), &row.second);
    const auto *type = tags.get("type"), *restriction = tags.get("restriction");
    if (*type != "restriction") {
        if (!typed.empty()) return std::nullopt;
        typed.emplace_back(type->substr(PREFIX.size()), restriction);
    } else if (!typed.empty() && restriction) return std::nullopt;
    const auto* raw = !typed.empty() ? typed[0].second : restriction;
    const auto conditional_key = [](std::string_view key) { return key == "conditional" || ends_with(key, CONDITIONAL); };
    const bool conditional = std::any_of(typed.begin(), typed.end(), [&](const auto& row) { return conditional_key(row.first); });
    for (const auto& [key, value] : typed) if (conditional_key(key) != conditional || (value && raw ? *value != *raw : value != raw)) return std::nullopt;
    std::vector<std::string_view> scoped;
    bool any = false;
    for (const auto& [key, value] : typed) {
        (void)value;
        if (conditional && key == "conditional") { any = true; continue; }
        scoped.push_back(conditional ? key.substr(0, key.size() - CONDITIONAL.size()) : key);
    }
    if ((any && typed.size() != 1) || std::any_of(scoped.begin(), scoped.end(), [](std::string_view mode) { return !vehicle_type(mode); })) return std::nullopt;
    const auto parsed = conditional && raw ? parse_conditional_turn(*raw) : std::nullopt;
    std::string rule = conditional ? (parsed ? parsed->value : "") : raw ? std::string(*raw) : "";
    if (conditional && !parsed && raw) {
        const auto first = first_condition(*raw);
        const auto values = conditional_values(*raw);
        if (first && !first->empty() && std::all_of(values.begin(), values.end(), [&](const std::string& value) { return value == *first; })) rule = *first;
    }
    if (!turn_restriction(rule)) return std::nullopt;
    std::vector<std::string_view> except;
    if (const auto* listed = tags.get("except")) {
        for (const std::string_view token : split(*listed, ';')) except.push_back(trim(token));
        if (!scoped.empty() || std::any_of(except.begin(), except.end(), [](std::string_view mode) { return mode != "moped" && !vehicle_type(mode); })) return std::nullopt;
    }
    const auto types = [](const std::vector<std::string_view>& modes) {
        std::vector<std::string> out;
        for (const std::string_view mode : modes) if (const std::string type = vehicle_type(mode); std::find(out.begin(), out.end(), type) == out.end()) out.push_back(type);
        std::sort(out.begin(), out.end());
        return texts(out);
    };
    std::vector<std::string_view> modelled;
    for (const std::string_view mode : except) if (vehicle_type(mode)) modelled.push_back(mode);
    const auto has = [](const std::vector<std::string_view>& rows, std::string_view mode) { return std::find(rows.begin(), rows.end(), mode) != rows.end(); };
    Scope out{rule.substr(0, 5) == "only_", legacy || (conditional && !parsed), has(scoped, "psv") || has(except, "psv"), has(except, "moped"), {}};
    if (!scoped.empty()) out.fields.emplace_back("applies_to_types", types(scoped));
    if (!modelled.empty()) out.fields.emplace_back("except_types", types(modelled));
    if (conditional) out.fields.emplace_back("source_condition", text(std::string(*raw)));
    if (parsed && !out.always) {
        std::vector<Value> rows;
        for (const CalendarRow& row : parsed->calendar) rows.push_back(object({{"weekdays", number(row.weekdays)}, {"from_minute", number(row.from)}, {"until_minute", number(row.until)}}));
        out.fields.emplace_back("calendar", array(std::move(rows)));
    }
    return out;
}

} // namespace

Restrictions restrictions_for(const Snapshot& map, const std::unordered_set<Id>& nodes, const std::unordered_set<Id>& ways, const Diagnose& diagnose) {
    Restrictions out;
    for (const Relation* relation : map.relations_sorted) {
        const auto* type = relation->tags.get("type");
        if (!type || (*type != "restriction" && type->substr(0, PREFIX.size()) != PREFIX)) continue;
        std::vector<const Member*> via, from, to;
        for (const Member& member : relation->members) {
            if (member.role == "via") via.push_back(&member);
            if (member.type == "way" && member.role == "from") from.push_back(&member);
            if (member.type == "way" && member.role == "to") to.push_back(&member);
        }
        const auto is_node = [](const Member* member) { return member->type == "node"; };
        const bool at_node = std::any_of(via.begin(), via.end(), [&](const Member* member) { return is_node(member) && nodes.count(member->ref); });
        const bool unknown = std::none_of(via.begin(), via.end(), is_node) &&
            std::any_of(relation->members.begin(), relation->members.end(), [&](const Member& member) { return member.type == "way" && ways.count(member.ref); });
        if (!at_node && !unknown) continue;
        const Value id = number(static_cast<double>(relation->id));
        const auto rule = scope_of(relation->tags);
        if (!rule || from.size() != 1 || to.size() != 1) {
            diagnose("blocking", "turn_restriction_unresolved", {{"relation_id", id}, {"reason", text(!rule ? "unsupported_rule" : "invalid_members")}});
            continue;
        }
        if (rule->psv) diagnose("approximation", "turn_exception_psv_bus_only", {{"relation_id", id}});
        if (rule->moped) diagnose("approximation", "turn_exception_moped_unmodeled", {{"relation_id", id}});
        if (via.size() == 1 && is_node(via[0])) {
            if (rule->always || rule->moped || !rule->fields.empty()) out.qualified.push_back({relation->id, via[0]->ref, from[0]->ref, to[0]->ref, rule->only, {}, rule->fields, rule->always});
            else out.by_node[via[0]->ref].push_back({from[0]->ref, to[0]->ref, rule->only});
        } else if (!via.empty() && std::all_of(via.begin(), via.end(), [](const Member* member) { return member->type == "way"; })) {
            TurnRule row{relation->id, 0, 0, 0, rule->only, {from[0]->ref}, rule->fields, rule->always};
            for (const Member* member : via) row.ways.push_back(member->ref);
            row.ways.push_back(to[0]->ref);
            out.via.push_back(std::move(row));
        } else diagnose("blocking", "turn_restriction_unresolved", {{"relation_id", id}, {"reason", text("invalid_members")}});
    }
    return out;
}

std::optional<Value> via_restriction(const TurnRule& rule, const Snapshot& map, const std::deque<Lane>& lanes, const std::unordered_set<Id>& within, const Clusters& clusters) {
    std::vector<const Way*> chain;
    for (const Id id : rule.ways) chain.push_back(map.way(id));
    if (OrderedSet<Id>(rule.ways.begin(), rule.ways.end()).size() != rule.ways.size() || std::any_of(chain.begin(), chain.end(), [](const Way* way) { return !way || !way->has_nodes; })) return std::nullopt;
    std::vector<Id> joints;
    for (std::size_t i = 1; i < chain.size(); ++i) {
        const std::unordered_set<Id> later(chain[i]->nodes.begin(), chain[i]->nodes.end());
        OrderedSet<Id> shared;
        for (const Id node : chain[i - 1]->nodes) if (later.count(node)) shared.add(node);
        if (shared.size() != 1) return std::nullopt;
        joints.push_back(shared.rows()[0]);
    }
    if (!within.count(joints[0])) return Value{};
    const auto made = [&](std::vector<Value> groups) {
        Fields fields{{"id", text("osm-restriction:" + std::to_string(rule.id))}, {"source_relation_id", number(static_cast<double>(rule.id))}, {"kind", text(rule.only ? "only" : "no")},
            {"lane_groups", array(std::move(groups))}};
        append(fields, rule.scope);
        return object(std::move(fields));
    };
    const auto names = [&](const std::function<bool(const Lane&)>& wanted) {
        std::vector<std::string> rows;
        for (const Lane& lane : lanes) if (wanted(lane)) rows.push_back(lane.id);
        return rows;
    };
    std::unordered_set<Id> inside;
    for (std::size_t i = 1; i + 1 < chain.size(); ++i) for (const Id node : chain[i]->nodes) { const auto at = clusters.junction_of.find(node); inside.insert(at == clusters.junction_of.end() ? 0 : at->second); }
    if (inside.size() == 1 && !inside.count(0)) {
        const Id junction = *inside.begin();
        const auto from = names([&](const Lane& lane) { return lane.way == rule.ways[0] && lane.end == junction; });
        const auto to = names([&](const Lane& lane) { return lane.way == rule.ways.back() && lane.start == junction; });
        if (!from.empty() && !to.empty()) return made({texts(from), texts(to)});
    }
    std::vector<std::vector<std::string>> groups{names([&](const Lane& lane) { return lane.way == rule.ways[0] && lane.end == joints[0]; })};
    for (std::size_t i = 1; i + 1 < chain.size(); ++i) {
        const auto& nodes = chain[i]->nodes;
        const auto place = [&](Id id) { const auto at = std::find(nodes.begin(), nodes.end(), id); return at == nodes.end() ? std::ptrdiff_t(-1) : at - nodes.begin(); };
        const std::ptrdiff_t destination = place(joints[i]), way = destination - place(joints[i - 1]), direction = way > 0 ? 1 : way < 0 ? -1 : 0;
        if (!direction || OrderedSet<Id>(nodes.begin(), nodes.end()).size() != nodes.size()) return std::nullopt;
        for (Id cursor = joints[i - 1]; cursor != joints[i];) {
            const std::ptrdiff_t position = place(cursor);
            std::vector<std::string> found;
            std::unordered_set<Id> ends;
            Id next_end = 0;
            for (const Lane& lane : lanes) {
                if (lane.way != rule.ways[i] || lane.start != cursor) continue;
                const std::ptrdiff_t next = place(lane.end);
                if (!(next >= 0 && (next - position) * direction > 0 && (destination - next) * direction >= 0)) continue;
                if (found.empty()) next_end = lane.end;
                found.push_back(lane.id);
                ends.insert(lane.end);
            }
            if (found.empty() || ends.size() != 1) return std::nullopt;
            groups.push_back(std::move(found));
            cursor = next_end;
        }
    }
    groups.push_back(names([&](const Lane& lane) { return lane.way == rule.ways.back() && lane.start == joints.back(); }));
    std::vector<Value> rows;
    for (const auto& group : groups) {
        if (group.empty()) return std::nullopt;
        rows.push_back(texts(group));
    }
    return made(std::move(rows));
}

} // namespace junction::map::site
