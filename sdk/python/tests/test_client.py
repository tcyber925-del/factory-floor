"""The Python SDK's smoke test against a real server.

`npm run start:test` boots the API against a throwaway database and seeds it.
The `client` fixture owns that process: it picks a free port, passes it through
`PORT`, waits for `/api/health`, mints an API key, and stops the whole process
group at teardown so no listener survives the run.
"""

from __future__ import annotations

import os
import signal
import socket
import subprocess
import time
from pathlib import Path

import httpx
import pytest

from warp_factory import FactoryApiError, FactoryClient

REPO_ROOT = Path(__file__).resolve().parents[3]
DEMO_FACTORY = "demo-payments"
SEEDED_EMAIL = "lin@acme.dev"
SEEDED_PASSWORD = "factory"
STARTUP_TIMEOUT_SECONDS = 120.0
SHUTDOWN_TIMEOUT_SECONDS = 20.0


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


def _log_tail(path: Path, lines: int = 40) -> str:
    try:
        return "\n".join(path.read_text(errors="replace").splitlines()[-lines:])
    except OSError:
        return "(no server log)"


def _wait_for_health(base_url: str, process: subprocess.Popen, log_path: Path) -> None:
    deadline = time.monotonic() + STARTUP_TIMEOUT_SECONDS
    with httpx.Client(timeout=5.0) as probe:
        while time.monotonic() < deadline:
            if process.poll() is not None:
                raise RuntimeError(
                    f"npm run start:test exited with {process.returncode}\n{_log_tail(log_path)}"
                )
            try:
                if probe.get(f"{base_url}/api/health").status_code == 200:
                    return
            except httpx.RequestError:
                pass
            time.sleep(0.25)
    raise RuntimeError(
        f"the API did not become healthy within {STARTUP_TIMEOUT_SECONDS:.0f}s\n"
        f"{_log_tail(log_path)}"
    )


def _create_api_key(base_url: str) -> str:
    with httpx.Client(base_url=base_url, timeout=10.0) as session:
        login = session.post(
            "/api/app/login",
            json={"email": SEEDED_EMAIL, "password": SEEDED_PASSWORD},
        )
        login.raise_for_status()
        created = session.post("/api/app/api-keys", json={"name": "python-sdk-test"})
        created.raise_for_status()
        return str(created.json()["key"])


def _signal_group(process: subprocess.Popen, sig: int) -> None:
    if os.name == "posix":
        try:
            os.killpg(os.getpgid(process.pid), sig)
            return
        except ProcessLookupError:
            return
    process.send_signal(sig)


def _stop(process: subprocess.Popen) -> None:
    if process.poll() is not None:
        return
    _signal_group(process, signal.SIGTERM)
    try:
        process.wait(timeout=SHUTDOWN_TIMEOUT_SECONDS)
    except subprocess.TimeoutExpired:
        _signal_group(process, getattr(signal, "SIGKILL", signal.SIGTERM))
        process.wait(timeout=SHUTDOWN_TIMEOUT_SECONDS)


@pytest.fixture(scope="session")
def client(tmp_path_factory: pytest.TempPathFactory):
    port = _free_port()
    base_url = f"http://127.0.0.1:{port}"
    db_dir = tmp_path_factory.mktemp("factory-db")
    log_path = db_dir / "server.log"
    env = {
        **os.environ,
        "PORT": str(port),
        "HOST": "127.0.0.1",
        "APP_URL": base_url,
        "DATABASE_URL": f"file:{db_dir / 'factory.db'}",
    }

    with log_path.open("wb") as log:
        process = subprocess.Popen(
            ["npm", "run", "start:test"],
            cwd=REPO_ROOT,
            env=env,
            stdout=log,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
    try:
        _wait_for_health(base_url, process, log_path)
        with FactoryClient(base_url, api_key=_create_api_key(base_url)) as api:
            yield api
    finally:
        _stop(process)


def test_list_factories_returns_seeded_factory(client: FactoryClient):
    page = client.factories.list()
    assert page["next_cursor"] is None
    assert DEMO_FACTORY in [factory["uid"] for factory in page["data"]]

    catalog = client.schemas.catalog()
    assert catalog["versions"][0]["version"] == "v1alpha1"

    runs = client.runs.list(state="SUCCEEDED")
    assert isinstance(runs["data"], list)
    assert all(run["status"] == "SUCCEEDED" for run in runs["data"])

    metrics = client.metrics.get(DEMO_FACTORY, from_="2020-01-01", to="2020-01-31")
    assert (metrics["from"], metrics["to"]) == ("2020-01-01", "2020-01-31")


def test_create_and_get_task(client: FactoryClient):
    created = client.tasks.create(
        DEMO_FACTORY,
        prompt="Prove the Python SDK can create and read a task",
        title="Python SDK round trip",
    )
    task_uid = created["task"]["uid"]

    fetched = client.tasks.get(DEMO_FACTORY, task_uid)
    assert fetched["task"]["uid"] == task_uid
    assert fetched["task"]["title"] == "Python SDK round trip"
    assert isinstance(fetched["runs"], list)

    untitled = client.tasks.create(DEMO_FACTORY, prompt="Title from the first line\nsecond line")
    assert untitled["task"]["title"] == "Title from the first line"


def test_missing_resource_raises_typed_error(client: FactoryClient):
    with pytest.raises(FactoryApiError) as missing_factory:
        client.factories.get("no-such-factory")
    assert missing_factory.value.code == "resource_not_found"
    assert missing_factory.value.status == 404

    with pytest.raises(FactoryApiError) as missing_task:
        client.tasks.get(DEMO_FACTORY, "no-such-task")
    assert missing_task.value.code == "resource_not_found"
    assert missing_task.value.status == 404


def test_create_run_and_read_its_prompt_back(client: FactoryClient):
    prompt = "Prove the Python SDK can read a run's prompt"
    created = client.tasks.create(DEMO_FACTORY, prompt=prompt, title="Python SDK run read")

    fetched = client.runs.get(created["run"]["uid"])
    assert fetched["run"]["uid"] == created["run"]["uid"]
    assert fetched["run"]["prompt"] == prompt
    assert fetched["work_item_uid"] == created["task"]["uid"]


def test_list_scorers(client: FactoryClient):
    page = client.scorers.list(DEMO_FACTORY)
    assert page["next_cursor"] is None
    assert len(page["data"]) == 2
    assert all(scorer["uid"] and scorer["name"] for scorer in page["data"])


def test_pagination_cursor_round_trip(client: FactoryClient):
    first = client.tasks.list(DEMO_FACTORY, limit=2)
    assert len(first["data"]) == 2
    assert first["next_cursor"]

    second = client.tasks.list(DEMO_FACTORY, limit=2, cursor=first["next_cursor"])
    assert len(second["data"]) == 2
    first_uids = {task["uid"] for task in first["data"]}
    assert first_uids.isdisjoint({task["uid"] for task in second["data"]})
