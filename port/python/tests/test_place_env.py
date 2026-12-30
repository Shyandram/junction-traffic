"""junction_gym at real places: ways to act, observation arrays, incidents and parallel runs. Needs gymnasium, numpy,
JUNCTION_CORE_CLI and Node 24."""
import functools
import os
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import pytest

gymnasium = pytest.importorskip("gymnasium")
from gymnasium.utils.env_checker import check_env  # noqa: E402
from gymnasium.vector import AsyncVectorEnv  # noqa: E402
from gymnasium.vector.vector_env import VectorEnv  # noqa: E402

PYTHON_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PYTHON_ROOT))
sys.path.insert(0, str(PYTHON_ROOT / "examples"))
import junction_gym  # noqa: E402
from junction_gym.env import (ACTION_MODES, CHANGE_LEFT, CHANGE_RIGHT, INCIDENTS, KEEP_LANE, LEADER_FEATURES,  # noqa: E402
                              OWN_FEATURES, ROUTE_POINTS)

pytestmark = pytest.mark.skipif(not os.environ.get("JUNCTION_CORE_CLI"), reason="needs JUNCTION_CORE_CLI")

PILSEN = {"id": "place-chicago-pilsen", "traffic": "quiet", "entry_time_s": 30, "duration_s": 60}


def make(mode, place=PILSEN, **options):
    return junction_gym.make(place=place, action_mode=mode, node=os.environ.get("JUNCTION_NODE"), **options)


@pytest.mark.parametrize("mode", ACTION_MODES)
def test_check_env(mode):
    env = make(mode, place={**PILSEN, "visibility": True})
    try:
        check_env(env.unwrapped)
    finally:
        env.close()


@pytest.mark.parametrize("mode", ["target_speed", "acceleration", "acceleration_lateral", "pedals"])
def test_each_mode_moves_the_car_its_way(mode):
    env = make(mode, place={**PILSEN, "traffic": "none"})
    try:
        env.reset(seed=3)
        action = {"target_speed": np.float32([3.0]), "acceleration": np.float32([-99.0]),
                  "acceleration_lateral": {"acceleration": np.float32([0.5]), "lateral": np.float32([1.0]), "lane_change": 1},
                  "pedals": np.float32([0.0, 0.0, 1.0])}[mode]
        if mode == "acceleration_lateral":  # a change asked for where there is none: noted, and no lateral target with it
            info = env.step(action)[4]
            assert "no lane_change_options" in info["action_note"] and info["applied"]["requested_lateral_offset_m"] is None
            action = {**action, "lane_change": 0}
        for _ in range(30):
            obs, _, _, _, info = env.step(action)
        applied = info["applied"]
        speed = obs["own"][OWN_FEATURES.index("speed_mps")]
        if mode == "target_speed":
            assert applied["requested_target_speed_mps"] == 3 and abs(speed - 3) < 0.05
        elif mode == "acceleration":
            assert applied["requested_acceleration_mps2"] == -8 and speed == 0
        elif mode == "acceleration_lateral":
            assert applied["requested_acceleration_mps2"] == 0.5
            assert obs["own"][OWN_FEATURES.index("lateral_offset_m")] > 0.1
        else:
            assert applied["brake"] == 1 and speed == 0
    finally:
        env.close()


def test_observation_arrays():
    env = make("pedals", place={**PILSEN, "traffic": "none"})
    try:
        obs, info = env.reset(seed=3)
        assert env.observation_space.contains(obs)
        points = obs["route"][obs["route_mask"] == 1]
        assert len(points) == ROUTE_POINTS
        # The first point is beside the car; the rest are 5 m apart along the route, across joins too.
        assert abs(points[0][0]) < 0.5 and abs(points[0][1] + obs["own"][OWN_FEATURES.index("lateral_offset_m")]) < 0.2
        gaps = np.linalg.norm(np.diff(points, axis=0), axis=1)
        assert (gaps < 5.05).all() and (gaps > 4.0).all(), gaps
        assert obs["speed_limit"][0] == 1 and obs["speed_limit"][1] > 5
        assert obs["junction"][0] == 1
        assert obs["light"].tolist() == [0.0] * len(obs["light"]), "no light in Pilsen's first view: absent is all zeros"
        assert not any(info[kind] for kind in INCIDENTS) and info["incidents"] == ()
        assert info["judged"] == (), "nothing has been judged at reset"
        info = env.step(np.float32([0, 0, 0]))[4]
        assert "right_of_way" in info["judged"]
    finally:
        env.close()


def test_unseen_vehicles_are_left_out_or_marked():
    place = {**PILSEN, "traffic": "peak", "entry_time_s": 120, "duration_s": 200, "visibility": True}
    envs = [make("target_speed", place=place, unseen=unseen) for unseen in ("omit", "mark")]
    try:
        obs = [env.reset(seed=1)[0] for env in envs]
        marked = 0
        for _ in range(300):
            steps = [env.step(np.float32([0.0])) for env in envs]
            (omit, *_), (mark, _, terminated, truncated, info) = steps
            hidden = [o for o in info["obs"]["objects"] if not o["visible"]]
            marked += len(hidden)
            assert omit["objects_visible"].sum() == omit["objects_mask"].sum()
            assert mark["objects_mask"].sum() - mark["objects_visible"].sum() == len(hidden)
            leader = info["obs"]["route"]["leader"]
            if leader and any(o["id"] == leader["id"] for o in hidden):
                assert omit["leader"][LEADER_FEATURES.index("present")] == 0
            if marked and (terminated or truncated):
                break
        assert marked > 0, "nothing was ever hidden"
    finally:
        for env in envs:
            env.close()


def test_a_deliberate_crash_is_reported_and_may_go_on():
    place = {**PILSEN, "traffic": "peak", "entry_time_s": 120, "duration_s": 260}
    for end in (True, False):
        env = make("target_speed", place=place, end_on_collision=end)
        try:
            for seed in range(1, 21):
                env.reset(seed=seed)
                terminated = truncated = hit = False
                while not (terminated or truncated or hit):
                    _, _, terminated, truncated, info = env.step(np.float32([25.0]))
                    hit = info["collision"]
                if hit:
                    break
            assert hit, "no collision in 20 seeds"
            assert terminated == end
            if not end:
                for _ in range(100):
                    obs, _, terminated, truncated, info = env.step(np.float32([25.0]))
                    assert env.observation_space.contains(obs)
                    if terminated or truncated:
                        break
        finally:
            env.close()


def test_unseeded_resets_after_a_seed_draw_new_seeds():
    env = make("target_speed", place={**PILSEN, "traffic": "none", "seed": 5})
    try:
        assert env.reset()[1]["seed"] == 5
        env.reset(seed=7)
        first = env.reset()[1]["seed"], env.reset()[1]["seed"]
        env.reset(seed=7)
        assert (env.reset()[1]["seed"], env.reset()[1]["seed"]) == first and first[0] != first[1]
    finally:
        env.close()


def test_info_stacks_when_a_value_is_sometimes_none():
    """gymnasium's own stacking, on the infos two environments could give in either order."""
    infos = []
    env = make("acceleration", place={**PILSEN, "traffic": "none"})
    try:
        env.reset(seed=3)
        infos.append(env.step(np.float32([0]))[4])
    finally:
        env.close()
    changed = dict(infos[0])
    changed["applied"] = type(infos[0]["applied"])({**infos[0]["applied"], "lane_change_request": {"status": "started"}})
    changed["obs"] = type(infos[0]["obs"])({**infos[0]["obs"], "route": None, "ego": None})
    for pair in ((infos[0], changed), (changed, infos[0])):
        stacked, venv = {}, type("Two", (), {"num_envs": 2, "_add_info": VectorEnv._add_info})()
        for index, info in enumerate(pair):
            stacked = venv._add_info(stacked, info, index)
        assert [row["route"] is None for row in stacked["obs"]] == [info["obs"]["route"] is None for info in pair]


def test_environments_without_a_seed_drive_different_drives():
    venv = AsyncVectorEnv([functools.partial(make, "target_speed", place=PILSEN) for _ in range(3)])
    try:
        _, info = venv.reset()
        assert len(set(info["seed"].tolist())) == 3, info["seed"]
    finally:
        venv.close()


def test_a_lane_change_is_made_when_asked():
    # A lane at Hsinchu with a change on its way (found by trying the zones of the place).
    env = make("acceleration_lateral", place={"id": "hsinchu", "traffic": "quiet", "duration_s": 200, "entry_time_s": 30,
                                              "entry": "osm:289048414:3:0:backward:1"})
    try:
        obs, info = env.reset(seed=3)
        # A policy that always steers aside and simply asks for one side, then the other, without waiting to be offered.
        asked, status, done = False, None, False
        for step in range(900):
            change = KEEP_LANE if asked else (CHANGE_LEFT, CHANGE_RIGHT)[step // 100 % 2]
            speed = obs["own"][OWN_FEATURES.index("speed_mps")]
            obs, _, terminated, truncated, info = env.step({"acceleration": np.float32([1.0 if speed < 5 else 0.0]),
                                                            "lateral": np.float32([0.3]), "lane_change": change})
            if change != KEEP_LANE and "action_note" not in info:
                status = info["applied"]["lane_change_request"]["status"]
                asked = status == "started"
            done = done or any(event["type"] == "lane_change_end" for event in info["events"])
            if done or terminated or truncated:
                break
        assert asked and done, (status, done)
    finally:
        env.close()


def _actions(mode, count):
    rng = np.random.default_rng(0)
    if mode == "pedals":
        return [np.float32([rng.uniform(-0.02, 0.02), rng.uniform(0, 0.4), 0.0]) for _ in range(count)]
    return [np.float32([rng.uniform(2, 8)]) for _ in range(count)]


def _children(pid):
    """Every process below pid, found through /proc."""
    below = []
    for entry in Path("/proc").iterdir():
        if entry.name.isdigit():
            try:
                stat = (entry / "stat").read_text()
            except OSError:
                continue
            if int(stat.rsplit(")", 1)[1].split()[1]) == pid:
                below += [int(entry.name), *_children(int(entry.name))]
    return below


def _is_core(pid):
    try:
        return b"junction_core_cli" in Path(f"/proc/{pid}/cmdline").read_bytes()
    except OSError:
        return False


def _alive(pid):
    try:
        return Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0] != "Z"
    except OSError:
        return False


def _gone(pids, within_s):
    until = time.monotonic() + within_s
    while time.monotonic() < until:
        if not any(map(_alive, pids)):
            return True
        time.sleep(0.2)
    return False


@pytest.mark.parametrize("mode", ["target_speed", "pedals"])
def test_parallel_drives_are_the_drives_alone(mode):
    place = {**PILSEN, "entry_time_s": 30, "duration_s": 45}
    seeds, actions = (11, 12, 13), _actions(mode, 400)
    alone = []
    for seed in seeds:
        env = make(mode, place=place)
        try:
            env.reset(seed=seed)
            for step in range(4000):
                _, _, terminated, truncated, info = env.step(actions[step % len(actions)])
                if terminated or truncated:
                    break
            alone.append(info["episode_hashes"])
        finally:
            env.close()
    assert len({h["frames_sha256"] for h in alone}) == len(seeds), "separate seeds give separate drives"
    venv = AsyncVectorEnv([functools.partial(make, mode, place=place, raw_obs=raw) for raw in (True, True, True)])
    try:
        venv.reset(seed=11)  # 11, 12, 13
        hashes = [None] * len(seeds)
        for step in range(4000):
            _, _, terminated, truncated, info = venv.step(np.stack([actions[step % len(actions)]] * len(seeds)))
            for index in np.flatnonzero(terminated | truncated):
                if hashes[index] is None:
                    hashes[index] = {key: info["episode_hashes"][key][index] for key in alone[0]}
            if all(hashes):
                break
        assert hashes == alone
        for _ in range(3):  # past the end: each starts again on a new seed
            venv.step(np.stack([actions[0]] * len(seeds)))
        below = _children(os.getpid())
        assert len(below) >= 3 * len(seeds)
    finally:
        venv.close()
    assert _gone(below, 20), [pid for pid in below if _alive(pid)]


@pytest.mark.parametrize("when", ["between_steps", "during_reset"])
def test_a_killed_driver_leaves_no_process_behind(when):
    script = f"""
import sys, numpy as np
sys.path.insert(0, {str(PYTHON_ROOT)!r})
import junction_gym
env = junction_gym.make(place={{"id": "hsinchu", "traffic": "normal", "seed": 3}}, action_mode="target_speed")
if {when == "between_steps"}:
    env.reset()
    env.step(np.float32([1]))
    print("ready", flush=True)
    sys.stdin.read()
env.unwrapped._ensure_client()
print("ready", flush=True)
env.reset()
sys.stdin.read()
"""
    driver = subprocess.Popen([sys.executable, "-c", script], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    try:
        assert driver.stdout.readline().strip() == "ready"
        if when == "during_reset":  # until the core has started, inside the reset
            while not any(map(_is_core, _children(driver.pid))):
                assert driver.poll() is None
                time.sleep(0.05)
        below = _children(driver.pid)
        assert any(map(_is_core, below))
    finally:
        driver.kill()
        driver.wait()
    assert _gone(below, 120), [pid for pid in below if _alive(pid)]


def test_the_reference_driver_reaches_the_exit_on_an_empty_road():
    import drive_observed
    env = make("pedals", place={**PILSEN, "traffic": "none", "duration_s": 300})
    try:
        result = drive_observed.drive(env, 3)
    finally:
        env.close()
    assert result["end"] == "goal_reached", result
    assert not result["incidents"]["collision"] and not result["incidents"]["red_light"], result
