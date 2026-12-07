## Purpose

Provides an approximate 3D model of a session's circuit, in the same coordinates and units as the car positions served for that session. The viewer can then draw the track and place cars on it without any conversion or manual alignment, on every circuit.

## ADDED Requirements

### Requirement: Track geometry endpoint
The API SHALL expose `GET /api/sessions/{year}/{event}/track?session=<name>` (default `R`), resolving the session as `openf1-source` specifies. It SHALL respond 200 with:
- `year`, `event`, `session` and `circuit_name`
- `coordinate_system`: `units` `"m"`, `up` `"z"`, and a note that the origin and axes are those of the F1 timing feed
- `centreline`: an ordered, closed list of points, each with `x`, `y`, `z`, `distance_m` and `curvature` (1/m, positive in left-hand bends)
- `length_m`, `width_m` and `width_source` (`"nominal"`)
- `corners`, `start_finish` and `rotation_deg` (the rotation matching the usual track-map orientation)
- `elevation_source` (`"position_data"` or `"none"`) and `outline_source` (`"circuit_outline"` or `"lap_positions"`)
- `provider` and `data_source`

The centreline SHALL have at most 2 m between consecutive points. Its first point SHALL be on the start/finish line with `distance_m` 0, and its points SHALL follow the direction of travel.

Errors:
- 422 and 404 as in session resolution;
- 404 when neither a circuit outline nor any lap position data exists for the session;
- 503 when OpenF1 fails.

#### Scenario: Geometry for a race
- **WHEN** a client requests the track of a 2026 race
- **THEN** the response contains a closed centreline that starts at the start/finish line, follows the direction of travel, and has a `length_m` within 2 % of the distance covered on the session's fastest clean lap, computed from that lap's speed

#### Scenario: No position data at all
- **WHEN** neither the circuit outline nor any lap position data is available for the session
- **THEN** the API responds 404

### Requirement: Alignment with car positions
The centreline, corners and start/finish line SHALL use the same frame and units as the positions that `lap-traces` serves for the session. At least 95 % of the position samples of the session's fastest clean lap SHALL lie within `width_m / 2` of the centreline.

#### Scenario: Fastest lap on the track
- **WHEN** the fastest clean lap's position samples are compared with the centreline
- **THEN** at least 95 % of them are within `width_m / 2` of the nearest centreline point

### Requirement: Elevation
Centreline `z` SHALL come from the elevation in clean laps' position samples, in metres relative to the lowest centreline point. It SHALL be smoothed so that the gradient between consecutive points never exceeds 20 %, and `elevation_source` SHALL then be `"position_data"`. When the source has no usable elevation, `z` SHALL be 0 everywhere and `elevation_source` SHALL be `"none"`.

#### Scenario: Hilly circuit
- **WHEN** the track of a circuit with large elevation changes is requested
- **THEN** centreline `z` varies, no gradient exceeds 20 %, and `elevation_source` is `"position_data"`

#### Scenario: No elevation in the source
- **WHEN** the position samples carry no usable elevation
- **THEN** every `z` is 0 and `elevation_source` is `"none"`

### Requirement: Corners and start/finish line
Each corner SHALL include:
- `number` and `letter` (an empty string when there is none);
- `x`, `y`, `z` and `distance_m` along the centreline;
- `angle_deg`, for placing labels;
- `side` (`"left"` or `"right"`): the inside of the bend.

Corners SHALL be ordered by `distance_m`. When the circuit outline service is unavailable, `corners` SHALL be an empty list and the rest of the geometry SHALL still be returned, with `outline_source` `"lap_positions"`. `start_finish` SHALL include `x`, `y`, `z` and `heading_deg` along the direction of travel, derived from where cars start their laps.

#### Scenario: Corners available
- **WHEN** the circuit outline service lists 17 corners for the circuit
- **THEN** the response has 17 corners ordered by `distance_m`, each with a `side`

#### Scenario: Outline service unavailable
- **WHEN** the circuit outline service cannot be reached
- **THEN** `corners` is empty, `outline_source` is `"lap_positions"`, and the centreline, elevation and start/finish line are still returned

### Requirement: Geometry honesty
`data_source` SHALL say that the geometry is reconstructed from public timing data and a circuit outline, and that it is approximate and not surveyed. `width_m` SHALL be a documented nominal value of 12 m, not a measurement, as `width_source` states. The API SHALL NOT return kerbs, run-off areas or scenery, because its sources do not contain them.

#### Scenario: Provenance text
- **WHEN** a client receives track geometry
- **THEN** `data_source` says the geometry is a reconstruction and approximate, and `width_source` is `"nominal"`

### Requirement: Geometry caching
Once built from a finished session, track geometry SHALL be stored on disk per season, event and session. It SHALL be served from there afterwards, including after a server restart, without contacting any upstream service.

#### Scenario: Second request after a restart
- **WHEN** the same track is requested again after a server restart
- **THEN** it is served from the disk cache without upstream requests
