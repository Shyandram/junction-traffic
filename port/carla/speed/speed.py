"""How fast CARLA steps with N other vehicles under its Traffic Manager and one car driven from here (docs/2026-12-27-carla-speed.md).

    python speed.py [--others 25,50,100] [--step 0.05,0.1] [--hybrid METRES] [--camera]

Each step reads every vehicle's position and speed and sends the driven car one control, as a driving program would.
--hybrid: physics only within METRES of the driven car (the Traffic Manager's own light mode). --camera: one 1280x720 camera on the car.
"""
import argparse
import random
import time

import carla

parser = argparse.ArgumentParser()
parser.add_argument("--others", default="25,50,100")
parser.add_argument("--step", default="0.05,0.1")
parser.add_argument("--hybrid", type=float)
parser.add_argument("--camera", action="store_true")
options = parser.parse_args()

client = carla.Client("localhost", 2000)
client.set_timeout(300)
world, manager = client.get_world(), client.get_trafficmanager(8000)
print("CARLA", client.get_server_version(), world.get_map().name, vars(options), flush=True)


def measure(others, step_s):
    settings = world.get_settings()
    settings.synchronous_mode, settings.fixed_delta_seconds, settings.no_rendering_mode = True, step_s, not options.camera
    world.apply_settings(settings)
    manager.set_synchronous_mode(True)
    manager.set_random_device_seed(1)
    manager.set_hybrid_physics_mode(options.hybrid is not None)
    if options.hybrid is not None:
        manager.set_hybrid_physics_radius(options.hybrid)
    random.seed(1)
    blueprints, points = list(world.get_blueprint_library().filter("vehicle.*")), world.get_map().get_spawn_points()
    random.shuffle(points)
    ego, cars, images = None, [], []
    for point in points:
        if len(cars) == others and ego:
            break
        blueprint = random.choice(blueprints)
        blueprint.set_attribute("role_name", "other" if ego else "hero")
        actor = world.try_spawn_actor(blueprint, point)
        if actor and ego:
            cars.append(actor)
            actor.set_autopilot(True, 8000)
        elif actor:
            ego = actor
    camera = None
    if options.camera:
        blueprint = world.get_blueprint_library().find("sensor.camera.rgb")
        blueprint.set_attribute("image_size_x", "1280")
        blueprint.set_attribute("image_size_y", "720")
        camera = world.spawn_actor(blueprint, carla.Transform(carla.Location(x=1.5, z=2.2)), attach_to=ego)
        camera.listen(lambda image: images.append(image.frame))

    def run(steps):
        start = time.perf_counter()
        for _ in range(steps):
            world.tick()
            [(actor.id, actor.get_transform().location.x, actor.get_velocity().x) for actor in world.get_snapshot()]
            ego.apply_control(carla.VehicleControl(throttle=0.3))
        return steps / (time.perf_counter() - start)

    run(20 if camera else 100)
    rates = [run(40 if camera else 200) for _ in range(3)]
    moving = sum(car.get_velocity().length() > 0.5 for car in cars)  # reads 0 for a car without physics
    print(f"step {step_s} others {len(cars)} moving {moving} steps/s {' '.join(f'{r:.1f}' for r in rates)} "
          f"x real time {sorted(rates)[1] * step_s:.1f} images {len(images)}", flush=True)
    if camera:
        camera.stop()
        camera.destroy()
    client.apply_batch_sync([carla.command.DestroyActor(actor) for actor in [*cars, ego]], True)


for step_s in map(float, options.step.split(",")):
    for others in map(int, options.others.split(",")):
        measure(others, step_s)
settings = world.get_settings()
settings.synchronous_mode = False
world.apply_settings(settings)
