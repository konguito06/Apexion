## Context

See proposal.md for motivation. Current state and constraints:

- **Rest of the app:** all existing data routes use FastF1. Since mid-October 2026, FastF1 needs an F1 TV account. The in-app sign-in stores one token for the whole server.
- **Telemetry Lab:** already compares one or two laps in 2D from FastF1 telemetry (`frontend/src/features/telemetry/`: speed-coloured map, brake/throttle regions, mini-sectors). It uses `X`/`Y` only and drops `Z`.
- **OpenF1, checked without an account on 30 Nov 2026:**
  - `/sessions` carries `circuit_key`.
  - `/drivers` gives code, team and colour.
  - `/laps` gives `date_start`, `lap_duration`, sector durations and `is_pit_out_lap`.
  - `/race_control` uses the same message text as FastF1 (for example "SAFETY CAR DEPLOYED"), plus `qualifying_phase`.
  - `/pit` gives `lap_number`.
  - `/location` arrives at about 3.7 Hz with `z` in decimetres (Las Vegas ≈ 616 m). One request returns every car for a time window: 90 s gave 7,326 rows for 22 cars, about 1 MB.
  - `/car_data` arrives at about 3.7–3.9 Hz, with brake 0/100 and `drs` null in 2026.
  - The rate limit is 3 requests per second; requests beyond it get 429 "Max 3 requests/second".
- **MultiViewer:** `api.multiviewer.app/api/v1/circuits/{circuit_key}/{year}` returned a 591-point outline for Las Vegas 2026, plus 17 corners (number, angle, position) and a rotation of 90°. It uses the same frame and units as OpenF1 positions.
- **Frontend:** React 18 and Vite, with no 3D stack yet. `vite.config.ts` passes `react` without calling it.
- **Backend:** `numpy` is only present through FastF1.

## Goals / Non-Goals

**Goals:**
- A lap costs two small OpenF1 requests, so a comparison opens within seconds the first time and instantly afterwards.
- The browser only interpolates between source samples and renders. All derivation (distance, events, geometry) happens on the server and is testable with pytest.
- The track and the cars share one coordinate frame, with no per-circuit assets.
- The 3D scene (track, environment, car, cameras) is reusable unchanged by phase B (the full race replay).

**Non-Goals:**
- Downloading whole sessions in bulk, and server-side resampling onto a common time grid. Phase B needs both for 22 cars; ghost laps don't.
- Physics such as tyre slip, suspension movement or kerb strikes.
- Level-of-detail systems. Four cars don't need them.

## Decisions

### D1. OpenF1 is the only source for this section (2023 onwards); FastF1 is untouched
A public site has no F1 account. Using one provider gives the same behaviour in every deployment and keeps each response from a single source.
- *Alternative:* FastF1 first with OpenF1 as a fallback, as the old replay plan proposed. Rejected: it depends on a server-side account, behaves differently per deployment, and FastF1 needs the full telemetry session (about 10× the timing data) for a single lap.

### D2. Session resolution through cached OpenF1 year lists
- `/meetings?year=` and `/sessions?year=` are fetched once per year. Past years go to the disk cache; the current year is kept in memory for 10 minutes, because new sessions appear during the season.
- **Event names** are normalised: lowercase, accents stripped (NFKD), punctuation removed and spaces collapsed. If no name matches, the fallback is the location plus a date within three days of the app schedule's event date.
- **Session aliases:**

  | App value | OpenF1 session |
  |---|---|
  | `Q`, `Qualifying` | Qualifying |
  | `SQ`, `SS`, `Sprint Qualifying`, `Sprint Shootout` | whichever of Sprint Qualifying / Sprint Shootout the weekend held |
  | `S`, `Sprint` | Sprint |
  | `R`, `Race` | Race |
  | practice names | 422 |

- *Alternative:* the frontend passes OpenF1's `session_key`. Rejected: it breaks the `/api/sessions/{year}/{event}` convention and would tie the section to OpenF1 identifiers.

### D3. OpenF1 client: standard library, one shared limiter, disk cache
- **HTTP:** `urllib.request` with a fixed generic User-Agent ("Apexion (educational, non-commercial)"). It sends no personal data and no F1 token.
- **Rate limiting:** a token bucket at 2.5 requests per second (headroom under 3), guarded by a lock. Sync FastAPI routes run in a thread pool, so all users share it.
- **Retries:** up to 3, on 429, 5xx or network errors. The delay is 0.5 s × 2ⁿ plus jitter, or `Retry-After` when OpenF1 sends it.
- **Single-flight:** identical in-flight requests share one call, the same idea as `data._single_flight`.
- **Disk cache:** `backend/.cache/openf1/<session_key>/<sha1(url)>.json`. Each file is written to a temporary file and then moved into place with `os.replace`. The cache is used only when the session's `date_end` is more than 24 hours ago; otherwise responses are kept in memory for 60 s.
- **What is requested:**
  - per session: `/drivers`, `/laps`, `/race_control` and `/pit`, one request each for all drivers;
  - per lap: `/location` and `/car_data` for one driver over [lap start − 2 s, lap end + 2 s];
  - per track: MultiViewer once, plus `/location` for the three fastest clean laps.
- *Alternatives:*
  - `requests` or `httpx`: a new runtime dependency for plain GETs.
  - `requests-cache` (already pulled in by FastF1): its expiry rules can't express "the session ended more than 24 hours ago".
  - Downloading the whole session's positions (about 25 MB of JSON): too heavy for phase A, and left to phase B.

### D4. Track geometry from the circuit outline plus measured data
1. **Outline:** MultiViewer `x`/`y` converted from decimetres to metres, closed, smoothed with a closed centripetal Catmull-Rom spline, and resampled every 1 m.
2. **Direction:** project the fastest lap's samples onto the outline; if their order runs backwards, reverse the outline.
3. **Start/finish line:** take the positions at the start and end times of the three sampled laps (six line crossings) and use their median. The nearest centreline point becomes index 0. The heading comes from the tangent there.
4. **Elevation:**
   - For each 1 m point, take the median `z` of clean-lap samples within ±10 m of it, and fill gaps by interpolation.
   - Smooth with a 50 m running median, then clamp the gradient to ±20 % with a forward and a backward pass, and subtract the minimum.
   - If there is no variation or no `z`, use zeros and `"none"`.
5. **Curvature:** the rate of change of the tangent angle over ±5 m, averaged over 15 m. Positive means a left-hand bend.
6. **Corners:**
   - `distance_m` comes from projecting MultiViewer's corner position onto the centreline; its `length` field has undocumented units.
   - `side` comes from the sign of the mean curvature within ±20 m.
   - `angle_deg` is MultiViewer's.
7. **Fallback without MultiViewer:** build the centreline from the fastest clean lap's samples with the same spline, run steps 2–5 unchanged, and return no corners.
8. **Cache:** `backend/.cache/track/<year>/<event-slug>/<session>/v<schema>.json`.

- *Alternatives:*
  - Hand-made circuit meshes: they don't scale to every circuit and don't line up with the data.
  - GeoJSON outlines with a latitude/longitude fit per circuit: only useful for real-world scenery, which is out of scope.
  - Lap positions only: noisier, so kept as the fallback.

### D5. Distance along the lap by projecting onto the centreline
- Each position sample is projected onto the nearest centreline segment. The search runs in a window ahead of the previous match, so a crossover such as Suzuka's can't make it jump to the other part of the track.
- Distances are unwrapped across the line (negative before it, beyond `length_m` after it) and then forced to never decrease with a running maximum.
- Car samples carry no distance. Clients find the distance at a car sample's time by interpolating the position distances in time.
- An event's `x`/`y`/`z` is the position interpolated at the event's time.
- *Alternative:* integrating speed. Rejected: it drifts by 1–2 % and doesn't match the track's own distance.

### D6. Lap windows and labels
- **Lap window:** from `date_start` to `date_start + lap_duration`. When `lap_duration` is null, it ends at the next lap's `date_start`; with no next lap either, the lap is `incomplete`.
- **Pit and start laps:**
  - `pit_out` comes from `is_pit_out_lap`;
  - `pit_in` comes from `/pit` `lap_number`;
  - `standing_start` marks lap 1 of a race or sprint.
- **Neutralisations:** `/race_control` messages are classified with `race_control._classify` into periods:
  - safety car until "safety car in this lap";
  - VSC until "VSC ending";
  - red flag until the next restart message.
  
  A lap gets the label when its window overlaps a period.
- **Deleted laps:** `_classify` already returns `lap_deleted`. The car number and lap come from the message text (`CAR 1 (NOR) … LAP 5`); if the lap isn't in the text, match the deleted time against the driver's lap times.
- **Qualifying phase:** the earliest message carrying each `qualifying_phase` marks that phase's start. A lap belongs to the phase whose window contains its start.
- **`fastest` and `personal_best`:** computed over valid laps.

### D7. Driving events on the server, from source samples
Events are detected with the thresholds in the lap-traces spec and computed for each trace request; this is cheap, and the raw data is already cached. The corner is found by centreline distance, and the uncertainty uses the lap's median car-sample interval.
- *Alternative:* detecting them in the browser, where the 2D Telemetry Lab already derives brake regions. Rejected: the server can test the thresholds with pytest, and phase B will need the same events.

### D8. Frontend stack and loading
- `three`, `@react-three/fiber` v8 (v9 needs React 19) and `@react-three/drei` v9, at exact versions.
- The section loads through `React.lazy`. `manualChunks` puts `three` and `@react-three/*` in their own chunk. The car model and textures load only inside the section.
- `vite.config.ts` changes to `plugins: [react()]`.
- There is no state library. Playback state lives in refs, and the live panel copies a snapshot into React state at 10 Hz.

### D9. Placing cars between samples
- **"No data" gaps:** for time *t*, find the bracketing position samples. If either is more than 1.0 s away, the car is hidden and labelled "no data".
- **Placement:**
  - interpolate distance *d* linearly, and the lateral offset (the sample's signed distance from the centreline), clamped to ±width/2;
  - the car sits at `centreline(d) + offset × normal`, at the centreline height plus its ride height;
  - its heading is the tangent at *d*.
- **Distance mode:** invert each lap's increasing *d(t)* by binary search. That gives each car's time at the slider distance; the gap is `tᵢ(d) − t_ref(d)`.
- **Channels at *t*:** speed, RPM and throttle are interpolated linearly; gear, brake and DRS take the latest value.
- *Alternative:* straight lines between x/y samples. Rejected: at speed the samples are about 20 m apart, so cars would cut across bends.

### D10. Car model pipeline
- **The free model must have:**
  - a licence that allows use on a public, non-commercial website with credit (CC0, CC BY, or a royalty-free licence that covers web use);
  - no team or sponsor branding;
  - the body paint as its own material;
  - four separate wheel objects;
  - PBR materials.
- **Preparation** happens at development time with the `gltf-transform` CLI (run through npx, not added as a dependency):
  - reduce to at most 100k triangles if needed;
  - textures at most 2K, as WebP;
  - meshopt compression;
  - target size: 5 MB or less, loaded with drei `useGLTF` and the meshopt decoder.
- **Paint:** the body material is cloned per car and recoloured. Carbon and tyre materials stay unchanged.
- **Wheels:**
  - they turn by ∫ v / r dt, with r = 0.36 m;
  - front wheels steer by δ = atan(3.6 m × κ(d)), clamped to ±20 °, where κ is the track curvature;
  - the viewer labels the steering as decoration.
- **Stand-in car:** a low-poly car built from primitives, with the same wheel logic. It is used first during development, while the model loads, if loading fails, and on phones.
- If no free model meets these conditions, implementation stops and asks before using the paid generic model.

### D11. Environment
- **Track:** a ribbon mesh 6 m either side of the centreline along its normal, following `z`. Its tarmac texture repeats along `distance_m`.
- **Grass:**
  - verge ribbons from 6 m to 40 m either side, following `z` and sloping slightly down at the outer edge;
  - a large ground plane 1 m below the lowest point;
  - distance fog hiding the seam between them.
- **Sky and reflections:** drei `Sky` is procedural, and three's `RoomEnvironment` provides reflections through PMREM. Neither needs a download.
- **Sun:** one directional light with a 2048 shadow map whose ~200 m frustum follows the camera's target. Shadows are turned off on phones and when the frame rate drops.
- **Kerbs:** for each corner, a 1 m red-and-white strip on the inside edge, from 30 m before to 30 m after the corner, following `z`. Lengths are tuned visually; the kerbs are decoration.
- **Markings:** a white start/finish line, and corner numbers as drei `Text` billboards pushed outward using `angle_deg`.
- **Textures:** CC0 tarmac and grass (1K, tileable, WebP) under `frontend/public/textures/`.
- *Alternative:* photorealistic 3D map tiles. Rejected: they need per-circuit georeferencing, an API key and usage costs.

### D12. Cameras
- **Orbit:** drei `OrbitControls`.
- **Trackside:** placed at the corner point plus 25 m outward (away from the corner's `side`) and 6 m up. It looks at the chosen car with damped smoothing.
- **Chase:** 12 m behind the car along the tangent and 3.5 m up, smoothed.
- **Reduced motion:** cameras jump to their new position without animated transitions.

### D13. Section wiring
- "3D Track" is added to the app's section list.
- Telemetry Lab's "View in 3D" sets an app-level pending selection of driver/lap pairs, which the section reads once.
- The section requests `/track` and `/lap-traces` in parallel, then the selected laps' traces. These are kept in memory per session.

### D14. Honesty text in one place
The reconstruction notice, the precision note, the brake on/off note and the list of decorative elements (steering, kerbs, 12 m nominal width, grass and sky) are constants shared by the section and About / Methodology, so they can't drift apart.

## Risks / Trade-offs

- [OpenF1 changes its terms or limits, or puts historical data behind a paywall] → Finished sessions stay cached on disk. The provider lives in one module, and errors name OpenF1.
- [The 3 requests per second limit is shared by every visitor] → A lap costs 2 requests and session lists are cached and shared. Four uncached laps cost about 8 requests (about 3 s), and bursts queue instead of failing.
- [MultiViewer's API is undocumented and may change or block clients] → Geometry is cached per session. The lap-position fallback still draws the track, but without corner numbers or kerbs.
- [The side-to-side precision of positions is unknown] → The first task measures it on several circuits before the scene is built. Offsets are clamped to the track width. If the noise is large, cars sit nearer the centreline and the note says so.
- [A realistic car makes the motion look more exact than it is] → The precision note stays visible, decorative elements are listed, and markers show their ± metres.
- [The free model's licence or quality falls short] → An explicit licence check, the stand-in car throughout, and the user's approval before the paid model.
- [Bundle and model size] → The 3D libraries (about 200 KB gzipped) are in a lazy chunk, and the model is at most 5 MB, loaded only in the section.
- [Laptops with integrated graphics] → Adaptive pixel ratio, shadows off when the frame rate drops, and stand-in cars on phones.
- [Publishing derived timing data on a public site] → It stays free, non-commercial, credited and without F1 or team branding. The terms must be reviewed before the public launch, which is outside this change.
- [Event names differ between the app schedule and OpenF1] → Normalisation plus the location/date fallback, with resolution tests for each season from 2023.

## Migration Plan

The change is additive. Each row below is one branch and one pull request to `develop`, merged after Francisco or Kong has approved it (see CLAUDE.md, Git workflow). A branch starts from `develop` once the pull request it depends on has merged, or from that pull request's branch while it waits. Phase A goes to `main` as one tested `develop` → `main` pull request that Kong approves.

| # | Branch | Tasks | Example commits |
|---|---|---|---|
| 1 | `fix/vite-react-plugin` | the `react()` fix noted in 5.1 | `fix(frontend): call the react plugin in vite config` |
| 2 | `feat/openf1-client` | 1.1, 2.1–2.4 | `docs(openspec): record openf1 data check`, `feat(openf1): add rate-limited client` |
| 3 | `feat/track-geometry` | 3.1–3.5 | `feat(track): build centreline from circuit outline` |
| 4 | `feat/lap-traces` | 4.1–4.5 | `feat(laps): detect braking and throttle points` |
| 5 | `feat/track3d-section` | 5.1–5.5 | `build(deps): add three and react-three-fiber` |
| 6 | `feat/track3d-scene` | 6.1–6.3 | `feat(track3d): draw tarmac, grass and kerbs` |
| 7 | `feat/track3d-cars` | 7.1–7.5 | `feat(track3d): add stand-in car with wheel spin` |
| 8 | `feat/track3d-playback` | 8.1–8.3 | `feat(track3d): add time and distance slider` |
| 9 | `feat/track3d-panel-markers` | 9.1–9.3 | `feat(track3d): add live panel per car` |
| 10 | `feat/telemetry-view-in-3d` | 10.1 | `feat(telemetry): open selected laps in 3d track` |
| 11 | `feat/track3d-polish` | 10.2–10.3 | `perf(track3d): adapt pixel ratio to frame rate` |
| 12 | `chore/track3d-release` | 10.4–10.7 | `docs(readme): describe 3d track and caches`, `build(docker): add openf1 and track cache volumes` |

The backend pull requests (2–4) ship first; their routes stay unused until the section ships. To roll back, revert the section and route pull requests.

The cache folders can be deleted at any time and rebuild on demand. Compose gets one named volume each for `backend/.cache/openf1` and `backend/.cache/track`, next to the existing `fastf1-cache` volume. Remounting the whole `.cache` folder instead would hide the FastF1 data already stored in that volume.

## Open Questions

- Which free car model passes the licence and structure checks. Task 7.4 picks it and records it here; the specs don't depend on the choice.
- Exact kerb lengths and camera distances. These are tuned visually during implementation.
