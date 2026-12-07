"""Lap catalogue and lap trace routes, served offline from OpenF1-shaped fixtures. Nothing touches the network."""
import json
from datetime import datetime, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from openf1_fake import FIXTURES, TODAY, FakeOpenF1, offline_client, offline_multiviewer, refuse_everything

from app import lap_traces, openf1, track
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
