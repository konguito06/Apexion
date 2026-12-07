## Purpose

Lets the backend use OpenF1's public, account-free timing data for 2023 onwards. It covers resolving the app's season, event and session to an OpenF1 session, staying within OpenF1's rate limit, caching finished sessions on disk, and naming the provider on every response built from that data.

## ADDED Requirements

### Requirement: Session resolution
Routes backed by OpenF1 SHALL take the app's `year`, `event` (the event name from the app's schedule) and `session` query parameter, and SHALL resolve them to exactly one OpenF1 session:
- `year` SHALL be 2023 or later. An earlier year SHALL return 422 with a `detail` saying that this data covers 2023 onwards.
- The event SHALL be matched to the OpenF1 meeting of that year by name, ignoring case, accents and punctuation. When no name matches, it SHALL be matched by location and by a date within the event weekend. An event that cannot be matched SHALL return 404.
- `session` SHALL accept the names `Qualifying`, `Sprint Qualifying`, `Sprint Shootout`, `Sprint` and `Race`, and the codes `Q`, `SQ`, `SS`, `S` and `R`. The default is `R`. `Sprint Qualifying` and `Sprint Shootout` SHALL both match whichever of the two the weekend held.
- Practice sessions SHALL return 422 with a `detail` saying that practice sessions are not supported yet. Any other unknown value SHALL return 422.
- A supported session type that the weekend did not hold SHALL return 404.
- A cancelled meeting or session SHALL return 404 with a `detail` saying it was cancelled. When a held meeting and a cancelled one share a name, the held one SHALL be used.

#### Scenario: Race of a 2026 event
- **WHEN** a client requests data for year 2026, event "Las Vegas Grand Prix" and session "Race"
- **THEN** the request is answered from OpenF1's race session of that meeting

#### Scenario: 2023 sprint shootout
- **WHEN** a client requests session "Sprint Qualifying" for a 2023 sprint weekend
- **THEN** the request is answered from that weekend's "Sprint Shootout" session

#### Scenario: Season before 2023
- **WHEN** a client requests year 2022
- **THEN** the API responds 422 with a `detail` saying the data covers 2023 onwards

#### Scenario: Practice session
- **WHEN** a client requests session "Practice 1"
- **THEN** the API responds 422 with a `detail` saying practice sessions are not supported yet

#### Scenario: Unknown event
- **WHEN** a client requests an event name that matches no meeting of that year
- **THEN** the API responds 404

### Requirement: No account required
OpenF1-backed routes SHALL work without F1 credentials and without the in-app F1 sign-in. They SHALL NOT send any F1 account token, credential or user data to OpenF1.

#### Scenario: No F1 account
- **WHEN** no F1 account is configured, nobody has signed in, and a client requests a 2025 qualifying session
- **THEN** the OpenF1-backed routes return data for that session

### Requirement: Upstream rate limit and retries
The backend SHALL send at most 3 requests per second to OpenF1 in total, across all concurrent users. Identical upstream requests in flight at the same time SHALL share one call. Responses with status 429 or 5xx, and network errors, SHALL be retried with increasing delays, at most 3 times. When OpenF1 still fails, the route SHALL respond 503 with a `detail` that names OpenF1 and gives the reason.

#### Scenario: Burst of requests
- **WHEN** ten different uncached upstream requests are needed at the same moment
- **THEN** they are sent no faster than 3 per second

#### Scenario: Temporary rate limiting
- **WHEN** OpenF1 answers one request with 429 and then with 200
- **THEN** the route succeeds

#### Scenario: OpenF1 outage
- **WHEN** OpenF1 keeps failing after the retries
- **THEN** the route responds 503 with a `detail` that names OpenF1

### Requirement: Disk cache for finished sessions
OpenF1 responses for a session that ended more than 24 hours earlier SHALL be stored on disk and served from there, including after a server restart, without contacting OpenF1. Responses for a session that ended less than 24 hours earlier, or that has not ended, SHALL NOT be written to disk. A partly written cache entry SHALL never be served.

#### Scenario: Restart
- **WHEN** a finished session's data was requested before a server restart
- **THEN** after the restart the same data is served without any request to OpenF1

#### Scenario: Recent session
- **WHEN** a session ended three hours ago
- **THEN** its responses are not written to the disk cache

### Requirement: OpenF1 provenance
Every successful response built from OpenF1 data SHALL include `provider` set to `"OpenF1"` and a `data_source` string that names OpenF1 and states that it is unofficial public timing data.

#### Scenario: Provenance on a response
- **WHEN** a client receives any OpenF1-backed response
- **THEN** `provider` is `"OpenF1"` and `data_source` names OpenF1 as unofficial public timing data
