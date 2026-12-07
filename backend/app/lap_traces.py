"""Lap catalogue and lap traces for a session, from OpenF1 (design D5-D7).

This module does the fetching and caching; the logic is in ``lap_catalogue`` (labels), ``lap_samples`` (filter,
distance) and ``driving_events`` (braking and throttle points), all pure.

A catalogue costs four OpenF1 requests per session (``/drivers``, ``/laps``, ``/race_control`` and ``/pit``, all
drivers at once; ``/laps`` and ``/pit`` are shared with the track build). All of them go through the shared OpenF1
client, so they are rate-limited and cached like every other OpenF1 request.

Caching follows the track's pattern: the payload of a finished session is written next to the session's track,
under ``backend/.cache/track/<year>/<event-slug>/<session>/lap-traces/`` (temporary file, then ``os.replace``), and
served from there before the session is even resolved, so no upstream service is asked. Anything else is kept in
memory: 60 s for a session that is not final yet, like OpenF1's own responses, and 10 minutes when a finished
session's payload could not be written.
"""
from __future__ import annotations

import threading
import time
from pathlib import Path
from typing import Any

from . import openf1, track
from .lap_catalogue import Catalogue, build_catalogue

CACHE_SCHEMA = 1  # bump when a payload changes, so old files are ignored
UNWRITTEN_TTL_SECONDS = 600.0

_clock = time.monotonic  # replaced in tests
_memory: dict[tuple, tuple[float, dict]] = {}
_memory_guard = threading.Lock()


def session_catalogue(resolved: openf1.OpenF1Session, client: openf1.OpenF1Client | None = None) -> Catalogue:
    """Fetch the session's drivers, laps, race control messages and pit stops and build its catalogue.

    Raises ``openf1.OpenF1Error`` when OpenF1 fails.
    """
    client = client or openf1.default_client()
    drivers = _rows(client.session_get(resolved, "drivers"), "drivers")
    laps = _rows(client.session_get(resolved, "laps"), "laps")
    messages = _rows(client.session_get(resolved, "race_control"), "race_control")
    pits = _rows(client.session_get(resolved, "pit"), "pit")
    return build_catalogue(openf1.session_code(resolved.session_name), drivers, laps, messages, pits)


def catalogue_payload(resolved: openf1.OpenF1Session, catalogue: Catalogue) -> dict:
    """The catalogue route's JSON body, apart from ``provider`` (and OpenF1's sentence in ``data_source``)."""
    fastest = catalogue.fastest
    return {
        "year": resolved.year,
        "event": resolved.meeting_name,
        "session": resolved.session_name,
        "drivers": [{"number": driver.number, "code": driver.code, "name": driver.name, "team": driver.team,
                     "team_color": driver.team_color} for driver in catalogue.drivers],
        "laps": [{"driver": lap.driver, "lap": lap.lap, "lap_time_s": lap.lap_time_s,
                  "sector_times_s": list(lap.sector_times_s), "qualifying_phase": lap.qualifying_phase,
                  "labels": list(lap.labels)} for lap in catalogue.laps],
        "fastest": None if fastest is None else {"driver": fastest.driver, "lap": fastest.lap},
        "data_source": (
            "Laps, lap and sector times and pit-out laps from /laps, pit-in laps from /pit, drivers and team colours "
            "from /drivers. Safety car, VSC, red flag and deleted-lap labels and qualifying phases from race control "
            "messages (/race_control). Times the source does not give are null, never estimated."),
    }


def cached_catalogue(year: int, event: str, session: str | None) -> dict | None:
    """A stored catalogue for the selection (memory first, then disk), or ``None``. Contacts no upstream service.

    Raises ``openf1.UnsupportedSelectionError`` for practice and unknown session values, like resolution does.
    """
    key = track.cache_key(year, event, session)
    return _cached(("catalogue", *key), _catalogue_path(key))


def session_catalogue_payload(year: int, event: str, session: str | None, resolved: openf1.OpenF1Session,
                              client: openf1.OpenF1Client | None = None) -> dict:
    """Build the selection's catalogue payload and cache it (on disk once the session is final)."""
    client = client or openf1.default_client()
    key = track.cache_key(year, event, session)
    payload = catalogue_payload(resolved, session_catalogue(resolved, client))
    _store(("catalogue", *key), _catalogue_path(key), payload, final=client.is_final(resolved.date_end))
    return payload


# Cache ---------------------------------------------------------------------------------------------------------


def _folder(key: tuple[int, str, str]) -> Path:
    year, slug, code = key
    return track.CACHE_DIR / str(year) / slug / code / "lap-traces"


def _catalogue_path(key: tuple[int, str, str]) -> Path:
    return _folder(key) / f"catalogue-v{CACHE_SCHEMA}.json"


def _cached(key: tuple, path: Path) -> dict | None:
    with _memory_guard:
        entry = _memory.get(key)
        if entry is not None and entry[0] > _clock():
            return entry[1]
    stored = track.read_json(path)
    if (not isinstance(stored, dict) or stored.get("schema") != CACHE_SCHEMA
            or stored.get("track_schema") != track.SCHEMA_VERSION or stored.get("key") != list(key)
            or not isinstance(stored.get("payload"), dict)):
        return None  # missing, partly written, corrupt, foreign or from an older version: a miss
    return stored["payload"]


def _store(key: tuple, path: Path, payload: dict, final: bool, ttl: float | None = None) -> None:
    """On disk when final (and ``ttl`` is not forced); otherwise in memory for ``ttl`` seconds."""
    entry = {"schema": CACHE_SCHEMA, "track_schema": track.SCHEMA_VERSION, "key": list(key), "payload": payload}
    if final and ttl is None and track.write_json(path, entry):
        return
    if ttl is None:
        ttl = UNWRITTEN_TTL_SECONDS if final else openf1.MEMORY_TTL_SECONDS
    now = _clock()
    with _memory_guard:
        for stale in [stale for stale, (expires, _) in _memory.items() if expires <= now]:
            del _memory[stale]
        _memory[key] = (now + ttl, payload)


def _rows(data: Any, endpoint: str) -> list[dict]:
    if not isinstance(data, list):
        raise openf1.OpenF1Error(f"OpenF1 returned an unexpected {endpoint} response.")
    return data
