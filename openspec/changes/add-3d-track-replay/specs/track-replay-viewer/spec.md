## Purpose

The Track Replay workspace section: a 3D view of the selected session's circuit where every car moves through the session, with playback, camera, driver HUD, braking and throttle markers, and two-driver corner comparison.

## ADDED Requirements

### Requirement: Track Replay section
The workspace navigation SHALL include a "Track Replay" section that uses the globally selected season, event and session. Its 3D code and assets SHALL load only when the section is first opened, so other sections don't download them.

#### Scenario: Open the section
- **WHEN** a user with a selected session opens Track Replay
- **THEN** the replay for that session is requested and the 3D view starts loading

#### Scenario: Other sections unaffected
- **WHEN** a user opens only the Overview
- **THEN** no 3D library or car model is downloaded

### Requirement: Preparation and error states
While the replay is queued or preparing, the section SHALL show that state with progress when known, and SHALL poll according to `Retry-After`. On failure it SHALL show a message specific to the error `code`: for `upstream_auth_required`, explain that an F1 TV Access account must be configured on the server. When WebGL is unavailable, the section SHALL say so and keep the rest of the workspace usable.

#### Scenario: First open of a race
- **WHEN** the API answers 202 `preparing` with progress 0.4
- **THEN** the section shows "Preparing replay" with 40 % and polls again after the advised delay

#### Scenario: Account required
- **WHEN** preparation fails with `code` `upstream_auth_required`
- **THEN** the section explains that the server needs an F1 TV Access account for this session

#### Scenario: No WebGL
- **WHEN** the browser cannot create a WebGL context
- **THEN** the section shows a WebGL-unavailable message instead of a blank canvas

### Requirement: Circuit rendering
The viewer SHALL render the track surface from the track geometry, including its elevation, nominal width, start/finish line and corner numbers placed by `angle_deg`. The initial camera SHALL frame the whole circuit using `rotation_deg`. When `corners` is empty, corner numbers SHALL be omitted.

#### Scenario: Initial view
- **WHEN** the replay becomes ready
- **THEN** the whole circuit is visible, oriented like the official track map, with corner numbers

### Requirement: Cars on track
Every driver in the manifest SHALL be rendered as a car in the team colour with a label showing the driver code. Cars SHALL move smoothly at display frame rate between 4 Hz samples, oriented along the direction of travel, and stay on the track surface without visibly cutting corners. Cars in `no-data` state SHALL be hidden or shown as stale rather than extrapolated. Retired cars SHALL be removed from the track. When the car model cannot load, a simple coloured marker SHALL be used instead.

#### Scenario: Full grid at the start
- **WHEN** playback is at lights out of a 2026 race
- **THEN** 22 team-coloured cars with labels are on the grid

#### Scenario: Data gap
- **WHEN** a car's samples are `no-data` for four seconds
- **THEN** the car is not drawn at an invented position during that time

### Requirement: Playback controls
The viewer SHALL provide play/pause, playback speeds of 0.25×, 0.5×, 1×, 2×, 4×, 8× and 16×, a timeline over `t_start_s`–`t_end_s` that can be dragged to seek, shaded neutralisation periods on the timeline, and "jump to lap" based on the leader's lap starts. Chunks SHALL be fetched ahead of the playback position so that 1× playback does not stall on a typical broadband connection. Keyboard shortcuts SHALL be space (play/pause), left/right arrows (seek 5 s) and `[`/`]` (slower/faster).

#### Scenario: Seek to a safety car
- **WHEN** a user drags the timeline into a shaded safety-car period
- **THEN** cars are shown at their positions at that time within one second of the drag ending

#### Scenario: Jump to lap
- **WHEN** a user chooses lap 40
- **THEN** playback moves to the session time at which the leader started lap 40

### Requirement: Camera modes
The viewer SHALL offer overview (free orbit), top-down, follow (chase camera behind the selected car) and onboard (approximate driver's eye of the selected car). Follow and onboard SHALL be available only while a driver is selected. When the user prefers reduced motion, camera changes SHALL be instant and the camera SHALL NOT move unless the user asks.

#### Scenario: Follow a driver
- **WHEN** a user selects a driver and chooses follow
- **THEN** the camera stays behind that car as it moves

### Requirement: Driver HUD
Selecting a car (by clicking it or picking the driver) SHALL show a HUD with:
- speed (km/h), gear, RPM, a throttle bar (%) and a brake on/off indicator
- current lap and running position (derived from lap and distance)
- tyre compound and tyre age from the manifest's laps

The HUD SHALL update at least 10 times per second during playback. Channels with `available` false SHALL be shown as "not published by the source" rather than as zero.

#### Scenario: Select a car
- **WHEN** a user clicks a car during playback
- **THEN** the HUD shows that driver's live speed, gear, RPM, throttle, brake, lap, position and tyre

#### Scenario: 2026 DRS
- **WHEN** a 2026 session is replayed
- **THEN** the HUD shows DRS as not published instead of a value

### Requirement: Braking and throttle markers
For the selected driver and a chosen lap, the viewer SHALL draw markers on the track at that lap's driving events (`brake_on`, `throttle_on`, `full_throttle`, `min_speed`) in distinct colours, plus a line along the racing line coloured by speed. Hovering or focusing a marker SHALL show its speed, gear, corner and `uncertainty_m`. A visible note SHALL state that markers are accurate to about the listed uncertainty because the source data is about 4 Hz and brake is on/off only.

#### Scenario: Show a lap's braking points
- **WHEN** a user selects VER, lap 12, and enables markers
- **THEN** brake-on, minimum-speed and throttle points for that lap appear on the track with their details on hover

### Requirement: Corner comparison
The viewer SHALL let the user pick two drivers, a lap for each and a corner, and SHALL show both drivers' markers for that corner in their team colours together with a table of:
- the braking point (distance before the corner)
- speed at brake-on
- minimum speed
- throttle-on point
- speed at full throttle
- the difference between the two drivers

When either lap lacks an event for that corner, the table SHALL show it as unavailable.

#### Scenario: Compare two drivers at turn 1
- **WHEN** a user compares NOR lap 12 and VER lap 12 at turn 1
- **THEN** the table lists both braking points and minimum speeds and their difference, and both marker sets are shown on track

### Requirement: Performance and visibility
With 22 cars on a reference desktop (integrated GPU, 1080p), the viewer SHALL sustain at least 50 frames per second during 1× playback. It SHALL reduce rendering cost (pixel ratio, model detail) automatically when the frame rate drops, and SHALL stop rendering and playback while the browser tab is hidden or the section is closed.

#### Scenario: Background tab
- **WHEN** the user switches to another browser tab
- **THEN** rendering and playback pause, and resume when the tab returns

### Requirement: Accessibility of controls
All playback, camera, driver and marker controls SHALL be operable by keyboard and have accessible names. The selected driver's live values SHALL be available as text, not only as graphics.

#### Scenario: Keyboard only
- **WHEN** a keyboard-only user tabs through the replay controls
- **THEN** every control can be reached, its name is announced, and it can be operated

### Requirement: Attribution and data honesty
The About / Methodology section SHALL credit the replay's data providers and the 3D car model's author and licence. The replay view SHALL show its `data_source` and the manifest `notes`, and SHALL describe the replay as a reconstruction from public timing data, not broadcast footage or official telemetry.

#### Scenario: Provenance visible
- **WHEN** a replay is shown
- **THEN** its provider, the reconstruction notice and the data notes are visible in the section
