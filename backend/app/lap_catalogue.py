"""The laps of a session to choose from, with their labels (design D6). Pure: no I/O, no network.

Inputs are OpenF1 rows, already fetched: ``/drivers``, ``/laps``, ``/race_control`` and ``/pit``.

- **Lap window:** from ``date_start`` to ``date_start + lap_duration``, but never past the same driver's next lap
  start: a lap ends where the next one begins. The source's lap time can be longer than that window: in Suzuka 2025
  qualifying, 76 pit-out laps have a ``lap_duration`` counted from the end of the previous lap, minutes before their
  ``date_start`` (the time in the garage), so ``date_start + lap_duration`` runs up to 25.5 minutes into the laps that
  follow. ``lap_time_s`` stays the source's value; only the window stops at the next lap. Without a lap time the
  window ends at the next lap start, provided that comes within twice the session's median lap time; later than
  that the car stopped in between (in the garage, or for a red flag) and the lap's end is unknown. A lap with no end
  (or no start) is ``incomplete``: it cannot be traced.
- **Pit and start laps:** ``pit_out`` from ``is_pit_out_lap`` and ``standing_start`` on lap 1 of a race or sprint.
  ``pit_in`` marks the lap that ends in the pit lane: a lap whose next lap (same driver, next number) is a pit-out
  lap. ``/pit`` ``lap_number`` is not used for that, because what it names depends on the session: in races it is
  the in-lap, but in Monaco 2024 and Suzuka 2025 qualifying it is the pit-out lap that follows (its ``date`` is
  that lap's start), and at the start of a qualifying session it names lap 1 for leaving the garage. Only a
  driver's last lap, which has no next lap, takes ``pit_in`` from ``/pit``, and then not from a row dated within
  1 s of that lap's start (a row that marks the lap's start, as in those qualifying sessions). A lap can be both
  ``pit_out`` and ``pit_in``; a red flag that brings the cars into the pit lane is a pit-in lap when the lap after
  it is a pit-out lap, as at Monaco 2024.
- **Neutralisations:** race control messages classified by ``race_control._classify`` give periods: safety car
  until "safety car in this lap", VSC until "VSC ending", red flag until the next restart message (or, failing
  that, the next track-wide green flag). A red flag ends an open safety car or VSC, and a safety car ends an open
  VSC. A "safety car in this lap" with no safety car open after a red-flag restart closes a safety car period that
  started at the restart (a restart behind the safety car). A lap carries the label when its window overlaps one.
- **Deleted laps:** messages ``_classify`` calls ``lap_deleted``; the car and lap come from the text ("CAR 4 (NOR)
  TIME 1:27.350 DELETED - TRACK LIMITS AT TURN 10 LAP 5"), or, without a lap, from the deleted time matched against
  the driver's lap times. A later "REINSTATED" message for the same lap undoes it.
- **Qualifying phase:** the earliest message carrying each ``qualifying_phase`` starts that phase; a lap belongs to
  the phase whose window contains its start (laps starting before the first phase belong to it).
- **fastest / personal_best:** over valid laps: a lap time, and not deleted, incomplete, pit-in or pit-out.

Lap and sector times the source does not provide stay ``None``; nothing is estimated.
"""
from __future__ import annotations

import math
import re
import statistics
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

from .openf1 import parse_time
from .race_control import _classify

LABELS = ("fastest", "personal_best", "pit_out", "pit_in", "standing_start", "safety_car", "vsc", "red_flag",
          "deleted", "incomplete")
NEUTRALISATIONS = ("safety_car", "vsc", "red_flag")
STANDING_START_SESSIONS = ("R", "S")  # race and sprint
QUALIFYING_SESSIONS = ("Q", "SQ")
DELETED_TIME_TOLERANCE_S = 0.0015  # lap times and race control times both have millisecond precision
PIT_ROW_AT_START_S = 1.0  # a /pit row dated this close to a lap's start marks that lap's start
MAX_INFERRED_LAP_FACTOR = 2.0  # a lap without a time ends at the next lap's start only within 2x the median lap

_CAR = re.compile(r"\bCAR (\d+)\b")
_LAP = re.compile(r"\bLAP (\d+)\b")
_TIME = re.compile(r"\bTIME (?:(\d+):)?(\d+(?:\.\d+)?)\b")
_HEX_COLOUR = re.compile(r"^#?([0-9a-fA-F]{6})$")


@dataclass(frozen=True)
class Driver:
    number: int
    code: str
    name: str | None
    team: str | None
    team_color: str | None  # "#rrggbb"


@dataclass(frozen=True)
class Period:
    kind: str  # "safety_car", "vsc" or "red_flag"
    start: datetime
    end: datetime | None  # None: still open when the messages end

    def overlaps(self, start: datetime, end: datetime) -> bool:
        return start < (self.end or datetime.max.replace(tzinfo=start.tzinfo)) and end > self.start


@dataclass
class Lap:
    driver_number: int
    driver: str  # code
    lap: int
    lap_time_s: float | None
    sector_times_s: tuple[float | None, float | None, float | None]
    date_start: datetime | None
    date_end: datetime | None  # None: incomplete
    qualifying_phase: int | None = None
    labels: list[str] = field(default_factory=list)

    @property
    def incomplete(self) -> bool:
        return self.date_start is None or self.date_end is None

    @property
    def window_s(self) -> float | None:
        """The lap window's length in seconds: the lap time, but no further than the next lap's start."""
        return None if self.incomplete else (self.date_end - self.date_start).total_seconds()

    def has(self, label: str) -> bool:
        return label in self.labels


@dataclass(frozen=True)
class Catalogue:
    drivers: tuple[Driver, ...]
    laps: tuple[Lap, ...]
    fastest: Lap | None
    periods: tuple[Period, ...]

    def driver(self, code: str) -> Driver | None:
        code = str(code).strip().upper()
        return next((driver for driver in self.drivers if driver.code.upper() == code), None)

    def lap(self, code: str, number: int) -> Lap | None:
        driver = self.driver(code)
        if driver is None:
            return None
        return next((lap for lap in self.laps if lap.driver_number == driver.number and lap.lap == number), None)


def build_catalogue(session_code: str, drivers: list[dict], laps: list[dict], messages: list[dict],
                    pits: list[dict]) -> Catalogue:
    """The catalogue of one session. ``session_code`` is the app's Q, SQ, S or R."""
    rows = _lap_rows(laps)
    known = parse_drivers(drivers)
    by_number = {driver.number: driver for driver in known}
    for number in sorted({number for number, _ in rows} - set(by_number)):
        by_number[number] = Driver(number, str(number), None, None, None)  # laps without a /drivers entry
    pit_in = pit_in_laps(laps, pits)
    times = [duration for row in rows.values() if (duration := _float(row.get("lap_duration"))) and duration > 0]
    longest = MAX_INFERRED_LAP_FACTOR * statistics.median(times) if times else math.inf

    result: list[Lap] = []
    for (number, lap_number), row in rows.items():
        start = parse_time(row.get("date_start"))
        duration = _float(row.get("lap_duration"))
        if duration is not None and duration <= 0:
            duration = None
        end = None
        following = parse_time((rows.get((number, lap_number + 1)) or {}).get("date_start"))
        if start is not None:
            if duration is not None:
                end = start + timedelta(seconds=duration)
                if following is not None and start < following < end:
                    end = following  # the next lap has already begun
            elif following is not None and 0 < (following - start).total_seconds() <= longest:
                end = following
        lap = Lap(driver_number=number, driver=by_number[number].code, lap=lap_number, lap_time_s=duration,
                  sector_times_s=tuple(_float(row.get(f"duration_sector_{index}")) for index in (1, 2, 3)),
                  date_start=start, date_end=end)
        if row.get("is_pit_out_lap"):
            lap.labels.append("pit_out")
        if (number, lap_number) in pit_in:
            lap.labels.append("pit_in")
        if session_code in STANDING_START_SESSIONS and lap_number == 1:
            lap.labels.append("standing_start")
        if lap.incomplete:
            lap.labels.append("incomplete")
        result.append(lap)

    periods = neutralisation_periods(messages)
    for lap in result:
        if not lap.incomplete:
            for kind in NEUTRALISATIONS:
                if any(period.kind == kind and period.overlaps(lap.date_start, lap.date_end) for period in periods):
                    lap.labels.append(kind)
    for key in deleted_laps(messages, result):
        lap = next(lap for lap in result if (lap.driver_number, lap.lap) == key)
        lap.labels.append("deleted")
    if session_code in QUALIFYING_SESSIONS:
        phases = qualifying_phases(messages)
        for lap in result:
            lap.qualifying_phase = phase_of(lap.date_start, phases)

    valid = [lap for lap in result if is_valid(lap)]
    fastest = min(valid, key=_pace, default=None)
    best: dict[int, Lap] = {}
    for lap in sorted(valid, key=_pace):
        best.setdefault(lap.driver_number, lap)
    for lap in best.values():
        lap.labels.append("personal_best")
    if fastest is not None:
        fastest.labels.append("fastest")
    for lap in result:
        lap.labels = [label for label in LABELS if label in lap.labels]

    def driver_order(driver: Driver) -> tuple:
        lap = best.get(driver.number)
        return (lap is None, _pace(lap) if lap else (0.0, ""), driver.number)

    ordered = sorted(by_number.values(), key=driver_order)
    rank = {driver.number: index for index, driver in enumerate(ordered)}
    result.sort(key=lambda lap: (rank[lap.driver_number], lap.lap))
    return Catalogue(drivers=tuple(ordered), laps=tuple(result), fastest=fastest, periods=tuple(periods))


def pit_in_laps(laps: Iterable[Any], pits: Iterable[Any]) -> set[tuple[int, int]]:
    """``(car number, lap number)`` of every pit-in lap (see the module docstring): the lap before a pit-out lap,
    or a driver's last lap that ``/pit`` names with a row not dated within ``PIT_ROW_AT_START_S`` of its start."""
    rows = _lap_rows(laps)
    named: dict[tuple[int, int], list[datetime | None]] = {}
    for row in pits:
        if isinstance(row, dict):
            key = (_int(row.get("driver_number")), _int(row.get("lap_number")))
            named.setdefault(key, []).append(parse_time(row.get("date")))
    result = set()
    for (number, lap_number), row in rows.items():
        following = rows.get((number, lap_number + 1))
        if following is not None:
            if following.get("is_pit_out_lap"):
                result.add((number, lap_number))
            continue
        start = parse_time(row.get("date_start"))
        for moment in named.get((number, lap_number), ()):
            if moment is None or start is None or (moment - start).total_seconds() > PIT_ROW_AT_START_S:
                result.add((number, lap_number))
    return result


def is_valid(lap: Lap) -> bool:
    """A lap time, and not deleted, incomplete, a pit-in or a pit-out lap."""
    return lap.lap_time_s is not None and not any(lap.has(label) for label in ("deleted", "incomplete", "pit_in",
                                                                                "pit_out"))


def parse_drivers(rows: Iterable[Any]) -> list[Driver]:
    """``/drivers`` rows as drivers, one per car number (the first row wins). A driver without a code gets the car
    number as its code, so every lap can still name its driver."""
    drivers: dict[int, Driver] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        number = _int(row.get("driver_number"))
        if number is None or number in drivers:
            continue
        first, last = _text(row.get("first_name")), _text(row.get("last_name"))
        name = f"{first} {last}" if first and last else _text(row.get("full_name")) or _text(row.get("broadcast_name"))
        colour = _HEX_COLOUR.match(str(row.get("team_colour") or "").strip())
        drivers[number] = Driver(number=number, code=_text(row.get("name_acronym")) or str(number), name=name,
                                 team=_text(row.get("team_name")),
                                 team_color=f"#{colour.group(1).lower()}" if colour else None)
    return list(drivers.values())


def neutralisation_periods(messages: Iterable[Any]) -> list[Period]:
    """Safety car, VSC and red flag periods from race control messages, in time order."""
    periods: list[Period] = []
    open_since: dict[str, datetime] = {}
    last_restart: datetime | None = None
    last_safety_car_end: datetime | None = None

    def close(kind: str, moment: datetime) -> None:
        start = open_since.pop(kind, None)
        if start is not None:
            periods.append(Period(kind, start, moment))

    for moment, row in _messages(messages):
        kind = _classify(_text(row.get("category")) or "", _text(row.get("flag")) or "",
                         _text(row.get("message")) or "")
        if kind == "safety_car":
            close("vsc", moment)
            open_since.setdefault("safety_car", moment)
        elif kind == "safety_car_end":
            if "safety_car" in open_since:
                close("safety_car", moment)
            elif last_restart is not None and (last_safety_car_end is None or last_restart > last_safety_car_end):
                periods.append(Period("safety_car", last_restart, moment))  # a restart behind the safety car
            last_safety_car_end = moment
        elif kind == "vsc":
            if "safety_car" not in open_since:
                open_since.setdefault("vsc", moment)
        elif kind == "vsc_end":
            close("vsc", moment)
        elif kind == "red_flag":
            close("safety_car", moment)
            close("vsc", moment)
            open_since.setdefault("red_flag", moment)
        elif kind == "restart" or (_is_track_green(row) and "red_flag" in open_since):
            if "red_flag" in open_since:
                close("red_flag", moment)
                last_restart = moment
    for kind, start in open_since.items():
        periods.append(Period(kind, start, None))
    return sorted(periods, key=lambda period: (period.start, period.kind))


def deleted_laps(messages: Iterable[Any], laps: list[Lap]) -> set[tuple[int, int]]:
    """(car number, lap number) of every lap whose time race control deleted and did not reinstate."""
    deleted: set[tuple[int, int]] = set()
    known = {(lap.driver_number, lap.lap) for lap in laps}
    for moment, row in _messages(messages):
        message = (_text(row.get("message")) or "").upper()
        reinstated = "REINSTATED" in message
        if not reinstated and _classify(_text(row.get("category")) or "", _text(row.get("flag")) or "",
                                        message) != "lap_deleted":
            continue
        car = _CAR.search(message)
        number = int(car.group(1)) if car else _int(row.get("driver_number"))
        if number is None:
            continue
        lap_number = _deleted_lap_number(message, number, moment, laps)
        if lap_number is None or (number, lap_number) not in known:
            continue
        if reinstated:
            deleted.discard((number, lap_number))
        else:
            deleted.add((number, lap_number))
    return deleted


def qualifying_phases(messages: Iterable[Any]) -> list[tuple[int, datetime]]:
    """(phase, start) for each ``qualifying_phase`` seen, the start being its earliest message, in time order."""
    starts: dict[int, datetime] = {}
    for moment, row in _messages(messages):
        phase = _int(row.get("qualifying_phase"))
        if phase is not None and phase not in starts:
            starts[phase] = moment
    return sorted(((phase, start) for phase, start in starts.items()), key=lambda item: item[1])


def phase_of(start: datetime | None, phases: list[tuple[int, datetime]]) -> int | None:
    if start is None or not phases:
        return None
    current = phases[0][0]
    for phase, begins in phases:
        if begins <= start:
            current = phase
    return current


def _deleted_lap_number(message: str, number: int, moment: datetime, laps: list[Lap]) -> int | None:
    named = _LAP.search(message)
    if named:
        return int(named.group(1))
    time = _TIME.search(message)
    if not time:
        return None
    seconds = float(time.group(2)) + 60 * int(time.group(1) or 0)
    candidates = [lap for lap in laps if lap.driver_number == number and lap.lap_time_s is not None
                  and abs(lap.lap_time_s - seconds) <= DELETED_TIME_TOLERANCE_S
                  and (lap.date_start is None or lap.date_start <= moment)]
    if not candidates:
        return None
    return min(candidates, key=lambda lap: (abs(lap.lap_time_s - seconds), -lap.lap)).lap


def _is_track_green(row: dict) -> bool:
    return (_text(row.get("flag")) or "").upper() == "GREEN" and (_text(row.get("scope")) or "").title() != "Sector"


def _messages(messages: Iterable[Any]) -> list[tuple[datetime, dict]]:
    timed = [(parse_time(row.get("date")), index, row) for index, row in enumerate(messages) if isinstance(row, dict)]
    return [(moment, row) for moment, _, row in sorted((item for item in timed if item[0] is not None),
                                                      key=lambda item: (item[0], item[1]))]


def _lap_rows(laps: Iterable[Any]) -> dict[tuple[int, int], dict]:
    rows: dict[tuple[int, int], dict] = {}
    for row in laps:
        if not isinstance(row, dict):
            continue
        number, lap = _int(row.get("driver_number")), _int(row.get("lap_number"))
        if number is not None and lap is not None:
            rows.setdefault((number, lap), row)
    return dict(sorted(rows.items()))


def _pace(lap: Lap) -> tuple[float, str]:
    return lap.lap_time_s, lap.date_start.isoformat() if lap.date_start else ""


def _text(value: Any) -> str | None:
    if value is None or isinstance(value, float) and math.isnan(value):
        return None
    text = str(value).strip()
    return text or None


def _int(value: Any) -> int | None:
    try:
        return None if value is None or isinstance(value, bool) else int(value)
    except (TypeError, ValueError):
        return None


def _float(value: Any) -> float | None:
    try:
        number = None if value is None or isinstance(value, bool) else float(value)
    except (TypeError, ValueError):
        return None
    return number if number is not None and math.isfinite(number) else None
