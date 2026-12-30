// closed_loop.vehicle_variants: the resolver and the class sizes it hands to the places that must hold any vehicle of a class.
#include "world/vehicle_variants.h"

#include "yyjson.h"

#include <cstdio>
#include <memory>
#include <stdexcept>
#include <string>

using namespace junction::world;

namespace {

int failures = 0;

void check(bool ok, const char* what) {
    if (ok) return;
    std::printf("FAIL: %s\n", what);
    ++failures;
}

VehicleVariants parse(const std::string& text) {
    const std::unique_ptr<yyjson_doc, decltype(&yyjson_doc_free)> doc(yyjson_read(text.data(), text.size(), 0), &yyjson_doc_free);
    return parse_vehicle_variants(yyjson_doc_get_root(doc.get()));
}

}  // namespace

int main() {
    const VehicleVariants none;
    check(!none.present && none.car_width_m == 1.78 && none.size("bus").length_m == 11.98, "no block: the classes' sizes");
    VehicleProfile car = *find_corridor_profile("car");
    check(!none.apply("car.anything", car, "a") && car.length_m == 4.63, "no block: a variant sets nothing");

    const auto table = parse(R"({"version":"v1","variants":{
        "car.wide":{"class":"car","length_m":4.2,"width_m":2.1,"height_m":1.9,"long_vehicle":false,"axles":null},
        "car.long":{"class":"car","length_m":6.2,"width_m":1.6,"height_m":1.7,"long_vehicle":true,
          "axles":{"wheelbase_m":3.6,"overhang_front_m":1.2,"overhang_rear_m":1.4,"max_steer_rad":0.55,"steer_rate_radps":0.8}},
        "bus.small":{"class":"bus","length_m":7,"width_m":2.0,"height_m":2.8,"long_vehicle":false,"axles":null}}})");
    check(table.size("car").length_m == 6.2 && table.size("car").width_m == 2.1 && table.car_width_m == 2.1,
        "the class holds the longest and the widest of its models");
    check(table.size("bus").length_m == 11.98 && table.size("bus").width_m == 2.49, "never smaller than the class");
    check(table.size("motorcycle").width_m == 0.7, "a class without models keeps its size");

    check(table.apply("car.long", car, "a") && car.length_m == 6.2 && car.width_m == 1.6 && car.height_m == 1.7 && car.long_vehicle,
        "size and long_vehicle of the model");
    check(car.rear_axle_donor && car.rear_axle_donor->length_m == 6.2 && car.rear_axle_donor->wheelbase_m == 3.6 &&
        car.rear_axle_donor->max_steer_rad == 0.55, "the model's own axles, unscaled");
    check(car.acceleration_mps2 == 2.4 && car.braking_mps2 == 4.0 && car.gap_m == 1.7, "how it is driven stays the class's");

    VehicleProfile wide = *find_corridor_profile("car");
    check(table.apply("car.wide", wide, "a") && wide.rear_axle_donor->length_m == 4.63 && wide.rear_axle_donor->wheelbase_m == 2.7,
        "null axles: the class's, to be scaled by length");

    try {
        VehicleProfile bus = *find_corridor_profile("bus");
        table.apply("car.long", bus, "a");
        check(false, "another class is refused");
    } catch (const std::runtime_error&) {}
    return failures == 0 ? 0 : 1;
}
