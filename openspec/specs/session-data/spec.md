# session-data Specification

## Purpose

Historical season schedules, session summaries, classifications, driver lists, driver laps and per-driver pace analysis loaded from FastF1, normalised into stable JSON shapes without inventing missing values.

## Requirements

### Requirement: Event schedule
The API SHALL expose `GET /api/events?season=<year>` returning `season` and `events`. Each event SHALL include `name`, `round` (positive integer), `sessions` (the session names available for that weekend), `country`, `location` and `date` (`YYYY-MM-DD`). Testing events and rows without a round, name or sessions SHALL be omitted. A season outside the supported range SHALL return 422; a schedule that cannot be retrieved SHALL return 503 with an explanation.

#### Scenario: Valid season
- **WHEN** a client requests `GET /api/events?season=2026`
- **THEN** the response lists that season's Grand Prix events in round order with their available sessions

#### Scenario: Unsupported future season
- **WHEN** a client requests a season later than the current year
- **THEN** the API responds 422

#### Scenario: Schedule unavailable
- **WHEN** the upstream schedule cannot be retrieved
- **THEN** the API responds 503 with a `detail` that mentions checking the connection and the F1 credentials

### Requirement: Session summary
The API SHALL expose `GET /api/sessions/{year}/{event}/summary?session=<name>` (default `R`) returning `year`, `event` (official event name), `session`, `date`, `drivers` (sorted abbreviations), `race_laps` (highest lap number), `lap_observations`, `pit_stops`, `compounds`, `classification`, `data_source` and `status`. `status` SHALL be `"loaded"` when lap times exist and `"partial"` when the source provides metadata or a classification without lap timing.

#### Scenario: Fully loaded race
- **WHEN** a client requests the summary of a race with lap timing
- **THEN** the response has `status` `"loaded"` and `race_laps` equal to the highest lap number

#### Scenario: Classification without lap timing
- **WHEN** the source returns results but no lap times
- **THEN** the response has `status` `"partial"` and still includes the classification

#### Scenario: No data at all
- **WHEN** the source returns neither laps nor results
- **THEN** the API responds 503 explaining that no classification or lap data was returned

### Requirement: Classification rows
Each classification row SHALL include `driver`, `name`, `team`, `position`, `grid`, `status`, `points`, `time` (seconds), `number`, `headshot_url` (only `https://` URLs, else null), `team_color` (`#rrggbb` lowercase, else null), `country_code`, `laps`, `classified` (true for a numeric classified position, false for a letter code, null when unknown) and `laps_behind` computed from laps completed relative to the leader, never from the time column.

#### Scenario: Lapped car
- **WHEN** a driver completed two laps fewer than the leader
- **THEN** that row has `laps_behind` equal to 2 regardless of its time value

#### Scenario: Unclassified retirement
- **WHEN** a driver's classified position is a letter code such as `R`
- **THEN** that row has `classified` equal to false

### Requirement: Session drivers
The API SHALL expose `GET /api/sessions/{year}/{event}/drivers?session=<name>` returning `drivers`, the sorted union of abbreviations found in the lap data and the results, plus `data_source`.

#### Scenario: Driver list
- **WHEN** a client requests the drivers of a loaded session
- **THEN** the response lists each participating driver abbreviation once

### Requirement: Driver laps
The API SHALL expose `GET /api/sessions/{year}/{event}/laps?driver=<code>&session=<name>` returning `laps` for that driver. Each lap SHALL include `lap`, `seconds`, `sector_1`, `sector_2`, `sector_3` (seconds or null), `compound` (`"UNKNOWN"` when missing), `tyre_life`, `stint`, `pit_in` and `pit_out`. Rows without a lap number SHALL be skipped.

#### Scenario: Pit lap flags
- **WHEN** a driver entered the pits at the end of lap 20
- **THEN** lap 20 has `pit_in` true and lap 21 has `pit_out` true

### Requirement: Driver analysis
The API SHALL expose `GET /api/sessions/{year}/{event}/drivers/{driver}/analysis?session=<name>` returning the driver, `metrics` and `stints`. Metrics SHALL be computed from representative laps only (laps with a time that are neither pit-in nor pit-out laps) and SHALL include `valid_representative_laps`, `median_lap_seconds`, `interquartile_range_seconds`, `best_valid_lap_seconds`, `median_sector_seconds` and a `filter` description. Each stint SHALL include `stint`, `start_lap`, `end_lap`, `laps` and `compound`.

#### Scenario: Pit laps excluded from pace
- **WHEN** a driver's slowest laps are the pit-in and pit-out laps
- **THEN** those laps do not affect the median or best valid lap

### Requirement: Session loading performance
Session timing data SHALL be loaded without car telemetry for every route that does not need telemetry. Concurrent requests for the same session SHALL share a single upstream load rather than each starting a download, and loaded sessions SHALL be reused from an in-process cache.

#### Scenario: Concurrent first visits
- **WHEN** two clients request different routes for the same not-yet-loaded session at the same time
- **THEN** the upstream session is downloaded once and both requests use it
