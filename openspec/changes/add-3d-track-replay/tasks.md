## 1. Backend foundations

- [ ] 1.1 Create `backend/app/replay/` with a provider interface (`load_session_frames`, `load_circuit_info`) returning normalised per-driver source samples in metres and session seconds; add synthetic-fixture tests for the normalisation (1/10 m → m, brake 0/100 → 0/1, UTC → session seconds)
- [ ] 1.2 Add a replay cache layout helper (`.cache/replay/<year>/<event-slug>/<session>/v<schema>/`) with atomic temp-dir-then-rename writes; test that a half-written cache is never read as ready
- [ ] 1.3 Add a single-worker preparation queue with shared jobs per session, `queued`/`preparing`/`ready`/`failed` status, progress and 60 s failure back-off; test with a fake slow provider

## 2. Providers

- [ ] 2.1 Implement the FastF1 provider from `session.pos_data`, `session.car_data`, laps, results and `get_circuit_info()`, releasing the session after use; test with a small fake session object
- [ ] 2.2 Implement the OpenF1 provider (`/sessions`, `/drivers`, `/laps`, `/stints`, windowed `/location` and `/car_data`) with sequential requests, retries and backoff on 429/5xx; test against recorded JSON fixtures, with no network in tests
- [ ] 2.3 Implement provider selection: FastF1 first, OpenF1 only for 2023 onwards, never mixed, with the FastF1 error code kept on total failure; tests for each branch
- [ ] 2.4 Add a position-glitch filter (implied speed > 400 km/h or a large jump off the centreline) with a unit test

## 3. Track geometry

- [ ] 3.1 Build the centreline from the circuit outline (or the median of clean fastest laps as a fallback), resampled to ≤ 2 m and starting at the start/finish line; test closure, spacing and start point on a synthetic oval
- [ ] 3.2 Add clean-lap elevation with a median filter and a 20 % gradient clamp, plus the `elevation_source` flag; tests for hilly, flat and missing-Z inputs
- [ ] 3.3 Map corners to centreline distance, derive sector boundaries from the fastest lap's sector times, and compute the start/finish heading; tests with fixture corners
- [ ] 3.4 Add `GET /api/sessions/{year}/{event}/track` with disk caching, `provider`/`data_source` text and 404 `no_data`; API tests including the alignment check (≥ 95 % of clean-lap samples within width / 2)

## 4. Replay data

- [ ] 4.1 Resample all drivers onto the 0.25 s grid (linear for continuous, latest value for discrete, `no-data` beyond 1.0 s, `retired` after retirement), computing `distance_m` by centreline projection; tests for a dropout, a retirement and a lap wrap
- [ ] 4.2 Encode 60 s chunks as driver-major typed arrays per the manifest layout and write them gzip-compressed; round-trip decode test
- [ ] 4.3 Build the manifest (drivers, team colours, channels with `available`, per-lap compound and tyre life, neutralisation periods via `race_control.track_periods`, `race_start_s`, notes including brake on/off and 2026 DRS); tests for a 2026-style fixture with an empty DRS channel
- [ ] 4.4 Add `GET .../replay` (202 with `Retry-After` / 200 / 503) and `GET .../replay/chunks/{index}` (octet-stream, gzip, 404 out of range, 409 `replay_not_ready`); API tests for every status

## 5. Driving events

- [ ] 5.1 Detect `brake_on`/`brake_off`/`min_speed`/`throttle_on`/`full_throttle` on source samples with the spec's thresholds, nearest-corner association and `uncertainty_m`; tests for a normal braking zone, a single-sample brake blip and a lift without braking
- [ ] 5.2 Store events per driver during preparation and add `GET .../replay/driving-events` with `detection_rules` and 404 for an unknown driver or a lap without car data; API tests

## 6. Frontend scaffolding

- [ ] 6.1 Add `three`, `@react-three/fiber` and `@react-three/drei` (exact versions), a lazy `features/replay` entry and a Rollup chunk for it; verify that the Overview build doesn't load the chunk
- [ ] 6.2 Add the "Track Replay" section to the navigation using the global season/event/session; the section test renders its loading state
- [ ] 6.3 Add the replay API client: manifest polling honouring `Retry-After`, a chunk loader with a prefetch window, and a typed-array decoder matching the manifest; Vitest decode test against a fixture chunk
- [ ] 6.4 Add preparation, error-code and no-WebGL states (including `upstream_auth_required` copy); Vitest cases

## 7. Scene, track and cars

- [ ] 7.1 Render the track ribbon with elevation, start/finish line and corner labels from `/track`, with the initial camera framed and rotated by `rotation_deg`
- [ ] 7.2 Add the car model (CC BY, ≤ 30k triangles, compressed, under `public/models/`) tinted per `team_color`, a marker fallback and driver-code labels
- [ ] 7.3 Implement the playback clock in refs with on-track placement (distance along the centreline plus clamped lateral offset), raw x/y/z in the pit, and hiding for `no-data`/`retired`; unit tests for the interpolation helpers (lap wrap, gap handling)

## 8. Playback and camera

- [ ] 8.1 Add play/pause, speeds 0.25×–16×, a draggable timeline with neutralisation shading, jump to lap, and keyboard shortcuts; Vitest for the control logic
- [ ] 8.2 Add overview, top-down, follow and onboard cameras, with reduced-motion handling
- [ ] 8.3 Pause rendering and playback on a hidden tab or a closed section, and adapt the pixel ratio and model detail to the frame rate

## 9. Driver HUD, markers and comparison

- [ ] 9.1 Add car and driver selection and a HUD (speed, gear, RPM, throttle bar, brake indicator, lap, running position, tyre compound and age), updated at ≥ 10 Hz, with "not published by the source" for unavailable channels; Vitest for running-order and HUD formatting
- [ ] 9.2 Add lap driving-event markers and a speed-coloured line for the selected driver, hover/focus details with `uncertainty_m`, and the precision note
- [ ] 9.3 Add the two-driver corner comparison (pickers, both marker sets, a table with differences and unavailable cells); Vitest for the comparison table logic

## 10. Quality, docs and verification

- [ ] 10.1 Add keyboard access and accessible names for all replay controls, and expose live values as text; run an axe check in a component test
- [ ] 10.2 Credit the providers and the car model's author and licence on About / Methodology; show `data_source`, the reconstruction notice and notes in the section
- [ ] 10.3 Update the README (feature, cache size, provider fallback, attribution) and make the Docker volume cover `.cache/replay`
- [ ] 10.4 End-to-end check on the 2026 Mexico City race: OpenF1 fallback without an account, 22 cars, a frame-rate measurement at 1× on the reference desktop, and seek and jump-to-lap; record the results in the change
- [ ] 10.5 Run backend ruff and pytest, and frontend test, lint, typecheck and build (CI parity)
