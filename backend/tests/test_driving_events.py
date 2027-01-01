"""Driving events detected on source car samples, with corner association and stated precision. No network."""
import numpy as np
import pytest

from app import driving_events as de

LENGTH = 5000.0


def kinds(events):
    return [kind for kind, _ in events]


# Detection on the source samples --------------------------------------------------------------------------------

#            0    1    2    3    4    5    6    7    8    9   10   11   12
BRAKE = [0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0]
THROTTLE = [100, 100, 100, 0, 0, 0, 0, 0, 5, 20, 60, 99, 100]
SPEED = [320, 321, 322, 300, 250, 190, 140, 110, 100, 102, 120, 150, 180]


def test_a_braking_zone_gives_brake_on_off_min_speed_throttle_on_and_full_throttle():
    events = de.detect(BRAKE, THROTTLE, SPEED)

    assert events == [("brake_on", 3), ("brake_off", 7), ("min_speed", 8), ("throttle_on", 9), ("full_throttle", 11)]


def test_a_single_sample_brake_blip_is_not_a_brake_on():
    brake = [0, 0, 1, 0, 0, 0]
    throttle = [100, 100, 90, 100, 100, 100]

    assert de.detect(brake, throttle, [300] * 6) == []


def test_two_samples_of_brake_are_enough_for_a_brake_on():
    assert kinds(de.detect([0, 1, 1, 0, 0, 0], [100, 0, 0, 0, 30, 100], [300, 280, 250, 230, 235, 260])) == [
        "brake_on", "brake_off", "min_speed", "throttle_on", "full_throttle"]


def test_a_lift_without_braking_gives_no_events():
    throttle = [100, 100, 60, 30, 0, 30, 70, 100, 100]

    assert de.detect([0] * 9, throttle, [300, 300, 295, 290, 285, 286, 290, 295, 300]) == []


def test_throttle_while_still_braking_is_not_the_throttle_on():
    brake = [0, 1, 1, 1, 1, 0, 0, 0]
    throttle = [100, 104, 0, 16, 9, 30, 70, 100]  # 104 on the first braking sample, a dab of throttle at index 3
    speed = [310, 300, 250, 200, 170, 160, 170, 190]

    assert de.detect(brake, throttle, speed) == [("brake_on", 1), ("min_speed", 4), ("brake_off", 5),
                                                 ("throttle_on", 5), ("full_throttle", 7)]


def test_without_a_throttle_on_before_the_next_braking_there_is_no_min_speed():
    brake = [0, 1, 1, 0, 0, 1, 1, 0, 0, 0]  # a chicane: braking twice with no throttle in between
    throttle = [100, 0, 0, 0, 5, 0, 0, 0, 40, 100]
    speed = [300, 250, 200, 180, 175, 150, 120, 100, 110, 140]

    assert de.detect(brake, throttle, speed) == [
        ("brake_on", 1), ("brake_off", 3), ("brake_on", 5), ("brake_off", 7), ("min_speed", 7),
        ("throttle_on", 8), ("full_throttle", 9)]


def test_full_throttle_can_be_the_throttle_on_sample_itself():
    events = de.detect([0, 1, 1, 0, 0], [100, 0, 0, 0, 100], [300, 250, 200, 190, 200])

    assert events[-2:] == [("throttle_on", 4), ("full_throttle", 4)]


def test_missing_values_never_start_or_complete_an_event():
    brake = [0, None, 1, 1, 0, 0]
    throttle = [100, 0, 0, 0, None, 50]
    assert de.detect(brake, throttle, [300, 290, 250, 200, None, 210]) == []  # no 0 -> 1 change seen


# Placing events on the track ----------------------------------------------------------------------------------


def braking_into_turn_1(corners=((1, 640.0), (2, 1500.0))):
    """Full throttle at 320 km/h, braking from about 480 m, turn 1 at 640 m, then out of it on the throttle."""
    car_t = np.round(np.arange(-2.0, 20.0, 0.24), 3)
    speed = np.interp(car_t, [-2, 5.3, 7.5, 9.0, 14.0, 20], [320, 320, 110, 100, 230, 300])
    brake = ((car_t >= 5.2) & (car_t < 7.6)).astype(int)
    throttle = np.where(car_t < 5.2, 100, np.where(car_t < 8.3, 0, np.clip((car_t - 8.0) * 40, 0, 100)))
    car = [{"t_s": float(t), "speed_kph": float(round(v)), "gear": 8 if v > 250 else 3, "throttle_pct": float(th),
            "brake": int(b)} for t, v, th, b in zip(car_t, speed, throttle, brake)]
    position_t = np.arange(-2.0, 20.0, 0.25)
    distance = np.concatenate([[0.0], np.cumsum(np.diff(position_t) * np.interp(position_t[1:], car_t, speed) / 3.6)])
    distance = distance - np.interp(0.0, position_t, distance)
    xyz = np.column_stack([distance, np.zeros_like(distance), np.full_like(distance, 3.0)])
    return car, position_t, distance, xyz, corners


def test_braking_into_turn_1_names_the_corner_with_the_speed_and_the_events_that_follow():
    car, position_t, distance, xyz, corners = braking_into_turn_1()

    events = de.lap_events(car, position_t, distance, xyz, corners, LENGTH, 0.24)

    assert [event["type"] for event in events] == ["brake_on", "brake_off", "min_speed", "throttle_on",
                                                   "full_throttle"]
    brake_on = events[0]
    assert brake_on["speed_kph"] >= 300 and brake_on["gear"] == 8
    assert 450 < brake_on["distance_m"] < 640 and brake_on["corner"] == 1
    assert brake_on["t_s"] in [sample["t_s"] for sample in car]  # on a source sample, never interpolated
    assert (brake_on["x"], brake_on["y"], brake_on["z"]) == (brake_on["distance_m"], 0.0, 3.0)
    assert events[2]["corner"] == 1  # min speed near the corner, ahead or behind
    assert [event["distance_m"] for event in events] == sorted(event["distance_m"] for event in events)
    assert set(brake_on) == {"type", "t_s", "distance_m", "x", "y", "z", "speed_kph", "gear", "corner",
                             "uncertainty_m"}


def test_a_track_without_corners_names_no_corner():
    car, position_t, distance, xyz, _ = braking_into_turn_1()

    events = de.lap_events(car, position_t, distance, xyz, (), LENGTH, 0.24)

    assert events and {event["corner"] for event in events} == {None}


def test_every_event_of_a_braking_zone_names_the_corner_of_its_min_speed():
    # Turn 1 is 52 m before the min speed and turn 2 81 m after the throttle_on: looked up on its own, ahead,
    # the throttle_on (and the brake_off and full_throttle) would name turn 2.
    car, position_t, distance, xyz, _ = braking_into_turn_1()
    corners = ((1, 560.0), (2, 700.0))

    events = de.lap_events(car, position_t, distance, xyz, corners, LENGTH, 0.24)

    by_type = {event["type"]: event for event in events}
    assert list(by_type) == ["brake_on", "brake_off", "min_speed", "throttle_on", "full_throttle"]
    assert 560 < by_type["min_speed"]["distance_m"] < 630 < 640 < by_type["full_throttle"]["distance_m"] < 700
    assert de.nearest_corner(by_type["throttle_on"]["distance_m"], corners, LENGTH) == 2
    assert {event["corner"] for event in events} == {1}


def chicane(position_from=0.0):
    """A car at a steady 50 m/s with one car and one position sample a second, so an event at sample i lies at
    50 * i m: a braking zone with no throttle before the next one (brake_on at 100 m, brake_off at 250 m), then a
    full zone (brake_on 350 m, brake_off and min_speed 450 m, throttle_on 500 m, full_throttle 550 m)."""
    brake = [0, 0, 1, 1, 1, 0, 0, 1, 1, 0, 0, 0, 0]
    throttle = [100, 100, 0, 0, 0, 0, 5, 0, 0, 0, 40, 100, 100]
    speed = [300, 300, 280, 250, 220, 200, 195, 180, 160, 150, 160, 190, 220]
    car = [{"t_s": float(index), "speed_kph": float(v), "gear": 5, "throttle_pct": float(th), "brake": b}
           for index, (b, th, v) in enumerate(zip(brake, throttle, speed))]
    position_t = np.arange(position_from, len(car), 1.0)
    distance = 50.0 * position_t
    xyz = np.column_stack([distance, np.zeros_like(distance), np.zeros_like(distance)])
    return car, position_t, distance, xyz


CHICANE_CORNERS = ((1, 200.0), (2, 470.0), (3, 560.0))


def test_a_zone_without_a_min_speed_names_the_corner_ahead_of_its_brake_on():
    car, position_t, distance, xyz = chicane()

    events = de.lap_events(car, position_t, distance, xyz, CHICANE_CORNERS, LENGTH, 1.0)

    assert [(event["type"], event["distance_m"], event["corner"]) for event in events] == [
        ("brake_on", 100.0, 1), ("brake_off", 250.0, 1),  # alone, the brake_off would name turn 2, 220 m ahead
        ("brake_on", 350.0, 2), ("brake_off", 450.0, 2), ("min_speed", 450.0, 2),
        ("throttle_on", 500.0, 2), ("full_throttle", 550.0, 2)]  # alone, these two would name turn 3


def test_a_zone_whose_brake_on_and_min_speed_cannot_be_placed_names_no_corner():
    car, position_t, distance, xyz = chicane(position_from=3.0)  # positions start after the first brake_on

    events = de.lap_events(car, position_t, distance, xyz, CHICANE_CORNERS, LENGTH, 1.0)

    assert [(event["type"], event["corner"]) for event in events][:2] == [("brake_off", None), ("brake_on", 2)]


def test_a_chicane_on_a_track_without_corners_names_no_corner():
    car, position_t, distance, xyz = chicane()

    events = de.lap_events(car, position_t, distance, xyz, (), LENGTH, 1.0)

    assert len(events) == 7 and {event["corner"] for event in events} == {None}


def test_zones_group_each_brake_on_with_the_events_found_before_the_next():
    car, _, _, _ = chicane()

    zones = de.detect_zones([s["brake"] for s in car], [s["throttle_pct"] for s in car], [s["speed_kph"] for s in car])

    assert zones == [[("brake_on", 2), ("brake_off", 5)],
                     [("brake_on", 7), ("brake_off", 9), ("min_speed", 9), ("throttle_on", 10), ("full_throttle", 11)]]


def test_brake_on_at_320_kph_with_samples_0_24_s_apart_is_good_to_about_21_m():
    assert de.uncertainty(320, 0.24) == pytest.approx(21.3, abs=0.05)
    car, position_t, distance, xyz, corners = braking_into_turn_1()

    brake_on = de.lap_events(car, position_t, distance, xyz, corners, LENGTH, 0.24)[0]

    assert brake_on["uncertainty_m"] == pytest.approx(brake_on["speed_kph"] / 3.6 * 0.24, abs=0.05)
    assert brake_on["uncertainty_m"] == pytest.approx(21, abs=0.5)


def test_events_outside_the_position_samples_cannot_be_placed_and_are_left_out():
    car, position_t, distance, xyz, corners = braking_into_turn_1()
    keep = position_t < 6.0  # positions stop before the car leaves the braking zone

    events = de.lap_events(car, position_t[keep], distance[keep], xyz[keep], corners, LENGTH, 0.24)

    assert [event["type"] for event in events] == ["brake_on"]


def test_events_without_a_speed_or_a_height_keep_them_missing():
    car, position_t, distance, xyz, corners = braking_into_turn_1()
    car = [{**sample, "speed_kph": None} for sample in car]
    xyz = xyz.copy()
    xyz[:, 2] = np.nan

    events = de.lap_events(car, position_t, distance, xyz, corners, LENGTH, 0.24)

    assert events[0]["type"] == "brake_on"
    assert events[0]["speed_kph"] is None and events[0]["uncertainty_m"] is None and events[0]["z"] is None
    assert "min_speed" not in [event["type"] for event in events]  # no speeds, no lowest speed


def test_corners_are_looked_up_ahead_within_300_m_and_both_ways_for_min_speed():
    corners = ((1, 100.0), (2, 900.0), (3, 4950.0))

    assert de.nearest_corner(50.0, corners, LENGTH) == 1
    assert de.nearest_corner(150.0, corners, LENGTH) is None  # turn 1 is behind, turn 2 is 750 m ahead
    assert de.nearest_corner(150.0, corners, LENGTH, both_ways=True) == 1
    assert de.nearest_corner(4800.0, corners, LENGTH) == 3
    assert de.nearest_corner(4990.0, corners, LENGTH) == 1  # across the line: 110 m ahead
    assert de.nearest_corner(-60.0, corners, LENGTH) == 3  # before the line at a standing start: 10 m ahead
    assert de.nearest_corner(-60.0, corners[:2], LENGTH) == 1  # without turn 3: turn 1, 160 m ahead
    assert de.nearest_corner(10.0, corners, LENGTH, both_ways=True) == 3  # 60 m behind beats 90 m ahead


def test_detection_rules_state_every_threshold():
    rules = de.DETECTION_RULES

    assert set(rules) >= {"brake", "brake_on", "brake_off", "min_speed", "throttle_on", "full_throttle", "corner",
                          "uncertainty_m"}
    assert "above 0" in rules["brake"] and "at least 2 consecutive" in rules["brake_on"]
    assert "10 %" in rules["throttle_on"] and "rising" in rules["throttle_on"]
    assert "98 %" in rules["full_throttle"] and "300 m" in rules["corner"]
    assert "braking zone" in rules["corner"] and "min_speed" in rules["corner"] and "brake_on" in rules["corner"]
