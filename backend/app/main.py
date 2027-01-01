import os
from collections.abc import Callable
from typing import Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from pydantic import BaseModel, Field, field_validator, model_validator

from . import data, evaluation, f1_account, lap_traces, openf1, race_control, track
from .simulation import DEFAULT_BASELINE_PACE_SECONDS, DEFAULT_DEGRADATION_SECONDS_PER_LAP, DEFAULT_PIT_LOSS_SECONDS, Strategy, optimise_with_metadata, simulate

app = FastAPI(title="Apexion API", version="0.1.0", description="Historical F1 data and transparent strategy simulation")
cors_origins = [origin.strip() for origin in os.getenv("APEXION_CORS_ORIGINS", "").split(",") if origin.strip()]
# Compress bodies over 1 KB for clients that accept gzip (a track's centreline is several hundred KB of JSON).
# Added before CORS, so CORS stays the outermost layer and answers preflight requests itself.
app.add_middleware(GZipMiddleware, minimum_size=1000)
app.add_middleware(CORSMiddleware, allow_origins=cors_origins, allow_methods=["GET", "POST"], allow_headers=["Content-Type"])


class SimulationRequest(BaseModel):
    race_laps: int = Field(ge=1, le=100)
    compounds: list[str] = Field(min_length=1, max_length=100)
    pit_laps: list[int] = Field(max_length=99)
    baseline_pace_seconds: float = Field(default=DEFAULT_BASELINE_PACE_SECONDS, gt=0, le=200, allow_inf_nan=False)
    pit_loss_seconds: float = Field(default=DEFAULT_PIT_LOSS_SECONDS, ge=0, le=120, allow_inf_nan=False)
    degradation_seconds_per_lap: float = Field(default=DEFAULT_DEGRADATION_SECONDS_PER_LAP, ge=0, le=2, allow_inf_nan=False)
    baseline_pace_source: str = Field(default="Illustrative configurable assumption", min_length=1, max_length=200)
    degradation_source: str = Field(default="Illustrative configurable assumption", min_length=1, max_length=200)
    year: int | None = Field(default=None, ge=2018)
    event: str | None = Field(default=None, max_length=100)
    session: str | None = Field(default=None, max_length=30)
    driver: str | None = Field(default=None, max_length=5)

    @model_validator(mode="after")
    def validate_strategy_shape(self):
        if len(self.compounds) != len(self.pit_laps) + 1:
            raise ValueError("Provide one compound for each stint")
        if self.pit_laps != sorted(set(self.pit_laps)) or any(lap < 1 or lap >= self.race_laps for lap in self.pit_laps):
            raise ValueError("Pit laps must be strictly increasing and between lap 1 and the final lap minus one")
        if any(compound not in {"SOFT", "MEDIUM", "HARD"} for compound in self.compounds):
            raise ValueError("Compounds must be SOFT, MEDIUM, or HARD")
        if not self.baseline_pace_source.strip() or not self.degradation_source.strip():
            raise ValueError("Model parameter sources must be identified")
        return self

    @field_validator("year")
    @classmethod
    def validate_supported_year(cls, value):
        if value is not None and value > max(data.seasons()):
            raise ValueError(f"Season must be between 2018 and {max(data.seasons())}")
        return value


class OptimiseRequest(BaseModel):
    race_laps: int = Field(ge=1, le=100)
    pit_loss_seconds: float = Field(default=DEFAULT_PIT_LOSS_SECONDS, ge=0, le=120, allow_inf_nan=False)
    max_stops: int = Field(default=2, ge=0, le=3)
    baseline_pace_seconds: float = Field(default=DEFAULT_BASELINE_PACE_SECONDS, gt=0, le=200, allow_inf_nan=False)
    degradation_seconds_per_lap: float = Field(default=DEFAULT_DEGRADATION_SECONDS_PER_LAP, ge=0, le=2, allow_inf_nan=False)
    baseline_pace_source: str = Field(default="Illustrative configurable assumption", min_length=1, max_length=200)
    degradation_source: str = Field(default="Illustrative configurable assumption", min_length=1, max_length=200)
    year: int | None = Field(default=None, ge=2018)
    event: str | None = Field(default=None, max_length=100)
    session: str | None = Field(default=None, max_length=30)
    driver: str | None = Field(default=None, max_length=5)

    @field_validator("year")
    @classmethod
    def validate_supported_year(cls, value):
        if value is not None and value > max(data.seasons()):
            raise ValueError(f"Season must be between 2018 and {max(data.seasons())}")
        return value


class SimulationStint(BaseModel):
    start_lap: int
    end_lap: int
    laps: int
    compound: str
    baseline_pace_contribution_seconds: float
    compound_adjustment_seconds: float
    degradation_seconds: float
    green_flag_seconds: float
    pit_loss_after_seconds: float
    estimated_seconds: float


class SimulationLap(BaseModel):
    lap: int
    seconds: float
    compound: str
    tyre_age: int
    compound_adjustment_seconds: float
    degradation_seconds: float


class PitStopDetail(BaseModel):
    stop_number: int
    after_lap: int
    pit_loss_seconds: float
    old_compound: str
    new_compound: str


class SimulationStrategy(BaseModel):
    race_laps: int
    pit_laps: list[int]
    compounds: list[str]
    year: int | None = None
    event: str | None = None
    session: str | None = None
    driver: str | None = None


class SimulationAssumptions(BaseModel):
    model: str
    lap_time_equation: str
    baseline_pace_seconds: float
    baseline_pace_source: str
    compound_adjustments_seconds: dict[str, float]
    degradation_seconds_per_lap_of_tyre_age: float
    degradation_source: str
    pit_loss_seconds_per_stop: float
    pit_loss_convention: str
    in_lap_out_lap_convention: str
    tyre_age_convention: str
    data_context: dict[str, str | int | None]
    known_limitations: str


class SimulationResponse(BaseModel):
    total_seconds: float
    green_flag_seconds: float
    pit_stops: int
    pit_loss_seconds: float
    baseline_total_seconds: float
    baseline_description: str
    delta_vs_baseline_seconds: float
    stints: list[SimulationStint]
    pit_stop_details: list[PitStopDetail]
    lap_curve: list[SimulationLap]
    strategy: SimulationStrategy
    assumptions: SimulationAssumptions
    explanations: list[str]


class OptimiseResponse(BaseModel):
    results: list[SimulationResponse]
    evaluated: int
    candidate_space_size: int
    candidate_limit: int
    pit_lap_grid_step: int
    minimum_stint_laps: int
    max_stops: int
    exhaustive_within_constraints: bool
    regulatory_constraints_applied: list[str]
    search_description: str


class StrategyBaselineResponse(BaseModel):
    baseline_pace_seconds: float
    degradation_seconds_per_lap: float
    baseline_pace_source: str
    degradation_source: str
    representative_laps: int
    degradation_pair_slopes: int
    fit_status: str
    limitations: str
    year: int
    event: str
    session: str
    driver: str
    data_source: str


class ModelEvaluationReport(BaseModel):
    status: str
    model_version: str
    prediction_target: str
    split_methodology: str
    lap_filter: str
    data_source: str
    training_races: list[str]
    test_races: list[str]
    training_metadata: dict[str, object]
    metrics: dict[str, float | int] | None
    baseline_metrics: dict[str, float | int] | None
    per_race_metrics: list[dict[str, object]]
    exclusions: dict[str, int]
    advanced_model: dict[str, object]
    limitations: list[str]
    message: str | None = None
    baseline_comparison: dict[str, object] | None = None
    generated_at: str | None = None


class F1SignInRequest(BaseModel):
    username: str = Field(min_length=1, max_length=320)
    password: str = Field(min_length=1, max_length=200)


class TelemetryCompareRequest(BaseModel):
    year: int = Field(ge=2018)
    event: str = Field(min_length=1, max_length=100)
    first_driver: str = Field(min_length=1, max_length=5)
    first_lap: int = Field(ge=1, le=100)
    second_driver: str = Field(min_length=1, max_length=5)
    second_lap: int = Field(ge=1, le=100)
    session: str = Field(default="R", max_length=20)

    @field_validator("year")
    @classmethod
    def validate_supported_season(cls, value):
        if value > max(data.seasons()):
            raise ValueError(f"Season must be between 2018 and {max(data.seasons())}")
        return value


class TrackCoordinateSystem(BaseModel):
    units: str
    up: str
    note: str


class TrackPoint(BaseModel):
    x: float
    y: float
    z: float
    distance_m: float
    curvature: float


class TrackCorner(BaseModel):
    number: int
    letter: str
    x: float
    y: float
    z: float
    distance_m: float
    angle_deg: float
    side: str


class TrackStartFinish(BaseModel):
    x: float
    y: float
    z: float
    heading_deg: float


class TrackSourceLap(BaseModel):
    driver_number: int
    lap_number: int
    lap_time_s: float


class TrackResponse(BaseModel):
    """Approximate circuit geometry in the timing feed's frame (metres, z up), built from the session's own laps.

    ``centreline`` points are 1 m apart in the direction of travel, starting on the start/finish line at
    ``distance_m`` 0; the loop closes from the last point back to the first. ``curvature`` is in 1/m, positive
    in left-hand bends. Headings and angles are degrees anticlockwise from the +x axis.
    """

    year: int
    event: str
    session: str
    circuit_name: str | None
    coordinate_system: TrackCoordinateSystem
    centreline: list[TrackPoint]
    length_m: float
    width_m: float
    width_source: str
    corners: list[TrackCorner]
    start_finish: TrackStartFinish
    rotation_deg: float
    elevation_source: str
    corners_source: str
    source_laps: list[TrackSourceLap]
    provider: str
    data_source: str


class LapCatalogueDriver(BaseModel):
    number: int
    code: str
    name: str | None
    team: str | None
    team_color: str | None


class LapCatalogueLap(BaseModel):
    driver: str
    lap: int
    lap_time_s: float | None
    sector_times_s: list[float | None]
    qualifying_phase: int | None
    labels: list[str]


class LapRef(BaseModel):
    driver: str
    lap: int


class LapCatalogueResponse(BaseModel):
    """The laps of a session to choose from. ``labels`` hold any of fastest, personal_best, pit_out, pit_in,
    standing_start, safety_car, vsc, red_flag, deleted and incomplete; ``fastest`` names the fastest valid lap."""

    year: int
    event: str
    session: str
    drivers: list[LapCatalogueDriver]
    laps: list[LapCatalogueLap]
    fastest: LapRef | None
    provider: str
    data_source: str


class LapTracePosition(BaseModel):
    t_s: float
    x: float
    y: float
    z: float | None
    distance_m: float
    pit_lane: bool


class LapTraceCar(BaseModel):
    t_s: float
    speed_kph: int | float | None
    gear: int | None
    throttle_pct: int | float | None
    brake: int | None
    rpm: int | float | None
    drs: int | None


class LapTraceChannel(BaseModel):
    name: str
    unit: str
    available: bool


class LapTraceEvent(BaseModel):
    type: str
    t_s: float
    distance_m: float
    x: float
    y: float
    z: float | None
    speed_kph: int | float | None
    gear: int | None
    corner: int | None
    uncertainty_m: float | None


class LapTraceIntervals(BaseModel):
    position: float | None
    car: float | None


class LapTraceResponse(BaseModel):
    """One lap's source samples from 2 s before its start to 2 s after its end, never resampled.

    ``t_s`` is seconds from the lap start; ``x``/``y``/``z`` are metres in the track geometry's frame, and
    ``distance_m`` is measured along the track centreline from the start/finish line (negative before it, never
    decreasing). Car samples carry no distance: clients interpolate the position distances in time. ``brake`` is
    1 when the source value is above 0, else 0. ``events`` are ordered by distance; ``detection_rules`` maps each
    rule (brake, brake_on, ..., uncertainty_m) to a plain-language description.
    """

    year: int
    event: str
    session: str
    driver: str
    lap: int
    lap_time_s: float | None
    sector_times_s: list[float | None]
    labels: list[str]
    position: list[LapTracePosition]
    car: list[LapTraceCar]
    channels: list[LapTraceChannel]
    events: list[LapTraceEvent]
    detection_rules: dict[str, str]
    sample_interval_s: LapTraceIntervals
    notes: list[str]
    provider: str
    data_source: str


def _source_error(feature: str, exc: Exception) -> str:
    if "not been loaded yet" in str(exc).lower() or "datanotloaded" in type(exc).__name__.lower():
        return f"FastF1 could not load {feature}. Check upstream availability; the current F1 timing feed may require F1_USERNAME and F1_PASSWORD."
    return f"{feature} unavailable: {exc}"


def openf1_response(year: int, event: str, session: str | None,
                    build: Callable[[openf1.OpenF1Session], dict[str, Any]],
                    cached: Callable[[], dict[str, Any] | None] | None = None) -> dict[str, Any]:
    """Shared wrapper for OpenF1-backed routes.

    Resolves the app's selection, calls ``build`` with the OpenF1 session and names the provider on the result.
    ``cached``, when given, is asked first: a payload it returns is served without resolving the session, so a
    stored result needs no upstream request at all. A ``data_source`` in the payload is appended to OpenF1's own
    provenance sentence. Unsupported selections become 422, unknown events, sessions not held and other
    ``openf1.NotFoundError``s become 404, and OpenF1 failures become 503; every ``detail`` is a plain string.
    """
    try:
        payload = cached() if cached is not None else None
        if payload is None:
            payload = build(openf1.resolve_session(year, event, session))
    except openf1.SelectionError as exc:
        raise HTTPException(exc.status_code, str(exc)) from exc
    except openf1.OpenF1Error as exc:
        raise HTTPException(503, str(exc)) from exc
    own = payload.get("data_source")
    data_source = f"{openf1.DATA_SOURCE}. {own}" if own else openf1.DATA_SOURCE
    return {**payload, "provider": openf1.PROVIDER, "data_source": data_source}


@app.get("/api/health")
def health():
    return {"status": "ok", "data_provider": "FastF1" if data.fastf1 else "unavailable"}


@app.get("/api/account")
def get_account():
    return f1_account.status()


@app.post("/api/account/sign-in")
def sign_in(request: F1SignInRequest):
    try:
        return f1_account.sign_in(request.username, request.password)
    except f1_account.F1AuthError as exc:
        raise HTTPException(401, str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(503, str(exc)) from exc


@app.post("/api/account/sign-out")
def sign_out():
    try:
        return f1_account.sign_out()
    except RuntimeError as exc:
        raise HTTPException(503, str(exc)) from exc


@app.get("/api/models/metrics", response_model=ModelEvaluationReport)
def get_model_metrics():
    """Return only a saved, actually executed evaluation report."""
    return evaluation.load_report()


@app.get("/api/seasons")
def get_seasons():
    return {"seasons": data.seasons()}


@app.get("/api/events")
def get_events(season: int = Query(ge=2018)):
    if season not in data.seasons():
        raise HTTPException(422, f"Season must be between 2018 and {max(data.seasons())}")
    try:
        return {"season": season, "events": data.events(season)}
    except RuntimeError as exc:
        raise HTTPException(503, str(exc)) from exc


@app.get("/api/sessions/{year}/{event}/drivers")
def get_drivers(year: int, event: str, session: str = "R"):
    try:
        summary = data.session_summary(year, event, session)
        return {"drivers": summary["drivers"], "data_source": summary["data_source"]}
    except Exception as exc:
        raise HTTPException(503, _source_error("driver list", exc)) from exc


@app.get("/api/sessions/{year}/{event}/summary")
def get_summary(year: int, event: str, session: str = "R"):
    try:
        return data.session_summary(year, event, session)
    except Exception as exc:
        raise HTTPException(503, _source_error("session data", exc)) from exc


@app.get("/api/sessions/{year}/{event}/laps")
def get_laps(year: int, event: str, driver: str, session: str = "R"):
    try:
        return {"laps": data.driver_laps(year, event, driver, session), "data_source": "FastF1 historical data"}
    except Exception as exc:
        raise HTTPException(503, _source_error("lap data", exc)) from exc


@app.get("/api/sessions/{year}/{event}/race-control")
def get_race_control(year: int, event: str, session: str = "R"):
    try:
        return {**race_control.race_control(year, event, session), "data_source": "FastF1 race control and timing"}
    except Exception as exc:
        raise HTTPException(503, _source_error("race control data", exc)) from exc


@app.get("/api/sessions/{year}/{event}/timing")
def get_session_timing(year: int, event: str, session: str = "R"):
    try:
        return {**race_control.timing(year, event, session), "data_source": "FastF1 historical timing"}
    except Exception as exc:
        raise HTTPException(503, _source_error("session timing", exc)) from exc


@app.get("/api/sessions/{year}/{event}/drivers/{driver}/analysis")
def get_driver_analysis(year: int, event: str, driver: str, session: str = "R"):
    try:
        return data.driver_analysis(year, event, driver, session)
    except Exception as exc:
        raise HTTPException(503, _source_error("driver analysis", exc)) from exc


@app.get("/api/sessions/{year}/{event}/drivers/{driver}/strategy-baseline", response_model=StrategyBaselineResponse)
def get_strategy_baseline(year: int, event: str, driver: str, session: str = "R"):
    try:
        return data.strategy_baseline(year, event, driver, session)
    except Exception as exc:
        raise HTTPException(503, _source_error("strategy baseline", exc)) from exc


@app.get("/api/sessions/{year}/{event}/telemetry")
def get_telemetry(year: int, event: str, driver: str, lap: int = Query(ge=1), session: str = "R"):
    try:
        points = data.telemetry(year, event, driver, lap, session)
        if not points:
            raise HTTPException(404, "No telemetry available for that driver and lap")
        return {"points": points, "data_source": "FastF1 historical telemetry"}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(503, _source_error("telemetry", exc)) from exc


@app.post("/api/sessions/telemetry/compare")
def compare_telemetry(request: TelemetryCompareRequest):
    try:
        fields = request.model_dump()
        fields["session_name"] = fields.pop("session")
        result = data.compare_telemetry(**fields)
        if not result["points"]:
            raise HTTPException(404, "Compatible telemetry is unavailable for both selected laps")
        return {**result, "data_source": "FastF1 historical telemetry"}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(503, _source_error("telemetry comparison", exc)) from exc


@app.get("/api/sessions/{year}/{event}/track", response_model=TrackResponse)
def get_track(year: int, event: str, session: str = "R"):
    return openf1_response(year, event, session,
                           lambda resolved: track.session_track(year, event, session, resolved),
                           cached=lambda: track.cached_track(year, event, session))


@app.get("/api/sessions/{year}/{event}/lap-traces", response_model=LapCatalogueResponse)
def get_lap_catalogue(year: int, event: str, session: str = "R"):
    return openf1_response(year, event, session,
                           lambda resolved: lap_traces.session_catalogue_payload(year, event, session, resolved),
                           cached=lambda: lap_traces.cached_catalogue(year, event, session))


@app.get("/api/sessions/{year}/{event}/lap-traces/{driver}/{lap}", response_model=LapTraceResponse)
def get_lap_trace(year: int, event: str, driver: str, lap: int, session: str = "R"):
    return openf1_response(
        year, event, session,
        lambda resolved: lap_traces.session_trace_payload(year, event, session, driver, lap, resolved),
        cached=lambda: lap_traces.cached_trace(year, event, session, driver, lap))


@app.post("/api/simulations", response_model=SimulationResponse)
def run_simulation(request: SimulationRequest):
    try:
        return simulate(Strategy(**request.model_dump()))
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/api/strategies/optimise", response_model=OptimiseResponse)
async def run_optimisation(request: OptimiseRequest):
    try:
        return await run_in_threadpool(optimise_with_metadata, **request.model_dump())
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
