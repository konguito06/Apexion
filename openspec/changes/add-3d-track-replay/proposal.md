## Why

Apexion explains races through charts and one-lap telemetry, but you can't watch a session unfold: where every car was, and where each driver braked, got back on the throttle and how fast they were going. The public timing feed already contains position (~4 Hz, with elevation) and car data (~3.7 Hz) for every car, and the backend already loads it for the Telemetry Lab. A 3D replay of each circuit built from that data makes the existing analysis spatial and is the feature the product is heading towards.

## What Changes

- New backend endpoint for a session's **3D track geometry**: a closed centreline with elevation, nominal width, corners, start/finish and sector boundaries, in metres in the timing feed's coordinate frame, so car positions line up with no conversion.
- New backend **session replay** endpoints: a manifest (drivers, team colours, time range, channels and their availability, per-lap tyre data, neutralisation periods) plus time chunks of every car's position and car data on a common 4 Hz time grid. The data is prepared once in the background, cached on disk and reported as `preparing` until ready.
- New backend **driving events** endpoint: per driver and lap, the brake-on, brake-off, throttle-on, full-throttle and minimum-speed points with distance, speed, gear, nearest corner and a stated position uncertainty.
- Replay data comes from FastF1 when it can load the session. For 2023 and later it falls back to OpenF1 when FastF1 can't load the session (for example, no F1 account configured). Providers are never mixed within one replay, and the provider is always named.
- New frontend **Track Replay** section: a 3D circuit with all cars moving smoothly, playback controls, camera modes, a per-driver HUD (speed, gear, RPM, throttle, brake, lap, position, tyre), braking and throttle markers on the track, and a two-driver corner comparison.
- Data-honesty rules for the replay: on/off brake only, no DRS, active-aero or ERS data from 2026, no invented values across data gaps, and the reconstruction's precision is stated.

Non-goals (follow-up changes):
- The exploded car-component explorer and tyre-compound explorer.
- Live (in-session) replay.
- Photorealistic scenery around the circuit.
- Steering or brake-pressure estimates.
- Regulation-specific overlays.
- Mobile-first touch controls beyond basic usability.

## Capabilities

### New Capabilities
- `track-geometry`: reconstructed 3D circuit geometry for a session, aligned with car positions.
- `session-replay`: preparation, caching and delivery of time-synchronised position and car data for all drivers, and detected driving events per lap.
- `track-replay-viewer`: the Track Replay workspace section that renders the circuit and cars in 3D and presents playback, driver HUD, driving-event markers and corner comparison.

### Modified Capabilities
<!-- none: existing session, telemetry and race-control behaviour is unchanged -->

## Impact

- Backend: new modules for geometry, replay preparation, chunk encoding and an OpenF1 client. New routes in `backend/app/main.py`. A new disk cache under `backend/.cache/replay/`. No new heavy dependencies are expected (numpy and pandas are already present through FastF1; an HTTP client is needed for OpenF1).
- Frontend: a new lazily-loaded feature folder `frontend/src/features/replay/`, new dependencies `three`, `@react-three/fiber` and `@react-three/drei`, one compressed low-poly car model under `frontend/public/models/`, and a new section in the navigation.
- Infrastructure: replay preparation is CPU- and network-heavy for a minute or two per session on first use. The Docker volume for the cache should also hold the replay cache (about 15–25 MB per race).
- Legal/attribution: the About / Methodology page must credit the data providers and the car model's author (CC BY). Apexion stays non-commercial and unaffiliated with F1.
- Depends on `handle-f1-account-requirement` for the error codes the viewer reacts to.
