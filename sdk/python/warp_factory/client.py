"""A synchronous client for the Factory Floor v1 HTTP API.

The client is a thin wrapper over HTTP: it imports nothing from the server, it
does not retry, and it does not cache. Every method returns the decoded JSON
body unchanged, so callers see the envelope the route documents -- a list is
``{"data": [...], "next_cursor": ...}``.

Every failure is a :class:`FactoryApiError`. ``code`` mirrors the server's
error vocabulary (``resource_not_found``, ``invalid_request``, ...) with two
client-side values: ``network_error`` when the request never completed (then
``status`` is 0) and ``internal_error`` when the response was not JSON.

Each attribute mirrors one route group:

* ``factories.list()`` and ``factories.get(uid)``: ``/api/v1/factory``.
* ``tasks.list(factory_uid)``, ``tasks.create(factory_uid, prompt, title=None)``
  and ``tasks.get(factory_uid, task_uid)``: ``/api/v1/factory/{uid}/tasks``.
* ``runs.list(state=None)`` and ``runs.get(run_id)``: ``/api/v1/agent/runs``.
  The list omits each run's ``prompt``; ``runs.get`` returns the full run,
  including it.
* ``scorers.list(factory_uid)``: ``/api/v1/factory/{uid}/scorers``.
* ``metrics.get(factory_uid, from_=None, to=None)``:
  ``/api/v1/factory/{uid}/metrics``.
* ``schemas.catalog()``: ``/api/v1/factory-files/schemas``.
"""

from __future__ import annotations

from typing import Any
from urllib.parse import quote

import httpx

__all__ = ["FactoryApiError", "FactoryClient"]

DEFAULT_TIMEOUT = 30.0
_MAX_TITLE_LENGTH = 200


class FactoryApiError(Exception):
    """A failed API call carrying the server error code."""

    def __init__(self, code: str, message: str, status: int, details: Any = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status
        self.details = details

    def __str__(self) -> str:
        return f"{self.code}: {self.message}"


def _path_segment(value: str) -> str:
    return quote(value, safe="")


def _derive_title(prompt: str) -> str:
    """The server's default title: the prompt's first line, capped at 200."""
    first_line = prompt.split("\n", 1)[0].strip()
    return (first_line or prompt.strip())[:_MAX_TITLE_LENGTH]


def _query(**values: Any) -> dict[str, Any]:
    return {key: value for key, value in values.items() if value is not None}


class _Factories:
    def __init__(self, client: "FactoryClient") -> None:
        self._client = client

    def list(self) -> dict[str, Any]:
        return self._client._request("GET", "/api/v1/factory")

    def get(self, uid: str) -> dict[str, Any]:
        return self._client._request("GET", f"/api/v1/factory/{_path_segment(uid)}")


class _Tasks:
    def __init__(self, client: "FactoryClient") -> None:
        self._client = client

    def list(
        self,
        factory_uid: str,
        limit: int | None = None,
        cursor: str | None = None,
    ) -> dict[str, Any]:
        return self._client._request(
            "GET",
            f"/api/v1/factory/{_path_segment(factory_uid)}/tasks",
            params=_query(limit=limit, cursor=cursor),
        )

    def create(
        self,
        factory_uid: str,
        prompt: str,
        title: str | None = None,
    ) -> dict[str, Any]:
        # The route requires a title; `title` is optional here so a caller can
        # pass a prompt alone and get the server's documented default.
        return self._client._request(
            "POST",
            f"/api/v1/factory/{_path_segment(factory_uid)}/tasks",
            json_body={
                "title": title if title is not None else _derive_title(prompt),
                "prompt": prompt,
            },
        )

    def get(self, factory_uid: str, task_uid: str) -> dict[str, Any]:
        return self._client._request(
            "GET",
            f"/api/v1/factory/{_path_segment(factory_uid)}/tasks/{_path_segment(task_uid)}",
        )


class _Runs:
    def __init__(self, client: "FactoryClient") -> None:
        self._client = client

    def list(
        self,
        state: str | None = None,
        limit: int | None = None,
        cursor: str | None = None,
    ) -> dict[str, Any]:
        return self._client._request(
            "GET",
            "/api/v1/agent/runs",
            params=_query(state=state, limit=limit, cursor=cursor),
        )

    def get(self, run_id: str) -> dict[str, Any]:
        return self._client._request(
            "GET", f"/api/v1/agent/runs/{_path_segment(run_id)}"
        )


class _Scorers:
    def __init__(self, client: "FactoryClient") -> None:
        self._client = client

    def list(self, factory_uid: str) -> dict[str, Any]:
        return self._client._request(
            "GET", f"/api/v1/factory/{_path_segment(factory_uid)}/scorers"
        )


class _Metrics:
    def __init__(self, client: "FactoryClient") -> None:
        self._client = client

    def get(
        self,
        factory_uid: str,
        from_: str | None = None,
        to: str | None = None,
    ) -> dict[str, Any]:
        # The query names are `from`/`to`; only the Python argument is `from_`.
        return self._client._request(
            "GET",
            f"/api/v1/factory/{_path_segment(factory_uid)}/metrics",
            params=_query(**{"from": from_, "to": to}),
        )


class _Schemas:
    def __init__(self, client: "FactoryClient") -> None:
        self._client = client

    def catalog(self) -> dict[str, Any]:
        return self._client._request("GET", "/api/v1/factory-files/schemas")


class FactoryClient:
    """A client for ``base_url`` authenticated with an optional ``api_key``.

    ``client`` accepts any object with an httpx-compatible ``request()``, which
    lets a caller share a connection pool or a transport. A client passed in is
    not closed by :meth:`close`.
    """

    def __init__(
        self,
        base_url: str,
        api_key: str | None = None,
        client: Any = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self._owns_client = client is None
        self._client = client if client is not None else httpx.Client(timeout=DEFAULT_TIMEOUT)

        self.factories = _Factories(self)
        self.tasks = _Tasks(self)
        self.runs = _Runs(self)
        self.scorers = _Scorers(self)
        self.metrics = _Metrics(self)
        self.schemas = _Schemas(self)

    def _request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        json_body: Any = None,
    ) -> dict[str, Any]:
        headers = {"accept": "application/json"}
        if self.api_key:
            headers["authorization"] = f"Bearer {self.api_key}"
        try:
            response = self._client.request(
                method,
                self.base_url + path,
                params=params,
                json=json_body,
                headers=headers,
            )
        except httpx.RequestError as error:
            raise FactoryApiError("network_error", str(error), 0) from error

        try:
            body = response.json()
        except ValueError:
            raise FactoryApiError(
                "internal_error",
                f"the server returned a non-JSON body (HTTP {response.status_code})",
                response.status_code,
            ) from None

        if response.is_error:
            envelope = body.get("error") if isinstance(body, dict) else None
            if isinstance(envelope, dict):
                raise FactoryApiError(
                    str(envelope.get("code") or "internal_error"),
                    str(envelope.get("message") or response.reason_phrase),
                    response.status_code,
                    envelope.get("details"),
                )
            raise FactoryApiError(
                "internal_error",
                f"unexpected HTTP {response.status_code} response",
                response.status_code,
            )
        return body

    def close(self) -> None:
        if self._owns_client:
            self._client.close()

    def __enter__(self) -> "FactoryClient":
        return self

    def __exit__(self, *exc_info: object) -> None:
        self.close()
