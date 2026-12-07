# api-platform Specification

## Purpose

Cross-cutting behaviour of the Apexion HTTP API: health reporting, supported seasons, cross-origin policy, error format and data provenance that every other capability relies on.

## Requirements

### Requirement: Health endpoint
The API SHALL expose `GET /api/health` returning HTTP 200 with `status` set to `"ok"` and `data_provider` set to `"FastF1"` when the FastF1 library is importable, or `"unavailable"` when it is not. The health endpoint SHALL NOT contact upstream data sources.

#### Scenario: FastF1 installed
- **WHEN** a client requests `GET /api/health` and FastF1 is importable
- **THEN** the API responds 200 with `{"status": "ok", "data_provider": "FastF1"}`

#### Scenario: FastF1 missing
- **WHEN** a client requests `GET /api/health` and FastF1 failed to import
- **THEN** the API responds 200 with `data_provider` equal to `"unavailable"` and simulation endpoints keep working

### Requirement: Supported seasons
The API SHALL expose `GET /api/seasons` returning `seasons`, the list of integer years from 2018 through the current calendar year inclusive, computed at request time so the list does not go stale.

#### Scenario: Current season included
- **WHEN** a client requests `GET /api/seasons` during calendar year 2026
- **THEN** the response lists every year from 2018 to 2026 in ascending order

### Requirement: Cross-origin policy
The API SHALL allow cross-origin browser requests only from origins listed in the comma-separated `APEXION_CORS_ORIGINS` environment variable, for the `GET` and `POST` methods and the `Content-Type` header. When the variable is unset or empty, no cross-origin origin SHALL be allowed.

#### Scenario: No origins configured
- **WHEN** `APEXION_CORS_ORIGINS` is empty and a browser on another origin calls the API
- **THEN** the response carries no CORS allow-origin header for that origin

#### Scenario: Allowed origin
- **WHEN** `APEXION_CORS_ORIGINS` contains `https://apexion.example.com` and that origin calls the API
- **THEN** the response allows that origin

### Requirement: Error response format
Every error response SHALL be JSON with a `detail` field. Errors raised by route handlers SHALL carry a string `detail`. Request validation failures SHALL use HTTP 422 with FastAPI's default `detail` list of validation error objects, whose `msg` describes the violated rule. Requested data that is empty for the selection SHALL use HTTP 404. Failures to obtain data from the upstream source SHALL use HTTP 503.

#### Scenario: Invalid request body
- **WHEN** a client posts a simulation with a pit lap equal to the final race lap
- **THEN** the API responds 422 and a `detail` entry's `msg` explains the pit-lap constraint

#### Scenario: Handler error
- **WHEN** a route handler rejects a request, for example a season outside the supported range on `GET /api/events`
- **THEN** the API responds with a string `detail`

#### Scenario: Upstream session failure
- **WHEN** FastF1 cannot load the requested session
- **THEN** the API responds 503 with a `detail` message

### Requirement: Upstream failure explanation
When FastF1 reports that session data was not loaded, the 503 `detail` SHALL explain that the upstream feed may require the `F1_USERNAME` and `F1_PASSWORD` credentials. Other upstream exceptions SHALL be reported as `"<feature> unavailable: <reason>"`.

#### Scenario: Session data not loaded
- **WHEN** a session route fails because FastF1 data "has not been loaded yet"
- **THEN** the 503 `detail` names the feature and mentions `F1_USERNAME` and `F1_PASSWORD`

#### Scenario: Other upstream exception
- **WHEN** FastF1 raises an error such as an unmatched event name
- **THEN** the API responds 503 with `detail` of the form `"session data unavailable: <reason>"`

### Requirement: Data provenance
Every successful response that contains historical or derived data SHALL include a `data_source` string identifying where the data came from (for example `"FastF1 historical data"`, `"FastF1 historical telemetry"`, or an explicit illustrative-assumption label).

#### Scenario: Lap data provenance
- **WHEN** a client successfully requests driver laps
- **THEN** the response includes `data_source` set to `"FastF1 historical data"`
