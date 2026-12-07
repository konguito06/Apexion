"""OpenF1 client tests. A fake transport stands in for the network and a fake clock for real waiting."""
import hashlib
import json
import threading
import urllib.error
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app import f1_account, openf1


class FakeClock:
    def __init__(self):
        self.now = 0.0
        self.sleeps = []

    def __call__(self):
        return self.now

    def sleep(self, seconds):
        self.sleeps.append(round(seconds, 6))
        self.now += seconds


class FakeTransport:
    """Answers from a queue of scripted responses (or a callable), recording every call."""

    def __init__(self, *responses, clock=None):
        self.responses = list(responses)
        self.calls = []
        self.clock = clock

    def __call__(self, url, headers, timeout):
        self.calls.append({"url": url, "headers": dict(headers), "at": self.clock() if self.clock else None})
        item = self.responses.pop(0) if len(self.responses) > 1 else self.responses[0]
        if callable(item):
            item = item(url)
        if isinstance(item, BaseException):
            raise item
        return item


def ok(payload):
    return openf1.Response(200, {"content-type": "application/json"}, json.dumps(payload).encode())


def status(code, payload=None, headers=None):
    return openf1.Response(code, headers or {}, json.dumps(payload or {"detail": f"status {code}"}).encode())


def make_client(transport, clock=None, **kwargs):
    clock = clock or FakeClock()
    return openf1.OpenF1Client(transport=transport, clock=clock, sleep=clock.sleep, jitter=lambda: 0.0, **kwargs)


# 2.1 GET helper ------------------------------------------------------------------------------------------


def test_get_sends_only_a_generic_user_agent_and_no_credentials(monkeypatch):
    monkeypatch.setenv("F1_USERNAME", "someone@example.com")
    monkeypatch.setenv("F1_PASSWORD", "secret")
    transport = FakeTransport(ok([{"session_key": 9161}]))

    assert make_client(transport).get("sessions", {"session_key": 9161}) == [{"session_key": 9161}]

    headers = transport.calls[0]["headers"]
    assert set(headers) == {"User-Agent", "Accept"}
    assert headers["User-Agent"].startswith("Apexion/")
    sent = json.dumps(transport.calls[0]).lower()
    assert "someone" not in sent and "secret" not in sent and "authorization" not in sent


def test_build_url_writes_filter_operators_unencoded_and_encodes_values():
    url = openf1.build_url("location", [("session_key", 9161), ("driver_number", 1),
                                        ("date>=", "2023-09-16T13:03:35.200+00:00"), ("date<", "2023-09-16T13:05:00+00:00")])
    assert url == ("https://api.openf1.org/v1/location?session_key=9161&driver_number=1"
                   "&date>=2023-09-16T13:03:35.200%2B00:00&date<2023-09-16T13:05:00%2B00:00")


def test_sequential_calls_are_spaced_by_the_shared_limiter():
    clock = FakeClock()
    transport = FakeTransport(ok([]), clock=clock)
    client = make_client(transport, clock)

    for index in range(10):
        client.get("laps", {"session_key": index})

    times = [call["at"] for call in transport.calls]
    assert all(later - earlier >= 0.4 - 1e-9 for earlier, later in zip(times, times[1:]))
    # Never more than 3 requests inside any one-second window.
    assert all(times[index + 3] - times[index] >= 1.0 for index in range(len(times) - 3))


def test_burst_of_ten_concurrent_requests_is_queued_no_faster_than_three_per_second():
    clock = FakeClock()  # frozen: every thread reserves at the same instant
    limiter = openf1.RateLimiter(openf1.REQUESTS_PER_SECOND, clock, clock.sleep)
    waits, guard, start = [], threading.Lock(), threading.Barrier(10)

    def reserve():
        start.wait()
        wait = limiter.reserve()
        with guard:
            waits.append(round(wait, 6))

    threads = [threading.Thread(target=reserve) for _ in range(10)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(5)

    slots = sorted(waits)
    assert slots == [round(index * 0.4, 6) for index in range(10)]
    assert all(slots[index + 3] - slots[index] >= 1.0 for index in range(len(slots) - 3))


def test_rate_limited_once_then_success_retries_with_backoff():
    clock = FakeClock()
    transport = FakeTransport(status(429, {"detail": "Max 3 requests/second"}), ok([{"lap_number": 1}]), clock=clock)

    assert make_client(transport, clock).get("laps", {"session_key": 1}) == [{"lap_number": 1}]
    assert len(transport.calls) == 2
    assert clock.sleeps == [0.5]


def test_retry_after_header_sets_the_delay():
    clock = FakeClock()
    transport = FakeTransport(status(429, headers={"retry-after": "2"}), ok([]), clock=clock)

    make_client(transport, clock).get("laps")

    assert clock.sleeps == [2.0]
    assert transport.calls[1]["at"] - transport.calls[0]["at"] == pytest.approx(2.0)


def test_retry_after_is_capped():
    clock = FakeClock()
    transport = FakeTransport(status(503, headers={"retry-after": "3600"}), ok([]), clock=clock)
    make_client(transport, clock).get("laps")
    assert clock.sleeps == [openf1.MAX_RETRY_AFTER_SECONDS]


def test_network_error_and_server_error_are_retried():
    clock = FakeClock()
    transport = FakeTransport(urllib.error.URLError("connection refused"), status(502), ok([1]), clock=clock)

    assert make_client(transport, clock).get("laps") == [1]
    assert len(transport.calls) == 3
    assert clock.sleeps == [0.5, 1.0]


def test_openf1_error_after_three_failed_retries():
    clock = FakeClock()
    transport = FakeTransport(status(503, {"detail": "Service Unavailable"}), clock=clock)

    with pytest.raises(openf1.OpenF1Error) as error:
        make_client(transport, clock).get("laps")

    assert len(transport.calls) == 4  # the first attempt plus three retries
    assert clock.sleeps == [0.5, 1.0, 2.0]
    assert "OpenF1" in str(error.value) and "503" in str(error.value)


def test_client_error_is_not_retried_and_names_openf1():
    transport = FakeTransport(status(401, {"detail": "Live F1 session in progress"}))

    with pytest.raises(openf1.OpenF1Error, match="OpenF1 rejected the request.*Live F1 session"):
        make_client(transport).get("laps")
    assert len(transport.calls) == 1


def test_no_results_is_an_empty_list():
    transport = FakeTransport(status(404, {"detail": "No results found."}))
    assert make_client(transport).get("sessions", {"year": 2030}) == []


def test_invalid_json_is_an_openf1_error():
    transport = FakeTransport(openf1.Response(200, {}, b"<html>maintenance</html>"))
    with pytest.raises(openf1.OpenF1Error, match="OpenF1.*not valid JSON"):
        make_client(transport).get("laps")


def _blocking_transport(release):
    entered = threading.Event()

    def respond(url):
        entered.set()
        assert release.wait(5)
        return ok([{"url": url}])

    return FakeTransport(respond), entered


def _run_concurrently(client, count, call):
    results, errors = [], []

    def run():
        try:
            results.append(call())
        except Exception as exc:  # collected for the assertions
            errors.append(exc)

    threads = [threading.Thread(target=run) for _ in range(count)]
    for thread in threads:
        thread.start()
    return threads, results, errors


def _wait_for_waiters(client, url, count):
    for _ in range(500):
        with client._inflight_guard:
            call = client._inflight.get(url)
            if call is not None and call.waiters == count:
                return
        threading.Event().wait(0.01)
    raise AssertionError("waiters did not join the in-flight call")


def test_identical_in_flight_requests_share_one_call():
    release = threading.Event()
    transport, entered = _blocking_transport(release)
    client = make_client(transport)
    url = openf1.build_url("laps", {"session_key": 7})

    threads, results, errors = _run_concurrently(client, 5, lambda: client.get("laps", {"session_key": 7}))
    assert entered.wait(5)
    _wait_for_waiters(client, url, 4)
    release.set()
    for thread in threads:
        thread.join(5)

    assert errors == []
    assert len(transport.calls) == 1
    assert len(results) == 5 and all(result is results[0] for result in results)


def test_in_flight_failure_is_shared_instead_of_retried_by_every_waiter():
    release = threading.Event()
    entered = threading.Event()

    def respond(url):
        entered.set()
        assert release.wait(5)
        return status(400, {"detail": "bad filter"})

    transport = FakeTransport(respond)
    client = make_client(transport)
    url = openf1.build_url("laps")

    threads, results, errors = _run_concurrently(client, 3, lambda: client.get("laps"))
    assert entered.wait(5)
    _wait_for_waiters(client, url, 2)
    release.set()
    for thread in threads:
        thread.join(5)

    assert results == [] and len(errors) == 3
    assert all(isinstance(error, openf1.OpenF1Error) for error in errors)
    assert len(transport.calls) == 1


# 2.2 Caching ---------------------------------------------------------------------------------------------

NOW = datetime(2026, 12, 7, 12, 0, tzinfo=timezone.utc)


def session_ref(session_key=9161, ended=timedelta(days=2)):
    return SimpleNamespace(session_key=session_key, date_end=None if ended is None else NOW - ended)


def caching_client(transport, tmp_path, clock=None):
    return make_client(transport, clock, cache_dir=tmp_path, now=lambda: NOW)


def refuse(url):
    raise AssertionError(f"unexpected OpenF1 request: {url}")


def test_finished_session_is_served_from_disk_after_a_restart(tmp_path):
    laps = [{"driver_number": 1, "lap_number": 2, "lap_duration": 103.563}]
    before = caching_client(FakeTransport(ok(laps)), tmp_path)
    assert before.session_get(session_ref(), "laps", {"driver_number": 1}) == laps

    files = list((tmp_path / "9161").glob("*.json"))
    assert len(files) == 1 and not list((tmp_path / "9161").glob("*.tmp"))

    offline = FakeTransport(refuse)
    after_restart = caching_client(offline, tmp_path)
    assert after_restart.session_get(session_ref(), "laps", {"driver_number": 1}) == laps
    assert offline.calls == []


def test_recent_session_is_kept_in_memory_for_sixty_seconds_and_not_written_to_disk(tmp_path):
    clock = FakeClock()
    transport = FakeTransport(ok([{"lap_number": 1}]), clock=clock)
    client = caching_client(transport, tmp_path, clock)
    recent = session_ref(ended=timedelta(hours=3))

    client.session_get(recent, "laps")
    client.session_get(recent, "laps")
    assert len(transport.calls) == 1
    assert not any(tmp_path.rglob("*"))

    clock.now += 61
    client.session_get(recent, "laps")
    assert len(transport.calls) == 2
    assert not any(tmp_path.rglob("*"))


@pytest.mark.parametrize("ended", [None, timedelta(hours=-1), timedelta(hours=23, minutes=59)])
def test_unfinished_or_just_finished_sessions_are_not_written_to_disk(tmp_path, ended):
    client = caching_client(FakeTransport(ok([])), tmp_path)
    client.session_get(session_ref(ended=ended), "laps")
    assert not any(tmp_path.rglob("*"))


def test_half_written_or_foreign_cache_files_are_ignored_and_replaced(tmp_path):
    session = session_ref()
    url = openf1.build_url("laps", [("session_key", 9161)])
    path = tmp_path / "9161" / f"{hashlib.sha1(url.encode()).hexdigest()}.json"
    path.parent.mkdir(parents=True)
    path.write_text('{"url": "' + url + '", "data": [{"lap_num')  # cut off mid-write
    (path.parent / f".{path.stem}.abc.tmp").write_text("[")  # a leftover temporary file

    transport = FakeTransport(ok([{"lap_number": 1}]))
    client = caching_client(transport, tmp_path)
    assert client.session_get(session, "laps") == [{"lap_number": 1}]
    assert len(transport.calls) == 1
    assert json.loads(path.read_text()) == {"url": url, "data": [{"lap_number": 1}]}

    path.write_text(json.dumps({"url": "https://example.com/other", "data": ["wrong"]}))
    assert caching_client(FakeTransport(ok([{"lap_number": 2}])), tmp_path).session_get(session, "laps") == [{"lap_number": 2}]


def test_failed_disk_write_leaves_no_partial_file_and_still_returns_data(tmp_path, monkeypatch):
    def broken_replace(source, target):
        raise OSError("disk full")

    monkeypatch.setattr(openf1.os, "replace", broken_replace)
    transport = FakeTransport(ok([{"lap_number": 1}]))
    client = caching_client(transport, tmp_path)

    assert client.session_get(session_ref(), "laps") == [{"lap_number": 1}]
    assert client.session_get(session_ref(), "laps") == [{"lap_number": 1}]  # from memory instead
    assert len(transport.calls) == 1
    assert [p for p in tmp_path.rglob("*") if p.is_file()] == []


# 2.3 Session resolution ----------------------------------------------------------------------------------

FIXTURES = Path(__file__).parent / "fixtures" / "openf1"


def fixture_response(url):
    """Answers /meetings and /sessions year lists from the recorded fixtures (trimmed to a few meetings)."""
    endpoint, query = url.removeprefix(openf1.BASE_URL + "/").split("?")
    path = FIXTURES / f"{endpoint}_{dict(part.split('=') for part in query.split('&'))['year']}.json"
    return ok(json.loads(path.read_text())) if path.exists() else status(404, {"detail": "No results found."})


def fixture_transport():
    return FakeTransport(fixture_response)


def resolver(tmp_path, schedule=None, transport=None):
    transport = transport or fixture_transport()
    return make_client(transport, cache_dir=tmp_path, now=lambda: NOW, schedule=schedule or (lambda year: [])), transport


def test_2026_race_resolves(tmp_path):
    client, _ = resolver(tmp_path)

    session = client.resolve(2026, "Las Vegas Grand Prix", "Race")

    assert session.session_key == 11420 and session.meeting_key == 1300
    assert session.session_name == "Race" and session.circuit_key == 152
    assert session.date_end == datetime(2026, 11, 22, 6, 0, tzinfo=timezone.utc)


@pytest.mark.parametrize("requested", ["Sprint Qualifying", "Sprint Shootout", "SQ", "SS", "sprint shootout"])
def test_2023_sprint_shootout_resolves(tmp_path, requested):
    client, _ = resolver(tmp_path)
    session = client.resolve(2023, "Austrian Grand Prix", requested)
    assert session.session_key == 9282


def test_sprint_qualifying_matches_a_session_openf1_calls_sprint_shootout(tmp_path):
    rows = json.loads((FIXTURES / "sessions_2023.json").read_text())
    renamed = [{**row, "session_name": "Sprint Shootout"} if row["session_name"] == "Sprint Qualifying" else row for row in rows]
    meetings = json.loads((FIXTURES / "meetings_2023.json").read_text())
    transport = FakeTransport(lambda url: ok(meetings if "/meetings?" in url else renamed))
    client, _ = resolver(tmp_path, transport=transport)

    session = client.resolve(2023, "Belgian Grand Prix", "Sprint Qualifying")

    assert session.session_key == 9286 and session.session_name == "Sprint Shootout"


@pytest.mark.parametrize("requested, key", [(None, 9094), ("R", 9094), ("race", 9094), ("Q", 9090), ("Qualifying", 9090)])
def test_session_codes_and_names_resolve_with_race_as_default(tmp_path, requested, key):
    client, _ = resolver(tmp_path)
    assert client.resolve(2023, "Monaco Grand Prix", requested).session_key == key


def test_sprint_resolves_by_name_although_openf1_types_it_as_a_race(tmp_path):
    client, _ = resolver(tmp_path)
    session = client.resolve(2023, "Belgian Grand Prix", "S")
    assert session.session_key == 9140 and session.session_type == "Race"


@pytest.mark.parametrize("event", ["Sao Paulo Grand Prix", "são paulo grand prix", "São-Paulo Grand Prix!", "  SÃO PAULO   GRAND PRIX "])
def test_event_names_ignore_case_accents_and_punctuation(tmp_path, event):
    client, _ = resolver(tmp_path)
    assert client.resolve(2023, event, "R").meeting_key == 1224


def test_season_before_2023_is_rejected_without_contacting_openf1(tmp_path):
    client, transport = resolver(tmp_path)

    with pytest.raises(openf1.UnsupportedSelectionError, match="2023 onwards") as error:
        client.resolve(2022, "Monaco Grand Prix", "R")

    assert error.value.status_code == 422
    assert transport.calls == []


@pytest.mark.parametrize("requested", ["Practice 1", "Practice 3", "FP2", "practice"])
def test_practice_is_not_supported_yet(tmp_path, requested):
    client, transport = resolver(tmp_path)
    with pytest.raises(openf1.UnsupportedSelectionError, match="Practice sessions are not supported yet") as error:
        client.resolve(2026, "Las Vegas Grand Prix", requested)
    assert error.value.status_code == 422
    assert transport.calls == []


@pytest.mark.parametrize("requested", ["Day 1", "Warm up", "Q4"])
def test_unknown_session_value_is_rejected(tmp_path, requested):
    client, _ = resolver(tmp_path)
    with pytest.raises(openf1.UnsupportedSelectionError, match="Unknown session") as error:
        client.resolve(2026, "Las Vegas Grand Prix", requested)
    assert error.value.status_code == 422


def test_unknown_event_is_not_found(tmp_path):
    client, _ = resolver(tmp_path)
    with pytest.raises(openf1.NotFoundError, match="Atlantis Grand Prix") as error:
        client.resolve(2026, "Atlantis Grand Prix", "R")
    assert error.value.status_code == 404


def test_session_the_weekend_did_not_hold_is_not_found(tmp_path):
    client, _ = resolver(tmp_path)
    with pytest.raises(openf1.NotFoundError, match="did not hold a Sprint session") as error:
        client.resolve(2023, "Monaco Grand Prix", "Sprint")
    assert error.value.status_code == 404


def test_cancelled_weekend_is_not_found(tmp_path):
    client, _ = resolver(tmp_path)
    with pytest.raises(openf1.NotFoundError, match="cancelled"):
        client.resolve(2023, "Emilia Romagna Grand Prix", "R")


def test_relocated_event_prefers_the_meeting_that_was_held(tmp_path):
    client, _ = resolver(tmp_path)
    session = client.resolve(2026, "Bahrain Grand Prix", "R")
    assert session.meeting_key == 1308 and session.location == "Kuala Lumpur"


def test_location_and_date_fallback_when_the_name_differs(tmp_path):
    schedule = [{"name": "Grand Prix de Monte-Carlo", "location": "Monte Carlo", "date": "2026-06-07"}]
    client, _ = resolver(tmp_path, schedule=lambda year: schedule)

    assert client.resolve(2026, "Grand Prix de Monte-Carlo", "Q").session_key == 11295


def test_location_fallback_needs_a_date_within_the_weekend(tmp_path):
    schedule = [{"name": "Grand Prix de Monte-Carlo", "location": "Monte Carlo", "date": "2026-06-21"}]
    client, _ = resolver(tmp_path, schedule=lambda year: schedule)

    with pytest.raises(openf1.NotFoundError):
        client.resolve(2026, "Grand Prix de Monte-Carlo", "R")


def test_schedule_is_only_consulted_when_the_name_does_not_match(tmp_path):
    def schedule(year):
        raise AssertionError("schedule lookup not needed")

    client, _ = resolver(tmp_path, schedule=schedule)
    assert client.resolve(2026, "Belgian Grand Prix", "R").meeting_key == 1290


def test_past_year_lists_are_cached_on_disk_and_the_current_year_in_memory(tmp_path):
    client, transport = resolver(tmp_path)
    client.resolve(2023, "Monaco Grand Prix", "R")
    client.resolve(2026, "Monaco Grand Prix", "R")
    client.resolve(2026, "Belgian Grand Prix", "R")

    assert len(list((tmp_path / "year-2023").glob("*.json"))) == 2
    assert not (tmp_path / "year-2026").exists()
    assert len(transport.calls) == 4  # meetings and sessions once per year

    restarted, offline = resolver(tmp_path, transport=FakeTransport(refuse))
    assert restarted.resolve(2023, "Monaco Grand Prix", "R").session_key == 9094
    assert offline.calls == []


def test_resolution_reports_openf1_failure_as_openf1_error(tmp_path):
    client, _ = resolver(tmp_path, transport=FakeTransport(status(503)))
    with pytest.raises(openf1.OpenF1Error, match="OpenF1"):
        client.resolve(2026, "Las Vegas Grand Prix", "R")


# 2.4 Route helper (through a test-only route; the public app gets no new route here) --------------------


def probe_app():
    from fastapi import FastAPI

    from app.main import openf1_response

    test_app = FastAPI()

    @test_app.get("/api/sessions/{year}/{event}/openf1-probe")
    def probe(year: int, event: str, session: str = "R", driver: str | None = None):
        def build(resolved):
            if driver == "99":
                raise openf1.NotFoundError("No driver 99 in this session")
            return {"session_key": resolved.session_key, "session_name": resolved.session_name}

        return openf1_response(year, event, session, build)

    return TestClient(test_app)


@pytest.fixture
def shared_client(monkeypatch, tmp_path):
    """Installs a fixture-backed client as the app's shared OpenF1 client."""

    def install(transport=None):
        client, transport = resolver(tmp_path, transport=transport)
        monkeypatch.setattr(openf1, "_default", client)
        return transport

    return install


def test_route_success_names_openf1_as_provider(shared_client):
    shared_client()
    response = probe_app().get("/api/sessions/2026/Las Vegas Grand Prix/openf1-probe", params={"session": "Race"})

    assert response.status_code == 200
    body = response.json()
    assert body["session_key"] == 11420
    assert body["provider"] == "OpenF1"
    assert "OpenF1" in body["data_source"] and "unofficial public" in body["data_source"] and "timing data" in body["data_source"]


def test_route_default_session_is_the_race(shared_client):
    shared_client()
    assert probe_app().get("/api/sessions/2023/Monaco Grand Prix/openf1-probe").json()["session_key"] == 9094


def test_route_answers_2023_sprint_shootout(shared_client):
    shared_client()
    body = probe_app().get("/api/sessions/2023/Austrian Grand Prix/openf1-probe", params={"session": "Sprint Qualifying"}).json()
    assert body["session_key"] == 9282


@pytest.mark.parametrize("path, session, code, text", [
    ("/api/sessions/2022/Monaco Grand Prix/openf1-probe", "R", 422, "2023 onwards"),
    ("/api/sessions/2026/Las Vegas Grand Prix/openf1-probe", "Practice 1", 422, "Practice sessions are not supported yet"),
    ("/api/sessions/2026/Las Vegas Grand Prix/openf1-probe", "Warm up", 422, "Unknown session"),
    ("/api/sessions/2026/Atlantis Grand Prix/openf1-probe", "R", 404, "No OpenF1 meeting"),
    ("/api/sessions/2023/Monaco Grand Prix/openf1-probe", "Sprint", 404, "did not hold"),
])
def test_route_maps_selection_errors_to_string_details(shared_client, path, session, code, text):
    shared_client()
    response = probe_app().get(path, params={"session": session})

    assert response.status_code == code
    assert isinstance(response.json()["detail"], str) and text in response.json()["detail"]
    assert "provider" not in response.json()


def test_route_maps_not_found_raised_while_building_to_404(shared_client):
    shared_client()
    response = probe_app().get("/api/sessions/2026/Las Vegas Grand Prix/openf1-probe", params={"driver": "99"})
    assert response.status_code == 404 and response.json()["detail"] == "No driver 99 in this session"


def test_route_responds_503_naming_openf1_when_it_keeps_failing(shared_client):
    transport = shared_client(FakeTransport(status(502, {"detail": "Bad Gateway"})))

    response = probe_app().get("/api/sessions/2026/Las Vegas Grand Prix/openf1-probe")

    assert response.status_code == 503
    assert isinstance(response.json()["detail"], str)
    assert "OpenF1" in response.json()["detail"] and "502" in response.json()["detail"]
    assert len(transport.calls) == 4


def test_route_succeeds_after_temporary_rate_limiting(shared_client):
    transport = shared_client(FakeTransport(status(429, {"detail": "Max 3 requests/second"}), fixture_response))

    response = probe_app().get("/api/sessions/2026/Las Vegas Grand Prix/openf1-probe")

    assert response.status_code == 200 and response.json()["session_key"] == 11420
    assert len(transport.calls) == 3  # meetings (429, then 200) and sessions


def test_route_needs_no_f1_account(shared_client, monkeypatch):
    monkeypatch.delenv("F1_USERNAME", raising=False)
    monkeypatch.delenv("F1_PASSWORD", raising=False)
    transport = shared_client()

    monkeypatch.setattr(f1_account.f1account, "token_manager", None)  # nobody has signed in

    response = probe_app().get("/api/sessions/2025/Japanese Grand Prix/openf1-probe", params={"session": "Q"})

    assert response.status_code == 200 and response.json()["session_key"] == 10002
    assert all(set(call["headers"]) == {"User-Agent", "Accept"} for call in transport.calls)


def test_route_helper_appends_a_builders_own_data_source_to_openf1s(shared_client):
    from app.main import openf1_response

    shared_client()
    body = openf1_response(2026, "Las Vegas Grand Prix", "R", lambda resolved: {"data_source": "Built from laps."})

    assert body["data_source"] == f"{openf1.DATA_SOURCE}. Built from laps." and body["provider"] == "OpenF1"


def test_route_helper_serves_a_cached_payload_without_resolving_the_session(shared_client):
    from app.main import openf1_response

    transport = shared_client()

    def build(resolved):
        raise AssertionError("a cached payload needs no build")

    body = openf1_response(2026, "Las Vegas Grand Prix", "R", build, cached=lambda: {"stored": True})

    assert body["stored"] is True and body["provider"] == "OpenF1"
    assert transport.calls == []
