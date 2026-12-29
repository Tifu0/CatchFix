import json
import logging
import re
import subprocess
import sys
import textwrap
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

import catchfix
from catchfix import CatchFixMiddleware, Client
from catchfix.transport import Response, http_transport

ROOT = Path(__file__).parent
VECTOR = json.loads(
    (Path(__file__).parents[3] / "specs/vectors/error-event.json").read_text(encoding="utf-8")
)
KEY = "cfx_" + "k" * 43
SETTINGS = {
    "endpoint": "https://catchfix.example",
    "api_key": KEY,
    "commit": "a" * 40,
    "environment": "production",
    "project_root": str(ROOT),
}


class Recorder:
    """Stands in for the network. Answers with the given statuses and then with 202."""

    def __init__(self, *answers):
        self.events = []
        self.answers = list(answers)
        self.changed = threading.Condition()

    def __call__(self, body):
        with self.changed:
            self.events.append(json.loads(body))
            self.changed.notify_all()
            answer = self.answers.pop(0) if self.answers else Response(202)
        if isinstance(answer, Exception):
            raise answer
        return answer

    def wait(self, count, timeout=3):
        with self.changed:
            assert self.changed.wait_for(lambda: len(self.events) >= count, timeout)
        return self.events


def make_client(transport, **options):
    options = {"window_seconds": 60, "retry_seconds": 0.01, **options}
    return Client(**SETTINGS, transport=transport, **options)


def fail(message="invalid value 123"):
    secret_local = "jane@example.com"  # noqa: F841
    raise ValueError(message)


def fail_elsewhere():
    raise ValueError("invalid value")


def caught(function, *args):
    try:
        function(*args)
    except BaseException as error:
        return error
    raise AssertionError("it did not fail")


class TestEvent:
    def test_has_exactly_the_fields_of_the_contract(self):
        recorder = Recorder()
        make_client(recorder).capture_exception(caught(fail))
        [event] = recorder.wait(1)
        assert event.keys() == VECTOR.keys()
        assert all(frame.keys() == VECTOR["frames"][0].keys() for frame in event["frames"])
        assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z", event["occurredAt"])
        assert re.fullmatch(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}", event["eventId"])
        assert (event["schemaVersion"], event["component"]) == (1, "backend")

    def test_puts_the_failing_frame_first_and_leaks_no_values(self):
        recorder = Recorder()
        make_client(recorder).capture_exception(caught(fail, "invalid value for Jane 123"))
        [event] = recorder.wait(1)
        assert event["errorType"] == "ValueError"
        assert event["message"] == "invalid value for <text> <number>"
        assert [frame["function"] for frame in event["frames"]] == ["fail", "caught"]
        assert event["frames"][0]["file"] == "test_client.py"
        assert event["frames"][0]["inApp"] is True
        assert "jane" not in json.dumps(event).lower()

    def test_marks_installed_and_standard_library_code(self):
        recorder = Recorder()
        make_client(recorder).capture_exception(caught(json.loads, "{"))
        [event] = recorder.wait(1)
        assert event["errorType"] == "json.decoder.JSONDecodeError"
        assert [frame["inApp"] for frame in event["frames"]] == [False, False, False, True]

    def test_does_not_treat_a_virtual_environment_in_the_project_as_own_code(self, tmp_path):
        package = tmp_path / ".venv/lib/python3.12/site-packages/lib.py"
        package.parent.mkdir(parents=True)
        package.write_text("def run():\n    raise ValueError\n")
        scope = {}
        exec(compile(package.read_text(), str(package), "exec"), scope)
        recorder = Recorder()
        client = Client(**{**SETTINGS, "project_root": str(tmp_path)}, transport=recorder)
        client.capture_exception(caught(scope["run"]))
        [event] = recorder.wait(1)
        assert event["frames"][0]["file"] == "site-packages/lib.py"
        assert event["frames"][0]["inApp"] is False

    @pytest.mark.parametrize(
        ("installed", "expected", "own"),
        [
            ("shop/core/cart.py", "src/shop/core/cart.py", True),
            ("shop.py", "site-packages/shop.py", False),
            ("shopping/cart.py", "site-packages/shopping/cart.py", False),
            ("vendor/shop/cart.py", "site-packages/vendor/shop/cart.py", False),
        ],
    )
    def test_gives_an_installed_package_of_the_project_its_source_path(
        self, tmp_path, installed, expected, own
    ):
        # The virtual environment can be inside the project or outside of it.
        for root in (tmp_path, tmp_path / "project"):
            path = tmp_path / ".venv/lib/python3.12/site-packages" / installed
            scope = {}
            exec(compile("def run():\n    raise ValueError\n", str(path), "exec"), scope)
            recorder = Recorder()
            client = Client(
                **{**SETTINGS, "project_root": str(root)},
                installed_packages={"shop": "src/shop"},
                transport=recorder,
            )
            client.capture_exception(caught(scope["run"]))
            [event] = recorder.wait(1)
            assert event["frames"][0]["file"] == expected
            assert event["frames"][0]["inApp"] is own

    def test_does_not_treat_generated_code_as_own_code(self):
        scope = {}
        exec(compile("def run():\n    raise ValueError\n", "<string>", "exec"), scope)
        recorder = Recorder()
        client = Client(**{**SETTINGS, "project_root": str(Path.cwd())}, transport=recorder)
        client.capture_exception(caught(scope["run"]))
        [event] = recorder.wait(1)
        assert event["frames"][0]["inApp"] is False

    def test_does_not_slow_down_with_a_huge_message(self):
        client = make_client(Recorder())
        error = ValueError("a1@b.c " * 1_000_000)
        start = time.perf_counter()
        client.capture_exception(error)
        assert time.perf_counter() - start < 0.2

    def test_keeps_the_50_frames_nearest_the_failure(self):
        def dive(depth):
            if depth == 0:
                fail()
            dive(depth - 1)

        recorder = Recorder()
        make_client(recorder).capture_exception(caught(dive, 80))
        [event] = recorder.wait(1)
        assert len(event["frames"]) == 50
        assert event["frames"][0]["function"] == "fail"

    def test_unwraps_a_group_of_one_exception(self):
        recorder = Recorder()
        client = make_client(recorder)
        client.capture_exception(ExceptionGroup("tasks", [caught(fail)]))
        client.capture_exception(ExceptionGroup("tasks", [caught(fail), caught(fail_elsewhere)]))
        first, second = recorder.wait(2)
        assert first["errorType"] == "ValueError"
        assert second["errorType"] == "ExceptionGroup"

    def test_survives_an_exception_that_cannot_be_printed(self):
        class Broken(Exception):
            def __str__(self):
                raise RuntimeError("no")

        recorder = Recorder()
        make_client(recorder).capture_exception(Broken())
        [event] = recorder.wait(1)
        assert event["message"] == ""


class TestThrottling:
    def test_sends_the_first_at_once_and_the_rest_as_one_count(self):
        recorder = Recorder()
        client = make_client(recorder, window_seconds=0.3)
        for number in range(5):
            client.capture_exception(caught(fail, f"invalid value {number}"))
        first, rest = recorder.wait(2)
        assert (first["repeatCount"], rest["repeatCount"]) == (1, 4)
        assert first["eventId"] != rest["eventId"]

    def test_sends_different_errors_separately(self):
        recorder = Recorder()
        client = make_client(recorder)
        client.capture_exception(caught(fail))
        client.capture_exception(caught(fail_elsewhere))
        assert [event["repeatCount"] for event in recorder.wait(2)] == [1, 1]

    def test_sends_an_error_again_after_its_window(self):
        recorder = Recorder()
        client = make_client(recorder, window_seconds=0.05)
        client.capture_exception(caught(fail))
        recorder.wait(1)
        time.sleep(0.15)
        client.capture_exception(caught(fail))
        assert [event["repeatCount"] for event in recorder.wait(2)] == [1, 1]


class TestSending:
    def test_retries_a_failure_once_with_the_same_id(self):
        recorder = Recorder(OSError("down"), Response(503), Response(202))
        client = make_client(recorder)
        client.capture_exception(caught(fail))
        client.capture_exception(caught(fail_elsewhere))
        first, retry, second = recorder.wait(3)
        assert first["eventId"] == retry["eventId"] != second["eventId"]

    @pytest.mark.parametrize("status", [302, 400, 401, 413])
    def test_does_not_retry_a_final_answer(self, status):
        recorder = Recorder(Response(status))
        client = make_client(recorder)
        client.capture_exception(caught(fail))
        client.flush(1)
        assert len(recorder.events) == 1

    def test_stays_quiet_after_a_429(self):
        recorder = Recorder(Response(429, retry_after=0.3))
        client = make_client(recorder)
        client.capture_exception(caught(fail))
        recorder.wait(1)
        client.capture_exception(caught(fail_elsewhere))
        client.flush(1)
        assert len(recorder.events) == 1
        time.sleep(0.35)
        client.capture_exception(caught(json.loads, "{"))
        assert recorder.wait(2)[1]["errorType"] == "json.decoder.JSONDecodeError"

    def test_never_blocks_the_caller_and_drops_what_does_not_fit(self):
        release = threading.Event()
        client = make_client(lambda body: release.wait(5) and Response(202))
        errors = [type(f"Error{n}", (Exception,), {})() for n in range(500)]
        start = time.perf_counter()
        for error in errors:
            client.capture_exception(error)
        assert time.perf_counter() - start < 1
        release.set()

    def test_flush_sends_pending_counts_and_respects_its_limit(self):
        recorder = Recorder()
        client = make_client(recorder)
        for _ in range(3):
            client.capture_exception(caught(fail))
        client.flush(2)
        assert [event["repeatCount"] for event in recorder.events] == [1, 2]

        stuck = make_client(lambda body: time.sleep(3))
        stuck.capture_exception(caught(fail))
        start = time.perf_counter()
        stuck.flush(0.2)
        assert time.perf_counter() - start < 1

    def test_sends_before_the_process_exits_and_after_a_fork(self, tmp_path):
        script = tmp_path / "app.py"
        script.write_text(
            textwrap.dedent(f"""
            import os, sys
            sys.path.insert(0, {str(ROOT.parent / "src")!r})
            from catchfix import Client
            from catchfix.transport import Response
            def send(body):
                os.write(1, b"sent\\n")
                return Response(202)
            client = Client(**{SETTINGS!r}, transport=send)
            client.capture_exception(ValueError())
            client.flush(2)
            if os.fork() == 0:
                client.capture_exception(KeyError())
                client.flush(2)
                os._exit(0)
            os.wait()
            client.capture_exception(TypeError())
            """)
        )
        result = subprocess.run([sys.executable, script], capture_output=True, timeout=20)
        assert result.stdout.count(b"sent") == 3, result.stderr


class TestConfiguration:
    @pytest.mark.parametrize(
        ("setting", "value"),
        [
            ("endpoint", None),
            ("endpoint", "http://catchfix.example"),
            ("api_key", ""),
            ("api_key", "wrong"),
            ("commit", None),
            ("commit", "main"),
            ("environment", "prod"),
        ],
    )
    def test_turns_itself_off_and_names_only_the_setting(self, setting, value, caplog):
        recorder = Recorder()
        with caplog.at_level(logging.WARNING):
            client = Client(**{**SETTINGS, setting: value}, transport=recorder)
        assert client.enabled is False
        assert [record.levelname for record in caplog.records] == ["WARNING"]
        assert setting in caplog.text
        if value:
            assert repr(value) not in caplog.text
        client.capture_exception(caught(fail))
        client.flush(0.1)
        assert recorder.events == []

    def test_works_where_there_is_no_fork(self, monkeypatch):
        monkeypatch.delattr("os.register_at_fork")
        assert Client(**SETTINGS).enabled

    def test_allows_plain_http_to_the_local_machine(self):
        assert Client(**{**SETTINGS, "endpoint": "http://localhost:3000"}).enabled


class TestMiddleware:
    def run(self, app, scope, **options):
        """Drives an ASGI application without an event loop: these ones never really wait."""
        recorder = Recorder()
        client = make_client(recorder)
        middleware = CatchFixMiddleware(app, client=client, **options)
        coroutine = middleware(scope, None, None)
        try:
            coroutine.send(None)
        except StopIteration:
            return None, client, recorder
        except BaseException as error:
            return error, client, recorder
        raise AssertionError("it waited")

    def test_reports_the_exception_and_lets_it_through(self):
        original = ValueError("invalid value")

        async def app(scope, receive, send):
            raise original

        error, _, recorder = self.run(app, {"type": "http"})
        assert error is original
        [event] = recorder.wait(1)
        assert event["authenticated"] is False
        assert event["frames"][0]["function"].endswith("app")
        assert not any("catchfix" in frame["file"] for frame in event["frames"])

    @pytest.mark.parametrize(
        ("check", "expected"),
        [(lambda scope: scope["user"], True), (lambda scope: scope["missing"], False)],
    )
    def test_asks_the_host_whether_there_was_a_session(self, check, expected):
        async def app(scope, receive, send):
            raise ValueError

        _, _, recorder = self.run(app, {"type": "http", "user": "jane"}, is_authenticated=check)
        [event] = recorder.wait(1)
        assert event["authenticated"] is expected
        assert "jane" not in json.dumps(event)

    def test_ignores_exit_and_successful_requests(self):
        async def leaves(scope, receive, send):
            raise SystemExit

        async def works(scope, receive, send):
            return None

        for app in (leaves, works):
            _, client, recorder = self.run(app, {"type": "http"})
            client.flush(0.1)
            assert recorder.events == []


class TestHttpTransport:
    @pytest.fixture
    def server(self):
        requests = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = self.rfile.read(int(self.headers["content-length"]))
                requests.append((self.path, dict(self.headers), body))
                if len(requests) == 1:
                    self.send_response(429)
                    self.send_header("Retry-After", "7")
                else:
                    self.send_response(302)
                    self.send_header("Location", "/stolen")
                self.end_headers()

            do_GET = do_POST

            def log_message(self, *args):
                pass

        server = HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        yield f"http://127.0.0.1:{server.server_port}", requests
        server.shutdown()

    def test_posts_with_the_key_reads_retry_after_and_follows_no_redirect(self, server):
        endpoint, requests = server
        send = http_transport(endpoint + "/", KEY)
        assert send(b"{}") == Response(429, retry_after=7)
        assert send(b"{}") == Response(302)
        assert [path for path, _, _ in requests] == ["/api/v1/events"] * 2
        assert requests[0][1]["Authorization"] == f"Bearer {KEY}"


def test_the_package_exports_its_public_names():
    assert set(catchfix.__all__) == {"CatchFixMiddleware", "Client"}
