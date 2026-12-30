"""Many cars at real places stepped by one call of the library, on several threads, behind gymnasium's vector interface."""
from __future__ import annotations

import os
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy

import numpy as np
from gymnasium.vector import AutoresetMode, VectorEnv
from gymnasium.vector.utils import batch_space, iterate

from . import direct as core
from .env import JunctionEnv


class DirectVectorEnv(VectorEnv):
    """One car per entry of `places`; the rest of the arguments are those of JunctionEnv. The observations of all cars are written into one
    block of arrays. A car whose episode is over starts anew on its next step (gymnasium's NEXT_STEP), as in SyncVectorEnv, and
    everything returned is what SyncVectorEnv over JunctionEnv returns.

    prepared: directories or stored places made beforehand (JunctionEnv), one per car; `places` may then be left out.
    copy False: the arrays returned are the block itself, which the next step overwrites.
    """

    metadata = {"render_modes": [], "autoreset_mode": AutoresetMode.NEXT_STEP}

    def __init__(self, places: list[dict] | None = None, *, threads: int | None = None, copy: bool = True, raw_obs: bool = False,
                 prepared: list | None = None, **options):
        if places is None and prepared is None:
            raise ValueError("give places or prepared")
        places = [None] * len(prepared) if places is None else places
        prepared = [None] * len(places) if prepared is None else prepared
        if len(places) != len(prepared):
            raise ValueError(f"{len(prepared)} prepared directories for {len(places)} places")
        self.num_envs, self.copy = len(places), copy
        self.threads = threads or min(self.num_envs, os.cpu_count() or 1)
        self.envs = [JunctionEnv(place=place, direct=True, raw_obs=raw_obs, prepared=ready, **options) for place, ready in zip(places, prepared)]
        self.single_observation_space, self.single_action_space = self.envs[0].observation_space, self.envs[0].action_space
        self.observation_space = batch_space(self.single_observation_space, self.num_envs)
        self.action_space = batch_space(self.single_action_space, self.num_envs)
        self._block = {name: np.zeros(space.shape, dtype=space.dtype) for name, space in self.observation_space.items()}
        packages = core.Packages(self.envs[0].node, self.envs[0].timeout_s)  # one Node process for all
        for at, env in enumerate(self.envs):
            env._arrays = {name: array[at] for name, array in self._block.items()}
            env._packages = env._stored or packages
        self._over = np.zeros(self.num_envs, dtype=bool)
        self._pool = ThreadPoolExecutor(self.threads)

    def _observations(self):
        return deepcopy(self._block) if self.copy else self._block

    def reset(self, *, seed=None, options=None):
        seeds = seed if isinstance(seed, (list, tuple)) else [None if seed is None else seed + at for at in range(self.num_envs)]
        if options:
            raise ValueError("reset takes no options here: every car starts anew")
        if len(seeds) != self.num_envs:
            raise ValueError(f"{len(seeds)} seeds for {self.num_envs} environments")
        infos = {}
        for at, info in enumerate(self._start(range(self.num_envs), seeds)):
            infos = self._add_info(infos, info, at)
        self._over[:] = False
        return self._observations(), infos

    def _start(self, which, seeds) -> list[dict]:
        """Resets those cars: the places one after another through Node, the runs up to the cars' entries on threads."""
        return [info for _, info in self._pool.map(lambda pair: self.envs[pair[0]].reset(seed=pair[1]), zip(which, seeds))]

    def step(self, actions):
        actions = list(iterate(self.action_space, actions))
        rewards = np.zeros(self.num_envs, dtype=np.float64)
        terminated, truncated = np.zeros(self.num_envs, dtype=bool), np.zeros(self.num_envs, dtype=bool)
        over, going = np.flatnonzero(self._over), np.flatnonzero(~self._over)
        rows = dict(zip(over, self._start(over, [None] * len(over)))) if len(over) else {}
        asked = [self.envs[at]._payload(actions[at]) for at in going]
        failures = core.step_many([self.envs[at]._drive for at in going], [core.action_of(payload) for payload, _ in asked], self.threads)
        for failure in failures:
            if failure is not None:
                raise failure
        for at, (_, note) in zip(going, asked):
            env = self.envs[at]
            rewards[at], terminated[at], truncated[at], rows[at] = env._stepped(env._direct_reply(), note)
        infos = {}
        for at in range(self.num_envs):
            infos = self._add_info(infos, rows[at], at)
        self._over = terminated | truncated
        return self._observations(), rewards, terminated.copy(), truncated.copy(), infos

    def close_extras(self, **_):
        self._pool.shutdown()
        for env in self.envs:
            env.close()
