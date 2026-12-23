# race-control Specification

## Purpose

Session-wide race events (flags, safety cars, penalties, investigations, deleted laps), neutralisation periods, pit stops and timing-screen lap data derived from FastF1 session data.

## Requirements

### Requirement: Neutralisation periods
`GET /api/sessions/{year}/{event}/race-control?session=<name>` SHALL return `periods` built from the track status timeline. Each period SHALL have `kind` (`yellow`, `safety_car`, `red_flag` or `vsc`), `start_seconds`, `end_seconds`, `start_lap` and `end_lap`, where laps are the leader's lap at that session time. Consecutive entries of the same kind SHALL be merged, the "VSC ending" status SHALL be folded into the VSC period it closes, and periods without a start lap SHALL be dropped.

#### Scenario: Safety car period
- **WHEN** the track status shows a safety car from lap 12 to lap 15
- **THEN** one `safety_car` period with `start_lap` 12 and `end_lap` 15 is returned

### Requirement: Race events
The same response SHALL include `events` classified from race control messages into `safety_car`, `safety_car_end`, `vsc`, `vsc_end`, `red_flag`, `yellow`, `warning`, `penalty`, `investigation`, `lap_deleted` and `restart`, each with `kind`, `lap`, `sector`, `message` and `drivers` (three-letter codes found in the message). Messages saying "no further action" and served penalties SHALL be excluded. A `restart` event SHALL be added on the lap after each safety car or red flag period ends. Events SHALL be ordered by lap with lap-less events last.

#### Scenario: Penalty message
- **WHEN** race control issues "5 SECOND TIME PENALTY FOR CAR 1 (NOR)"
- **THEN** a `penalty` event with `drivers` `["NOR"]` is returned

#### Scenario: Served penalty ignored
- **WHEN** a message reports a penalty as served
- **THEN** no penalty event is created for it

### Requirement: Pit stops
The same response SHALL include `pit_stops`, one per pit entry that has a following lap, with `driver`, `lap`, `from_compound`, `to_compound`, `pit_lane_seconds` (pit exit minus pit entry, null when not positive or unknown) and `under` (the neutralisation kind active on that lap, or null). Stops SHALL be sorted by lap then driver.

#### Scenario: Stop under safety car
- **WHEN** a driver pits on a lap inside a safety car period
- **THEN** that stop has `under` equal to `"safety_car"`

### Requirement: Session timing
`GET /api/sessions/{year}/{event}/timing?session=<name>` SHALL return `laps` for all drivers, each with `driver`, `lap`, `seconds`, `sector_1`, `sector_2`, `sector_3`, `compound`, `tyre_life`, `pit_in`, `pit_out`, `deleted`, `deleted_reason` and `personal_best`, plus `data_source`.

#### Scenario: Deleted lap
- **WHEN** a lap was deleted for track limits
- **THEN** that lap has `deleted` true and a `deleted_reason`
