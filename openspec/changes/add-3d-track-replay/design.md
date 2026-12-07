## Context

- The backend already loads full FastF1 sessions with telemetry for the Telemetry Lab (`data._load_telemetry`, an in-memory LRU of 4 sessions). It only exposes one lap of one driver at a time, and only `X`/`Y` (no `Z`).
- FastF1 exposes `session.pos_data` and `session.car_data` for all drivers and `session.get_circuit_info()`, which provides corners, marshal sectors and rotation from the MultiViewer circuit API.
- Since mid-October 2026 FastF1 needs an F1 TV Access account (see `handle-f1-account-requirement`).
- On 6 Nov 2026 OpenF1 served the 2026 Mexico City race anonymously:
  - 22 drivers with team colours
  - `/location` at about 3.9 Hz, with `z` ≈ 22,271 (decimetres, matching the city's altitude)
  - `/car_data` at about 3.65 Hz, with `brake` 0/100 and `drs` null
- MultiViewer returned a 721-point outline, 17 corners and a rotation of 36°, in the same frame.
- One driver-minute is about 30 KB of location plus 37 KB of car data as JSON, so about 150 MB of raw JSON per race. Shipping raw JSON to the browser isn't viable.
- The frontend is React 18 + Vite with no 3D stack yet, and `TrackMap.tsx` draws a 2D map from telemetry `X`/`Y`.

## Goals / Non-Goals

**Goals:**
- One preparation step per session turns provider data into a compact, cached, grid-aligned replay that any client can stream.
- The browser does no heavy data processing. It interpolates between grid samples and renders.
- The track and the cars share one frame, so there's no georeferencing or manual alignment per circuit.
- All 24 circuits (including new ones like Madrid) work without hand-made assets.

**Non-Goals:**
- Real-world surroundings (terrain, buildings, 3D map tiles), pit-lane buildings or grandstands.
- Sub-sample physics, such as estimating brake pressure or steering.
- Server-side rendering or video export.

## Decisions

### D1. Coordinate frame: the timing feed's frame, in metres, z up
Positions arrive in 1/10 m in F1's timing frame, and both providers and the circuit info use it. The server divides by 10 and keeps the origin. Elevation is offset so the track's lowest point is z = 0 (clean, small numbers in the scene). `rotation_deg` is applied by the viewer only to orient the default camera.
- *Alternative:* convert to latitude/longitude by fitting the GeoJSON outlines from `bacinger/f1-circuits`. Rejected for now: a per-circuit fitting step, error-prone, and only needed for real-world scenery, which is a non-goal.

### D2. Track geometry from circuit outline plus clean-lap elevation
- **Centreline:** the circuit-info outline when available (it's tidy and consistent), resampled to ≤ 2 m spacing and rotated so index 0 is at the start/finish line. Otherwise, the median of the three fastest clean laps' positions.
- **Elevation:** from the nearest-distance Z of clean-lap samples, then a median filter plus a gradient clamp (≤ 20 %).
- **Width:** a nominal 12 m, documented as nominal and not measured.
- **Sectors:** from the fastest lap's sector times mapped to distance.
- **Pit lane:** not drawn in v1.
- *Alternative:* hand-modelled or downloaded circuit meshes. Rejected: they don't scale to every circuit or layout change and don't align with the data.

### D3. A common 4 Hz grid, built on the server
Every driver is resampled onto `t = t_start + k × 0.25 s`:
- Continuous channels are linearly interpolated.
- Discrete channels (brake, gear, lap, state) take the latest value.
- Gaps of more than 1.0 s from any source sample are `no-data`.

`distance_m` along the lap is computed per sample by projecting onto the centreline, monotonic within a lap.
- *Alternative:* ship raw per-driver timestamps and interpolate in the browser. Rejected: 22 irregular streams make seeking and chunking complicated, and the client would redo work on every visit. 4 Hz matches the source rate, so the grid doesn't lose detail.

### D4. Binary columnar chunks described by the manifest
Each chunk is 60 s × 4 Hz = 240 samples for every driver. It is stored as contiguous little-endian typed arrays, one per channel, ordered driver-major:

| Channel | Encoding |
|---|---|
| x, y, z, distance_m | float32, NaN when missing |
| speed_kph, rpm | uint16 |
| throttle_pct, lap | uint8 |
| brake, state | uint8 |
| gear | int8 |

Missing values are the encoding's maximum, or −1 for gear. The manifest lists each channel's byte offset and length. That's 25 bytes per sample, about 132 KB per chunk for 22 cars, and about 16 MB for a two-hour race before gzip. The browser can read these with `DataView` or typed arrays and no extra library.
- *Alternatives:* JSON (≈10× larger and slow to parse at 60 fps); Apache Arrow IPC (a good format, but it adds pyarrow and apache-arrow to both sides); MessagePack (still row-oriented). Plain typed arrays keep both sides dependency-free.

### D5. Background preparation, a disk cache and 202 polling
- A process-wide preparation queue with one worker runs at a time. Requests for the same session share one job, reusing the existing `_single_flight` idea.
- Output goes to `backend/.cache/replay/<year>/<event-slug>/<session>/v<schema>/`: `manifest.json`, `chunk-0000.bin.gz` and so on, plus `track.json`. Files are written to a temp directory and renamed into place when complete.
- The FastF1 session is released from memory after preparation, so the replay doesn't occupy the Telemetry Lab's small LRU.
- Status is `queued` / `preparing` (with progress = drivers processed / drivers) / `ready` / `failed` (with a timestamp, so retries wait 60 s).
- *Alternatives:* blocking requests (a first visit would take 1–2 minutes and hit timeouts); server-sent events or WebSockets (nicer progress, but more infrastructure behind proxies and tunnels). Polling with `Retry-After` is enough.

### D6. Provider strategy: FastF1 first, OpenF1 fallback for 2023 onwards, never mixed
- FastF1 is the existing dependency and covers 2018 onwards, but needs the F1 account.
- OpenF1 serves 2023 onwards anonymously. Its client fetches `/drivers`, `/laps`, `/stints`, and then per driver `/location` and `/car_data` in time windows of about 10 minutes, sequentially, with retry and exponential backoff on 429/5xx. Brake 0/100 is normalised to 0/1, and the UTC `date` is converted to session seconds from the session's `date_start`.
- Circuit info comes from FastF1's circuit-info helper when FastF1 works, otherwise from the MultiViewer endpoint directly. If both fail, there are no corners.
- *Alternative:* mixing (for example, FastF1 laps with OpenF1 positions). Rejected: their timestamps and lap boundaries don't line up exactly, which creates subtle desync.

### D7. Driving events from source samples, with stated uncertainty
Detection follows the spec's rules on raw source samples. `uncertainty_m = speed_mps × median_source_interval` is attached to every event, because at 300 km/h one sample is about 22 m. Corners are associated by centreline distance. Events are computed when a replay is prepared and stored per driver in `events-<driver>.json`.
- *Alternative:* finding events on the 4 Hz grid. Rejected: interpolation smears the on/off brake edge.

### D8. Smooth on-track motion in the browser
- For a frame time between two grid samples, the viewer interpolates `distance_m`, handling the lap wrap, and places the car at `centreline(distance)` plus a lateral offset, itself interpolated from each sample's signed distance to the centreline (clamped to ± width/2).
- Heading comes from the centreline tangent, blended with the travel direction. Cars therefore follow the track's curve between samples instead of cutting chords (at 300 km/h, consecutive samples are about 21 m apart).
- Pit-lane samples (`state` in-pit) use raw interpolated x/y/z instead, because the pit lane isn't on the centreline.

### D9. Rendering stack and app integration
- `three` with `@react-three/fiber` and `@react-three/drei`, in a lazy-loaded `features/replay` chunk, kept as its own Rollup chunk next to the existing `charts` and `react-vendor` chunks.
- The playback clock and car transforms live in refs and update in the render loop, not in React state. Only the HUD and timeline re-render, throttled to about 10 Hz.
- A small chunk loader keeps a window of [current − 1, current + 3] chunks in memory and prefetches ahead.
- Driver labels use sprites or drei `Html`, depending on cost; the decision is made during perf testing.
- Running order is computed from (lap, distance_m) each HUD tick.

### D10. One low-poly car model, tinted per team
- One CC BY car model of at most about 30k triangles, compressed (meshopt or Draco) to under 1 MB and stored under `frontend/public/models/`. Its body material is tinted with the `team_color` of each of the 22 cars. Candidate: "Formula One LP-830" (fictional livery, about 31k faces), to avoid real team trademarks.
- If loading fails, a coloured capsule marker is used instead.
- At 22 cars, plain meshes are fine. Instancing is a later optimisation if profiling asks for it.

## Risks / Trade-offs

- [The F1 timing paywall extends to OpenF1, or OpenF1 changes its terms] → the provider abstraction lets the fallback be disabled per deployment. Cached replays keep working, and the error codes tell users what happened.
- [Data licensing: both providers are unofficial, the timing data belongs to F1, and OpenF1's code is CC BY-NC-SA] → Apexion stays an educational, non-commercial, unaffiliated project, credits its sources, and avoids F1 and team trademarks in branding and car liveries.
- [The MultiViewer circuit API is undocumented and may change] → circuit info is cached with the track, and the geometry falls back to lap-derived outlines with no corners.
- [4 Hz data makes event positions approximate] → `uncertainty_m` is on every event and visible in the UI, and the spec forbids implying more precision.
- [GPS-like glitches and jumps in position data] → during preparation, samples implying a speed of more than 400 km/h or a jump of more than 3× the track width from the centreline are dropped before gridding.
- [Preparation load on a small server] → there's one worker at a time, and FastF1 is released after each job. Expect about 20 MB of disk per race. The Docker volume and README should mention it.
- [Mobile and low-end GPUs] → adaptive pixel ratio, marker fallback instead of models, and a "simplified view" toggle.
- [2026 has no DRS, active aero, overtake-mode or ERS channels] → these are listed as unavailable in the manifest and shown as "not published by the source".

## Migration Plan

The change is additive: new routes, a new section and new cache files, with no change to existing responses. Ship the backend first; a frontend without the section ignores the new routes. Roll back by removing the section and routes. The replay cache directory can be deleted at any time and rebuilds on demand.

## Open Questions

- Should per-circuit width overrides (Monaco versus Monza) be added later? A data table can be added without changing the API.
- Should the replay for the latest completed race be pre-warmed when the server starts? This is purely operational.
- Final choice of car model and licence check. The CC BY candidates are equivalent for the spec.
