"""The direct path (junction_gym/direct.py) against the server's, at a small place. All places: port/measure/av_direct_equal.py.
Needs gymnasium, numpy, JUNCTION_CORE_CLI with junction_drive.so beside it, and Node 24."""
import json
import os
import pickle
import shutil
import subprocess
import sys
import threading
from pathlib import Path

import numpy as np
import pytest

gymnasium = pytest.importorskip("gymnasium")
from gymnasium.utils.env_checker import check_env  # noqa: E402
from gymnasium.vector import AutoresetMode, SyncVectorEnv  # noqa: E402

PYTHON_ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(PYTHON_ROOT), str(PYTHON_ROOT.parent / "measure")]
from av_direct_equal import compare, same  # noqa: E402
from junction_gym import JunctionPortError, direct  # noqa: E402
from junction_gym.env import ACTION_MODES, JunctionEnv, default_node  # noqa: E402
from junction_gym.vector import DirectVectorEnv  # noqa: E402

pytestmark = pytest.mark.skipif(not os.environ.get("JUNCTION_CORE_CLI"), reason="needs JUNCTION_CORE_CLI")

PILSEN = {"id": "place-chicago-pilsen", "traffic": "quiet", "entry_time_s": 30, "duration_s": 60}


@pytest.fixture(scope="module")
def pilsen():
    packages = direct.Packages(default_node())
    with packages.make(PILSEN) as directory:
        yield directory
    packages.close()


@pytest.mark.parametrize("mode", ACTION_MODES)
def test_the_same_as_the_server(mode):
    row = compare({**PILSEN, "visibility": True, "pedestrians": "many"}, mode, 2, 300)
    assert "difference" not in row, row["difference"]
    assert row["steps"] > 100 and row["bytes"] > 100000


def test_a_collision_ends_both_alike():
    for seed in range(1, 21):
        row = compare({**PILSEN, "traffic": "peak", "entry_time_s": 120, "duration_s": 200}, "target_speed", seed, 900, end_on_collision=True)
        assert "difference" not in row, row["difference"]
        if row.get("end") == "ego_collision":
            return
    pytest.fail("no collision in 20 seeds")


def test_check_env():
    env = JunctionEnv(place=PILSEN, direct=True, action_mode="acceleration_lateral")
    try:
        check_env(env)
    finally:
        env.close()


def arrays(rows=8):
    space = JunctionEnv(place=PILSEN, max_objects=rows).observation_space
    return {name: np.zeros(box.shape, box.dtype) for name, box in space.items()}


def test_wrong_input_is_an_exception(pilsen, tmp_path):
    with pytest.raises(JunctionPortError):
        direct.Drive(tmp_path)  # no place there
    with pytest.raises(JunctionPortError):
        direct.Drive(pilsen, radius_m=float("nan"))
    drive = direct.Drive(pilsen)
    with pytest.raises(JunctionPortError, match="protocol"):
        drive.step(direct.Action())
    good = arrays()
    for wrong in ({**good, "ego": np.zeros(15)}, {**good, "own": np.zeros(4, np.float32)}, {**good, "route": np.zeros((21, 4), np.float32)[:, ::2]},
                  {**good, "objects": np.zeros((7, 15), np.float32)}, {**good, "light": [0.0] * 7}, {"ego": good["ego"]}):
        with pytest.raises(ValueError):
            drive.reset(wrong)
    fixed = np.zeros(15, np.float32)
    fixed.flags.writeable = False
    with pytest.raises(ValueError):
        drive.reset({**good, "ego": fixed})
    drive.reset(good)
    assert good["ego"].any()
    for payload in ({"target_speed_mps": float("nan")}, {"target_speed_mps": -1.0}, {"acceleration_mps2": 1.0, "max_speed_mps": 1.0},
                    {"lateral_target_m": 8.0}, {"throttle": 0.5}, {"lane_change_zone_id": "nowhere"}, {"lane_change_side": 3}, {"horn": 1}):
        with pytest.raises(JunctionPortError, match="invalid_action"):
            drive.step(direct.action_of(payload))
    assert drive.step(direct.Action()).tick == 1, "a refused action takes no step"
    with pytest.raises(ValueError):
        direct.step_many([drive, drive], [direct.Action()] * 2, 2)
    drive.close()
    drive.close()
    with pytest.raises(JunctionPortError, match="closed"):
        drive.step(direct.Action())


def test_frame_and_scene_are_the_cores_own_and_asking_changes_nothing(pilsen):
    drives = [direct.Drive(pilsen, hashes=True) for _ in range(2)]
    asked, other = drives
    first = [drive.reset().world_tick for drive in drives][0]
    frames = [asked.frame()]
    for _ in range(100):
        for drive in drives:
            drive.step(direct.Action())
        frames.append(asked.frame())
        assert asked.frame() == frames[-1] and asked.reply() == other.reply()
    # The core by itself, told nothing of the car.
    ticks = "".join(json.dumps({"target_tick": tick}) + "\n" for tick in range(1, first + 101))
    out = subprocess.run([os.environ["JUNCTION_CORE_CLI"], pilsen, "--stdin-actions", "--driven", "ego"], input=ticks, capture_output=True, text=True)
    lines = [line for line in out.stdout.splitlines() if '"type":"frame"' in line]
    assert lines[first:first + 101] == frames
    assert out.stdout.splitlines()[0] == asked.scene()
    for drive in drives:
        drive.close()
    with pytest.raises(JunctionPortError):
        asked.frame()


def test_a_drive_takes_one_thread_at_a_time(pilsen):
    drive, refused = direct.Drive(pilsen), []
    drive.reset()

    def go():
        for _ in range(50):
            try:
                drive.step(direct.Action())
            except JunctionPortError as error:
                refused.append(error.code)

    threads = [threading.Thread(target=go) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert set(refused) <= {"protocol"}
    assert drive.step(direct.Action()).tick == 201 - refused.count("protocol")
    drive.close()


def alike(a, b):
    """Stacked info: arrays of numbers to the last bit, others by their values."""
    if isinstance(a, dict):
        return a.keys() == b.keys() and all(alike(a[key], b[key]) for key in a)
    return a.dtype == b.dtype and (a.tolist() == b.tolist() if a.dtype == object else same(a, b))


@pytest.mark.parametrize("mode", ["acceleration_lateral", "pedals"])
def test_the_vector_environment_is_many_single_ones(mode):
    # A run goes on for 180 s after its demand ends: these cars have 25 s, so each starts anew twice.
    places = [{**PILSEN, "entry_time_s": 200, "duration_s": 45, "seed": seed, "traffic": traffic} for seed, traffic in ((1, "quiet"), (2, "normal"), (3, "none"))]
    options = {"action_mode": mode, "raw_obs": False, "end_on_collision": True}
    one = SyncVectorEnv([lambda place=place: JunctionEnv(place=place, **options) for place in places], autoreset_mode=AutoresetMode.NEXT_STEP)
    many = DirectVectorEnv(places, threads=3, hashes=True, **options)
    try:
        assert one.observation_space == many.observation_space and one.action_space == many.action_space
        assert one.metadata["autoreset_mode"] == many.metadata["autoreset_mode"]
        said = [env.reset(seed=[5, None, 7]) for env in (one, many)]
        one.action_space.seed(4)
        starts = 0
        for _ in range(700):
            infos = [{key: value for key, value in rows[-1].items() if "episode_id" not in key} for rows in said]
            assert infos[0].keys() == infos[1].keys()
            assert {key: (infos[0][key], infos[1][key]) for key in infos[0] if not alike(infos[0][key], infos[1][key])} == {}
            assert same(dict(said[0][0]), dict(said[1][0])) and all(same(a, b) for a, b in zip(said[0][1:-1], said[1][1:-1]))
            starts += "place" in infos[0]
            action = one.action_space.sample()
            if mode == "pedals":
                action[:, 0], action[:, 1:] = 0, (0.8, 0)  # straight on, until something ends it
            said = [env.step(action) for env in (one, many)]
        assert starts > 2, "no car started anew by itself"
    finally:
        one.close()
        many.close()


@pytest.fixture(scope="module")
def ready(tmp_path_factory):
    """Pilsen with seeds 3 and 4, prepared beforehand; the seeds' directories."""
    to = tmp_path_factory.mktemp("prepared")
    subprocess.run([default_node(), direct.PACKAGER, "--many", json.dumps({**PILSEN, "seed": [3, 4]}), to], check=True, capture_output=True)
    return [to / PILSEN["id"] / f"seed-{seed}" for seed in (3, 4)]


def drive_through(env, steps=300, **reset):
    """Everything an environment says, as text: of a reset, the steps to the end, and a second run without a seed."""
    said = []
    for again in ({}, reset)[::-1]:
        obs, info = env.reset(**again)
        for step in range(steps):
            said.append(repr(({key: value.tobytes() for key, value in obs.items()}, info)))
            obs, *told, info = env.step([0.0, 0.4, 0.0])
            said.append(repr(told))
            if any(told[1:3]):
                break
    return said


def test_a_prepared_place_is_the_same_without_node(ready, tmp_path):
    usual = JunctionEnv(place={**PILSEN, "seed": 3}, direct=True, action_mode="pedals", hashes=True)
    try:
        expected = drive_through(usual)
    finally:
        usual.close()
    assert len(expected) > 100
    script = tmp_path / "drive.py"
    script.write_text(f"""import pickle, shutil, sys
sys.path[:0] = {[str(PYTHON_ROOT), str(PYTHON_ROOT / "tests")]!r}
assert shutil.which("node") is None
from junction_gym.env import JunctionEnv
from test_direct import drive_through
env = JunctionEnv(direct=True, prepared={str(ready[0])!r}, action_mode="pedals", hashes=True)
pickle.dump(drive_through(env, seed=3), open({str(tmp_path / "said")!r}, "wb"))
env.close()
""")
    without = {key: value for key, value in os.environ.items() if key != "JUNCTION_NODE"} | {"PATH": str(tmp_path)}
    done = subprocess.run([sys.executable, script], env=without, capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    assert pickle.loads((tmp_path / "said").read_bytes()) == expected


def test_a_prepared_place_is_refused_for_anything_else(ready, tmp_path, monkeypatch):
    def refused(why, prepared=ready[0], **options):
        with pytest.raises(JunctionPortError, match=why) as error:
            JunctionEnv(direct=True, prepared=prepared, **options)
        assert error.value.code == "prepared"

    JunctionEnv(direct=True, prepared=ready[0], place={**PILSEN, "pedestrians": "none", "visibility": False}).close()  # what is not named is its default
    for other, why in (({"id": "place-a05"}, 'id "place-chicago-pilsen", not "place-a05"'), ({"seed": 4}, "seed 3, not 4"),
                       ({"traffic": "peak"}, 'traffic "quiet", not "peak"'), ({"entry": "a"}, 'entry nothing, not "a"'),
                       ({"visibility": True}, "visibility false, not true"), ({"duration_s": 61}, "duration_s 60, not 61")):
        refused(why, place={**PILSEN, **other})
    refused("entry_time_s 30, not nothing", place={key: value for key, value in PILSEN.items() if key != "entry_time_s"})
    env = JunctionEnv(direct=True, prepared=ready[0])
    env.reset()
    with pytest.raises(JunctionPortError, match="seed 3, not 9"):
        env.reset(seed=9)
    env.step(2)  # the drive it had goes on
    env.close()

    refused("no readable prepared.json", prepared=tmp_path)
    copy = tmp_path / "copy"
    shutil.copytree(ready[0], copy)
    held = json.loads((copy / "prepared.json").read_text())
    assert held["program"]["port/place.mjs"] and any(name.endswith("place-chicago-pilsen/osm.json") for name in held["program"])
    (copy / "prepared.json").write_text(json.dumps({**held, "program": {**held["program"], "port/place.mjs": "0" * 64}}))
    refused(r"another version of the program or of the place \(port/place.mjs not", prepared=copy)
    (copy / "prepared.json").write_text(json.dumps({**held, "format": "junction-prepared-v0"}))
    refused("format", prepared=copy)
    (copy / "prepared.json").write_text(json.dumps(held))
    (copy / "map.json").write_text("{}")
    refused("not whole: map.json", prepared=copy)

    with pytest.raises(ValueError, match="direct=True"):
        JunctionEnv(prepared=ready[0])
    monkeypatch.delenv("JUNCTION_NODE", raising=False)
    monkeypatch.setenv("PATH", str(tmp_path))
    with pytest.raises(ValueError, match="cameras need Node and a browser"):
        JunctionEnv(direct=True, prepared=ready[0], cameras=[{"name": "road"}])
    with pytest.raises(ValueError, match="no Node"):
        JunctionEnv(direct=True, place=PILSEN)


@pytest.fixture(scope="module")
def stored(tmp_path_factory):
    if not os.environ.get("JUNCTION_PLACE"):
        pytest.skip("needs JUNCTION_PLACE")
    path = tmp_path_factory.mktemp("stored") / "pilsen.place"
    subprocess.run([default_node(), direct.PACKAGER.with_name("place-kit.mjs"), json.dumps(PILSEN), path], check=True, capture_output=True)
    return path


def test_a_stored_place_opens_with_any_seed_without_node(stored, tmp_path, monkeypatch):
    places = [{**PILSEN, "seed": seed, "visibility": seed == 5} for seed in (3, 5)]
    expected = []
    for place in places:
        usual = JunctionEnv(place=place, direct=True, action_mode="pedals", hashes=True)
        expected.append(drive_through(usual))
        usual.close()
    monkeypatch.delenv("JUNCTION_NODE", raising=False)
    monkeypatch.setenv("PATH", str(tmp_path))
    for place, said in zip(places, expected):
        env = JunctionEnv(direct=True, prepared=stored, place=place, action_mode="pedals", hashes=True)
        assert drive_through(env) == said
        env.close()
    both = DirectVectorEnv(prepared=[stored, stored], places=places)
    both.reset()
    both.close()
    env = JunctionEnv(direct=True, prepared=stored)
    env.reset(seed=3)
    env.step(2)
    env.close()

    def refused(why, code="prepared", path=stored, **place):
        env = JunctionEnv(direct=True, prepared=path, place=place)
        with pytest.raises(JunctionPortError, match=why) as error:
            env.reset()
        assert error.value.code == code
        env.close()

    refused("(?s)it holds traffic \"quiet\", not \"peak\".*node port/place-kit.mjs '.*\"traffic\":\"peak\"", traffic="peak")
    refused("nowhere is not a lane of this place", "invalid_request", entry="nowhere")
    bad = tmp_path / "bad.place"
    bad.write_bytes(stored.read_bytes()[:-1])
    refused("(?s)damaged or not whole.*node port/place-kit.mjs", path=bad)
    bad.write_text("{}")
    with pytest.raises(JunctionPortError, match="not a stored place"):
        JunctionEnv(direct=True, prepared=bad)


def test_prepared_places_side_by_side(ready):
    many, usual = DirectVectorEnv(prepared=ready), DirectVectorEnv([{**PILSEN, "seed": seed} for seed in (3, 4)])
    try:
        said = [env.reset(seed=[3, 4])[0] for env in (many, usual)]
        for _ in range(50):
            assert same(*map(dict, said))
            said = [env.step(np.array([0, 0]))[0] for env in (many, usual)]
    finally:
        many.close()
        usual.close()


def test_alone_beside_others_and_again_and_again():
    """drive_test.cpp: the same alone, on threads and stepped together; the memory of a thousand openings."""
    program = Path(os.environ["JUNCTION_CORE_CLI"]).with_name("junction_drive_test")
    packages = direct.Packages(default_node())
    made = [packages.make({**PILSEN, "seed": seed, "traffic": "normal", "visibility": seed % 2 == 0}) for seed in (1, 2, 3, 4)]
    try:
        out = subprocess.run([program, "300", "1000", *(one.name for one in made)], capture_output=True, text=True, timeout=600)
        assert out.returncode == 0, out.stderr
        said = json.loads(out.stdout)
        assert said["kb_after"] - said["kb_at_tenth"] < 5000, said
    finally:
        packages.close()
        for one in made:
            one.cleanup()
