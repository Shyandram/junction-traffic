#include "episode.h"

#include "js.h"
#include "tree.h"

#include "world/driven_report.h"
#include "world/stream.h"

#include <algorithm>
#include <cmath>
#include <cstring>

namespace junction::drive {
namespace {

constexpr double kLateralLimit = 7;       // LATERAL_TARGET_LIMIT_M, port/native-backend.mjs
constexpr double kBlockedProgress = 1;    // EGO_BLOCKED_MIN_PROGRESS_M, port/episode.mjs
constexpr double kStopped = 0.01;         // STOPPED_MPS, port/suite/run.mjs
constexpr double kStopReach = 3, kStanding = 0.1;  // STOP_REACH_M, STANDING_MPS, port/place-observation.mjs
constexpr double kMovementWidth = 3.5, kLaneWidth = 3.2;  // port/off-road.mjs

std::string number_text(double value) {
    std::string out;
    js::append_number(out, value);
    return out;
}

// The core's own message, and whether it is of a scenario it does not take.
DriveError core_error(const std::string& before, const std::string& message) {
    const bool unsupported = message.rfind("Unsupported", 0) == 0 || message.find("Unsupported ") != std::string::npos;
    return DriveError(unsupported ? "unsupported" : "engine_error", "native core stopped before " + before + (message.empty() ? "" : ": " + message));
}

[[noreturn]] void refuse(const std::string& message) { throw DriveError("invalid_action", message); }

}  // namespace

Episode::Episode(const std::string& directory, const jd_options& options) : place_(read_place(directory)), options_(options) {
    if (!(std::isfinite(options.radius_m) && options.radius_m > 0) || options.max_objects < 0) {
        throw DriveError("protocol", "Invalid observation options radius_m " + number_text(options.radius_m) + ", max_objects " +
            std::to_string(options.max_objects));
    }
}

void Episode::reset(const jd_arrays* arrays) {
    started_ = stepped_ = false;
    arrays_ = arrays ? std::optional(*arrays) : std::nullopt;
    world_.reset();
    scenario_.reset();
    step_ = {};
    bodies_.clear();
    applied_ = nullptr;
    events_.reset();
    own_events_.clear();
    driven_ = {};
    permits_for_.clear();
    permits_.clear();
    tick_ = tick_base_ = 0;
    frames_hash_.reset();
    actions_hash_.reset();
    if (options_.hash) {
        frames_hash_.emplace();
        actions_hash_.emplace();
    }
    spawn_tick_ = -1;
    stopped_ticks_ = 0;
    last_.reset();
    controllable_ = false;
    progress_ = 0;
    progress_by_tick_.assign(static_cast<std::size_t>(place_.blocked_ticks) + 1, 0);
    std::fill(std::begin(pedals_), std::end(pedals_), 0);
    off_now_ = off_distance_ = off_duration_ = 0;
    touching_.clear();
    stood_.clear();
    was_off_ = false;
    incidents_.clear();
    end_detail_.clear();
    look_ = {};
    result_ = {};

    try {
        scenario_ = std::make_unique<world::Scenario>(world::load_scenario(place_.directory));
        scenario_->driven_id = place_.ego;
        world_ = std::make_unique<world::World>();
        world_->reset(*scenario_);
    } catch (const std::exception& error) {
        result_.end = JD_ENGINE_ERROR;
        throw core_error("scene", error.what());
    }
    read_driven();

    const int64_t deadline = std::min(place_.entry_tick + place_.entry_cap_ticks, place_.duration_ticks);
    struct Outside { std::string key, reason, vehicle, first_reason, first_vehicle; int64_t ticks = 0; };
    std::vector<Outside> outside;  // why a due arrival stayed outside
    while (spawn_tick_ < 0) {
        if (const auto& entry = driven_.entry; !driven_.on_road && !entry.reason.empty()) {
            // Behind others at the entrance: by what keeps the first of them out.
            const std::string key = entry.first_reason.empty() ? entry.reason : entry.reason + ">" + entry.first_reason;
            auto row = std::find_if(outside.begin(), outside.end(), [&](const Outside& one) { return one.key == key; });
            if (row == outside.end()) row = outside.insert(outside.end(), Outside{key, entry.reason, {}, entry.first_reason, {}});
            ++row->ticks;
            row->vehicle = entry.vehicle_id;
            row->first_vehicle = entry.first_vehicle_id;
        }
        if (tick_ >= deadline) {
            result_.end = JD_ENGINE_ERROR;
            std::string message = "ego did not enter within " + std::to_string(deadline - place_.entry_tick) + " ticks of its entry tick " +
                std::to_string(place_.entry_tick) + " (stopped at world tick " + std::to_string(tick_) + "; " + tracker_reason() + ")";
            std::stable_sort(outside.begin(), outside.end(), [](const Outside& a, const Outside& b) { return a.ticks > b.ticks; });
            for (std::size_t at = 0; at < outside.size(); ++at) {
                const Outside& row = outside[at];
                message += (at ? "; " : "; what kept it outside: ") + row.key + " " + std::to_string(row.ticks) + " ticks, " +
                    wait_text(row.reason, row.vehicle, false, {});
                if (!row.first_reason.empty()) message += "，排第一的：" + wait_text(row.first_reason, row.first_vehicle, false, {});
            }
            throw DriveError("engine_error", message);
        }
        advance(nullptr);
    }
    started_ = true;
    refresh_ego(false, kNone);
    if (tick_ >= place_.duration_ticks) result_.end = JD_TIME_LIMIT;
    tick_base_ = tick_;
    look();
}

// One tick of the world, with what the car is asked to do, and the car as it is after it.
void Episode::advance(const Asked* asked) {
    world::StepActions actions;
    actions.has_target_tick = true;
    actions.target_tick = tick_ + 1;
    if (asked) {
        // + 0.0: JSON has no negative zero.
        const jd_action& action = asked->action;
        const std::string& id = place_.ego;
        if (options_.pedals) actions.driven_controls.emplace(id, world::DrivenControl{pedals_[0], pedals_[1], pedals_[2]});
        if (action.given & JD_MAX_SPEED) actions.speed_caps.emplace(id, action.max_speed_mps + 0.0);
        if (action.given & JD_TARGET_SPEED) actions.target_speeds.emplace(id, action.target_speed_mps + 0.0);
        if (action.given & JD_ACCELERATION) actions.accelerations.emplace(id, action.acceleration_mps2 + 0.0);
        if (action.given & JD_LATERAL) actions.lateral_targets.emplace(id, action.lateral_target_m + 0.0);
        if (asked->zone) actions.lane_change_requests.emplace(id, asked->zone->id);
    }
    try {
        step_ = world_->step(actions);
    } catch (const std::exception& error) {
        result_.end = JD_ENGINE_ERROR;
        throw core_error("frame " + std::to_string(tick_ + 1), error.what());
    }
    ++tick_;
    read_driven();
    if (frames_hash_) hash_step(asked);
    events_.reset(step_.events.empty() ? nullptr : world::events_document(step_.events));
    if (spawn_tick_ < 0 && std::any_of(step_.events.begin(), step_.events.end(),
        [&](const auto& event) { return event.type == "spawn" && event.agent_id == place_.ego; })) spawn_tick_ = tick_;
    if (spawn_tick_ < 0) return;  // nobody looks before the car is there

    bodies_ = bodies_of(step_.observation);
    look_ = {};
    for (const Body& body : bodies_) if (!body.loose && *body.id == place_.ego) { look_.ego = &body; break; }
    applied_ = nullptr;
    for (const auto& row : step_.applied_actions) if (row.agent_id == place_.ego) { applied_ = &row; break; }
    if (const Body* ego = look_.ego) {
        const std::string wait = ego->wait ? *ego->wait : last_ ? last_->wait : std::string();
        last_ = Last{ego->lane ? *ego->lane : "a movement", wait, ego->s, ego->x, ego->y, ego->z, ego->speed};
        stopped_ticks_ = ego->speed < kStopped ? stopped_ticks_ + 1 : 0;
    }
}

void Episode::read_driven() {
    using world::DrivenReport;
    Driven next;
    const world::Agent* car = DrivenReport::find(*world_, place_.ego);
    next.on_road = car != nullptr;
    if (!car) {
        next.entry = DrivenReport::entry(*world_);
    } else {
        next.wait = car->wait;
        next.wait_vehicle = car->wait_vehicle;
        next.wait_movement = car->wait_movement;
        next.wait_light = car->wait_light;
        next.station = car->position;
        next.length = car->profile.length_m;
        next.route_length = car->route.length;
        if (const auto* body = DrivenReport::body(*world_); body && car->free_pose) {
            next.steer = body->vehicle.steer;
            next.on_route = car->free_pose->on_route;
        }
        next.offers = DrivenReport::offers(*world_);
        next.lanes = car->route.lane_ids;
        next.steps = car->route.transitions;
        // Who gives way to whom changes with the route only.
        const bool same = !permits_for_.empty() && std::equal(next.steps.begin(), next.steps.end(), permits_for_.begin(), permits_for_.end(),
            [](const auto& step, const std::string& id) { return step.movement_id == id; });
        if (!same) {
            permits_ = DrivenReport::permits(*scenario_, car->route);
            permits_for_.clear();
            for (const auto& step : next.steps) permits_for_.push_back(step.movement_id);
        }
    }
    driven_ = std::move(next);
}

void Episode::hash_step(const Asked* asked) {
    const Doc frame(world::frame_document(step_));
    std::string text;
    js::append_json(text, yyjson_mut_doc_get_root(frame.get()), true);
    frames_hash_->update(text + "\n");

    // The keys in canonicalText's order.
    text = "{\"input\":{\"target_tick\":" + std::to_string(tick_) + "},\"proposals\":[";
    if (asked) {
        const auto add = [&](const char* key, double value) {
            text += std::string(text.back() == '{' ? "\"" : ",\"") + key + "\":";
            js::append_number(text, value);
        };
        const auto add_text = [&](const char* key, const std::string& value) {
            text += std::string(text.back() == '{' ? "\"" : ",\"") + key + "\":";
            js::append_string(text, value.c_str());
        };
        const jd_action& action = asked->action;
        text += '{';
        if (action.given & JD_ACCELERATION) add("acceleration_mps2", action.acceleration_mps2);
        add_text("agent_id", place_.ego);
        if (options_.pedals) {
            add("brake", pedals_[2]);
            add("steer_rad", pedals_[0]);
            add("throttle", pedals_[1]);
        }
        if (asked->zone) add_text("lane_change_zone_id", asked->zone->id);
        if (action.given & JD_LATERAL) add("lateral_target_m", action.lateral_target_m);
        if (action.given & JD_MAX_SPEED) add("max_speed_mps", action.max_speed_mps);
        if (action.given & JD_TARGET_SPEED) add("target_speed_mps", action.target_speed_mps);
        text += '}';
    }
    text += "],\"tick\":" + std::to_string(tick_) + "}\n";
    actions_hash_->update(text);
}

Episode::Asked Episode::check(const jd_action& action) const {
    struct Field { int32_t bit; const char* name; double value; };
    const Field fields[] = {{JD_MAX_SPEED, "max_speed_mps", action.max_speed_mps}, {JD_TARGET_SPEED, "target_speed_mps", action.target_speed_mps},
        {JD_ACCELERATION, "acceleration_mps2", action.acceleration_mps2}, {JD_LATERAL, "lateral_target_m", action.lateral_target_m},
        {JD_STEER, "steer_rad", action.steer_rad}, {JD_THROTTLE, "throttle", action.throttle}, {JD_BRAKE, "brake", action.brake}};
    const int32_t pedals = JD_STEER | JD_THROTTLE | JD_BRAKE;
    const std::string no_control = "The ego takes no control at tick " + std::to_string(tick_ + 1);
    const auto shown = [](double value) {
        return std::isnan(value) ? std::string("NaN") : std::isinf(value) ? std::string(value > 0 ? "Infinity" : "-Infinity") : number_text(value);
    };
    Asked asked{action, nullptr};
    if (options_.pedals) {
        if (action.lane_change_zone_id || action.lane_change_side) refuse("Unknown pedals action field lane_change_zone_id; steer_rad, throttle, brake");
        for (const Field& field : fields) {
            if (!(action.given & field.bit)) continue;
            if (!(field.bit & pedals)) refuse(std::string("Unknown pedals action field ") + field.name + "; steer_rad, throttle, brake");
            if (!std::isfinite(field.value) || (field.bit != JD_STEER && !(field.value >= 0 && field.value <= 1))) {
                refuse(std::string(field.name) + " must be a finite number" + (field.bit == JD_STEER ? "" : " from 0 to 1") + ", got " + shown(field.value));
            }
        }
        if (!controllable_) refuse(no_control);
        return asked;
    }
    if (action.lane_change_side < 0 || action.lane_change_side > 2) refuse("lane_change_side is 0, 1 (left) or 2 (right)");
    if (action.lane_change_side) {
        asked.zone = look_.side_zone[action.lane_change_side - 1];
        if (asked.zone) asked.action.given &= ~JD_LATERAL;  // the change moves the car
    }
    const int32_t given = asked.action.given;
    for (const Field& field : fields) if (given & field.bit & pedals) refuse(std::string("Unknown L0 action field ") + field.name);
    if ((given & JD_LATERAL) && !(std::fabs(action.lateral_target_m) <= kLateralLimit)) {
        refuse("lateral_target_m must be a finite number with |value| <= " + number_text(kLateralLimit) + " m, got " +
            (std::isfinite(action.lateral_target_m) ? number_text(action.lateral_target_m) : "null"));
    }
    for (const Field& field : fields) {
        if (!(given & field.bit) || field.bit == JD_LATERAL) continue;
        if (!std::isfinite(field.value) || (field.bit != JD_ACCELERATION && field.value < 0)) {
            refuse(std::string(field.name) + " must be a finite number" + (field.bit == JD_ACCELERATION ? "" : " >= 0") + ", got " + shown(field.value));
        }
    }
    if ((given & JD_ACCELERATION) && (given & (JD_MAX_SPEED | JD_TARGET_SPEED))) {
        refuse("acceleration_mps2 cannot be combined with max_speed_mps or target_speed_mps");
    }
    if ((given & JD_MAX_SPEED) && (given & JD_TARGET_SPEED)) refuse("max_speed_mps cannot be combined with target_speed_mps");
    if (!given && !asked.zone && !action.lane_change_zone_id) return asked;
    if (!controllable_) refuse(no_control);
    if (action.lane_change_zone_id) {
        for (const auto& option : look_.options) if (option.zone->id == action.lane_change_zone_id) asked.zone = option.zone;
        if (!asked.zone) refuse(std::string("lane_change_zone_id ") + action.lane_change_zone_id + " is not among the ego's lane_change_options");
    }
    return asked;
}

void Episode::step(const jd_action& action) {
    if (result_.end != JD_RUNNING) throw DriveError("episode_ended", "episode ended");
    if (!started_) throw DriveError("protocol", "step before reset");
    const Asked asked = check(action);
    if (options_.pedals) {
        // What is not said is held.
        if (action.given & JD_STEER) pedals_[0] = action.steer_rad + 0.0;
        if (action.given & JD_THROTTLE) pedals_[1] = action.throttle + 0.0;
        if (action.given & JD_BRAKE) pedals_[2] = action.brake + 0.0;
    }
    const bool nothing = !options_.pedals && !asked.action.given && !asked.zone;
    const Driven before = driven_;
    const std::vector<world::SignalStateSnapshot> signals = std::move(step_.observation.signals);
    const int64_t tick_before = step_.observation.tick;
    incidents_.clear();
    end_detail_.clear();
    advance(nothing ? nullptr : &asked);

    // At a place recovery can also take a car off the road, so only a completed route is an arrival.
    const std::string& me = place_.ego;
    yyjson_mut_val *despawn = nullptr, *contact = nullptr;
    own_events_.clear();
    each_event(events_.get(), [&](yyjson_mut_val* event) {
        if (mentions(event, me) || names(field(event, "agent_ids"), me)) own_events_.push_back(event);
        if (!despawn && is(event, "type", "despawn") && is(event, "agent_id", me)) despawn = event;
        if (!contact && is(event, "type", "contact") && names(field(event, "agent_ids"), me)) contact = event;
    });
    const auto& boundary = step_.boundary;
    const bool exited = (despawn && is(despawn, "reason", "route_completed")) || (boundary.active &&
        std::any_of(boundary.exited.begin(), boundary.exited.end(), [&](const auto& row) { return row.id == me; }));
    const double gained = options_.pedals && driven_.on_road && before.on_road ? std::max(0.0, driven_.station - before.station) : kNone;
    result_.progress_m = refresh_ego(exited, gained);

    if (options_.pedals && look_.ego) {
        off_now_ = off_road(look_.ego->x, look_.ego->y);
        if (off_now_ > 0) {
            off_duration_ += place_.step_s;
            off_distance_ += look_.ego->speed * place_.step_s;
        }
    }
    judge(before, signals, tick_before);

    if (exited) {
        result_.end = JD_GOAL_REACHED;
    } else if (despawn && !(contact && options_.end_on_collision)) {
        const char* reason = text_of(field(despawn, "reason"));
        end(JD_SCENARIO_ENDED, std::string("scenario_ended: the core removed the car (") + (reason ? reason : "undefined") + ")");
    } else if (contact && options_.end_on_collision) {
        std::string others;
        each_name(field(contact, "agent_ids"), [&](const char* id) { if (id != me) others += (others.empty() ? "" : ",") + std::string(id); });
        const char *kind = text_of(field(contact, "kind")), *severity = text_of(field(contact, "severity"));
        yyjson_mut_val* speed = field(contact, "relative_speed_mps");
        end(JD_EGO_COLLISION, std::string("ego_collision: ") + (kind ? kind : "contact") + " with " + (others.empty() ? "object" : others) + " at " +
            js::fixed(yyjson_mut_is_num(speed) ? yyjson_mut_get_num(speed) : 0, 2) + " m/s (" + (severity ? severity : "unrated") + ")");
    } else if (tick_ - spawn_tick_ >= place_.blocked_ticks &&
        progress_ - progress_by_tick_[(tick_ - place_.blocked_ticks) % progress_by_tick_.size()] < kBlockedProgress) {
        end(JD_EGO_BLOCKED, "ego_blocked: under " + number_text(kBlockedProgress) + " m of route progress over the last " +
            number_text(place_.blocked_s) + " s; " + tracker_reason());
    } else if (tick_ >= place_.duration_ticks || step_.done) {
        end(JD_TIME_LIMIT, tracker_reason());
    }
    stepped_ = true;
    look();
}

void Episode::end(int32_t reason, std::string detail) {
    result_.end = reason;
    end_detail_ = std::move(detail);
}

std::string Episode::tracker_reason() const {
    if (spawn_tick_ < 0) {
        return "the ego was still waiting to enter when the run ended at tick " + std::to_string(tick_) + " (requested at " +
            std::to_string(place_.entry_tick) + ")";
    }
    std::string where = "no observed pose";
    if (last_) {
        where = last_->lane + (std::isnan(last_->s) ? "" : " at s " + js::fixed(last_->s, 2) + " m") + " at position " + js::fixed(last_->x, 1) + ", " +
            js::fixed(last_->y, 1) + ", " + js::fixed(last_->z, 1) + ", " + js::fixed(last_->speed, 2) + " m/s";
    }
    return "the run ended at tick " + std::to_string(tick_) + " with the ego on " + where + ", stopped for the last " +
        std::to_string(stopped_ticks_) + " ticks; last wait reason: " + (last_ && !last_->wait.empty() ? last_->wait : "none");
}

// waitText, studio/js/drive-info.js; the words come with the place.
std::string Episode::wait_text(const std::string& reason, const std::string& vehicle, bool unseen, const std::string& light) const {
    const auto word = place_.wait_words.find(reason);
    std::string who;
    if (!vehicle.empty()) who = "在等 " + vehicle;
    else if (unseen) who = "在等一輛看不到的車";
    else if (const auto lit = place_.light_words.find(light); !light.empty() && lit != place_.light_words.end()) who = lit->second;
    return (word == place_.wait_words.end() ? "沒有資料" : word->second) + (who.empty() ? "" : "（" + who + "）");
}

// The metres the car made in this tick: the distance the core moved it, or `gained` along the route for a car on its own wheels.
double Episode::refresh_ego(bool exited, double gained) {
    const Body* ego = look_.ego;
    double progress = 0;
    if (exited) progress = (applied_ ? applied_->speed_mps + 0.0 : 0) * place_.step_s;
    else if (ego && controllable_) progress = std::isnan(gained) ? ego->speed * place_.step_s : gained;
    progress_ += progress;
    progress_by_tick_[tick_ % progress_by_tick_.size()] = progress_;
    controllable_ = ego && !exited;
    return progress;
}

double Episode::off_road(double x, double y) const {
    double beyond = INFINITY;
    const auto strip = [&](const Line& line, double width) {
        for (std::size_t i = 1; i < line.size(); ++i) {
            const auto [ax, ay] = line[i - 1];
            const double dx = line[i][0] - ax, dy = line[i][1] - ay, square = dx * dx + dy * dy;
            const double t = std::max(0.0, std::min(1.0, ((x - ax) * dx + (y - ay) * dy) / (square != 0 ? square : 1)));
            beyond = std::min(beyond, js::hypot({x - ax - t * dx, y - ay - t * dy}) - width / 2);
            if (beyond <= 0) return true;
        }
        return false;
    };
    for (const auto& lane : place_.lanes) if (strip(lane->line, lane->width.value_or(kLaneWidth))) return 0;
    for (const auto& row : place_.movements) if (strip(row->path, row->from->width.value_or(kMovementWidth))) return 0;
    return beyond;
}

// What the car did wrong in this step (createIncidentJudge, port/place-observation.mjs). before, signals and tick: the step it started from.
void Episode::judge(const Driven& before, const std::vector<world::SignalStateSnapshot>& signals, int64_t tick) {
    const std::string& me = place_.ego;
    std::vector<std::string> contacts;
    each_event(events_.get(), [&](yyjson_mut_val* event) {
        const char* type = text_of(field(event, "type"));
        if (is(event, "type", "contact") && names(field(event, "agent_ids"), me)) {
            Incident row{"collision", JD_COLLISION, {}, {}, {}, {}, kNone, {}, 0};
            std::string key;
            each_name(field(event, "agent_ids"), [&](const char* id) {
                if (id == me) return;
                key += (row.others.empty() ? "" : ",") + std::string(id);
                row.others.push_back(id);
            });
            contacts.push_back(key);
            // The core says contact on every step the bodies touch: one collision, at its first step.
            if (std::find(touching_.begin(), touching_.end(), key) != touching_.end()) return;
            if (const char* kind = text_of(field(event, "kind"))) row.kind = kind;
            if (const char* severity = text_of(field(event, "severity"))) row.severity = severity;
            if (yyjson_mut_val* speed = field(event, "relative_speed_mps"); yyjson_mut_is_num(speed)) row.speed = yyjson_mut_get_num(speed);
            incidents_.push_back(std::move(row));
        } else if (is(event, "agent_id", me) && type) {
            const std::string name = type;
            Incident row{nullptr, 0, {}, {}, {}, {}, kNone, {}, 0};
            if (name == "vehicle_signal_violation") row.type = "red_light", row.bit = JD_RED_LIGHT;
            else if (name == "stop_sign_violation") row.type = "stop_sign", row.bit = JD_STOP_SIGN;
            else if (name == "right_of_way_violation") row.type = "right_of_way", row.bit = JD_RIGHT_OF_WAY;
            else return;
            if (const char* id = text_of(field(event, "movement_id"))) row.movement = id;
            if (yyjson_mut_val* speed = field(event, "speed_mps"); yyjson_mut_is_num(speed)) row.speed = yyjson_mut_get_num(speed);
            if (const char* reason = text_of(field(event, "reason"))) row.reason = reason;
            incidents_.push_back(std::move(row));
        }
    });
    touching_ = std::move(contacts);
    if (off_now_ > 0 && !was_off_) incidents_.push_back({"off_road", JD_OFF_ROAD, {}, {}, {}, {}, kNone, {}, off_now_});
    was_off_ = off_now_ > 0;
    if (options_.pedals) return;

    // For a car that follows its route the core judges neither lights nor stops, so that is done here by its rules for the pedals.
    const auto must_stop = [&](const std::string& id) {
        const Movement* row = place_.movement(id);
        return row ? row->must_stop : std::nullopt;
    };
    const auto has_stopped = [&](const std::string& id) {
        const auto row = stood_.find(id);
        return row != stood_.end() && row->second * place_.step_s + 1e-9 >= must_stop(id).value_or(0);
    };
    const auto tell = [&](const char* type, int32_t bit, const std::string& id) {
        for (const Incident& row : incidents_) if (row.bit == bit && row.movement == id) return;
        incidents_.push_back({type, bit, {}, {}, {}, id, look_.ego ? look_.ego->speed : kNone, {}, 0});
    };
    if (before.on_road) {
        const double half = before.length / 2, front = before.station + half;
        bool first = true;
        for (const auto& step : before.steps) {
            if (!(step.entry - front >= -1e-6)) continue;
            if (first && look_.ego && look_.ego->speed <= kStanding && step.entry - front <= kStopReach) ++stood_[step.movement_id];
            first = false;
            if (driven_.on_road && driven_.station + half > step.entry + 1e-6 && must_stop(step.movement_id) && !has_stopped(step.movement_id)) {
                tell("stop_sign", JD_STOP_SIGN, step.movement_id);
            }
        }
    }
    each_event(events_.get(), [&](yyjson_mut_val* event) {
        if (!is(event, "agent_id", me) || !is(event, "type", "signal_pass")) return;
        const char *movement = text_of(field(event, "movement_id")), *group = text_of(field(event, "signal_group_id"));
        const std::string id = movement ? movement : "";
        std::string state;
        for (const auto& row : signals) if (group && row.signal_group_id == group) state = row.state;
        if (state == "red" || state == "red_yellow") {
            const bool allowed = std::any_of(place_.on_red.begin(), place_.on_red.end(), [&](const TurnOnRed& row) {
                return row.movement == id && std::none_of(row.prohibited.begin(), row.prohibited.end(),
                    [&](const auto& span) { return span[0] <= tick && tick < span[1]; });
            });
            if (!(allowed && has_stopped(id))) tell("red_light", JD_RED_LIGHT, id);
        } else if (state == "flashing_red" && !has_stopped(id)) {
            tell("stop_sign", JD_STOP_SIGN, id);
        }
    });
}

}  // namespace junction::drive
