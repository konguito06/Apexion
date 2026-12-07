## 1. Error model

- [ ] 1.1 Add an `ApiError(status, code, detail)` exception and an app-level handler that renders `{"detail", "code"}`; test that a raised `ApiError` produces that body
- [ ] 1.2 Add a `RequestValidationError` handler that returns 422 with `code` `validation_error`, a joined string `detail` and the original list under `errors`; update `test_invalid_strategy_has_useful_error` and add a pit-lap-at-finish assertion on `detail`
- [ ] 1.3 Add a helper that classifies upstream exceptions into `upstream_auth_required`, `upstream_unavailable` or `event_not_found` (FastF1 "Found no match" error), with unit tests using today's FastF1 messages

## 2. Routes

- [ ] 2.1 Add a shared dependency validating `year` (supported seasons) and `session` (FastF1 codes and names, case-insensitive) for all `/api/sessions/{year}/{event}/...` routes and the telemetry compare body; tests for 1999 → `invalid_season` and `ZZ` → `invalid_session` that make no upstream call
- [ ] 2.2 Replace the per-route `except Exception` blocks with the classifier and `ApiError`; keep the existing 404 messages, now with `code` `no_data`
- [ ] 2.3 Extend `/api/health` with `f1_account_configured`; test both states and that no credential text appears in the body

## 3. Dependency and docs

- [ ] 3.1 Raise `backend/requirements.txt` to `fastf1>=3.9,<4`; run ruff and the full pytest suite
- [ ] 3.2 Update the README ("Run locally", "Known limitations") and `.env.example` to say an F1 TV Access account is required for sessions that aren't cached, and that cached sessions keep working
- [ ] 3.3 Optional UI copy: when the Overview receives `upstream_auth_required`, show the account guidance instead of a generic outage message; add a Vitest case
