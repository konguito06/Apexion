"""Track geometry for a session, built from the session's own laps (design D4).

This module does the fetching; the geometry itself is in ``track_geometry`` (pure numpy). Building a track picks
the session's three fastest clean laps (a lap time, neither a pit-out nor a pit-in lap), from different drivers
where possible, and fetches each one's ``/location`` over its lap window ±2 s through the shared OpenF1 client,
so those responses are rate-limited and cached like every other OpenF1 request.

Laps without position samples are skipped and the track is built from the others; one is enough. When none of
them has samples the session has no position data to build a track from, and cars could not be placed in it
either, so there is no outline-only fallback: the route answers 404.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

import numpy as np

from . import openf1
from .track_geometry import MIN_LAP_SAMPLES, Centreline, LapSamples, build_centreline, elevation_profile

LAPS_FOR_TRACK = 3
LAP_PADDING = timedelta(seconds=2)  # the same window the lap traces use, so the responses are shared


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
class TrackGeometry:
    centreline: Centreline
    laps: tuple[SourceLap, ...]  # the laps the centreline was built from, fastest first
    z: np.ndarray  # metres above the lowest centreline point
    elevation_source: str  # "position_data" or "none"


def clean_laps(laps: list[dict], pits: list[dict]) -> list[SourceLap]:
    """Laps with a lap time and a start time that are neither pit-out nor pit-in laps, fastest first.

    Deleted laps count: their positions are matched to the same reference line as every other lap.
    """
    pit_in = {(_int(row.get("driver_number")), _int(row.get("lap_number"))) for row in pits if isinstance(row, dict)}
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


def build_geometry(session: openf1.OpenF1Session, client: openf1.OpenF1Client | None = None) -> TrackGeometry:
    """Fetch the session's laps and build its centreline.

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
    return TrackGeometry(centreline=centreline, laps=tuple(lap for lap, _ in usable), z=z,
                         elevation_source=elevation_source)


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
