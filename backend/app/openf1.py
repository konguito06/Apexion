"""OpenF1 client: account-free public timing data for 2023 onwards.

Every request to api.openf1.org goes through one ``OpenF1Client``. It sends only a generic User-Agent (no F1
account token, credential or user data), keeps all users together under OpenF1's limit of 3 requests per second,
retries temporary failures and lets identical requests that are in flight at the same time share one call.

Caching: responses for a session that ended more than 24 hours ago are written to
``backend/.cache/openf1/<session_key>/<sha1(url)>.json`` (temporary file, then ``os.replace``) and served from there,
also after a restart. Everything else is kept in memory for 60 seconds and never written to disk.

Session resolution maps the app's ``year``, ``event`` (schedule name) and ``session`` to one OpenF1 session using
the year's ``/meetings`` and ``/sessions`` lists: past years are cached on disk, the current year in memory for
10 minutes.

Returned JSON is shared between callers: treat it as read-only.
"""
from __future__ import annotations

import email.utils
import hashlib
import http.client
import json
import os
import random
import re
import tempfile
import threading
import time
import unicodedata
import urllib.error
import urllib.request
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, NamedTuple, Protocol
from urllib.parse import quote

BASE_URL = "https://api.openf1.org/v1"
USER_AGENT = "Apexion/0.1.0 (educational, non-commercial)"
REQUESTS_PER_SECOND = 2.5  # headroom under OpenF1's 3 requests per second
MAX_RETRIES = 3
BACKOFF_BASE_SECONDS = 0.5
MAX_JITTER_SECONDS = 0.25
MAX_RETRY_AFTER_SECONDS = 30.0
TIMEOUT_SECONDS = 30.0
DEFAULT_CACHE_DIR = Path(__file__).resolve().parents[1] / ".cache" / "openf1"
MEMORY_TTL_SECONDS = 60.0
FINISHED_AFTER = timedelta(hours=24)  # a session's data is final this long after it ended
YEAR_LIST_TTL_SECONDS = 600.0  # the current season's lists gain sessions as the year goes on
FIRST_SEASON = 2023
EVENT_DATE_TOLERANCE = timedelta(days=3)

PROVIDER = "OpenF1"
DATA_SOURCE = "OpenF1 (api.openf1.org): unofficial public F1 timing data"

# App session values → the OpenF1 session names that can hold them. OpenF1 has called the sprint's own
# qualifying both "Sprint Shootout" and "Sprint Qualifying", so either app name accepts either.
SESSION_CODES = {"Q": "Qualifying", "SQ": "Sprint Qualifying", "S": "Sprint", "R": "Race"}
_SESSION_ALIASES = {
    "q": "Q", "qualifying": "Q",
    "sq": "SQ", "ss": "SQ", "sprint qualifying": "SQ", "sprint shootout": "SQ",
    "s": "S", "sprint": "S",
    "r": "R", "race": "R",
}
_OPENF1_SESSION_NAMES = {
    "Q": ("qualifying",), "SQ": ("sprint qualifying", "sprint shootout"), "S": ("sprint",), "R": ("race",),
}
_PRACTICE = re.compile(r"^(free )?(practice|fp|p)( ?\d)?$")

# Filter operators OpenF1 accepts after a field name, e.g. ("date>=", "2024-05-26T13:00:00+00:00").
_OPERATORS = (">=", "<=", ">", "<")


class OpenF1Error(RuntimeError):
    """OpenF1 could not provide the data (outage, rate limit after retries, rejected request, bad payload).

    The message always names OpenF1 and gives the reason, so routes can pass it on as the 503 ``detail``.
    """


class SessionRef(Protocol):
    """What the cache needs to know about a session (``OpenF1Session`` satisfies it)."""

    session_key: int
    date_end: datetime | None


_MISS = object()


class SelectionError(Exception):
    """The app's selection cannot be served from OpenF1. ``status_code`` is the HTTP status routes should use."""

    status_code = 422


class UnsupportedSelectionError(SelectionError):
    status_code = 422


class NotFoundError(SelectionError):
    status_code = 404


@dataclass(frozen=True)
class OpenF1Session:
    """One resolved OpenF1 session. ``session_name`` is OpenF1's own name (e.g. "Sprint Shootout")."""

    session_key: int
    meeting_key: int
    year: int
    session_name: str
    session_type: str | None
    meeting_name: str
    location: str | None
    country_name: str | None
    circuit_key: int | None
    circuit_short_name: str | None
    date_start: datetime | None
    date_end: datetime | None


class Response(NamedTuple):
    status: int
    headers: Mapping[str, str]  # lower-case header names
    body: bytes


Transport = Callable[[str, Mapping[str, str], float], Response]
"""Performs one GET. Returns any HTTP status as a ``Response``; raises ``OSError`` for network failures."""


def urllib_transport(url: str, headers: Mapping[str, str], timeout: float) -> Response:
    request = urllib.request.Request(url, headers=dict(headers), method="GET")
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return Response(response.status, _lower(response.headers.items()), response.read())
    except urllib.error.HTTPError as exc:
        try:
            body = exc.read()
        except Exception:
            body = b""
        return Response(exc.code, _lower(exc.headers.items() if exc.headers else ()), body)


def _lower(items: Iterable[tuple[str, str]]) -> dict[str, str]:
    return {str(key).lower(): str(value) for key, value in items}


def build_url(endpoint: str, params: Mapping[str, Any] | Iterable[tuple[str, Any]] | None = None,
              base_url: str = BASE_URL) -> str:
    """``build_url("laps", [("session_key", 9161), ("lap_number<=", 3)])`` → ``.../laps?session_key=9161&lap_number<=3``.

    A key may end with an OpenF1 filter operator (``>``, ``<``, ``>=``, ``<=``); it is written unencoded.
    """
    items = list(params.items() if isinstance(params, Mapping) else params or ())
    parts = []
    for key, value in items:
        key = str(key)
        operator = next((op for op in _OPERATORS if key.endswith(op)), None)
        value = quote(str(value), safe=":")
        if operator:
            parts.append(f"{quote(key[: -len(operator)], safe='')}{operator}{value}")
        else:
            parts.append(f"{quote(key, safe='')}={value}")
    url = f"{base_url.rstrip('/')}/{endpoint.strip('/')}"
    return f"{url}?{'&'.join(parts)}" if parts else url


class RateLimiter:
    """Spaces calls at least ``1 / rate`` seconds apart across all threads (a token bucket holding one token).

    A bucket that holds one token never allows a burst, so 2.5 per second can never become more than 3 in any
    one-second window.
    """

    def __init__(self, rate: float, clock: Callable[[], float] = time.monotonic,
                 sleep: Callable[[float], None] = time.sleep):
        self._interval = 1.0 / rate
        self._clock = clock
        self._sleep = sleep
        self._next: float | None = None
        self._lock = threading.Lock()

    def reserve(self) -> float:
        """Book the next free slot and return how long the caller must wait for it."""
        with self._lock:
            now = self._clock()
            start = now if self._next is None or self._next <= now else self._next
            self._next = start + self._interval
            return start - now

    def acquire(self) -> None:
        wait = self.reserve()
        if wait > 0:
            self._sleep(wait)


@dataclass
class _Call:
    done: threading.Event = field(default_factory=threading.Event)
    result: Any = None
    error: BaseException | None = None
    waiters: int = 0


class OpenF1Client:
    """Thread-safe OpenF1 access. Production code uses the shared ``default_client()``.

    ``transport``, ``clock`` (monotonic seconds), ``sleep`` and ``jitter`` are injectable so tests need no
    network and no real waiting.
    """

    def __init__(self, *, base_url: str = BASE_URL, transport: Transport | None = None,
                 clock: Callable[[], float] = time.monotonic, sleep: Callable[[float], None] = time.sleep,
                 now: Callable[[], datetime] | None = None, jitter: Callable[[], float] | None = None,
                 rate: float = REQUESTS_PER_SECOND, max_retries: int = MAX_RETRIES,
                 timeout: float = TIMEOUT_SECONDS, cache_dir: Path | str = DEFAULT_CACHE_DIR,
                 schedule: Callable[[int], list[dict]] | None = None):
        self.base_url = base_url
        self._transport = transport or urllib_transport
        self._clock = clock
        self._sleep = sleep
        self._now = now or (lambda: datetime.now(timezone.utc))
        self._jitter = jitter or (lambda: random.uniform(0, MAX_JITTER_SECONDS))
        self._limiter = RateLimiter(rate, clock, sleep)
        self._max_retries = max_retries
        self._timeout = timeout
        self._inflight: dict[str, _Call] = {}
        self._inflight_guard = threading.Lock()
        self.cache_dir = Path(cache_dir)
        self._memory: dict[str, tuple[float, Any]] = {}
        self._memory_guard = threading.Lock()
        self._schedule = schedule or _app_schedule

    @property
    def headers(self) -> dict[str, str]:
        # Deliberately nothing else: no F1 token, cookie, credential or user data ever goes to OpenF1.
        return {"User-Agent": USER_AGENT, "Accept": "application/json"}

    def get(self, endpoint: str, params: Mapping[str, Any] | Iterable[tuple[str, Any]] | None = None, *,
            disk_dir: str | None = None, memory_ttl: float = MEMORY_TTL_SECONDS) -> Any:
        """GET an OpenF1 endpoint and return the decoded JSON (``[]`` when OpenF1 finds no rows).

        With ``disk_dir`` the response is stored under ``cache_dir/disk_dir`` and served from disk afterwards;
        without it, it is kept in memory for ``memory_ttl`` seconds only.
        """
        url = build_url(endpoint, params, self.base_url)
        cached = self._cached(url, disk_dir)
        if cached is not _MISS:
            return cached

        def load():
            # Re-check: a call that finished just before this one became the leader may have stored it.
            cached = self._cached(url, disk_dir)
            if cached is not _MISS:
                return cached
            data = self._fetch(url)
            self._store(url, data, disk_dir, memory_ttl)
            return data

        return self._single_flight(url, load)

    def session_get(self, session: SessionRef, endpoint: str,
                    params: Mapping[str, Any] | Iterable[tuple[str, Any]] | None = None) -> Any:
        """GET session data (``session_key`` is added first). Disk-cached once the session is final."""
        items = list(params.items() if isinstance(params, Mapping) else params or ())
        disk_dir = str(int(session.session_key)) if self.is_final(session.date_end) else None
        return self.get(endpoint, [("session_key", int(session.session_key)), *items], disk_dir=disk_dir)

    def is_final(self, date_end: datetime | None) -> bool:
        """True once a session ended more than 24 hours ago; a session without an end time never is."""
        return date_end is not None and self._now() - _aware(date_end) > FINISHED_AFTER

    # Session resolution --------------------------------------------------------------------------------

    def meetings(self, year: int) -> list[dict]:
        return self._year_list("meetings", year)

    def sessions(self, year: int) -> list[dict]:
        return self._year_list("sessions", year)

    def _year_list(self, endpoint: str, year: int) -> list[dict]:
        past = int(year) < self._now().year
        rows = self.get(endpoint, {"year": int(year)}, disk_dir=f"year-{int(year)}" if past else None,
                        memory_ttl=YEAR_LIST_TTL_SECONDS)
        if not isinstance(rows, list):
            raise OpenF1Error(f"OpenF1 returned an unexpected {endpoint} list for {year}.")
        return [row for row in rows if isinstance(row, dict)]

    def resolve(self, year: int, event: str, session: str | None = "R") -> OpenF1Session:
        """Map the app's selection to exactly one OpenF1 session.

        Raises ``UnsupportedSelectionError`` (422) for seasons before 2023, practice and unknown session values,
        ``NotFoundError`` (404) for an unknown event or a session the weekend did not hold, and ``OpenF1Error``
        when OpenF1 cannot be reached.
        """
        year = int(year)
        if year < FIRST_SEASON:
            raise UnsupportedSelectionError(
                f"OpenF1 data covers {FIRST_SEASON} onwards; the {year} season is not available here.")
        code = session_code(session)
        meeting = self._match_meeting(year, event, self.meetings(year))
        label = f"{meeting.get('meeting_name') or event} {year}"
        names = _OPENF1_SESSION_NAMES[code]
        candidates = [row for row in self.sessions(year)
                      if row.get("meeting_key") == meeting.get("meeting_key")
                      and normalise_name(row.get("session_name")) in names]
        held = sorted((row for row in candidates if not row.get("is_cancelled")),
                      key=lambda row: str(row.get("date_start") or ""))
        if not held:
            if meeting.get("is_cancelled"):
                raise NotFoundError(f"The {label} was cancelled, so OpenF1 has no data for it.")
            if candidates:
                raise NotFoundError(f"The {label} {SESSION_CODES[code]} was cancelled, so OpenF1 has no data for it.")
            raise NotFoundError(f"The {label} did not hold a {SESSION_CODES[code]} session.")
        return _session_from_row(held[0], meeting, year)

    def _match_meeting(self, year: int, event: str, meetings: list[dict]) -> dict:
        key = normalise_name(event)
        entry: list[dict | None] = []

        def schedule_entry() -> dict | None:
            if not entry:  # looked up at most once, and only when the name alone is not enough
                entry.append(next((row for row in self._schedule(year)
                                   if normalise_name(row.get("name")) == key), None))
            return entry[0]

        named = [row for row in meetings if key and normalise_name(row.get("meeting_name")) == key]
        if named:
            return _pick_meeting(named, schedule_entry)
        found = schedule_entry()
        event_date = _schedule_date(found)
        location = normalise_name((found or {}).get("location"))
        if location and event_date:
            nearby = [row for row in meetings
                      if location in {normalise_name(row.get("location")), normalise_name(row.get("circuit_short_name"))}
                      and _within_weekend(row, event_date)]
            if nearby:
                return _pick_meeting(nearby, schedule_entry)
        raise NotFoundError(f"No OpenF1 meeting in {year} matches the event '{event}'.")

    # Cache ---------------------------------------------------------------------------------------------

    def _cache_path(self, url: str, disk_dir: str) -> Path:
        return self.cache_dir / disk_dir / f"{hashlib.sha1(url.encode()).hexdigest()}.json"

    def _cached(self, url: str, disk_dir: str | None) -> Any:
        if disk_dir is not None:
            data = self._read_disk(url, self._cache_path(url, disk_dir))
            if data is not _MISS:
                return data
        with self._memory_guard:
            entry = self._memory.get(url)
            if entry is not None and entry[0] > self._clock():
                return entry[1]
        return _MISS

    def _store(self, url: str, data: Any, disk_dir: str | None, memory_ttl: float) -> None:
        if disk_dir is not None and self._write_disk(url, self._cache_path(url, disk_dir), data):
            return
        now = self._clock()
        with self._memory_guard:
            for key in [key for key, (expires, _) in self._memory.items() if expires <= now]:
                del self._memory[key]
            self._memory[url] = (now + memory_ttl, data)

    @staticmethod
    def _read_disk(url: str, path: Path) -> Any:
        """A missing, partly written, corrupt or foreign file counts as a miss and is never served."""
        try:
            with path.open("r", encoding="utf-8") as handle:
                entry = json.load(handle)
        except (OSError, ValueError):
            return _MISS
        if not isinstance(entry, dict) or entry.get("url") != url or "data" not in entry:
            return _MISS
        return entry["data"]

    @staticmethod
    def _write_disk(url: str, path: Path, data: Any) -> bool:
        """Write to a temporary file in the same folder, then move it into place, so readers never see half."""
        temporary = None
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            descriptor, temporary = tempfile.mkstemp(dir=path.parent, prefix=f".{path.stem}.", suffix=".tmp")
            with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                json.dump({"url": url, "data": data}, handle, separators=(",", ":"))
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, path)
            return True
        except OSError:
            if temporary is not None:
                try:
                    os.unlink(temporary)
                except OSError:
                    pass
            return False  # caching is best effort; the caller keeps the data in memory instead

    def _single_flight(self, url: str, load: Callable[[], Any]) -> Any:
        """Identical requests in flight at the same time share one call, including its failure."""
        with self._inflight_guard:
            call = self._inflight.get(url)
            leader = call is None
            if leader:
                call = self._inflight[url] = _Call()
            else:
                call.waiters += 1
        if leader:
            try:
                call.result = load()
            except BaseException as exc:
                call.error = exc
            finally:
                with self._inflight_guard:
                    del self._inflight[url]
                call.done.set()
        else:
            call.done.wait()
        if call.error is not None:
            raise call.error
        return call.result

    def _fetch(self, url: str) -> Any:
        reason, delay = "no response", 0.0
        for attempt in range(self._max_retries + 1):
            if attempt:
                self._sleep(delay)
            self._limiter.acquire()
            try:
                response = self._transport(url, self.headers, self._timeout)
            except (OSError, http.client.HTTPException) as exc:
                reason = f"network error: {getattr(exc, 'reason', None) or exc}"
                delay = self._backoff(attempt)
                continue
            if response.status == 200:
                return self._decode(response)
            detail = _detail(response)
            if response.status == 404 and "no results" in detail.lower():
                return []  # OpenF1 answers an empty filter result with 404 "No results found."
            reason = f"HTTP {response.status}" + (f": {detail}" if detail else "")
            if response.status == 429 or response.status >= 500:
                retry_after = self._retry_after(response)
                delay = retry_after if retry_after is not None else self._backoff(attempt)
                continue
            raise OpenF1Error(f"OpenF1 rejected the request ({reason}).")
        raise OpenF1Error(f"OpenF1 is unavailable after {self._max_retries} retries ({reason}). Try again later.")

    def _backoff(self, attempt: int) -> float:
        return BACKOFF_BASE_SECONDS * 2 ** attempt + self._jitter()

    def _retry_after(self, response: Response) -> float | None:
        value = response.headers.get("retry-after")
        if not value:
            return None
        try:
            seconds = float(value)
        except ValueError:
            try:
                when = email.utils.parsedate_to_datetime(value)
            except (TypeError, ValueError):
                return None
            if when.tzinfo is None:
                when = when.replace(tzinfo=timezone.utc)
            seconds = (when - self._now()).total_seconds()
        return min(max(seconds, 0.0), MAX_RETRY_AFTER_SECONDS)

    @staticmethod
    def _decode(response: Response) -> Any:
        try:
            return json.loads(response.body)
        except (ValueError, UnicodeDecodeError) as exc:
            raise OpenF1Error(f"OpenF1 returned a response that is not valid JSON ({exc}).") from exc


def normalise_name(value: Any) -> str:
    """Lower case, accents stripped (NFKD), punctuation turned into spaces, spaces collapsed."""
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(char for char in text if not unicodedata.combining(char)).lower()
    return " ".join(re.sub(r"[\W_]+", " ", text).split())


def session_code(session: str | None) -> str:
    """The app's session value as Q, SQ, S or R. Practice and unknown values raise ``UnsupportedSelectionError``."""
    key = normalise_name(session if session is not None else "R") or "r"
    if key in _SESSION_ALIASES:
        return _SESSION_ALIASES[key]
    if _PRACTICE.match(key):
        raise UnsupportedSelectionError(
            "Practice sessions are not supported yet; choose qualifying, sprint qualifying, sprint or race.")
    raise UnsupportedSelectionError(
        f"Unknown session '{session}'; choose Qualifying, Sprint Qualifying (or Sprint Shootout), Sprint or Race "
        "(Q, SQ, SS, S or R).")


def parse_time(value: Any) -> datetime | None:
    """OpenF1's ISO 8601 timestamps as aware UTC datetimes; ``None`` when missing or unreadable."""
    if not value:
        return None
    try:
        return _aware(datetime.fromisoformat(str(value).replace("Z", "+00:00")))
    except ValueError:
        return None


def _schedule_date(entry: dict | None) -> date | None:
    try:
        return date.fromisoformat(str(entry["date"])[:10]) if entry and entry.get("date") else None
    except ValueError:
        return None


def _within_weekend(meeting: dict, event_date: date) -> bool:
    start, end = parse_time(meeting.get("date_start")), parse_time(meeting.get("date_end"))
    if start is None:
        return False
    end = end or start
    return start.date() - EVENT_DATE_TOLERANCE <= event_date <= end.date() + EVENT_DATE_TOLERANCE


def _pick_meeting(candidates: list[dict], schedule_entry: Callable[[], dict | None]) -> dict:
    """Prefer meetings that were held; when several remain (e.g. a relocated event), use the schedule date."""
    remaining = [row for row in candidates if not row.get("is_cancelled")] or candidates
    if len(remaining) > 1:
        event_date = _schedule_date(schedule_entry())
        nearby = [row for row in remaining if event_date and _within_weekend(row, event_date)]
        remaining = nearby or remaining
    return min(remaining, key=lambda row: str(row.get("date_start") or ""))


def _optional_int(value: Any) -> int | None:
    try:
        return None if value is None else int(value)
    except (TypeError, ValueError):
        return None


def _session_from_row(row: dict, meeting: dict, year: int) -> OpenF1Session:
    try:
        session_key, meeting_key = int(row["session_key"]), int(row["meeting_key"])
    except (KeyError, TypeError, ValueError) as exc:
        raise OpenF1Error(f"OpenF1 returned a session without a usable key ({exc}).") from exc
    return OpenF1Session(
        session_key=session_key, meeting_key=meeting_key,
        year=year,
        session_name=str(row.get("session_name")),
        session_type=row.get("session_type"),
        meeting_name=str(meeting.get("meeting_name") or ""),
        location=row.get("location") or meeting.get("location"),
        country_name=row.get("country_name") or meeting.get("country_name"),
        circuit_key=_optional_int(row.get("circuit_key", meeting.get("circuit_key"))),
        circuit_short_name=row.get("circuit_short_name") or meeting.get("circuit_short_name"),
        date_start=parse_time(row.get("date_start")),
        date_end=parse_time(row.get("date_end")),
    )


def _app_schedule(year: int) -> list[dict]:
    """The app's own event list (name, location, date), used only when an event name matches no meeting.

    It comes from FastF1's schedule; if that is unavailable, resolution simply has no location/date fallback.
    """
    try:
        from . import data

        return data.events(year)
    except Exception:
        return []


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


def _detail(response: Response) -> str:
    try:
        payload = json.loads(response.body)
    except (ValueError, UnicodeDecodeError):
        return response.body[:200].decode("utf-8", "replace").strip()
    if isinstance(payload, dict):
        for key in ("detail", "error", "message"):
            if isinstance(payload.get(key), str):
                return payload[key][:200]
    return ""


_default: OpenF1Client | None = None
_default_guard = threading.Lock()


def default_client() -> OpenF1Client:
    """The one client the app shares, so every user is counted against the same rate limit."""
    global _default
    with _default_guard:
        if _default is None:
            _default = OpenF1Client()
        return _default


def set_default_client(client: OpenF1Client | None) -> OpenF1Client | None:
    """Replace the shared client (tests). Returns the previous one."""
    global _default
    with _default_guard:
        previous, _default = _default, client
        return previous


def resolve_session(year: int, event: str, session: str | None = "R") -> OpenF1Session:
    return default_client().resolve(year, event, session)
