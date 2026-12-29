"""Reports the unhandled errors of an application to CatchFix. Rules: specs/010-sdk-python.md."""

from .client import Client
from .middleware import CatchFixMiddleware

__all__ = ["CatchFixMiddleware", "Client"]
