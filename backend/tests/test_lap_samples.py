"""Lap trace samples: glitch filter, pit lane, distance by windowed projection, car samples and notes. No network."""
from datetime import datetime, timezone

import numpy as np
import pytest
from lap_synthetic import Shape, figure_eight, lap_on, oval, synthetic_session, track_line
from openf1_fake import FakeOpenF1, offline_client, offline_multiviewer

from app import lap_samples as ls
from app import driving_events, lap_traces, openf1, track
from app.track_geometry import LapSamples

SPEED = 80.0  # m/s, 288 km/h


def flying(shape, **kwargs):
    duration = shape.length / SPEED
    return lap_on(shape, lambda t: SPEED * t, duration, **kwargs), duration


def remove(samples, mask):
    keep = ~mask
    return LapSamples(t=samples.t[keep], xyz=samples.xyz[keep], t_start=samples.t_start, t_end=samples.t_end)


def with_sample(samples, index, xyz):
    moved = samples.xyz.copy()
    moved[index] = xyz
    return LapSamples(t=samples.t, xyz=moved, t_start=samples.t_start, t_end=samples.t_end)


# Distance -----------------------------------------------------------------------------------------------------


def test_a_flying_lap_runs_from_about_zero_to_the_length_negative_before_the_line_and_never_decreasing():
    shape = Shape(oval)
    samples, duration = flying(shape)

    result = ls.process_positions(samples, track_line(shape))

    assert len(result.t) == len(samples.t) and result.dropped == 0  # every source sample, none added
    assert result.distance[0] == pytest.approx(-2 * SPEED, abs=0.5)  # 2 s before the line
    assert np.interp(0.0, result.t, result.distance) == pytest.approx(0.0, abs=0.5)
    assert np.interp(duration, result.t, result.distance) == pytest.approx(shape.length, abs=1.0)
    assert result.distance[-1] > shape.length  # beyond the length after the line
    assert np.all(np.diff(result.distance) >= 0)
    assert result.distance == pytest.approx(SPEED * samples.t, abs=0.5)
    assert not result.pit_lane.any()


def test_a_standing_start_from_behind_the_line_has_negative_distances():
    shape = Shape(oval)
    grid = -120.0  # the car's grid slot, 120 m behind the line

    def s_of_t(t):
        moving = max(t - 0.5, 0.0)
        return grid + min(0.5 * 12.0 * moving ** 2, 12.0 * 8 * moving - 384.0) if moving > 8 else grid + 6.0 * moving ** 2

    samples = lap_on(shape, s_of_t, 60.0)

    result = ls.process_positions(samples, track_line(shape))

    assert result.distance[:10] == pytest.approx(grid, abs=0.5)  # waiting on the grid, then the start
    assert np.all(result.distance[:20] < 0)
    assert np.all(np.diff(result.distance) >= 0)


def test_a_track_that_crosses_itself_keeps_each_sample_on_the_branch_being_driven():
    shape = Shape(figure_eight)
    samples, _ = flying(shape)
    # Put one sample exactly on the crossing (the origin), on the second pass, half a lap in.
    half = int(np.argmin(np.abs(SPEED * samples.t - shape.length / 2)))
    samples = with_sample(samples, half, [0.0, 0.0, samples.xyz[half, 2]])

    result = ls.process_positions(samples, track_line(shape))

    truth = SPEED * samples.t
    truth[half] = shape.length / 2
    assert result.distance == pytest.approx(truth, abs=6.0)  # no jump of hundreds of metres to the other branch
    assert np.all(np.diff(result.distance) >= 0)


def test_a_sample_stepping_back_keeps_the_previous_distance_and_is_not_dropped():
    shape = Shape(oval)
    samples = lap_on(shape, lambda t: 10.0 * t, 60.0)  # slowly, as in the pit lane or a hairpin
    index = 100
    samples = with_sample(samples, index, shape.at(10.0 * samples.t[index - 1] - 2.0)[0])  # 2 m behind the last

    result = ls.process_positions(samples, track_line(shape))

    assert result.dropped == 0 and len(result.t) == len(samples.t)
    assert result.distance[index] == result.distance[index - 1]
    assert np.all(np.diff(result.distance) >= 0)


def test_a_sample_far_behind_at_speed_is_dropped_without_its_good_neighbours():
    shape = Shape(oval)
    samples, _ = flying(shape)
    index = 100  # 70 m behind where it should be: 50 m backwards, then 90 m forward in 0.25 s
    samples = with_sample(samples, index, shape.at(SPEED * samples.t[index] - 70.0)[0])

    result = ls.process_positions(samples, track_line(shape))

    assert result.dropped_fast == 1 and samples.t[index] not in result.t


def test_jittered_timestamps_within_their_precision_are_not_glitches():
    shape = Shape(oval)
    samples, _ = flying(shape)
    t = samples.t.copy()
    t[1::4] += 0.11  # some samples stamped late: 20 m steps that look 0.14 s or 0.36 s apart, as in the feed
    jittered = LapSamples(t=t, xyz=samples.xyz, t_start=samples.t_start, t_end=samples.t_end)

    result = ls.process_positions(jittered, track_line(shape))

    assert result.dropped == 0 and len(result.t) == len(t)
    assert np.all(np.diff(result.distance) >= 0)


# Glitches, dropouts and the pit lane ----------------------------------------------------------------------------


def test_a_dropout_stays_a_gap():
    shape = Shape(oval)
    samples, _ = flying(shape)
    samples = remove(samples, (samples.t > 20.0) & (samples.t < 23.5))

    result = ls.process_positions(samples, track_line(shape))

    assert not ((result.t > 20.0) & (result.t < 23.5)).any()  # nothing filled in
    assert result.distance == pytest.approx(SPEED * result.t, abs=0.5)  # and the distance picks up after it
    notes = ls.notes(result, [])
    assert "Position samples have 1 gap longer than 1 s (longest 3.50 s); gaps are not filled." in notes


def test_a_sample_200_m_off_the_track_is_dropped_and_counted_in_the_notes():
    shape = Shape(oval)
    samples, _ = flying(shape)
    index = 120
    samples = with_sample(samples, index, samples.xyz[index] + [*(200.0 * shape.normal(SPEED * samples.t[index])[0]), 0])

    result = ls.process_positions(samples, track_line(shape))

    assert len(result.t) == len(samples.t) - 1 and samples.t[index] not in result.t
    assert (result.dropped_far, result.dropped_fast) == (1, 0)
    assert ("1 position sample was dropped as a glitch (1 more than 36 m from the track centreline)."
            in ls.notes(result, []))


def test_a_sample_implying_more_than_400_kph_is_dropped():
    shape = Shape(oval)
    samples, _ = flying(shape)
    index = 80  # 40 m further along than it should be: 60 m in 0.25 s
    samples = with_sample(samples, index, shape.at(SPEED * samples.t[index] + 40.0)[0])

    result = ls.process_positions(samples, track_line(shape))

    assert (result.dropped_far, result.dropped_fast) == (0, 1)
    assert samples.t[index] not in result.t
    assert "1 position sample was dropped as a glitch (1 implying more than 400 km/h)." in ls.notes(result, [])


def test_a_glitch_on_the_first_sample_does_not_take_good_samples_with_it():
    shape = Shape(oval)
    samples, _ = flying(shape)
    samples = with_sample(samples, 0, shape.at(SPEED * samples.t[0] + 150.0)[0])

    result = ls.process_positions(samples, track_line(shape))

    assert result.dropped == 1 and result.t[0] == samples.t[1]


def test_speed_filter_keeps_nearly_simultaneous_samples_and_drops_only_the_jump():
    t = np.array([0.0, 0.001, 0.25, 0.5, 0.75])
    xy = np.array([[0.0, 0.0], [0.05, 0.0], [20.0, 0.0], [500.0, 0.0], [60.0, 0.0]])

    assert ls.plausible_speed(t, xy).tolist() == [True, True, True, False, True]


def pit_in_lap(shape, pit_lane_m=100.0):
    """A lap whose last 15 s leave the track for a pit lane ``pit_lane_m`` to its left, at 20 m/s."""
    duration = shape.length / SPEED
    entry_t = duration - 15.0

    def s_of_t(t):
        return SPEED * t if t < entry_t else SPEED * entry_t + 20.0 * (t - entry_t)

    def lateral(t):
        return 0.0 if t < entry_t else min(pit_lane_m, 25.0 * (t - entry_t))

    return lap_on(shape, s_of_t, duration, lateral=lateral)


def pit_out_lap(shape):
    """A lap that starts in a pit lane 3.5 to 5 m beside the track, as Monaco's beside the start straight, at
    20 m/s for its first 10 s (window start included), then merges onto the track and speeds up."""
    duration = (shape.length - 200.0) / SPEED + 10.0

    def s_of_t(t):
        return 20.0 * t if t < 10.0 else 200.0 + SPEED * (t - 10.0)

    def lateral(t):
        if t < 10.0:
            return 4.25 + 0.75 * np.sin(t)  # between 3.5 and 5 m
        return max(0.0, 4.25 + 0.75 * np.sin(10.0) - 8.0 * (t - 10.0))  # off the lane within about 0.5 s

    return lap_on(shape, s_of_t, duration, lateral=lateral)


def offsets(shape, samples):
    return track_line(shape).line.nearest(samples.xyz[:, :2]).distance


def last_run(mask):
    """The trailing run of ``True`` in ``mask``, as a mask."""
    run = np.zeros_like(mask)
    index = len(mask) - 1
    while index >= 0 and mask[index]:
        run[index] = True
        index -= 1
    return run


def test_a_pit_in_lap_keeps_its_pit_lane_samples_flagged_with_a_distance_that_never_decreases():
    shape = Shape(oval)
    samples = pit_in_lap(shape)

    result = ls.process_positions(samples, track_line(shape), pit_in=True)

    assert len(result.t) == len(samples.t) and result.dropped == 0  # 100 m off, but in the pit lane: kept
    off_line = offsets(shape, samples) > 2.5
    assert off_line.sum() > 10 and result.pit_lane.tolist() == last_run(off_line).tolist()
    assert np.all(np.diff(result.distance) >= 0)
    assert result.distance[-1] > result.distance[np.flatnonzero(off_line)[0]]
    assert (f"{off_line.sum()} position samples are in the pit lane, on the timing feed's separate pit-lane line: the "
            "run of samples more than 2.5 m from the track centreline that starts the window of a pit-out lap or "
            "ends the window of a pit-in lap or of the driver's last lap, or any such run on a pit lap lasting more "
            "than 10 s. They are flagged pit_lane, with distance still measured along the track centreline."
            in ls.notes(result, []))


def test_a_pit_in_lap_entering_a_pit_lane_15_m_off_flags_it_to_the_end_of_the_window():
    shape = Shape(oval)
    samples = pit_in_lap(shape, pit_lane_m=15.0)  # Las Vegas 2026: the pit lane runs 11 to 26 m from the line

    result = ls.process_positions(samples, track_line(shape), pit_in=True)

    offset = offsets(shape, samples)
    assert offset.max() == pytest.approx(15.0, abs=0.1) and (offset > 14.9).sum() > 40
    assert len(result.t) == len(samples.t) and result.dropped == 0
    assert result.pit_lane.tolist() == (offset > 2.5).tolist() and result.pit_lane[-1]
    assert np.all(np.diff(result.distance) >= 0)


def test_a_pit_out_lap_starting_in_a_pit_lane_3_5_to_5_m_off_flags_it_from_the_window_start():
    shape = Shape(oval)
    samples = pit_out_lap(shape)

    result = ls.process_positions(samples, track_line(shape), pit_out=True)

    offset = offsets(shape, samples)
    in_lane = samples.t < 10.0
    assert offset[in_lane].min() > 3.4 and offset[in_lane].max() < 5.1  # the whole lane is within half a width
    assert len(result.t) == len(samples.t) and result.dropped == 0
    assert result.pit_lane.tolist() == (offset > 2.5).tolist()
    assert result.pit_lane[in_lane].all() and not result.pit_lane[samples.t > 11.0].any()
    assert np.all(np.diff(result.distance) >= 0)


def test_the_same_lap_without_a_pit_label_flags_nothing():
    shape = Shape(oval)

    result = ls.process_positions(pit_out_lap(shape), track_line(shape))

    assert not result.pit_lane.any() and result.dropped == 0


def test_on_a_pit_in_lap_the_same_lane_at_the_window_start_is_flagged_only_by_its_length():
    shape = Shape(oval)
    samples = pit_out_lap(shape)  # 12 s in the lane from the window start, then on the track to the end

    result = ls.process_positions(samples, track_line(shape), pit_in=True)

    assert result.pit_lane.tolist() == (offsets(shape, samples) > 2.5).tolist() and not result.pit_lane[-1]


def test_a_sample_snapped_back_onto_the_line_inside_the_pit_lane_does_not_split_it():
    shape = Shape(oval)
    samples = pit_in_lap(shape, pit_lane_m=15.0)
    offset = offsets(shape, samples)
    dip = len(offset) - 20  # well inside the pit lane
    assert offset[dip - 1] > 14.9 and offset[dip + 1] > 14.9
    entry_t = shape.length / SPEED - 15.0
    on_line = shape.at(SPEED * entry_t + 20.0 * (samples.t[dip] - entry_t))[0]  # where the car is, on the track line
    samples = with_sample(samples, dip, on_line)
    assert offsets(shape, samples)[dip] < 0.1

    result = ls.process_positions(samples, track_line(shape), pit_in=True)

    flagged = np.flatnonzero(result.pit_lane)
    assert result.pit_lane[dip] and len(flagged) == flagged[-1] - flagged[0] + 1  # one run, the dip included
    assert flagged[-1] == len(result.t) - 1


def test_off_line_runs_survive_dips_of_up_to_two_samples():
    on, off = 0.1, 10.0

    assert ls.off_line_runs([on, off, off, on, off, on, on, off, on, on, on, off, on]) == [(1, 7), (11, 11)]
    assert ls.off_line_runs([on, on]) == [] and ls.off_line_runs([2.5, 2.6]) == [(1, 1)]


def off_line_between(shape, samples, start, end, metres):
    """``samples`` moved ``metres`` to the left of the line between ``start`` and ``end`` seconds."""
    episode = (samples.t > start) & (samples.t < end)
    moved = samples.xyz.copy()
    moved[episode, :2] += metres * shape.normal(SPEED * samples.t[episode])
    return LapSamples(t=samples.t, xyz=moved, t_start=samples.t_start, t_end=samples.t_end), episode


def test_an_off_line_episode_in_the_middle_of_a_pit_lap_is_not_flagged():
    shape = Shape(oval)
    # a second 8 m off the line, on the track (Monaco 2024)
    samples, episode = off_line_between(shape, pit_in_lap(shape, pit_lane_m=15.0), 10.0, 11.0, 8.0)

    result = ls.process_positions(samples, track_line(shape), pit_in=True)

    assert len(result.t) == len(samples.t) and result.dropped == 0
    assert not result.pit_lane[episode].any()
    assert result.pit_lane.tolist() == last_run(offsets(shape, samples) > 2.5).tolist() and result.pit_lane.sum() > 40


def test_a_pit_lane_visit_in_the_middle_of_a_pit_lap_is_flagged_by_its_length():
    shape = Shape(oval)
    for lasting, flagged in ((9.0, False), (11.0, True), (30.0, True)):  # samples 8.5 s, 10.5 s, 29.5 s apart
        samples, visit = off_line_between(shape, pit_in_lap(shape, pit_lane_m=15.0), 5.0, 5.0 + lasting, 15.0)

        result = ls.process_positions(samples, track_line(shape), pit_in=True)

        assert result.pit_lane[visit].all() == flagged and result.pit_lane[visit].any() == flagged
        assert result.pit_lane[-1] and not result.pit_lane[samples.t < 5.0].any()
        assert len(result.t) == len(samples.t)


def test_a_drivers_last_lap_ending_in_the_pit_lane_is_flagged_without_a_pit_in_label():
    shape = Shape(oval)
    samples = pit_in_lap(shape, pit_lane_m=15.0)  # a qualifying session's final in-lap, with no next lap

    result = ls.process_positions(samples, track_line(shape), last_lap=True)

    assert result.pit_lane.tolist() == (offsets(shape, samples) > 2.5).tolist() and result.pit_lane[-1]


def test_a_last_lap_ending_on_the_track_flags_nothing_even_after_a_long_off_line_run():
    shape = Shape(oval)
    samples, _ = off_line_between(shape, flying(shape)[0], 5.0, 35.0, 15.0)  # not at the end: not the pit lane

    result = ls.process_positions(samples, track_line(shape), last_lap=True)

    assert not result.pit_lane.any() and result.dropped == 0


def test_a_long_off_line_run_on_a_lap_that_is_not_a_pit_lap_is_not_flagged():
    shape = Shape(oval)
    samples, _ = off_line_between(shape, flying(shape)[0], 5.0, 35.0, 15.0)

    result = ls.process_positions(samples, track_line(shape))

    assert not result.pit_lane.any() and result.dropped == 0


def test_a_sample_200_m_off_in_the_middle_of_a_pit_lap_is_still_a_glitch():
    shape = Shape(oval)
    samples = pit_in_lap(shape, pit_lane_m=15.0)
    index = 120
    samples = with_sample(samples, index, samples.xyz[index] + [*(200.0 * shape.normal(SPEED * samples.t[index])[0]), 0])

    result = ls.process_positions(samples, track_line(shape), pit_in=True)

    assert (result.dropped_far, result.dropped_fast) == (1, 0) and samples.t[index] not in result.t
    assert result.pit_lane[-1]


def test_samples_15_m_off_on_a_lap_that_is_not_a_pit_lap_are_kept_and_not_flagged():
    shape = Shape(oval)
    samples = pit_in_lap(shape, pit_lane_m=15.0)

    result = ls.process_positions(samples, track_line(shape))

    assert len(result.t) == len(samples.t) and result.dropped == 0  # within 36 m: not a glitch
    assert not result.pit_lane.any()
    assert not any("in the pit lane" in note for note in ls.notes(result, []))


def test_the_same_far_samples_on_a_lap_that_is_not_a_pit_lap_are_dropped():
    shape = Shape(oval)
    samples = pit_in_lap(shape)

    result = ls.process_positions(samples, track_line(shape))

    assert result.dropped_far > 10 and not result.pit_lane.any()


# Heights ------------------------------------------------------------------------------------------------------


def test_heights_share_the_tracks_datum():
    shape = Shape(lambda u: figure_eight(u, bridge=8.0))
    samples, _ = flying(shape, z_offset=611.0)  # the source's own datum, about 616 m up like Las Vegas

    result = ls.process_positions(samples, track_line(shape, datum=5.0))  # track's lowest point 0

    assert result.xyz[:, 2] == pytest.approx(shape.at(SPEED * samples.t)[:, 2] - 5.0, abs=0.05)


def test_samples_without_a_height_keep_it_missing():
    shape = Shape(oval)
    samples, _ = flying(shape)
    xyz = samples.xyz.copy()
    xyz[:, 2] = np.nan
    samples = LapSamples(t=samples.t, xyz=xyz, t_start=samples.t_start, t_end=samples.t_end)

    result = ls.process_positions(samples, track_line(shape))

    assert np.isnan(result.xyz[:, 2]).all()
    assert {sample["z"] for sample in lap_traces.position_samples(result, 0.0)} == {None}


# Car samples, channels and notes --------------------------------------------------------------------------------


def car_row(seconds, **values):
    return {"date": f"2025-04-05T06:00:{seconds:06.3f}+00:00", "driver_number": 1, **values}


def test_a_brake_value_of_104_is_on():
    rows = [car_row(1.0, brake=0), car_row(1.25, brake=100), car_row(1.5, brake=104), car_row(1.75, brake=None)]

    assert [sample["brake"] for sample in ls.car_samples(rows, 0.0)] == [0, 1, 1, None]


def test_car_samples_are_renamed_ordered_and_timed_from_the_lap_start_with_missing_values_kept_missing():
    start = datetime(2025, 4, 5, 6, 0, 1, tzinfo=timezone.utc).timestamp()
    rows = [car_row(1.24, speed=312, n_gear=8, throttle=100, brake=0, rpm=11054, drs=12),
            car_row(0.99, speed=310.0, n_gear=8, throttle=99, brake=0, rpm=11000, drs=None),
            car_row(1.48, speed=None, n_gear=None, throttle=None, brake=None, rpm=None)]

    samples = ls.car_samples(rows, start)

    assert samples == [
        {"t_s": -0.01, "speed_kph": 310, "gear": 8, "throttle_pct": 99, "brake": 0, "rpm": 11000, "drs": None},
        {"t_s": 0.24, "speed_kph": 312, "gear": 8, "throttle_pct": 100, "brake": 0, "rpm": 11054, "drs": 12},
        {"t_s": 0.48, "speed_kph": None, "gear": None, "throttle_pct": None, "brake": None, "rpm": None, "drs": None},
    ]


def test_a_channel_with_only_null_values_is_listed_as_not_available():
    samples = ls.car_samples([car_row(1.0, speed=300, n_gear=8, throttle=100, brake=0, rpm=11000, drs=None)], 0.0)

    result = ls.channels(samples)

    assert result == [{"name": "speed_kph", "unit": "km/h", "available": True},
                      {"name": "gear", "unit": "", "available": True},
                      {"name": "throttle_pct", "unit": "%", "available": True},
                      {"name": "brake", "unit": "on/off", "available": True},
                      {"name": "rpm", "unit": "rpm", "available": True},
                      {"name": "drs", "unit": "state", "available": False}]
    shape = Shape(oval)
    positions = ls.process_positions(flying(shape)[0], track_line(shape))
    assert "The source publishes no DRS values for this lap." in ls.notes(positions, result)


def test_notes_always_state_the_fixed_limitations_and_the_dropped_count():
    shape = Shape(oval)
    positions = ls.process_positions(flying(shape)[0], track_line(shape))

    notes = ls.notes(positions, ls.channels([]))

    assert notes[:5] == [
        "Brake is on/off, without pressure.",
        "Positions arrive about four times per second.",
        "Positions are matched by the timing feed to a single reference line, so racing lines and side-by-side "
        "positions are not available.",
        "Along the track, positions are good to about ±0.1 s, which is several metres at speed.",
        "No position samples were dropped as glitches.",
    ]


def test_median_interval_ignores_repeated_times_and_needs_two_samples():
    assert ls.median_interval([0.0, 0.24, 0.24, 0.5, 0.74]) == 0.24
    assert ls.median_interval([1.0]) is None


# The trace, fetched through the client ----------------------------------------------------------------------------

SESSION = openf1.OpenF1Session(
    session_key=10002, meeting_key=1256, year=2025, session_name="Qualifying", session_type="Qualifying",
    meeting_name="Japanese Grand Prix", location="Suzuka", country_name="Japan", circuit_key=46,
    circuit_short_name="Suzuka", date_start=datetime(2025, 4, 5, 6, 0, tzinfo=timezone.utc),
    date_end=datetime(2025, 4, 5, 7, 0, tzinfo=timezone.utc))


@pytest.fixture
def offline_track(monkeypatch, tmp_path):
    monkeypatch.setattr(track, "CACHE_DIR", tmp_path / "track")
    monkeypatch.setattr(track, "_memory", {})


def test_a_trace_costs_two_requests_and_shares_the_track_builds_location_response(offline_track, tmp_path):
    shape = Shape(oval)
    transport = FakeOpenF1(synthetic_session(shape))
    client = offline_client(transport, tmp_path)

    trace = lap_traces.lap_trace(2025, "Japanese Grand Prix", "Q", SESSION, "VER", 2, client,
                                 offline_multiviewer(transport, tmp_path))

    location = [url for url in transport.calls if "/location?" in url]
    assert len(location) == 3  # the track's three laps; VER's lap 2 is one of them, so its trace adds none
    assert sum("/car_data?" in url for url in transport.calls) == 1
    car_url = next(url for url in transport.calls if "/car_data?" in url)
    assert car_url.replace("/car_data?", "/location?") in location  # the same driver and window
    lap = next(row for row in transport.rows["laps"] if row["driver_number"] == 1 and row["lap_number"] == 2)
    position = trace["position"]
    assert position[0]["t_s"] == pytest.approx(-2.0, abs=0.31) and position[-1]["t_s"] == pytest.approx(
        lap["lap_duration"] + 2.0, abs=0.31)
    assert set(position[0]) == {"t_s", "x", "y", "z", "distance_m", "pit_lane"}
    assert np.interp(0.0, [p["t_s"] for p in position], [p["distance_m"] for p in position]) == pytest.approx(
        0.0, abs=3.0)
    assert np.interp(lap["lap_duration"], [p["t_s"] for p in position],
                     [p["distance_m"] for p in position]) == pytest.approx(shape.length, rel=0.003)
    assert max(abs(p["x"]) for p in position) == pytest.approx(800.0, abs=2.0)  # metres, not decimetres
    assert trace["car"][0]["t_s"] < 0 and set(trace["car"][0]) == {"t_s", "speed_kph", "gear", "throttle_pct",
                                                                   "brake", "rpm", "drs"}
    assert {sample["brake"] for sample in trace["car"]} == {0, 1}  # the source's 104 included
    assert (trace["driver"], trace["lap"], trace["lap_time_s"]) == ("VER", 2, lap["lap_duration"])
    assert trace["labels"] == ["fastest", "personal_best"]
    assert 0.16 <= trace["sample_interval_s"]["position"] <= 0.3
    assert all(channel["available"] for channel in trace["channels"])
    assert trace["notes"][4] == "No position samples were dropped as glitches."
    assert "/location and /car_data" in trace["data_source"]
    # Events (4.4): on source car samples, ordered by distance; the track has no corners (MultiViewer answered 404).
    events = trace["events"]
    assert events and [event["distance_m"] for event in events] == sorted(event["distance_m"] for event in events)
    assert {event["t_s"] for event in events} <= {sample["t_s"] for sample in trace["car"]}
    assert {event["corner"] for event in events} == {None} and "no event names a corner" in trace["data_source"]
    assert trace["detection_rules"] == driving_events.DETECTION_RULES
