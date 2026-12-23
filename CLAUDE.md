# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Apexion is an F1 race-analysis and strategy-simulation app: a React/TypeScript/Vite frontend (`frontend/`) and a FastAPI backend (`backend/`) that wraps FastF1 historical session data plus a deterministic strategy model. The README is the authoritative spec for metric definitions, the strategy model and the evaluation method. Keep it in sync when behaviour changes.

Planned work is tracked with OpenSpec: capability specs are in `openspec/specs/`, open change proposals (proposal, design, tasks) are in `openspec/changes/`, and the matching `/opsx:*` commands and skills are in `.claude/`.

## Commands

Root scripts (Node 24+, Python 3.10+) wrap both halves via `scripts/*.mjs`:

```bash
npm run setup      # npm ci in frontend/ + create backend/.venv and pip install requirements-dev.txt
npm run dev        # uvicorn --reload on :8000 + vite on :5173 (proxies /api → :8000), one terminal
npm run check      # lint → typecheck → test → build (same as CI)
npm run lint | typecheck | test | build
```

The backend always runs through `backend/.venv/bin/python`. There is no global install.

Single tests:

```bash
cd backend && .venv/bin/python -m pytest tests/test_simulation.py::test_reference_example_can_be_verified_by_hand
cd backend && .venv/bin/python -m ruff check app tests
cd frontend && npx vitest run src/features/telemetry/transforms.test.ts   # or: npx vitest run -t "test name"
```

The frontend `npm run build` runs `tsc -b` first, and ESLint runs with `--max-warnings 0`.

Docker: `cp .env.example .env && docker compose up --build --wait` serves the app on :8080 (Nginx proxies `/api` to the backend).

Model evaluation report (needs network; writes `backend/artifacts/model_evaluation.json`, which `/api/models/metrics` and the Model Insights page read):

```bash
cd backend && .venv/bin/python -m app.evaluation --years 2022 2023 2024 --max-events-per-season 6
```

## Architecture

### Backend (`backend/app/`)

- `main.py` is the only HTTP layer. It holds all Pydantic request/response models and routes, and maps service exceptions to HTTP errors (`RuntimeError`/source failures → 503 with a message, auth → 401). Every route lives under `/api`. Session routes have the form `/api/sessions/{year}/{event}/...?session=<name>` with `session` defaulting to `"R"`.
- `data.py` is the FastF1 adapter. Session loading is layered and order-sensitive:
  - `_load` (laps, results and race-control messages, **no telemetry**; `lru_cache(24)`) serves most pages.
  - `_load_telemetry` (full car data; `lru_cache(4)`) is used only by the telemetry endpoints, because telemetry is about 10× the download.
  - `_load_laps_for_evaluation` is a lean loader for batch evaluation.
  - `_single_flight` wraps the cached loaders so that concurrent requests for the same session share one download. `lru_cache` alone doesn't dedupe in-flight calls. Keep that decorator order (`@_single_flight` outside `@lru_cache`) and its `cache_clear` passthrough.
  - FastF1's disk cache is `backend/.cache/fastf1`. If FastF1 fails to import, `data.fastf1` is `None` and the simulation endpoints still work.
- `f1_account.py`: in-app F1 sign-in stores a token through FastF1's own token manager (the password is never kept). After sign-in it calls `cache_clear()` on all three `data` loaders so sessions reload with authenticated data. Any new cached loader must be added to `_clear_loaded_sessions`.
- `race_control.py` derives track-status periods (yellow/SC/VSC/red), restarts, penalties, pit stops and session timing from a loaded session.
- `simulation.py` is the pure, deterministic strategy engine. `simulate()` is the single lap-time implementation shared by manual simulation, the optimiser (`generate_candidate_strategies` / `optimise_with_metadata`, capped at 5,000 candidates, 4-lap minimum stints, ≤3 stops) and the historical parameter fit (`estimate_parameters`, a Theil–Sen degradation fit). Pit convention: the pit lap is completed on the old tyre, the next lap starts at tyre age 0, and net pit loss is added once per stop with no separate in/out-lap penalty. The hand-checkable example in the README is locked by a unit test.
- `evaluation.py` is a CLI plus pure functions for the race-held-out evaluation. The API only ever serves a saved report and returns an explicit "not run" state when none exists.

### Frontend (`frontend/src/`)

- `App.tsx` is a single large component holding the global selection state (season → event → session → driver), the section switcher, and the inline Overview, Driver Analysis, Strategy Simulator, Strategy Comparison and Methodology views. Data loads with `useEffect` + `request()` chains guarded by an `active` flag. The ESLint rule `react-hooks/set-state-in-effect` is deliberately disabled for this pattern.
- Larger sections live in `features/<area>/` (races, telemetry, insights, account) and receive `year/event/session/driver` as props from `App`.
- `api.ts` `request()` is the only fetch wrapper. It prefixes `VITE_API_URL` (empty by default, giving same-origin `/api`) and surfaces FastAPI's `detail` string as the thrown `Error` message, which the UI displays directly.
- Browser persistence is `localStorage` only: `apexion.scenarios` (saved strategies) and `apexion.recent` (recent sessions). Strategy Comparison only diffs scenarios with the same `raceKey` (`year|event|session`) and identical model parameters.

### Tests

- Tests never hit the network. Backend tests use synthetic data and `monkeypatch` (e.g. FastF1's token manager). Frontend tests (Vitest + jsdom + Testing Library) stub `fetch` and `ResizeObserver` with `vi.stubGlobal`.
- CI (`.github/workflows/ci.yml`) runs ruff and pytest on Python 3.12, then the frontend test, lint, typecheck and build on Node 24.

## Project conventions

- **Data honesty is a core requirement.** Missing source data stays missing (`null` or "Unavailable"). Never fabricate telemetry or lap values or substitute sample data silently. The only synthetic series is the Overview demo curve, and it is explicitly labelled as a fallback. Sessions with metadata but no lap timing are reported as `status: "partial"`. Simulator outputs are labelled as estimates, and parameter sources (`baseline_pace_source`, `degradation_source`) travel with every simulation request.
- Model defaults (90 s pace, SOFT/MEDIUM/HARD offsets 0.00/0.35/0.75, 0.075 s/lap degradation, 22 s pit loss) are duplicated in `simulation.py`, the README, and the frontend Methodology text and simulator defaults. Update all of them together.
- Upstream FastF1 errors are expected (some sessions need an F1 account). Surface them as messages and don't work around them.
- Config env vars: `APEXION_CORS_ORIGINS` (backend allowlist, empty by default because local dev and Compose are same-origin), `VITE_API_URL` (build-time, only for a separately hosted API), and `F1_USERNAME`/`F1_PASSWORD` (optional; in-app sign-in is now the primary path).

## To do: finish and merge 3D Track

Status on 2026-12-23. Delete this section once the work is in `main`.

PRs #3 to #7 (OpenF1 client, track geometry, 3D Track page) were merged into each other's branches, not into `develop`, so neither `develop` nor `main` has them. All of them merge cleanly on top of `develop`, and lint, typecheck, tests and build pass on the result. It isn't ready for `main`: the 3D circuit draws, but the page shows "Not Found" with no laps or cars, because the backend has no `/lap-traces` endpoints. The frontend tests miss this because they use fixture data.

The combined work is on the branch `feat/track3d-integration`, made from `develop` by merging `origin/chore/project-setup`, `origin/feat/openf1-client` and `origin/feat/track3d-scene`, in that order.

1. [ ] Ask Francisco whether they have already started on the lap traces.
2. [ ] Continue from `feat/track3d-integration`.
3. [ ] Build section 4 (4.1 to 4.5) of `openspec/changes/add-3d-lap-compare/tasks.md`. Use the copy on that branch; the one on `main` is older. The spec is `specs/lap-traces/spec.md` in the same change. It needs:
   - `GET /api/sessions/{year}/{event}/lap-traces` (lap catalogue);
   - `GET /api/sessions/{year}/{event}/lap-traces/{driver}/{lap}` (one lap's trace).
4. [ ] Run `npm run check`, then open 3D Track in a browser with real data and confirm that the lap picker fills and the cars appear on the track. Suzuka 2025 qualifying and Melbourne 2026 race already return a track.
5. [ ] Open a pull request to `develop`, then one from `develop` to `main`. Check that each pull request's base branch is right before merging.

Still open after that, in the same `tasks.md`: the car model (7.4, 7.5), playback and cameras (8), the live panel and markers (9), and handoff, quality and docs (10). Decide whether 3D Track goes to `main` before these are done or stays out of the menu until then.

## Git workflow

- **Every commit follows [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/):** `<type>(<scope>): <description>`, for example `feat(openf1): add rate-limited client with disk cache`.
  - Types: `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `style`, `build`, `ci`, `chore`, `revert`.
  - Scope: the area touched, such as `backend`, `frontend`, `openf1`, `track`, `laps`, `track3d`, `telemetry`, `docker`, `deps` or `openspec`.
  - Description: imperative, lower case, no trailing period, about 72 characters at most.
  - Breaking changes: `!` after the type or scope, plus a `BREAKING CHANGE:` footer.
  - One logical change per commit. Code and its tests go in the same commit.
- **Two long-lived branches:** `main` is the real, released code. `develop` is the integration branch where finished work is merged and tested together before it goes to `main`.
- **Never commit or push directly to `main` or `develop`.** Work on a branch named `<type>/<topic>` (for example `feat/openf1-client` or `fix/vite-react-plugin`) that holds one logical unit of work, started from `develop`, and open a pull request to `develop`. Pull request titles use the Conventional Commits format too, because a squash merge turns the title into the commit.
- **Approvals:**
  - A pull request into `develop` merges after Francisco (GitHub `FMendes99`) or Kong (GitHub `konguito06`, the repository owner) has approved it.
  - `main` only receives pull requests from `develop`, after everything has been tested together on `develop`, and those merge only after Kong has approved them.
  - Claude never merges.
- When a branch depends on another that hasn't merged yet, start it from that branch and point its pull request at that branch until the first one merges.
- Older commits on `main` predate this convention. Don't rewrite them.
