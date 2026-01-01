#pragma once

#include "world/route.h"

#include <cstdint>
#include <limits>
#include <map>
#include <variant>

namespace junction::world {

struct WeatherVolume {
    std::string id;
    Vec3 min{};
    Vec3 max{};
    int64_t tick = 0;
    int64_t until_tick = 0;
    double extinction = 0;
    double grip = 1;
    double rain = 0;
    bool shelter = false;
    std::optional<std::array<Vec3, 3>> floor;
    double height = 0;

    bool contains(const Vec3& point) const;
};

using AmbientWeather = std::map<std::string, std::variant<std::string, double>>;

struct AmbientWeatherPeriod {
    int64_t tick = 0;
    int64_t until_tick = std::numeric_limits<int64_t>::max();
    AmbientWeather state;
    double extinction = 0;
    double grip = 1;
};

struct SurfaceDrying {
    int64_t tick = 0;
    int64_t until_tick = std::numeric_limits<int64_t>::max();
    double initial_film = 0;
    double drainage = 0;
    double evaporation = 0;
    double wet_grip = 1;
};

struct DrivingWeather {
    double grip = 1;
    double sight = std::numeric_limits<double>::infinity();
};

class Weather {
public:
    std::vector<WeatherVolume> volumes;
    std::vector<AmbientWeatherPeriod> periods;
    std::optional<SurfaceDrying> drying;

    DrivingWeather driving_at(const Vec3& point, int64_t tick) const;
    AmbientWeather ambient_at(int64_t tick) const;
    double extinction_at(const Vec3& point, int64_t tick) const;

private:
    const AmbientWeatherPeriod* period_at(int64_t tick) const;
    std::pair<double, double> film_at(int64_t tick) const;
};

double weather_visibility_limit(double distance, double speed, double braking, double dt);

}  // namespace junction::world
