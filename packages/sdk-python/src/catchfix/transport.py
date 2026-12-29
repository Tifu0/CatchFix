import http.client
import urllib.error
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass

_TIMEOUT_SECONDS = 5
_DEFAULT_RETRY_AFTER = 60.0


@dataclass(frozen=True)
class Response:
    status: int
    retry_after: float = _DEFAULT_RETRY_AFTER


Transport = Callable[[bytes], Response]
"""Sends one event. It raises `OSError` when there is no answer."""


class _NoRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: object, **kwargs: object) -> None:
        return None


def http_transport(endpoint: str, api_key: str) -> Transport:
    opener = urllib.request.build_opener(_NoRedirects)
    url = endpoint.rstrip("/") + "/api/v1/events"
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}

    def send(body: bytes) -> Response:
        request = urllib.request.Request(url, data=body, headers=headers, method="POST")
        try:
            with opener.open(request, timeout=_TIMEOUT_SECONDS) as answer:
                return Response(answer.status)
        except urllib.error.HTTPError as error:
            with error:
                return Response(error.code, _parse_retry_after(error.headers.get("Retry-After")))
        except http.client.HTTPException as error:
            raise OSError("invalid HTTP answer") from error

    return send


def _parse_retry_after(value: str | None) -> float:
    try:
        return min(max(float(value or ""), 1), 3600)
    except ValueError:
        return _DEFAULT_RETRY_AFTER
