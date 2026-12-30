#include <algorithm>
#include <map>
#include <optional>
#include <set>

#include "js_math.h"
#include "place_open.h"

namespace junction::map::place {

namespace {

constexpr double STEP_HZ = 10;
constexpr double GREEN_TICKS = 180, CLEARANCE_TICKS = 30, WALK_START_TICKS = 70; // site-scenario.mjs
constexpr double MATCH_M = 40;                                                  // site-signal-published.mjs

double ticks(double seconds) { return js::round(seconds * STEP_HZ); }

struct Flat { double x, y; };
double heading_of(Flat from, Flat to) { return js::atan2(to.y - from.y, to.x - from.x); }
double between(double a, double b) { return js::atan2(js::sin(b - a), js::cos(b - a)); }
std::vector<Flat> line_of(const Value& points) {
    std::vector<Flat> out;
    for (const Value& point : points.array) out.push_back({point.array[0].number, point.array[1].number});
    return out;
}

struct Lane {
    Flat first, second, before, last; // the ends of its centre line, two points each
    double speed;                     // NaN: not said
    std::optional<double> yellow_s;
    double width;
};
struct Movement { int from, to; std::vector<Flat> path; };

struct Group {
    const Value* value;
    std::string id, role, node, controller;
    std::vector<int> moves;
    bool arrow() const { return id.size() >= 5 && id.compare(id.size() - 5, 5, ":left") == 0; }
};
using Stage = std::vector<const Group*>;
struct Phase {
    const Group* group;
    double start, end;
    std::optional<double> yellow; // of a vehicle group; a walk group has its clearance
    double red_yellow = 0, walk_clearance = 0;
};
struct Change { double yellow, all_red; };
struct Published { double cycle_s; std::string source; std::vector<Phase> phases; }; // the phases in seconds

class Maker {
public:
    Maker(const Value& stored, const std::vector<double>& flows)
        : in_(stored), flows_(flows), figures_(at(stored, "figures")), timing_(at(stored, "timing")), plan_(at(stored, "plan")), hour_(at(stored, "hour").number) {
        for (const Value& row : at(in_, "lanes").array) {
            const auto line = line_of(at(row, "line"));
            const Value& speed = at(row, "speed");
            const Value* yellow = row.object.find("yellow_s");
            lanes_.push_back({line[0], line[1], line[2], line[3], speed.kind == Value::Kind::Number ? speed.number : js::NOT_A_NUMBER,
                yellow ? std::optional(yellow->number) : std::nullopt, at(row, "width").number});
        }
        for (const Value& row : at(in_, "movements").array) {
            movement_at_[row.array[0].string] = static_cast<int>(movements_.size());
            movements_.push_back({static_cast<int>(row.array[1].number), static_cast<int>(row.array[2].number), line_of(row.array[3])});
        }
    }

    Signals make() {
        decide_stages();
        Signals out;
        out.cycles = cycles();
        out.yield_rules = yield_rules();
        out.signal_groups = Value::new_array();
        for (const Group* group : groups_) out.signal_groups.array.push_back(*group->value);
        out.import_metadata = at(in_, "metadata");
        if (!waits_.array.empty()) out.import_metadata.object.set("left_wait", waits_);
        for (const auto& [key, value] : at(in_, "metadata_after").object.rows()) out.import_metadata.object.set(key, value);
        return out;
    }

private:
    double timing(const char* key) const { return at(timing_, key).number; }
    double figure(const char* key) const { return at(figures_, key).number; }

    const Group* add_group(const Value& value, std::string controller) {
        auto group = std::make_unique<Group>();
        group->value = &value;
        group->id = at(value, "id").string;
        if (const Value* role = value.object.find("crossing_role"); truthy(role)) group->role = role->string;
        group->node = js::stringify(at(value, "source_node_id"));
        group->controller = std::move(controller);
        for (const Value& id : at(value, "movement_ids").array) {
            const auto found = movement_at_.find(id.string);
            if (found == movement_at_.end()) throw Refused("the stored place names an unknown movement " + id.string);
            group->moves.push_back(found->second);
        }
        made_.push_back(std::move(group));
        return made_.back().get();
    }

    // stagesFor: a left turn whose flow asks for it gets an arrow, that is a stage of its own.
    void decide_stages() {
        std::unordered_map<std::string, const Group*> by_id;
        std::vector<const Group*> before;
        const auto& groups = at(in_, "groups").array;
        for (std::size_t i = 0; i < groups.size(); ++i) {
            before.push_back(add_group(groups[i], at(in_, "controllers").array[i].string));
            by_id[before.back()->id] = before.back();
        }
        const auto volume = [&](const Value& ids) {
            double sum = 0;
            for (const Value& id : ids.array) sum += flows_[static_cast<std::size_t>(movement_at_.at(id.string))];
            return sum;
        };
        std::unordered_map<std::string, std::pair<const Group*, const Group*>> split;
        waits_ = Value::new_array();
        for (const Value& row : at(in_, "nodes").array) {
            std::vector<Stage> stages;
            for (const Value& pair : at(row, "pairs").array) {
                Stage through, arrows;
                std::set<std::string> protected_ids;
                for (const Value& side : at(pair, "sides").array) {
                    const Group* group = by_id.at(at(at(side, "group"), "id").string);
                    const Value* arrow = side.object.find("arrow");
                    const Value* limit = side.object.find("limit");
                    const bool always = limit && limit->kind == Value::Kind::Null;
                    if (!arrow || (!always && !(volume(at(side, "lefts")) * volume(at(side, "opposing")) > limit->number))) {
                        through.push_back(group);
                        continue;
                    }
                    const Group* rest = add_group(at(side, "rest"), group->controller);
                    const Group* own = add_group(*arrow, group->controller);
                    through.push_back(rest);
                    arrows.push_back(own);
                    split[group->id] = {rest, own};
                    if (!always) for (const Value& id : at(*arrow, "movement_ids").array) protected_ids.insert(id.string);
                    if (at(plan_, "leftWait").boolean) {
                        Value wait = Value::new_object();
                        wait.object.set("through_stage", rest->id);
                        wait.object.set("left_stage", own->id);
                        wait.object.set("incoming_lane_ids", at(side, "own"));
                        waits_.array.push_back(std::move(wait));
                    }
                }
                stages.push_back(std::move(through));
                if (!arrows.empty()) stages.push_back(std::move(arrows));
                for (const Value& way : at(pair, "yields").array) {
                    const std::string& id = way.array[0].string;
                    if (protected_ids.count(id)) continue;
                    const auto [found, fresh] = yield_at_.try_emplace(id, yields_.size());
                    if (fresh) yields_.push_back({id, {}});
                    yields_[found->second].second.push_back(way.array[1].string);
                }
            }
            for (const Value& group : at(row, "alone").array) stages.push_back({by_id.at(at(group, "id").string)});
            stages_[js::stringify(at(row, "node"))] = std::move(stages);
        }
        for (const Group* group : before) {
            if (const auto found = split.find(group->id); found != split.end()) {
                groups_.push_back(found->second.first);
                groups_.push_back(found->second.second);
            } else groups_.push_back(group);
        }
    }

    Value yield_rules() const {
        const Value& own = at(in_, "yield_rules");
        std::vector<Value> rules;
        std::unordered_map<std::string, std::size_t> where;
        const auto put = [&](const std::string& id, Value rule) {
            const auto [found, fresh] = where.try_emplace(id, rules.size());
            if (fresh) rules.push_back(std::move(rule));
            else rules[found->second] = std::move(rule);
        };
        for (const Value& rule : own.array) put(at(rule, "movement_id").string, rule);
        for (const auto& [id, priorities] : yields_) {
            Value ids = Value::new_array();
            const auto found = where.find(id);
            if (found == where.end()) {
                for (const std::string& priority : priorities) ids.array.push_back(priority);
                Value rule = Value::new_object();
                rule.object.set("id", "yield:" + id);
                rule.object.set("movement_id", id);
                rule.object.set("priority_movement_ids", std::move(ids));
                for (const auto& [key, value] : at(in_, "gap").object.rows()) rule.object.set(key, value);
                put(id, std::move(rule));
                continue;
            }
            std::set<std::string> seen;
            Value& rule = rules[found->second];
            for (const Value& priority : at(rule, "priority_movement_ids").array) if (seen.insert(priority.string).second) ids.array.push_back(priority);
            for (const std::string& priority : priorities) if (seen.insert(priority).second) ids.array.push_back(priority);
            rule.object.set("priority_movement_ids", std::move(ids));
        }
        if (rules.empty()) return own.kind == Value::Kind::Array ? own : Value();
        Value out = Value::new_array();
        out.array = std::move(rules);
        return out;
    }

    double yellow_of(const Group& group) const { // ticks
        double fastest = -js::INF;
        std::optional<double> yellow;
        for (const int move : group.moves) {
            const Lane& lane = lanes_[static_cast<std::size_t>(movements_[static_cast<std::size_t>(move)].from)];
            if (lane.yellow_s && lane.speed > fastest) { fastest = lane.speed; yellow = lane.yellow_s; }
        }
        return ticks(yellow ? *yellow : at(in_, "no_speed_yellow_s").number);
    }
    const Lane& lane_in(int move) const { return lanes_[static_cast<std::size_t>(movements_[static_cast<std::size_t>(move)].from)]; }
    const Lane& lane_of(const Group& group) const { return lane_in(group.moves.at(0)); } // of its first movement
    double turn_of(int move) const {
        const Lane &from = lane_in(move), &to = lanes_[static_cast<std::size_t>(movements_[static_cast<std::size_t>(move)].to)];
        return between(heading_of(from.before, from.last), heading_of(to.first, to.second));
    }

    // publishedJunction
    std::optional<Published> published(const Stage& groups) const {
        struct Approach { const Group* group; double heading; };
        std::vector<Approach> approaches;
        for (const Group* group : groups) approaches.push_back({group, heading_of(lane_of(*group).before, lane_of(*group).last)});
        const auto [x, y] = centre(groups);
        for (const Value& plan : at(in_, "published_plans").array) {
            const Value* row = nullptr;
            for (const Value& entry : at(plan, "hours").array) if (at(entry, "from").number <= hour_) row = &entry;
            if (!row || js::hypot(x - east(plan), y - north(plan, 110750)) > MATCH_M) continue;
            const auto& times = at(*row, "times").array;
            std::vector<double> starts{0};
            for (const Value& time : times) starts.push_back(starts.back() + time.array[0].number + time.array[1].number + time.array[2].number);
            Published out{at(*row, "cycle").number, "published-" + at(plan, "id").string + "-plan-" + js::number_text(at(*row, "plan").number), {}};
            for (const Approach& approach : approaches) {
                int first = -1, last = -1;
                const auto& phases = at(plan, "phases").array;
                for (std::size_t i = 0; i < phases.size(); ++i) {
                    const bool served = std::any_of(phases[i].array.begin(), phases[i].array.end(), [&](const Value& key) {
                        const double compass = key.string == "E" ? 0 : key.string == "N" ? js::PI / 2 : key.string == "W" ? js::PI : -js::PI / 2;
                        return js::abs(js::atan2(js::sin(approach.heading - compass), js::cos(approach.heading - compass))) < js::PI / 4;
                    });
                    if (!served) continue;
                    if (first < 0) first = static_cast<int>(i);
                    last = static_cast<int>(i);
                }
                if (first < 0) break;
                const auto& time = times[static_cast<std::size_t>(last)].array;
                out.phases.push_back({approach.group, starts[static_cast<std::size_t>(first)], starts[static_cast<std::size_t>(last)] + time[0].number, time[1].number});
            }
            if (out.phases.size() == approaches.size()) return out;
        }
        return std::nullopt;
    }
    Flat centre(const Stage& groups) const {
        double x = 0, y = 0;
        for (const Group* group : groups) { x += lane_of(*group).last.x; y += lane_of(*group).last.y; }
        return {x / static_cast<double>(groups.size()), y / static_cast<double>(groups.size())};
    }
    double east(const Value& row) const {
        const Value& origin = at(in_, "origin");
        return (at(row, "lon").number - at(origin, "lon").number) * 111320 * js::cos(at(origin, "lat").number * js::PI / 180);
    }
    double north(const Value& row, double metres) const { return (at(row, "lat").number - at(at(in_, "origin"), "lat").number) * metres; }

    // splitJunction, splitsAt and splitPhases
    std::optional<Published> splits(const std::vector<Stage>& stages, const std::vector<Change>& change) const {
        Stage all;
        for (const Stage& stage : stages) all.insert(all.end(), stage.begin(), stage.end());
        const auto [x, y] = centre(all);
        const Value* plan = nullptr;
        for (const Value& row : at(in_, "published_splits").array) {
            if (js::hypot(x - east(row), y - north(row, 110950)) < MATCH_M) { plan = &row; break; }
        }
        if (!plan) return std::nullopt;
        const auto& hours = at(*plan, "hours").array[static_cast<std::size_t>(std::floor(hour_))].array;
        const double cycle = hours[0].number;
        double whole = 0;
        for (std::size_t i = 1; i < hours.size(); ++i) whole += hours[i].number;
        std::vector<double> starts{0};
        for (std::size_t i = 1; i < hours.size(); ++i) starts.push_back(starts.back() + hours[i].number / whole * cycle);
        const auto& rows = at(*plan, "stages").array;
        Published out{cycle, "published-" + at(*plan, "id").string + "-splits", {}};
        for (std::size_t i = 0; i < stages.size(); ++i) {
            const Lane& line = lane_of(*stages[i][0]);
            const double heading = heading_of(line.before, line.last);
            const bool arrow = std::all_of(stages[i].begin(), stages[i].end(), [](const Group* group) { return group->arrow(); });
            std::size_t found = 0;
            for (; found < rows.size(); ++found) {
                if (truthy(rows[found].object.find("arrow")) == arrow &&
                    js::abs(js::sin(heading - at(rows[found], "axis").number * js::PI / 180)) < js::sin(js::PI / 6)) break;
            }
            if (found == rows.size()) return std::nullopt;
            const bool followed = !arrow && found + 1 < rows.size() && truthy(rows[found + 1].object.find("arrow"));
            for (const Group* group : stages[i]) {
                out.phases.push_back({group, starts.at(arrow ? found - 1 : found), starts.at(found + 1) - change[i].yellow - (followed ? 0 : change[i].all_red), change[i].yellow});
            }
        }
        if (stages.size() != rows.size()) return std::nullopt;
        return out;
    }

    struct Hit { double gap, a, b; };
    static Hit collision_distances(const std::vector<Flat>& a, const std::vector<Flat>& b) {
        struct Sample { double x, y, s; };
        const auto samples = [](const std::vector<Flat>& path) {
            std::vector<Sample> list{{path[0].x, path[0].y, 0}};
            for (std::size_t i = 1; i < path.size(); ++i) {
                const Flat p = path[i], q = path[i - 1];
                const double length = js::hypot(p.x - q.x, p.y - q.y), from = list.back().s, n = std::ceil(length);
                for (double k = 1; k <= n; ++k) list.push_back({q.x + (p.x - q.x) * k / n, q.y + (p.y - q.y) * k / n, from + length * k / n});
            }
            return list;
        };
        const auto other = samples(b);
        std::optional<Hit> best;
        for (const Sample& p : samples(a)) for (const Sample& q : other) {
            const double gap = js::hypot(p.x - q.x, p.y - q.y);
            if (!best || gap < best->gap) best = Hit{gap, p.s, q.s};
        }
        return *best;
    }

    // planJunction
    struct Plan { std::vector<Change> change; std::vector<double> greens; };
    Plan plan_junction(const std::vector<Stage>& stages, bool walk_beside) const {
        const double red_yellow = timing("red_yellow_s"), across = figure("across_rad");
        const auto moves_of = [](const Stage& stage) {
            std::vector<int> out;
            for (const Group* group : stage) out.insert(out.end(), group->moves.begin(), group->moves.end());
            return out;
        };
        Plan out;
        for (std::size_t i = 0; i < stages.size(); ++i) {
            double yellow = -js::INF;
            for (const Group* group : stages[i]) yellow = js::max(yellow, yellow_of(*group) / STEP_HZ);
            if (stages.size() == 1) { out.change.push_back({yellow, 1}); continue; }
            const auto own = moves_of(stages[i]);
            if (at(plan_, "intergreenByDistance").boolean) {
                double x = 0;
                for (const int a : own) for (const int b : moves_of(stages[(i + 1) % stages.size()])) {
                    const Hit hit = collision_distances(movements_[static_cast<std::size_t>(a)].path, movements_[static_cast<std::size_t>(b)].path);
                    if (hit.gap < 2) x = js::max(x, hit.a - hit.b);
                }
                double intergreen = figure("longest_intergreen_s");
                for (const Value& row : at(figures_, "intergreen").array) if (x <= row.array[0].number) { intergreen = row.array[1].number; break; }
                out.change.push_back({yellow, js::max(0, intergreen - yellow - red_yellow)});
                continue;
            }
            std::vector<int> through;
            for (const int move : own) if (js::abs(turn_of(move)) <= across) through.push_back(move);
            double clear = -js::INF;
            for (const int move : through.empty() ? own : through) {
                const auto& path = movements_[static_cast<std::size_t>(move)].path;
                double length = 0;
                for (std::size_t k = 1; k < path.size(); ++k) length += js::hypot(path[k].x - path[k - 1].x, path[k].y - path[k - 1].y);
                const double speed = lane_in(move).speed;
                clear = js::max(clear, (length + at(plan_, "vehicle_m").number) / (std::isnan(speed) ? figure("speed_mps") : speed));
            }
            const double all_red = js::max(1, std::ceil(clear));
            const Value& most = at(plan_, "maxAllRed_s");
            out.change.push_back({yellow, truthy(&most) ? js::min(most.number, all_red) : all_red});
        }
        std::vector<double> share, minimum;
        for (const Stage& stage : stages) {
            double most = -js::INF;
            for (const Group* group : stage) {
                double sum = 0;
                std::set<int> from;
                for (const int move : group->moves) { sum += flows_[static_cast<std::size_t>(move)]; from.insert(movements_[static_cast<std::size_t>(move)].from); }
                most = js::max(most, sum / (static_cast<double>(from.size()) * figure("saturation_pcu_h")));
            }
            share.push_back(most);
        }
        const double least = figure("min_green_s");
        for (std::size_t i = 0; i < stages.size(); ++i) {
            if (std::all_of(stages[i].begin(), stages[i].end(), [](const Group* group) { return group->arrow(); })) { minimum.push_back(least); continue; }
            double crossed = -js::INF;
            for (std::size_t j = 0; j < stages.size(); ++j) if (j != i) for (const Group* group : stages[j]) crossed = js::max(crossed, lane_of(*group).width);
            minimum.push_back(walk_beside && stages.size() > 1 ? js::max(least, figure("walk_s") + crossed / figure("walk_mps")) : least);
        }
        double lost = 0, total = 0;
        for (const Change& row : out.change) lost += js::max(0, row.yellow + row.all_red + red_yellow - 1);
        for (const double value : share) total += value;
        const double longest = figure("max_cycle_s"), webster = total < 1 ? (1.5 * lost + 5) / (1 - total) : longest, cycle = js::min(longest, webster);
        for (std::size_t i = 0; i < stages.size(); ++i) out.greens.push_back(js::max(minimum[i], total > 0 ? (cycle - lost) * share[i] / total - 1 : 0));
        return out;
    }

    // approximateSignalPlans with a demand and without the rules for pedestrians, and approximateSignalCycles
    std::string cycles() const {
        std::vector<std::vector<const Group*>> controllers;
        std::unordered_map<std::string, std::size_t> where;
        for (const Group* group : groups_) {
            const auto [found, fresh] = where.try_emplace(group->controller, controllers.size());
            if (fresh) controllers.emplace_back();
            controllers[found->second].push_back(group);
        }
        const double all_red = ticks(timing("all_red_s")), red_yellow = ticks(timing("red_yellow_s"));
        std::string rows;
        for (const auto& groups : controllers) {
            Stage junction, road, walks;
            for (const Group* group : groups) (group->role.empty() ? junction : group->role == "motor" ? road : walks).push_back(group);
            const auto vehicle = [&](const Group* group, double start, double end) { return Phase{group, start, end, yellow_of(*group), red_yellow, 0}; };
            const auto longest_yellow = [&](const Stage& of) { double most = 0; for (const Group* group : of) most = js::max(most, yellow_of(*group)); return most; };
            const double slot = GREEN_TICKS + js::max(CLEARANCE_TICKS, longest_yellow(junction) + all_red + red_yellow);
            if (junction.empty() && walks.empty()) throw Refused("a signal of the stored place has neither a road nor a walk");
            std::vector<Phase> phases;
            double end = junction.empty() ? 0 : -js::INF;
            std::set<std::string> sources, seen;
            for (const Group* of : junction) {
                if (!seen.insert(of->node).second) continue;
                const std::vector<Stage>& stages = stages_.at(of->node);
                Stage all;
                for (const Stage& stage : stages) all.insert(all.end(), stage.begin(), stage.end());
                const auto from_published = [&](const Published& plan) {
                    sources.insert(plan.source);
                    for (const Phase& row : plan.phases) phases.push_back({row.group, ticks(row.start), ticks(row.end), ticks(*row.yellow), 0, 0});
                    end = js::max(end, ticks(plan.cycle_s));
                };
                if (const auto plan = published(all)) { from_published(*plan); continue; }
                if (stages.size() == 1) {
                    sources.insert("synthetic-sequential-phase-v1");
                    for (const Group* group : stages[0]) phases.push_back(vehicle(group, 0, GREEN_TICKS));
                    end = js::max(end, slot);
                    continue;
                }
                const Plan plan = plan_junction(stages, walks.empty());
                if (const auto found = splits(stages, plan.change)) { from_published(*found); continue; }
                sources.insert("webster-stages-v1");
                double now = 0;
                for (std::size_t i = 0; i < stages.size(); ++i) {
                    const double start = now, until = start + ticks(plan.greens[i]);
                    now = until + ticks(plan.change[i].yellow) + ticks(plan.change[i].all_red) + red_yellow;
                    for (const Group* group : stages[i]) phases.push_back(vehicle(group, start, until));
                }
                end = js::max(end, now);
            }
            double cycle = end;
            std::string source;
            for (const std::string& name : sources) source += (source.empty() ? "" : "+") + name; // plain letters: std::set orders them as .sort()
            if (!walks.empty()) {
                const double motor_end = end + CLEARANCE_TICKS;
                const double walk_start = motor_end + js::max(CLEARANCE_TICKS, longest_yellow(road) + all_red, ticks(timing("walk_intergreen_s")));
                const double walk_end = walk_start + WALK_START_TICKS;
                double clear = -js::INF;
                for (const Group* group : walks) {
                    clear = js::max(clear, js::max(CLEARANCE_TICKS, std::ceil(STEP_HZ * at(at(in_, "walk_lengths"), group->id).number / 1))); // WALK_CLEARANCE_MPS
                }
                const double after = timing("after_walk_s");
                for (const Group* group : road) phases.push_back(vehicle(group, 0, motor_end));
                for (const Group* group : walks) phases.push_back({group, walk_start, walk_end, std::nullopt, 0, clear - ticks(timing("walk_buffer_s"))});
                cycle = walk_end + clear + (ticks(after) + (after != 0 ? red_yellow : 0));
                source = "synthetic-exclusive-pedestrian-phase-v1";
            }
            for (const Phase& row : phases) {
                rows += rows.empty() ? "\n    {\n" : ",\n    {\n";
                rows += "      \"signal_group_id\": " + js::quoted(row.group->id) + ",\n      \"cycle_ticks\": " + text_of(cycle) + ",\n      \"green_from_tick\": " + text_of(row.start) +
                    ",\n      \"green_until_tick\": " + text_of(row.end) + ",\n      \"source\": " + js::quoted(source);
                if (!row.yellow) rows += ",\n      \"walk_clearance_ticks\": " + text_of(row.walk_clearance);
                else rows += ",\n      \"yellow_ticks\": " + text_of(*row.yellow) + (row.red_yellow != 0 ? ",\n      \"red_yellow_ticks\": " + text_of(row.red_yellow) : "");
                rows += "\n    }";
            }
        }
        return std::string("{\n  \"format\": \"red-green-cycle-v") + (rows.empty() ? "1" : "2") + "\",\n  \"groups\": [" + rows + (rows.empty() ? "]" : "\n  ]") + "\n}\n";
    }

    const Value& in_;
    const std::vector<double>& flows_;
    const Value &figures_, &timing_, &plan_;
    double hour_;
    std::vector<Lane> lanes_;
    std::vector<Movement> movements_;
    std::unordered_map<std::string, int> movement_at_;
    std::vector<std::unique_ptr<Group>> made_;
    std::vector<const Group*> groups_; // of the map, in its order
    std::unordered_map<std::string, std::vector<Stage>> stages_;
    std::vector<std::pair<std::string, std::vector<std::string>>> yields_;
    std::unordered_map<std::string, std::size_t> yield_at_;
    Value waits_;
};

} // namespace

Signals make_signals(const Value& stored, const std::vector<double>& flows) { return Maker(stored, flows).make(); }

} // namespace junction::map::place
