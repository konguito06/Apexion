"""Braking and throttle points of one lap, detected on the source car samples (design D7). Pure: no I/O.

Detection never uses interpolated values: every event sits on a source car sample. Its place on the track
(``distance_m``, ``x``/``y``/``z``) is the position interpolated at that sample's time, as clients do for any car
sample; an event outside the time span of the position samples cannot be placed and is not listed.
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
    "corner": f"the number of the nearest corner within {CORNER_REACH_M:g} m ahead along the centreline (ahead or "
              "behind for min_speed), else null; null for every event when the track has no corners.",
    "uncertainty_m": "the speed in metres per second times the median interval between car samples: how far the "
                     "car travels between two samples.",
    "samples": "detection uses the source car samples only, never interpolated values; distance_m and x/y/z are "
               "the position interpolated at the event's time.",
}


def detect(brake: Sequence[int | None], throttle: Sequence[float | None],
           speed: Sequence[float | None]) -> list[tuple[str, int]]:
    """``(type, sample index)`` of every event, in sample order (see ``DETECTION_RULES``)."""
    count = len(brake)
    starts = [index for index in range(1, count - BRAKE_ON_MIN_SAMPLES + 1)
              if brake[index - 1] == 0 and all(brake[index + k] == 1 for k in range(BRAKE_ON_MIN_SAMPLES))]
    events: list[tuple[str, int]] = []
    for position, start in enumerate(starts):
        limit = starts[position + 1] if position + 1 < len(starts) else count
        events.append(("brake_on", start))
        off = next((index for index in range(start + 1, limit) if brake[index] == 0), None)
        if off is not None:
            events.append(("brake_off", off))
        on = next((index for index in range(start + 1, limit) if _throttle_on(brake, throttle, index)), None)
        if on is None:
            continue
        speeds = [(speed[index], index) for index in range(start, on) if speed[index] is not None]
        if speeds:
            events.append(("min_speed", min(speeds)[1]))
        events.append(("throttle_on", on))
        full = next((index for index in range(on, limit)
                     if throttle[index] is not None and throttle[index] >= FULL_THROTTLE_PCT), None)
        if full is not None:
            events.append(("full_throttle", full))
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


def lap_events(car: Sequence[dict], position_t: np.ndarray, distance: np.ndarray, xyz: np.ndarray,
               corners: Sequence[tuple[int, float]], length: float, car_interval: float | None) -> list[dict]:
    """The lap's events, ordered by distance. ``car`` holds car samples (``t_s``, ``speed_kph``, ``gear``,
    ``throttle_pct``, ``brake``); ``position_t`` the position samples' times on the same scale as ``t_s``."""
    position_t = np.asarray(position_t, dtype=float)
    if not len(position_t):
        return []
    xyz = np.asarray(xyz, dtype=float).reshape(-1, 3)
    has_z = np.isfinite(xyz[:, 2])
    found = detect([sample.get("brake") for sample in car], [sample.get("throttle_pct") for sample in car],
                   [sample.get("speed_kph") for sample in car])
    events = []
    for kind, index in found:
        sample = car[index]
        moment = float(sample["t_s"])
        if moment < position_t[0] or moment > position_t[-1]:
            continue  # cannot be placed on the track
        at = float(np.interp(moment, position_t, distance))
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
            "corner": nearest_corner(at, corners, length, both_ways=kind == "min_speed") if corners else None,
            "uncertainty_m": uncertainty(speed, car_interval),
        })
    return sorted(events, key=lambda event: (event["distance_m"], event["t_s"], EVENT_TYPES.index(event["type"])))


def uncertainty(speed_kph: float | None, car_interval: float | None) -> float | None:
    """How far the car travels between two car samples at this speed, in metres."""
    if speed_kph is None or car_interval is None:
        return None
    return round(speed_kph / 3.6 * car_interval, 1)
