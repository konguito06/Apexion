# model-evaluation Specification

## Purpose

Reproducible, race-held-out evaluation of the lap-time model against a simple baseline, and an endpoint that reports only results that were actually generated.

## Requirements

### Requirement: Saved report only
`GET /api/models/metrics` SHALL return the saved evaluation report from `APEXION_MODEL_EVALUATION_REPORT` (default `backend/artifacts/model_evaluation.json`). When the report is missing or unreadable it SHALL return a report with `status` `"not_run"`, null `metrics` and `baseline_metrics`, and a `message` explaining how to generate it. The endpoint SHALL never compute or claim metrics on request.

#### Scenario: No report generated
- **WHEN** no evaluation report file exists
- **THEN** the endpoint returns `status` `"not_run"` with null metrics

#### Scenario: Saved report
- **WHEN** a valid report file exists
- **THEN** the endpoint returns its contents unchanged

### Requirement: Evaluation command
Running `python -m app.evaluation --years <years> --max-events-per-season <n>` SHALL load race lap timing (without telemetry) for the earliest `n` races of each season (`0` meaning all), hold out the chronologically last 20 % of races, fit tyre degradation only on training races, score eligible green-flag laps after three calibration laps per driver and race, compare against a constant-median baseline, and write a JSON report recording model version, split, races, filters, exclusions, retrieval successes and failures and generation time.

#### Scenario: Unavailable event skipped
- **WHEN** one race in the requested sample cannot be loaded
- **THEN** it is recorded under skipped races and the evaluation continues with the others
