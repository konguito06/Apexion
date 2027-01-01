## 1. Check the data first

- [x] 1.1 Spike with a throwaway script (not committed) on Las Vegas 2026 race, Monaco 2024 qualifying, Spa 2023 race and Suzuka 2025 qualifying. For each, fetch the MultiViewer outline and the two fastest laps' OpenF1 positions, then measure the share of samples within 6 m of the outline, the side-to-side spread between laps, and the elevation range. Record the numbers in design.md, and adjust D9 if the side-to-side noise is large. Done 2026-12-07: see design.md, Spike results. Positions follow one reference line, so D9 is now centreline only and D4 builds the centreline from the session's laps.

## 2. OpenF1 client

- [x] 2.1 Create `backend/app/openf1.py` with a GET helper that uses a generic User-Agent and sends no credentials. Add a shared limiter of 2.5 requests per second, retries with backoff on 429, 5xx and network errors, and single-flight per URL. Pytest with a fake transport: call spacing, retry then success, `Retry-After`, and an OpenF1 error after three failed retries.
- [x] 2.2 Add the disk cache under `backend/.cache/openf1/`: write to a temporary file and rename, only for sessions that ended more than 24 h ago, and keep everything else in memory for 60 s. Pytest: data served after a simulated restart with no transport calls, a recent session not written to disk, and a half-written file ignored.
- [x] 2.3 Add session resolution: year lists, event-name normalisation, the location/date fallback, and session aliases including Sprint Shootout. Pytest with recorded meeting and session fixtures:
  - 2026 race resolves;
  - 2023 shootout resolves;
  - 2022 → 422;
  - practice → 422;
  - unknown event → 404;
  - session the weekend didn't hold → 404.
- [x] 2.4 Add a shared helper that turns resolution and OpenF1 errors into 422/404/503 responses with a string `detail` and adds `provider` and `data_source` to successful ones. Add `numpy` to `backend/requirements.txt`. Pytest the helper through a test-only route.

## 3. Track geometry

- [x] 3.1 Build the centreline from the session's laps:
  - pick the three fastest clean laps (a lap time, not pit-in or pit-out as the lap catalogue labels them), from different drivers where possible, and fetch their `/location`;
  - decimetres to metres, a provisional line from the fastest lap, windowed projection of all three laps onto it, and the median lateral offset per metre;
  - close the merged points, fit a closed centripetal Catmull-Rom spline and resample every 1 m;
  - start/finish line from the median of the lap-start crossings.

  Pytest on a synthetic oval with three noisy laps: closure, spacing of 2 m or less, start point, and a figure-eight track that crosses itself.
- [x] 3.2 Handle thin position data: skip clean laps without position samples and build from the rest, fall back to the same driver's laps when fewer than three drivers have clean laps, exclude the lap before a pit-out lap rather than the lap `/pit` names, and raise a not-found error when no clean lap has positions, with a `detail` saying the session has no position data to build the track from. Pytest for one lap missing, a single driver, and no positions at all.
- [x] 3.3 Add elevation from the same laps' `z`: median per metre, a 50 m running median, a 20 % gradient clamp, lowest point at 0, and `elevation_source`. Pytest for a hill, a flat track, missing `z`, and a one-sample drop at a crossover.
- [x] 3.4 Add curvature, the start/finish heading, and corners and `rotation_deg` from MultiViewer: corner position projected onto the centreline, `side`, ordering and `corners_source`. When MultiViewer fails: no corners, `rotation_deg` 0 and `corners_source` `none`. Pytest with fixture corners on a synthetic track that has one left and one right bend, and with MultiViewer failing.
- [x] 3.5 Add `GET /api/sessions/{year}/{event}/track` with the disk cache under `backend/.cache/track/`, the honesty fields, and 404/422/503 responses. The route fetches the three laps' `/location` through the OpenF1 client, so those responses are cached like the rest. A track with `corners_source` `none` is kept in memory for 10 minutes and never written to disk. API tests on synthetic laps: 95 % of the fastest lap within 1 m, `length_m` within 2 % of the speed-integrated distance, 404 with no positions, and a MultiViewer outage that is not cached on disk and gains corners on a rebuild.

## 4. Lap traces

- [x] 4.1 Build the lap catalogue:
  - drivers with team colours;
  - laps with times, sectors and lap windows (a window never runs past the driver's next lap start, whatever the source's lap time);
  - qualifying phase;
  - labels: fastest, personal best, pit out, pit in (the lap before a pit-out lap, or a driver's last lap that `/pit` names after its start; never `/pit` alone otherwise), standing start, safety car / VSC / red flag (through `race_control._classify`), deleted and incomplete.

  Pytest with fixture JSON for a race with a safety car and a qualifying session with a deleted lap, and a pit-out lap whose lap time counts a garage stay before its start; for `pit_in`, a qualifying `/pit` row that names the pit-out lap or lap 1, a race row that names the in-lap, a `/pit` row with no pit-out lap after it, a lap that is both pit-out and pit-in, a red-flag return to the pit lane, and a driver's last lap with and without a `/pit` row.
- [x] 4.2 Add `GET /api/sessions/{year}/{event}/lap-traces`. API tests for 200, 422 (2022, practice), 404 and 503.
- [x] 4.3 Build one lap's trace:
  - samples for the lap window ±2 s, unit conversion and lap-relative `t_s`;
  - distance by windowed projection, negative before the line and never decreasing;
  - a glitch filter whose dropped count goes in `notes`: samples implying more than 400 km/h, and samples more than three track widths from the centreline that are not in the pit lane;
  - on laps labelled `pit_out` or `pit_in` (and at the end of a driver's last lap), the run of samples more than 2.5 m from the centreline (a dip of up to two samples does not end it) that holds the window's first sample (`pit_out`) or last sample (`pit_in`, last lap), or that lasts more than 10 s on a pit lap, kept with `pit_lane: true`, their distance still projected and never decreasing; other off-line runs not flagged;
  - brake 1 when the source value is above 0, else 0;
  - channel availability and the fixed `notes` (brake on/off, sample rate, single reference line, ±0.1 s along the track).

  Pytest for a dropout, a glitch, a pit-in lap entering a pit lane 100 m and 15 m off, a pit-out lane 3.5 to 5 m off, a pit-lane run with a one-sample dip, an off-line episode mid-way through a pit lap, a pit-lane visit mid-way through a pit lap (9, 11 and 30 s), a lap that is not a pit lap 15 m off, a driver's last lap ending in the pit lane or on the track, a brake value of 104, a standing start and a track that crosses itself.
- [x] 4.4 Detect driving events on the source car samples, with `uncertainty_m` and one corner per braking zone: the corner nearest the zone's `min_speed` (within 300 m either way), else the one within 300 m ahead of its `brake_on`, else null. Pytest for a braking zone, a single-sample blip, a lift without braking, a zone whose `throttle_on` lies nearer the next corner, a zone without a `min_speed`, and a track without corners.
- [x] 4.5 Add `GET /api/sessions/{year}/{event}/lap-traces/{driver}/{lap}` with `detection_rules`, `notes` and provenance. API tests for 200, an unknown driver or lap (404), an incomplete lap (404), and DRS unavailable in 2026.

## 5. Frontend foundations

- [x] 5.1 Add `three`, `@react-three/fiber` v8 and `@react-three/drei` v9 at exact versions, plus a manual Rollup chunk for them. The `vite.config.ts` fix to `plugins: [react()]` lands earlier, as its own `fix(frontend)` pull request (see design.md, Migration Plan). Check that the Overview build doesn't load the 3D chunk.
- [x] 5.2 Add the lazy-loaded "3D Track" section to the navigation, using the global season, event and session. Show messages for seasons before 2023, practice sessions and no session selected. Vitest for these states.
- [x] 5.3 Add API types and requests for `/track` and `/lap-traces`, cached in memory per session. Vitest against fixture JSON.
- [x] 5.4 Add the lap picker:
  - 2–4 laps, showing their labels;
  - incomplete laps disabled;
  - defaults to the two fastest valid laps from different drivers;
  - distinct colours for team-mates, reusing `driverColors`.

  Vitest.
- [x] 5.5 Add the loading, error and WebGL-unavailable states. Errors show the `detail`, a 503 has a retry button, and a failed lap shows its own error. Vitest.

## 6. Track and environment

- [x] 6.1 Draw the tarmac ribbon from the centreline (width, elevation, texture repeating along distance), the start/finish line and the corner numbers. The initial camera frames the circuit using `rotation_deg`.
- [x] 6.2 Add grass verges, the ground plane and fog, the procedural sky, `RoomEnvironment` reflections, and the sun with shadows that follow the camera target. Add the CC0 textures under `frontend/public/textures/`.
- [x] 6.3 Add decorative kerbs on the inside of each corner. Vitest for the kerb span helper: start and end distances, side, and wrapping at the line.

## 7. Cars and motion

- [x] 7.1 Write the placement helpers:
  - distance at a given time, and the car's place at `centreline(distance)` with no lateral offset;
  - time at a given distance (binary search);
  - the hide rule: "no data" when the nearest position sample is more than 1.0 s away (so only inside gaps longer than 2 s), and "in pit lane" when it has `pit_lane` true;
  - heading from the tangent, channel values at a given time, and the 6 m overlap check.

  Vitest for lap wrap, a 1.5 s gap (shown) and a 3 s gap (hidden in the middle), a pit-lane sample, two cars 3 m apart, negative distance at a standing start, and the distance-mode inversion.
- [x] 7.2 Add the stand-in car (primitives, team colour, driver and lap label) driven by the helpers. Hide it with "no data" in long gaps and "in pit lane" on pit-lane samples, and draw cars within 6 m of each other semi-transparent.
- [x] 7.3 Add wheel spin from speed and front-wheel steering from curvature, clamped to ±20 ° and labelled as decoration. Vitest for the angle helpers.
- [ ] 7.4 Choose the free car model. Check that its licence allows a public, non-commercial website with credit, that it has no branding, and that it has a separate body-paint material and separate wheels. Record the model, author and licence in design.md. If none qualifies, stop and ask before using the paid model.
- [ ] 7.5 Prepare the model with `gltf-transform` (at most 100k triangles, 2K WebP textures, meshopt, 5 MB or less) under `frontend/public/models/`. Load it in the section and paint each car's body. Keep the stand-in while loading, if loading fails, and on phones.

## 8. Playback, slider and cameras

- [ ] 8.1 Add the playback clock in refs: play/pause, speeds 0.25×–4×, finished cars waiting at the line, and keyboard shortcuts. Vitest for the clock logic.
- [ ] 8.2 Add the slider with time (default) and distance modes. Switching modes keeps the first car in place, and distance-mode playback runs at the first lap's pace. Vitest.
- [ ] 8.3 Add the orbit, trackside (choose a corner) and chase cameras, with instant changes when reduced motion is preferred.

## 9. Live panel and markers

- [ ] 9.1 Add the live panel for each car: speed, gear, RPM, throttle, brake, DRS (or "not published by the source"), lap time so far and the gap at the same distance. Refresh it at 10 Hz and show it as text. Vitest for formatting and the gap.
- [ ] 9.2 Add driving-event markers in the car's colour with a shape per type, a show/hide toggle, hover and focus details with ± metres, and the precision note.
- [ ] 9.3 Add the optional speed-coloured line along the track for a chosen car, reusing `speedColor`. It follows the centreline and is not called a racing line.

## 10. Handoff, quality and docs

- [ ] 10.1 Add "View in 3D" to Telemetry Lab. It opens 3D Track with the same lap or laps, and is disabled with a reason before 2023 or for practice sessions. Vitest.
- [ ] 10.2 Add an adaptive pixel ratio, shadows that turn off when the frame rate drops, pausing on a hidden tab or a closed section, and the phone view (no shadows, stand-in cars). Measure the frame rate with 4 cars on a reference laptop and record it.
- [ ] 10.3 Give every control a keyboard path and an accessible name, and show live values as text. Component tests find controls by role and name.
- [ ] 10.4 Show `data_source`, the reconstruction notice, the precision note (single reference line, no racing lines or side-by-side positions, about ±0.1 s along the track) and the list of decorative elements in the section, all from shared constants. Add credits to About / Methodology for OpenF1, MultiViewer, the car model's author and licence, and the textures.
- [ ] 10.5 Update the README: the feature, OpenF1 2023 onwards, and the new caches. Add named volumes for `backend/.cache/openf1` and `backend/.cache/track` to `compose.yaml`.
- [ ] 10.6 Run an end-to-end check without an F1 account on Las Vegas 2026 qualifying and race, a 2023 sprint shootout, Monaco 2024 qualifying and Suzuka 2025 qualifying. Record the results in design.md.
- [ ] 10.7 Run backend ruff and pytest, and frontend test, lint, typecheck and build, matching CI.
