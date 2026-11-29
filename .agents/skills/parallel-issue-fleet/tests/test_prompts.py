"""Worker briefs must forbid draft pull requests.

A draft PR costs the advisory review: `opencode-review` triggers on
`opened`/`synchronize` only, and its automatic path denies a draft, so the
`review` check lands skipped and `ready_for_review` never re-triggers it.
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "fleet.py"


def load_fleet():
    spec = importlib.util.spec_from_file_location("fleet_prompts_under_test", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def test_worker_brief_forbids_drafts():
    fleet = load_fleet()
    text = fleet.worker_prompt("o/r", "25", "issue/25-x", "main")
    assert "without the" in text and "draft flag" in text
    assert "Do not open the pull request as a draft." in text


def test_worktree_brief_forbids_drafts():
    fleet = load_fleet()
    text = fleet.worktree_prompt("o/r", "25", "issue/25-x", "main", "/tmp/w1")
    assert "without the" in text and "draft flag" in text
    assert "Do not open the pull request as a draft." in text
    assert "/tmp/w1" in text
