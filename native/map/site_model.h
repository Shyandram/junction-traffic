// What the importer of a mapped place (research/site-osm.mjs, importSiteOsm) works on, for its C++ (site_*.cpp). Function for function as
// there and in its order; the reasons are told there, here only what differs. Points and lines are made once and never changed, and are known by
// their address, as an array is in JavaScript: which parts of the result are one object is a part of the result.
#pragma once

#include <array>
#include <cstdint>
#include <deque>
#include <functional>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

#include "js_math.h"

namespace junction::map::site {

// The input holds something this does not take; JavaScript then does the whole import, and says what is wrong with it if anything is.
struct Unsupported : std::runtime_error { using std::runtime_error::runtime_error; };
inline void require(bool condition, const char* what) { if (!condition) throw Unsupported(what); }

struct P { double x, y, z; };
using Pt = const P*;
using Points = std::vector<Pt>;
using Line = const Points*;
using Id = std::int64_t; // an OSM id; 0: none; below 0: the made-up node of a cut road end, by Store::ends

// Map and Set in the order things were put in.
template <typename K, typename V, typename Hash = std::hash<K>>
class OrderedMap {
public:
    using Row = std::pair<K, V>;
    V* find(const K& key) { const auto at = at_.find(key); return at == at_.end() ? nullptr : &rows_[at->second].second; }
    const V* find(const K& key) const { const auto at = at_.find(key); return at == at_.end() ? nullptr : &rows_[at->second].second; }
    bool has(const K& key) const { return at_.count(key) != 0; }
    V& operator[](const K& key) {
        const auto [at, made] = at_.emplace(key, rows_.size());
        if (made) rows_.emplace_back(key, V{});
        return rows_[at->second].second;
    }
    void set(const K& key, V value) { (*this)[key] = std::move(value); }
    const std::deque<Row>& rows() const { return rows_; }
    std::deque<Row>& rows() { return rows_; }
    std::size_t size() const { return rows_.size(); }

private:
    std::deque<Row> rows_;
    std::unordered_map<K, std::size_t, Hash> at_;
};
template <typename K>
class OrderedSet {
public:
    OrderedSet() = default;
    template <typename It> OrderedSet(It from, It to) { for (; from != to; ++from) add(*from); }
    bool add(const K& key) { if (!had_.insert(key).second) return false; rows_.push_back(key); return true; }
    bool has(const K& key) const { return had_.count(key) != 0; }
    const std::vector<K>& rows() const { return rows_; }
    std::size_t size() const { return rows_.size(); }

private:
    std::vector<K> rows_;
    std::unordered_set<K> had_;
};

// ---- the result, as a tree whose parts may be shared
struct Node;
using Value = std::shared_ptr<Node>; // empty: undefined
struct Node {
    enum class Kind { Null, Boolean, Number, String, Array, Object, Line, Point, Given };
    Kind kind = Kind::Null;
    bool boolean = false;
    double number = 0; // Given: which of the things the caller passed
    std::string string;
    std::vector<Value> items;
    std::vector<std::pair<std::string, Value>> fields;
    const void* data = nullptr;
};
Value null();
Value boolean(bool value);
Value number(double value);
Value text(std::string value);
Value array(std::vector<Value> items = {});
Value given(int index);
Value line(Line value);
Value texts(const std::vector<std::string>& rows);
Value ids(const std::vector<Id>& rows);
using Fields = std::vector<std::pair<std::string, Value>>;
Value object(Fields fields = {});          // fields without a value are left out
void set(const Value& object, const char* key, Value value); // a key that is there keeps its place
void append(Fields& to, const Fields& more);

// The tree as numbers and one JSON array of the texts in it; unpack() in research/map-core.mjs reads it.
struct Wire { std::vector<double> numbers; std::string texts; };
Wire write(const Value& root);

// ---- the snapshot
class Tags {
public:
    void set(std::string_view key, std::string_view value); // both must outlive this
    const std::string_view* get(std::string_view key) const;
    bool is(std::string_view key, std::string_view value) const { const auto* found = get(key); return found && *found == value; }
    bool has(std::string_view key) const { return get(key) != nullptr; }
    const std::vector<std::pair<std::string_view, std::string_view>>& rows() const { return rows_; }

private:
    std::vector<std::pair<std::string_view, std::string_view>> rows_;
};
struct MapNode { Id id; double lat, lon; std::optional<double> elevation; Tags tags; bool tagged = false; };
struct Way { Id id; std::vector<Id> nodes; bool has_nodes = false; Tags tags; };
struct Member { std::string_view type, role; Id ref; };
struct Relation { Id id; Tags tags; std::vector<Member> members; bool has_members = false; };
struct Bounds { double minlat, minlon, maxlat, maxlon; };
struct Snapshot {
    std::shared_ptr<void> held; // the parsed text, which the tags point into
    std::deque<MapNode> nodes;  // in the order of the file
    std::deque<Way> ways;
    std::deque<Relation> relations;
    std::unordered_map<Id, const MapNode*> node_at;
    std::unordered_map<Id, const Way*> way_at;
    std::vector<const Way*> sorted;          // the ways by id
    std::vector<const Relation*> relations_sorted;
    std::optional<Bounds> bounds;
    const MapNode* node(Id id) const { const auto at = node_at.find(id); return at == node_at.end() ? nullptr : at->second; }
    const Way* way(Id id) const { const auto at = way_at.find(id); return at == way_at.end() ? nullptr : at->second; }
};
// strict: as the road snapshot is checked (snapshotObjects); else as mappedCrossings reads the walking one.
Snapshot read_snapshot(std::string_view json, bool strict);

// ---- what the caller asks for (research/map-core.mjs packImport)
struct Profile { Id way; std::vector<std::pair<Id, double>> anchors; int sources; }; // sources: which of the given things
struct Clock { int month, weekday; double minute; }; // where the clock starts, in local time
struct Settings {
    double lat, lon, elevation;
    std::optional<double> half_size;
    std::optional<Bounds> bounds;
    bool left_hand = false, walking = false, infer_lanes = false, tunnels = false, signed_turn_yields = false, lane_drop_turns = false,
        ring_drop_outer = false;
    std::optional<std::string> country;
    double crossing_half = 0, stop_gap_min = 0, stop_gap = 0;
    bool stop_at_give_way = false, lane_drop_country = false;
    std::optional<std::string> priority_law;
    std::string priority_by_class;
    std::optional<Clock> clock;
    std::vector<Profile> profiles;
    std::vector<std::pair<std::string, double>> class_radius; // CLASS_MIN_RADIUS_M
};
Settings read_settings(std::string_view json);

// ---- roads and lanes
using Types = const std::vector<std::string>*;
enum Direction { FORWARD, BACKWARD };
inline constexpr Direction DIRECTIONS[]{FORWARD, BACKWARD};
inline const char* name_of(Direction direction) { return direction == FORWARD ? "forward" : "backward"; }

struct Road {
    const Way* way;
    Tags tags;
    std::string kind; // roadClass
    double layer;
    std::array<Types, 2> allowed{};
    std::array<std::optional<std::vector<Types>>, 2> kept;
    std::array<int, 2> lanes{}; // forward, backward
    bool both_ways, shared_single, alternating;
    std::optional<double> speed;
};
struct Heights { std::unordered_map<Id, double> heights; int sources; };
struct Segment {
    std::string key;
    const Road* road;
    Line points;
    const Heights* profile;
    Id first, last;
    std::optional<OrderedSet<Id>> covers;
    Line mapped = nullptr;
    Id node(bool at_last) const { return at_last ? last : first; }
};
struct Lane {
    int index;
    std::string id;
    Line line;
    Types types;
    std::vector<Lane*> successors;
    double width;
    const Segment* segment;
    std::string segment_id;
    const Road* road;
    Id way;
    Direction direction;
    int place, count; // source_lane_index, source_lane_count
    Id start, end;
    Value turn;       // source_osm_turn
    std::vector<std::string> turn_marks;
    bool turn_marked = false;
    std::optional<double> limit;
    bool allows(std::string_view type) const { for (const auto& own : *types) if (own == type) return true; return false; }
    bool ring() const { return road->tags.is("junction", "roundabout"); }
    bool round() const { return ring() || road->tags.is("junction", "circular"); } // source_junction is there
};

struct Extent { std::array<double, 2> min, max; };
struct Crossing { // of mappedCrossings
    Id id;
    const Way* way = nullptr; // absent for a crossing mapped as a node of the road
    Line line, wide = nullptr;
    Id road_way = 0;          // wayId, of a crossing of that road only
    std::vector<Id> shared;
    int kind;                 // 0 none, 1 marked, 2 signals
    bool stops;
    Line reach() const { return wide ? wide : line; }
};

struct Diagnostic { const char* level; const char* code; Fields detail; };
using Diagnose = std::function<void(const char* level, const char* code, Fields detail)>;

struct TurnRule { Id id, node = 0, from = 0, to = 0; bool only; std::vector<Id> ways; Fields scope; bool always; };
struct NodeRule { Id from, to; bool only; };
using NodeRules = std::unordered_map<Id, std::vector<NodeRule>>;
struct Restrictions { NodeRules by_node; std::vector<TurnRule> qualified, via; };

struct Piece { Segment* segment; Direction direction; };
struct Stub { Id stop, centre; std::vector<Piece> pieces; };
struct Junction { Id id; OrderedSet<Id> nodes; OrderedMap<Id, Stub> stops; std::vector<Segment*> pieces; };
struct Clusters {
    std::unordered_map<Id, Id> junction_of;
    std::unordered_set<const Segment*> inside;
    OrderedMap<Id, Junction> junctions;
    OrderedMap<Id, std::vector<Segment*>> arms;
    const Junction* at(Id id) const { return junctions.find(id); }
    const Junction* of(Id node) const { const auto found = junction_of.find(node); return found == junction_of.end() ? nullptr : at(found->second); }
};
struct Exit { Segment* segment; Direction direction; bool gentle; };
struct Across { Segment* segment; Direction direction; std::vector<Exit> exits; };

struct Topology {
    std::deque<Lane> lanes;
    OrderedMap<Id, std::vector<Lane*>> incoming, outgoing;
    OrderedMap<Id, std::vector<Segment*>> arms;
    std::vector<Value> tunnels;
    const std::vector<Segment*>* arms_at(Id id) const { return arms.find(id); }
};

struct Movement {
    std::string id;
    Lane *from, *to;
    Line path;
    Id node;
    std::optional<double> radius;
    std::optional<std::vector<std::string>> conflicts;
    Fields shared; // of a single-lane section: what stands in place of the last three
};
struct Yield { std::string id; const Movement* movement; std::vector<const Movement*> over; Value value; };
struct Network {
    std::deque<Movement> movements;
    std::vector<Value> stop_lines, signal_groups, yields, stop_controls, all_way_stops, unsignalized;
    std::vector<const Lane*> stopped; // whose stop lines those are
};

// Everything one import makes, kept until it is over.
struct Store {
    std::deque<P> points;
    std::deque<Points> lines;
    std::deque<std::vector<std::string>> types;
    std::deque<Road> roads;
    std::deque<Heights> heights;
    std::deque<Segment> segments;
    std::vector<std::string> ends;
    Pt point(double x, double y, double z) { points.push_back({x, y, z}); return &points.back(); }
    Line line(Points value) { lines.push_back(std::move(value)); return &lines.back(); }
    Types list(std::vector<std::string> value) { types.push_back(std::move(value)); return &types.back(); }
    Id end(std::string name) { ends.push_back(std::move(name)); return -static_cast<Id>(ends.size()); }
    Value id(Id value) const { return value < 0 ? text(ends[static_cast<std::size_t>(-value - 1)]) : number(static_cast<double>(value)); }
    std::string id_text(Id value) const { return value < 0 ? ends[static_cast<std::size_t>(-value - 1)] : std::to_string(value); }
};

inline double apart(Pt a, Pt b) { return js::hypot(b->x - a->x, b->y - a->y); }
inline double chord(Pt a, Pt b) { return js::atan2(b->y - a->y, b->x - a->x); }
inline double wrap_angle(double angle) { return js::atan2(js::sin(angle), js::cos(angle)); }
inline double heading(const Points& points, bool end) { return end ? chord(points[points.size() - 2], points.back()) : chord(points[0], points[1]); }
inline double truthy(double value, double other) { return value != 0 && !std::isnan(value) ? value : other; } // value || other
inline Points reversed(const Points& points) { return {points.rbegin(), points.rend()}; }
std::string join_id(const Lane& from, const Lane& to);

inline constexpr double LANE_WIDTH_M = 3.25, CROSSING_REACH_M = 25, ENTRY_LANE_M = 6, STOP_LINE_MAX_M = 30 * 0.3048;
inline constexpr double CAR_LENGTH_M = 4.63, CAR_WIDTH_M = 1.78;

// ---- site_text.cpp: text rules of the tags
bool public_access(std::string_view value);      // ACCESS_ALLOWED
bool drive_road(const Tags& tags);               // DRIVE_ROADS.has(tags.highway)
bool priority_sign(const Tags* tags);            // isOsmPrioritySign
std::vector<std::string_view> split(std::string_view text, char by);
std::string_view trim(std::string_view text);
double parse_float(std::string_view text);
std::optional<int> lane_count(const Tags& tags, std::string_view key); // a clean count of 1 to 12
std::optional<double> width_of(const Tags& tags, bool for_lanes);
struct CalendarRow { int weekdays, from, until; };
struct Conditional { std::string value; std::vector<CalendarRow> calendar; };
std::optional<Conditional> parse_conditional_turn(std::string_view text);
std::optional<Conditional> parse_conditional_on(std::string_view text, const Clock& clock);
bool active_at(const Clock& clock, const std::vector<CalendarRow>& calendar);
std::vector<std::string> conditional_values(std::string_view text); // matchAll(/(?:^|;)\s*([a-z_]+)\s*@/g)
std::optional<std::string> first_condition(std::string_view text);  // /^\s*([a-z_]+)\s*@/

// ---- site_geometry.cpp
bool in_extent(Pt point, const Extent& bound);
struct Vertex { Id id; Pt point; };
std::vector<std::vector<Vertex>> clip_road(Store& store, const std::vector<Vertex>& vertices, const Extent& bound);
double road_length(const Points& points);
struct Smoothed { Line points; std::vector<double> tight; };
Smoothed smooth_bends(Store& store, const Points& points, double least, double aside);
Points trim_road(Store& store, const Points& points, double start, double end);
Line offset_road(Store& store, Line points, double offset, bool keep_vertices = false);
Line cut_end(Store& store, Line path, double metres);
void align_forks(Store& store, const std::vector<Segment*>& segments, const Snapshot& map);

struct RoadHeights {
    struct Structure { double z = 0, grade = 0; bool short_of = false; const char* level = nullptr; };
    std::unordered_map<Id, double> heights;
    std::unordered_map<Id, Structure> structures;
    std::unordered_set<Id> approaches;
    std::function<std::vector<std::array<double, 2>>(Id, Id)> between;
};
RoadHeights road_heights(const std::vector<const Way*>& roads, const std::vector<const Way*>& others, const std::function<Pt(Id)>& point,
    const std::unordered_set<Id>& controls, const std::unordered_map<Id, double>& fixed, const std::vector<const Way*>& paths);

// ---- site_crossings.cpp
struct Mapped { std::deque<Crossing> mapped; std::unordered_set<const Crossing*> ringed; };
struct Walk { // the reading of the walking snapshot beside the road one
    const Snapshot &roads, &walk;
    std::function<Pt(const MapNode&)> project;
    std::unordered_map<Id, std::vector<const Road*>> roads_at;
    std::vector<Id> order; // of roads_at
    const MapNode* known(Id id) const { const auto* own = roads.node(id); return own ? own : walk.node(id); }
    const std::string_view* tag(Id id, std::string_view key) const;
};
Walk read_walk(const Snapshot& roads, const Snapshot& walk, const std::vector<Road*>& driven, std::function<Pt(const MapNode&)> project);
Mapped mapped_crossings(Store& store, const Walk& walk, const std::vector<Road*>& driven, const Extent& bound);
struct Walkers { std::unordered_set<Id> split; std::unordered_map<Id, Id> controls; }; // controls: node -> the crossing's way
Walkers prepare_walkers(const Walk& walk, const Mapped& mapped, const Extent& bound, const Diagnose& diagnose);
struct Kerbs { double right, left; };
std::vector<double> crossing_stations(const Points& line, const Points& across, const Kerbs* kerbs = nullptr);
struct EndRule { double min, normal; bool path = false, join = false; };
struct ShortEnd { std::string segment; Direction direction; bool tail; double by; };
int cut_crossing_ends(Store& store, std::deque<Lane>& lanes, const std::vector<const Crossing*>& crossings,
    const std::function<std::optional<EndRule>(const Lane&, bool tail)>& rule, const std::function<bool(const Lane&, Id way)>& covers,
    std::vector<ShortEnd>& short_ends, std::unordered_set<const Lane*>& governed);
bool join_short_pieces(Store& store, std::vector<Segment*>& segments, const std::function<bool(const Segment*)>& is_short, const std::function<bool(Id)>& free,
    const std::function<bool(const Segment*)>& held, const std::function<void(Segment* gone, Segment* kept, Id node, Id far)>& replaced);
bool slide_cut(Store& store, const OrderedMap<Id, std::vector<Segment*>>& arms, Segment* piece, Id node, double by, const std::function<bool(Id)>& passable);
Value pedestrian_network(Store& store, const Snapshot& map, const std::unordered_set<Id>& road_nodes, const std::function<Pt(Id)>& project,
    const Extent& bound, const Topology& topology, const Network& network, const Diagnose& diagnose, const Diagnose& later);

// ---- site_clusters.cpp
std::optional<Direction> directed_signal(Id id, const std::vector<Segment*>& arms, const Snapshot& map);
struct ClusterOptions {
    std::unordered_set<Id> held;
    std::vector<std::vector<Id>> via;
    std::function<double(const Segment*, Id)> crossing_from;
    double room;
};
Clusters signal_clusters(const std::vector<Segment*>& segments, const Snapshot& map, const ClusterOptions& options, const Diagnose& diagnose);
OrderedMap<std::string, Exit> reachable_exits(Segment* segment, Direction direction, const Junction& junction, const Clusters& clusters, const NodeRules& rules);
std::vector<Across> rule_across(const TurnRule& rule, const Junction& junction, const Clusters& clusters, const NodeRules& rules);
Restrictions restrictions_for(const Snapshot& map, const std::unordered_set<Id>& nodes, const std::unordered_set<Id>& ways, const Diagnose& diagnose);
std::optional<Value> via_restriction(const TurnRule& rule, const Snapshot& map, const std::deque<Lane>& lanes, const std::unordered_set<Id>& within,
    const Clusters& clusters); // nothing: null; an empty Value: false

// ---- site_connect.cpp
using Connector = std::function<void(const Lane& from, const Lane& to, Line& path, std::optional<double>& radius, std::optional<double>& kink)>;
struct ConnectOptions { bool signed_turn_yields = false, lane_drop_turns = false, ring_drop_outer = false, bare = false; };
Network connect(Store& store, Topology& topology, const Snapshot& map, const NodeRules& rules, const Diagnose& diagnose, const Settings& settings,
    const std::unordered_map<Id, Id>& crossing_controls, const Clusters& clusters, const Connector& geometry, const ConnectOptions& options);
std::vector<Value> connect_shared_roads(Store& store, const std::vector<Road*>& shared, const Snapshot& map, const std::unordered_map<Id, Pt>& projected,
    const Extent& bound, Topology& topology, Network& network, const std::unordered_map<Id, const Heights*>& profiles, const Diagnose& diagnose);

// ---- site_changes.cpp
std::vector<Value> lane_changes(const Topology& topology, const Network& network, const std::vector<Road*>& roads, const std::vector<Value>& route_restrictions, const Diagnose& diagnose);

// ---- site_import.cpp
Wire import_site(std::string_view source, std::string_view walk, std::string_view settings);

} // namespace junction::map::site
