"""Braking and throttle points of one lap, detected on the source car samples (design D7). Pure: no I/O.

Detection never uses interpolated values: every event sits on a source car sample. Its place on the track
(``distance_m``, ``x``/``y``/``z``) is the position interpolated at that sample's time, as clients do for any car
sample; an event outside the time span of the position samples cannot be placed and is not listed. All events of
one braking zone (a ``brake_on`` and what follows it up to the next) name the same corner, found from the zone's
``min_speed`` or, failing that, its ``brake_on``, so a throttle point after the apex does not name the next corner.
"""
from __future__ import annotations

from collections.abc import Sequence

import numpy as np

BRAKE_ON_MIN_SAMPLES = 2
THROTTLE_ON_PCT = 10.0
FULL_THROTTLE_PCT = 98.0
CORNER_REACH_M = 300.0
EVENT_TYPES = ("brake_on", "brake_off", "min_speed", "throttle_on", "full_throttle")

DETECTION_RULES = {
    "brake": "1 when the source value is above 0, else 0 (the source sends 0, 100 and sometimes 104, not a "
             "pressure).",
    "brake_on": f"brake changes from 0 to 1 and stays 1 for at least {BRAKE_ON_MIN_SAMPLES} consecutive car samples; "
                "a single-sample blip is ignored.",
    "brake_off": "the first car sample after a brake_on where brake is back to 0.",
    "min_speed": "the lowest speed from a brake_on up to (not including) the throttle_on that follows it, before "
                 "the next brake_on; none when no throttle_on follows.",
    "throttle_on": f"the first car sample after the brake_on with the brake off and throttle of at least "
                   f"{THROTTLE_ON_PCT:g} % and rising (above the previous sample), before the next brake_on.",
    "full_throttle": f"the first car sample from the throttle_on on with throttle of at least {FULL_THROTTLE_PCT:g} %, "
                     "before the next brake_on.",
    "corner": f"every event of a braking zone (a brake_on and the events detected up to the next brake_on) names the "
              f"same corner: the nearest within {CORNER_REACH_M:g} m of the zone's min_speed, ahead or behind along the "
              f"centreline; when the zone has no min_speed that can be placed, the nearest within {CORNER_REACH_M:g} m "
              "ahead of its brake_on; null when no corner is that near, when neither event can be placed, and for "
              "every event when the track has no corners.",
    "uncertainty_m": "the speed in metres per second times the median interval between car samples: how far the "
                     "car travels between two samples.",
    "samples": "detection uses the source car samples only, never interpolated values; distance_m and x/y/z are "
               "the position interpolated at the event's time.",
}


def detect_zones(brake: Sequence[int | None], throttle: Sequence[float | None],
                 speed: Sequence[float | None]) -> list[list[tuple[str, int]]]:
    """The braking zones in sample order, each as the ``(type, sample index)`` of its events: a ``brake_on`` first,
    then whichever of ``brake_off``, ``min_speed``, ``throttle_on`` and ``full_throttle`` are found before the next
    ``brake_on`` (see ``DETECTION_RULES``)."""
    count = len(brake)
    starts = [index for index in range(1, count - BRAKE_ON_MIN_SAMPLES + 1)
              if brake[index - 1] == 0 and all(brake[index + k] == 1 for k in range(BRAKE_ON_MIN_SAMPLES))]
    zones: list[list[tuple[str, int]]] = []
    for position, start in enumerate(starts):
        limit = starts[position + 1] if position + 1 < len(starts) else count
        zone = [("brake_on", start)]
        zones.append(zone)
        off = next((index for index in range(start + 1, limit) if brake[index] == 0), None)
        if off is not None:
            zone.append(("brake_off", off))
        on = next((index for index in range(start + 1, limit) if _throttle_on(brake, throttle, index)), None)
        if on is None:
            continue
        speeds = [(speed[index], index) for index in range(start, on) if speed[index] is not None]
        if speeds:
            zone.append(("min_speed", min(speeds)[1]))
        zone.append(("throttle_on", on))
        full = next((index for index in range(on, limit)
                     if throttle[index] is not None and throttle[index] >= FULL_THROTTLE_PCT), None)
        if full is not None:
            zone.append(("full_throttle", full))
    return zones


def detect(brake: Sequence[int | None], throttle: Sequence[float | None],
           speed: Sequence[float | None]) -> list[tuple[str, int]]:
    """``(type, sample index)`` of every event, in sample order (see ``DETECTION_RULES``)."""
    events = [event for zone in detect_zones(brake, throttle, speed) for event in zone]
    return sorted(events, key=lambda event: (event[1], EVENT_TYPES.index(event[0])))


def _throttle_on(brake: Sequence[int | None], throttle: Sequence[float | None], index: int) -> bool:
    current, previous = throttle[index], throttle[index - 1]
    return (brake[index] == 0 and current is not None and previous is not None and current >= THROTTLE_ON_PCT
            and current > previous)


def nearest_corner(distance: float, corners: Sequence[tuple[int, float]], length: float,
                   both_ways: bool = False) -> int | None:
    """The number of the nearest corner within ``CORNER_REACH_M`` ahead (or either way), else ``None``."""
    position = distance % length
    best: tuple[float, int] | None = None
    for number, at in corners:
        ahead = (at - position) % length
        gap = min(ahead, (position - at) % length) if both_ways else ahead
        if gap <= CORNER_REACH_M and (best is None or (gap, number) < best):
            best = (gap, number)
    return None if best is None else best[1]


def zone_corner(placed: dict[str, float], corners: Sequence[tuple[int, float]], length: float) -> int | None:
    """The corner every event of one braking zone names, from the distances of the zone's events that could be
    placed (by type): the nearest corner either way of its ``min_speed``, else the nearest ahead of its
    ``brake_on``, else ``None``."""
    if not corners:
        return None
    if "min_speed" in placed:
        return nearest_corner(placed["min_speed"], corners, length, both_ways=True)
    if "brake_on" in placed:
        return nearest_corner(placed["brake_on"], corners, length)
    return None


def lap_events(car: Sequence[dict], position_t: np.ndarray, distance: np.ndarray, xyz: np.ndarray,
               corners: Sequence[tuple[int, float]], length: float, car_interval: float | None) -> list[dict]:
    """The lap's events, ordered by distance. ``car`` holds car samples (``t_s``, ``speed_kph``, ``gear``,
    ``throttle_pct``, ``brake``); ``position_t`` the position samples' times on the same scale as ``t_s``."""
    position_t = np.asarray(position_t, dtype=float)
    if not len(position_t):
        return []
    xyz = np.asarray(xyz, dtype=float).reshape(-1, 3)
    has_z = np.isfinite(xyz[:, 2])
    zones = detect_zones([sample.get("brake") for sample in car], [sample.get("throttle_pct") for sample in car],
                         [sample.get("speed_kph") for sample in car])
    events = []
    for zone in zones:
        placed: dict[str, tuple[int, float, float]] = {}  # type: (sample index, time, distance)
        for kind, index in zone:
            moment = float(car[index]["t_s"])
            if position_t[0] <= moment <= position_t[-1]:  # otherwise it cannot be placed on the track
                placed[kind] = (index, moment, float(np.interp(moment, position_t, distance)))
        corner = zone_corner({kind: at for kind, (_, _, at) in placed.items()}, corners, length)
        for kind, (index, moment, at) in placed.items():
            sample = car[index]
            speed = sample.get("speed_kph")
            z = float(np.interp(moment, position_t[has_z], xyz[has_z, 2])) if has_z.any() else None
            events.append({
                "type": kind,
                "t_s": moment,
                "distance_m": round(at, 2),
                "x": round(float(np.interp(moment, position_t, xyz[:, 0])), 2),
                "y": round(float(np.interp(moment, position_t, xyz[:, 1])), 2),
                "z": None if z is None else round(z, 2),
                "speed_kph": speed,
                "gear": sample.get("gear"),
                "corner": corner,
                "uncertainty_m": uncertainty(speed, car_interval),
            })
    return sorted(events, key=lambda event: (event["distance_m"], event["t_s"], EVENT_TYPES.index(event["type"])))


def uncertainty(speed_kph: float | None, car_interval: float | None) -> float | None:
    """How far the car travels between two car samples at this speed, in metres."""
    if speed_kph is None or car_interval is None:
        return None
    return round(speed_kph / 3.6 * car_interval, 1)
