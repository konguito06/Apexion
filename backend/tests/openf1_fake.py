"""An offline stand-in for OpenF1 and MultiViewer, shared by the lap trace tests. Nothing here touches the network."""
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import unquote, urlsplit

from app import openf1, track

FIXTURES = Path(__file__).parent / "fixtures"
TODAY = datetime(2026, 12, 7, tzinfo=timezone.utc)  # every fixture session is long final
_QUERY_ITEM = re.compile(r"^([a-z_]+)(>=|<=|>|<|=)(.*)$")


def _when(value):
    moment = datetime.fromisoformat(value)
    return moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)


class FakeOpenF1:
    """Serves ``rows[endpoint]`` like OpenF1: filtered by ``driver_number`` and ``date>``/``date<``, 404 "No results
    found." when nothing matches. The recorded ``/meetings`` and ``/sessions`` year lists come from the fixtures.
    ``circuit`` is MultiViewer's payload, an HTTP status to answer with, or ``None`` for 404. Endpoints in
    ``failing`` answer 502. Every URL asked for is recorded in ``calls``."""

    def __init__(self, rows, circuit=None, failing=()):
        self.rows = rows
        self.circuit = circuit
        self.failing = set(failing)
        self.calls = []

    def __call__(self, url, headers, timeout):
        self.calls.append(url)
        if url.startswith(track.MULTIVIEWER_URL):
            if self.circuit is None or isinstance(self.circuit, int):
                return openf1.Response(self.circuit or 404, {}, b'{"error": "unavailable"}')
            return openf1.Response(200, {}, json.dumps(self.circuit).encode())
        parts = urlsplit(url)
        endpoint = parts.path.rsplit("/", 1)[-1]
        filters = [_QUERY_ITEM.match(unquote(item)).groups() for item in parts.query.split("&") if item]
        if endpoint in self.failing:
            return openf1.Response(502, {}, b'{"detail": "Bad Gateway"}')
        if endpoint in ("meetings", "sessions"):
            year = dict((field, value) for field, _, value in filters)["year"]
            return openf1.Response(200, {}, (FIXTURES / "openf1" / f"{endpoint}_{year}.json").read_bytes())
        rows = self.rows.get(endpoint)
        if rows is None:
            return openf1.Response(404, {}, b'{"detail": "Not Found"}')
        for field, operator, value in filters:
            if field == "session_key":
                continue
            if field == "date":
                bound = _when(value)
                rows = [row for row in rows if (openf1.parse_time(row["date"]) > bound if operator == ">"
                                                else openf1.parse_time(row["date"]) < bound)]
            else:
                rows = [row for row in rows if str(row.get(field)) == value]
        if not rows:
            return openf1.Response(404, {}, b'{"detail": "No results found."}')
        return openf1.Response(200, {}, json.dumps(rows).encode())


def offline_client(transport, tmp_path, today=TODAY, **kwargs):
    """An OpenF1 client on ``transport`` that never waits for real and caches under ``tmp_path``."""
    clock = {"now": 0.0}

    def sleep(seconds):
        clock["now"] += seconds

    return openf1.OpenF1Client(transport=transport, clock=lambda: clock["now"], sleep=sleep, jitter=lambda: 0.0,
                               cache_dir=tmp_path / "openf1", now=lambda: today, schedule=lambda year: [], **kwargs)


def offline_multiviewer(transport, tmp_path):
    return offline_client(transport, tmp_path, base_url=track.MULTIVIEWER_URL, max_retries=track.MULTIVIEWER_RETRIES)


def refuse_everything(url, headers, timeout):
    raise AssertionError(f"no upstream request expected, got {url}")
