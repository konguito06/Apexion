# strategy-simulation Specification

## Purpose

Deterministic, explainable race-time simulation of pit strategies, a bounded optimiser over pit laps and compounds, and estimation of model parameters from a driver's historical laps.

## Requirements

### Requirement: Strategy simulation
`POST /api/simulations` SHALL accept `race_laps` (1–100), `compounds` (one per stint, each `SOFT`, `MEDIUM` or `HARD`), `pit_laps` (strictly increasing, each between 1 and `race_laps - 1`), `baseline_pace_seconds` (>0, ≤200, default 90), `pit_loss_seconds` (0–120, default 22), `degradation_seconds_per_lap` (0–2, default 0.075), non-empty parameter source labels and optional `year`, `event`, `session`, `driver` context. Each lap time SHALL equal baseline pace + compound adjustment (SOFT 0, MEDIUM 0.35, HARD 0.75 s) + tyre age × degradation, with tyre age 0 on the first lap of each stint. Pit loss SHALL be added once per stop after the completed in-lap. The response SHALL include totals, per-stint and per-lap breakdowns, pit stop details, the delta against a no-stop baseline on the first compound, the full assumptions and plain-language explanations.

#### Scenario: One-stop strategy
- **WHEN** a client simulates 50 laps on MEDIUM then HARD with a pit on lap 20
- **THEN** the response has two stints (laps 1–20 and 21–50), one pit stop and a total equal to the summed lap times plus one pit loss

#### Scenario: Invalid compound count
- **WHEN** a client sends two pit laps but only two compounds
- **THEN** the API responds 422 and the validation `detail` message contains "Provide one compound for each stint"

### Requirement: Bounded strategy optimiser
`POST /api/strategies/optimise` SHALL accept `race_laps`, `pit_loss_seconds`, `max_stops` (0–3, default 2), the same pace and degradation parameters and context as simulation, and evaluate a deterministic grid of pit laps and compound sequences with a minimum stint of four laps and at most 5,000 candidates, widening the pit-lap spacing as needed to stay under the limit. It SHALL return the five fastest results with deterministic tie-breaks plus `evaluated`, `candidate_space_size`, `candidate_limit`, `pit_lap_grid_step`, `minimum_stint_laps`, `max_stops`, `exhaustive_within_constraints`, an empty `regulatory_constraints_applied` list and a `search_description` that states no season tyre regulations were applied.

#### Scenario: Large search space
- **WHEN** a client optimises a 70-lap race with up to three stops
- **THEN** no more than 5,000 candidates are evaluated and the grid step reported is greater than one

#### Scenario: Ranking ties
- **WHEN** two candidates have the same total time
- **THEN** the one with fewer stops, then earlier pit laps, then alphabetical compounds ranks first

### Requirement: Strategy baseline estimation
`GET /api/sessions/{year}/{event}/drivers/{driver}/strategy-baseline?session=<name>` SHALL estimate `baseline_pace_seconds` and `degradation_seconds_per_lap` from that driver's representative dry-compound laps. Degradation SHALL be a median of within-stint, same-compound pair slopes and SHALL only be used when at least 12 representative laps and 20 slopes exist and the result is between 0 and 0.5 s per lap; otherwise the illustrative default SHALL be used and labelled as such. The response SHALL report `representative_laps`, `degradation_pair_slopes`, `fit_status`, source labels, limitations and `data_source`.

#### Scenario: Too few laps
- **WHEN** a driver has fewer than 12 representative laps
- **THEN** the degradation equals the illustrative default and its source label says so

### Requirement: Simulation independence from data source
Simulation and optimisation SHALL work without FastF1 or network access.

#### Scenario: FastF1 unavailable
- **WHEN** FastF1 cannot be imported
- **THEN** `POST /api/simulations` and `POST /api/strategies/optimise` still return results
