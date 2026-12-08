"""Minimal stand-in for the `carla` module, for testing replay.py's control flow without a CARLA server. Records every call."""
LOG = []


class Location:
    def __init__(self, x=0.0, y=0.0, z=0.0):
        self.x, self.y, self.z = x, y, z


class Rotation:
    def __init__(self, pitch=0.0, yaw=0.0, roll=0.0):
        self.pitch, self.yaw, self.roll = pitch, yaw, roll


class Transform:
    def __init__(self, location=None, rotation=None):
        self.location, self.rotation = location or Location(), rotation or Rotation()


class OpendriveGenerationParameters:
    def __init__(self, **kw):
        self.__dict__.update(kw)


class WorldSettings:
    def __init__(self):
        self.synchronous_mode = False
        self.fixed_delta_seconds = 0.0


class BoundingBox:
    def __init__(self, location, extent):
        self.location, self.extent = location, extent


class Actor:
    def __init__(self, bp, transform, serial):
        self.bp, self.serial, self.transform = bp, serial, transform
        # like CARLA 0.9.15: vehicles have the origin at the bottom of the box, walkers in the middle of the body
        half = 0.9 if str(bp).startswith("walker.") else 0.75
        self.bounding_box = BoundingBox(Location(0.0, 0.0, 0.0 if str(bp).startswith("walker.") else half), Location(2.0, 1.0, half))
        self.physics = True
        self.alive = True

    def set_simulate_physics(self, enabled=True):
        self.physics = enabled
        LOG.append(("set_simulate_physics", self.serial, enabled))

    def set_transform(self, transform):
        self.transform = transform
        LOG.append(("set_transform", self.serial, transform.location.x, transform.location.y, transform.location.z, transform.rotation.yaw))

    def destroy(self):
        self.alive = False
        LOG.append(("destroy", self.serial))
        return True


class Spectator(Actor):
    def __init__(self):
        super().__init__("spectator", Transform(), 0)


class Library:
    def __init__(self, ids):
        self.ids = ids

    def find(self, id):
        if id not in self.ids:
            raise IndexError(id)
        return id

    def filter(self, pattern):
        return [i for i in self.ids if pattern in i]


class World:
    def __init__(self, ids):
        self.settings = WorldSettings()
        self.library = Library(ids)
        self.spectator = Spectator()
        self.serial = 0
        self.frame = 0

    def get_settings(self):
        s = WorldSettings()
        s.synchronous_mode, s.fixed_delta_seconds = self.settings.synchronous_mode, self.settings.fixed_delta_seconds
        return s

    def apply_settings(self, s):
        self.settings = s
        LOG.append(("apply_settings", s.synchronous_mode, s.fixed_delta_seconds))

    def get_blueprint_library(self):
        return self.library

    def get_spectator(self):
        return self.spectator

    def try_spawn_actor(self, bp, transform):
        self.serial += 1
        LOG.append(("try_spawn_actor", bp, transform.location.x, transform.location.y, transform.location.z))
        return Actor(bp, transform, self.serial)

    def tick(self):
        self.frame += 1
        LOG.append(("tick", self.frame))
        return self.frame


# blueprint ids available in the fake server (everything replay.py maps, except bicycle which is left out to test the warning path)
IDS = ["vehicle.tesla.model3", "vehicle.kawasaki.ninja", "vehicle.mitsubishi.fusorosa", "vehicle.carlamotors.carlacola",
       "vehicle.carlamotors.european_hgv", "walker.pedestrian.0001", "vehicle.audi.tt"]


class Client:
    def __init__(self, host, port):
        LOG.append(("Client", host, port))
        self.world = World(IDS)

    def set_timeout(self, t):
        LOG.append(("set_timeout", t))

    def generate_opendrive_world(self, opendrive, parameters=None, reset_settings=True):
        LOG.append(("generate_opendrive_world", len(opendrive), opendrive.lstrip().startswith("<?xml"), parameters.vertex_distance))
        return self.world

    def start_recorder(self, filename, additional_data=False):
        LOG.append(("start_recorder", filename, additional_data))

    def stop_recorder(self):
        LOG.append(("stop_recorder",))
