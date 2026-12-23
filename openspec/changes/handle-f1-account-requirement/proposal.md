## Why

Since about 15 October 2026 F1's timing archive rejects anonymous requests, so FastF1 needs an F1 TV Access (or higher) account. Running the API without `F1_USERNAME`/`F1_PASSWORD` (checked on 7 Nov 2026, FastF1 3.9.2) makes every uncached session route return 503 with a hint that the account "may" be required. In the same run, typos and bad inputs (unknown event, invalid session code, season 1999) also come back as 503 "upstream" failures, and request-body validation errors reach the UI only as "Apexion API request failed (422)". Users can't tell a missing account from an outage or from their own mistake.

## What Changes

- Health reports whether F1 account credentials are configured, without contacting upstream.
- Every error response gains a stable machine-readable `code` next to the existing string `detail`.
- Upstream failures caused by a missing F1 account are reported as `upstream_auth_required`, with copy that states the account is required (not "may be").
- Session routes validate their inputs: an out-of-range season returns 422 `invalid_season`, an unknown session code returns 422 `invalid_session`, and an event FastF1 cannot match returns 404 `event_not_found`. None of these are reported as 503 any more.
- **BREAKING** (API clients only): request-body validation errors (422) return a string `detail` summarising the violated rules, with the original FastAPI list moved to `errors`. The bundled frontend already expects a string `detail`.
- The FastF1 requirement is raised to a version with account login support, and the README and `.env.example` describe the account as required for sessions that aren't cached.

Non-goals: storing or managing user credentials in the app, adding an alternative data provider (covered by `add-3d-track-replay`), or changing any success response shape.

## Capabilities

### New Capabilities
<!-- none -->

### Modified Capabilities
- `api-platform`: the health payload, error response format, upstream failure explanation, and new session-input validation rules change.

## Impact

- Code: `backend/app/main.py` (exception handlers, health, path validation), `backend/app/data.py` (error classification helpers), `backend/requirements.txt` (FastF1 ≥ 3.9).
- Tests: `backend/tests/test_api.py` gains cases for each error code; the existing auth-hint test changes its expected wording.
- Frontend: no change required, because `detail` stays a string. The Overview error copy can optionally use `code`.
- Docs: README "Run locally" and "Known limitations", `.env.example`.
