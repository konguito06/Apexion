## Purpose

Gives clients the laps of a session to choose from. For any one lap, it provides the source position and car samples with distance along the lap, plus the detected braking and throttle points, so laps can be replayed and compared in 3D without inventing data.

## ADDED Requirements

### Requirement: Lap catalogue
The API SHALL expose `GET /api/sessions/{year}/{event}/lap-traces?session=<name>` (default `R`), resolving the session as `openf1-source` specifies. It SHALL respond 200 with:
- `year`, `event` and `session`: OpenF1's names for the resolved session (for example "Las Vegas Grand Prix" and "Race"), so a cached response is the same for every alias of the session
- `drivers`: each with `number` (integer), `code`, `name`, `team` and `team_color` (`#rrggbb`, or null when the source has none). `code` is the source's three-letter code, or the car number as text when the source has none. `name` is the first and last name (else the source's full name), or null; `team` is null when the source has none. Drivers are ordered by their fastest valid lap, then those without one by car number. A car that has laps but no `/drivers` entry is listed under its number with null `name`, `team` and `team_color`.
- `laps`: each with `driver` (code), `lap`, `lap_time_s`, `sector_times_s` (always three values, each possibly null), `qualifying_phase` (1, 2 or 3 in qualifying and sprint qualifying sessions when the source marks the phases, otherwise null) and `labels`. Laps are ordered by the drivers' order, then by lap number.
- `fastest`: the `driver` and `lap` of the session's fastest valid lap, or null
- `provider` and `data_source`

`labels` SHALL contain any of the following, always in this order:
- `fastest`, `personal_best`;
- `pit_out` (the source's pit-out flag), `pit_in` (the lap that ends in the pit lane: the lap before the same driver's pit-out lap, or a driver's last lap that `/pit` names with a row not dated within 1 s of that lap's start; never from `/pit` alone for a lap that has a next lap);
- `standing_start` (lap 1 of a race or sprint);
- `safety_car`, `vsc`, `red_flag` (when that neutralisation overlaps the lap);
- `deleted` (race control deleted the lap time);
- `incomplete` (the lap has no start or no end time, so it cannot be traced).

A valid lap has a lap time and is not deleted, incomplete, or a pit-in or pit-out lap. Lap and sector times the source does not provide SHALL be null, never estimated. When two valid laps have the same time, the earlier one is `fastest` (or the driver's `personal_best`).

A lap's window runs from its start to its start plus its lap time, but SHALL NOT run past the same driver's next lap start: a lap ends where the next one begins, even when the source's lap time is longer (the source can count a pit-out lap's time from the end of the previous lap, including the time in the garage before the lap's start). `lap_time_s` stays the source's value. Without a lap time it ends at the same driver's next lap start, but only when that comes within twice the session's median lap time: a later next lap means the car stopped in between (in the garage, or for a red flag), so the lap's end is unknown and the lap is `incomplete`.

Neutralisation periods come from race control messages classified like the rest of the app (`race_control._classify`):
- a safety car runs until "safety car in this lap", a VSC until "VSC ending", and a red flag until the next restart message ("... WILL RESUME ...") or, failing that, the next track-wide green flag;
- a red flag ends an open safety car or VSC period, and a safety car ends an open VSC;
- a "safety car in this lap" with no safety car open, after a red-flag restart, ends a safety-car period that began at the restart (a restart behind the safety car);
- a period that never ends runs to the end of the session.

A lap is `deleted` when race control deleted its time: the car and lap come from the message text, or, when the text names no lap, from the deleted time matched (to the millisecond) against the driver's lap times. A later "REINSTATED" message for the same lap removes the label. A qualifying phase starts at the earliest message carrying it; laps starting before the first phase belong to the first phase.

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

#### Scenario: Lap time longer than the lap
- **WHEN** a pit-out lap starts at the pit exit with a 420 s lap time that counts 300 s in the garage before its start, and the driver's next lap starts 120 s after it
- **THEN** its `lap_time_s` is 420 s and its window, and so its trace, covers the 120 s up to the next lap's start

#### Scenario: In-lap before a break
- **WHEN** a qualifying in-lap has no lap time and the driver's next lap starts in the next phase, twenty minutes later
- **THEN** the in-lap carries `incomplete` rather than a twenty-minute window

### Requirement: Lap trace
The API SHALL expose `GET /api/sessions/{year}/{event}/lap-traces/{driver}/{lap}?session=<name>`, where `driver` is the driver code (for example `NOR`, matched without regard to case). It SHALL respond 200 with:
- `year`, `event` and `session` as in the catalogue
- `driver`, `lap`, `lap_time_s`, `sector_times_s` and `labels`
- `position`: source samples, each with `t_s` (seconds from the lap start), `x`, `y` and `z` (metres, in the track geometry's frame; `z` null when the source has no height), `distance_m` and `pit_lane` (true for a sample in the pit lane, see Source samples only)
- `car`: source samples, each with `t_s`, `speed_kph`, `gear`, `throttle_pct`, `brake` (1 when the source value is above 0, else 0), `rpm` and `drs` (the source's DRS state code); any of them null when the source does not send it
- `channels`: one per car sample field, in this order, each with `name` (the field's name), `unit` and `available`: `speed_kph` "km/h", `gear` "", `throttle_pct` "%", `brake` "on/off", `rpm` "rpm", `drs` "state"
- `events` and `detection_rules` (see Driving events)
- `sample_interval_s`: an object `{position, car}` with the median interval in seconds between position samples and between car samples, each null with fewer than two samples
- `notes`: a list of plain-language data limitations (strings)
- `provider` and `data_source`

The samples SHALL cover from 2 s before the lap start to 2 s after its end, so that both ends can be interpolated. `distance_m` SHALL be measured along the track centreline from the start/finish line, by projecting each position sample onto it. It SHALL never decrease within a response, including on pit-lane samples, and it SHALL be negative before the line. Distances are unwrapped so that the lap start lies within half a lap of 0. `z` SHALL share the track's datum (its lowest centreline point is 0): the source heights are shifted by one constant per lap, the median difference between the lap's heights and the centreline heights at the same distances.

The trace's `/location` and `/car_data` requests SHALL use the same driver and time filter as the track build, so a lap the track was built from costs one request.

Errors:
- 404 for a driver not in the session, a lap that driver did not drive, or a lap without position or car data (no source sample inside the lap, or every position sample inside it dropped as a glitch);
- 404 for an `incomplete` lap, with a `detail` saying the lap has no end time (or no start time);
- 404 when the session has no track to measure distances on (see `track-geometry`);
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

#### Scenario: Track that crosses itself
- **WHEN** a lap passes a crossover such as Suzuka's bridge
- **THEN** each sample keeps the distance of the branch being driven, with no jump to the other branch

### Requirement: Source samples only
Samples SHALL be the source's own samples. They are converted to metres, seconds and an on/off brake value (1 when the source value is above 0, else 0), but SHALL NOT be resampled or smoothed. Gaps in the source SHALL stay gaps.

Glitches and the pit lane:
- Position samples implying a speed above 400 km/h SHALL be dropped as glitches. The implied speed is the straight-line distance between two samples over the time between them plus 0.2 s, because each timestamp is only good to about ±0.1 s. The largest set of samples in which no step between consecutive kept samples is too fast is kept, so a glitch is dropped rather than the good samples around it.
- On laps labelled `pit_in` or `pit_out`, and on a driver's last lap, a position sample more than 2.5 m from the centreline is off the line. Consecutive off-line samples form a run; up to two consecutive samples back within 2.5 m inside a run SHALL NOT end it. On a `pit_out` lap the run containing the first sample of the lap window, and on a `pit_in` lap the run containing the last sample, SHALL be kept and returned with `pit_lane` true (a lap with both labels gets both), and so SHALL the run containing the last sample of a driver's last lap, and any off-line run on a `pit_in` or `pit_out` lap that lasts more than 10 s (a pit-lane visit in the middle of the window). Other off-line runs SHALL NOT be flagged. Every other sample SHALL have `pit_lane` false.
- Any position sample lying more than three track widths (36 m) from the centreline that is not flagged `pit_lane` SHALL also be dropped as a glitch, on every lap.
- `notes` SHALL state how many samples were dropped, including when none were, and why.

`notes` SHALL always start with these four statements, in this order:
- brake is on/off without pressure;
- positions arrive about four times per second;
- positions are matched by the timing feed to a single reference line, so racing lines and side-by-side positions are not available;
- along the track, positions are good to about ±0.1 s, which is several metres at speed.

They are followed by the dropped count, then, when they apply: how many samples are in the pit lane, how many gaps between position samples are longer than 1 s (and the longest), each channel the source does not publish for the lap, and, when the lap time is more than 1 s longer than the lap's window, that the trace ends at the next lap's start (with the time from the end of the previous lap to this lap's start when it accounts for the difference).

A channel whose values are all null SHALL be listed with `available` false, so clients show it as not published rather than as zero or closed.

#### Scenario: 2026 DRS
- **WHEN** a client requests a lap from a 2026 session
- **THEN** the `drs` channel has `available` false, every `drs` value is null, and `notes` says the source publishes no DRS values for the lap

#### Scenario: Position glitch
- **WHEN** on a lap that is neither a pit-in nor a pit-out lap one position sample lies 200 m away from the track
- **THEN** that sample is not returned and `notes` says one sample was dropped

#### Scenario: Timestamp jitter
- **WHEN** two consecutive position samples 20 m apart are stamped 0.14 s apart
- **THEN** both are kept: the step is within 400 km/h once the timestamps' precision is allowed for

#### Scenario: Dropout
- **WHEN** the source sends no position sample for 3.5 s
- **THEN** no sample is added in the gap, and `notes` mentions a gap longer than 1 s

#### Scenario: Pit lane
- **WHEN** a client requests a `pit_in` lap whose last position samples lie 100 m from the centreline in the pit lane
- **THEN** those samples are returned with `pit_lane` true, and their `distance_m` never decreases

#### Scenario: Pit lane close to the track
- **WHEN** a client requests a `pit_out` lap whose first position samples lie 3.5 to 5 m from the centreline in the pit lane, until the car joins the track
- **THEN** all of those samples are returned with `pit_lane` true, and the samples on the track have `pit_lane` false

#### Scenario: Pit-lane sample snapped onto the track line
- **WHEN** a single position sample inside the pit lane of a `pit_in` lap lies on the centreline
- **THEN** it is returned with `pit_lane` true, like the samples around it

#### Scenario: In-lap in qualifying
- **WHEN** a driver's lap 5 ends in the pit lane, lap 6 is a pit-out lap, and `/pit` names lap 6 with a `date` at lap 6's start
- **THEN** lap 5 is labelled `pit_in` and lap 6 `pit_out` only

#### Scenario: Last lap ending in the pit lane
- **WHEN** a client requests a driver's last lap of a qualifying session, with no `pit_in` label, whose last position samples lie 15 m from the centreline
- **THEN** those samples are returned with `pit_lane` true

#### Scenario: Pit-lane visit in the middle of a pit lap
- **WHEN** on a `pit_in` lap position samples lie 15 m from the centreline for 30 s in the middle of the window
- **THEN** they are returned with `pit_lane` true

#### Scenario: Off the line on the track during a pit lap
- **WHEN** on a `pit_in` lap position samples lie 8 m from the centreline for a second in the middle of the lap
- **THEN** they are returned with `pit_lane` false, and none is dropped

#### Scenario: Off the line on a lap that is not a pit lap
- **WHEN** on a lap that is neither a pit-in nor a pit-out lap position samples lie 15 m from the centreline
- **THEN** they are returned with `pit_lane` false, and none is dropped

#### Scenario: Brake value above 100
- **WHEN** the source reports a brake value of 104
- **THEN** that car sample has `brake` 1

### Requirement: Driving events
`events` SHALL list the lap's driving events, ordered by distance (then time, then in the order of the types below). Each event SHALL have:
- `type`: `brake_on`, `brake_off`, `min_speed`, `throttle_on` or `full_throttle`;
- `t_s`, `distance_m`, `x`, `y` and `z`;
- `speed_kph` and `gear` (the car sample's values, null when the source has none);
- `corner`: the corner of the event's braking zone (see below), else null;
- `uncertainty_m`: the speed in metres per second times the median interval between car samples (null without a speed).

`distance_m`, `x`, `y` and `z` are the position samples interpolated at the event's time. An event outside the time span of the position samples cannot be placed and is not listed.

`detection_rules` SHALL describe the thresholds used, as an object mapping each rule name (`brake`, `brake_on`, `brake_off`, `min_speed`, `throttle_on`, `full_throttle`, `corner`, `uncertainty_m` and `samples`) to a plain-language sentence. The rules are:
- brake is 1 when the source value is above 0, else 0;
- `brake_on` when brake changes from 0 to 1 and stays 1 for at least two consecutive car samples;
- `brake_off` at the first car sample after a `brake_on` where brake is back to 0;
- `throttle_on` at the first car sample after a `brake_on`, before the next `brake_on`, with the brake off and throttle of at least 10 % and rising (above the previous sample);
- `min_speed` at the lowest speed from a `brake_on` up to (not including) its `throttle_on`; there is none when no `throttle_on` follows before the next `brake_on`;
- `full_throttle` at the first car sample from the `throttle_on` on (it may be the same sample) with throttle of at least 98 %, before the next `brake_on`.

Detection SHALL use the source car samples, never interpolated values; every event sits on a source car sample. A missing value never starts or completes an event. When the track has no corners, `corner` SHALL be null and `data_source` SHALL say so.

A braking zone is a `brake_on` and the `brake_off`, `min_speed`, `throttle_on` and `full_throttle` detected after it, before the next `brake_on`. Every event of a zone SHALL carry the same `corner`:
- the number of the nearest corner within 300 m of the zone's `min_speed`, ahead or behind along the centreline;
- when the zone has no `min_speed` that can be placed, the number of the nearest corner within 300 m ahead of the zone's `brake_on`;
- null when no corner is that near, and null when neither the `min_speed` nor the `brake_on` can be placed, rather than a corner looked up from a later event of the zone.

#### Scenario: Braking into turn 1
- **WHEN** a driver goes from full throttle to braking before turn 1
- **THEN** the events include a `brake_on` with the speed at that point and `corner` 1, followed by a `min_speed` and a `throttle_on`

#### Scenario: Single-sample brake blip
- **WHEN** brake is 1 for a single car sample on a straight
- **THEN** no `brake_on` event is recorded for it

#### Scenario: Lift without braking
- **WHEN** a driver lifts off the throttle and back on without braking
- **THEN** no event is recorded

#### Scenario: Throttle point after the apex
- **WHEN** a zone's `min_speed` is nearest turn 5 and its `throttle_on` lies closer to turn 6, which is ahead of it
- **THEN** every event of the zone, the `throttle_on` and `full_throttle` included, has `corner` 5

#### Scenario: Braking zone without a throttle point
- **WHEN** a driver brakes, releases and brakes again before the throttle comes back on, so the first zone has no `min_speed`
- **THEN** the first zone's `brake_on` and `brake_off` both carry the nearest corner within 300 m ahead of that `brake_on`

#### Scenario: Throttle while braking
- **WHEN** throttle rises above 10 % while the brake is still on
- **THEN** that sample is not the `throttle_on`; the first rising sample with the brake off is

#### Scenario: Stated precision
- **WHEN** a `brake_on` is detected at 320 km/h with car samples about 0.24 s apart
- **THEN** its `uncertainty_m` is about 21 m

### Requirement: Cached catalogues and traces
A finished session's catalogue (more than 24 hours after the session ended) SHALL be stored on disk next to the session's track, under `backend/.cache/track/<year>/<event-slug>/<session code>/lap-traces/`, and served from there before the session is resolved, so no upstream service is asked. A trace SHALL be stored there too, but only when the track it was measured on has corners. A trace measured on a track without corners SHALL be kept in memory for 10 minutes, like that track, and then rebuilt. Anything of a session that is not final yet SHALL be kept in memory for 60 s. Each file is written to a temporary file and moved into place; a partly written, corrupt or outdated file SHALL be ignored and replaced.

#### Scenario: After a restart
- **WHEN** a finished session's catalogue and a trace on a track with corners were served once and the server restarts
- **THEN** both are served again without any request to OpenF1 or MultiViewer

#### Scenario: Trace during a MultiViewer outage
- **WHEN** a trace is built while the track has no corners
- **THEN** it is not written to disk, and once MultiViewer is back and 10 minutes have passed, the rebuilt trace names corners
