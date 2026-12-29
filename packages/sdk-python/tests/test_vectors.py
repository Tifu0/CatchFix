"""The Python sanitizer must give the same result as the TypeScript one."""

import json
import time
from pathlib import Path

import pytest

from catchfix._vocabulary import TEMPLATES, WORDS
from catchfix.sanitization import (
    sanitize_error_type,
    sanitize_function,
    sanitize_message,
    sanitize_path,
)

VECTORS = Path(__file__).parents[3] / "specs" / "vectors"


def load(name):
    return json.loads((VECTORS / name).read_text(encoding="utf-8"))


CASES = load("sanitization.json")


@pytest.mark.parametrize("case", CASES["message"], ids=lambda case: case["name"])
def test_message(case):
    assert sanitize_message(case["input"]) == case["output"]


@pytest.mark.parametrize("case", CASES["path"], ids=lambda case: case["input"])
def test_path(case):
    assert sanitize_path(case["input"], case.get("projectRoot")) == case["output"]


@pytest.mark.parametrize("case", CASES["function"], ids=lambda case: str(case["input"]))
def test_function(case):
    assert sanitize_function(case["input"]) == case["output"]


@pytest.mark.parametrize("case", CASES["errorType"], ids=lambda case: case["input"])
def test_error_type(case):
    assert sanitize_error_type(case["input"]) == case["output"]


def test_uses_the_vocabulary_of_the_spec():
    vocabulary = load("vocabulary.json")
    assert sorted(WORDS) == vocabulary["words"]
    assert list(TEMPLATES) == vocabulary["templates"]


@pytest.mark.parametrize("unit", ["a", "1,", "../", "a://", " ", "async ", "😀"])
def test_hostile_input_ends_in_bounded_time(unit):
    text = unit * (1_000_000 // len(unit))
    start = time.perf_counter()
    assert len(sanitize_message(text)) <= 1000
    assert len(sanitize_path(text)) <= 300
    sanitize_function(text)
    sanitize_error_type(text)
    assert time.perf_counter() - start < 5
