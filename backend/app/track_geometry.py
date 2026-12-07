"""Track geometry from a session's own position samples. Pure numpy: no I/O, no network.

The F1 timing feed matches every car position to one reference line per circuit, so the best centreline for a
session is that line, recovered from the session's own laps (design D4):

1. a provisional line through the fastest lap's samples, closed and resampled every 1 m along a centripetal
   Catmull-Rom spline;
2. every sample of the chosen laps projected onto it with a windowed projection (so a track that crosses itself
   cannot make a sample jump to the other branch), and the line moved, metre by metre, by the median signed
   lateral offset of the samples within ±5 m;
3. the merged points splined and resampled every 1 m again, with index 0 on the start/finish line (the median of
   the lap-start crossings);
4. heights from the same samples' ``z``: one-sample height spikes dropped, then the median per metre, a 50 m
   running median, a ±20 % gradient clamp and a 20 m running mean. At a crossover bridge (Suzuka) one sample per
   lap reports the lower road's height; with only three laps that drop fills about 30 m of per-metre medians,
   more than the running median alone removes, so the spike filter drops it first. Medians keep the steps of
   the source's 0.1 m heights, which the clamp would turn into short 20 % ramps; the mean smooths them, and an
   average of neighbouring points can never be steeper than the steepest of them, so the clamp still holds;
5. curvature from the tangent angle, and corners (from the circuit outline service) projected onto the line.

Units are metres and seconds in the timing feed's frame (right-handed, ``z`` up). Callers convert from the
source's decimetres before calling. Lateral offsets are positive to the left of the direction of travel.
"""
from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np

SPACING_M = 1.0  # centreline resolution
DENSE_STEP_M = 0.25  # spline evaluation step before arc-length resampling
CATMULL_ROM_ALPHA = 0.5  # centripetal: no cusps or self-intersections between control points
MIN_STEP_M = 0.05  # closer control points are duplicates (a stationary car, or the same sample twice)
MERGE_WINDOW_M = 5.0  # samples within ±5 m of a centreline metre set its lateral offset
MAX_OFFSET_M = 36.0  # three nominal track widths: farther samples are glitches or the pit-lane line
MAX_SPEED_MPS = 400 / 3.6  # the projection window ahead covers this speed over the time between samples
WINDOW_BACK_M = 30.0  # projected distance may step back a few metres (feed noise); never more than this
WINDOW_MARGIN_M = 30.0
DEFAULT_WINDOW_AHEAD_M = 250.0  # when no sample times are given
MIN_LAP_SAMPLES = 20  # fewer samples inside the lap window cannot describe a lap
MAX_CROSSING_GAP_S = 1.0  # a lap-start crossing needs samples this close on both sides of it
ELEVATION_WINDOW_M = 10.0  # samples within ±10 m of a centreline metre set its height
ELEVATION_SMOOTHING_M = 50.0  # running median length
ELEVATION_MEAN_M = 20.0  # running mean length, after the clamp
MAX_GRADIENT = 0.20
MIN_ELEVATION_RANGE_M = 0.05  # less than half the source's 0.1 m step: no usable variation
CURVATURE_TANGENT_M = 5.0  # the tangent angle's change is measured over ±5 m
CURVATURE_MEAN_M = 15.0  # then averaged over 15 m
CORNER_SIDE_M = 20.0  # a corner's side is the sign of the mean curvature within ±20 m
MAX_CORNER_OFFSET_M = 50.0  # a corner farther from the centreline belongs to another layout
MIN_SPIKE_M = 1.0  # a height spike is off its neighbours by more than this (and than 20 % of the spacing)


@dataclass(frozen=True)
class LapSamples:
    """One lap's position samples, ordered by time.

    ``t`` is in seconds (any common epoch), ``xyz`` in metres with ``z`` NaN where the source has none.
    ``t_start``/``t_end`` delimit the lap; the samples usually extend a little beyond both ends.
    """

    t: np.ndarray
    xyz: np.ndarray
    t_start: float
    t_end: float

    @property
    def in_lap(self) -> np.ndarray:
        return (self.t >= self.t_start) & (self.t <= self.t_end)

    @property
    def usable(self) -> bool:
        return int(self.in_lap.sum()) >= MIN_LAP_SAMPLES


@dataclass(frozen=True)
class PathProjection:
    """Samples projected onto a closed line, in sample order.

    ``s`` is unwrapped: it starts within [0, length) and keeps counting past the line (and below 0 before it).
    ``offset`` is the signed lateral distance (positive to the left), ``distance`` its absolute value.
    """

    s: np.ndarray
    offset: np.ndarray
    distance: np.ndarray


class ClosedLine:
    """A closed polyline: segment ``i`` runs from point ``i`` to point ``i + 1`` and the last back to the first."""

    def __init__(self, points: np.ndarray):
        points = np.asarray(points, dtype=float)
        if points.ndim != 2 or points.shape[1] != 2 or len(points) < 3:
            raise ValueError("A closed line needs at least three 2D points.")
        self.points = points
        self.segments = np.roll(points, -1, axis=0) - points
        self.segment_lengths = np.hypot(self.segments[:, 0], self.segments[:, 1])
        self._lengths_squared = np.maximum(self.segment_lengths ** 2, 1e-12)
        self.starts = np.concatenate([[0.0], np.cumsum(self.segment_lengths)[:-1]])
        self.length = float(self.segment_lengths.sum())

    def __len__(self) -> int:
        return len(self.points)

    def point_at(self, s: np.ndarray | float) -> np.ndarray:
        """Points at arc positions ``s`` (wrapped onto the loop), by linear interpolation."""
        s = np.mod(np.asarray(s, dtype=float), self.length)
        index = np.clip(np.searchsorted(self.starts, s, side="right") - 1, 0, len(self) - 1)
        fraction = (s - self.starts[index]) / np.maximum(self.segment_lengths[index], 1e-12)
        return self.points[index] + fraction[..., None] * self.segments[index]

    def _onto(self, q: np.ndarray, index: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        """Project point ``q`` onto segments ``index``: (squared distance, arc position, signed offset, foot)."""
        start = self.points[index]
        segment = self.segments[index]
        u = np.clip(((q - start) * segment).sum(axis=-1) / self._lengths_squared[index], 0.0, 1.0)
        foot = start + u[..., None] * segment
        delta = q - foot
        squared = (delta ** 2).sum(axis=-1)
        cross = segment[..., 0] * delta[..., 1] - segment[..., 1] * delta[..., 0]
        arc = self.starts[index] + u * self.segment_lengths[index]
        return squared, arc, np.where(cross >= 0, 1.0, -1.0) * np.sqrt(squared), foot

    def nearest(self, points: np.ndarray, chunk: int = 256) -> PathProjection:
        """Unwindowed nearest-segment projection of every point (``s`` within [0, length))."""
        points = np.asarray(points, dtype=float).reshape(-1, 2)
        everything = np.arange(len(self))
        s = np.empty(len(points))
        offset = np.empty(len(points))
        for begin in range(0, len(points), chunk):
            block = points[begin:begin + chunk, None, :]
            squared, arc, signed, _ = self._onto(block, everything[None, :])
            best = squared.argmin(axis=1)
            rows = np.arange(len(best))
            s[begin:begin + chunk] = arc[rows, best]
            offset[begin:begin + chunk] = signed[rows, best]
        return PathProjection(np.mod(s, self.length), offset, np.abs(offset))

    def project_path(self, points: np.ndarray, times: np.ndarray | None = None) -> PathProjection:
        """Windowed projection of a car's consecutive samples (design D5).

        Each sample is matched only to segments from ``WINDOW_BACK_M`` behind to a window ahead of the previous
        match. The window ahead is what a car at 400 km/h covers in the time since the previous sample, plus a
        margin (or ``DEFAULT_WINDOW_AHEAD_M`` without times). A track that crosses itself (Suzuka) therefore
        cannot pull a sample onto the other branch. The first sample is matched globally; where two branches are
        equally near, the one that runs in the car's direction of motion wins.
        """
        points = np.asarray(points, dtype=float).reshape(-1, 2)
        count = len(points)
        s = np.empty(count)
        offset = np.empty(count)
        if not count:
            return PathProjection(s, offset, offset.copy())
        s[0], offset[0] = self._first_match(points)
        everything = np.arange(len(self))
        longest = self.length - WINDOW_BACK_M - 1.0
        previous = s[0] % self.length
        for k in range(1, count):
            if times is not None:
                ahead = MAX_SPEED_MPS * max(float(times[k] - times[k - 1]), 0.0) + WINDOW_MARGIN_M
            else:
                ahead = DEFAULT_WINDOW_AHEAD_M
            ahead = min(ahead, longest)
            relative_start = np.mod(self.starts - previous + WINDOW_BACK_M, self.length) - WINDOW_BACK_M
            window = everything[(relative_start <= ahead) & (relative_start + self.segment_lengths >= -WINDOW_BACK_M)]
            squared, arc, signed, _ = self._onto(points[k], window)
            best = int(squared.argmin())
            step = (arc[best] - previous + WINDOW_BACK_M) % self.length - WINDOW_BACK_M
            s[k] = s[k - 1] + step
            offset[k] = signed[best]
            previous = arc[best] % self.length
        return PathProjection(s, offset, np.abs(offset))

    def _first_match(self, points: np.ndarray) -> tuple[float, float]:
        squared, arc, signed, _ = self._onto(points[0], np.arange(len(self)))
        distance = np.sqrt(squared)
        best = int(distance.argmin())
        motion = next((points[k] - points[0] for k in range(1, min(len(points), 12))
                       if np.hypot(*(points[k] - points[0])) >= 5.0), None)
        candidates = _branch_minima(distance, distance[best] + 15.0)
        if motion is None or len(candidates) < 2:
            return float(arc[best]), float(signed[best])
        heading = motion / np.hypot(*motion)

        def score(index: int) -> float:
            tangent = self.segments[index] / max(self.segment_lengths[index], 1e-12)
            return float(distance[index] + 50.0 * (1.0 - float(tangent @ heading)))

        chosen = min(candidates, key=score)
        return float(arc[chosen]), float(signed[chosen])


def _branch_minima(distance: np.ndarray, limit: float) -> list[int]:
    """The nearest segment of each separate run of segments closer than ``limit`` (runs wrap around)."""
    near = distance <= limit
    if near.all():
        return [int(distance.argmin())]
    shift = int(np.argmin(near))  # start the scan on a far segment so no run is split by the wrap
    order = np.roll(np.arange(len(distance)), -shift)
    runs, current = [], []
    for index in order:
        if near[index]:
            current.append(index)
        elif current:
            runs.append(current)
            current = []
    if current:
        runs.append(current)
    return [int(min(run, key=lambda index: distance[index])) for run in runs]


def catmull_rom_closed(points: np.ndarray, step: float = DENSE_STEP_M, alpha: float = CATMULL_ROM_ALPHA) -> np.ndarray:
    """A closed centripetal Catmull-Rom spline through ``points``, evaluated densely (spacing about ``step``).

    The result is an open array: the loop closes from its last point back to its first.
    """
    control = _drop_duplicates(np.asarray(points, dtype=float).reshape(-1, 2))
    if len(control) < 4:
        raise ValueError("A closed spline needs at least four distinct points.")
    p0, p1, p2, p3 = (np.roll(control, shift, axis=0) for shift in (1, 0, -1, -2))

    def knot(a: np.ndarray, b: np.ndarray) -> np.ndarray:
        return np.maximum(np.hypot(*(b - a).T), 1e-9) ** alpha

    t0 = np.zeros(len(control))
    t1 = t0 + knot(p0, p1)
    t2 = t1 + knot(p1, p2)
    t3 = t2 + knot(p2, p3)
    per_segment = max(1, math.ceil(float(np.hypot(*(p2 - p1).T).max()) / step))
    u = np.arange(per_segment) / per_segment
    t = t1[:, None] + u[None, :] * (t2 - t1)[:, None]

    def mix(ta, tb, a, b):
        wa = ((tb[:, None] - t) / (tb - ta)[:, None])[..., None]
        wb = ((t - ta[:, None]) / (tb - ta)[:, None])[..., None]
        return wa * a + wb * b

    a1 = mix(t0, t1, p0[:, None, :], p1[:, None, :])
    a2 = mix(t1, t2, p1[:, None, :], p2[:, None, :])
    a3 = mix(t2, t3, p2[:, None, :], p3[:, None, :])
    b1 = mix(t0, t2, a1, a2)
    b2 = mix(t1, t3, a2, a3)
    return mix(t1, t2, b1, b2).reshape(-1, 2)


def resample_closed(points: np.ndarray, spacing: float = SPACING_M, start: float = 0.0) -> np.ndarray:
    """Resample a closed polyline at equal arc steps of about ``spacing``, beginning at arc position ``start``.

    The number of points is the length divided by ``spacing``, rounded, so the step is exactly length / count
    and the loop closes with the same step.
    """
    points = np.asarray(points, dtype=float).reshape(-1, 2)
    closed = np.vstack([points, points[:1]])
    cumulative = np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(closed, axis=0).T))])
    length = float(cumulative[-1])
    count = max(4, int(round(length / spacing)))
    s = np.mod(start + np.arange(count) * (length / count), length)
    return np.column_stack([np.interp(s, cumulative, closed[:, 0]), np.interp(s, cumulative, closed[:, 1])])


def _drop_duplicates(points: np.ndarray) -> np.ndarray:
    kept = [points[0]]
    for point in points[1:]:
        if np.hypot(*(point - kept[-1])) >= MIN_STEP_M:
            kept.append(point)
    while len(kept) > 1 and np.hypot(*(kept[-1] - kept[0])) < MIN_STEP_M:
        kept.pop()
    return np.array(kept)


def forward_only(points: np.ndarray) -> np.ndarray:
    """Drop samples that step backwards along the direction of travel, so a spline through them cannot loop.

    The feed's projected distance occasionally steps back by up to 3 m. The trailing samples that already lie
    past the first one (the lap's end overlapping its start by the timing jitter) are dropped too.
    """
    points = np.asarray(points, dtype=float).reshape(-1, 2)
    if not len(points):
        return points
    kept = [0]
    for index in range(1, len(points)):
        step = points[index] - points[kept[-1]]
        if np.hypot(*step) < MIN_STEP_M:
            continue
        if len(kept) >= 2 and float(step @ (points[kept[-1]] - points[kept[-2]])) <= 0:
            continue
        kept.append(index)
    while len(kept) > 4:
        first, last, before = points[kept[0]], points[kept[-1]], points[kept[-2]]
        if float((first - last) @ (last - before)) > 0:
            break
        kept.pop()
    return points[kept]


def left_normals(points: np.ndarray) -> np.ndarray:
    """Unit normals pointing to the left of the direction of travel of a closed line."""
    tangent = np.roll(points, -1, axis=0) - np.roll(points, 1, axis=0)
    tangent /= np.maximum(np.hypot(tangent[:, 0], tangent[:, 1]), 1e-12)[:, None]
    return np.column_stack([-tangent[:, 1], tangent[:, 0]])


def fill_circular(values: np.ndarray) -> np.ndarray:
    """Fill NaN gaps on a loop by linear interpolation between the nearest values on either side."""
    values = np.asarray(values, dtype=float)
    valid = np.flatnonzero(~np.isnan(values))
    if not len(valid):
        return np.zeros_like(values)
    if len(valid) == len(values):
        return values
    return np.interp(np.arange(len(values)), valid, values[valid], period=len(values))


def window_medians(sample_s: np.ndarray, sample_values: np.ndarray, length: float, count: int,
                   half_window: float) -> np.ndarray:
    """For each of ``count`` equally spaced points on a loop, the median of the samples within ±``half_window``.

    Points with no sample in their window are NaN.
    """
    s = np.mod(np.asarray(sample_s, dtype=float), length)
    order = np.argsort(s)
    s, values = s[order], np.asarray(sample_values, dtype=float)[order]
    s = np.concatenate([s - length, s, s + length])
    values = np.tile(values, 3)
    grid = np.arange(count) * (length / count)
    low = np.searchsorted(s, grid - half_window, side="left")
    high = np.searchsorted(s, grid + half_window, side="right")
    result = np.full(count, np.nan)
    for index in np.flatnonzero(high > low):
        result[index] = np.median(values[low[index]:high[index]])
    return result


def circular_median(values: Sequence[float], length: float) -> float:
    """Median of arc positions on a loop, unwrapped around the first value."""
    values = np.asarray(values, dtype=float)
    reference = values[0]
    deltas = np.mod(values - reference + length / 2, length) - length / 2
    return float(np.mod(reference + np.median(deltas), length))


@dataclass(frozen=True)
class Centreline:
    """A closed centreline resampled every ``spacing`` metres, starting on the start/finish line.

    ``laps`` are the laps it was built from (those with enough samples, fastest first). ``lap_s`` and
    ``lap_offset`` hold their samples projected onto it: unwrapped distance from the line, and signed lateral
    offset.
    """

    xy: np.ndarray
    spacing: float
    length: float
    laps: tuple[LapSamples, ...]
    lap_s: tuple[np.ndarray, ...]
    lap_offset: tuple[np.ndarray, ...]
    crossings: int

    @property
    def distance(self) -> np.ndarray:
        return np.arange(len(self.xy)) * self.spacing

    @property
    def line(self) -> ClosedLine:
        return ClosedLine(self.xy)


def build_centreline(laps: Sequence[LapSamples]) -> Centreline:
    """Merge the laps (fastest first) into one closed centreline that starts on the start/finish line."""
    laps = [lap for lap in laps if lap.usable]
    if not laps:
        raise ValueError("No lap has enough position samples to build a centreline.")
    fastest = laps[0]
    provisional = ClosedLine(resample_closed(catmull_rom_closed(forward_only(fastest.xyz[fastest.in_lap, :2]))))
    merged = _merge(provisional, laps)
    line = ClosedLine(resample_closed(catmull_rom_closed(merged)))
    projections = [line.project_path(lap.xyz[:, :2], lap.t) for lap in laps]
    crossings = _lap_start_crossings(line, laps, projections)
    if crossings:
        start = circular_median(crossings, line.length)
    else:  # no sample on either side of any lap start: fall back to the fastest lap's first sample in the lap
        start = float(projections[0].s[np.flatnonzero(fastest.in_lap)[0]] % line.length)
    xy = resample_closed(line.points, line.length / len(line), start)
    spacing = line.length / len(xy)
    return Centreline(xy=xy, spacing=spacing, length=line.length, laps=tuple(laps),
                      lap_s=tuple(projection.s - start for projection in projections),
                      lap_offset=tuple(projection.offset for projection in projections), crossings=len(crossings))


def _merge(provisional: ClosedLine, laps: Sequence[LapSamples]) -> np.ndarray:
    """Move each provisional point by the median lateral offset of the samples within ±5 m of it."""
    s_values, offsets = [], []
    for lap in laps:
        projection = provisional.project_path(lap.xyz[:, :2], lap.t)
        keep = projection.distance <= MAX_OFFSET_M
        s_values.append(projection.s[keep])
        offsets.append(projection.offset[keep])
    shift = window_medians(np.concatenate(s_values), np.concatenate(offsets), provisional.length,
                           len(provisional), MERGE_WINDOW_M)
    return provisional.points + fill_circular(shift)[:, None] * left_normals(provisional.points)


def _lap_start_crossings(line: ClosedLine, laps: Sequence[LapSamples],
                         projections: Sequence[PathProjection]) -> list[float]:
    """Arc positions where each lap started and where the next one started (its end), when bracketed by samples."""
    crossings = []
    for lap, projection in zip(laps, projections):
        for moment in (lap.t_start, lap.t_end):
            before = lap.t[lap.t <= moment]
            after = lap.t[lap.t >= moment]
            if len(before) and len(after) and moment - before[-1] <= MAX_CROSSING_GAP_S \
                    and after[0] - moment <= MAX_CROSSING_GAP_S:
                crossings.append(float(np.interp(moment, lap.t, projection.s)) % line.length)
    return crossings


def elevation_profile(centreline: Centreline) -> tuple[np.ndarray, str]:
    """Heights of the centreline points in metres above the lowest one, and their source.

    From the samples' ``z``: height spikes dropped (``height_spikes``), the median of the samples within ±10 m of
    each point (gaps interpolated), a 50 m running median, the gradient clamped to ±20 % by forward and backward
    passes, then a 20 m running mean. The source is ``"position_data"``, or ``"none"`` with every height 0 when
    the samples carry no ``z`` or it does not vary.
    """
    count = len(centreline.xy)
    s = np.concatenate(centreline.lap_s)
    z = np.concatenate([lap.xyz[:, 2] for lap in centreline.laps])
    offset = np.concatenate(centreline.lap_offset)
    spikes = np.concatenate([height_spikes(lap_s, lap.xyz[:, 2])
                             for lap_s, lap in zip(centreline.lap_s, centreline.laps)])
    keep = np.isfinite(z) & (np.abs(offset) <= MAX_OFFSET_M) & ~spikes
    if not keep.any():
        return np.zeros(count), "none"
    per_point = fill_circular(window_medians(s[keep], z[keep], centreline.length, count, ELEVATION_WINDOW_M))
    smoothed = running_median(per_point, max(1, int(round(ELEVATION_SMOOTHING_M / centreline.spacing / 2))))
    heights = clamp_gradient(smoothed, centreline.spacing, MAX_GRADIENT)
    heights = running_mean(heights, max(1, int(round(ELEVATION_MEAN_M / centreline.spacing / 2))))
    heights = heights - heights.min()
    if heights.max() < MIN_ELEVATION_RANGE_M:
        return np.zeros(count), "none"
    return heights, "position_data"


def height_spikes(s: np.ndarray, z: np.ndarray) -> np.ndarray:
    """Samples of one lap whose height is off the median of the two samples before and the two after it by more
    than ``MIN_SPIKE_M`` and more than ``MAX_GRADIENT`` times the mean distance to its two adjacent samples.

    The median ignores one wrong neighbour, so only the wrong sample itself stands out. On a straight slope
    below 20 % the median is off by less than that limit however unevenly the samples are spaced, and real
    gradients stay below about 16 %, so a sample beyond it is a single wrong height, such as the road below a
    bridge. The first and last two samples (in the padding around the lap) are never flagged.
    """
    s, z = np.asarray(s, dtype=float), np.asarray(z, dtype=float)
    spikes = np.zeros(len(z), dtype=bool)
    valid = np.flatnonzero(np.isfinite(z))
    if len(valid) < 5:
        return spikes
    middle = valid[2:-2]
    neighbours = np.stack([valid[:-4], valid[1:-3], valid[3:-1], valid[4:]])
    reference = np.median(z[neighbours], axis=0)
    spacing = np.abs(s[valid[3:-1]] - s[valid[1:-3]]) / 2
    spikes[middle] = np.abs(z[middle] - reference) > np.maximum(MIN_SPIKE_M, MAX_GRADIENT * spacing)
    return spikes


def running_median(values: np.ndarray, half_width: int) -> np.ndarray:
    """Median over ``2 * half_width + 1`` points centred on each point of a loop."""
    values = np.asarray(values, dtype=float)
    if half_width < 1 or len(values) <= 2 * half_width:
        return values.copy()
    padded = np.concatenate([values[-half_width:], values, values[:half_width]])
    return np.median(np.lib.stride_tricks.sliding_window_view(padded, 2 * half_width + 1), axis=1)


def running_mean(values: np.ndarray, half_width: int) -> np.ndarray:
    """Mean over ``2 * half_width + 1`` points centred on each point of a loop."""
    values = np.asarray(values, dtype=float)
    if half_width < 1 or len(values) <= 2 * half_width:
        return values.copy()
    padded = np.concatenate([values[-half_width:], values, values[:half_width]])
    totals = np.cumsum(np.concatenate([[0.0], padded]))
    return (totals[2 * half_width + 1:] - totals[:-2 * half_width - 1]) / (2 * half_width + 1)


def clamp_gradient(values: np.ndarray, spacing: float, max_gradient: float, rounds: int = 20) -> np.ndarray:
    """Limit the change between neighbouring points of a loop to ``max_gradient * spacing``.

    A forward pass then a backward pass, each moving a point only as far as needed to sit within reach of the
    neighbour it has just been compared with. The loop's closing pair can need another round.
    """
    heights = [float(value) for value in values]
    count = len(heights)
    step = max_gradient * spacing
    for _ in range(rounds):
        for index in range(count):
            previous = heights[index - 1]
            heights[index] = min(max(heights[index], previous - step), previous + step)
        for index in range(count - 1, -1, -1):
            following = heights[(index + 1) % count]
            heights[index] = min(max(heights[index], following - step), following + step)
        result = np.array(heights)
        if np.abs(np.diff(np.append(result, result[0]))).max() <= step + 1e-9:
            return result
    return np.array(heights)


def curvature(xy: np.ndarray, spacing: float) -> np.ndarray:
    """Curvature of a closed line in 1/m, positive in left-hand bends.

    The rate of change of the tangent angle over ±5 m, averaged over 15 m.
    """
    xy = np.asarray(xy, dtype=float)
    tangent = np.roll(xy, -1, axis=0) - np.roll(xy, 1, axis=0)
    angle = np.arctan2(tangent[:, 1], tangent[:, 0])
    reach = max(1, int(round(CURVATURE_TANGENT_M / spacing)))
    turned = np.mod(np.roll(angle, -reach) - np.roll(angle, reach) + np.pi, 2 * np.pi) - np.pi
    return running_mean(turned / (2 * reach * spacing), max(0, int(round((CURVATURE_MEAN_M / spacing - 1) / 2))))


def heading_deg(xy: np.ndarray, index: int = 0) -> float:
    """Direction of travel at a point of a closed line, in degrees anticlockwise from the +x axis (0-360)."""
    xy = np.asarray(xy, dtype=float)
    tangent = xy[(index + 1) % len(xy)] - xy[index - 1]
    return float(np.degrees(np.arctan2(tangent[1], tangent[0])) % 360.0)


@dataclass(frozen=True)
class Corner:
    number: int
    letter: str
    distance_m: float
    x: float
    y: float
    z: float
    angle_deg: float
    side: str  # "left" or "right": the inside of the bend


def place_corners(xy: np.ndarray, z: np.ndarray, curvatures: np.ndarray, spacing: float,
                  corners: Sequence[dict]) -> list[Corner]:
    """Project corners (``number``, ``letter``, ``x``/``y`` in metres, ``angle_deg``) onto a centreline.

    ``distance_m`` is the projection's distance from the line's first point, ``x``/``y``/``z`` the centreline
    point there, and ``side`` the sign of the mean curvature within ±20 m. Corners more than
    ``MAX_CORNER_OFFSET_M`` from the centreline are dropped: they come from a layout this session did not use.
    Ordered by distance.
    """
    if not corners:
        return []
    xy = np.asarray(xy, dtype=float)
    count = len(xy)
    line = ClosedLine(xy)
    projection = line.nearest(np.array([[corner["x"], corner["y"]] for corner in corners], dtype=float))
    # Arc positions on the polyline as fractional point indices, so distances match index * spacing exactly.
    index_position = np.interp(projection.s, np.append(line.starts, line.length), np.arange(count + 1))
    reach = max(1, int(round(CORNER_SIDE_M / spacing)))
    placed = []
    for corner, position, offset in zip(corners, index_position, projection.distance):
        if offset > MAX_CORNER_OFFSET_M:
            continue
        point = line.point_at(np.interp(position, np.arange(count + 1), np.append(line.starts, line.length)))
        nearest = int(round(position)) % count
        around = np.arange(nearest - reach, nearest + reach + 1) % count
        height = float(np.interp(position, np.arange(count + 1), np.append(z, z[0])))
        placed.append(Corner(
            number=int(corner["number"]), letter=str(corner.get("letter") or ""),
            distance_m=float(position * spacing) % (count * spacing),
            x=float(point[0]), y=float(point[1]), z=height, angle_deg=float(corner.get("angle_deg") or 0.0),
            side="left" if float(curvatures[around].mean()) > 0 else "right"))
    return sorted(placed, key=lambda item: (item.distance_m, item.number, item.letter))


def share_within(line: ClosedLine, points: np.ndarray, tolerance: float) -> float:
    """Fraction of ``points`` within ``tolerance`` metres of the line (the alignment check, design D4.10)."""
    points = np.asarray(points, dtype=float).reshape(-1, 2)
    if not len(points):
        return 0.0
    return float((line.nearest(points).distance <= tolerance).mean())


def speed_integrated_distance(times: np.ndarray, speed_kph: np.ndarray, t_start: float, t_end: float) -> float:
    """Distance covered between ``t_start`` and ``t_end`` by integrating speed samples (trapezoidal rule).

    The length check compares the centreline length with this, never with the official circuit length.
    """
    times = np.asarray(times, dtype=float)
    speed = np.asarray(speed_kph, dtype=float) / 3.6
    inside = (times > t_start) & (times < t_end)
    grid = np.concatenate([[t_start], times[inside], [t_end]])
    values = np.interp(grid, times, speed)
    return float((np.diff(grid) * (values[1:] + values[:-1]) / 2).sum())
