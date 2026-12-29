import os
import uuid
from collections.abc import Mapping
from datetime import UTC, datetime
from types import TracebackType
from typing import Any

from .sanitization import (
    sanitize_error_type,
    sanitize_function,
    sanitize_message,
    sanitize_path,
)

_MAX_FRAMES = 50
_KEY_FRAMES = 3
_INSTALLED = {"site-packages", "dist-packages"}
_OWN_DIRECTORY = os.path.dirname(os.path.abspath(__file__))

Event = dict[str, Any]


def unwrap(error: Exception) -> Exception:
    while isinstance(error, ExceptionGroup) and len(error.exceptions) == 1:
        error = error.exceptions[0]
    return error


def describe(
    error: Exception, project_root: str, installed_packages: Mapping[str, str]
) -> Event:
    """The part of the event that depends only on the exception."""
    return {
        "errorType": sanitize_error_type(_type_name(type(error))),
        "message": sanitize_message(_message(error)),
        "frames": _frames(error.__traceback__, project_root, installed_packages),
    }


def throttling_key(description: Event) -> tuple[object, ...]:
    frames = description["frames"]
    chosen = [frame for frame in frames if frame["inApp"]] or frames
    places = ((frame["file"], frame["function"]) for frame in chosen[:_KEY_FRAMES])
    return (description["errorType"], *places)


def new_id() -> str:
    return str(uuid.uuid4())


def timestamp() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _type_name(cls: type) -> str:
    name = cls.__name__ if "<" in cls.__qualname__ else cls.__qualname__
    return name if cls.__module__ == "builtins" else f"{cls.__module__}.{name}"


def _message(error: Exception) -> str:
    try:
        return str(error)
    except Exception:
        return ""


def _frames(
    traceback: TracebackType | None, project_root: str, installed_packages: Mapping[str, str]
) -> list[Event]:
    frames = []
    while traceback:
        code = traceback.tb_frame.f_code
        # Generated code is named like "<string>", which is not a path in the working directory.
        generated = code.co_filename.startswith("<")
        path = code.co_filename if generated else os.path.abspath(code.co_filename)
        if os.path.dirname(path) != _OWN_DIRECTORY:
            path = _source_path(path, project_root, installed_packages)
            frames.append((path, code.co_qualname, traceback.tb_lineno))
        traceback = traceback.tb_next
    return [
        {
            "file": sanitize_path(path, project_root),
            "function": sanitize_function(function),
            "line": line or None,
            "column": None,
            "inApp": _is_own_code(path, project_root),
        }
        for path, function, line in reversed(frames[-_MAX_FRAMES:])
    ]


def _source_path(path: str, project_root: str, installed_packages: Mapping[str, str]) -> str:
    parts = path.split(os.sep)
    for index, part in enumerate(parts[:-2]):
        if part in _INSTALLED and parts[index + 1] in installed_packages:
            source = installed_packages[parts[index + 1]]
            return os.path.join(project_root, source, *parts[index + 2 :])
    return path


def _is_own_code(path: str, project_root: str) -> bool:
    is_inside = path.startswith(project_root.rstrip(os.sep) + os.sep)
    return is_inside and _INSTALLED.isdisjoint(path.split(os.sep))
