#!/usr/bin/env python3
"""Dispatch and supervise parallel OpenHands Cloud worker conversations.

One coordinator conversation owns a ledger of workers. Each worker is a separate
Cloud conversation with its own sandbox and its own issue branch. This script is
the orchestration layer: it launches workers, polls them, inspects their diffs,
and deletes them. It never merges.

Stdlib only. Every command prints JSON so a coordinator can parse results.

Usage:
    fleet.py dispatch --repo owner/name --issue 101 --slug document-parsing \
        --base main [--dry-run]
    fleet.py status  [--wait] [--timeout 1800]
    fleet.py diff    --conv <id>
    fleet.py followup --conv <id> --message "..." [--run]
    fleet.py delete  --conv <id> | --all
    fleet.py list

Environment:
    OPENHANDS_API_KEY   Cloud API key (required)
    OH_CLOUD_BASE       API base, default https://app.all-hands.dev
    FLEET_LEDGER        ledger path, default .fleet/ledger.json
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

DEFAULT_BASE = "https://app.all-hands.dev"
DEFAULT_LEDGER = ".fleet/ledger.json"

TERMINAL_START_STATES = {"ERROR", "FAILED", "CANCELLED", "COMPLETED", "FINISHED"}


class ApiError(RuntimeError):
    """An API call failed. Carries the HTTP status so callers can branch on it."""

    def __init__(self, status: int, path: str, detail: str) -> None:
        self.status = status
        self.path = path
        self.detail = detail
        super().__init__(f"{status} {path}: {detail}")


def api_key() -> str:
    key = os.environ.get("OPENHANDS_API_KEY", "").strip()
    if not key:
        die("OPENHANDS_API_KEY is not set", 2)
    return key


def base_url() -> str:
    return os.environ.get("OH_CLOUD_BASE", DEFAULT_BASE).rstrip("/")


def die(message: str, code: int = 1) -> None:
    print(json.dumps({"ok": False, "error": message}), file=sys.stderr)
    raise SystemExit(code)


def request(method: str, path: str, payload: dict | None = None, timeout: int = 60):
    url = f"{base_url()}{path}"
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("X-Session-API-Key", api_key())
    req.add_header("Accept", "application/json")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read().decode() or "null"
            return json.loads(body)
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode()[:500]
        raise ApiError(exc.code, path, detail) from None
    except urllib.error.URLError as exc:
        raise ApiError(0, path, f"unreachable: {exc.reason}") from None
    except TimeoutError:
        raise ApiError(0, path, f"timed out after {timeout}s") from None


def items_of(body):
    """Cloud endpoints wrap lists in `items` inconsistently; accept both shapes."""
    if isinstance(body, list):
        return body
    if isinstance(body, dict):
        return body.get("items") or body.get("data") or []
    return []


# ---------------------------------------------------------------- ledger


def ledger_path() -> Path:
    return Path(os.environ.get("FLEET_LEDGER", DEFAULT_LEDGER)).expanduser()


def load_ledger() -> dict:
    path = ledger_path()
    if not path.exists():
        return {"created_at": now(), "workers": []}
    try:
        return json.loads(path.read_text())
    except json.JSONDecodeError:
        die(f"ledger at {path} is not valid JSON", 2)


def save_ledger(ledger: dict) -> None:
    path = ledger_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(ledger, indent=2) + "\n")
    tmp.replace(path)


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def find_worker(ledger: dict, conv: str) -> dict:
    for worker in ledger["workers"]:
        if worker.get("conversation_id") == conv or worker.get("start_task_id") == conv:
            return worker
    die(f"no worker matching {conv} in ledger", 3)


def upsert_worker(ledger: dict, worker: dict) -> None:
    for index, existing in enumerate(ledger["workers"]):
        same_task = worker.get("start_task_id") and (
            existing.get("start_task_id") == worker["start_task_id"]
        )
        same_conv = worker.get("conversation_id") and (
            existing.get("conversation_id") == worker["conversation_id"]
        )
        if same_task or same_conv:
            existing.update(worker)
            ledger["workers"][index] = existing
            return
    ledger["workers"].append(worker)


# ---------------------------------------------------------------- commands


def branch_for(issue: str, slug: str) -> str:
    clean = "".join(c if c.isalnum() else "-" for c in slug.lower())
    clean = "-".join(part for part in clean.split("-") if part)[:48] or "work"
    return f"issue/{issue}-{clean}"


def worker_prompt(repo: str, issue: str, branch: str, base: str) -> str:
    """A self-contained brief: a worker cannot see the coordinator's history."""
    return f"""Implement GitHub issue #{issue} in {repo}.

Required branch: {branch}
Base branch: {base}

Workflow:
1. Read AGENTS.md and any repository-specific instructions.
2. Inspect the issue, the relevant implementation, the tests, and the current Git state.
3. Create and switch to `{branch}` from `origin/{base}` if it does not already exist.
   Run `git rev-parse --abbrev-ref HEAD` and confirm it equals `{branch}`.
   If you cannot establish that branch, stop and report why. Do not edit files.
4. Implement only this issue's requirements. Do not touch unrelated code.
5. Add or update tests and run the relevant verification commands.
6. Review `git diff` for unrelated changes, regressions, and accidental secrets.
7. Commit and push only `{branch}`. Open a pull request against `{base}`.

Constraints:
- Do not merge the pull request. Do not push to `{base}`. Do not force-push.
- Do not work on any other issue.

Final report: summary, changed files, branch, commit SHA, test commands and results,
PR link, and unresolved risks."""


def in_flight(ledger: dict) -> list[dict]:
    """Provisioned workers that still occupy a slot.

    A launch that never provisioned has no sandbox to review or delete, so it
    must not consume a slot: counting those would deadlock the ledger after a
    few quota failures, with nothing addressable to clear. Failed launches are
    guarded by the quota pre-check instead.
    """
    return [
        w for w in ledger["workers"] if w.get("conversation_id") and not w.get("deleted")
    ]


def check_quota(need: int) -> dict:
    """Refuse a dispatch the account cannot pay for.

    The launch endpoint accepts a request it will later fail, so asking first
    is the only way to fail cleanly instead of burning a start task.
    """
    try:
        status = request("GET", "/api/quota/status")
    except ApiError as exc:
        return {"checked": False, "reason": f"quota status unreadable: {exc}"}
    if not isinstance(status, dict) or "remaining" not in status:
        return {"checked": False, "reason": "quota status did not report a remaining count"}
    remaining = status.get("remaining")
    return {
        "checked": True,
        "remaining": remaining,
        "daily_limit": status.get("daily_limit"),
        "used_today": status.get("used_today"),
        "sufficient": isinstance(remaining, int) and remaining >= need,
    }


def cmd_dispatch(args) -> None:
    ledger = load_ledger()
    branch = args.branch or branch_for(str(args.issue), args.slug)
    prompt = worker_prompt(args.repo, str(args.issue), branch, args.base)

    # Guards run before the payload is built so a refusal costs nothing.
    active = in_flight(ledger)
    if not args.dry_run and len(active) >= args.max_workers:
        die(
            f"worker cap reached: {len(active)} in flight, --max-workers {args.max_workers}. "
            "Delete finished workers with `delete --conv <id>` to free slots.",
            7,
        )

    quota = check_quota(1)
    if not args.dry_run and quota.get("checked") and not quota.get("sufficient"):
        die(
            f"insufficient quota: {quota.get('remaining')} remaining of "
            f"{quota.get('daily_limit')} daily. Nothing was launched.",
            8,
        )

    payload = {
        "initial_message": {
            "role": "user",
            "content": [{"type": "text", "text": prompt}],
            "run": True,
        },
        "selected_repository": args.repo,
        "selected_branch": args.base,
        "title": f"issue #{args.issue}: {args.slug}",
        "trigger": "openhands_api",
    }

    if args.dry_run:
        print(
            json.dumps(
                {
                    "ok": True,
                    "dry_run": True,
                    "branch": branch,
                    "guard": {
                        "in_flight": len(active),
                        "max_workers": args.max_workers,
                        "would_refuse": len(active) >= args.max_workers,
                        "quota": quota,
                    },
                    "payload": payload,
                },
                indent=2,
            )
        )
        return

    try:
        body = request("POST", "/api/v1/app-conversations", payload)
    except ApiError as exc:
        die(f"launch failed: {exc}", 4)

    task_id = (body or {}).get("id")
    worker = {
        "issue": args.issue,
        "slug": args.slug,
        "repo": args.repo,
        "branch": branch,
        "base": args.base,
        "start_task_id": task_id,
        "conversation_id": (body or {}).get("app_conversation_id"),
        "sandbox_id": (body or {}).get("sandbox_id"),
        "status": (body or {}).get("status", "UNKNOWN"),
        "launched_at": now(),
    }

    # A launch is accepted before it is provisioned: quota and other failures
    # arrive as status ERROR with app_conversation_id null. Poll briefly so a
    # failed launch is never reported as a running worker.
    deadline = time.time() + args.wait
    while time.time() < deadline and not worker["conversation_id"]:
        if worker.get("status") in TERMINAL_START_STATES:
            break
        time.sleep(args.interval)
        refresh_worker(worker)

    upsert_worker(ledger, worker)
    save_ledger(ledger)

    ok = bool(worker.get("conversation_id")) and worker.get("status") not in TERMINAL_START_STATES
    result = {"ok": ok, "worker": worker}
    if not ok:
        result["error"] = worker.get("detail") or f"launch did not provision (status {worker.get('status')})"
    print(json.dumps(result, indent=2))
    if not ok:
        raise SystemExit(4)


def refresh_worker(worker: dict) -> dict:
    """Poll a start-task until the conversation id exists, then read live state."""
    task_id = worker.get("start_task_id")
    if task_id:
        try:
            body = request("GET", f"/api/v1/app-conversations/start-tasks?ids={task_id}")
            rows = items_of(body)
            if rows:
                row = rows[0]
                worker["status"] = row.get("status", worker.get("status"))
                worker["detail"] = row.get("detail")
                if row.get("app_conversation_id"):
                    worker["conversation_id"] = row["app_conversation_id"]
                if row.get("sandbox_id"):
                    worker["sandbox_id"] = row["sandbox_id"]
        except ApiError as exc:
            worker["status"] = worker.get("status", "UNKNOWN")
            worker["detail"] = str(exc)

    conv = worker.get("conversation_id")
    if conv:
        try:
            body = request("GET", f"/api/v1/app-conversations?ids={conv}")
            rows = items_of(body)
            if rows:
                row = rows[0]
                worker["sandbox_id"] = row.get("sandbox_id") or worker.get("sandbox_id")
                worker["conversation_status"] = row.get("status")
                worker["updated_at"] = row.get("updated_at")
        except ApiError as exc:
            worker["conversation_status"] = f"unreadable: {exc.status}"
    return worker


def cmd_status(args) -> None:
    ledger = load_ledger()
    if not ledger["workers"]:
        print(json.dumps({"ok": True, "workers": [], "note": "ledger is empty"}))
        return

    deadline = time.time() + args.timeout
    while True:
        for worker in ledger["workers"]:
            if worker.get("status") not in TERMINAL_START_STATES:
                refresh_worker(worker)
        save_ledger(ledger)

        pending = [
            w for w in ledger["workers"] if w.get("status") not in TERMINAL_START_STATES
        ]
        if not args.wait or not pending or time.time() >= deadline:
            break
        time.sleep(args.interval)

    # Sandbox collisions defeat the whole point: report them explicitly.
    by_sandbox: dict[str, list[str]] = {}
    for worker in ledger["workers"]:
        sandbox = worker.get("sandbox_id")
        if sandbox:
            by_sandbox.setdefault(sandbox, []).append(worker.get("conversation_id") or "?")

    collisions = [
        {"sandbox_id": sandbox, "conversations": convs}
        for sandbox, convs in by_sandbox.items()
        if len(convs) > 1
    ]

    print(
        json.dumps(
            {
                "ok": True,
                "workers": ledger["workers"],
                "sandbox_collisions": collisions,
                "distinct_sandboxes": len(by_sandbox),
                "worker_count": len(ledger["workers"]),
            },
            indent=2,
        )
    )


def cmd_diff(args) -> None:
    conv = args.conv
    # git/diff requires a `path`; git/changes returns the whole changeset and is
    # what a reviewer actually needs. Prefer the latter, fall back for one file.
    if args.path:
        query = f"path={urllib.parse.quote(args.path)}"
        if args.ref:
            query += f"&ref={urllib.parse.quote(args.ref)}"
        endpoint = f"/api/v1/app-conversations/{conv}/git/diff?{query}"
    else:
        endpoint = f"/api/v1/app-conversations/{conv}/git/changes"

    try:
        body = request("GET", endpoint)
    except ApiError as exc:
        hints = {
            422: " 422 usually means the conversation has no running sandbox yet, "
            "or its workspace is not a git repository.",
            404: " 404 means the conversation is not reachable: its sandbox is stopped, "
            "or the id is wrong.",
        }
        die(f"diff unavailable: {exc}{hints.get(exc.status, '')}", 5)
    print(json.dumps({"ok": True, "conversation_id": conv, "changes": body}, indent=2))


def cmd_followup(args) -> None:
    payload = {
        "role": "user",
        "content": [{"type": "text", "text": args.message}],
        "run": args.run,
    }
    try:
        body = request(
            "POST",
            f"/api/v1/app-conversations/{args.conv}/send-message",
            payload,
            timeout=args.timeout,
        )
    except ApiError as exc:
        if exc.status == 0:
            die(
                "send-message did not answer in time. A busy worker can hold the "
                "request open; queue the message instead with "
                f"POST /api/v1/conversations/{args.conv}/pending-messages.",
                6,
            )
        die(f"followup failed: {exc}", 6)
    print(json.dumps({"ok": True, "conversation_id": args.conv, "response": body}, indent=2))


def cmd_delete(args) -> None:
    ledger = load_ledger()
    targets = (
        [w.get("conversation_id") for w in ledger["workers"] if w.get("conversation_id")]
        if args.all
        else [args.conv]
    )
    if not targets:
        die("nothing to delete", 3)

    results = []
    for conv in targets:
        try:
            request("DELETE", f"/api/v1/app-conversations/{conv}")
            results.append({"conversation_id": conv, "deleted": True})
            for worker in ledger["workers"]:
                if worker.get("conversation_id") == conv:
                    worker["deleted"] = True
                    worker["deleted_at"] = now()
        except ApiError as exc:
            results.append({"conversation_id": conv, "deleted": False, "error": str(exc)})

    if args.all:
        ledger["workers"] = [
            w for w in ledger["workers"] if w.get("conversation_id") not in targets
        ]
    save_ledger(ledger)
    print(json.dumps({"ok": True, "results": results, "in_flight": len(in_flight(ledger))}, indent=2))


def cmd_list(args) -> None:
    body = request("GET", f"/api/v1/app-conversations/search?limit={args.limit}")
    rows = [
        {
            "conversation_id": row.get("id"),
            "title": (row.get("title") or "")[:70],
            "sandbox_id": row.get("sandbox_id"),
            "created_at": row.get("created_at"),
            "updated_at": row.get("updated_at"),
        }
        for row in items_of(body)
    ]
    print(json.dumps({"ok": True, "count": len(rows), "conversations": rows}, indent=2))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)

    dispatch = sub.add_parser("dispatch", help="launch one worker conversation")
    dispatch.add_argument("--repo", required=True, help="owner/name")
    dispatch.add_argument("--issue", required=True, help="issue number")
    dispatch.add_argument("--slug", required=True, help="short description for the branch")
    dispatch.add_argument("--base", default="main")
    dispatch.add_argument("--branch", help="override the generated issue/<n>-<slug>")
    dispatch.add_argument("--dry-run", action="store_true", help="print payload, launch nothing")
    dispatch.add_argument(
        "--max-workers",
        type=int,
        default=4,
        help="refuse to launch when this many provisioned workers are in flight (default 4)",
    )
    dispatch.add_argument("--wait", type=int, default=45, help="seconds to wait for provisioning")
    dispatch.add_argument("--interval", type=int, default=5)
    dispatch.set_defaults(func=cmd_dispatch)

    status = sub.add_parser("status", help="refresh every worker in the ledger")
    status.add_argument("--wait", action="store_true", help="poll until all reach a terminal state")
    status.add_argument("--timeout", type=int, default=1800)
    status.add_argument("--interval", type=int, default=15)
    status.set_defaults(func=cmd_status)

    diff = sub.add_parser("diff", help="read a worker's changes over HTTP")
    diff.add_argument("--conv", required=True)
    diff.add_argument("--path", help="diff one file instead of the whole changeset")
    diff.add_argument("--ref", help="optional git ref to diff against")
    diff.set_defaults(func=cmd_diff)

    followup = sub.add_parser("followup", help="send a message to a worker")
    followup.add_argument("--conv", required=True)
    followup.add_argument("--message", required=True)
    followup.add_argument("--run", action="store_true", help="run the agent after sending")
    followup.add_argument("--timeout", type=int, default=30)
    followup.set_defaults(func=cmd_followup)

    delete = sub.add_parser("delete", help="delete worker conversations")
    group = delete.add_mutually_exclusive_group(required=True)
    group.add_argument("--conv")
    group.add_argument("--all", action="store_true")
    delete.set_defaults(func=cmd_delete)

    listing = sub.add_parser("list", help="list recent conversations in the account")
    listing.add_argument("--limit", type=int, default=20)
    listing.set_defaults(func=cmd_list)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
