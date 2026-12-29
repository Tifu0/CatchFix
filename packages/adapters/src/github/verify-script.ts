/** The check of a patch that needs no model. The contract is in spec 016. */
export const VERIFY_SCRIPT = String.raw`"""Verifies a patch before the model is called. Its output refuses the prompt or lets it through."""
import collections
import fnmatch
import json
import os
import posixpath
import re
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ElementTree

DEADLINE = time.monotonic() + 25 * 60
MAX_FAILURES = 500
MAX_NAME = 500
RECIPE = ".catchfix/verify.json"
RESULT = ".catchfix/result.json"
SECRET = re.compile(r"TOKEN|SECRET|PASSW|CREDENTIAL|_KEY|^(GH|GITHUB|AWS|CLAUDE|ANTHROPIC|GIT)_", re.I)
# What pytest and Vitest put in a report, and then what Node.js does.
MESSAGE_TYPE = re.compile(r"([A-Za-z_][\w.]*)(?::|$)")
CAUSE_TYPE = re.compile(r"\bcause: (?:Error \[(\w+)\]|([A-Za-z_][\w.]*))")

Outcome = collections.namedtuple("Outcome", "failed types count")


class Unsettled(Exception):
    """The model has to do the check."""


def git(*args, cwd="."):
    done = subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True)
    return done.stdout.strip()


def shell(command, cwd, log):
    env = {name: value for name, value in os.environ.items() if not SECRET.search(name)}
    process = subprocess.Popen(
        ["bash", "-c", command],
        cwd=cwd,
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=log,
        stderr=log,
        start_new_session=True,
    )
    try:
        return process.wait(timeout=max(0, DEADLINE - time.monotonic()))
    finally:
        # Also what the command left running, which could hold a port that the next one needs.
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass


def error_types(failure):
    text = failure.text or ""
    causes = [name or other for name, other in CAUSE_TYPE.findall(text)]
    found = MESSAGE_TYPE.match(failure.get("message") or "")
    return {*causes, failure.get("type"), found and found.group(1)} - {None}


def read_report(path, suite, root):
    failed, types, count = [], set(), 0
    seen = collections.Counter()
    for case in ElementTree.parse(path).iter("testcase"):
        if case.find("skipped") is not None:
            continue
        count += 1
        failures = case.findall("failure") + case.findall("error")
        if not failures:
            continue
        # Some reports give full paths, and the two commits are in different folders.
        place = (case.get("file") or case.get("classname") or "").replace(root + os.sep, "")
        name = f"{suite}: {place} > {case.get('name')}"[: MAX_NAME - 10]
        seen[name] += 1
        failed.append(name if seen[name] == 1 else f"{name} #{seen[name]}")
        for failure in failures:
            types |= error_types(failure)
    return failed, types, count


def run_suite(suite, root, files, log):
    """With no files, the whole suite."""
    name, command = suite["name"], suite["command"]
    directory = suite.get("directory", ".")
    chosen = suite.get("all", "")
    if files:
        chosen = " ".join(shlex.quote("./" + posixpath.relpath(path, directory)) for path in files)
    log.write(f"\n== {name} in {root}\n")
    log.flush()
    with tempfile.TemporaryDirectory() as folder:
        report = os.path.join(folder, "report.xml")
        command = command.replace("{files}", chosen).replace("{report}", shlex.quote(report))
        code = shell(command, os.path.join(root, directory), log)
        if "{report}" not in suite["command"]:
            return Outcome([] if code == 0 else [name], set(), 1)
        failed, types, count = read_report(report, name, root)
    if code not in (0, 1) or count == 0 or (code == 1) != bool(failed):
        raise Unsettled(f"{name} did not finish")
    return Outcome(failed, types, count)


def last_segment(name):
    return name.split(".")[-1]


def check(base, log):
    with open(RECIPE) as file:
        recipe = json.load(file)
    with open(".catchfix/run.json") as file:
        test_files = json.load(file)["testFiles"]
    captured = json.loads(git("show", "HEAD^:.catchfix/run.json"))["untrustedError"]["errorType"]
    suites = recipe["suites"]
    head = git("rev-parse", "HEAD")
    root = os.getcwd()

    chosen = []
    for suite in suites:
        files = [path for path in test_files if fnmatch.fnmatchcase(path, suite.get("tests", ""))]
        if files:
            chosen.append((suite, files))
    if not chosen:
        raise Unsettled("no suite has the new tests")

    git("worktree", "add", "--detach", base, "HEAD^")
    for copy in (base, root):
        for command in recipe.get("setup", []):
            if shell(command, copy, log) != 0:
                raise Unsettled("the setup failed")

    git("checkout", head, "--", *test_files, cwd=base)
    without = [run_suite(suite, base, files, log) for suite, files in chosen]
    if not any(outcome.failed for outcome in without):
        raise Unsettled("the new tests pass without the fix")
    types = {last_segment(name) for outcome in without for name in outcome.types}
    if last_segment(captured) not in types:
        raise Unsettled("the new tests fail for another reason")
    if any(run_suite(suite, root, files, log).failed for suite, files in chosen):
        raise Unsettled("the new tests fail with the fix")

    git("reset", "--hard", "HEAD", cwd=base)
    git("clean", "-fd", cwd=base)
    failed, known = [], []
    for suite in suites:
        now = run_suite(suite, root, None, log)
        if not now.failed:
            continue
        before = run_suite(suite, base, None, log)
        added = set(now.failed) - set(before.failed)
        if added:
            log.write(f"Only with the patch: {sorted(added)}\n")
            raise Unsettled("the patch adds failures")
        if now.count < before.count:
            raise Unsettled("fewer tests ran with the patch")
        failed += now.failed
        known += before.failed
    if max(len(failed), len(known)) > MAX_FAILURES:
        raise Unsettled("too many failures to list")
    if git("rev-parse", "HEAD") != head or git("status", "--porcelain", "--untracked-files=no"):
        raise Unsettled("the pinned commit has changed")
    return {
        "withoutFix": {"passed": False, "errorType": captured},
        "withFix": {"passed": True},
        "suite": {"failed": failed, "failedWithoutPatch": known},
    }


def deliver(result):
    with open(RESULT, "w") as file:
        json.dump(result, file)
    event = json.dumps({"hook_event_name": "Stop", "stop_hook_active": True})
    subprocess.run(["bash", ".claude/hooks/report.sh"], input=event, text=True, check=True)


def main():
    prompt = json.load(sys.stdin).get("prompt", "")
    task = re.search(r"^\s*verify ([a-z0-9-]+)\s*$", prompt, re.M)
    if not task:
        return
    os.chdir(os.environ["CLAUDE_PROJECT_DIR"])
    folder = tempfile.mkdtemp(prefix="catchfix-")
    base = os.path.join(folder, "base")
    reason = None
    with open(os.path.join(tempfile.gettempdir(), "catchfix-verify.log"), "w") as log:
        try:
            branch = f"catchfix/{task.group(1)}"
            git("fetch", "origin", f"refs/heads/{branch}")
            git("checkout", "--force", "-B", branch, "FETCH_HEAD")
            start = git("rev-parse", "HEAD")
            try:
                deliver(check(base, log))
            except Exception:
                if os.path.exists(RESULT):
                    os.remove(RESULT)
                git("checkout", "--force", "-B", branch, start)
                git("clean", "-fd")
                raise
        except Exception as error:
            reason = str(error) if isinstance(error, Unsettled) else type(error).__name__
            log.write(f"\n== Not settled: {reason}\n")
    shutil.rmtree(folder, ignore_errors=True)
    subprocess.run(["git", "worktree", "prune"], check=False)
    if reason is None:
        reason = "The patch is verified. No model was needed."
        print(json.dumps({"decision": "block", "reason": reason}))
        return
    print(f"The automatic check did not settle it ({reason}). Do the whole check yourself.")


main()
`;
