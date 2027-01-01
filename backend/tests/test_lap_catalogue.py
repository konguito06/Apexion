"""Lap catalogue tests: labels, lap windows, phases and drivers from OpenF1-shaped fixtures. No network."""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from app import lap_catalogue as lc
from app import lap_traces, openf1

FIXTURES = Path(__file__).parent / "fixtures" / "lap_traces"


def fixture(name):
    return json.loads((FIXTURES / f"{name}.json").read_text())


def catalogue(name, code):
    data = fixture(name)
    return lc.build_catalogue(code, data["drivers"], data["laps"], data["race_control"], data["pit"])


def labels(result, code, lap):
    return result.lap(code, lap).labels


T0 = datetime(2026, 1, 1, 12, 0, tzinfo=timezone.utc)


def at(seconds):
    return (T0 + timedelta(seconds=seconds)).isoformat()


def message(seconds, text, category="Other", flag=None, **extra):
    return {"date": at(seconds), "category": category, "flag": flag, "message": text, **extra}


def periods(messages):
    return [(period.kind, (period.start - T0).total_seconds(),
             None if period.end is None else (period.end - T0).total_seconds())
            for period in lc.neutralisation_periods(messages)]


# Race with a safety car -------------------------------------------------------------------------------------------


def test_every_lap_that_overlaps_the_safety_car_period_carries_the_label():
    race = catalogue("race_safety_car", "R")

    # Safety car deployed 250 s after the start (lap 3 for everyone), in this lap at 500 s (lap 5).
    for code in ("NOR", "VER", "LEC"):
        assert [lap.lap for lap in race.laps if lap.driver == code and lap.has("safety_car")] == [3, 4, 5]
    assert ("safety_car", 250.0, 500.0) in [(period.kind, (period.start - race.laps[0].date_start).total_seconds(),
                                             (period.end - race.laps[0].date_start).total_seconds())
                                            for period in race.periods]


def test_vsc_labels_the_laps_it_overlaps_including_a_lap_whose_window_ends_at_the_next_start():
    race = catalogue("race_safety_car", "R")

    assert [lap.lap for lap in race.laps if lap.has("vsc")] == [2, 2, 2]
    nor_2 = race.lap("NOR", 2)  # no lap time: its window runs to lap 3's start
    assert nor_2.lap_time_s is None and nor_2.sector_times_s == (None, None, None)
    assert not nor_2.incomplete and nor_2.window_s == 100.0
    assert nor_2.labels == ["vsc"]


def test_lap_one_of_a_race_is_a_standing_start_and_pit_laps_are_labelled():
    race = catalogue("race_safety_car", "R")

    assert [(lap.driver, lap.lap) for lap in race.laps if lap.has("standing_start")] == [
        ("LEC", 1), ("NOR", 1), ("VER", 1)]
    assert labels(race, "LEC", 4) == ["pit_in", "safety_car"]
    assert labels(race, "LEC", 5) == ["pit_out", "safety_car"]


def test_a_lap_without_an_end_is_incomplete_and_never_fastest():
    race = catalogue("race_safety_car", "R")

    ver_6 = race.lap("VER", 6)
    assert ver_6.incomplete and ver_6.labels == ["incomplete"]
    assert ver_6.date_end is None and ver_6.window_s is None


def test_fastest_and_personal_best_are_computed_over_valid_laps():
    race = catalogue("race_safety_car", "R")

    assert (race.fastest.driver, race.fastest.lap) == ("LEC", 6)
    assert labels(race, "LEC", 6) == ["fastest", "personal_best"]
    assert labels(race, "NOR", 6) == ["personal_best"]
    assert labels(race, "VER", 2) == ["personal_best", "vsc"]  # 100.0 s, tied with lap 3: the earlier lap wins
    assert sum(lap.has("personal_best") for lap in race.laps) == 3
    assert sum(lap.has("fastest") for lap in race.laps) == 1


def test_source_times_are_never_estimated():
    race = catalogue("race_safety_car", "R")

    nor_1 = race.lap("NOR", 1)
    assert nor_1.lap_time_s == 100.0 and nor_1.sector_times_s == (None, 40.0, 30.0)  # no first sector at a start
    assert race.lap("NOR", 3).sector_times_s == (30.0, 40.0, 30.0)


def test_drivers_carry_code_name_team_and_colour_ordered_by_best_lap():
    race = catalogue("race_safety_car", "R")

    assert [(driver.number, driver.code, driver.name, driver.team, driver.team_color) for driver in race.drivers] == [
        (16, "LEC", "Charles Leclerc", "Ferrari", "#ed1131"),
        (1, "NOR", "Lando Norris", "McLaren", "#f47600"),
        (3, "VER", "Max Verstappen", "Red Bull Racing", "#4781d7"),
    ]
    assert [lap.driver for lap in race.laps][:6] == ["LEC"] * 6  # laps follow the driver order, then lap number


def test_race_laps_have_no_qualifying_phase():
    race = catalogue("race_safety_car", "R")

    assert {lap.qualifying_phase for lap in race.laps} == {None}


# Qualifying with deleted laps -------------------------------------------------------------------------------------


def test_a_deleted_lap_carries_the_label_and_is_not_the_fastest():
    quali = catalogue("qualifying_deleted_lap", "Q")

    assert labels(quali, "NOR", 2) == ["deleted"]  # 1:26.900, the quickest time, deleted by lap number
    assert labels(quali, "PIA", 2) == ["deleted"]  # matched by its time: the message names no lap
    assert (quali.fastest.driver, quali.fastest.lap) == ("VER", 6)
    assert labels(quali, "VER", 6) == ["fastest", "personal_best"]
    assert labels(quali, "NOR", 5) == ["personal_best"]


def test_qualifying_laps_belong_to_the_phase_that_contains_their_start():
    quali = catalogue("qualifying_deleted_lap", "Q")

    assert [(lap.lap, lap.qualifying_phase) for lap in quali.laps if lap.driver == "VER"] == [
        (1, 1), (2, 1), (3, 1), (4, 1), (5, 2), (6, 2), (7, 2)]


def test_sprint_qualifying_has_phases_and_no_standing_start():
    data = fixture("qualifying_deleted_lap")

    sprint = lc.build_catalogue("SQ", data["drivers"], data["laps"], data["race_control"], data["pit"])

    assert sprint.lap("VER", 1).qualifying_phase == 1 and not sprint.lap("VER", 1).has("standing_start")


def test_red_flag_labels_the_laps_running_when_it_was_shown_until_the_resume_message():
    quali = catalogue("qualifying_deleted_lap", "Q")

    assert [(lap.driver, lap.lap) for lap in quali.laps if lap.has("red_flag")] == [
        ("VER", 7), ("NOR", 6), ("PIA", 6)]
    assert labels(quali, "NOR", 6) == ["pit_in", "red_flag"]


def test_a_lap_without_a_time_followed_by_a_much_later_lap_is_incomplete():
    quali = catalogue("qualifying_deleted_lap", "Q")

    # VER's in-lap 4 has no time; his next lap starts 20 minutes later in Q2: its end is unknown.
    ver_4 = quali.lap("VER", 4)
    assert ver_4.incomplete and ver_4.labels == ["pit_in", "incomplete"]
    assert ver_4.qualifying_phase == 1


def run_of(laps, pits=(), messages=(), code="Q"):
    """A catalogue for driver 16 from ``(lap number, start s, lap time s, pit-out)`` tuples and ``/pit`` rows given
    as ``(lap number, date s)`` (``None`` for no date)."""
    drivers = [{"driver_number": 16, "name_acronym": "LEC"}]
    rows = [{"driver_number": 16, "lap_number": number, "date_start": at(start), "lap_duration": duration,
             "is_pit_out_lap": pit_out} for number, start, duration, pit_out in laps]
    pit_rows = [{"driver_number": 16, "lap_number": number, **({} if date is None else {"date": at(date)})}
                for number, date in pits]
    return lc.build_catalogue(code, drivers, rows, list(messages), pit_rows)


def pit_laps(result):
    return [(lap.lap, [label for label in lap.labels if label in ("pit_out", "pit_in")]) for lap in result.laps]


def test_qualifying_pit_rows_naming_the_pit_out_lap_label_the_lap_before_it():
    # Monaco 2024 qualifying: /pit names lap 1 for leaving the garage and the pit-out lap 6, each dated at that
    # lap's start; lap 5 is the in-lap that ends in the pit lane.
    laps = [(1, 0, 107.0, True), (2, 107, 73.0, False), (3, 180, 97.0, False), (4, 277, 72.5, False),
            (5, 349.5, 116.0, False), (6, 465.5, 102.5, True), (7, 568, 71.7, False)]

    result = run_of(laps, pits=[(1, 0.1), (6, 465.6)])

    assert pit_laps(result) == [(1, ["pit_out"]), (2, []), (3, []), (4, []), (5, ["pit_in"]), (6, ["pit_out"]),
                                (7, [])]


def test_race_pit_rows_naming_the_in_lap_agree_with_the_next_lap_rule():
    laps = [(16, 0, 95.0, False), (17, 95, 118.0, False), (18, 213, 120.0, True), (19, 333, 94.0, False)]

    assert pit_laps(run_of(laps, pits=[(17, 215.0)], code="R")) == [(16, []), (17, ["pit_in"]), (18, ["pit_out"]),
                                                                    (19, [])]


def test_a_pit_row_alone_does_not_make_a_pit_in_lap_when_the_next_lap_is_not_a_pit_out_lap():
    laps = [(4, 0, 95.0, False), (5, 95, 95.0, False), (6, 190, 95.0, False)]

    assert pit_laps(run_of(laps, pits=[(4, 96.0)], code="R")) == [(4, []), (5, []), (6, [])]


def test_a_lap_that_leaves_and_comes_straight_back_in_is_both_pit_out_and_pit_in():
    laps = [(1, 0, 110.0, True), (2, 110, 130.0, True), (3, 240, 88.0, False)]

    assert pit_laps(run_of(laps)) == [(1, ["pit_out", "pit_in"]), (2, ["pit_out"]), (3, [])]


def test_a_red_flag_that_brings_the_cars_into_the_pit_lane_makes_a_pit_in_lap():
    # Monaco 2024 race: red flag on lap 1, the cars wait in the pit lane, and lap 2 leaves it at the restart.
    laps = [(1, 0, None, False), (2, 7.6, 177.9, True), (3, 185.5, 84.6, False)]
    flag = [message(3, "RED FLAG", "Flag", "RED"), message(5, "RACE WILL RESUME", "Other")]

    result = run_of(laps, pits=[(1, 8.5)], messages=flag, code="R")

    assert result.lap("LEC", 1).labels == ["pit_in", "standing_start", "red_flag"]
    assert result.lap("LEC", 2).labels[:1] == ["pit_out"]


def test_a_drivers_last_lap_takes_pit_in_from_pit_unless_the_row_marks_its_start():
    laps = [(20, 0, 95.0, False), (21, 95, 120.0, False)]

    assert pit_laps(run_of(laps, pits=[(21, 217.0)], code="R"))[-1] == (21, ["pit_in"])  # retired into the pits
    assert pit_laps(run_of(laps, pits=[(21, None)], code="R"))[-1] == (21, ["pit_in"])  # no date to check
    assert pit_laps(run_of(laps, pits=[(21, 95.1)]))[-1] == (21, [])  # a row that marks lap 21's start
    assert pit_laps(run_of(laps))[-1] == (21, [])  # nothing says so: the trace checks its positions instead


def garage_run(pit_out_duration=420.0):
    """One driver's laps as Suzuka 2025 qualifying gives them: an in-lap (lap 3) ending in the pit lane at 124 s,
    300 s in the garage, then a pit-out lap (lap 4) whose date_start is the pit exit and whose lap_duration counts
    from the in-lap's end (300 s + its own 120 s), and a flying lap 5 starting where lap 4 really ends."""
    drivers = [{"driver_number": 1, "name_acronym": "VER"}]
    laps = [{"driver_number": 1, "lap_number": 3, "date_start": at(0), "lap_duration": 124.0, "is_pit_out_lap": False},
            {"driver_number": 1, "lap_number": 4, "date_start": at(424), "lap_duration": pit_out_duration,
             "is_pit_out_lap": True},
            {"driver_number": 1, "lap_number": 5, "date_start": at(544), "lap_duration": 88.0, "is_pit_out_lap": False}]
    return lc.build_catalogue("Q", drivers, laps, [], [])


def test_a_lap_window_stops_at_the_next_lap_start_and_keeps_the_source_lap_time():
    quali = garage_run()

    out_lap = quali.lap("VER", 4)
    assert out_lap.lap_time_s == 420.0  # the source's value, never changed
    assert out_lap.window_s == 120.0 and out_lap.date_end == quali.lap("VER", 5).date_start
    assert quali.lap("VER", 3).window_s == 124.0  # ends well before the next start: unchanged
    assert quali.lap("VER", 5).window_s == 88.0  # no next lap: the lap time


def test_a_lap_ending_before_the_next_lap_start_keeps_its_lap_time_as_window():
    quali = garage_run(pit_out_duration=119.5)

    assert quali.lap("VER", 4).window_s == 119.5


def test_a_trace_of_such_a_lap_covers_its_window_and_notes_the_longer_lap_time():
    quali = garage_run()
    out_lap, in_lap = quali.lap("VER", 4), quali.lap("VER", 3)

    assert lap_traces.source_lap(out_lap).lap_duration == 120.0  # /location and /car_data over the window only
    assert lap_traces.window_note(out_lap, in_lap) == (
        "OpenF1 gives this lap a time of 420.000 s, but the driver's next lap starts 120.000 s after this lap's "
        "start, so the trace ends there. The lap time also counts the 300.0 s from the end of the previous lap to "
        "this lap's start time.")
    assert lap_traces.window_note(out_lap, None).endswith("so the trace ends there.")  # nothing to explain it with
    assert lap_traces.window_note(in_lap, None) is None
    assert lap_traces.window_note(garage_run(pit_out_duration=121.0).lap("VER", 4), in_lap) is None  # within 1 s


def test_a_lap_without_a_start_is_incomplete():
    data = fixture("race_safety_car")
    data["laps"][0] = {**data["laps"][0], "date_start": None}

    race = lc.build_catalogue("R", data["drivers"], data["laps"], data["race_control"], data["pit"])

    assert race.lap("NOR", 1).labels == ["standing_start", "incomplete"]


def test_catalogue_lookup_by_code_is_case_insensitive_and_unknown_laps_are_none():
    quali = catalogue("qualifying_deleted_lap", "Q")

    assert quali.lap("ver", 2).lap_time_s == 87.5
    assert quali.lap("VER", 99) is None and quali.lap("XXX", 1) is None and quali.driver("HAM") is None


# Neutralisation periods, deleted laps and drivers --------------------------------------------------------------


def test_red_flag_ends_an_open_safety_car_and_closes_at_the_restart_message():
    messages = [
        message(0, "SAFETY CAR DEPLOYED", "SafetyCar"),
        message(60, "RED FLAG", "Flag", "RED"),
        message(300, "RACE WILL RESUME AT 15:40"),
    ]

    assert periods(messages) == [("safety_car", 0.0, 60.0), ("red_flag", 60.0, 300.0)]


def test_safety_car_in_this_lap_after_a_red_flag_restart_closes_a_period_from_the_restart():
    messages = [
        message(0, "RED FLAG", "Flag", "RED"),
        message(300, "RACE WILL RESUME AT 15:40"),
        message(900, "SAFETY CAR IN THIS LAP", "SafetyCar"),
        message(1000, "SAFETY CAR IN THIS LAP", "SafetyCar"),  # repeated: no second period
    ]

    assert periods(messages) == [("red_flag", 0.0, 300.0), ("safety_car", 300.0, 900.0)]


def test_red_flag_falls_back_to_the_next_track_green_flag_and_stays_open_without_one():
    resumed = [message(0, "RED FLAG", "Flag", "RED"),
               message(50, "GREEN IN TRACK SECTOR 4", "Flag", "GREEN", scope="Sector"),
               message(400, "GREEN LIGHT - PIT EXIT OPEN", "Flag", "GREEN", scope="Track")]
    never = [message(0, "RED FLAG", "Flag", "RED")]

    assert periods(resumed) == [("red_flag", 0.0, 400.0)]
    assert periods(never) == [("red_flag", 0.0, None)]


def test_a_safety_car_ends_an_open_vsc_and_the_vsc_ends_at_vsc_ending():
    messages = [
        message(0, "VIRTUAL SAFETY CAR DEPLOYED", "SafetyCar"),
        message(30, "SAFETY CAR DEPLOYED", "SafetyCar"),
        message(40, "SAFETY CAR THROUGH THE PIT LANE", "SafetyCar"),
        message(200, "SAFETY CAR IN THIS LAP", "SafetyCar"),
        message(400, "VIRTUAL SAFETY CAR DEPLOYED", "SafetyCar"),
        message(420, "VIRTUAL SAFETY CAR ENDING", "SafetyCar"),
    ]

    assert periods(messages) == [("vsc", 0.0, 30.0), ("safety_car", 30.0, 200.0), ("vsc", 400.0, 420.0)]


def test_a_reinstated_lap_is_no_longer_deleted():
    data = fixture("qualifying_deleted_lap")
    data["race_control"].append({"date": "2025-04-05T06:06:00+00:00", "category": "Other", "flag": None,
                                 "message": "CAR 4 (NOR) TIME 1:26.900 LAP 2 REINSTATED", "driver_number": 4})

    quali = lc.build_catalogue("Q", data["drivers"], data["laps"], data["race_control"], data["pit"])

    assert not quali.lap("NOR", 2).has("deleted")
    assert (quali.fastest.driver, quali.fastest.lap) == ("NOR", 2)


def test_a_deletion_naming_a_lap_the_driver_did_not_drive_is_ignored():
    laps = [lc.Lap(4, "NOR", 1, 90.0, (None, None, None), T0, T0 + timedelta(seconds=90))]
    messages = [message(100, "CAR 4 (NOR) TIME 1:30.000 DELETED - TRACK LIMITS AT TURN 8 LAP 7 12:01:40")]

    assert lc.deleted_laps(messages, laps) == set()


def test_drivers_without_a_colour_code_or_name_keep_them_missing():
    drivers = lc.parse_drivers([
        {"driver_number": 43, "name_acronym": "COL", "full_name": "Franco COLAPINTO", "team_name": "Alpine",
         "team_colour": None},
        {"driver_number": 7, "name_acronym": None, "team_colour": "not a colour"},
        {"driver_number": 43, "name_acronym": "DUP"},  # a duplicate row: the first wins
    ])

    assert [(d.number, d.code, d.name, d.team, d.team_color) for d in drivers] == [
        (43, "COL", "Franco COLAPINTO", "Alpine", None), (7, "7", None, None, None)]


def test_laps_of_a_car_missing_from_drivers_are_listed_under_its_number():
    data = fixture("race_safety_car")

    race = lc.build_catalogue("R", [row for row in data["drivers"] if row["driver_number"] != 3], data["laps"],
                              data["race_control"], data["pit"])

    assert race.driver("3") == lc.Driver(3, "3", None, None, None)
    assert race.lap("3", 1).driver == "3"


# Fetching ---------------------------------------------------------------------------------------------------------

SESSION = openf1.OpenF1Session(
    session_key=11420, meeting_key=1300, year=2026, session_name="Race", session_type="Race",
    meeting_name="Las Vegas Grand Prix", location="Las Vegas", country_name="United States", circuit_key=152,
    circuit_short_name="Las Vegas", date_start=datetime(2026, 11, 22, 4, 0, tzinfo=timezone.utc),
    date_end=datetime(2026, 11, 22, 6, 0, tzinfo=timezone.utc))


@pytest.mark.parametrize("endpoint", ["drivers", "laps", "race_control", "pit"])
def test_catalogue_is_built_from_one_request_per_endpoint_for_all_drivers(endpoint, tmp_path):
    data = fixture("race_safety_car")
    calls = []

    def transport(url, headers, timeout):
        calls.append(url)
        name = url.split("/v1/", 1)[1].split("?", 1)[0]
        return openf1.Response(200, {}, json.dumps(data[name]).encode())

    client = openf1.OpenF1Client(transport=transport, sleep=lambda seconds: None, jitter=lambda: 0.0,
                                 now=lambda: datetime(2026, 12, 7, tzinfo=timezone.utc), cache_dir=tmp_path)

    result = lap_traces.session_catalogue(SESSION, client)

    assert (result.fastest.driver, result.fastest.lap) == ("LEC", 6)
    assert [url for url in calls if f"/{endpoint}?" in url] == [
        f"https://api.openf1.org/v1/{endpoint}?session_key=11420"]
