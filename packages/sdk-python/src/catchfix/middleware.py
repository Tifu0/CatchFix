from collections.abc import Awaitable, Callable, MutableMapping
from typing import Any

from .client import Client

Scope = MutableMapping[str, Any]
App = Callable[[Scope, Any, Any], Awaitable[None]]


class CatchFixMiddleware:
    """ASGI middleware. It reports what the application does not handle, and raises it again."""

    def __init__(
        self,
        app: App,
        client: Client,
        is_authenticated: Callable[[Scope], object] | None = None,
    ) -> None:
        self._app = app
        self._client = client
        self._is_authenticated = is_authenticated

    async def __call__(self, scope: Scope, receive: Any, send: Any) -> None:
        try:
            await self._app(scope, receive, send)
        except Exception as error:
            self._client.capture_exception(error, authenticated=self._had_session(scope))
            raise

    def _had_session(self, scope: Scope) -> bool:
        try:
            return self._is_authenticated is not None and bool(self._is_authenticated(scope))
        except Exception:
            return False
