"""Track geometry tests. Synthetic circuits and laps stand in for OpenF1; nothing touches the network."""
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import unquote, urlsplit

import numpy as np
import pytest

from app import openf1, track
from app import track_geometry as tg

BASE_TIME = datetime(2025, 4, 5, 6, 0, tzinfo=timezone.utc)
FIXTURES = Path(__file__).parent / "fixtures"
TODAY = datetime(2026, 12, 7, tzinfo=timezone.utc)  # the 2025 sessions are long final


# Synthetic circuits and laps -----------------------------------------------------------------------------


class Shape:
    """A closed synthetic circuit, run in the direction of travel, addressed by its true arc length."""

    def __init__(self, curve, points=40000):
        u = np.arange(points) / points
        closed = np.vstack([curve(u), curve(np.zeros(1))])
        self.closed = closed
        self.cumulative = np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(closed[:, :2], axis=0).T))])
        self.length = float(self.cumulative[-1])

    def at(self, s):
        s = np.mod(np.atleast_1d(np.asarray(s, dtype=float)), self.length)
        return np.column_stack([np.interp(s, self.cumulative, self.closed[:, axis]) for axis in range(3)])

    def line(self):
        """The true line as a ``ClosedLine`` with points about 1 m apart."""
        return tg.ClosedLine(self.closed[:-1:10, :2])

    def normal(self, s):
        tangent = self.at(np.asarray(s) + 0.5)[:, :2] - self.at(np.asarray(s) - 0.5)[:, :2]
        tangent /= np.hypot(*tangent.T)[:, None]
        return np.column_stack([-tangent[:, 1], tangent[:, 0]])


def oval(u):
    """An anticlockwise ellipse, about 3.8 km."""
    angle = 2 * np.pi * u
    return np.column_stack([800 * np.cos(angle), 400 * np.sin(angle), np.zeros_like(u)])


def figure_eight(u, bridge=0.0):
    """Crosses itself at the origin at right angles; with ``bridge`` the first pass is that many metres higher."""
    angle = 2 * np.pi * u
    from_first_pass = (angle + np.pi) % (2 * np.pi) - np.pi
    z = 5.0 + bridge * np.exp(-(from_first_pass / 0.35) ** 2)
    return np.column_stack([700 * np.sin(angle), 350 * np.sin(2 * angle), z])


FIRST_PASS, SECOND_PASS = np.array([1.0, 1.0]) / np.sqrt(2), np.array([-1.0, 1.0]) / np.sqrt(2)  # at the origin


def noisy_at_second_crossing(shape):
    """A glitch for ``drive``: the sample nearest the second pass through the origin lands 0.3 m past it with
    0.5 m of lateral noise, which is nearer the first pass than its own."""
    half = shape.length / 2

    def glitch(s, xyz):
        if abs(s % shape.length - half) < 8.0:
            xyz[:2] = 0.3 * SECOND_PASS + 0.5 * FIRST_PASS
        return xyz

    return glitch


def iso(seconds):
    return (BASE_TIME + timedelta(seconds=float(seconds))).isoformat()


def drive(shape, driver, laps=4, pace=1.0, seed=0, lateral_noise=0.05, offset_s=0.0, with_z=True, glitch=None):
    """One driver's continuous run over ``laps`` laps, as OpenF1 ``/location`` rows (decimetres) and ``/laps`` rows.

    The car starts 20 % of a lap before the line; lap 1 is the pit-out lap. ``glitch(s, xyz)`` may alter a
    sample's position (it gets the true arc position, including laps already completed).
    """
    rng = np.random.default_rng(seed)
    length = shape.length
    s_grid = np.arange(-0.2 * length, (laps + 0.2) * length, 1.0)
    speed = 70.0 * pace * (1 + 0.2 * np.sin(6 * np.pi * s_grid / length))
    t_grid = offset_s + np.concatenate([[0.0], np.cumsum(1.0 / speed[:-1])])
    times, moment = [], offset_s + rng.uniform(0, 0.3)
    while moment < t_grid[-1]:
        times.append(moment)
        moment += rng.uniform(0.16, 0.30)
    times = np.array(times)
    s = np.interp(times, t_grid, s_grid)
    xyz = shape.at(s)
    xyz[:, :2] += shape.normal(s) * rng.normal(0, lateral_noise, len(s))[:, None]
    if glitch is not None:
        for index in range(len(s)):
            xyz[index] = glitch(s[index], xyz[index].copy())
    location = [{"date": iso(t), "session_key": 10002, "meeting_key": 1256, "driver_number": driver,
                 "x": int(round(x * 10)), "y": int(round(y * 10)), "z": int(round(z * 10)) if with_z else None}
                for t, (x, y, z) in zip(times, xyz)]
    starts = np.interp(np.arange(laps + 1) * length, s_grid, t_grid)
    lap_rows = [{"session_key": 10002, "driver_number": driver, "lap_number": number + 1,
                 "date_start": iso(starts[number]), "lap_duration": round(float(starts[number + 1] - starts[number]), 3),
                 "is_pit_out_lap": number == 0}
                for number in range(laps)]
    car = [{"date": iso(t), "driver_number": driver, "speed": float(np.interp(t, t_grid, speed)) * 3.6} for t in times]
    return location, lap_rows, car


def lap_of(lap_rows, number, driver=None):
    row = next(row for row in lap_rows if row["lap_number"] == number and driver in (None, row["driver_number"]))
    return track.SourceLap(row["driver_number"], number, row["lap_duration"], openf1.parse_time(row["date_start"]))


def samples(location, lap):
    """What ``/location`` returns for a lap window ±2 s, parsed like the route parses it."""
    start, end = track.lap_window(lap)
    rows = [row for row in location if start < openf1.parse_time(row["date"]) < end]
    return track.parse_location(rows, lap)


def three_laps(shape, **kwargs):
    """The fastest flying lap of three drivers (lap 2 of each), fastest first, with each run's raw rows."""
    runs = [drive(shape, driver, pace=pace, seed=seed, offset_s=offset, **kwargs)
            for driver, pace, seed, offset in ((1, 1.02, 1, 0.0), (4, 1.01, 2, 7.0), (81, 1.0, 3, 13.0))]
    laps = [samples(location, lap_of(lap_rows, 2)) for location, lap_rows, _ in runs]
    return laps, runs


# 3.1 Centreline from the session's laps ---------------------------------------------------------------------


def test_clean_laps_need_a_time_and_exclude_pit_out_and_pit_in_laps():
    rows = [
        {"driver_number": 1, "lap_number": 1, "date_start": iso(0), "lap_duration": 95.0, "is_pit_out_lap": True},
        {"driver_number": 1, "lap_number": 2, "date_start": iso(95), "lap_duration": 88.0, "is_pit_out_lap": False},
        {"driver_number": 1, "lap_number": 3, "date_start": iso(183), "lap_duration": 87.5, "is_pit_out_lap": False},
        {"driver_number": 4, "lap_number": 2, "date_start": iso(100), "lap_duration": None, "is_pit_out_lap": False},
        {"driver_number": 4, "lap_number": 3, "date_start": None, "lap_duration": 86.0, "is_pit_out_lap": False},
        {"driver_number": 4, "lap_number": 4, "date_start": iso(300), "lap_duration": 87.9, "is_pit_out_lap": False},
    ]
    pits = [{"driver_number": 1, "lap_number": 3, "pit_duration": 21.0}]

    clean = track.clean_laps(rows, pits)

    assert [(lap.driver_number, lap.lap_number) for lap in clean] == [(4, 4), (1, 2)]


def test_clean_laps_exclude_the_lap_before_a_pit_out_lap_not_the_lap_pit_names_in_qualifying():
    # Monaco 2024 qualifying: /pit names the pit-out lap (dated at its start), and the in-lap is the one before.
    rows = [
        {"driver_number": 1, "lap_number": 1, "date_start": iso(0), "lap_duration": 88.0, "is_pit_out_lap": False},
        {"driver_number": 1, "lap_number": 2, "date_start": iso(88), "lap_duration": 87.0, "is_pit_out_lap": False},
        {"driver_number": 1, "lap_number": 3, "date_start": iso(175), "lap_duration": 100.0, "is_pit_out_lap": True},
        {"driver_number": 1, "lap_number": 4, "date_start": iso(275), "lap_duration": 87.5, "is_pit_out_lap": False},
    ]
    pits = [{"driver_number": 1, "lap_number": 3, "date": iso(175.1)}]

    assert [(lap.driver_number, lap.lap_number) for lap in track.clean_laps(rows, pits)] == [(1, 4), (1, 1)]


def test_three_fastest_clean_laps_come_from_different_drivers():
    clean = [track.SourceLap(driver, lap, duration, BASE_TIME) for driver, lap, duration in
             ((1, 5, 86.9), (1, 6, 87.0), (4, 3, 87.1), (1, 7, 87.2), (81, 4, 87.3), (16, 2, 87.4))]

    assert [(lap.driver_number, lap.lap_number) for lap in track.pick_laps(clean)] == [(1, 5), (4, 3), (81, 4)]


def test_location_is_requested_for_one_driver_over_the_lap_window_plus_two_seconds():
    lap = track.SourceLap(1, 16, 86.983, datetime(2025, 4, 5, 7, 7, 5, 543000, tzinfo=timezone.utc))

    start, end = track.lap_window(lap)

    assert track.location_params(1, start, end) == [
        ("driver_number", 1), ("date>", "2025-04-05T07:07:03.543"), ("date<", "2025-04-05T07:08:34.526")]


def test_location_rows_are_converted_from_decimetres_and_ordered_by_time():
    lap = track.SourceLap(1, 2, 60.0, BASE_TIME)
    rows = [{"date": iso(1.0), "x": 15, "y": -20, "z": 783},
            {"date": iso(0.5), "x": 10, "y": -10, "z": None},
            {"date": iso(0.7), "x": None, "y": 3, "z": 1}]

    parsed = track.parse_location(rows, lap)

    assert parsed.t.tolist() == [BASE_TIME.timestamp() + 0.5, BASE_TIME.timestamp() + 1.0]
    assert parsed.xyz[1].tolist() == pytest.approx([1.5, -2.0, 78.3])
    assert np.isnan(parsed.xyz[0, 2])


def test_oval_centreline_is_closed_evenly_spaced_and_starts_on_the_line():
    shape = Shape(oval)
    laps, _ = three_laps(shape)

    centreline = tg.build_centreline(laps)

    xy = centreline.xy
    steps = np.hypot(*np.diff(np.vstack([xy, xy[:1]]), axis=0).T)
    assert steps.max() <= 2.0
    assert steps[-1] == pytest.approx(np.median(steps), abs=0.01)  # closed: the last step is like every other
    assert centreline.distance[0] == 0 and centreline.distance[-1] == pytest.approx(centreline.length - centreline.spacing)
    assert centreline.length == pytest.approx(shape.length, rel=0.002)
    assert np.hypot(*(xy[0] - shape.at(0)[0, :2])) < 6.0  # the start/finish line, within the timing jitter
    assert centreline.crossings == 6
    # Direction of travel: anticlockwise, like the laps.
    true_s = shape.line().nearest(xy[[0, 50, 100]]).s
    assert 0 < (true_s[1] - true_s[0]) % shape.length < 60 and 0 < (true_s[2] - true_s[1]) % shape.length < 60


def test_oval_centreline_merges_the_laps_and_passes_the_alignment_and_length_checks():
    shape = Shape(oval)
    laps, runs = three_laps(shape)

    centreline = tg.build_centreline(laps)

    fastest = laps[0]
    assert tg.share_within(centreline.line, fastest.xyz[fastest.in_lap, :2], 1.0) >= 0.95
    car = runs[0][2]
    travelled = tg.speed_integrated_distance([openf1.parse_time(row["date"]).timestamp() for row in car],
                                             [row["speed"] for row in car], fastest.t_start, fastest.t_end)
    assert travelled == pytest.approx(shape.length, rel=0.002)
    assert centreline.length == pytest.approx(travelled, rel=0.02)
    truth = shape.line().nearest(centreline.xy[::4])
    assert np.percentile(truth.distance, 95) < 0.15  # the merged line sits on the true line, not on one lap's noise


def test_figure_eight_that_crosses_itself_builds_a_single_clean_loop():
    shape = Shape(figure_eight)
    laps, _ = three_laps(shape, glitch=noisy_at_second_crossing(shape))

    centreline = tg.build_centreline(laps)

    assert centreline.length == pytest.approx(shape.length, rel=0.002)
    truth = shape.line().nearest(centreline.xy[::4])
    assert truth.distance.max() < 0.6  # every lap has its 0.5 m of noise at the same spot, so the line follows it
    for lap, s in zip(laps, centreline.lap_s):
        steps = np.diff(s)
        assert steps.min() > -10.0 and steps.max() < 40.0  # no jump to the other branch at the crossover
        assert s[lap.in_lap][-1] - s[lap.in_lap][0] == pytest.approx(centreline.length, abs=40.0)


def test_windowed_projection_stays_on_its_branch_through_a_crossover():
    shape = Shape(figure_eight)
    line = shape.line()
    half = shape.length / 2  # the second pass through the origin, heading 135°; the first pass heads 45°
    path = shape.at(np.arange(half - 60, half + 60, 2.0))[:, :2]
    path[30] = 0.3 * SECOND_PASS + 0.5 * FIRST_PASS  # 0.3 m past the crossing with 0.5 m of lateral noise

    projected = line.project_path(path)

    assert (np.diff(projected.s) > 1.0).all() and (np.diff(projected.s) < 3.0).all()
    assert projected.s[30] == pytest.approx(half + 0.3, abs=0.2)  # still the second pass, 0.5 m to the side
    assert abs(projected.offset[30]) == pytest.approx(0.5, abs=0.2)
    unwindowed = line.nearest(path[30:31]).s[0]
    assert min(unwindowed, shape.length - unwindowed) < 5.0  # the nearest segment alone is on the first pass


def test_first_sample_on_a_crossing_takes_the_branch_it_is_moving_along():
    shape = Shape(figure_eight)
    line = shape.line()
    half = shape.length / 2

    projected = line.project_path(shape.at(np.arange(half, half + 40, 2.0))[:, :2])

    assert projected.s[0] == pytest.approx(half, abs=1.0)


def test_windowed_projection_unwraps_across_the_line():
    shape = Shape(oval)
    line = shape.line()
    s_true = np.arange(shape.length - 100, shape.length + 100, 5.0)

    projected = line.project_path(shape.at(s_true)[:, :2])

    assert projected.s == pytest.approx(s_true, abs=0.5)


def test_samples_stepping_backwards_or_overlapping_the_lap_start_are_dropped_before_splining():
    points = np.array([[0, 0], [10, 0], [20, 0], [18, 0.1], [30, 0], [40, 10], [40, 30], [20, 40], [0, 40],
                       [-10, 20], [-5, 3], [1, 0]], dtype=float)

    kept = tg.forward_only(points)

    assert [18, 0.1] not in kept.tolist()  # stepped back 2 m
    assert [1, 0] not in kept.tolist()  # past the first sample: the lap end overlapping its start
    assert kept.tolist()[-1] == [-5, 3]


def test_closed_spline_passes_through_its_control_points():
    control = np.array([[0, 0], [100, 0], [150, 60], [100, 120], [0, 120], [-50, 60]], dtype=float)

    dense = tg.catmull_rom_closed(control)

    for point in control:
        assert np.hypot(*(dense - point).T).min() < 1e-9
    assert np.hypot(*(dense[0] - dense[-1])) < 1.0  # dense to the end, and closes back onto the start


# Fetching through the OpenF1 client ------------------------------------------------------------------------


SESSION = openf1.OpenF1Session(
    session_key=10002, meeting_key=1256, year=2025, session_name="Qualifying", session_type="Qualifying",
    meeting_name="Japanese Grand Prix", location="Suzuka", country_name="Japan", circuit_key=46,
    circuit_short_name="Suzuka", date_start=datetime(2025, 4, 5, 6, 0, tzinfo=timezone.utc),
    date_end=datetime(2025, 4, 5, 7, 0, tzinfo=timezone.utc))

_QUERY_ITEM = re.compile(r"^([a-z_]+)(>=|<=|>|<|=)(.*)$")


def _when(value):
    moment = datetime.fromisoformat(value)
    return moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)


class SyntheticOpenF1:
    """Fake transport serving synthetic ``/laps``, ``/pit`` and ``/location`` like OpenF1 (404 for no rows), the
    recorded ``/meetings`` and ``/sessions`` year lists, and MultiViewer's circuit: ``circuit`` is its payload, an
    HTTP status to answer with, or ``None`` for 404. Endpoints in ``failing`` answer 502."""

    def __init__(self, laps, location, pits=(), circuit=None, failing=()):
        self.laps, self.location, self.pits, self.circuit = laps, location, list(pits), circuit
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
        rows = {"laps": self.laps, "pit": self.pits, "location": self.location}.get(endpoint)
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


def synthetic_session(shape, drivers=((1, 1.02, 1, 0.0), (4, 1.01, 2, 7.0), (81, 1.0, 3, 13.0)), **kwargs):
    location, laps = [], []
    for driver, pace, seed, offset in drivers:
        rows, lap_rows, _ = drive(shape, driver, pace=pace, seed=seed, offset_s=offset, **kwargs)
        location += rows
        laps += lap_rows
    return laps, location


def offline_client(transport, tmp_path, today=TODAY, **kwargs):
    clock = {"now": 0.0}

    def sleep(seconds):
        clock["now"] += seconds

    return openf1.OpenF1Client(transport=transport, clock=lambda: clock["now"], sleep=sleep, jitter=lambda: 0.0,
                               cache_dir=tmp_path / "openf1", now=lambda: today, schedule=lambda year: [], **kwargs)


def offline_multiviewer(transport, tmp_path):
    return offline_client(transport, tmp_path, base_url=track.MULTIVIEWER_URL, max_retries=track.MULTIVIEWER_RETRIES)


def build(transport, tmp_path, session=SESSION):
    return track.build_geometry(session, offline_client(transport, tmp_path), offline_multiviewer(transport, tmp_path))


@pytest.fixture(autouse=True)
def no_real_multiviewer(monkeypatch):
    """Any use of the app's own MultiViewer client in these tests is a test bug: it would reach the network."""

    def refuse(url, headers, timeout):
        raise AssertionError(f"test tried to reach the network: {url}")

    monkeypatch.setattr(track, "_multiviewer", openf1.OpenF1Client(base_url=track.MULTIVIEWER_URL, transport=refuse))


def test_geometry_is_built_from_the_three_fastest_clean_laps_fetched_through_the_client(tmp_path):
    shape = Shape(oval)
    laps, location = synthetic_session(shape)
    for row in laps:  # 1's lap 2 would be the fastest, but it is an in-lap: lap 3 leaves the pit lane
        if (row["driver_number"], row["lap_number"]) == (1, 3):
            row["is_pit_out_lap"] = True
    pits = [{"driver_number": 1, "lap_number": 2}]
    transport = SyntheticOpenF1(laps, location, pits)

    geometry = build(transport, tmp_path)

    # Laps 2-4 of each run are equally fast, so the earlier lap wins the tie; lap 1 is a pit-out lap.
    assert [(lap.driver_number, lap.lap_number) for lap in geometry.laps] == [(1, 4), (4, 2), (81, 2)]
    assert geometry.centreline.length == pytest.approx(shape.length, rel=0.002)
    location_calls = [call for call in transport.calls if "/location?" in call]
    assert len(location_calls) == 3
    assert all("driver_number=" in call and "date>" in call and "date<" in call for call in location_calls)
    assert sum("/laps?" in call for call in transport.calls) == 1 and sum("/pit?" in call for call in transport.calls) == 1


# 3.2 Thin position data -----------------------------------------------------------------------------------------


def test_fewer_than_three_drivers_fill_up_with_their_own_next_fastest_laps():
    clean = [track.SourceLap(driver, lap, duration, BASE_TIME) for driver, lap, duration in
             ((1, 5, 86.9), (1, 6, 87.0), (4, 3, 87.1), (1, 7, 87.2), (4, 4, 87.3))]

    assert [(lap.driver_number, lap.lap_number) for lap in track.pick_laps(clean)] == [(1, 5), (1, 6), (4, 3)]


def test_a_lap_without_position_samples_is_skipped_and_the_track_built_from_the_other_two(tmp_path):
    shape = Shape(oval)
    laps, location = synthetic_session(shape)
    location = [row for row in location if row["driver_number"] != 4]  # OpenF1 has no positions for car 4
    transport = SyntheticOpenF1(laps, location)

    geometry = build(transport, tmp_path)

    assert [(lap.driver_number, lap.lap_number) for lap in geometry.laps] == [(1, 2), (81, 2)]
    assert sum("/location?" in call for call in transport.calls) == 3  # all three were tried, none replaced
    assert geometry.centreline.length == pytest.approx(shape.length, rel=0.002)


def test_a_single_driver_builds_the_track_from_three_of_their_own_laps(tmp_path):
    shape = Shape(oval)
    laps, location = synthetic_session(shape, drivers=((44, 1.0, 5, 0.0),))
    transport = SyntheticOpenF1(laps, location)

    geometry = build(transport, tmp_path)

    assert [(lap.driver_number, lap.lap_number) for lap in geometry.laps] == [(44, 2), (44, 3), (44, 4)]
    assert len(geometry.centreline.lap_s) == 3
    assert geometry.centreline.length == pytest.approx(shape.length, rel=0.002)


def test_a_lap_with_only_a_few_samples_counts_as_having_none(tmp_path):
    shape = Shape(oval)
    laps, location = synthetic_session(shape)
    start, end = track.lap_window(lap_of(laps, 2, driver=81))
    inside = [row for row in location if row["driver_number"] == 81 and start < openf1.parse_time(row["date"]) < end]
    location = [row for row in location if row not in inside[10:]]  # a dropout leaves ten samples
    transport = SyntheticOpenF1(laps, location)

    geometry = build(transport, tmp_path)

    assert [lap.driver_number for lap in geometry.laps] == [1, 4]


def test_no_position_samples_at_all_is_not_found_with_a_plain_detail(tmp_path):
    shape = Shape(oval)
    laps, _ = synthetic_session(shape)
    transport = SyntheticOpenF1(laps, [])

    with pytest.raises(openf1.NotFoundError) as error:
        build(transport, tmp_path)

    assert error.value.status_code == 404
    assert "has no position data to build the track from" in str(error.value)
    assert "Japanese Grand Prix 2025 Qualifying" in str(error.value)


def test_a_session_without_clean_laps_is_not_found(tmp_path):
    shape = Shape(oval)
    laps, location = synthetic_session(shape)
    laps = [{**row, "lap_duration": None} for row in laps]
    transport = SyntheticOpenF1(laps, location)

    with pytest.raises(openf1.NotFoundError, match="has no position data to build the track from"):
        build(transport, tmp_path)
    assert not any("/location?" in call for call in transport.calls)


# 3.3 Elevation ---------------------------------------------------------------------------------------------------


def hilly_oval(u):
    """The oval with a 30 m hill: lowest at the line, highest halfway round."""
    xyz = oval(u)
    xyz[:, 2] = 12.0 + 15.0 * (1 - np.cos(2 * np.pi * u))
    return xyz


def lower_road_at_first_crossing(shape):
    """A glitch for ``drive``: a sample within 5 m of the bridge (the first pass through the origin) reports the
    height of the road below. Samples are at least 11 m apart, so that is at most one sample per pass."""

    def glitch(s, xyz):
        if abs((s + shape.length / 2) % shape.length - shape.length / 2) < 5.0:
            xyz[2] = 5.0
        return xyz

    return glitch


def gradients(z, spacing):
    return np.abs(np.diff(np.append(z, z[0]))) / spacing


def test_hill_heights_follow_the_samples_relative_to_the_lowest_point():
    shape = Shape(hilly_oval)
    laps, _ = three_laps(shape)

    centreline = tg.build_centreline(laps)
    z, source = tg.elevation_profile(centreline)

    assert source == "position_data"
    assert z.min() == 0 and z.max() == pytest.approx(30.0, abs=0.3)
    assert gradients(z, centreline.spacing).max() <= tg.MAX_GRADIENT + 1e-9
    truth = shape.at(shape.line().nearest(centreline.xy[::5]).s)[:, 2] - 12.0
    assert np.abs(z[::5] - truth).max() < 0.3


def test_flat_track_has_zero_heights_and_no_elevation_source():
    shape = Shape(oval)  # every sample at the same height
    laps, _ = three_laps(shape)

    z, source = tg.elevation_profile(tg.build_centreline(laps))

    assert source == "none" and not z.any()


def test_samples_without_z_give_zero_heights_and_no_elevation_source():
    shape = Shape(hilly_oval)
    laps, _ = three_laps(shape, with_z=False)

    z, source = tg.elevation_profile(tg.build_centreline(laps))

    assert source == "none" and not z.any() and len(z) > 0


def test_one_sample_per_lap_at_the_road_below_a_bridge_does_not_dip_the_bridge():
    shape = Shape(lambda u: figure_eight(u, bridge=8.0))
    laps, runs = three_laps(shape, glitch=lower_road_at_first_crossing(shape))
    assert sum(lap.xyz[:, 2].tolist().count(5.0) for lap in laps) >= 3  # the glitch is in the data

    centreline = tg.build_centreline(laps)
    z, source = tg.elevation_profile(centreline)

    assert source == "position_data"
    assert gradients(z, centreline.spacing).max() <= tg.MAX_GRADIENT + 1e-9
    bridge = int(np.argmin(np.hypot(*centreline.xy[: len(z) // 4].T)))  # the first pass through the origin
    around = np.arange(bridge - 60, bridge + 61) % len(z)
    truth = shape.at(shape.line().nearest(centreline.xy[around]).s)[:, 2] - 5.0
    assert z[bridge] == pytest.approx(8.0, abs=0.3)
    assert np.abs(z[around] - truth).max() < 0.3  # no dip anywhere near the bridge
    below = len(z) // 4 + int(np.argmin(np.hypot(*centreline.xy[len(z) // 4: 3 * len(z) // 4].T)))
    assert z[below] < 0.3  # the second pass, under the bridge, stays low


def test_height_spike_filter_drops_a_single_wrong_height_only():
    s = np.arange(0.0, 200.0, 20.0)
    ramp = 0.15 * s  # a real 15 % climb
    spiked = ramp.copy()
    spiked[5] -= 6.0  # one sample at the road below
    slow = np.arange(0.0, 5.0, 0.5)  # a slow car: 0.1 m height noise every 0.5 m
    wiggle = np.array([0, 0.1, 0, 0.1, 0, 0.1, 0, 0.1, 0, 0.1])

    uneven = np.array([0.0, 23.0, 52.0, 57.0, 88.0, 107.0, 124.0])  # samples bunched together on a steep climb

    assert tg.height_spikes(s, spiked).tolist() == [i == 5 for i in range(len(s))]
    assert not tg.height_spikes(s, ramp).any()
    assert not tg.height_spikes(uneven, 0.16 * uneven).any()
    assert not tg.height_spikes(slow, wiggle).any()


def test_gradient_clamp_holds_all_the_way_round_the_loop():
    heights = np.where(np.arange(400) < 200, 0.0, 10.0)  # two cliffs, one of them across the wrap

    clamped = tg.clamp_gradient(heights, 1.0, 0.2)

    assert gradients(clamped, 1.0).max() <= 0.2 + 1e-9
    assert clamped.min() == 0.0 and clamped.max() == 10.0  # only as far as needed: the plateaus stay


def test_running_mean_never_steepens_a_clamped_profile():
    rng = np.random.default_rng(7)
    clamped = tg.clamp_gradient(np.cumsum(rng.normal(0, 0.5, 500)), 1.0, 0.2)

    smoothed = tg.running_mean(clamped, 10)

    assert gradients(smoothed, 1.0).max() <= gradients(clamped, 1.0).max() + 1e-9


# 3.4 Curvature, start/finish heading, corners and rotation ------------------------------------------------------


def kidney(u):
    """A limaçon run anticlockwise: left-hand bends all round except one right-hand bend in its dimple."""
    angle = 2 * np.pi * u
    radius = 600 * (1 + 0.75 * np.cos(angle))
    return np.column_stack([radius * np.cos(angle), radius * np.sin(angle), np.zeros_like(u)])


def circle(radius, clockwise=False, spacing=1.0):
    count = int(round(2 * np.pi * radius / spacing))
    angle = 2 * np.pi * np.arange(count) / count * (-1 if clockwise else 1)
    return np.column_stack([radius * np.cos(angle), radius * np.sin(angle)]), 2 * np.pi * radius / count


def multiviewer_payload(corners, rotation=49.0, year=2025):
    """MultiViewer's circuit answer: decimetres, with the fields the track does not use."""
    return {"circuitKey": 46, "circuitName": "Synthetic", "year": year, "rotation": rotation,
            "x": [0, 10, 20], "y": [0, 0, 10], "marshalSectors": [],
            "corners": [{"number": number, "angle": angle, "length": 12345.6,
                         "trackPosition": {"x": x * 10, "y": y * 10}, **extra}
                        for number, (x, y), angle, extra in corners]}


def bends(shape):
    """Where the kidney turns hardest left and hardest right, as true arc positions."""
    s = np.arange(0, shape.length, 1.0)
    turning = tg.curvature(shape.at(s)[:, :2], 1.0)
    return float(s[int(turning.argmax())]), float(s[int(turning.argmin())])


def test_curvature_is_positive_in_left_hand_bends_and_negative_in_right_hand_ones():
    anticlockwise, spacing = circle(100.0)
    clockwise, _ = circle(250.0, clockwise=True)

    assert tg.curvature(anticlockwise, spacing) == pytest.approx(1 / 100.0, rel=0.01)
    assert tg.curvature(clockwise, spacing) == pytest.approx(-1 / 250.0, rel=0.01)


def test_start_finish_heading_follows_the_direction_of_travel(tmp_path):
    shape = Shape(oval)  # anticlockwise from (800, 0): heading north at the line
    transport = SyntheticOpenF1(*synthetic_session(shape))

    geometry = build(transport, tmp_path)

    assert geometry.heading_deg == pytest.approx(90.0, abs=1.0)
    assert len(geometry.curvature) == len(geometry.centreline.xy)
    assert geometry.curvature.mean() == pytest.approx(2 * np.pi / geometry.centreline.length, rel=0.01)


def test_corners_are_projected_onto_the_centreline_with_their_side_and_ordered_by_distance(tmp_path):
    shape = Shape(kidney)
    left, right = bends(shape)
    lateral = 3.0  # the outline service's own line is a few metres off the session's
    left_xy = shape.at(left)[0, :2] + lateral * shape.normal(left)[0]
    right_xy = shape.at(right)[0, :2] - lateral * shape.normal(right)[0]
    first, second = sorted([(left, left_xy, 135.0, "left"), (right, right_xy, -40.0, "right")], key=lambda c: c[0])
    payload = multiviewer_payload([(2, tuple(second[1]), second[2], {"letter": "a"}),  # listed out of order
                                   (1, tuple(first[1]), first[2], {})])
    transport = SyntheticOpenF1(*synthetic_session(shape), circuit=payload)

    geometry = build(transport, tmp_path)

    assert geometry.corners_source == "multiviewer" and geometry.rotation_deg == 49.0 and geometry.outline_year == 2025
    corners = geometry.corners
    assert [(corner.number, corner.letter) for corner in corners] == [(1, ""), (2, "a")]
    assert corners[0].distance_m < corners[1].distance_m
    assert [corner.side for corner in corners] == [first[3], second[3]]
    assert [corner.angle_deg for corner in corners] == [first[2], second[2]]
    line = geometry.centreline.line
    for corner, expected in zip(corners, (first, second)):
        assert line.nearest(np.array([[corner.x, corner.y]])).distance[0] < 0.01  # on the centreline
        index = int(round(corner.distance_m / geometry.centreline.spacing))
        assert np.hypot(*(geometry.centreline.xy[index] - [corner.x, corner.y])) < 1.0
        assert abs((corner.distance_m - expected[0]) % shape.length) < 10.0 or \
            abs((expected[0] - corner.distance_m) % shape.length) < 10.0
        assert corner.z == 0.0  # the kidney is flat


def test_a_multiviewer_outage_leaves_the_rest_of_the_track_intact(tmp_path):
    shape = Shape(hilly_oval)
    transport = SyntheticOpenF1(*synthetic_session(shape), circuit=503)

    geometry = build(transport, tmp_path)

    assert geometry.corners == () and geometry.rotation_deg == 0.0 and geometry.corners_source == "none"
    assert geometry.outline_year is None
    assert geometry.centreline.length == pytest.approx(shape.length, rel=0.002)
    assert geometry.elevation_source == "position_data" and geometry.heading_deg == pytest.approx(90.0, abs=1.0)
    assert sum(call.startswith(track.MULTIVIEWER_URL) for call in transport.calls) == 1 + track.MULTIVIEWER_RETRIES


@pytest.mark.parametrize("payload", [
    {"corners": []},
    {"corners": [{"number": 1, "angle": 10.0}]},  # no position
    ["not", "a", "circuit"],
    {"rotation": 90.0},
])
def test_a_multiviewer_answer_without_usable_corners_counts_as_none(tmp_path, payload):
    shape = Shape(oval)
    transport = SyntheticOpenF1(*synthetic_session(shape), circuit=payload)

    geometry = build(transport, tmp_path)

    assert geometry.corners == () and geometry.rotation_deg == 0.0 and geometry.corners_source == "none"


def test_corners_far_from_the_centreline_belong_to_another_layout_and_are_dropped(tmp_path):
    shape = Shape(oval)
    on_track = shape.at(1000.0)[0, :2]
    payload = multiviewer_payload([(1, tuple(on_track), 0.0, {}), (2, (0.0, 0.0), 0.0, {})])  # the infield
    transport = SyntheticOpenF1(*synthetic_session(shape), circuit=payload)

    geometry = build(transport, tmp_path)

    assert [corner.number for corner in geometry.corners] == [1]
    assert geometry.corners_source == "multiviewer"


def test_multiviewer_is_asked_for_the_session_year_with_the_generic_user_agent(tmp_path):
    corner = (1, (5.0, 6.0), 12.5, {})  # metres here; the payload carries decimetres
    transport = SyntheticOpenF1([], [], circuit=multiviewer_payload([corner], year=2023))
    headers = []

    def recording(url, sent, timeout):
        headers.append(dict(sent))
        return transport(url, sent, timeout)

    circuit = track.fetch_circuit(46, 2025, offline_client(recording, tmp_path, base_url=track.MULTIVIEWER_URL))

    assert transport.calls == ["https://api.multiviewer.app/api/v1/circuits/46/2025"]
    assert headers[0]["User-Agent"] == openf1.USER_AGENT and set(headers[0]) == {"User-Agent", "Accept"}
    assert circuit.year == 2023  # MultiViewer may answer with an older outline; its corners are still used
    assert circuit.corners == ({"number": 1, "letter": "", "x": 5.0, "y": 6.0, "angle_deg": 12.5},)
    assert circuit.rotation_deg == 49.0


# 3.5 Route, cache and honesty -------------------------------------------------------------------------------------


@pytest.fixture
def api(monkeypatch, tmp_path):
    """The app's track route served offline: ``api(transport)`` installs the shared OpenF1 and MultiViewer clients
    on that transport and returns a test client. ``api.clock`` drives the track cache's clock and ``api.restart()``
    forgets everything kept in memory, as a server restart would."""
    from fastapi.testclient import TestClient

    from app.main import app

    clock = {"now": 1000.0}
    monkeypatch.setattr(track, "CACHE_DIR", tmp_path / "track")
    monkeypatch.setattr(track, "_memory", {})
    monkeypatch.setattr(track, "_clock", lambda: clock["now"])

    def install(transport, today=TODAY):
        monkeypatch.setattr(openf1, "_default", offline_client(transport, tmp_path, today=today))
        monkeypatch.setattr(track, "_multiviewer", offline_multiviewer(transport, tmp_path))
        return TestClient(app)

    def restart():
        track._memory.clear()

    install.clock, install.restart, install.cache_dir = clock, restart, tmp_path / "track"
    return install


TRACK_URL = "/api/sessions/2025/Japanese Grand Prix/track"
CACHE_FILE = Path("2025") / "japanese-grand-prix" / "Q" / f"v{track.SCHEMA_VERSION}.json"


def kidney_session(circuit="corners", **kwargs):
    shape = Shape(kidney)
    left, right = bends(shape)
    if circuit == "corners":  # numbered in lap order
        in_order = sorted([(left, 120.0), (right, -60.0)])
        circuit = multiviewer_payload([(number, tuple(shape.at(s)[0, :2]), angle, {})
                                       for number, (s, angle) in enumerate(in_order, start=1)], year=2023)
    laps, location = synthetic_session(shape, **kwargs)
    return shape, SyntheticOpenF1(laps, location, circuit=circuit)


def refuse_everything(url, headers, timeout):
    raise AssertionError(f"no upstream request expected, got {url}")


def test_track_route_returns_the_geometry_with_its_provenance(api):
    shape, transport = kidney_session()

    response = api(transport).get(TRACK_URL, params={"session": "Q"})

    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"year", "event", "session", "circuit_name", "coordinate_system", "centreline", "length_m",
                         "width_m", "width_source", "corners", "start_finish", "rotation_deg", "elevation_source",
                         "corners_source", "source_laps", "provider", "data_source"}
    assert (body["year"], body["event"], body["session"], body["circuit_name"]) == (
        2025, "Japanese Grand Prix", "Qualifying", "Suzuka")
    assert body["coordinate_system"]["units"] == "m" and body["coordinate_system"]["up"] == "z"
    assert "timing feed" in body["coordinate_system"]["note"]
    points = body["centreline"]
    assert set(points[0]) == {"x", "y", "z", "distance_m", "curvature"}
    xy = np.array([[point["x"], point["y"]] for point in points])
    assert np.hypot(*np.diff(np.vstack([xy, xy[:1]]), axis=0).T).max() <= 2.0  # closed, at most 2 m apart
    assert points[0]["distance_m"] == 0 and all(a["distance_m"] < b["distance_m"] for a, b in zip(points, points[1:]))
    assert body["length_m"] == pytest.approx(shape.length, rel=0.002)
    assert body["width_m"] == 12.0 and body["width_source"] == "nominal"
    assert body["start_finish"] == pytest.approx({**{key: points[0][key] for key in ("x", "y", "z")},
                                                  "heading_deg": body["start_finish"]["heading_deg"]})
    assert body["corners_source"] == "multiviewer" and body["rotation_deg"] == 49.0
    assert [corner["number"] for corner in body["corners"]] == sorted(corner["number"] for corner in body["corners"])
    left, right = bends(shape)
    assert [corner["side"] for corner in body["corners"]] == (["left", "right"] if left < right else ["right", "left"])
    assert body["elevation_source"] == "none"  # the kidney is flat
    assert [(lap["driver_number"], lap["lap_number"]) for lap in body["source_laps"]] == [(1, 2), (4, 2), (81, 2)]
    assert body["provider"] == "OpenF1"
    text = body["data_source"]
    assert text.startswith("OpenF1 (api.openf1.org): unofficial public F1 timing data.")
    for phrase in ("reconstructed", "approximate, not surveyed", "reference line", "not a racing line",
                   "12 m width is nominal", "MultiViewer (api.multiviewer.app) (from its 2023 outline)", "flat"):
        assert phrase in text
    assert "kerb" not in json.dumps(body["corners"]) and "kerbs" not in body  # no kerbs, run-off or scenery


def test_track_route_passes_the_alignment_and_length_checks(api):
    shape = Shape(hilly_oval)
    runs = [drive(shape, driver, pace=pace, seed=seed, offset_s=offset)
            for driver, pace, seed, offset in ((1, 1.02, 1, 0.0), (4, 1.01, 2, 7.0), (81, 1.0, 3, 13.0))]
    transport = SyntheticOpenF1([row for run in runs for row in run[1]], [row for run in runs for row in run[0]])

    body = api(transport).get(TRACK_URL, params={"session": "Qualifying"}).json()

    centreline = tg.ClosedLine(np.array([[point["x"], point["y"]] for point in body["centreline"]]))
    fastest = samples(runs[0][0], lap_of(runs[0][1], 2))
    assert tg.share_within(centreline, fastest.xyz[fastest.in_lap, :2], 1.0) >= 0.95
    car = runs[0][2]
    travelled = tg.speed_integrated_distance([openf1.parse_time(row["date"]).timestamp() for row in car],
                                             [row["speed"] for row in car], fastest.t_start, fastest.t_end)
    assert body["length_m"] == pytest.approx(travelled, rel=0.02)
    assert body["elevation_source"] == "position_data"
    heights = np.array([point["z"] for point in body["centreline"]])
    assert heights.min() == 0 and heights.max() == pytest.approx(30.0, abs=0.3)


def test_track_route_answers_404_when_no_clean_lap_has_positions(api):
    shape = Shape(oval)
    laps, _ = synthetic_session(shape)

    response = api(SyntheticOpenF1(laps, [])).get(TRACK_URL, params={"session": "Q"})

    assert response.status_code == 404
    assert "has no position data to build the track from" in response.json()["detail"]


@pytest.mark.parametrize("path, session, code, text", [
    ("/api/sessions/2022/Japanese Grand Prix/track", "Q", 422, "2023 onwards"),
    (TRACK_URL, "Practice 1", 422, "Practice sessions are not supported yet"),
    ("/api/sessions/2025/Atlantis Grand Prix/track", "Q", 404, "No OpenF1 meeting"),
])
def test_track_route_maps_selection_errors(api, path, session, code, text):
    _, transport = kidney_session()

    response = api(transport).get(path, params={"session": session})

    assert response.status_code == code and text in response.json()["detail"]


def test_track_route_answers_503_naming_openf1_when_it_fails(api):
    _, transport = kidney_session()
    transport.failing = {"laps"}

    response = api(transport).get(TRACK_URL, params={"session": "Q"})

    assert response.status_code == 503
    assert "OpenF1" in response.json()["detail"] and "502" in response.json()["detail"]


def test_a_finished_track_with_corners_is_served_from_disk_after_a_restart_without_upstream_requests(api):
    _, transport = kidney_session()
    first = api(transport).get(TRACK_URL, params={"session": "Q"})
    assert (api.cache_dir / CACHE_FILE).exists()

    api.restart()
    client = api(refuse_everything)
    again = client.get(TRACK_URL, params={"session": "Q"})
    alias = client.get(TRACK_URL, params={"session": "Qualifying"})

    assert again.status_code == 200 and again.json() == first.json()
    assert alias.json() == first.json()  # Q and Qualifying are the same session, and share one file


def test_a_track_built_during_a_multiviewer_outage_stays_in_memory_and_gains_corners_on_a_rebuild(api):
    _, transport = kidney_session(circuit=503)
    client = api(transport)

    outage = client.get(TRACK_URL, params={"session": "Q"}).json()

    assert outage["corners"] == [] and outage["rotation_deg"] == 0.0 and outage["corners_source"] == "none"
    assert "no corners or map rotation because the circuit outline service" in outage["data_source"]
    assert outage["centreline"] and outage["start_finish"]
    assert not (api.cache_dir / CACHE_FILE).exists()  # never written to disk

    transport.circuit = kidney_session()[1].circuit  # MultiViewer is back
    calls = len(transport.calls)
    api.clock["now"] += 300  # within ten minutes: still the cornerless track, without asking anyone
    assert client.get(TRACK_URL, params={"session": "Q"}).json() == outage
    assert len(transport.calls) == calls

    api.clock["now"] += 301  # more than ten minutes after it was built
    rebuilt = client.get(TRACK_URL, params={"session": "Q"}).json()

    assert rebuilt["corners_source"] == "multiviewer" and len(rebuilt["corners"]) == 2
    assert rebuilt["rotation_deg"] == 49.0
    assert transport.calls[calls:] == ["https://api.multiviewer.app/api/v1/circuits/46/2025"]  # OpenF1 is cached
    assert (api.cache_dir / CACHE_FILE).exists()


def test_a_track_of_a_session_that_is_not_final_is_not_written_to_disk(api):
    _, transport = kidney_session()
    client = api(transport, today=datetime(2025, 4, 5, 8, 0, tzinfo=timezone.utc))  # an hour after it ended

    body = client.get(TRACK_URL, params={"session": "Q"}).json()

    assert body["corners_source"] == "multiviewer"
    assert not (api.cache_dir / CACHE_FILE).exists()
    assert not list((api.cache_dir.parent / "openf1").rglob("*.json"))  # OpenF1 keeps it in memory too


def test_a_corrupt_track_file_is_ignored_and_replaced(api):
    _, transport = kidney_session()
    path = api.cache_dir / CACHE_FILE
    path.parent.mkdir(parents=True)
    path.write_text('{"schema": 1, "key": [2025, "japanese-grand-prix", "Q"], "track": {"centrel')

    response = api(transport).get(TRACK_URL, params={"session": "Q"})

    assert response.status_code == 200 and response.json()["corners_source"] == "multiviewer"
    assert json.loads(path.read_text())["track"]["length_m"] == response.json()["length_m"]


def test_suzuka_2025_qualifying_end_to_end_from_recorded_data(api):
    """Real OpenF1 and MultiViewer responses (trimmed): the 1 m and 2 % checks, the crossover bridge, corners."""
    recorded = json.loads((FIXTURES / "track" / "suzuka_2025_q.json").read_text())
    transport = SyntheticOpenF1(recorded["laps"], recorded["location"], circuit=recorded["multiviewer"])

    response = api(transport).get(TRACK_URL, params={"session": "Q"})

    assert response.status_code == 200
    body = response.json()
    assert [(lap["driver_number"], lap["lap_number"]) for lap in body["source_laps"]] == [(1, 16), (4, 14), (81, 17)]
    centreline = tg.ClosedLine(np.array([[point["x"], point["y"]] for point in body["centreline"]]))
    fastest = samples(recorded["location"], track.SourceLap(1, 16, 86.983, openf1.parse_time("2025-04-05T07:07:05.543+00:00")))
    assert tg.share_within(centreline, fastest.xyz[fastest.in_lap, :2], 1.0) >= 0.95
    car = [row for row in recorded["car_data"]]
    travelled = tg.speed_integrated_distance([openf1.parse_time(row["date"]).timestamp() for row in car],
                                             [row["speed"] for row in car], fastest.t_start, fastest.t_end)
    assert body["length_m"] == pytest.approx(travelled, rel=0.02)
    # Elevation: 40 m of it, no gradient above 20 %, and no dip where one sample per lap reports the road below
    # the bridge (the lower road crosses under it at about (-590, -161)).
    heights = np.array([point["z"] for point in body["centreline"]])
    assert body["elevation_source"] == "position_data" and heights.min() == 0
    assert heights.max() == pytest.approx(40.0, abs=1.5)
    spacing = body["centreline"][1]["distance_m"]
    assert (np.abs(np.diff(np.append(heights, heights[0]))) / spacing).max() <= 0.2 + 1e-6
    bridge = int(np.argmin(np.hypot(*(centreline.points - [-590.1, -161.3]).T)))
    around = heights[np.arange(bridge - 60, bridge + 61) % len(heights)]
    assert around.max() - around.min() < 0.5
    # Corners: all 18, in number order along the lap, T1 a right-hander.
    corners = body["corners"]
    assert body["corners_source"] == "multiviewer" and body["rotation_deg"] == 49
    assert [corner["number"] for corner in corners] == list(range(1, 19))
    assert corners[0]["side"] == "right"


def test_concurrent_requests_for_the_same_track_share_one_build(api, monkeypatch):
    import threading
    import time

    _, transport = kidney_session()
    api(transport)
    real_build = track.build_geometry
    builds = []

    def slow_build(*args, **kwargs):
        builds.append(1)
        time.sleep(0.2)  # long enough for every other request to arrive while this one builds
        return real_build(*args, **kwargs)

    monkeypatch.setattr(track, "build_geometry", slow_build)
    results = []

    def request():
        results.append(track.session_track(2025, "Japanese Grand Prix", "Q", SESSION))

    threads = [threading.Thread(target=request) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert len(builds) == 1 and len(results) == 4
    assert all(result == results[0] for result in results)
