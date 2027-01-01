"""Track geometry for a session, built from the session's own laps (design D4).

This module does the fetching; the geometry itself is in ``track_geometry`` (pure numpy). Building a track picks
the session's three fastest clean laps (a lap time, neither a pit-out nor a pit-in lap), from different drivers
where possible, and fetches each one's ``/location`` over its lap window ±2 s through the shared OpenF1 client,
so those responses are rate-limited and cached like every other OpenF1 request.

Laps without position samples are skipped and the track is built from the others; one is enough. When none of
them has samples the session has no position data to build a track from, and cars could not be placed in it
either, so there is no outline-only fallback: the route answers 404.

Corner numbers and the usual map rotation come from MultiViewer's circuit API (unofficial and undocumented). It
may answer with an older layout's outline; only its corners are used, projected onto the session's own
centreline. MultiViewer failing never fails the track: it is then built without corners or rotation.

Caching: a track built from a finished session with corners is written to
``backend/.cache/track/<year>/<event-slug>/<session>/v<schema>.json`` (temporary file, then ``os.replace``) and
served from there, also after a restart, before the session is even resolved, so no upstream service is asked.
A track built without corners is never written to disk: it is kept in memory for 10 minutes and then rebuilt,
so corners appear once MultiViewer is back (the rebuild only costs the MultiViewer call, because the OpenF1
responses are cached). A track of a session that is not final yet is kept in memory like OpenF1's own responses.
"""
from __future__ import annotations

import json
import logging
import os
import tempfile
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import numpy as np

from . import openf1
from .lap_catalogue import pit_in_laps
from .track_geometry import (
    MIN_LAP_SAMPLES,
    Centreline,
    Corner,
    LapSamples,
    build_centreline,
    curvature,
    elevation_profile,
    heading_deg,
    place_corners,
)

LAPS_FOR_TRACK = 3
LAP_PADDING = timedelta(seconds=2)  # the same window the lap traces use, so the responses are shared
MULTIVIEWER_URL = "https://api.multiviewer.app/api/v1"
MULTIVIEWER_RETRIES = 2  # decoration only: give up sooner than for OpenF1
MULTIVIEWER_TIMEOUT_SECONDS = 10.0
CACHE_DIR = Path(__file__).resolve().parents[1] / ".cache" / "track"
SCHEMA_VERSION = 2  # bump when the payload changes, so old files are ignored
CORNERLESS_TTL_SECONDS = 600.0
WIDTH_M = 12.0  # nominal, not measured
COORDINATE_NOTE = (
    "Origin and axes are those of the F1 timing feed's position data (as served by OpenF1), converted from "
    "decimetres to metres: right-handed with z up. Heights are relative to the lowest centreline point. "
    "Headings are degrees anticlockwise from the +x axis.")

log = logging.getLogger(__name__)
_clock = time.monotonic  # replaced in tests
_memory: dict[tuple[int, str, str], tuple[float, dict]] = {}
_memory_guard = threading.Lock()
_build_locks: dict[tuple[int, str, str], threading.Lock] = {}
_build_locks_guard = threading.Lock()


@dataclass(frozen=True)
class SourceLap:
    """A clean lap the track can be built from."""

    driver_number: int
    lap_number: int
    lap_duration: float
    date_start: datetime

    @property
    def date_end(self) -> datetime:
        return self.date_start + timedelta(seconds=self.lap_duration)


@dataclass(frozen=True)
class Circuit:
    """What MultiViewer gives the track: corners (positions in metres) and the usual map rotation."""

    corners: tuple[dict, ...]
    rotation_deg: float
    year: int | None  # the outline's own year, which can be older than the session's
    name: str | None = None


@dataclass(frozen=True)
class TrackGeometry:
    centreline: Centreline
    laps: tuple[SourceLap, ...]  # the laps the centreline was built from, fastest first
    z: np.ndarray  # metres above the lowest centreline point
    elevation_source: str  # "position_data" or "none"
    curvature: np.ndarray  # 1/m, positive in left-hand bends
    heading_deg: float  # direction of travel at the start/finish line, anticlockwise from +x
    corners: tuple[Corner, ...]
    rotation_deg: float
    corners_source: str  # "multiviewer" or "none"
    outline_year: int | None  # MultiViewer's outline year when its corners are used
    circuit_name: str | None = None  # MultiViewer's name for the circuit


def clean_laps(laps: list[dict], pits: list[dict]) -> list[SourceLap]:
    """Laps with a lap time and a start time that are neither pit-out nor pit-in laps (pit-in as the lap catalogue
    finds them, ``lap_catalogue.pit_in_laps``), fastest first.

    Deleted laps count: their positions are matched to the same reference line as every other lap.
    """
    pit_in = pit_in_laps(laps, pits)
    result = []
    for row in laps:
        if not isinstance(row, dict) or row.get("is_pit_out_lap"):
            continue
        driver, lap = _int(row.get("driver_number")), _int(row.get("lap_number"))
        duration, start = _float(row.get("lap_duration")), openf1.parse_time(row.get("date_start"))
        if driver is None or lap is None or start is None or duration is None or duration <= 0:
            continue
        if (driver, lap) in pit_in:
            continue
        result.append(SourceLap(driver, lap, duration, start))
    return sorted(result, key=lambda item: (item.lap_duration, item.date_start))


def pick_laps(clean: list[SourceLap], count: int = LAPS_FOR_TRACK) -> list[SourceLap]:
    """The fastest lap of each of the ``count`` fastest drivers, fastest first.

    When fewer drivers have clean laps, the remaining places go to those drivers' next fastest laps.
    """
    chosen: list[SourceLap] = []
    drivers: set[int] = set()
    for lap in clean:
        if lap.driver_number not in drivers:
            chosen.append(lap)
            drivers.add(lap.driver_number)
            if len(chosen) == count:
                return chosen
    for lap in clean:
        if len(chosen) == count:
            break
        if lap not in chosen:
            chosen.append(lap)
    return sorted(chosen, key=lambda item: (item.lap_duration, item.date_start))


def location_params(driver_number: int, start: datetime, end: datetime) -> list[tuple[str, Any]]:
    """``/location`` filter for one driver strictly between two instants (UTC, millisecond precision)."""
    return [("driver_number", int(driver_number)), ("date>", _timestamp(start)), ("date<", _timestamp(end))]


def lap_window(lap: SourceLap) -> tuple[datetime, datetime]:
    return lap.date_start - LAP_PADDING, lap.date_end + LAP_PADDING


def fetch_lap_samples(client: openf1.OpenF1Client, session: openf1.OpenF1Session, lap: SourceLap) -> LapSamples:
    start, end = lap_window(lap)
    rows = _rows(client.session_get(session, "location", location_params(lap.driver_number, start, end)), "location")
    return parse_location(rows, lap)


def parse_location(rows: list[dict], lap: SourceLap) -> LapSamples:
    """OpenF1 ``/location`` rows (decimetres) as time-ordered samples in metres; rows without x or y are skipped."""
    samples: dict[float, tuple[float, float, float]] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        moment = openf1.parse_time(row.get("date"))
        x, y, z = _float(row.get("x")), _float(row.get("y")), _float(row.get("z"))
        if moment is None or x is None or y is None:
            continue
        samples[moment.timestamp()] = (x / 10, y / 10, np.nan if z is None else z / 10)
    times = np.array(sorted(samples), dtype=float)
    xyz = np.array([samples[moment] for moment in times], dtype=float).reshape(-1, 3)
    return LapSamples(t=times, xyz=xyz, t_start=lap.date_start.timestamp(), t_end=lap.date_end.timestamp())


_multiviewer: openf1.OpenF1Client | None = None
_multiviewer_guard = threading.Lock()


def multiviewer_client() -> openf1.OpenF1Client:
    """MultiViewer through the same client machinery as OpenF1 (generic User-Agent, retries, timeouts, single
    flight), as its own instance: MultiViewer is not counted against OpenF1's rate limit. Nothing goes to disk."""
    global _multiviewer
    with _multiviewer_guard:
        if _multiviewer is None:
            _multiviewer = openf1.OpenF1Client(base_url=MULTIVIEWER_URL, max_retries=MULTIVIEWER_RETRIES,
                                               timeout=MULTIVIEWER_TIMEOUT_SECONDS)
        return _multiviewer


def fetch_circuit(circuit_key: int | None, year: int, client: openf1.OpenF1Client | None = None) -> Circuit | None:
    """MultiViewer's corners and rotation for a circuit, or ``None`` when it is unavailable or unusable."""
    if circuit_key is None:
        return None
    try:
        payload = (client or multiviewer_client()).get(f"circuits/{int(circuit_key)}/{int(year)}")
    except openf1.OpenF1Error as exc:  # the client names OpenF1 in its messages; this was MultiViewer
        log.warning("MultiViewer circuit %s/%s unavailable, building the track without corners: %s",
                    circuit_key, year, exc)
        return None
    return parse_circuit(payload)


def parse_circuit(payload: Any) -> Circuit | None:
    """Corners with a number and a position (decimetres to metres); ``None`` when there are none."""
    if not isinstance(payload, dict) or not isinstance(payload.get("corners"), list):
        return None
    corners = []
    for corner in payload["corners"]:
        position = corner.get("trackPosition") if isinstance(corner, dict) else None
        if not isinstance(position, dict):
            continue
        number, x, y = _int(corner.get("number")), _float(position.get("x")), _float(position.get("y"))
        if number is None or x is None or y is None:
            continue
        corners.append({"number": number, "letter": str(corner.get("letter") or ""), "x": x / 10, "y": y / 10,
                        "angle_deg": _float(corner.get("angle")) or 0.0})
    if not corners:
        return None
    name = payload.get("circuitName")
    return Circuit(corners=tuple(corners), rotation_deg=_float(payload.get("rotation")) or 0.0,
                   year=_int(payload.get("year")), name=name if isinstance(name, str) and name else None)


def build_geometry(session: openf1.OpenF1Session, client: openf1.OpenF1Client | None = None,
                   multiviewer: openf1.OpenF1Client | None = None) -> TrackGeometry:
    """Fetch the session's laps and build its geometry, with corners and rotation from MultiViewer if it answers.

    Raises ``openf1.NotFoundError`` when no chosen lap has position samples and ``openf1.OpenF1Error`` when
    OpenF1 fails.
    """
    client = client or openf1.default_client()
    laps = _rows(client.session_get(session, "laps"), "laps")
    pits = _rows(client.session_get(session, "pit"), "pit")
    chosen = pick_laps(clean_laps(laps, pits))
    if not chosen:
        raise openf1.NotFoundError(
            f"The {_label(session)} has no position data to build the track from: OpenF1 lists no lap with a lap "
            "time that is neither a pit-out nor a pit-in lap.")
    fetched = [(lap, fetch_lap_samples(client, session, lap)) for lap in chosen]
    usable = [(lap, samples) for lap, samples in fetched if samples.usable]
    if not usable:
        raise openf1.NotFoundError(
            f"The {_label(session)} has no position data to build the track from: OpenF1 has no position samples "
            f"(at least {MIN_LAP_SAMPLES} per lap) for its fastest clean laps.")
    centreline = build_centreline([samples for _, samples in usable])
    z, elevation_source = elevation_profile(centreline)
    curvatures = curvature(centreline.xy, centreline.spacing)
    circuit = fetch_circuit(session.circuit_key, session.year, multiviewer)
    corners = place_corners(centreline.xy, z, curvatures, centreline.spacing, circuit.corners) if circuit else []
    if not corners:  # none usable is the same as none at all: no labels, no rotation, nothing cached on disk
        circuit = None
    return TrackGeometry(
        centreline=centreline, laps=tuple(lap for lap, _ in usable), z=z, elevation_source=elevation_source,
        curvature=curvatures, heading_deg=heading_deg(centreline.xy), corners=tuple(corners),
        rotation_deg=circuit.rotation_deg if circuit else 0.0, corners_source="multiviewer" if circuit else "none",
        outline_year=circuit.year if circuit else None, circuit_name=circuit.name if circuit else None)


# The route ---------------------------------------------------------------------------------------------------


def cache_key(year: int, event: str, session: str | None) -> tuple[int, str, str]:
    """(year, event slug, session code). Raises ``openf1.UnsupportedSelectionError`` for practice and unknown
    session values, so a cache lookup rejects them exactly like session resolution does."""
    slug = openf1.normalise_name(event).replace(" ", "-") or "event"
    return int(year), slug, openf1.session_code(session)


def cached_track(year: int, event: str, session: str | None) -> dict | None:
    """A stored track for the selection (memory first, then disk), or ``None``. Contacts no upstream service."""
    key = cache_key(year, event, session)
    with _memory_guard:
        entry = _memory.get(key)
        if entry is not None and entry[0] > _clock():
            return entry[1]
    return _read_disk(key)


def session_track(year: int, event: str, session: str | None, resolved: openf1.OpenF1Session,
                  client: openf1.OpenF1Client | None = None,
                  multiviewer: openf1.OpenF1Client | None = None) -> dict:
    """Build the selection's track payload and cache it (disk only when final and with corners).

    Concurrent requests for the same track share one build: the track route and several lap traces often ask at
    once. Whoever waits gets the stored result; after a failed build the next caller tries again.
    """
    client = client or openf1.default_client()
    key = cache_key(year, event, session)
    with _build_locks_guard:
        lock = _build_locks.setdefault(key, threading.Lock())
    with lock:
        stored = cached_track(year, event, session)
        if stored is not None:
            return stored
        return _build_and_store(key, resolved, client, multiviewer)


def _build_and_store(key: tuple[int, str, str], resolved: openf1.OpenF1Session, client: openf1.OpenF1Client,
                     multiviewer: openf1.OpenF1Client | None) -> dict:
    geometry = build_geometry(resolved, client, multiviewer)
    payload = track_payload(resolved, geometry)
    final = client.is_final(resolved.date_end)
    if not (final and geometry.corners_source == "multiviewer" and _write_disk(key, payload)):
        ttl = CORNERLESS_TTL_SECONDS if final else openf1.MEMORY_TTL_SECONDS
        now = _clock()
        with _memory_guard:
            for stale in [stale for stale, (expires, _) in _memory.items() if expires <= now]:
                del _memory[stale]
            _memory[key] = (now + ttl, payload)
    return payload


def track_payload(resolved: openf1.OpenF1Session, geometry: TrackGeometry) -> dict:
    """The route's JSON body, apart from ``provider`` (and OpenF1's sentence in ``data_source``)."""
    centreline = geometry.centreline
    points = [{"x": round(float(x), 2), "y": round(float(y), 2), "z": round(float(z), 2),
               "distance_m": round(float(distance), 2), "curvature": round(float(turning), 6)}
              for (x, y), z, distance, turning in zip(centreline.xy, geometry.z, centreline.distance, geometry.curvature)]
    corners = [{"number": corner.number, "letter": corner.letter, "x": round(corner.x, 2), "y": round(corner.y, 2),
                "z": round(corner.z, 2), "distance_m": round(corner.distance_m, 2),
                "angle_deg": round(corner.angle_deg, 2), "side": corner.side}
               for corner in geometry.corners]
    start = points[0]
    return {
        "year": resolved.year,
        "event": resolved.meeting_name,
        "session": resolved.session_name,
        "circuit_name": resolved.circuit_short_name or geometry.circuit_name,
        "coordinate_system": {"units": "m", "up": "z", "note": COORDINATE_NOTE},
        "centreline": points,
        "length_m": round(centreline.length, 2),
        "width_m": WIDTH_M,
        "width_source": "nominal",
        "corners": corners,
        "start_finish": {"x": start["x"], "y": start["y"], "z": start["z"],
                         "heading_deg": round(geometry.heading_deg, 2)},
        "rotation_deg": geometry.rotation_deg,
        "elevation_source": geometry.elevation_source,
        "corners_source": geometry.corners_source,
        "source_laps": [{"driver_number": lap.driver_number, "lap_number": lap.lap_number,
                         "lap_time_s": lap.lap_duration} for lap in geometry.laps],
        "data_source": data_source(resolved, geometry),
    }


def data_source(resolved: openf1.OpenF1Session, geometry: TrackGeometry) -> str:
    """Where the geometry comes from and what it is not (design D14); OpenF1's own sentence goes before it."""
    laps = ", ".join(f"car {lap.driver_number} lap {lap.lap_number}" for lap in geometry.laps)
    parts = [
        f"Track geometry reconstructed from the position samples of the session's fastest clean laps ({laps}): "
        "approximate, not surveyed.",
        "The centreline is the timing feed's reference line, which every car position is matched to, not a "
        "racing line.",
        f"The {WIDTH_M:g} m width is nominal, not measured; kerbs, run-off areas and scenery are not in the data.",
    ]
    if geometry.elevation_source == "none":
        parts.append("The position data carries no usable elevation, so the track is drawn flat.")
    if geometry.corners_source == "multiviewer":
        outline = (f" (from its {geometry.outline_year} outline)"
                   if geometry.outline_year and geometry.outline_year != resolved.year else "")
        parts.append(f"Corner numbers and map rotation from MultiViewer (api.multiviewer.app){outline}, an unofficial "
                     "circuit outline service; corner positions are projected onto the centreline.")
    else:
        parts.append("This track has no corners or map rotation because the circuit outline service (MultiViewer, "
                     "api.multiviewer.app) was unavailable or had no usable corners for this circuit.")
    return " ".join(parts)


def _cache_path(key: tuple[int, str, str]) -> Path:
    year, slug, code = key
    return CACHE_DIR / str(year) / slug / code / f"v{SCHEMA_VERSION}.json"


def _read_disk(key: tuple[int, str, str]) -> dict | None:
    """A missing, partly written, corrupt, foreign or cornerless file is a miss and never served."""
    entry = read_json(_cache_path(key))
    if not isinstance(entry, dict) or entry.get("schema") != SCHEMA_VERSION or entry.get("key") != list(key):
        return None
    payload = entry.get("track")
    if not isinstance(payload, dict) or not payload.get("centreline") or payload.get("corners_source") != "multiviewer":
        return None
    return payload


def _write_disk(key: tuple[int, str, str], payload: dict) -> bool:
    return write_json(_cache_path(key), {"schema": SCHEMA_VERSION, "key": list(key), "track": payload})


def read_json(path: Path) -> Any:
    """A JSON cache file's content, or ``None`` when it is missing, partly written or corrupt."""
    try:
        with path.open("r", encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return None


def write_json(path: Path, entry: Any) -> bool:
    """Write to a temporary file in the same folder, then move it into place, so readers never see half.

    Returns ``False`` when it could not be written: caching is best effort, and callers keep the data in memory.
    """
    temporary = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        descriptor, temporary = tempfile.mkstemp(dir=path.parent, prefix=f".{path.stem}.", suffix=".tmp")
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(entry, handle, separators=(",", ":"))
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
        return True
    except OSError:
        if temporary is not None:
            try:
                os.unlink(temporary)
            except OSError:
                pass
        return False


def _label(session: openf1.OpenF1Session) -> str:
    return " ".join(str(part) for part in (session.meeting_name, session.year, session.session_name) if part)


def _rows(data: Any, endpoint: str) -> list[dict]:
    if not isinstance(data, list):
        raise openf1.OpenF1Error(f"OpenF1 returned an unexpected {endpoint} response.")
    return data


def _timestamp(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3]


def _int(value: Any) -> int | None:
    try:
        return None if value is None or isinstance(value, bool) else int(value)
    except (TypeError, ValueError):
        return None


def _float(value: Any) -> float | None:
    try:
        number = None if value is None or isinstance(value, bool) else float(value)
    except (TypeError, ValueError):
        return None
    return number if number is not None and np.isfinite(number) else None
