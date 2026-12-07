## Context

Route handlers in `backend/app/main.py` wrap every session call in `except Exception` → `HTTPException(503, _source_error(...))`. `_source_error` only recognises FastF1's "has not been loaded yet" text. FastF1 3.9 logs `Failed to authenticate with Formula 1 account, continuing without authentication` and then loads an empty session, so the visible symptom is the same `DataNotLoadedError` that a real outage produces. Pydantic body validation uses FastAPI's default handler, whose list-shaped `detail` the frontend's `request()` helper ignores.

## Goals / Non-Goals

**Goals:**
- One place that maps exceptions to `(status, code, detail)` for all routes.
- Input errors are caught before any upstream call where that is possible.

**Non-Goals:**
- Detecting token expiry or plan level by calling F1 from the health check.
- Localising messages.

## Decisions

- **An `ApiError(status, code, detail)` exception plus app-level exception handlers** instead of per-route `try/except`. The handlers render `{"detail", "code"}` and, for `RequestValidationError`, `{"detail", "code": "validation_error", "errors"}`. Alternative: keep per-route wrappers and add `code` to each. Rejected because 11 routes would repeat the same mapping logic.
- **Classify the auth case from configuration, not from log text.** If the failure is "data not loaded" and `F1_USERNAME`/`F1_PASSWORD` are missing, the code is `upstream_auth_required`. Otherwise it is `upstream_unavailable`. FastF1 doesn't raise a dedicated auth exception, and parsing its log output would be fragile.
- **Validate `year` and `session` in a shared FastAPI dependency.** Accepted session identifiers are FastF1's codes and full names, compared case-insensitively. Event matching stays with FastF1's fuzzy matcher, because the frontend passes schedule names and users may type locations. FastF1's "Found no match" `ValueError` maps to `event_not_found`.
- **Pin `fastf1>=3.9,<4`.** Versions 3.9+ read `F1_USERNAME`/`F1_PASSWORD` and store tokens locally. Older versions can't authenticate against the new endpoints.

## Risks / Trade-offs

- [FastF1 changes its error text] → the matching lives in one helper with unit tests built from the current messages, and anything unrecognised falls back to `upstream_unavailable`.
- [Clients that parsed the 422 list] → the list is kept under `errors`. The only known client is the bundled frontend, which expects a string.
- [Credentials present but expired or on the wrong plan] → reported as `upstream_unavailable` with a hint. Telling these apart would need an upstream call, which is out of scope.

## Migration Plan

Deploy backend and docs together; no data migration. Rollback is reverting the commit; the response shape remains a superset of the previous one except the 422 `detail` type.
