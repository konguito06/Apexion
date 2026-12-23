## MODIFIED Requirements

### Requirement: Health endpoint
The API SHALL expose `GET /api/health` returning HTTP 200 with `status` set to `"ok"`, `data_provider` set to `"FastF1"` when the FastF1 library is importable or `"unavailable"` when it is not, and `f1_account_configured` set to true only when both `F1_USERNAME` and `F1_PASSWORD` are non-empty in the server environment. The health endpoint SHALL NOT contact upstream data sources and SHALL NOT reveal the credential values.

#### Scenario: FastF1 installed
- **WHEN** a client requests `GET /api/health` and FastF1 is importable
- **THEN** the API responds 200 with `status` `"ok"` and `data_provider` `"FastF1"`

#### Scenario: FastF1 missing
- **WHEN** a client requests `GET /api/health` and FastF1 failed to import
- **THEN** the API responds 200 with `data_provider` equal to `"unavailable"` and simulation endpoints keep working

#### Scenario: Credentials not configured
- **WHEN** `F1_USERNAME` or `F1_PASSWORD` is unset or empty
- **THEN** the health response has `f1_account_configured` false

#### Scenario: Credentials configured
- **WHEN** both variables are set
- **THEN** the health response has `f1_account_configured` true and contains no part of either value

### Requirement: Error response format
Every error response SHALL be JSON with a human-readable string `detail` and a machine-readable string `code`. Request validation failures SHALL use HTTP 422 with `code` `validation_error`, a `detail` that joins the violated rules' messages, and the original validation error objects under `errors`. Requested data that is empty for the selection SHALL use HTTP 404 with `code` `no_data`. Failures to obtain data from the upstream source SHALL use HTTP 503 with `code` `upstream_auth_required` or `upstream_unavailable`.

#### Scenario: Invalid request body
- **WHEN** a client posts a simulation with a pit lap equal to the final race lap
- **THEN** the API responds 422 with `code` `validation_error`, a string `detail` explaining the pit-lap constraint and an `errors` list

#### Scenario: Handler error
- **WHEN** a route handler rejects a request, for example a lap with no telemetry
- **THEN** the API responds with a string `detail` and the matching `code`

#### Scenario: Upstream session failure
- **WHEN** FastF1 cannot load the requested session
- **THEN** the API responds 503 with a string `detail` and `code` `upstream_auth_required` or `upstream_unavailable`

### Requirement: Upstream failure explanation
When FastF1 reports that session data was not loaded and F1 account credentials are not configured, the API SHALL respond 503 with `code` `upstream_auth_required` and a `detail` stating that F1 timing data requires an F1 TV Access (or higher) account set through `F1_USERNAME` and `F1_PASSWORD`, and that previously cached sessions still load. When credentials are configured and data still is not loaded, the API SHALL respond 503 with `code` `upstream_unavailable` and a `detail` suggesting a check of the account's plan and the upstream availability. Other upstream exceptions SHALL be reported with `code` `upstream_unavailable` and `detail` of the form `"<feature> unavailable: <reason>"`.

#### Scenario: Session data not loaded
- **WHEN** no credentials are configured and a session route fails because FastF1 data "has not been loaded yet"
- **THEN** the API responds 503 with `code` `upstream_auth_required` and a `detail` that names the feature, says the account is required and mentions `F1_USERNAME` and `F1_PASSWORD`

#### Scenario: Account configured but load fails
- **WHEN** credentials are configured and FastF1 still loads no session data
- **THEN** the API responds 503 with `code` `upstream_unavailable`

#### Scenario: Other upstream exception
- **WHEN** FastF1 raises an error that is not an input or authentication problem, such as a network timeout
- **THEN** the API responds 503 with `code` `upstream_unavailable` and `detail` of the form `"session data unavailable: <reason>"`

## ADDED Requirements

### Requirement: Session route input validation
Every `/api/sessions/{year}/{event}/...` route SHALL reject a `year` outside the supported seasons with 422 and `code` `invalid_season`. A `session` value that is not a recognised session name or code (such as `R`, `Q`, `S`, `SQ`, `FP1`–`FP3`, or the schedule's session names) SHALL return 422 with `code` `invalid_session`. An `event` that FastF1 cannot match to an event of that season SHALL return 404 with `code` `event_not_found`, and the `detail` SHALL name the event that was requested. None of these cases SHALL be reported as an upstream failure.

#### Scenario: Unknown event
- **WHEN** a client requests `/api/sessions/2026/NotARealPlace/summary`
- **THEN** the API responds 404 with `code` `event_not_found`

#### Scenario: Invalid session code
- **WHEN** a client requests a summary with `session=ZZ`
- **THEN** the API responds 422 with `code` `invalid_session`

#### Scenario: Season before 2018
- **WHEN** a client requests `/api/sessions/1999/Monaco/summary`
- **THEN** the API responds 422 with `code` `invalid_season` without contacting upstream
