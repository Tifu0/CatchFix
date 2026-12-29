import atexit
import json
import logging
import os
import queue
import re
import threading
import time
from collections.abc import Mapping
from dataclasses import dataclass
from urllib.parse import urlsplit

from .event import Event, describe, new_id, throttling_key, timestamp, unwrap
from .transport import Response, Transport, http_transport

_QUEUE_SIZE = 100
_TRACKED_ERRORS = 200
_MAX_REPEAT_COUNT = 10_000
_EXIT_SECONDS = 2
_LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
_ENVIRONMENTS = {"production", "preview", "development"}

_logger = logging.getLogger("catchfix")


@dataclass
class _Window:
    """Equal errors that are being counted instead of sent."""

    ends_at: float
    last: Event
    repeated: int = 0


@dataclass(frozen=True)
class _Flush:
    done: threading.Event


class Client:
    def __init__(
        self,
        *,
        endpoint: str | None,
        api_key: str | None,
        commit: str | None,
        environment: str | None,
        project_root: str | None = None,
        installed_packages: Mapping[str, str] | None = None,
        transport: Transport | None = None,
        window_seconds: float = 60,
        retry_seconds: float = 2,
    ) -> None:
        self._project_root = os.path.abspath(project_root or os.getcwd())
        self._installed_packages = dict(installed_packages or {})
        self._constant = {
            "schemaVersion": 1,
            "component": "backend",
            "environment": environment,
            "commit": commit,
        }
        self._window_seconds = window_seconds
        self._retry_seconds = retry_seconds
        self._reset()

        wrong = _find_wrong_setting(endpoint, api_key, commit, environment)
        self.enabled = wrong is None
        if wrong:
            _logger.warning("CatchFix is off: the setting %s is missing or not valid", wrong)
            return
        self._transport = transport or http_transport(endpoint or "", api_key or "")
        if hasattr(os, "register_at_fork"):
            os.register_at_fork(after_in_child=self._reset)
        atexit.register(self.flush, _EXIT_SECONDS)

    def _reset(self) -> None:
        # A child process gets no copy of the thread, and a lock could have been copied while held.
        self._lock = threading.Lock()
        self._queue: queue.Queue[Event | _Flush] = queue.Queue(_QUEUE_SIZE)
        self._windows: dict[tuple[object, ...], _Window] = {}
        self._worker: threading.Thread | None = None
        self._quiet_until = 0.0

    def capture_exception(self, error: BaseException, *, authenticated: bool = False) -> None:
        """Reports an exception. It never raises and never waits for the network."""
        if not self.enabled or not isinstance(error, Exception):
            return
        try:
            self._capture(error, authenticated)
        except Exception as failure:
            _logger.debug("CatchFix could not report an error: %s", type(failure).__name__)

    def flush(self, timeout: float) -> None:
        """Sends everything that is pending, for at most `timeout` seconds."""
        if self._worker is None:
            return
        deadline = time.monotonic() + timeout
        done = threading.Event()
        try:
            self._queue.put(_Flush(done), timeout=timeout)
        except queue.Full:
            return
        done.wait(max(0, deadline - time.monotonic()))

    def _capture(self, error: Exception, authenticated: bool) -> None:
        description = describe(unwrap(error), self._project_root, self._installed_packages)
        event = {
            **self._constant,
            **description,
            "eventId": new_id(),
            "occurredAt": timestamp(),
            "repeatCount": 1,
            "authenticated": authenticated,
        }
        key = throttling_key(description)
        with self._lock:
            window = self._windows.get(key)
            if window:
                window.last = event
                window.repeated += 1
                return
            if len(self._windows) < _TRACKED_ERRORS:
                self._windows[key] = _Window(time.monotonic() + self._window_seconds, event)
            if self._worker is None:
                self._worker = threading.Thread(target=self._work, name="catchfix", daemon=True)
                self._worker.start()
        try:
            self._queue.put_nowait(event)
        except queue.Full:
            pass

    def _work(self) -> None:
        while True:
            try:
                item = self._queue.get(timeout=self._seconds_to_next_window())
            except queue.Empty:
                item = None
            if isinstance(item, dict):
                self._send(item)
            for event in self._close_windows(everything=isinstance(item, _Flush)):
                self._send(event)
            if isinstance(item, _Flush):
                item.done.set()

    def _seconds_to_next_window(self) -> float | None:
        with self._lock:
            ends = [window.ends_at for window in self._windows.values()]
        return max(0, min(ends) - time.monotonic()) if ends else None

    def _close_windows(self, *, everything: bool) -> list[Event]:
        now = time.monotonic()
        with self._lock:
            closed = [
                key for key, window in self._windows.items() if everything or window.ends_at <= now
            ]
            windows = [self._windows.pop(key) for key in closed]
        events = []
        for window in windows:
            while window.repeated > 0:
                count = min(window.repeated, _MAX_REPEAT_COUNT)
                events.append({**window.last, "eventId": new_id(), "repeatCount": count})
                window.repeated -= count
        return events

    def _send(self, event: Event) -> None:
        if time.monotonic() < self._quiet_until:
            return
        body = json.dumps(event).encode()
        response = self._try(body)
        if response is None or response.status >= 500:
            time.sleep(self._retry_seconds)
            response = self._try(body)
        if response and response.status == 429:
            self._quiet_until = time.monotonic() + response.retry_after
        elif response and response.status != 202:
            _logger.warning("CatchFix refused an event with status %s", response.status)

    def _try(self, body: bytes) -> Response | None:
        try:
            return self._transport(body)
        except Exception as failure:
            _logger.debug("CatchFix is not reachable: %s", type(failure).__name__)
            return None


def _find_wrong_setting(
    endpoint: str | None, api_key: str | None, commit: str | None, environment: str | None
) -> str | None:
    if not _is_safe_endpoint(endpoint or ""):
        return "endpoint"
    if not re.fullmatch(r"cfx_[A-Za-z0-9_-]{43}", api_key or ""):
        return "api_key"
    if not re.fullmatch(r"[0-9a-f]{40}", commit or ""):
        return "commit"
    return None if environment in _ENVIRONMENTS else "environment"


def _is_safe_endpoint(endpoint: str) -> bool:
    try:
        parts = urlsplit(endpoint)
        host = parts.hostname
    except ValueError:
        return False
    return bool(host) and (
        parts.scheme == "https" or (parts.scheme == "http" and host in _LOCAL_HOSTS)
    )
