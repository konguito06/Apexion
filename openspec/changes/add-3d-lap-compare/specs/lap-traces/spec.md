## Purpose

Gives clients the laps of a session to choose from. For any one lap, it provides the source position and car samples with distance along the lap, plus the detected braking and throttle points, so laps can be replayed and compared in 3D without inventing data.

## ADDED Requirements

### Requirement: Lap catalogue
The API SHALL expose `GET /api/sessions/{year}/{event}/lap-traces?session=<name>` (default `R`), resolving the session as `openf1-source` specifies. It SHALL respond 200 with:
- `drivers`: each with `number`, `code`, `name`, `team` and `team_color` (`#rrggbb`, or null when the source has none)
- `laps`: each with `driver` (code), `lap`, `lap_time_s`, `sector_times_s` (three values, each possibly null), `qualifying_phase` (1, 2 or 3 in qualifying sessions when the source marks the phases, otherwise null) and `labels`
- `fastest`: the `driver` and `lap` of the session's fastest valid lap, or null
- `provider` and `data_source`

`labels` SHALL contain any of:
- `fastest`, `personal_best`;
- `pit_out`, `pit_in`;
- `standing_start` (lap 1 of a race or sprint);
- `safety_car`, `vsc`, `red_flag` (when that neutralisation overlaps the lap);
- `deleted` (race control deleted the lap time);
- `incomplete` (the lap has no end time, so it cannot be traced).

A valid lap has a lap time and is not deleted, incomplete, or a pit-in or pit-out lap. Lap and sector times the source does not provide SHALL be null, never estimated.

Errors: 422 and 404 as in session resolution, and 503 when OpenF1 fails.

#### Scenario: Qualifying catalogue
- **WHEN** a client requests the catalogue of a qualifying session
- **THEN** every driver's laps are listed with their times, and the session's fastest valid lap carries the `fastest` label and is named in `fastest`

#### Scenario: Safety car lap
- **WHEN** a safety car was deployed during lap 19 of a race
- **THEN** each driver's lap that overlaps the safety-car period carries the `safety_car` label

#### Scenario: Deleted lap
- **WHEN** race control deleted NOR's lap 5 time in qualifying
- **THEN** that lap carries `deleted` and is not the session's `fastest`

### Requirement: Lap trace
The API SHALL expose `GET /api/sessions/{year}/{event}/lap-traces/{driver}/{lap}?session=<name>`, where `driver` is the driver code (for example `NOR`). It SHALL respond 200 with:
- `driver`, `lap`, `lap_time_s`, `sector_times_s` and `labels`
- `position`: source samples, each with `t_s` (seconds from the lap start), `x`, `y` and `z` (metres, in the track geometry's frame), `distance_m` and `pit_lane` (true for a sample in the pit lane, see Source samples only)
- `car`: source samples, each with `t_s`, `speed_kph`, `gear`, `throttle_pct`, `brake` (1 when the source value is above 0, else 0), `rpm` and `drs` (null when not published)
- `channels`: each with `name`, `unit` and `available`
- `events` and `detection_rules` (see Driving events)
- `sample_interval_s`: the median interval between position samples and between car samples
- `notes`: plain-language data limitations
- `provider` and `data_source`

The samples SHALL cover from 2 s before the lap start to 2 s after its end, so that both ends can be interpolated. `distance_m` SHALL be measured along the track centreline from the start/finish line, by projecting each position sample onto it. It SHALL never decrease within a response, including on pit-lane samples, and it SHALL be negative before the line.

Errors:
- 404 for a driver not in the session, a lap that driver did not drive, or a lap without position or car data;
- 404 for an `incomplete` lap, with a `detail` saying the lap has no end time;
- 422 and 503 as above.

#### Scenario: Qualifying push lap
- **WHEN** a client requests VER's fastest qualifying lap
- **THEN** the position and car samples cover that lap plus 2 s either side, and `distance_m` runs from about 0 at the line to about the track length at the finish

#### Scenario: Standing start
- **WHEN** a client requests lap 1 of a race for a car starting behind the line
- **THEN** the lap carries `standing_start`, and its first position samples have negative `distance_m`

#### Scenario: Lap not driven
- **WHEN** a client requests a lap number the driver did not drive
- **THEN** the API responds 404

### Requirement: Source samples only
Samples SHALL be the source's own samples. They are converted to metres, seconds and an on/off brake value (1 when the source value is above 0, else 0), but SHALL NOT be resampled or smoothed. Gaps in the source SHALL stay gaps.

Glitches and the pit lane:
- Position samples implying a speed above 400 km/h SHALL be dropped as glitches.
- On laps not labelled `pit_in` or `pit_out`, position samples lying more than three track widths from the centreline SHALL also be dropped as glitches.
- On `pit_in` and `pit_out` laps, such samples SHALL be kept and returned with `pit_lane` true. Every other sample SHALL have `pit_lane` false.
- `notes` SHALL state how many samples were dropped.

`notes` SHALL always state that:
- brake is on/off without pressure;
- positions arrive about four times per second;
- positions are matched by the timing feed to a single reference line, so racing lines and side-by-side positions are not available;
- along the track, positions are good to about ±0.1 s, which is several metres at speed.

A channel whose values are all null SHALL be listed with `available` false, so clients show it as not published rather than as zero or closed.

#### Scenario: 2026 DRS
- **WHEN** a client requests a lap from a 2026 session
- **THEN** the `drs` channel has `available` false and every `drs` value is null

#### Scenario: Position glitch
- **WHEN** on a lap that is neither a pit-in nor a pit-out lap one position sample lies 200 m away from the track
- **THEN** that sample is not returned and `notes` says one sample was dropped

#### Scenario: Pit lane
- **WHEN** a client requests a `pit_in` lap whose last position samples lie 100 m from the centreline in the pit lane
- **THEN** those samples are returned with `pit_lane` true, and their `distance_m` never decreases

#### Scenario: Brake value above 100
- **WHEN** the source reports a brake value of 104
- **THEN** that car sample has `brake` 1

### Requirement: Driving events
`events` SHALL list the lap's driving events, ordered by distance. Each event SHALL have:
- `type`: `brake_on`, `brake_off`, `min_speed`, `throttle_on` or `full_throttle`;
- `t_s`, `distance_m`, `x`, `y` and `z`;
- `speed_kph` and `gear`;
- `corner`: the number of the nearest corner within 300 m ahead (or behind, for `min_speed`), else null;
- `uncertainty_m`: the speed in metres per second times the median interval between car samples.

`detection_rules` SHALL describe the thresholds used. The rules are:
- brake is 1 when the source value is above 0, else 0;
- `brake_on` when brake changes from 0 to 1 and stays 1 for at least two consecutive car samples;
- `brake_off` when it returns to 0;
- `min_speed` at the lowest speed between a `brake_on` and the following `throttle_on`;
- `throttle_on` at the first sample after `min_speed` with throttle of at least 10 % and rising;
- `full_throttle` at the first following sample with throttle of at least 98 %.

Detection SHALL use the source car samples, never interpolated values. When the track has no corners, `corner` SHALL be null.

#### Scenario: Braking into turn 1
- **WHEN** a driver goes from full throttle to braking before turn 1
- **THEN** the events include a `brake_on` with the speed at that point and `corner` 1, followed by a `min_speed` and a `throttle_on`

#### Scenario: Single-sample brake blip
- **WHEN** brake is 1 for a single car sample on a straight
- **THEN** no `brake_on` event is recorded for it

#### Scenario: Stated precision
- **WHEN** a `brake_on` is detected at 320 km/h with car samples about 0.24 s apart
- **THEN** its `uncertainty_m` is about 21 m
