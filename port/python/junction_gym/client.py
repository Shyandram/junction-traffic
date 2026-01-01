"""Line client for the junction-av-v1 stdio server (spec §5.1, port/server.mjs): one JSON request line, one reply line."""
from __future__ import annotations

import json
import queue
import subprocess
import threading
from collections import deque

_EOF = object()
# Error codes after which the server process exits (port/protocol.mjs). engine_error is fatal to the episode only.
SESSION_ENDING_CODES = frozenset({"protocol", "version_mismatch"})


class JunctionPortError(RuntimeError):
    """A port failure: a fatal or unexpected error reply, the server exiting, or no reply within the timeout."""

    def __init__(self, code: str, message: str):
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


class Client:
    """Spawns ``node server.mjs`` and exchanges requests strictly in order.

    ``request`` returns the reply dict, non-fatal error replies included (their ``type`` is ``"error"``). It raises
    ``JunctionPortError`` on a fatal error reply, when the server exits or closes stdout (code ``server_exited``), and when
    no reply arrives within ``timeout_s`` (code ``timeout``). After ``engine_error`` the server is still up and the client
    stays usable (send ``reset``); after the others ``alive`` is False and the client must be replaced.
    """

    def __init__(self, node_path: str, server_path: str, timeout_s: float = 30, env: dict | None = None):
        self.timeout_s = timeout_s
        self.process = subprocess.Popen([node_path, server_path], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                        stderr=subprocess.PIPE, env=env)
        self._replies: queue.Queue = queue.Queue()
        self._stderr: deque = deque(maxlen=50)
        self._broken: JunctionPortError | None = None
        threading.Thread(target=self._read_stdout, daemon=True).start()
        threading.Thread(target=self._read_stderr, daemon=True).start()

    def _read_stdout(self):
        for line in self.process.stdout:
            self._replies.put(line)
        self._replies.put(_EOF)

    def _read_stderr(self):
        for line in self.process.stderr:
            self._stderr.append(line.decode("utf-8", "replace").rstrip())

    def _fail(self, code: str, message: str) -> JunctionPortError:
        tail = " | ".join(self._stderr)
        self._broken = JunctionPortError(code, f"{message}{f' (server stderr: {tail})' if tail else ''}")
        return self._broken

    @property
    def alive(self) -> bool:
        return self._broken is None and self.process.poll() is None

    def request(self, message: dict) -> dict:
        if self._broken is not None:
            raise self._broken
        try:
            self.process.stdin.write((json.dumps(message, allow_nan=False) + "\n").encode("utf-8"))
            self.process.stdin.flush()
        except (BrokenPipeError, OSError) as error:
            raise self._fail("server_exited", f"cannot write to the server: {error}") from error
        try:
            line = self._replies.get(timeout=self.timeout_s)
        except queue.Empty:
            raise self._fail("timeout", f"no reply to {message.get('type')} within {self.timeout_s} s") from None
        if line is _EOF:
            raise self._fail("server_exited", f"the server exited (code {self.process.poll()}) before replying")
        try:
            reply = json.loads(line)
        except (json.JSONDecodeError, UnicodeDecodeError) as error:
            # A reply that is not JSON breaks the line protocol: the session cannot continue (final review fix 4).
            raise self._fail("protocol", f"the server's reply to {message.get('type')} is not JSON: {error}") from None
        if not isinstance(reply, dict):
            raise self._fail("protocol", f"the server's reply to {message.get('type')} is not a JSON object")
        if reply.get("type") == "error" and reply.get("fatal"):
            code, text = reply.get("code", "protocol"), reply.get("message", "")
            if code in SESSION_ENDING_CODES:
                raise self._fail(code, text)
            raise JunctionPortError(code, text)
        return reply

    def close(self, timeout_s: float = 10):
        """Sends ``close`` if the server is still up, then always closes stdin and waits for the server to exit, killing it
        after ``timeout_s``; a failed or garbled ``close`` reply never skips that (final review fix 4)."""
        try:
            if self.process.poll() is None and self._broken is None:
                try:
                    self.request({"type": "close"})
                except JunctionPortError:
                    pass
        finally:
            try:
                self.process.stdin.close()  # EOF also ends a server that ignored close
            except OSError:
                pass
            try:
                self.process.wait(timeout=timeout_s)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
            for stream in (self.process.stdout, self.process.stderr):
                try:
                    stream.close()
                except OSError:
                    pass
