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
- `elevation_source` (`"position_data"` or `"none"`) and `corners_source` (`"multiviewer"` or `"none"`)
- `provider` and `data_source`

The centreline SHALL have at most 2 m between consecutive points. Its first point SHALL be on the start/finish line with `distance_m` 0, and its points SHALL follow the direction of travel.

In this capability, a clean lap is a lap with a lap time that is neither a pit-out nor a pit-in lap.

Errors:
- 422 and 404 as in session resolution;
- 404 when no clean lap of the session has position samples, with a `detail` saying the session has no position data to build the track from;
- 503 when OpenF1 fails.

#### Scenario: Geometry for a race
- **WHEN** a client requests the track of a 2026 race
- **THEN** the response contains a closed centreline that starts at the start/finish line, follows the direction of travel, and has a `length_m` within 2 % of the distance covered on the session's fastest clean lap, computed from that lap's speed

#### Scenario: No position data
- **WHEN** no clean lap of the session has position samples
- **THEN** the API responds 404 with a `detail` saying the session has no position data to build the track from

### Requirement: Centreline from the session's laps
The centreline SHALL be built from the position samples of the session's three fastest clean laps, from different drivers where possible. Laps without position samples SHALL be skipped, and the centreline SHALL be built from those that have them. Their samples SHALL be merged into one line by the median of their positions per metre along a provisional line, closed, and resampled every 1 m along a smooth spline. The circuit outline service's outline SHALL NOT be used as the centreline.

Building the track requires the position data of a few laps; those responses SHALL be cached as `openf1-source` specifies.

#### Scenario: Built from three laps
- **WHEN** the session's three fastest clean laps all have position samples
- **THEN** the centreline is the merged line of those three laps

#### Scenario: One lap without positions
- **WHEN** one of the three fastest clean laps has no position samples
- **THEN** the centreline is built from the other two

### Requirement: Alignment with car positions
The centreline, corners and start/finish line SHALL use the same frame and units as the positions that `lap-traces` serves for the session. At least 95 % of the position samples of the session's fastest clean lap SHALL lie within 1 m of the centreline. `length_m` SHALL be checked against the distance integrated from the fastest clean lap's speed, never against the official circuit length.

#### Scenario: Fastest lap on the centreline
- **WHEN** the fastest clean lap's position samples are compared with the centreline
- **THEN** at least 95 % of them are within 1 m of the nearest centreline point

### Requirement: Elevation
Centreline `z` SHALL come from the elevation in the same laps' position samples, in metres relative to the lowest centreline point. It SHALL be taken as the median per metre, smoothed with a 50 m running median, and clamped so that the gradient between consecutive points never exceeds 20 %. `elevation_source` SHALL then be `"position_data"`. When the source has no usable elevation, `z` SHALL be 0 everywhere and `elevation_source` SHALL be `"none"`.

#### Scenario: Hilly circuit
- **WHEN** the track of a circuit with large elevation changes is requested
- **THEN** centreline `z` varies, no gradient exceeds 20 %, and `elevation_source` is `"position_data"`

#### Scenario: Crossover bridge
- **WHEN** at a crossover one position sample per lap reports the height of the road below
- **THEN** the centreline `z` does not dip there, and no gradient exceeds 20 %

#### Scenario: No elevation in the source
- **WHEN** the position samples carry no usable elevation
- **THEN** every `z` is 0 and `elevation_source` is `"none"`

### Requirement: Corners and start/finish line
Corners and `rotation_deg` SHALL come from the circuit outline service. Each corner SHALL include:
- `number` and `letter` (an empty string when there is none);
- `x`, `y`, `z` and `distance_m` along the centreline, found by projecting the corner's position onto the centreline;
- `angle_deg`, for placing labels;
- `side` (`"left"` or `"right"`): the inside of the bend.

Corners SHALL be ordered by `distance_m`, and `corners_source` SHALL be `"multiviewer"`. When the circuit outline service is unavailable, `corners` SHALL be an empty list, `rotation_deg` SHALL be 0 and `corners_source` SHALL be `"none"`; the rest of the geometry SHALL still be returned.

`start_finish` SHALL include `x`, `y`, `z` and `heading_deg` along the direction of travel. It SHALL be the median of the lap-start crossings of the sampled laps.

#### Scenario: Corners available
- **WHEN** the circuit outline service lists 17 corners for the circuit
- **THEN** the response has 17 corners ordered by `distance_m`, each with a `side`, and `corners_source` is `"multiviewer"`

#### Scenario: Outline service unavailable
- **WHEN** the circuit outline service cannot be reached
- **THEN** `corners` is empty, `rotation_deg` is 0, `corners_source` is `"none"`, and the centreline, elevation and start/finish line are still returned from the session's laps

### Requirement: Geometry honesty
`data_source` SHALL say that the geometry is reconstructed from public timing data, that it is approximate and not surveyed, and that the centreline is the timing feed's reference line, not a racing line. It SHALL name the circuit outline service when its corners are used, and SHALL say when there are no corners or map rotation because the service was unavailable.

`width_m` SHALL be a documented nominal value of 12 m, not a measurement, as `width_source` states. The API SHALL NOT return kerbs, run-off areas or scenery, because its sources do not contain them.

#### Scenario: Provenance text
- **WHEN** a client receives track geometry
- **THEN** `data_source` says the geometry is a reconstruction and approximate, and `width_source` is `"nominal"`

#### Scenario: Corners missing
- **WHEN** the track was built while the circuit outline service was unavailable
- **THEN** `data_source` says the track has no corners or map rotation because the service was unavailable

### Requirement: Geometry caching
Once built from a finished session with corners, track geometry SHALL be stored on disk per season, event and session. It SHALL be served from there afterwards, including after a server restart, without contacting any upstream service.

A track built while the circuit outline service was unavailable (`corners_source` `"none"`) SHALL NOT be written to disk. It SHALL be kept in memory for at most 10 minutes and then rebuilt, so that corners appear once the service is back.

#### Scenario: Second request after a restart
- **WHEN** the same track is requested again after a server restart
- **THEN** it is served from the disk cache without upstream requests

#### Scenario: Corners return after an outage
- **WHEN** a track was built while the circuit outline service was unavailable, and it is requested again more than 10 minutes later with the service back
- **THEN** it was never written to disk, and the new response has corners and `corners_source` `"multiviewer"`
