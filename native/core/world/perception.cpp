#include "world/perception.h"

#include "world/world.h"
#include <algorithm>
#include <cmath>
#include <set>
#include <tuple>

namespace junction::world {
namespace {

constexpr double inf = std::numeric_limits<double>::infinity();

Vec3 operator+(const Vec3& a, const Vec3& b) { return {a[0]+b[0], a[1]+b[1], a[2]+b[2]}; }
Vec3 operator-(const Vec3& a, const Vec3& b) { return {a[0]-b[0], a[1]-b[1], a[2]-b[2]}; }
Vec3 operator*(const Vec3& a, double x) { return {a[0]*x, a[1]*x, a[2]*x}; }
double dot(const Vec3& a, const Vec3& b) { return a[0]*b[0] + a[1]*b[1] + a[2]*b[2]; }
double norm(const Vec3& a) { return std::hypot(a[0], a[1], a[2]); }
Vec3 rotate(const Basis& basis, const Vec3& v) { return basis[0]*v[0] + basis[1]*v[1] + basis[2]*v[2]; }
Vec3 local(const Basis& basis, const Vec3& v) { return {dot(basis[0],v), dot(basis[1],v), dot(basis[2],v)}; }

std::pair<double,double> clip_box(const Vec3& min, const Vec3& max, const Vec3& origin, const Vec3& direction) {
    double near = -inf, far = inf;
    for (std::size_t axis = 0; axis < 3; ++axis) {
        if (direction[axis] == 0) {
            if (origin[axis] < min[axis] || origin[axis] > max[axis]) return {inf,-inf};
            continue;
        }
        double a = (min[axis] - origin[axis]) / direction[axis];
        double b = (max[axis] - origin[axis]) / direction[axis];
        if (a > b) std::swap(a,b);
        near = std::max(near,a);
        far = std::min(far,b);
    }
    return {near,far};
}

struct Body {
    std::string id;
    Vec3 origin, velocity;
    Basis basis;
    Vec3 min, max;
    bool target = true;
    const AgentSnapshot* agent = nullptr;

    Vec3 center() const { return origin + rotate(basis, (min + max)*0.5); }
    double hit(const Vec3& point, const Vec3& direction, bool interior = false) const {
        const auto [near,far] = clip_box(min,max,local(basis,point-origin),local(basis,direction));
        return near > far || far <= 0 ? inf : near > 0 ? near : interior ? 0 : far;
    }
};

Body make_body(const std::string& id, const Vec3& origin, const Vec3& velocity, double yaw, double pitch,
    double roll, double length, double width, double height) {
    return {id, origin, velocity, optical_basis(yaw,pitch,roll),
        {-length/2,-width/2,0}, {length/2,width/2,height}};
}

std::vector<Body> bodies(const Observation& obs, const std::vector<OpticalBox>& obstacles,
    const std::vector<OpticalBox>& additional = {}) {
    std::vector<Body> out;
    out.reserve(obs.agents.size() + obs.physics_objects.size() + obstacles.size() + additional.size());
    for (const auto& a : obs.agents) {
        auto body = make_body(a.id,a.pose.position_m,a.pose.velocity_mps,a.pose.yaw_rad,
            a.has_physics ? a.pitch_rad : a.pose.pitch_rad,a.roll_rad,a.length_m,a.width_m,
            a.has_height ? a.height_m : a.type == "motorcycle" ? 1.65 : a.type == "pedestrian" ? 1.7 : 1.5);
        if (a.body_bounds) {
            body.min = (*a.body_bounds)[0];
            body.max = (*a.body_bounds)[1];
        }
        body.agent = &a;
        out.push_back(std::move(body));
    }
    for (const auto& a : obs.physics_objects) out.push_back(make_body(a.id,a.position_m,a.velocity_mps,
        a.yaw_rad,a.pitch_rad,a.roll_rad,a.length_m,a.width_m,a.height_m));
    const auto append = [&](const auto& boxes) {
        for (const auto& box : boxes) out.push_back({box.id, {}, {}, optical_basis(0,0,0), box.min, box.max, false});
    };
    append(obstacles);
    append(additional);
    return out;
}

double sample_rain(const AmbientWeather& ambient) {
    const auto rain = ambient.find("rain_mm_h");
    return rain == ambient.end() ? 0 : std::get<double>(rain->second);
}

double rain_at(const Observation& obs, const Vec3& point) {
    double local_rain = 0;
    bool sheltered = false;
    for (const auto& volume : obs.weather) {
        if (!volume.contains(point)) continue;
        local_rain = std::max(local_rain,volume.rain);
        sheltered |= volume.shelter;
    }
    return std::max(local_rain, sheltered ? 0 : sample_rain(obs.ambient_weather));
}

template<class Sum>
double integrate(const Observation& obs, const Vec3& origin, const Vec3& direction, double distance, Sum&& sample) {
    std::vector<double> cuts{0,distance};
    for (const auto& volume : obs.weather) {
        const auto [near,far] = clip_box(volume.min,volume.max,origin,direction);
        if (near >= far || far <= 0 || near >= distance) continue;
        cuts.push_back(std::max(0.0,near));
        cuts.push_back(std::min(distance,far));
        if (volume.floor) {
            for (int i = 1; i < 16; ++i) cuts.push_back(std::max(0.0,near) +
                (std::min(distance,far)-std::max(0.0,near))*i/16);
        }
    }
    std::sort(cuts.begin(), cuts.end());
    double result = 0;
    for (std::size_t i = 1; i < cuts.size(); ++i) {
        if (cuts[i] > cuts[i-1]) result += (cuts[i] - cuts[i-1]) *
            sample(origin + direction*((cuts[i]+cuts[i-1])/2));
    }
    return result;
}

double optical(const Weather& weather, const Observation& obs, const Vec3& origin, const Vec3& direction, double distance) {
    if (!obs.has_weather) return 1;
    return std::exp(-integrate(obs,origin,direction,distance,[&](const Vec3& point) {
        return weather.extinction_at(point,obs.tick);
    }));
}

double coefficient(double f, double slope, double offset, std::initializer_list<Vec3> terms) {
    double answer = slope*f + offset;
    for (const auto& [a,b,c] : terms) answer += a*std::exp(-std::pow((f-b)/c,2));
    return answer;
}

std::pair<double,double> rain_model(const RangeSensor& sensor, double up) {
    const double f = std::log10(sensor.frequency);
    const double horizontal = (1 + (1-up*up)*std::cos(2*sensor.polarization))/2;
    const double h = horizontal*std::pow(10,coefficient(f,-0.18961,0.71147,{
        {-5.33980,-0.10008,1.13098},{-0.35351,1.26970,0.45400},{-0.23789,0.86036,0.15354},{-0.94158,0.64552,0.16817}}));
    const double v = (1-horizontal)*std::pow(10,coefficient(f,-0.16398,0.63297,{
        {-3.80595,0.56934,0.81061},{-3.44965,-0.22911,0.51059},{-0.39902,0.73042,0.11899},{0.50167,1.07319,0.27195}}));
    const double ah = coefficient(f,0.67849,-1.95537,{{-0.14318,1.82442,-0.55187},{0.29591,0.77564,0.19822},
        {0.32177,0.63773,0.13164},{-5.37610,-0.96230,1.47828},{16.1721,-3.29980,3.43990}});
    const double av = coefficient(f,-0.053739,0.83433,{{-0.07771,2.33840,-0.76284},{0.56727,0.95545,0.54039},
        {-0.20238,1.14520,0.26809},{-48.2991,0.791669,0.116226},{48.5833,0.791459,0.116479}});
    return {h+v,(h*ah+v*av)/(h+v)};
}

struct Draws {
    uint64_t state;
    double next() {
        state += 0x9e3779b97f4a7c15ULL;
        auto x = state;
        x = (x ^ (x >> 30)) * 0xbf58476d1ce4e5b9ULL;
        x = (x ^ (x >> 27)) * 0x94d049bb133111ebULL;
        return static_cast<double>((x ^ (x >> 31)) >> 11) * 0x1p-53;
    }
};

Draws sensor_draw(int64_t seed, const std::string& sensor, int64_t tick, const std::string& identity) {
    uint64_t value = static_cast<uint64_t>(seed) ^ (static_cast<uint64_t>(tick) * 0x9e3779b97f4a7c15ULL);
    for (unsigned char c : sensor) value = (value ^ c) * 1099511628211ULL;
    for (unsigned char c : identity) value = (value ^ c) * 1099511628211ULL;
    return {value};
}

const Body* find_body(const std::vector<Body>& solids, const std::string& id) {
    const auto found = std::find_if(solids.begin(),solids.end(),[&](const auto& b){ return b.target && b.id == id; });
    return found == solids.end() ? nullptr : &*found;
}

RangeMeasurement scan(const RangeSensor& sensor, const std::vector<Body>& solids, const Weather& weather,
    const Observation& obs) {
    RangeMeasurement result;
    result.id = sensor.id;
    result.mount = sensor.mount;
    result.lidar = sensor.lidar;
    result.tick = obs.tick;
    result.time_ns = obs.time_ns;
    result.origin = sensor.origin;
    result.basis = sensor.basis;
    Vec3 velocity{};
    const Body* carrier = find_body(solids,sensor.mount);
    if (!sensor.mount.empty()) {
        if (!carrier) {
            result.status = "mount_unavailable";
            return result;
        }
        if (carrier->agent && !sensor.component.empty() &&
            std::find(carrier->agent->failed_components.begin(),carrier->agent->failed_components.end(),sensor.component) !=
                carrier->agent->failed_components.end()) {
            result.status = "mount_damaged";
            result.component = sensor.component;
            return result;
        }
        result.origin = carrier->origin + rotate(carrier->basis,sensor.origin);
        for (std::size_t i = 0; i < 3; ++i) result.basis[i] = rotate(carrier->basis,sensor.basis[i]);
        velocity = carrier->velocity;
    }
    result.report_pose = sensor.report_pose;
    const auto occluded = [&](const Vec3& direction, double range, const Body* target, bool interior) {
        return std::any_of(solids.begin(),solids.end(),[&](const auto& solid) {
            return &solid != carrier && &solid != target && solid.hit(result.origin,direction,interior) < range;
        });
    };
    if (sensor.lidar) {
        for (std::size_t i = 0; i < sensor.beams.size(); ++i) {
            const auto& ray = sensor.beams[i];
            const auto direction = rotate(result.basis,ray);
            double hit = inf;
            for (const auto& solid : solids) if (&solid != carrier) hit = std::min(hit,solid.hit(result.origin,direction));
            const double limit = std::min(hit,sensor.range);
            double previous = 1;
            if (sensor.fog_fraction > 0 && obs.has_weather) {
                for (double from = 0; from < limit && previous > 0; from += sensor.fog_bin) {
                    const double end = std::min(from+sensor.fog_bin,limit);
                    const double next = optical(weather,obs,result.origin,direction,end);
                    const double intensity = sensor.fog_fraction*(previous-next)*(previous+next)/2;
                    previous = next;
                    if (intensity <= 0 || intensity < sensor.intensity) continue;
                    RangeReturn point{};
                    point.range = (from+end)/2;
                    point.beam = i;
                    point.local = ray*point.range;
                    point.intensity = intensity;
                    point.kind = "fog_backscatter";
                    result.returns.push_back(std::move(point));
                }
            }
            if (hit > sensor.range) continue;
            const double transmission = optical(weather,obs,result.origin,direction,hit);
            const double intensity = transmission*transmission;
            if (intensity <= 0 || intensity < sensor.intensity) continue;
            RangeReturn point{};
            point.range = hit;
            point.local = ray*hit;
            point.intensity = intensity;
            point.beam = i;
            result.returns.push_back(std::move(point));
        }
        return result;
    }
    const bool label_targets = sensor.clutter_trials || sensor.range_error > 0 || sensor.speed_error > 0;
    for (const auto& target : solids) {
        if (&target == carrier || !target.target) continue;
        const auto delta = target.center() - result.origin;
        const auto range = norm(delta);
        if (range == 0 || range > sensor.range) continue;
        const auto [forward,left,up] = local(result.basis,delta);
        const double azimuth = std::atan2(left,forward), elevation = std::atan2(up,std::hypot(forward,left));
        if (std::abs(azimuth) > sensor.half_fov || std::abs(elevation) > sensor.half_vertical) continue;
        const auto direction = delta*(1/range);
        if (occluded(direction,range,&target,false)) continue;
        RangeReturn echo{};
        echo.range = range;
        echo.azimuth = azimuth;
        echo.elevation = elevation;
        echo.speed = dot(target.velocity-velocity,direction);
        if (sensor.frequency > 0) {
            const auto [k,alpha] = rain_model(sensor,direction[2]);
            echo.rain_loss = 0.002*k*integrate(obs,result.origin,direction,range,
                [&](const Vec3& p){ return std::pow(rain_at(obs,p),alpha); });
            echo.margin = 40*(std::log10(sensor.range)-std::log10(range)) - *echo.rain_loss;
            if (echo.margin < 0) continue;
        }
        if (label_targets) echo.kind = "hard_target";
        if (sensor.range_error > 0 || sensor.speed_error > 0) {
            auto draws = sensor_draw(sensor.error_seed,sensor.id,obs.tick,target.id);
            echo.range = std::clamp(echo.range+(2*draws.next()-1)*sensor.range_error,0.0,sensor.range);
            echo.speed += (2*draws.next()-1)*sensor.speed_error;
        }
        result.returns.push_back(std::move(echo));
    }
    if (obs.has_weather) {
        for (int64_t i = 0; i < sensor.clutter_trials; ++i) {
            auto draws = sensor_draw(sensor.clutter_seed,sensor.id,obs.tick,std::to_string(i));
            RangeReturn echo{};
            echo.range = draws.next()*sensor.range;
            echo.azimuth = (2*draws.next()-1)*sensor.half_fov;
            echo.elevation = std::asin((2*draws.next()-1)*std::sin(sensor.half_vertical));
            const double horizontal = std::cos(echo.elevation);
            const auto direction = rotate(result.basis,{horizontal*std::cos(echo.azimuth),
                horizontal*std::sin(echo.azimuth),std::sin(echo.elevation)});
            const double rain = rain_at(obs,result.origin+direction*echo.range);
            if (draws.next() >= rain*sensor.clutter_chance/sensor.clutter_reference ||
                occluded(direction,echo.range,nullptr,true)) continue;
            echo.speed = dot(Vec3{0,0,-sensor.fall_speed}-velocity,direction);
            echo.kind = "rain_clutter";
            result.returns.push_back(std::move(echo));
        }
    }
    std::stable_sort(result.returns.begin(),result.returns.end(),[](const auto& a,const auto& b) {
        return std::tie(a.range,a.azimuth,a.elevation,a.speed) < std::tie(b.range,b.azimuth,b.elevation,b.speed);
    });
    return result;
}

VisibilitySample visibility(const DriverObserver& config, const std::vector<Body>& solids, const Weather& weather,
    const Observation& obs) {
    VisibilitySample sample;
    sample.observer = config.id;
    sample.agent = config.agent;
    const auto* driver = find_body(solids,config.agent);
    if (!driver) return sample;
    sample.available = true;
    sample.eye = driver->origin + rotate(driver->basis,config.eye);
    for (const auto& id : config.targets) {
        VisibilityTarget row;
        row.id = id;
        const auto* target = find_body(solids,id);
        if (!target) {
            row.status = "target_unavailable";
            sample.targets.push_back(std::move(row));
            continue;
        }
        int in_view = 0;
        std::set<std::string> blockers;
        for (double height : {0.2,0.55,0.85}) {
            const auto aim = target->center() + target->basis[2]*((height-0.5)*(target->max[2]-target->min[2]));
            const auto delta = aim - sample.eye;
            const auto distance = norm(delta);
            if (distance <= 1e-8 || distance > config.range) continue;
            const auto [forward,left,up] = local(driver->basis,delta);
            if (std::abs(std::atan2(left,forward)) > config.half_fov ||
                std::abs(std::atan2(up,std::hypot(forward,left))) > config.half_vertical) continue;
            ++in_view;
            const auto direction = delta*(1/distance);
            const Body* blocker = nullptr;
            double near = distance-1e-8;
            for (const auto& body : solids) {
                if (&body == target || &body == driver) continue;
                const auto hit = body.hit(sample.eye,direction,true);
                if (hit < near || (hit == near && blocker && body.id < blocker->id)) {
                    blocker = &body;
                    near = hit;
                }
            }
            if (blocker) {
                blockers.insert(blocker->id);
            } else {
                ++row.clear;
                const auto transmission = optical(weather,obs,sample.eye,direction,distance);
                if (transmission > 0 && transmission >= config.transmission) ++row.visible;
            }
        }
        row.status = row.visible ? "visible" : row.clear ? "attenuated" : in_view ? "occluded" : "outside_view";
        row.blockers.assign(blockers.begin(),blockers.end());
        sample.targets.push_back(std::move(row));
    }
    return sample;
}

}  // namespace

Basis optical_basis(double yaw, double pitch, double roll) {
    const double cy = std::cos(yaw), sy = std::sin(yaw), cp = std::cos(pitch), sp = std::sin(pitch);
    const Vec3 left{-sy,cy,0}, up{-cy*sp,-sy*sp,cp};
    return {Vec3{cy*cp,sy*cp,sp},left*std::cos(roll)+up*std::sin(roll),up*std::cos(roll)-left*std::sin(roll)};
}

void Perception::sample(const PerceptionConfig& config, const Weather& weather, Observation& obs) {
    if (sampled_tick_ != obs.tick) {
        sampled_tick_ = obs.tick;
        delivered_.clear();
        for (auto it = pending_.begin(); it != pending_.end() && it->first <= obs.tick;) {
            for (auto& row : it->second) {
                row.available_tick = obs.tick;
                delivered_.push_back(std::move(row));
            }
            it = pending_.erase(it);
        }
        std::vector<Body> solids;
        bool built = false;
        for (const auto& sensor : config.sensors) {
            if (obs.tick < sensor.phase || (obs.tick-sensor.phase)%sensor.period != 0) continue;
            if (!built) {
                solids = bodies(obs,config.sensor_boxes);
                built = true;
            }
            auto row = scan(sensor,solids,weather,obs);
            if (sensor.latency.value_or(0) > 0) pending_[obs.tick+*sensor.latency].push_back(std::move(row));
            else {
                if (sensor.latency) row.available_tick = obs.tick;
                delivered_.push_back(std::move(row));
            }
        }
        visibility_.clear();
        if (!config.observers.empty()) {
            const auto sight_bodies = bodies(obs,config.sensor_boxes,config.observer_boxes);
            for (const auto& observer : config.observers) {
                if (obs.tick%observer.period == 0) visibility_.push_back(visibility(observer,sight_bodies,weather,obs));
            }
        }
    }
    obs.has_range_measurements = config.sensors_configured;
    obs.range_measurements = delivered_;
    obs.has_driver_visibility = config.visibility_configured;
    obs.driver_visibility = visibility_;
    obs.has_driver_responses = !config.responses.empty();
    obs.driver_responses = response_rows_;
}

std::unordered_map<std::string,double> Perception::advance(const PerceptionConfig& config, const std::vector<Agent>& agents,
    int64_t tick, std::vector<WorldEvent>& events) {
    std::unordered_map<std::string,double> caps;
    if (config.responses.empty()) return caps;
    decltype(responses_) next;
    response_rows_.clear();
    for (const auto& agent : agents) {
        const auto found = config.responses.find(agent.id);
        if (found == config.responses.end()) continue;
        const auto& profile = found->second;
        const auto sample = std::find_if(visibility_.begin(),visibility_.end(),
            [&](const auto& row){ return row.observer == profile.observer; });
        const bool distracted = std::any_of(profile.gaps.begin(),profile.gaps.end(),
            [&](const auto& gap){ return tick >= gap.first && tick < gap.second; });
        for (const auto& target : profile.targets) {
            const auto key = std::make_pair(agent.id,target);
            const auto old = responses_.find(key);
            Response state = old == responses_.end() ? Response{} : old->second;
            const auto emit = [&](const char* kind, int64_t noticed = -1) {
                auto& event = events.emplace_back();
                event.type = kind;
                event.agent_id = agent.id;
                event.observer_id = profile.observer;
                event.target_id = target;
                event.driver_notice_tick = noticed;
                event.driver_response_cap = profile.cap;
            };
            if (state.started >= 0 && tick - state.started >= profile.hold) {
                emit("driver_hazard_response_ended",state.original_notice);
                state.started = -1;
            }
            bool visible = false;
            if (sample != visibility_.end()) {
                visible = std::any_of(sample->targets.begin(),sample->targets.end(),
                    [&](const auto& row){ return row.id == target && row.visible > 0; });
            }
            if (distracted || (sample != visibility_.end() && !visible)) {
                state.notice = -1;
                if (!distracted) state.responded = false;
            } else if (visible && !state.responded && state.started < 0 && state.notice < 0) {
                state.notice = tick;
                emit("driver_hazard_noticed");
            }
            if (state.notice >= 0 && tick - state.notice >= profile.reaction) {
                state.started = tick;
                state.original_notice = state.notice;
                state.notice = -1;
                state.responded = true;
                emit("driver_hazard_response_started",state.original_notice);
            }
            if (state.started >= 0) {
                caps[agent.id] = profile.cap;
                response_rows_.push_back({agent.id,profile.observer,target,state.original_notice,state.started,profile.cap});
            } else if (state.notice >= 0) {
                response_rows_.push_back({agent.id,profile.observer,target,state.notice,-1,profile.cap});
            }
            if (state.started >= 0 || state.responded || state.notice >= 0) next.emplace(key,state);
        }
    }
    responses_ = std::move(next);
    return caps;
}

}  // namespace junction::world
