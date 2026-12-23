# lap-telemetry Specification

## Purpose

Per-lap car telemetry for one driver and distance-aligned comparison of two laps, exposing only the channels the source actually provides.

## Requirements

### Requirement: Single-lap telemetry
The API SHALL expose `GET /api/sessions/{year}/{event}/telemetry?driver=<code>&lap=<n>&session=<name>` (`lap` ≥ 1) returning `points` and `data_source`. Each point SHALL contain the source channels present among `Distance` (metres from lap start), `Speed`, `Throttle`, `Brake`, `nGear`, `RPM`, `DRS`, `X`, `Y`, plus `time_seconds` relative to the lap start. Missing values SHALL be null. When the driver or lap has no telemetry the API SHALL respond 404.

#### Scenario: Lap with telemetry
- **WHEN** a client requests a lap that has car and position data
- **THEN** the response contains ordered points with distance, speed and the other available channels

#### Scenario: Lap without telemetry
- **WHEN** a client requests a lap number the driver did not complete
- **THEN** the API responds 404 with `"No telemetry available for that driver and lap"`

### Requirement: Telemetry comparison
The API SHALL expose `POST /api/sessions/telemetry/compare` accepting `year`, `event`, `first_driver`, `first_lap`, `second_driver`, `second_lap` and `session` (default `R`). It SHALL interpolate both laps onto 201 evenly spaced points across their shared distance overlap and return `points`, `channels` (only channels present in both laps), `coordinate` (`"distance_m"`), `lap_time_delta_seconds`, `sector_time_deltas_seconds` and `data_source`. Each point SHALL include `distance_m`, `first_<channel>` and `second_<channel>` values, track `x`/`y` from the first lap (falling back to the second), and `first_elapsed_seconds`, `second_elapsed_seconds` and `time_delta_seconds` measured from the start of the overlap. A positive delta SHALL mean the second lap took longer. When no compatible overlap exists the API SHALL respond 404.

#### Scenario: Two comparable laps
- **WHEN** a client compares two laps of the same session that both have speed data
- **THEN** the response has 201 points over the shared distance and a lap time delta of second minus first

#### Scenario: No overlap
- **WHEN** the two laps share no distance range or channel
- **THEN** the API responds 404 with `"Compatible telemetry is unavailable for both selected laps"`

### Requirement: Telemetry session cache
Sessions loaded with telemetry SHALL be cached separately from timing-only sessions and limited to a small number of sessions, because telemetry is roughly ten times larger than timing data.

#### Scenario: Timing pages stay light
- **WHEN** a user opens Race Explorer and then Telemetry Lab for the same session
- **THEN** the timing-only load is not replaced by the telemetry load and both remain usable
