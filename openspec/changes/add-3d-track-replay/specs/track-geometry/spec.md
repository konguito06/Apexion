## Purpose

Provides a reconstructed, approximate 3D model of the circuit used in a session, in the same coordinate frame and units as replay car positions, so the viewer can draw the track and place every car on it without conversion.

## ADDED Requirements

### Requirement: Track geometry endpoint
The API SHALL expose `GET /api/sessions/{year}/{event}/track?session=<name>` (default `R`) returning HTTP 200 with:
- `circuit_name`
- `coordinate_system`: units `"m"`, z up, origin and axes as in the source timing frame
- `centreline`: an ordered, closed list of points with `x`, `y`, `z` and `distance_m`
- `length_m` and `width_m`
- `corners`
- `start_finish`
- `sector_boundaries_m`
- `rotation_deg`: the rotation that matches the official track map orientation
- `elevation_source`
- `provider` and `data_source`

The centreline SHALL have at most 2 m between consecutive points, and its first point SHALL be at the start/finish line (`distance_m` 0).

#### Scenario: Geometry for a loaded race
- **WHEN** a client requests the track for a race whose position data is available
- **THEN** the response contains a closed centreline starting at the start/finish line, with `length_m` within 2 % of the distance covered on the session's fastest clean lap

#### Scenario: Session without position data
- **WHEN** neither the circuit outline nor any lap position data is available for the session
- **THEN** the API responds 404 with `code` `no_data`

### Requirement: Alignment with car positions
Centreline, corners, start/finish and sector positions SHALL be in exactly the same frame and units as the `x`, `y`, `z` positions served by the session replay for that session, so that the source's position samples of a clean lap lie within the track's nominal width of the centreline.

#### Scenario: Fastest lap on the track
- **WHEN** the fastest clean lap's position samples are compared with the centreline
- **THEN** at least 95 % of them are within `width_m / 2` of the nearest centreline point

### Requirement: Elevation
Centreline `z` SHALL come from the source's position elevation of clean laps, expressed in metres relative to the lowest point of the centreline, and smoothed so that the gradient between consecutive centreline points never exceeds 20 %. `elevation_source` SHALL be `"position_data"` in that case. When the source has no usable elevation, `z` SHALL be 0 everywhere and `elevation_source` SHALL be `"none"`.

#### Scenario: Circuit with elevation change
- **WHEN** the track for a circuit with significant elevation change is requested
- **THEN** centreline `z` varies and `elevation_source` is `"position_data"`

#### Scenario: No elevation in source
- **WHEN** the position data has no Z values
- **THEN** all `z` values are 0 and `elevation_source` is `"none"`

### Requirement: Corners and sectors
Each corner SHALL include `number`, `letter` (empty string when none), `x`, `y`, `z`, `distance_m` along the centreline and `angle_deg` for label placement. When the source has no corner information, `corners` SHALL be an empty list. `sector_boundaries_m` SHALL list the distances of the sector 1/2 and 2/3 boundaries when they can be derived from timing, and be empty otherwise. `start_finish` SHALL include `x`, `y`, `z` and a `heading_deg` along the direction of travel.

#### Scenario: Corners available
- **WHEN** the circuit information lists 17 corners
- **THEN** the response has 17 corners ordered by `distance_m`

#### Scenario: Corners unavailable
- **WHEN** no circuit information is available
- **THEN** `corners` is empty and the rest of the geometry is still returned

### Requirement: Geometry honesty
`data_source` SHALL state that the geometry is reconstructed from timing-feed position data and is approximate, not surveyed. `width_m` SHALL be a documented nominal value, not a measurement.

#### Scenario: Provenance text
- **WHEN** a client receives track geometry
- **THEN** `data_source` says the geometry is a reconstruction from position data and names the provider

### Requirement: Geometry caching
Track geometry SHALL be cached on disk per season, event and session after it is first built, and served from the cache afterwards without contacting the upstream source.

#### Scenario: Second request
- **WHEN** the same track is requested a second time, including after a server restart
- **THEN** it is served from the cache without an upstream request
