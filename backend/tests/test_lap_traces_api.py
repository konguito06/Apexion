"""Lap catalogue and lap trace routes, served offline from OpenF1-shaped fixtures. Nothing touches the network."""
import json
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from openf1_fake import FIXTURES, TODAY, FakeOpenF1, offline_client, offline_multiviewer, refuse_everything

from app import lap_samples, lap_traces, openf1, track
from app.main import app

RACE_URL = "/api/sessions/2026/Las Vegas Grand Prix/lap-traces"
QUALI_URL = "/api/sessions/2025/Japanese Grand Prix/lap-traces"


def fixture(name):
    return json.loads((FIXTURES / "lap_traces" / f"{name}.json").read_text())


@pytest.fixture
def api(monkeypatch, tmp_path):
    """The app served offline: ``api(transport)`` installs the shared OpenF1 and MultiViewer clients on that
    transport and returns a test client. ``api.clock`` drives the track and lap-trace caches' clocks and
    ``api.restart()`` forgets everything kept in memory, as a server restart would."""
    clock = {"now": 1000.0}
    monkeypatch.setattr(track, "CACHE_DIR", tmp_path / "track")
    monkeypatch.setattr(track, "_memory", {})
    monkeypatch.setattr(track, "_clock", lambda: clock["now"])
    monkeypatch.setattr(lap_traces, "_memory", {})
    monkeypatch.setattr(lap_traces, "_clock", lambda: clock["now"])

    def install(transport, today=TODAY):
        monkeypatch.setattr(openf1, "_default", offline_client(transport, tmp_path, today=today))
        monkeypatch.setattr(track, "_multiviewer", offline_multiviewer(transport, tmp_path))
        return TestClient(app)

    def restart():
        track._memory.clear()
        lap_traces._memory.clear()

    install.clock, install.restart, install.cache_dir = clock, restart, tmp_path / "track"
    return install


def race_transport(**kwargs):
    data = fixture("race_safety_car")
    return FakeOpenF1({name: data[name] for name in ("drivers", "laps", "race_control", "pit")}, **kwargs)


def quali_transport(**kwargs):
    data = fixture("qualifying_deleted_lap")
    return FakeOpenF1({name: data[name] for name in ("drivers", "laps", "race_control", "pit")}, **kwargs)


CATALOGUE_FILE = Path("2026") / "las-vegas-grand-prix" / "R" / "lap-traces" / f"catalogue-v{lap_traces.CACHE_SCHEMA}.json"


# 4.2 Catalogue route ----------------------------------------------------------------------------------------------


def test_catalogue_route_lists_drivers_laps_labels_and_the_fastest_lap(api):
    response = api(race_transport()).get(RACE_URL, params={"session": "R"})

    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"year", "event", "session", "drivers", "laps", "fastest", "provider", "data_source"}
    assert (body["year"], body["event"], body["session"]) == (2026, "Las Vegas Grand Prix", "Race")
    assert body["drivers"][0] == {"number": 16, "code": "LEC", "name": "Charles Leclerc", "team": "Ferrari",
                                  "team_color": "#ed1131"}
    assert len(body["laps"]) == 18
    laps = {(lap["driver"], lap["lap"]): lap for lap in body["laps"]}
    assert laps[("LEC", 6)] == {"driver": "LEC", "lap": 6, "lap_time_s": 94.9, "sector_times_s": [28.47, 37.96, 28.47],
                                "qualifying_phase": None, "labels": ["fastest", "personal_best"]}
    assert laps[("NOR", 2)]["lap_time_s"] is None and laps[("NOR", 2)]["sector_times_s"] == [None, None, None]
    assert laps[("NOR", 1)]["labels"] == ["standing_start"]
    assert laps[("VER", 4)]["labels"] == ["safety_car"]
    assert laps[("LEC", 4)]["labels"] == ["pit_in", "safety_car"]
    assert laps[("VER", 6)]["labels"] == ["incomplete"]
    assert body["fastest"] == {"driver": "LEC", "lap": 6}
    assert body["provider"] == "OpenF1"
    assert body["data_source"].startswith("OpenF1 (api.openf1.org): unofficial public F1 timing data.")
    assert "/race_control" in body["data_source"] and "never estimated" in body["data_source"]


def test_qualifying_catalogue_carries_phases_and_keeps_the_deleted_lap_out_of_fastest(api):
    body = api(quali_transport()).get(QUALI_URL, params={"session": "Qualifying"}).json()

    laps = {(lap["driver"], lap["lap"]): lap for lap in body["laps"]}
    assert laps[("NOR", 2)]["labels"] == ["deleted"]
    assert body["fastest"] == {"driver": "VER", "lap": 6}
    assert {lap["qualifying_phase"] for lap in body["laps"]} == {1, 2}
    assert body["session"] == "Qualifying"


@pytest.mark.parametrize("url, session, code, text", [
    ("/api/sessions/2022/Las Vegas Grand Prix/lap-traces", "R", 422, "2023 onwards"),
    (RACE_URL, "Practice 1", 422, "Practice sessions are not supported yet"),
    (RACE_URL, "FP2", 422, "Practice sessions are not supported yet"),
    ("/api/sessions/2026/Atlantis Grand Prix/lap-traces", "R", 404, "No OpenF1 meeting"),
    (RACE_URL, "Sprint", 404, "did not hold a Sprint session"),
])
def test_catalogue_route_maps_selection_errors(api, url, session, code, text):
    response = api(race_transport()).get(url, params={"session": session})

    assert response.status_code == code and text in response.json()["detail"]


def test_catalogue_route_answers_503_naming_openf1_when_it_fails(api):
    response = api(race_transport(failing={"race_control"})).get(RACE_URL)

    assert response.status_code == 503
    assert "OpenF1" in response.json()["detail"] and "502" in response.json()["detail"]


def test_a_finished_catalogue_is_served_from_disk_after_a_restart_without_upstream_requests(api):
    first = api(race_transport()).get(RACE_URL, params={"session": "R"})
    assert (api.cache_dir / CATALOGUE_FILE).exists()

    api.restart()
    client = api(refuse_everything)
    again = client.get(RACE_URL, params={"session": "R"})
    alias = client.get(RACE_URL, params={"session": "Race"})

    assert again.status_code == 200 and again.json() == first.json()
    assert alias.json() == first.json()  # R and Race are the same session, and share one file


def test_a_catalogue_of_a_session_that_is_not_final_stays_in_memory_for_a_minute(api):
    transport = race_transport()
    client = api(transport, today=datetime(2026, 11, 22, 7, 0, tzinfo=timezone.utc))  # an hour after it ended

    client.get(RACE_URL)
    assert not (api.cache_dir / CATALOGUE_FILE).exists()
    calls = len(transport.calls)
    api.clock["now"] += 30
    client.get(RACE_URL)
    assert len(transport.calls) == calls  # served from memory, not even resolved again

    assert lap_traces.cached_catalogue(2026, "Las Vegas Grand Prix", "R") is not None
    api.clock["now"] += 31
    assert lap_traces.cached_catalogue(2026, "Las Vegas Grand Prix", "R") is None  # rebuilt on the next request


def test_a_corrupt_or_outdated_catalogue_file_is_ignored_and_replaced(api):
    path = api.cache_dir / CATALOGUE_FILE
    path.parent.mkdir(parents=True)
    path.write_text('{"schema": 1, "track_schema": 1, "key": ["catalogue", 2026, "las-vegas-grand-prix", "R"], "pay')

    response = api(race_transport()).get(RACE_URL)

    assert response.status_code == 200 and response.json()["fastest"] == {"driver": "LEC", "lap": 6}
    assert json.loads(path.read_text())["payload"]["fastest"] == {"driver": "LEC", "lap": 6}

    stored = json.loads(path.read_text())
    path.write_text(json.dumps({**stored, "schema": lap_traces.CACHE_SCHEMA + 1, "payload": {"stale": True}}))
    api.restart()
    assert "stale" not in api(race_transport()).get(RACE_URL).json()


# 4.5 Trace route --------------------------------------------------------------------------------------------------

TRACE_URL = "/api/sessions/2025/Japanese Grand Prix/lap-traces"
RACE_TRACE_URL = "/api/sessions/2026/Las Vegas Grand Prix/lap-traces"
CORNERS_AT = (600.0, 2500.0)  # arc positions of turns 1 and 2 on the oval, from the start/finish line


def oval_session(circuit="corners", drs=0):
    """A synthetic session on test_track's oval (three drivers, four laps each), plus: VER's lap 5 without a time
    or a next lap (incomplete), and LEC with a lap but no position or car data."""
    from lap_synthetic import Shape, iso, oval, synthetic_session
    from test_track import multiviewer_payload

    shape = Shape(oval)
    rows = synthetic_session(shape, drs=drs)
    ver = [row for row in rows["laps"] if row["driver_number"] == 1]
    last = ver[-1]
    end = (openf1.parse_time(last["date_start"]) - openf1.parse_time(iso(0))).total_seconds() + last["lap_duration"]
    rows["laps"].append({**last, "lap_number": 5, "date_start": iso(end + 30.0), "lap_duration": None})
    rows["laps"].append({**last, "driver_number": 16, "lap_number": 1, "is_pit_out_lap": False})
    rows["drivers"].append({"driver_number": 16, "name_acronym": "LEC", "team_name": "Ferrari",
                            "team_colour": "ED1131"})
    if circuit == "corners":
        circuit = multiviewer_payload([(number, tuple(shape.at(s)[0, :2]), 90.0, {})
                                       for number, s in enumerate(CORNERS_AT, start=1)])
    return shape, rows, circuit


def trace_transport(circuit="corners", drs=0, **kwargs):
    shape, rows, circuit = oval_session(circuit, drs)
    return shape, FakeOpenF1(rows, circuit=circuit, **kwargs)


TRACE_FILE = Path("2025") / "japanese-grand-prix" / "Q" / "lap-traces" / f"VER-2-v{lap_traces.CACHE_SCHEMA}.json"


def test_trace_route_returns_the_laps_samples_events_rules_and_provenance(api):
    shape, transport = trace_transport()

    response = api(transport).get(f"{TRACE_URL}/VER/2", params={"session": "Q"})

    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"year", "event", "session", "driver", "lap", "lap_time_s", "sector_times_s", "labels",
                         "position", "car", "channels", "events", "detection_rules", "sample_interval_s", "notes",
                         "provider", "data_source"}
    assert (body["driver"], body["lap"], body["labels"]) == ("VER", 2, ["fastest", "personal_best"])
    lap_time = body["lap_time_s"]
    position, car = body["position"], body["car"]
    assert -2.3 < position[0]["t_s"] < -1.7 and lap_time + 1.7 < position[-1]["t_s"] < lap_time + 2.3
    assert -2.3 < car[0]["t_s"] < -1.7 and lap_time + 1.7 < car[-1]["t_s"] < lap_time + 2.3
    times = [sample["t_s"] for sample in position]
    distances = [sample["distance_m"] for sample in position]
    assert position[0]["distance_m"] < 0 and all(a <= b for a, b in zip(distances, distances[1:]))
    assert np.interp(0.0, times, distances) == pytest.approx(0.0, abs=3.0)
    assert np.interp(lap_time, times, distances) == pytest.approx(shape.length, rel=0.003)
    assert not any(sample["pit_lane"] for sample in position)
    assert [channel["name"] for channel in body["channels"]] == ["speed_kph", "gear", "throttle_pct", "brake", "rpm",
                                                                 "drs"]
    events = body["events"]
    assert events and {event["type"] for event in events} <= {"brake_on", "brake_off", "min_speed", "throttle_on",
                                                              "full_throttle"}
    assert {event["corner"] for event in events} - {None} <= {1, 2} and {event["corner"] for event in events} - {None}
    assert all(event["uncertainty_m"] == pytest.approx(event["speed_kph"] / 3.6 * body["sample_interval_s"]["car"],
                                                       abs=0.06) for event in events)
    assert set(body["detection_rules"]) >= {"brake", "brake_on", "brake_off", "min_speed", "throttle_on",
                                            "full_throttle"}
    assert body["notes"][:4] == list(lap_samples.FIXED_NOTES)
    assert body["provider"] == "OpenF1"
    assert body["data_source"].startswith("OpenF1 (api.openf1.org): unofficial public F1 timing data.")
    assert "no event names a corner" not in body["data_source"]


@pytest.mark.parametrize("path, text", [
    ("HAM/2", "There is no driver 'HAM' in the Japanese Grand Prix 2025 Qualifying."),
    ("VER/99", "VER did not drive lap 99 in the Japanese Grand Prix 2025 Qualifying."),
    ("VER/5", "Lap 5 of VER has no end time, so it cannot be traced."),
    ("LEC/1", "OpenF1 has no position data for lap 1 of LEC."),
    ("..etc/1", "There is no driver '..etc'"),  # never used in a cache path
])
def test_trace_route_answers_404_for_unknown_drivers_laps_not_driven_incomplete_laps_and_missing_data(api, path,
                                                                                                      text):
    _, transport = trace_transport()

    response = api(transport).get(f"{TRACE_URL}/{path}", params={"session": "Q"})

    assert response.status_code == 404 and text in response.json()["detail"]
    assert not any(api.cache_dir.rglob("*etc*"))


def test_a_driver_code_is_matched_case_insensitively(api):
    _, transport = trace_transport()

    response = api(transport).get(f"{TRACE_URL}/ver/2", params={"session": "Q"})

    assert response.status_code == 200 and response.json()["driver"] == "VER"


def test_drs_is_not_available_in_a_2026_session(api):
    _, transport = trace_transport(drs=None)

    body = api(transport).get(f"{RACE_TRACE_URL}/VER/2", params={"session": "R"}).json()

    assert body["session"] == "Race" and body["event"] == "Las Vegas Grand Prix"
    assert {"name": "drs", "unit": "state", "available": False} in body["channels"]
    assert {sample["drs"] for sample in body["car"]} == {None}
    assert "The source publishes no DRS values for this lap." in body["notes"]


def test_lap_one_of_a_race_is_a_standing_start_with_negative_distances_before_the_line(api):
    _, transport = trace_transport(drs=None)

    body = api(transport).get(f"{RACE_TRACE_URL}/NOR/1", params={"session": "R"}).json()

    assert "standing_start" in body["labels"]
    assert body["position"][0]["distance_m"] < 0 and body["position"][0]["t_s"] < 0


@pytest.mark.parametrize("url, session, code, text", [
    ("/api/sessions/2022/Japanese Grand Prix/lap-traces/VER/2", "Q", 422, "2023 onwards"),
    (f"{TRACE_URL}/VER/2", "Practice 3", 422, "Practice sessions are not supported yet"),
    ("/api/sessions/2025/Atlantis Grand Prix/lap-traces/VER/2", "Q", 404, "No OpenF1 meeting"),
])
def test_trace_route_maps_selection_errors(api, url, session, code, text):
    _, transport = trace_transport()

    response = api(transport).get(url, params={"session": session})

    assert response.status_code == code and text in response.json()["detail"]


def test_trace_route_answers_503_naming_openf1_when_it_fails(api):
    _, transport = trace_transport(failing={"car_data"})

    response = api(transport).get(f"{TRACE_URL}/VER/2", params={"session": "Q"})

    assert response.status_code == 503
    assert "OpenF1" in response.json()["detail"] and "502" in response.json()["detail"]


def test_a_finished_trace_on_a_track_with_corners_is_served_from_disk_after_a_restart(api):
    _, transport = trace_transport()
    first = api(transport).get(f"{TRACE_URL}/VER/2", params={"session": "Q"})
    assert (api.cache_dir / TRACE_FILE).exists()

    api.restart()
    client = api(refuse_everything)
    again = client.get(f"{TRACE_URL}/VER/2", params={"session": "Q"})
    alias = client.get(f"{TRACE_URL}/ver/2", params={"session": "Qualifying"})

    assert again.status_code == 200 and again.json() == first.json()
    assert alias.json() == first.json()


def test_a_trace_on_a_track_without_corners_stays_in_memory_and_gains_them_on_a_rebuild(api):
    _, transport = trace_transport(circuit=503)
    client = api(transport)

    outage = client.get(f"{TRACE_URL}/VER/2", params={"session": "Q"}).json()

    assert {event["corner"] for event in outage["events"]} == {None}
    assert "no event names a corner" in outage["data_source"]
    assert not (api.cache_dir / TRACE_FILE).exists()

    transport.circuit = oval_session()[2]  # MultiViewer is back
    api.clock["now"] += 300
    assert client.get(f"{TRACE_URL}/VER/2", params={"session": "Q"}).json() == outage  # still within 10 minutes

    api.clock["now"] += 301
    rebuilt = client.get(f"{TRACE_URL}/VER/2", params={"session": "Q"}).json()

    assert {event["corner"] for event in rebuilt["events"]} - {None}
    assert rebuilt["position"] == outage["position"]  # the same samples and distances, now with corners
    assert (api.cache_dir / TRACE_FILE).exists()
