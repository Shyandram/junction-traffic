#!/usr/bin/env python3
"""What the replay's blueprints look like in CARLA 0.9.15 (README section 7): bounding boxes, attributes, and two screenshots.

Spawns a pedestrian, a motorcycle, a bicycle and a car (for scale) the way replay.py does (private slot, physics off, set_transform with the
ground lift) on a flat road, prints their boxes next to the Junction default size of the type, lists every two-wheeler and the number of walker
blueprints, and saves `appearance-row.png` (all four, front three-quarter view) and `appearance-riders.png` (motorcycle and bicycle close up).
Usage: python3 probe_blueprints.py EXPORT_DIR PORT OUT_DIR    (EXPORT_DIR: any export with a straight flat road along +x, y 0..7)
"""
import json
import math
import os
import queue
import sys

import carla

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import replay as R  # noqa: E402

# Junction's own sizes (length x width x height, m) from the core's agent profiles as seen in replays: car 4.63 x 1.78 x 1.435 (the key-case striker),
# pedestrian 0.5 x 0.5 x 1.7 (the key-case person). Motorcycle and bicycle are read from the export's `actors` when it has them.
SUBJECTS = [("pedestrian", "walker.pedestrian.0001", -1.0), ("motorcycle", "vehicle.kawasaki.ninja", 1.6), ("bicycle", "vehicle.diamondback.century", 4.0),
            ("car", "vehicle.tesla.model3", 2.5)]
X = 60.0
CAR_X = X - 8.0  # the car stands behind the row (seen from the camera), inside the road, only there for scale


def look(pos_enu, target_enu):
    dx, dy, dz = target_enu[0] - pos_enu[0], -(target_enu[1] - pos_enu[1]), target_enu[2] - pos_enu[2]
    return carla.Transform(carla.Location(pos_enu[0], -pos_enu[1], pos_enu[2]),
                           carla.Rotation(pitch=math.degrees(math.atan2(dz, math.hypot(dx, dy))), yaw=math.degrees(math.atan2(dy, dx))))


def main():
    directory, port, out = sys.argv[1], int(sys.argv[2]), sys.argv[3]
    os.makedirs(out, exist_ok=True)
    xodr, traj = R.load_export(directory)
    client = carla.Client("127.0.0.1", port)
    client.set_timeout(120)
    args = type("A", (), dict(vertex_distance=2.0, max_road_length=50.0, wall_height=0.0, additional_width=0.6))
    world = client.generate_opendrive_world(xodr, R.opendrive_parameters(args))
    settings = world.get_settings()
    settings.synchronous_mode = True
    settings.fixed_delta_seconds = 0.05
    world.apply_settings(settings)
    world.set_weather(carla.WeatherParameters(cloudiness=15, sun_altitude_angle=55, sun_azimuth_angle=200, fog_density=0))
    library = world.get_blueprint_library()
    report = {"carla_version": client.get_server_version(), "subjects": [], "two_wheelers": [], "walker_blueprints": len(library.filter("walker.pedestrian.*"))}
    for bp in library.filter("vehicle.*"):
        if bp.has_attribute("number_of_wheels") and int(bp.get_attribute("number_of_wheels")) == 2:
            report["two_wheelers"].append(bp.id)
    cam_bp = library.find("sensor.camera.rgb")
    cam_bp.set_attribute("image_size_x", "960")
    cam_bp.set_attribute("image_size_y", "540")
    cam_bp.set_attribute("fov", "60")
    camera = world.spawn_actor(cam_bp, carla.Transform())
    images = queue.Queue()
    camera.listen(images.put)
    actors = []
    try:
        for name, bp_id, y in SUBJECTS:
            bp = library.find(bp_id)
            px = CAR_X if name == "car" else X
            tf = R.to_carla_transform(px, y, 0.0, 0.0)
            actor = world.try_spawn_actor(bp, carla.Transform(carla.Location(len(actors) * 20.0, 0.0, R.PARK_Z_M), tf.rotation))
            actor.set_simulate_physics(False)
            lift = R.ground_lift(actor)
            actor.set_transform(R.to_carla_transform(px, y, 0.0, 0.0, 0.0, 0.0, lift))
            actors.append(actor)
            box = actor.bounding_box
            report["subjects"].append({
                "type": name, "blueprint": bp_id, "box_length_m": round(2 * box.extent.x, 3), "box_width_m": round(2 * box.extent.y, 3),
                "box_height_m": round(2 * box.extent.z, 3), "box_centre_z_above_origin_m": round(box.location.z, 3), "lift_m": round(lift, 3),
                "attributes": {a.id: str(a) for a in bp},
            })
        for _ in range(4):
            world.tick()

        def shot(name, transform, fov="60"):
            camera.set_transform(transform)
            for _ in range(3):
                world.tick()
            while not images.empty():
                image = images.get_nowait()
            image.save_to_disk(os.path.join(out, name))

        shot("appearance-row.png", look((X + 9.5, -5.0, 2.4), (X, 3.0, 0.8)))
        shot("appearance-riders.png", look((X + 4.5, -0.6, 1.5), (X, 2.8, 0.9)))
        print(json.dumps(report))
    finally:
        camera.stop()
        camera.destroy()
        for a in actors:
            a.destroy()
        settings.synchronous_mode = False
        world.apply_settings(settings)


main()
