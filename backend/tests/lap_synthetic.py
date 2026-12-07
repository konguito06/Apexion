"""Synthetic tracks, laps and OpenF1 rows for the lap trace tests. Pure numpy; nothing touches the network."""
from datetime import datetime, timedelta, timezone

import numpy as np
from test_track import Shape, drive, figure_eight, oval  # noqa: F401  (re-exported for the trace tests)

from app import lap_samples
from app.track_geometry import LapSamples

BASE_TIME = datetime(2025, 4, 5, 6, 0, tzinfo=timezone.utc)  # test_track's synthetic sessions start here


def track_payload(shape, corners=(), datum=0.0):
    """What ``/track`` serves for ``shape``: points 1 m apart from arc position 0, heights minus ``datum``."""
    count = int(round(shape.length))
    s = np.arange(count) * (shape.length / count)
    xyz = shape.at(s)
    return {"centreline": [{"x": float(x), "y": float(y), "z": float(z) - datum, "distance_m": float(d),
                            "curvature": 0.0} for (x, y, z), d in zip(xyz, s)],
            "length_m": shape.length, "width_m": 12.0,
            "corners": [{"number": number, "distance_m": float(at)} for number, at in corners]}


def track_line(shape, corners=(), datum=0.0):
    return lap_samples.TrackLine.from_payload(track_payload(shape, corners, datum))


def lap_on(shape, s_of_t, duration, padding=2.0, step=0.25, z_offset=0.0, lateral=None):
    """``LapSamples`` for a car at arc position ``s_of_t(t)``, the lap running from t = 0 to ``duration``, sampled
    every ``step`` seconds from ``-padding`` to ``duration + padding``. ``lateral(t)`` adds a sideways offset."""
    t = np.arange(-padding, duration + padding + 1e-9, step)
    s = np.array([s_of_t(moment) for moment in t])
    xyz = shape.at(s)
    if lateral is not None:
        xyz[:, :2] += shape.normal(s) * np.array([lateral(moment) for moment in t])[:, None]
    xyz[:, 2] += z_offset
    return LapSamples(t=t, xyz=xyz, t_start=0.0, t_end=float(duration))


def iso(seconds, base=BASE_TIME):
    return (base + timedelta(seconds=float(seconds))).isoformat()


def car_rows(times, speeds, driver, drs=0, base=BASE_TIME):
    """``/car_data`` rows that follow a speed trace: braking (100, the first sample 104) while it falls fast, full
    throttle while it rises, part throttle otherwise."""
    rows = []
    speeds = np.asarray(speeds, dtype=float)
    change = np.gradient(speeds, np.asarray(times, dtype=float))
    for index, (moment, speed) in enumerate(zip(times, speeds)):
        braking = change[index] < -15.0
        first = braking and (index == 0 or change[index - 1] >= -15.0)
        rows.append({"date": iso(moment, base), "driver_number": driver, "speed": int(round(speed)),
                     "n_gear": int(min(8, max(1, speed // 40))), "throttle": 0 if braking else (100 if change[index] > 0 else 40),
                     "brake": 104 if first else (100 if braking else 0), "rpm": int(6000 + speed * 30), "drs": drs})
    return rows


def synthetic_session(shape, drivers=((1, 1.02, 1, 0.0), (4, 1.01, 2, 7.0), (81, 1.0, 3, 13.0)), drs=0, **kwargs):
    """OpenF1 rows for a session on ``shape``: each driver's continuous run of four laps (lap 1 is the pit-out lap),
    with ``/location``, ``/laps``, ``/car_data``, ``/drivers``, an empty ``/race_control`` and ``/pit``."""
    rows = {"location": [], "laps": [], "car_data": [], "drivers": [], "race_control": [], "pit": []}
    codes = {1: "VER", 4: "NOR", 81: "PIA", 16: "LEC"}
    for driver, pace, seed, offset in drivers:
        location, laps, car = drive(shape, driver, pace=pace, seed=seed, offset_s=offset, **kwargs)
        rows["location"] += location
        rows["laps"] += laps
        times = [(datetime.fromisoformat(row["date"]) - BASE_TIME).total_seconds() for row in car]
        rows["car_data"] += car_rows(times, [row["speed"] for row in car], driver, drs=drs)
        rows["drivers"].append({"driver_number": driver, "name_acronym": codes.get(driver, str(driver)),
                                "first_name": "Test", "last_name": codes.get(driver, str(driver)).title(),
                                "team_name": "Team", "team_colour": "3671C6"})
    return rows
