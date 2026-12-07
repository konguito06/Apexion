## Why

Apexion compares laps with 2D charts, but you can't watch a lap happen: where two drivers braked, how fast each went through a corner, and where one gained on the other. Showing 2–4 laps as cars driving together on a 3D model of the circuit makes that comparison visible at a glance.

This is phase A of the 3D work. The full race replay (`add-3d-track-replay`) is phase B and builds on this change. Apexion is heading for a public website, and since October 2026 FastF1 needs a paid F1 TV account, so this section gets its data from OpenF1, which serves 2023 onwards without an account.

## What Changes

- **OpenF1 client (backend):**
  - maps the app's selected season, event and session to an OpenF1 session;
  - fetches drivers, laps, race-control messages, pit stops, positions and car data without an account;
  - stays under OpenF1's limit of 3 requests per second, retries on failures, and caches finished sessions on disk.
- **Track geometry endpoint** `GET /api/sessions/{year}/{event}/track`:
  - a closed 3D centreline with elevation, curvature, nominal width, corners and the start/finish line, in the same coordinates as car positions;
  - the centreline and elevation are built from the OpenF1 positions of the session's three fastest clean laps, so the endpoint fetches a few laps' position data (cached like everything else);
  - corners and the map rotation come from MultiViewer; a session whose laps have no positions has no track (404).
- **Lap trace endpoints:**
  - a catalogue of the session's drivers and laps, with lap and sector times and labels: fastest, personal best, pit out/in, standing start, safety car / VSC / red flag, deleted, incomplete and qualifying phase;
  - one lap's source position and car samples, with distance along the lap, pit-lane samples flagged, and detected driving events (brake on/off, slowest point, throttle on, full throttle), each with its precision in metres.
- **"3D Track" workspace section, first mode "Compare laps":**
  - 2–4 laps of the selected session, chosen by driver and lap, all starting together at the line;
  - cars drive along the track's centreline, because the source has no side-to-side position; cars close together are drawn semi-transparent so overlapping laps stay visible;
  - play, pause and speed controls, and a slider that moves by lap time (default) or by distance (user switch);
  - spectator cameras: orbit, trackside at a chosen corner, and chase behind a chosen car;
  - one realistic, unbranded modern F1-style car model for every season, painted in the team colour. Its wheels spin from the measured speed, and its front wheels turn with the track's curve (decoration);
  - tarmac track, grass, sky, shadows and approximate kerbs at corners (decoration);
  - a live panel per car (speed, gear, RPM, throttle, brake, DRS where published, lap time so far, gap at the same distance) and driving-event markers on the track;
  - a "View in 3D" button in Telemetry Lab that opens the section with the same laps.
- **Data honesty:**
  - the view is labelled as rebuilt from public timing data, with its precision: positions are matched to a single reference line, so racing lines and side-by-side positions are not available, and along the track they are good to about ±0.1 s;
  - brake is shown as on/off only;
  - decorative elements (steering, kerbs, track width) are named as such;
  - the data provider is always named.
- **Scope:**
  - sessions: qualifying (including sprint qualifying / sprint shootout), sprint and race, 2023 onwards;
  - built for computers first; on phones, a simpler view that still works.

Non-goals:
- Full race replay with every car on the race clock (phase B, `add-3d-track-replay`).
- Practice sessions (later).
- Seasons before 2023, and FastF1 as a data source for this section.
- Comparing laps from different sessions or different years.
- Grandstands, buildings or other scenery, real team liveries, and logos.
- A 2D version of this view (may follow).
- A cockpit camera.
- Full phone support beyond the simpler view.
- Moving the rest of the app to OpenF1, and deciding how the in-app F1 sign-in works on a public website. Both are decided separately before a public launch.

## Capabilities

### New Capabilities
- `openf1-source`: resolving app selections to OpenF1 sessions, rate-limited and retried upstream access, disk caching and provenance for OpenF1-backed data.
- `track-geometry`: a reconstructed, approximate 3D circuit for a session, aligned with car positions.
- `lap-traces`: the lap catalogue, per-lap position and car samples with distance along the lap, and detected driving events.
- `track-3d-viewer`: the 3D Track workspace section and its Compare laps mode.

### Modified Capabilities
<!-- none: existing FastF1-backed session, telemetry and race-control behaviour is unchanged -->

## Impact

- **Backend:**
  - new modules for the OpenF1 client, track geometry and lap traces, and new routes in `backend/app/main.py`;
  - new disk caches under `backend/.cache/openf1/` and `backend/.cache/track/`;
  - `race_control._classify` is reused for OpenF1 race-control messages, which use the same text as FastF1's;
  - no new heavy dependencies: HTTP uses the standard library, and `numpy` (already installed through FastF1) becomes an explicit requirement.
- **Frontend:**
  - a new lazy-loaded feature folder `frontend/src/features/track3d/`;
  - new dependencies `three`, `@react-three/fiber` (v8, for React 18) and `@react-three/drei`;
  - a compressed car model (GLB, a few MB) under `frontend/public/models/` and small CC0 tarmac and grass textures;
  - a new navigation section, a "View in 3D" button in Telemetry Lab, and a separate Rollup chunk for the 3D libraries. `vite.config.ts` currently passes the React plugin without calling it; that is fixed while the file is edited.
- **External services:**
  - OpenF1 is unofficial and for non-commercial use;
  - MultiViewer's circuit API is undocumented;
  - both are credited and cached; if MultiViewer fails, the track has no corners and no map rotation, and if OpenF1 fails, requests return 503.
- **Legal and attribution:** About / Methodology credits OpenF1, MultiViewer, the car model's author and licence, and the texture sources. Apexion stays free, educational and unaffiliated with F1.
- **Infrastructure:** the Docker volume must cover the new cache folders.
- **Other plans:** `add-3d-track-replay` (phase B) must be revised to build on this change. It currently also adds `track-geometry` and uses FastF1 first.
