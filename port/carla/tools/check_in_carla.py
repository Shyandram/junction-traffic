# Checks an export inside a running CARLA (0.9.15): loads map.xodr, checks every 10th trajectory sample against CARLA's own
# road network (on a driving lane, heading within 15 deg off junctions), and saves a top-down screenshot of the middle tick.
# Usage: python3 check_in_carla.py EXPORT_DIR PORT SCREENSHOT.png
import json, math, sys, time, queue
import carla
sys.path.insert(0, __import__("os").path.join(__import__("os").path.dirname(__file__), ".."))
import replay as R  # uses the bridge's own frame conversion
d = sys.argv[1]; port = int(sys.argv[2]); shot = sys.argv[3]
client = carla.Client("127.0.0.1", port); client.set_timeout(120)
xodr = open(f"{d}/map.xodr").read()
t0 = time.time()
world = client.generate_opendrive_world(xodr, carla.OpendriveGenerationParameters(2.0, 50.0, 1.0, 0.6, True, True, False))
cmap = world.get_map()
print("map loaded", cmap.name, f"{time.time()-t0:.1f}s", "waypoints", len(cmap.generate_waypoints(5.0)))
tr = json.load(open(f"{d}/trajectories.json"))
cols = tr["columns"]; ix = {c: i for i, c in enumerate(cols)}
n = on = head_ok = head_n = none = 0; worst = 0.0; worst_h = 0.0
for k, tick in enumerate(tr["ticks"]):
    if k % 10: continue
    rows = tick["a"]
    for row in rows:
        tf = R.to_carla_transform(row[ix["x_m"]], row[ix["y_m"]], row[ix["z_m"]], row[ix["yaw_rad"]], row[ix["pitch_rad"]], row[ix["roll_rad"]]) if hasattr(R, "to_carla_transform") else None
        loc = tf.location
        wp = cmap.get_waypoint(loc, project_to_road=True, lane_type=carla.LaneType.Driving)
        n += 1
        if wp is None: none += 1; continue
        dist = math.hypot(loc.x - wp.transform.location.x, loc.y - wp.transform.location.y)
        worst = max(worst, dist - wp.lane_width / 2)
        if dist <= wp.lane_width / 2 + 0.25: on += 1
        if not wp.is_junction and row[ix["speed_mps"]] > 1.0:
            dh = abs((tf.rotation.yaw - wp.transform.rotation.yaw + 180) % 360 - 180)
            head_n += 1; worst_h = max(worst_h, dh)
            if dh <= 15: head_ok += 1
            else: print(f"heading over 15 deg: tick {tick['tick']} {row[0]} yaw {tf.rotation.yaw:.1f} lane {wp.transform.rotation.yaw:.1f} diff {dh:.1f} road {wp.road_id}/{wp.lane_id} off-centre {dist:.2f} m")
print(json.dumps({"samples": n, "on_lane": on, "no_waypoint": none, "worst_excess_m": round(worst, 3), "heading_checked": head_n, "heading_within_15deg": head_ok, "worst_heading_deg": round(worst_h, 1)}))
# screenshot: spawn the actors of the middle tick, camera straight down
settings = world.get_settings(); settings.synchronous_mode = True; settings.fixed_delta_seconds = 0.05; world.apply_settings(settings)
bp = world.get_blueprint_library()
mid = tr["ticks"][len(tr["ticks"]) // 2]; rows = mid["a"]
actors = []
for row in rows:
    tf = R.to_carla_transform(row[ix["x_m"]], row[ix["y_m"]], row[ix["z_m"]], row[ix["yaw_rad"]], 0, 0)
    # same as replay.py: spawn in a private slot below the map, then move onto the pose (physics off)
    parked = carla.Transform(carla.Location(x=len(actors) * 20.0, y=0.0, z=R.PARK_Z_M), tf.rotation)
    a = world.try_spawn_actor(bp.find("vehicle.tesla.model3"), parked)
    if a: a.set_simulate_physics(False); a.set_transform(tf); actors.append(a)
xs = [w.transform.location.x for w in cmap.generate_waypoints(5.0)]; ys = [w.transform.location.y for w in cmap.generate_waypoints(5.0)]
cx, cy = (min(xs)+max(xs))/2, (min(ys)+max(ys))/2; span = max(max(xs)-min(xs), max(ys)-min(ys))
cam_bp = bp.find("sensor.camera.rgb"); cam_bp.set_attribute("image_size_x", "1280"); cam_bp.set_attribute("image_size_y", "960"); cam_bp.set_attribute("fov", "90")
cam = world.spawn_actor(cam_bp, carla.Transform(carla.Location(cx, cy, span * 0.6 + 20), carla.Rotation(pitch=-90)))
q = queue.Queue(); cam.listen(q.put)
for _ in range(5): world.tick()
img = q.get(timeout=30); img.save_to_disk(shot)
print("spawned", len(actors), "of", len(rows), "screenshot", shot)
cam.stop(); cam.destroy()
for a in actors: a.destroy()
settings.synchronous_mode = False; world.apply_settings(settings)
