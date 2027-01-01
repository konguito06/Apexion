## Context

See proposal.md for motivation. Current state and constraints:

- **Rest of the app:** all existing data routes use FastF1. Since mid-October 2026, FastF1 needs an F1 TV account. The in-app sign-in stores one token for the whole server.
- **Telemetry Lab:** already compares one or two laps in 2D from FastF1 telemetry (`frontend/src/features/telemetry/`: speed-coloured map, brake/throttle regions, mini-sectors). It uses `X`/`Y` only and drops `Z`.
- **OpenF1, checked without an account on 30 Nov 2026:**
  - `/sessions` carries `circuit_key`.
  - `/drivers` gives code, team and colour.
  - `/laps` gives `date_start`, `lap_duration`, sector durations and `is_pit_out_lap`.
  - `/race_control` uses the same message text as FastF1 (for example "SAFETY CAR DEPLOYED"), plus `qualifying_phase`.
  - `/pit` gives `lap_number` and `date`, but what `lap_number` names depends on the session: in races the in-lap, in Monaco 2024 and Suzuka 2025 qualifying the pit-out lap after the stop (`date` is that lap's start), and lap 1 for leaving the garage at the start of a qualifying session.
  - `/location` arrives every 0.16–0.30 s (median 0.24–0.26 s, about 4 Hz) with `z` in decimetres (Las Vegas ≈ 616 m). One request returns every car for a time window: 90 s gave 7,326 rows for 22 cars, about 1 MB.
  - `/location` positions are matched by the timing feed to one reference line per circuit (see Spike results). They say where a car is along the track, not where it is across it.
  - `/car_data` arrives about every 0.24 s. Brake values seen are 0, 100 and 104 (Las Vegas 2026), and `drs` is null throughout 2026.
  - The rate limit is 3 requests per second; requests beyond it get 429 "Max 3 requests/second".
  - A filter with no matches gets 404 "No results found." rather than an empty list.
- **Coordinate frame and units (spike, 7 Dec 2026):**
  - OpenF1 `x`/`y`/`z` are decimetres, in the same frame as MultiViewer. The frame is right-handed with `z` up: Las Vegas runs anticlockwise, Monaco and Spa clockwise.
  - three.js is `y`-up, so a point maps as (x, y, z) → (x, z, −y), after converting to metres.
  - An outline's length matches the speed-integrated lap distance within 0.3 %. Official circuit lengths are 0.6–2 % longer, so lengths are never checked against official values.
- **MultiViewer:** `api.multiviewer.app/api/v1/circuits/{circuit_key}/{year}` returned a 591-point outline for Las Vegas 2026, plus 17 corners (number, angle, position) and a rotation of 90°. It uses the same frame and units as OpenF1 positions. Quirks found in the spike:
  - It returns the latest outline it has, not the requested year: Las Vegas 2026 gave 2023 data, Monaco 2024 gave 2022, Spa 2023 gave 2021. A stale outline can be metres off where the layout changed (Monaco: 2.6 m p95 and 5.4 m max at Portier and Rascasse).
  - Outlines are not closed (an end gap of 0.9–28 m) and run in the direction of travel.
  - Points can be sparse: Suzuka has a 108 m gap between two points. A centripetal Catmull-Rom spline cuts Suzuka's p95 distance to car positions from 0.63 m to 0.22 m.
  - A corner's `length` is the distance along the outline from point 0, in decimetres, and corner positions lie on the outline.
  - Outline point 0 is not the start/finish line: lap starts sit a median 6–17 m after it. `marshalSectors[0]` is not the start/finish line either.
- **Frontend:** React 18 and Vite, with no 3D stack yet. `vite.config.ts` passes `react` without calling it.
- **Backend:** `numpy` was only present through FastF1; task 2.4 adds it to `backend/requirements.txt`.

## Spike results (task 1.1)

Run on 2026-12-07 with a throwaway script (not committed), without an account. The table uses each session's two fastest laps from different drivers. The lap-pair comparisons used five laps per session (10 pairs, mixing different drivers and the same driver). Distances are in metres.

| Session | session_key / circuit_key | Distance to MultiViewer outline, median / p95 / max | % within 6 m | Lateral difference between laps, median / p95 | `z` range | `/location` / `/car_data` interval |
|---|---|---|---|---|---|---|
| Las Vegas 2026 R | 11420 / 152 | 0.08 / 0.34 / 0.63 | 100 | 0.04 / 0.12 | 16.3 | 0.24 / 0.24 s |
| Monaco 2024 Q | 9519 / 22 | 0.12 / 2.6 / 5.4 | 100 | 0.05 / 0.20 | 41.8 | 0.26 / 0.24 s |
| Spa 2023 R | 9141 / 7 | 0.10 / 0.48 / 1.56 | 100 | 0.04 / 0.14 | 102.4 | 0.24 / 0.24 s |
| Suzuka 2025 Q | 10002 / 46 | 0.08 / 0.67 / 1.96 | 100 | 0.05 / 0.30 | 40.3 | 0.26 / 0.24 s |

Key findings:
1. **Positions follow one reference line.** The timing feed snaps `/location` onto one line per circuit. Cars on the grid, which really alternate left and right, all sit 0.00–0.18 m from it. The lateral difference between two drivers equals that between two laps of the same driver, and no sample in 40 lap pairs differed by more than 2 m. There is no racing-line or side-by-side information. Cars in the pit lane snap to a separate pit-lane line, up to 162 m from the track line at Las Vegas.
2. **Frame and units:** see Context. Decimetres, the MultiViewer frame, right-handed, `z` up.
3. **MultiViewer quirks:** see Context. Stale outlines, not closed, sparse points; Monaco's residuals come from the stale outline.
4. **Start/finish line:** lap starts sit a median 6–17 m after outline point 0. The median of about 10 lap-start crossings is the right method: their IQR is 4–12 m, so `date_start` is good to about ±0.1 s.
5. **Elevation:** `z` is always present, in 0.1 m steps, and differs by 0.02–0.04 m between laps. Real gradients peak at 15.6 % (Spa). At Suzuka's crossover bridge, one sample per lap drops to the lower road's height (an apparent 40–55 % gradient, at the same spot every lap). The spike expected the 50 m running median plus the 20 % gradient clamp to remove it; building the track (task 3.3) showed that with three laps they leave a dip of about 2 m, so a spike filter drops such samples first (D4, step 6). The opposite also happens: on the lower road, one sample reports the bridge's height. Projection must be windowed at the crossover.
6. **Sampling:** intervals are typically 0.16–0.30 s. 19 of 7,187 intervals were longer than 1.0 s, none longer than 1.5 s. Projected distance went backwards 5 times, by 0.8–3.0 m, so a running maximum is needed.
7. **Car data:** brake values 0, 100 and 104 were seen (Las Vegas 2026); `drs` is null throughout 2026. At 320 km/h with 0.24 s between car samples, `uncertainty_m` is about 21 m.

What changed in the plan as a result: cars sit on the centreline with no lateral offset (D9); the centreline is built from the session's own laps, with MultiViewer only for corners and rotation (D4); the honesty text says positions follow one reference line (D14).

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
- `/meetings?year=` and `/sessions?year=` are fetched once per year. Past years go to the disk cache under `backend/.cache/openf1/year-<year>/`; the current year is kept in memory for 10 minutes, because new sessions appear during the season.
- **Cancelled events:** meetings and sessions marked `is_cancelled` return 404 with a `detail` saying they were cancelled. When a held meeting and a cancelled one share a name, the held one wins.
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
- **HTTP:** `urllib.request` with a fixed generic User-Agent, "Apexion/0.1.0 (educational, non-commercial)", with no repository URL. It sends no personal data and no F1 token.
- **Rate limiting:** a token bucket at 2.5 requests per second (headroom under 3) that holds one token, guarded by a lock. It never allows a burst: calls are spaced at least 0.4 s apart. Sync FastAPI routes run in a thread pool, so all users share it.
- **Retries:** up to 3, on 429, 5xx or network errors. The delay is 0.5 s × 2ⁿ plus jitter, or `Retry-After` when OpenF1 sends it (capped at 30 s). Other 4xx responses are not retried and fail at once.
- **Empty results:** OpenF1's 404 "No results found." is treated as an empty list, not an error.
- **Single-flight:** identical in-flight requests share one call, the same idea as `data._single_flight`.
- **Disk cache:** `backend/.cache/openf1/<session_key>/<sha1(url)>.json`. Each file is written to a temporary file and then moved into place with `os.replace`. The cache is used only when the session's `date_end` is more than 24 hours ago; otherwise responses are kept in memory for 60 s.
- **What is requested:**
  - per session: `/drivers`, `/laps`, `/race_control` and `/pit`, one request each for all drivers;
  - per lap: `/location` and `/car_data` for one driver over [lap start − 2 s, lap end + 2 s];
  - per track: `/laps` and `/pit` (shared with the catalogue), `/location` for the three fastest clean laps, and MultiViewer once. Building a track therefore costs about five OpenF1 requests the first time; the responses and the built track are cached like everything else.
- *Alternatives:*
  - `requests` or `httpx`: a new runtime dependency for plain GETs.
  - `requests-cache` (already pulled in by FastF1): its expiry rules can't express "the session ended more than 24 hours ago".
  - Downloading the whole session's positions (about 25 MB of JSON): too heavy for phase A, and left to phase B.

### D4. Track geometry from the session's own laps, with corners from MultiViewer
The spike showed that positions sit on the timing feed's reference line, and that MultiViewer can serve an outline from an older layout. The session's own laps are therefore the best centreline: they are the line the positions are snapped to, for this session's layout. The geometry lives in `backend/app/track_geometry.py` (pure numpy, tested on synthetic tracks); fetching, caching and the response are in `backend/app/track.py`.

A **clean lap** here is a lap with a lap time that is neither a pit-out nor a pit-in lap (`is_pit_out_lap`, and `pit_in` as D6 derives it, shared through `lap_catalogue.pit_in_laps`). Deleted laps count, because their positions are snapped to the same line. This keeps the track independent of the race-control labels built in group 4.

1. **Laps:** the three fastest clean laps, from different drivers where possible; when fewer than three drivers have clean laps, the remaining places go to those drivers' next fastest laps. Fetch each one's `/location` over its lap window ±2 s (the same request the lap traces make, so the cached response is shared) and convert decimetres to metres. A lap counts as having position samples when at least 20 of them fall inside its lap window; fewer cannot describe a lap. Laps without them are skipped, not replaced, and the track is built from the others (one is enough).
2. **Provisional line:** the fastest lap's samples from its start to its end, closed, through a closed centripetal Catmull-Rom spline resampled every 1 m. Samples that step backwards along the direction of travel (the feed's distance goes back by up to 3 m) and trailing samples that already lie past the first one (the lap end overlapping its start by the timing jitter) are dropped first, so the spline cannot loop.
3. **Merge:** project every sample of the chosen laps onto the provisional line, using the windowed projection of D5; samples more than 36 m from it are ignored. For each metre, take the median signed lateral offset of the samples within ±5 m of it and move the point by that offset along the normal. Gaps are filled by interpolation.
4. **Centreline:** close the merged points, fit a closed centripetal Catmull-Rom spline and resample it every 1 m. The laps run in the direction of travel, so the centreline does too. The list has no duplicate closing point: the last point joins the first, so `distance_m` runs from 0 to `length_m` minus one spacing.
5. **Start/finish line:** the median of the lap-start crossings in the fetched windows, projected onto the centreline: each lap gives its own start and the start of the next lap at its end, so up to six crossings (a crossing counts when samples lie within 1 s on both sides of it). The centreline is resampled so that its first point lies exactly at that median, rather than snapping to the nearest existing point (a difference of at most 0.5 m). The heading comes from the tangent there.
6. **Elevation** from the same laps' `z`, in this order:
   - **Spike filter, per lap:** drop a sample whose height is off the median of the two samples before and the two after it by more than 1 m and more than 20 % of the mean distance to its two neighbours. The median ignores one wrong neighbour, so only the wrong sample stands out; on a straight slope below 20 % the median is off by less than that limit however unevenly the samples are spaced, and real gradients stay below about 16 %. This is what removes Suzuka's crossover glitch: with three laps at about 300 km/h, a ±10 m window holds about one sample per lap, so the drop fills about 30 m of per-metre medians, more than the running median removes (a 2 m dip remained without the filter). On the four spike circuits it drops only the samples at Suzuka's crossover.
   - **Median per metre:** for each 1 m point, the median `z` of the remaining samples within ±10 m of it; gaps filled by interpolation.
   - **50 m running median**, then the **gradient clamped to ±20 %** with forward and backward passes (repeated until the closing pair of the loop also holds).
   - **20 m running mean.** Medians keep the steps of the source's 0.1 m heights, which the clamp turns into short 20 % ramps (every spike circuit, Las Vegas included, showed 20 % without it). An average of neighbouring points can never be steeper than the steepest of them, so the clamp still holds. With it the steepest gradients come out at Spa 17.6 %, Monaco 14 %, Suzuka 11 % and Las Vegas 4.5 %, close to the spike's measurements.
   - **Lowest point 0:** subtract the minimum.
   - If no sample has `z`, or the result varies by less than 0.05 m (half the source's step), use zeros and `"none"`.
7. **Curvature:** the rate of change of the tangent angle over ±5 m, averaged over 15 m. Positive means a left-hand bend.
8. **Corners and rotation from MultiViewer:**
   - Request the session's year; MultiViewer may answer with an older outline, which is fine for corners (`data_source` names the outline's year when it differs). MultiViewer is fetched through a second instance of the OpenF1 client (generic User-Agent, retries, single-flight; 2 retries and a 10 s timeout, because it is decoration), not counted against OpenF1's rate limit and never written to disk.
   - `distance_m` comes from projecting the corner's `trackPosition` (decimetres to metres) onto the centreline. `x`, `y` and `z` are the centreline point at that distance. The `length` field is not used, because it counts from outline point 0, which is not the start/finish line.
   - Corners more than 50 m from the centreline are dropped: they belong to a layout this session did not use.
   - `side` comes from the sign of the mean curvature within ±20 m.
   - `angle_deg` and `rotation_deg` are MultiViewer's.
   - If MultiViewer fails, or answers with no usable corner (none with a number and a position, or all of them dropped), it counts as unavailable: the track has no corners, `rotation_deg` is 0 and `corners_source` is `"none"`; `data_source` says so.
9. **No positions, no track:** the endpoint responds 404 with a `detail` saying the session has no position data to build the track from when none of the three chosen laps has position samples (at least 20 inside its window), or when the session has no clean lap at all. Checking every clean lap instead would cost one request per lap, and a session whose three fastest clean laps have no positions has no usable position data. Cars couldn't be placed in that session anyway, so there is no outline-only fallback.
10. **Checks** (pytest on synthetic laps and on recorded Suzuka 2025 qualifying data, and the end-to-end run in task 10.6):
    - at least 95 % of the fastest clean lap's samples lie within 1 m of the centreline;
    - `length_m` within 2 % of the fastest clean lap's speed-integrated distance. Never against the official circuit length, which is 0.6–2 % longer.

    These are test-time checks, not computed per request: the length check needs the lap's `/car_data`, which building a track does not otherwise fetch. The helpers `share_within` and `speed_integrated_distance` in `track_geometry` stay for task 10.6. The live run on 7 Dec 2026 gave 100 % within 1 m and +0.07 % (Monaco 2024 qualifying) and −0.18 % (Suzuka 2025 qualifying).
11. **Cache:** `backend/.cache/track/<year>/<event-slug>/<session code>/v<schema>.json`, for finished sessions built with corners. It is read before the session is resolved, so a stored track needs no upstream request at all; aliases such as `Q` and `Qualifying` share one file. A track built while MultiViewer was unavailable (`corners_source` `"none"`) is never written to disk: it is kept in memory for 10 minutes and then rebuilt, so corners appear once MultiViewer is back. The rebuild only costs the MultiViewer call, because the OpenF1 responses are cached. A track of a session that is not final yet is kept in memory for 60 s, like OpenF1's own responses.
12. **Response:** besides the fields the spec lists, `source_laps` names the laps the centreline was built from (driver number, lap number, lap time), and `data_source` names them too. `event` and `session` echo OpenF1's names (for example "Japanese Grand Prix" and "Qualifying"), not the request's raw strings, so a cached response is the same for every alias that shares it.

- *Alternatives:*
  - MultiViewer's outline as the centreline, as this plan first proposed, or as a fallback when the laps have no positions. Rejected after the spike: it can come from an older layout (Monaco 2024 got the 2022 outline, 5.4 m off), its start is not the start/finish line, and its points can be sparse. The session's laps are on the line positions are snapped to. As a fallback it would draw a track with no elevation, an approximate start line and no cars to place on it.
  - The fastest lap alone: one lap's dropouts and sparse samples at speed would shape the track; three laps fill each other's gaps.
  - A wider running median instead of the spike filter: it would remove the bridge glitch, but it also flattens real crests and dips over that length.
  - Hand-made circuit meshes: they don't scale to every circuit and don't line up with the data.
  - GeoJSON outlines with a latitude/longitude fit per circuit: only useful for real-world scenery, which is out of scope.

### D5. Distance along the lap by projecting onto the centreline
- Each position sample is projected onto the nearest centreline segment. The search runs in a window ahead of the previous match, so a crossover such as Suzuka's can't make it jump to the other part of the track.
- Distances are unwrapped across the line (negative before it, beyond `length_m` after it) and then forced to never decrease with a running maximum. The spike saw projected distance go backwards 5 times in 20 laps, by 0.8–3.0 m.
- **Glitch filter:** samples more than three track widths (36 m) from the centreline are dropped first, unless they are flagged `pit_lane` (below). Then samples implying more than 400 km/h are dropped. Each timestamp is only good to about ±0.1 s (the feed's intervals range from 0.02 s to 1 s around a median of 0.24 s), so the implied speed is the straight-line distance over the time between the samples plus 0.2 s. Without that allowance a plain check on consecutive samples dropped 516 of 10,633 good samples on 21 recorded laps (8 % of one Las Vegas lap); with it, 12 remained, all in one stretch of a lap 1 with 95–114 m jumps. The filter keeps the largest set of samples in which no step between consecutive kept samples is too fast, so it drops a glitch rather than the good samples next to it (a greedy scan dropped the good samples after a sample that lagged behind at speed).
- **Heights:** `z` is shifted by one constant per lap onto the track's datum (lowest centreline point 0): the median difference between the lap's source heights and the centreline heights at the same distances. The track payload does not carry the offset it subtracted, and this keeps the samples' own variation.
- **Pit lane:** only on laps labelled `pit_out` or `pit_in`, and at the end of a driver's last lap. A sample more than 2.5 m from the centreline is off the line; consecutive off-line samples form a run, and up to two samples back on the line inside a run do not end it. On a `pit_out` lap the run holding the window's first sample, and on a `pit_in` lap the run holding its last sample, is the car on the feed's separate pit-lane line: kept and flagged `pit_lane: true` (a lap with both labels gets both). The run holding the last sample of a driver's last lap is flagged too: with no next lap the catalogue cannot tell whether it ends in the pit lane (13 final laps do in Suzuka 2025 qualifying; every final lap of the races checked ends on the track). So is any off-line run on a pit lap lasting more than 10 s, a pit-lane visit wherever it lies in the window. Other off-line runs are not flagged. Their `distance_m` is still the projection onto the centreline and still never decreases. No pit-lane geometry is built.
  - *Why these numbers* (every pit lap of Las Vegas 2026 R, Suzuka 2025 Q and Monaco 2024 Q, 231 laps, measured on 31 Dec 2026): on the fastest clean lap of each driver (60 laps, 20,375 samples) no sample was more than 0.97 m from the centreline. Pit lanes are much closer than the 36 m first assumed: the pit-lane line is at most 24.5–26.4 m off per lap at Las Vegas, 14.3–15.6 m at Suzuka and 12.7–19.9 m at Monaco (the spike's 162 m was not seen again), and Monaco's runs beside the start straight only 3.3–5.6 m off, so half the track width (6 m) would have missed it. The feed sometimes snaps one pit-lane sample onto the track line (Las Vegas, Hamilton laps 20 and 21), hence the two-sample dip. On the track a pit lap can still leave the line: 6–10 m for about a second at 600 m on two Monaco out laps, and 2.6–3.9 m on three Suzuka out laps, so only the runs at the window's ends, or runs longer than 10 s, are flagged.
  - *Result* (re-measured on 1 Jan 2027 with the D6 windows and `pit_in` rule: 163 pit laps at Monaco, 44 at Las Vegas and 165 at Suzuka, plus every driver's last lap): each flagged run starts or ends the window and lies at the pit entry or exit; every pit lap has one, and the 13 Suzuka final laps that end in the pit lane have one each. Entry runs start at 5,982–5,997 m at Las Vegas, 5,537–5,567 m at Suzuka and 2,899–2,935 m at Monaco; exit runs end at 348–380 m at Las Vegas (the merge lane included), 500–664 m at Suzuka and 198–212 m at Monaco. No sample was dropped as more than 36 m off. The 10 s rule flags no extra run in these sessions; the longest unflagged off-line run on a pit lap is 3.9 s at Monaco, 0.7 s at Suzuka and none at Las Vegas.
  - *Mid-window visits:* in Suzuka 2025 qualifying, 18 pit-out laps seemed to hold a whole pit visit in the middle of their window. The cause was the window, not the rule: OpenF1 counts those laps' time from the end of the previous lap, minutes before their `date_start`, so `date_start + lap_duration` ran into the following laps and their next pit visit (up to 889 s and about 29 km for one lap). Windows now stop at the next lap's start (D6); the longest Suzuka pit lap is then 140 s and covers at most 5,951 m. The 10 s rule is a guard for visits that remain inside a window: the longest on-track off-line run on a pit lap in the three sessions lasted 3.9 s (Monaco, Ricciardo lap 19, 14 samples), while pit-lane runs last much longer (the 22 exit runs at Las Vegas 2026 take 24.1–36.6 s from the window start alone).
  - *In-laps in qualifying:* `pit_in` once came from `/pit` `lap_number`, which in Monaco 2024 qualifying names the out lap after the stop, so the real in-laps were not pit laps and their pit-lane ends, 4.1–12.0 m off, were not flagged. With `pit_in` derived as in D6, the pit-lane samples at the end of those in-laps are flagged too.
- Car samples carry no distance. Clients find the distance at a car sample's time by interpolating the position distances in time.
- An event's `x`/`y`/`z` is the position interpolated at the event's time.
- *Alternative:* integrating speed. Rejected: it drifts by 1–2 % and doesn't match the track's own distance.

### D6. Lap windows and labels
- **Lap window:** from `date_start` to `date_start + lap_duration`, but never past the same driver's next lap `date_start`. The source's lap time is kept as `lap_time_s`; only the window stops. This matters for pit-out laps whose `lap_duration` is counted from the end of the previous lap, before their `date_start`: in Suzuka 2025 qualifying 76 pit-out laps overshoot the next lap's start by 24.5–1,532 s, and for the 69 whose previous lap has a time, the overshoot equals the time from the previous lap's end to their start within 0.25 s. The old windows therefore ran into the following laps (one lap covered about 29 km and the driver's next garage visit). At Monaco 2024 qualifying 13 pit-out laps overshoot by 1.6–76.8 s, the same way, but there the in-lap usually carries the garage stay instead: 60 of its 72 in-laps have a lap time over 150 s (up to 818 s) that ends exactly at the next lap's start. Such a trace is one lap plus the stay, never more (at most 3,445 m on a 3,278 m track): the stay is the flagged pit-lane run at the window's end, whose distance stops at 3,246–3,298 m and does not grow while the car stands still; in Las Vegas 2026, Monaco 2024 and Bahrain 2024 races and the Belgian 2023 sprint, every lap ends within 1.5 s of the next start. A trace whose lap time is more than 1 s longer than its window says so in `notes`, with the time since the previous lap's end when that accounts for the difference. When `lap_duration` is null, it ends at the next lap's `date_start`, but only when that comes within twice the session's median lap time; with no such next lap (or no `date_start`), the lap is `incomplete`. The bound matters: in Suzuka 2025 qualifying, seven laps without a time were followed by the driver's next lap 9–13 minutes later, after the car sat in the garage, which would have made a "lap" of 12 minutes.
- **Pit and start laps:**
  - `pit_out` comes from `is_pit_out_lap`;
  - `pit_in` marks the lap that ends in the pit lane: the lap before the same driver's pit-out lap, or a driver's last lap that `/pit` names with a row not dated within 1 s of that lap's start. A lap can be both `pit_out` and `pit_in`. A red flag that sends the cars into the pit lane makes a pit-in lap when the next lap is a pit-out lap (Monaco 2024 race: lap 1, whose `/pit` rows carry a lane time of about 2,358 s).
    - *Why:* the lap that ends in the pit lane is the one whose last position samples lie on the pit-lane line (more than 2.5 m off, median over the last 0.5 s of the window). Checked against every lap of Monaco 2024 Q (426) and Suzuka 2025 Q (292), and against every lap near a stop in the Las Vegas 2026, Monaco 2024 and Bahrain 2024 races and the Belgian 2023 sprint: `/pit` `lap_number` labelled 0 of the 72 Monaco qualifying in-laps and 0 of the 82 Suzuka ones, and put `pit_in` on 91 Monaco laps that end on the track. "Next lap is pit-out" labels every in-lap with a next lap and no lap that ends on the track, in all six sessions, and in races it agrees with `/pit` on all 99 stops.
    - *Last laps:* 13 Suzuka qualifying final laps end in the pit lane with nothing in `/laps` or `/pit` saying so, so the label stays off (D5 flags their pit-lane samples in the trace). No `/pit` row names a driver's last lap in the six sessions; the fallback is for a race car that retires into the pits, and it skips a row dated at the lap's start, which marks a lap leaving the pit lane, as in those qualifying sessions.
    - Seven Suzuka pit-in laps before the red flag are `incomplete` (no lap time and no next lap within twice the median lap time).
  - `standing_start` marks lap 1 of a race or sprint.
- **Neutralisations:** `/race_control` messages are classified with `race_control._classify` into periods:
  - safety car until "safety car in this lap";
  - VSC until "VSC ending";
  - red flag until the next restart message, or, failing that, the next track-wide green flag.
  
  A red flag ends an open safety car or VSC, and a safety car ends an open VSC, so a period left open by a red flag (or a VSC turned into a safety car) cannot label the rest of the session. A "safety car in this lap" with no safety car open, after a red-flag restart, closes a safety-car period that began at the restart. A period that never ends runs to the end of the session. A lap gets the label when its window overlaps a period.
- **Deleted laps:** `_classify` already returns `lap_deleted`. The car number and lap come from the message text (`CAR 1 (NOR) … LAP 5`); if the lap isn't in the text, match the deleted time against the driver's lap times. A later "REINSTATED" message for the same lap removes the label.
- **Qualifying phase:** the earliest message carrying each `qualifying_phase` marks that phase's start. A lap belongs to the phase whose window contains its start; laps starting before the first phase belong to it.
- **Order:** drivers by their fastest valid lap (then car number), laps by driver then lap number. A driver without a code is listed under the car number.
- **`fastest` and `personal_best`:** computed over valid laps.

### D7. Driving events on the server, from source samples
Events are detected with the thresholds in the lap-traces spec when a trace is built; this is cheap, and the raw data is already cached. Brake is 1 when the source value is above 0, else 0, because the source sends 0, 100 and sometimes 104. The corner is found by centreline distance, and the uncertainty uses the lap's median car-sample interval.
- The spec's `min_speed` and `throttle_on` define each other; they are resolved per braking zone (from a `brake_on` to the next): `throttle_on` is the first sample with the brake off and throttle of at least 10 % and rising, and `min_speed` the lowest speed before it. The brake-off condition was added because recorded laps show throttle rising while still braking (Monaco 2024: 9 → 16 % at 187 km/h; Las Vegas 2026: 100 → 104 % on the first braking sample).
- `full_throttle` may be the `throttle_on` sample itself when throttle jumps past 98 % within one sample.
- Corners are associated per braking zone, not per event: every event of a zone names the corner nearest its `min_speed` (within 300 m either way), or, without a placeable `min_speed`, the corner within 300 m ahead of its `brake_on`. Looked up one by one, `brake_off`, `throttle_on` and `full_throttle` searched ahead and often named the next corner or none: 16 of 34 events on Las Vegas 2026 race lap 50 (LAW), 27 of 58 on Monaco 2024 qualifying lap 25 (LEC) and 16 of 29 on Suzuka 2025 qualifying lap 16 (VER) change to the zone's corner. When neither the `min_speed` nor the `brake_on` can be placed (the zone starts before the position samples do), the zone names no corner rather than one found from a later event. In a chicane whose two corners are close, such as Monaco's turns 10 and 11, the zone names whichever is nearer the lowest speed.
- *Alternative:* detecting them in the browser, where the 2D Telemetry Lab already derives brake regions. Rejected: the server can test the thresholds with pytest, and phase B will need the same events.

### D7a. Catalogue and trace caching
A finished session's catalogue, and a trace measured on a track with corners, are written next to the session's track under `backend/.cache/track/<year>/<event-slug>/<session code>/lap-traces/` (`catalogue-v<schema>.json`, `<CODE>-<lap>-v<schema>.json`) and read before the session is resolved. Keeping them in the track's folder means clearing a track also clears what was measured on it, and the existing `track` volume covers them. A trace on a cornerless track stays in memory for 10 minutes, like the track; anything of a session that is not final, 60 s. `track.session_track` lets concurrent requests for one track share a single build, because a comparison asks for the track and two to four traces at once.

### D8. Frontend stack and loading
- `three`, `@react-three/fiber` v8 (v9 needs React 19) and `@react-three/drei` v9, at exact versions.
- The section loads through `React.lazy`. `manualChunks` puts `three` and `@react-three/*` in their own chunk. The car model and textures load only inside the section.
- `vite.config.ts` changes to `plugins: [react()]`.
- There is no state library. Playback state lives in refs, and the live panel copies a snapshot into React state at 10 Hz.

### D9. Placing cars between samples: centreline only
The spike showed that positions carry no side-to-side information (see Spike results), so cars sit on the centreline.
- **"No data" gaps:** for time *t*, find the nearest position sample. If it is more than 1.0 s away, the car is hidden and labelled "no data". This only happens inside gaps longer than 2 s; the spike saw none longer than 1.5 s.
- **Pit lane:** when the nearest position sample has `pit_lane` true, the car is hidden and labelled "in pit lane". No pit-lane geometry is drawn.
- **Placement:**
  - interpolate distance *d* linearly between the bracketing position samples;
  - the car sits at `centreline(d)`, with lateral offset 0, at the centreline height plus its ride height;
  - its heading is the tangent at *d*.
- **Overlapping cars:** when two cars are within 6 m of each other along the track, both are drawn semi-transparent, so overlapping laps stay visible. 6 m is about a car length, and close to the along-track precision at speed.
- **Distance mode:** invert each lap's increasing *d(t)* by binary search. That gives each car's time at the slider distance; the gap is `tᵢ(d) − t_ref(d)`.
- **Channels at *t*:** speed, RPM and throttle are interpolated linearly; gear, brake and DRS take the latest value.
- *Alternatives:*
  - Straight lines between x/y samples. Rejected: at speed the samples are about 20 m apart, so cars would cut across bends.
  - A lateral offset from each sample's signed distance to the centreline, clamped to ±width/2, as this plan first proposed. Rejected after the spike: the offset is only noise (a median of 0.04–0.05 m between laps), and showing it would suggest racing lines the data doesn't have.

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
- **Track:** a ribbon mesh 6 m either side of the centreline along its normal, following `z`. Its tarmac texture repeats along `distance_m`. Track points map to three.js as (x, y, z) → (x, z, −y).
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

The precision note says:
- positions are matched by the timing feed to a single reference line, so racing lines and side-by-side positions are not available, and every car is drawn on the centreline;
- along the track, positions are good to about ±0.1 s, which is several metres at speed;
- markers are accurate to about their listed ± metres.

Nothing in the section or its text claims to show racing lines or lateral position.

## Risks / Trade-offs

- [OpenF1 changes its terms or limits, or puts historical data behind a paywall] → Finished sessions stay cached on disk. The provider lives in one module, and errors name OpenF1.
- [The 3 requests per second limit is shared by every visitor] → A lap costs 2 requests and session lists are cached and shared. Four uncached laps cost about 8 requests (about 3 s at one call every 0.4 s), a track not yet built about five more, and bursts queue instead of failing.
- [MultiViewer's API is undocumented and may change or block clients] → Geometry is cached per session. The centreline comes from the session's own laps, so losing MultiViewer only loses corner numbers, kerbs, the trackside camera and the map rotation. A track built without corners stays in memory only, so it picks them up once MultiViewer is back.
- [MultiViewer serves an older outline than the session's layout] → Only its corners are used, projected onto the session's own centreline. Where a layout changed, a corner can sit a few metres off; it is still labelled from public data, not surveyed.
- [Positions carry no side-to-side information (spike finding 1)] → Cars sit on the centreline, the precision note says why, and cars within 6 m of each other are drawn semi-transparent so overlapping laps stay visible.
- [Six lap-start crossings give a noisier start/finish line than the ten used in the spike] → The spread is a few metres either way (about ±0.1 s), within the stated along-track precision. More crossings would cost more `/location` requests.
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
| 2 | `feat/openf1-client` | 1.1, 2.1–2.4 | `docs(openspec): record data spike and switch to centreline-only placement`, `feat(openf1): add rate-limited client` |
| 3 | `feat/track-geometry` | 3.1–3.5 | `feat(track): build centreline from session laps` |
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

The cache folders can be deleted at any time and rebuild on demand. Compose gets one named volume each for `backend/.cache/openf1` and `backend/.cache/track` (which also holds the stored lap catalogues and traces), next to the existing `fastf1-cache` volume. Remounting the whole `.cache` folder instead would hide the FastF1 data already stored in that volume.

## Open Questions

- Which free car model passes the licence and structure checks. Task 7.4 picks it and records it here; the specs don't depend on the choice.
- Exact kerb lengths and camera distances. These are tuned visually during implementation.
- Side-by-side battles in phase B. Because every car sits on the one reference line, two cars racing side by side will be drawn on top of each other in the full race replay (`add-3d-track-replay`). Phase B must decide how to handle that, for example transparency as in this change, a small sideways spread that is labelled as decoration, or labels only. This change does not decide it.
