"""Lap catalogue and lap traces for a session, from OpenF1 (design D5-D7).

This module does the fetching and caching; the logic is in ``lap_catalogue`` (labels), ``lap_samples`` (filter,
distance) and ``driving_events`` (braking and throttle points), all pure.

A catalogue costs four OpenF1 requests per session (``/drivers``, ``/laps``, ``/race_control`` and ``/pit``, all
drivers at once; ``/laps`` and ``/pit`` are shared with the track build). A lap trace adds two: ``/location`` and
``/car_data`` for one driver over the lap window ±2 s, with the same filter the track build uses, so a lap the
track was built from costs one. All of them go through the shared OpenF1 client, so they are rate-limited and
cached like every other OpenF1 request. A trace's distances and corners come from the session's track, through
the track module's own cached builder.

Caching follows the track's pattern: the payload of a finished session is written next to the session's track,
under ``backend/.cache/track/<year>/<event-slug>/<session>/lap-traces/`` (temporary file, then ``os.replace``), and
served from there before the session is even resolved, so no upstream service is asked. Anything else is kept in
memory: 60 s for a session that is not final yet, like OpenF1's own responses, and 10 minutes when a finished
session's payload could not be written, or for a trace measured on a track without corners (so it gains them once
the track is rebuilt with MultiViewer's corners).
"""
from __future__ import annotations

import re
import threading
import time
from pathlib import Path
from typing import Any

from . import driving_events, lap_samples, openf1, track
from .lap_catalogue import Catalogue, Lap, build_catalogue

CACHE_SCHEMA = 4  # bump when a payload changes, so old files are ignored
_SAFE_CODE = re.compile(r"^[A-Z0-9]{1,8}$")  # driver codes (or car numbers) that may name a cache file
UNWRITTEN_TTL_SECONDS = 600.0
WINDOW_NOTE_S = 1.0  # lap time longer than the window by more than this gets a note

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


def traceable_lap(catalogue: Catalogue, code: str, number: int, resolved: openf1.OpenF1Session) -> Lap:
    """The catalogue's lap, or ``openf1.NotFoundError`` for an unknown driver, a lap not driven or an incomplete lap."""
    driver = catalogue.driver(code)
    label = _label(resolved)
    if driver is None:
        raise openf1.NotFoundError(f"There is no driver '{code}' in the {label}.")
    lap = catalogue.lap(driver.code, number)
    if lap is None:
        raise openf1.NotFoundError(f"{driver.code} did not drive lap {number} in the {label}.")
    if lap.incomplete:
        missing = "start" if lap.date_start is None else "end"
        raise openf1.NotFoundError(f"Lap {number} of {driver.code} has no {missing} time, so it cannot be traced.")
    return lap


def source_lap(lap: Lap) -> track.SourceLap:
    """The lap's window as the track module describes laps, so the ``/location`` request of a lap whose window is
    its lap time is the one the track build makes."""
    return track.SourceLap(lap.driver_number, lap.lap, lap.window_s, lap.date_start)


def window_note(lap: Lap, previous: Lap | None) -> str | None:
    """A note when the source's lap time is more than ``WINDOW_NOTE_S`` longer than the lap's window (see
    ``lap_catalogue``), saying where the trace ends and, when the times show it, where the extra time comes from."""
    if lap.lap_time_s is None or lap.window_s is None or lap.lap_time_s - lap.window_s <= WINDOW_NOTE_S:
        return None
    note = (f"OpenF1 gives this lap a time of {lap.lap_time_s:.3f} s, but the driver's next lap starts "
            f"{lap.window_s:.3f} s after this lap's start, so the trace ends there.")
    if previous is not None and not previous.incomplete:
        before = (lap.date_start - previous.date_end).total_seconds()
        if before > 0 and abs(before + lap.window_s - lap.lap_time_s) <= WINDOW_NOTE_S:
            note += (f" The lap time also counts the {before:.1f} s from the end of the previous lap to this lap's "
                     "start time.")
    return note


def lap_trace(year: int, event: str, session: str | None, resolved: openf1.OpenF1Session, code: str, number: int,
              client: openf1.OpenF1Client | None = None, multiviewer: openf1.OpenF1Client | None = None) -> dict:
    """One lap's trace payload (apart from ``provider`` and OpenF1's sentence in ``data_source``).

    Raises ``openf1.NotFoundError`` for an unknown driver, a lap not driven, an incomplete lap, a lap without
    position or car samples, or a session without a track; ``openf1.OpenF1Error`` when OpenF1 fails.
    """
    return _build_trace(year, event, session, resolved, code, number, client, multiviewer)[0]


def _build_trace(year: int, event: str, session: str | None, resolved: openf1.OpenF1Session, code: str, number: int,
                 client: openf1.OpenF1Client | None, multiviewer: openf1.OpenF1Client | None) -> tuple[dict, dict]:
    """The trace payload and the track payload it was measured on."""
    client = client or openf1.default_client()
    catalogue = session_catalogue(resolved, client)
    lap = traceable_lap(catalogue, code, number, resolved)
    previous = catalogue.lap(lap.driver, lap.lap - 1)
    source = source_lap(lap)
    params = track.location_params(lap.driver_number, *track.lap_window(source))
    location = _rows(client.session_get(resolved, "location", params), "location")
    car_rows = _rows(client.session_get(resolved, "car_data", params), "car_data")
    samples = track.parse_location(location, source)
    t0 = source.date_start.timestamp()
    car = lap_samples.car_samples(car_rows, t0)
    if not samples.in_lap.any():
        raise openf1.NotFoundError(f"OpenF1 has no position data for lap {number} of {lap.driver}.")
    if not any(0 <= sample["t_s"] <= source.lap_duration for sample in car):
        raise openf1.NotFoundError(f"OpenF1 has no car data for lap {number} of {lap.driver}.")
    geometry = track.cached_track(year, event, session) or track.session_track(year, event, session, resolved,
                                                                               client, multiviewer)
    line = lap_samples.TrackLine.from_payload(geometry)
    positions = lap_samples.process_positions(samples, line, pit_out=lap.has("pit_out"), pit_in=lap.has("pit_in"),
                                             last_lap=catalogue.lap(lap.driver, lap.lap + 1) is None)
    if not ((positions.t >= samples.t_start) & (positions.t <= samples.t_end)).any():
        raise openf1.NotFoundError(f"OpenF1 has no usable position data for lap {number} of {lap.driver}: every "
                                   "sample in the lap was a glitch.")
    channels = lap_samples.channels(car)
    car_interval = lap_samples.median_interval([sample["t_s"] for sample in car])
    events = driving_events.lap_events(car, positions.t - t0, positions.distance, positions.xyz, line.corners,
                                       line.length, car_interval)
    payload = {
        "year": resolved.year,
        "event": resolved.meeting_name,
        "session": resolved.session_name,
        "driver": lap.driver,
        "lap": lap.lap,
        "lap_time_s": lap.lap_time_s,
        "sector_times_s": list(lap.sector_times_s),
        "labels": list(lap.labels),
        "position": position_samples(positions, t0),
        "car": car,
        "channels": channels,
        "events": events,
        "detection_rules": dict(driving_events.DETECTION_RULES),
        "sample_interval_s": {"position": lap_samples.median_interval(positions.t), "car": car_interval},
        "notes": lap_samples.notes(positions, channels) + [note for note in [window_note(lap, previous)] if note],
        "data_source": trace_data_source(lap, geometry),
    }
    return payload, geometry


def cached_trace(year: int, event: str, session: str | None, code: str, number: int) -> dict | None:
    """A stored trace for the selection (memory first, then disk), or ``None``. Contacts no upstream service.

    Raises ``openf1.UnsupportedSelectionError`` for practice and unknown session values, like resolution does.
    """
    key = track.cache_key(year, event, session)
    code = str(code).strip().upper()
    if not _SAFE_CODE.match(code):
        return None  # not a driver code: never part of a cache path; resolution answers 404
    return _cached(("trace", *key, code, int(number)), _trace_path(key, code, number))


def session_trace_payload(year: int, event: str, session: str | None, code: str, number: int,
                          resolved: openf1.OpenF1Session, client: openf1.OpenF1Client | None = None,
                          multiviewer: openf1.OpenF1Client | None = None) -> dict:
    """Build one lap's trace payload and cache it.

    On disk only once the session is final and its track has corners, like the track itself: a trace measured on
    a track built while MultiViewer was unavailable names no corners, so it is kept in memory for 10 minutes and
    then rebuilt, picking up corners once the track has them.
    """
    client = client or openf1.default_client()
    key = track.cache_key(year, event, session)
    payload, geometry = _build_trace(year, event, session, resolved, code, number, client, multiviewer)
    code = payload["driver"].upper()
    final = client.is_final(resolved.date_end)
    cornered = geometry.get("corners_source") == "multiviewer" and bool(geometry.get("corners"))
    _store(("trace", *key, code, int(number)), _trace_path(key, code, number), payload, final=final,
           ttl=None if cornered or not final else track.CORNERLESS_TTL_SECONDS)
    return payload


def position_samples(positions: lap_samples.Positions, t0: float) -> list[dict]:
    return [{"t_s": round(float(t) - t0, 3), "x": round(float(x), 2), "y": round(float(y), 2),
             "z": round(float(z), 2) if z == z else None, "distance_m": round(float(distance), 2),
             "pit_lane": bool(pit_lane)}
            for t, (x, y, z), distance, pit_lane in zip(positions.t, positions.xyz, positions.distance,
                                                         positions.pit_lane)]


def trace_data_source(lap: Lap, geometry: dict) -> str:
    parts = [
        f"Position and car samples of car {lap.driver_number} from /location and /car_data over the lap window ±2 s, "
        "as the source sent them: converted to metres, seconds and an on/off brake, not resampled or smoothed.",
        "distance_m is measured along the session's reconstructed track centreline (see /track) by projecting each "
        "position sample onto it; heights share the track's datum.",
        "Braking and throttle events are detected on the server from the source car samples (see detection_rules).",
    ]
    if geometry.get("corners_source") != "multiviewer" or not geometry.get("corners"):
        parts.append("The track has no corner numbers (the circuit outline service, MultiViewer, was unavailable or "
                     "had none), so no event names a corner.")
    return " ".join(parts)


# Cache ---------------------------------------------------------------------------------------------------------


def _folder(key: tuple[int, str, str]) -> Path:
    year, slug, code = key
    return track.CACHE_DIR / str(year) / slug / code / "lap-traces"


def _catalogue_path(key: tuple[int, str, str]) -> Path:
    return _folder(key) / f"catalogue-v{CACHE_SCHEMA}.json"


def _trace_path(key: tuple[int, str, str], code: str, number: int) -> Path:
    return _folder(key) / f"{code}-{int(number)}-v{CACHE_SCHEMA}.json"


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


def _label(session: openf1.OpenF1Session) -> str:
    return " ".join(str(part) for part in (session.meeting_name, session.year, session.session_name) if part)


def _rows(data: Any, endpoint: str) -> list[dict]:
    if not isinstance(data, list):
        raise openf1.OpenF1Error(f"OpenF1 returned an unexpected {endpoint} response.")
    return data
