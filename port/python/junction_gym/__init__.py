"""junction_gym: Gymnasium wrapper over the junction-av-v1 stdio server (port/server.mjs).

``Client`` (the plain line client) needs only the standard library; the environment is loaded on first use, so that a
machine without gymnasium or numpy can still drive an episode.
"""
from .client import Client, JunctionPortError

__version__ = "0.1.0"
__all__ = ["Client", "EGO_FEATURES", "JunctionEnv", "JunctionPortError", "OBJECT_FEATURES", "make", "env"]


def __getattr__(name):
    if name in ("EGO_FEATURES", "OBJECT_FEATURES", "JunctionEnv", "make", "env"):
        from importlib import import_module
        module = import_module(".env", __name__)
        return module if name == "env" else getattr(module, name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
