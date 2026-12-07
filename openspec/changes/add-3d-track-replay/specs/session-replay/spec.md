## Purpose

Prepares, caches and serves time-synchronised position and car data for every driver in a session, plus detected braking and throttle events per lap, so a client can replay the whole session in 3D.

## ADDED Requirements

### Requirement: Replay manifest and preparation status
The API SHALL expose `GET /api/sessions/{year}/{event}/replay?session=<name>` (default `R`).
- When the replay is not yet prepared, the first request SHALL start preparation in the background and every request SHALL respond 202 with `status` (`"queued"` or `"preparing"`), `progress` (0–1, or null when unknown) and a `Retry-After` header.
- When preparation is complete, the API SHALL respond 200 with `status` `"ready"` and the manifest.
- When preparation failed, the API SHALL respond 503 with the failure's `code` and `detail`. A later request SHALL retry preparation only after at least 60 seconds.

#### Scenario: First request
- **WHEN** a client requests the replay of a session that has never been prepared
- **THEN** the API responds 202 with `status` `"queued"` or `"preparing"` and a `Retry-After` header, and preparation starts

#### Scenario: Ready
- **WHEN** a client requests the replay after preparation finished
- **THEN** the API responds 200 with `status` `"ready"` and the manifest

#### Scenario: Preparation failed
- **WHEN** neither provider could supply data for the session
- **THEN** the API responds 503 with `code` `upstream_auth_required` or `upstream_unavailable`

### Requirement: Manifest contents
The manifest SHALL include:
- `schema_version`, `year`, `event`, `session`
- `provider` (`"FastF1"` or `"OpenF1"`) and `data_source`
- `t_start_s` and `t_end_s` in session time seconds, and `race_start_s` (lights out) when the session is a race or sprint
- `sample_interval_s` (0.25), `chunk_seconds` and `chunk_count`
- `drivers`: each with `number`, `code`, `name`, `team` and `team_color` (`#rrggbb` or null)
- `channels`: each with `name`, `unit`, `encoding` and `available` (boolean)
- `laps`: per driver, each lap's `lap`, `start_s`, `compound` and `tyre_life`
- `track_status_periods`: the neutralisation periods with session times
- `notes`: plain-language data limitations

#### Scenario: Grid of a 2026 race
- **WHEN** the manifest of a 2026 race with 22 starters is requested
- **THEN** `drivers` has 22 entries with team colours, and the `drs` channel is listed with `available` false

#### Scenario: Notes on brake data
- **WHEN** any manifest is returned
- **THEN** `notes` states that brake is an on/off signal without pressure

### Requirement: Replay chunks
The API SHALL expose `GET /api/sessions/{year}/{event}/replay/chunks/{index}?session=<name>` returning, for a ready replay, an `application/octet-stream` body containing every driver's samples for session times `t_start_s + index × chunk_seconds` up to but excluding the next chunk, on the common grid of `sample_interval_s`. The body layout SHALL be fully described by the manifest's channel encodings and driver order.

Each sample SHALL carry:
- `x`, `y`, `z` in metres in the track geometry's frame
- `distance_m` along the current lap
- `lap`
- `speed_kph`, `throttle_pct`, `brake` (0 or 1), `gear` and `rpm`
- `state`: one of on-track, in-pit, off-track, retired, or no-data

An index outside `0 … chunk_count − 1` SHALL return 404. A request before the replay is ready SHALL return 409 with `code` `replay_not_ready`. Chunks SHALL be served gzip-compressed when the client accepts it.

#### Scenario: Middle of a race
- **WHEN** a client requests chunk 30 of a ready race replay
- **THEN** the body contains `chunk_seconds / sample_interval_s` samples for every driver in manifest order

#### Scenario: Out of range
- **WHEN** a client requests chunk `chunk_count`
- **THEN** the API responds 404

### Requirement: Common time grid without invented data
Samples SHALL be placed on the common grid by interpolating continuous channels (position, distance, speed, throttle, RPM) between the two nearest source samples, and by taking the most recent source value for discrete channels (brake, gear, lap). A grid sample whose nearest source sample is more than 1.0 s away SHALL be marked `no-data`, with its numeric channels set to the encoding's missing value. A driver who has retired SHALL be marked `retired` from the retirement time onwards.

#### Scenario: Short dropout
- **WHEN** a car's position stream has a 3-second gap
- **THEN** the grid samples more than 1.0 s from any source sample in that gap are `no-data` rather than interpolated

#### Scenario: Retirement
- **WHEN** a driver retires on lap 23
- **THEN** that driver's samples after the retirement time have `state` retired

### Requirement: Provider selection
Replay data and the matching track geometry SHALL come from FastF1 when it can load the session's car and position data. For seasons 2023 and later, when FastF1 cannot load them, they SHALL come from OpenF1. One replay SHALL use a single provider for all drivers and channels, and the provider SHALL be named in `provider` and `data_source`. When neither provider can supply the session, preparation SHALL fail with the error code of the FastF1 failure.

#### Scenario: No F1 account configured
- **WHEN** no F1 account is configured and the 2026 Mexico City race is requested
- **THEN** the replay is prepared from OpenF1 and the manifest's `provider` is `"OpenF1"`

#### Scenario: Pre-2023 session without FastF1 access
- **WHEN** FastF1 cannot load a 2021 race
- **THEN** preparation fails with `code` `upstream_auth_required` or `upstream_unavailable`

### Requirement: Replay caching and resource limits
A prepared replay (manifest and chunks) SHALL be stored on disk under the backend cache and served without upstream requests after a server restart. Only one replay preparation SHALL run at a time; further sessions SHALL wait with `status` `"queued"`. Concurrent requests for the same session SHALL share one preparation. A cached replay whose `schema_version` differs from the server's SHALL be rebuilt.

#### Scenario: Two users open the same race
- **WHEN** two clients request the same unprepared replay at the same time
- **THEN** a single preparation runs and both clients observe its progress

#### Scenario: Restart
- **WHEN** the server restarts after a replay was prepared
- **THEN** the replay is served as ready from disk

### Requirement: Driving events
The API SHALL expose `GET /api/sessions/{year}/{event}/replay/driving-events?driver=<code>&lap=<n>&session=<name>` returning `events` for that driver and lap. Each event SHALL have:
- `type`: `brake_on`, `brake_off`, `throttle_on`, `full_throttle` or `min_speed`
- `session_time_s`, `distance_m`, `x`, `y`, `z`
- `speed_kph` and `gear`
- `corner`: the nearest corner number within 300 m ahead (or behind, for `min_speed`), else null
- `uncertainty_m`: the distance travelled in one source sample interval at that speed

The response SHALL also include `detection_rules` describing the thresholds used. Events SHALL be ordered by distance. An unknown driver or a lap without car data SHALL return 404.

#### Scenario: Braking into a corner
- **WHEN** a driver goes from full throttle to brake before turn 1
- **THEN** the events include a `brake_on` with the speed at that point and `corner` 1, followed by a `min_speed` and a `throttle_on`

#### Scenario: Stated precision
- **WHEN** a `brake_on` event is detected at 320 km/h
- **THEN** its `uncertainty_m` reflects the distance covered in one source sample interval at that speed (about 24 m at 3.7 Hz)

### Requirement: Driving event detection rules
A `brake_on` event SHALL be recorded when brake changes from 0 to 1 and stays 1 for at least two consecutive source samples, and `brake_off` when it returns to 0. `min_speed` SHALL be the lowest speed between a `brake_on` and the following `throttle_on`. `throttle_on` SHALL be the first sample after `min_speed` with throttle ≥ 10 % and rising. `full_throttle` SHALL be the first following sample with throttle ≥ 98 %. Detection SHALL use source samples, not interpolated grid samples.

#### Scenario: Single-sample brake blip
- **WHEN** brake is 1 for a single source sample on a straight
- **THEN** no `brake_on` event is recorded for it
