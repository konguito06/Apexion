"""One lap's source samples, made ready to replay on the track (design D5). Pure: no I/O, no network.

Samples stay the source's own: they are converted to metres, seconds and an on/off brake value, never resampled
or smoothed, and gaps stay gaps.

Position samples, in this order:

1. **Pit lane:** on pit laps (labelled ``pit_out`` or ``pit_in``) and on a driver's last lap of the session. The
   feed snaps on-track positions to one reference line, so they sit within 1 m of the centreline (0.97 m at most
   over the fastest clean lap of each driver at Las Vegas 2026, Suzuka 2025 and Monaco 2024), while in the pit
   lane the car is on a separate pit-lane line, 3.3 m (beside Monaco's start straight) to 26.4 m (Las Vegas) from
   it. A sample more than 2.5 m from the centreline is off the line. Consecutive off-line samples form a run, and
   a dip of at most two samples back on the line does not end it (the feed sometimes snaps a pit-lane sample onto
   the track line). These runs are the pit lane, kept and flagged ``pit_lane``:

   - on a ``pit_out`` lap, the run holding the first sample of the window;
   - on a ``pit_in`` lap, the run holding the last sample; a lap with both labels has both;
   - on a driver's last lap, the run holding the last sample too: with no next lap the catalogue cannot tell
     whether it ends in the pit lane (13 final laps do in Suzuka 2025 qualifying; in the races checked every
     final lap ends on the track);
   - on a pit lap, any run lasting more than 10 s, wherever it lies: a pit-lane visit inside the window.

   Shorter runs elsewhere are not flagged: a pit lap can leave the line on the track too (Monaco 2024 qualifying
   showed 6-10 m for about a second at 600 m on two pit laps; the longest such run on a pit lap of the sessions
   measured lasted 3.9 s).
2. **Far from the track:** any other sample more than three track widths (36 m) from the centreline is a glitch
   and is dropped, on pit laps too.
3. **Too fast:** the largest set of samples in which no step from one kept sample to the next implies more than
   400 km/h is kept, and the rest are dropped. The implied speed is the straight-line distance over the time
   between the samples plus 0.2 s, because each timestamp is only good to about ±0.1 s: the feed's intervals range
   from 0.02 s to 1 s around a median of 0.24 s, and without the allowance 5 % of good samples (516 of 10,633 on 21
   recorded laps) would look too fast. Keeping the largest plausible set drops a glitch itself, never the good
   samples around it, even when the glitch is the first sample or only looks wrong next to the sample after it.
4. **Distance:** the kept samples are projected onto the track's centreline with the windowed projection of
   ``track_geometry`` (a track that crosses itself cannot pull a sample onto the other branch), unwrapped so that
   the lap start lies within half a lap of 0 (negative before the line, beyond the length after it), and made to
   never decrease with a running maximum. Pit-lane samples are projected like the rest.
5. **Height:** ``z`` is shifted by one constant per lap so that it shares the track's datum (the lowest centreline
   point is 0): the median difference between the lap's source heights and the centreline heights at the same
   distances.
"""
from __future__ import annotations

import math
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np

from .openf1 import parse_time
from .track_geometry import MAX_OFFSET_M, MAX_SPEED_MPS, ClosedLine, LapSamples

SPEED_TOLERANCE_M = 1.0  # positions come in 0.1 m steps
TIMESTAMP_ALLOWANCE_S = 0.2  # two timestamps, each good to about ±0.1 s
SPEED_CHAIN_REACH = 120  # about 30 s of samples: longer runs of glitches are not expected
LONG_GAP_S = 1.0
OFF_LINE_M = 2.5  # on-track samples sit within 1 m of the centreline, pit lanes 3.3 m or more
RUN_DIP_SAMPLES = 2  # this many samples back on the line inside a run do not end it
PIT_VISIT_S = 10.0  # an off-line run this long on a pit lap is a pit-lane visit, wherever it lies in the window

CHANNELS = (  # car sample field, unit; the field names are the channel names
    ("speed_kph", "km/h"),
    ("gear", ""),
    ("throttle_pct", "%"),
    ("brake", "on/off"),
    ("rpm", "rpm"),
    ("drs", "state"),
)
CHANNEL_LABELS = {"speed_kph": "speed", "gear": "gear", "throttle_pct": "throttle", "brake": "brake", "rpm": "RPM",
                  "drs": "DRS"}

# Always in a trace's notes (design D14).
FIXED_NOTES = (
    "Brake is on/off, without pressure.",
    "Positions arrive about four times per second.",
    "Positions are matched by the timing feed to a single reference line, so racing lines and side-by-side "
    "positions are not available.",
    "Along the track, positions are good to about ±0.1 s, which is several metres at speed.",
)


@dataclass(frozen=True)
class TrackLine:
    """The track's centreline as ``/track`` serves it: points ``spacing`` metres apart from the start/finish line."""

    line: ClosedLine
    length: float
    spacing: float
    z: np.ndarray
    corners: tuple[tuple[int, float], ...]  # (number, distance_m), ordered by distance

    @classmethod
    def from_payload(cls, payload: dict) -> TrackLine:
        points = payload["centreline"]
        xy = np.array([[point["x"], point["y"]] for point in points], dtype=float)
        length = float(payload["length_m"])
        corners = tuple(sorted(((int(corner["number"]), float(corner["distance_m"]))
                                for corner in payload.get("corners") or ()), key=lambda item: item[1]))
        return cls(line=ClosedLine(xy), length=length, spacing=length / len(xy),
                   z=np.array([float(point.get("z") or 0.0) for point in points]), corners=corners)

    def distance_of(self, s: np.ndarray) -> np.ndarray:
        """Unwrapped arc positions on the polyline as distances on the track's own scale (``index * spacing``)."""
        s = np.asarray(s, dtype=float)
        laps = np.floor(s / self.line.length)
        within = s - laps * self.line.length
        count = len(self.line)
        index = np.interp(within, np.append(self.line.starts, self.line.length), np.arange(count + 1))
        return laps * self.length + index * self.spacing

    def height_at(self, distance: np.ndarray) -> np.ndarray:
        count = len(self.z)
        index = np.mod(np.asarray(distance, dtype=float), self.length) / self.spacing
        return np.interp(index, np.arange(count + 1), np.append(self.z, self.z[0]))


@dataclass(frozen=True)
class Positions:
    """A lap's kept position samples, in time order."""

    t: np.ndarray  # seconds, same epoch as the input
    xyz: np.ndarray  # metres; z on the track's datum, NaN where the source has none
    distance: np.ndarray  # metres from the start/finish line, never decreasing
    pit_lane: np.ndarray  # bool
    dropped_far: int
    dropped_fast: int

    @property
    def dropped(self) -> int:
        return self.dropped_far + self.dropped_fast


def process_positions(samples: LapSamples, track: TrackLine, pit_out: bool = False, pit_in: bool = False,
                      last_lap: bool = False) -> Positions:
    """Filter, flag and measure one lap's position samples (see the module docstring). ``pit_out`` and ``pit_in``
    are the lap's labels; ``last_lap`` says the driver has no later lap in the session."""
    t, xyz = np.asarray(samples.t, dtype=float), np.asarray(samples.xyz, dtype=float).reshape(-1, 3)
    if not len(t):
        empty = np.empty(0)
        return Positions(empty, np.empty((0, 3)), empty, np.empty(0, dtype=bool), 0, 0)
    offset = track.line.nearest(xyz[:, :2]).distance
    pit_lane = pit_lane_samples(offset, t, pit_out, pit_in, last_lap)
    far = (offset > MAX_OFFSET_M) & ~pit_lane
    keep, dropped_far = ~far, int(far.sum())
    kept = np.flatnonzero(keep)
    plausible = plausible_speed(t[kept], xyz[kept, :2])
    kept = kept[plausible]
    dropped_fast = int((~plausible).sum())
    t, xyz, pit_lane = t[kept], xyz[kept].copy(), pit_lane[kept]
    distance = lap_distance(track, xyz[:, :2], t, samples.t_start)
    xyz[:, 2] = xyz[:, 2] - height_offset(track, distance, xyz[:, 2], (t >= samples.t_start) & (t <= samples.t_end)
                                          & ~pit_lane)
    return Positions(t, xyz, distance, pit_lane, dropped_far, dropped_fast)


def off_line_runs(offset: np.ndarray) -> list[tuple[int, int]]:
    """``(first, last)`` sample indices of each run of samples more than ``OFF_LINE_M`` from the centreline; up to
    ``RUN_DIP_SAMPLES`` samples back on the line inside a run do not end it."""
    runs: list[tuple[int, int]] = []
    for index in np.flatnonzero(np.asarray(offset, dtype=float) > OFF_LINE_M):
        if runs and index - runs[-1][1] - 1 <= RUN_DIP_SAMPLES:
            runs[-1] = (runs[-1][0], int(index))
        else:
            runs.append((int(index), int(index)))
    return runs


def pit_lane_samples(offset: np.ndarray, t: np.ndarray, pit_out: bool, pit_in: bool,
                     last_lap: bool = False) -> np.ndarray:
    """Which samples are in the pit lane: on a ``pit_out`` lap the off-line run holding the first sample, on a
    ``pit_in`` lap or a driver's last lap the one holding the last sample, and on a pit lap any off-line run
    lasting more than ``PIT_VISIT_S`` (see the module docstring)."""
    count = len(offset)
    flagged = np.zeros(count, dtype=bool)
    for first, last in off_line_runs(offset) if pit_out or pit_in or last_lap else ():
        if ((pit_out and first == 0) or ((pit_in or last_lap) and last == count - 1)
                or ((pit_out or pit_in) and float(t[last] - t[first]) > PIT_VISIT_S)):
            flagged[first:last + 1] = True
    return flagged


def plausible_speed(t: np.ndarray, xy: np.ndarray, max_speed: float = MAX_SPEED_MPS) -> np.ndarray:
    """Which samples to keep: the largest set in which no step between consecutive kept samples implies more than
    ``max_speed``, allowing ``TIMESTAMP_ALLOWANCE_S`` for the timestamps' precision. Ties keep the later samples. A
    chain may skip up to ``SPEED_CHAIN_REACH`` samples at once."""
    t, xy = np.asarray(t, dtype=float), np.asarray(xy, dtype=float).reshape(-1, 2)
    count = len(t)
    keep = np.zeros(count, dtype=bool)
    if count < 2:
        keep[:] = True
        return keep
    best = np.ones(count, dtype=int)  # the most samples a plausible chain ending here can hold
    previous = np.full(count, -1)
    for index in range(1, count):
        before = np.arange(max(0, index - SPEED_CHAIN_REACH), index)
        reach = max_speed * (np.abs(t[index] - t[before]) + TIMESTAMP_ALLOWANCE_S) + SPEED_TOLERANCE_M
        plausible = np.hypot(*(xy[index] - xy[before]).T) <= reach
        if plausible.any():
            chains = np.where(plausible, best[before], 0)
            chosen = len(chains) - 1 - int(np.argmax(chains[::-1]))  # the latest of the longest
            best[index], previous[index] = chains[chosen] + 1, before[chosen]
    index = count - 1 - int(np.argmax(best[::-1]))
    while index >= 0:
        keep[index] = True
        index = previous[index]
    return keep


def lap_distance(track: TrackLine, xy: np.ndarray, t: np.ndarray, t_start: float) -> np.ndarray:
    """Distance from the start/finish line along the centreline, by windowed projection: unwrapped so that the
    lap start lies within half a lap of 0, then never decreasing."""
    if not len(t):
        return np.empty(0)
    distance = track.distance_of(track.line.project_path(xy, t).s)
    at_start = float(np.interp(t_start, t, distance))
    distance = distance - round(at_start / track.length) * track.length
    return np.maximum.accumulate(distance)


def height_offset(track: TrackLine, distance: np.ndarray, z: np.ndarray, in_lap: np.ndarray) -> float:
    """The constant that moves source heights onto the track's datum (0 when no sample has a height)."""
    finite = np.isfinite(z)
    chosen = finite & in_lap if (finite & in_lap).any() else finite
    if not chosen.any():
        return 0.0
    return float(np.median(z[chosen] - track.height_at(distance[chosen])))


def car_samples(rows: Iterable[Any], t_start: float) -> list[dict]:
    """``/car_data`` rows as car samples in time order, ``t_s`` from the lap start.

    Brake is 1 when the source value is above 0, else 0: the source sends 0, 100 and sometimes 104, not a pressure.
    Values the source does not send stay ``None``.
    """
    samples = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        moment = parse_time(row.get("date"))
        if moment is None:
            continue
        brake = _number(row.get("brake"))
        samples.append((moment.timestamp(), {
            "t_s": round(moment.timestamp() - t_start, 3),
            "speed_kph": _number(row.get("speed")),
            "gear": _integer(row.get("n_gear")),
            "throttle_pct": _number(row.get("throttle")),
            "brake": None if brake is None else int(brake > 0),
            "rpm": _number(row.get("rpm")),
            "drs": _integer(row.get("drs")),
        }))
    samples.sort(key=lambda item: item[0])
    return [sample for _, sample in samples]


def channels(car: Sequence[dict]) -> list[dict]:
    """Each car channel with its unit; a channel whose values are all null is not available (not zero or closed)."""
    return [{"name": name, "unit": unit, "available": any(sample.get(name) is not None for sample in car)}
            for name, unit in CHANNELS]


def median_interval(times: Sequence[float] | np.ndarray) -> float | None:
    times = np.unique(np.asarray(times, dtype=float))
    return round(float(np.median(np.diff(times))), 3) if len(times) >= 2 else None


def notes(positions: Positions, car_channels: Sequence[dict]) -> list[str]:
    """The fixed data limitations, then what applies to this lap."""
    result = list(FIXED_NOTES)
    dropped = positions.dropped
    if dropped:
        reasons = []
        if positions.dropped_far:
            reasons.append(f"{positions.dropped_far} more than {MAX_OFFSET_M:g} m from the track centreline")
        if positions.dropped_fast:
            reasons.append(f"{positions.dropped_fast} implying more than {MAX_SPEED_MPS * 3.6:.0f} km/h")
        result.append(f"{_count(dropped, 'position sample was', 'position samples were')} dropped as "
                      f"{'a glitch' if dropped == 1 else 'glitches'} ({'; '.join(reasons)}).")
    else:
        result.append("No position samples were dropped as glitches.")
    in_pit_lane = int(positions.pit_lane.sum())
    if in_pit_lane:
        result.append(f"{_count(in_pit_lane, 'position sample is', 'position samples are')} in the pit lane, on the "
                      "timing feed's separate pit-lane line: the run of samples more than "
                      f"{OFF_LINE_M:g} m from the track centreline that starts the window of a pit-out lap or ends "
                      f"the window of a pit-in lap or of the driver's last lap, or any such run on a pit lap lasting "
                      f"more than {PIT_VISIT_S:g} s. "
                      "They are flagged pit_lane, with distance still measured along the track centreline.")
    gaps = np.diff(positions.t)
    long_gaps = gaps[gaps > LONG_GAP_S]
    if len(long_gaps):
        result.append(f"Position samples have {_count(len(long_gaps), 'gap', 'gaps')} longer than {LONG_GAP_S:g} s "
                      f"(longest {long_gaps.max():.2f} s); gaps are not filled.")
    for channel in car_channels:
        if not channel["available"]:
            result.append(f"The source publishes no {CHANNEL_LABELS.get(channel['name'], channel['name'])} values "
                          "for this lap.")
    return result


def _count(number: int, singular: str, plural: str) -> str:
    return f"{number} {singular if number == 1 else plural}"


def _number(value: Any) -> int | float | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return int(number) if number.is_integer() else number


def _integer(value: Any) -> int | None:
    number = _number(value)
    return None if number is None else int(number)
