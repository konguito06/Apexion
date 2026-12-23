## Purpose

The 3D Track workspace section. Its first mode, Compare laps, shows 2–4 laps of one session as realistic cars driving together on a reconstructed 3D circuit, with playback, a time-or-distance slider, spectator cameras, a live panel and braking and throttle markers.

## ADDED Requirements

### Requirement: 3D Track section
The workspace navigation SHALL include a "3D Track" section that uses the globally selected season, event and session. Its 3D code, car model and textures SHALL load only when the section is first opened.

#### Scenario: Open the section
- **WHEN** a user with a supported session selected opens 3D Track
- **THEN** the track geometry and lap catalogue for that session are requested and the 3D view starts loading

#### Scenario: Other sections unaffected
- **WHEN** a user opens only the Overview
- **THEN** no 3D library, car model or texture is downloaded

### Requirement: Supported selections
When the selected season is before 2023, the section SHALL say that 3D Track covers 2023 onwards. When a practice session is selected, it SHALL say that practice sessions are not supported yet. In both cases no 3D data SHALL be requested, and the rest of the workspace SHALL keep working.

#### Scenario: Older season
- **WHEN** the 2021 season is selected and the user opens 3D Track
- **THEN** the section says 3D Track covers 2023 onwards and requests no 3D data

#### Scenario: Practice session
- **WHEN** a practice session is selected
- **THEN** the section says practice sessions are not supported yet

### Requirement: Lap selection
The user SHALL be able to choose 2 to 4 laps of the selected session, each by driver and lap number:
- Each lap option SHALL show its lap time and its labels (fastest, personal best, pit out/in, standing start, safety car, VSC, red flag, deleted).
- Incomplete laps SHALL NOT be selectable.
- By default, the section SHALL select the session's two fastest valid laps from different drivers.
- Each car SHALL use its driver's team colour. Cars that would share a colour (team-mates, or the same driver twice) SHALL get distinct colours.
- Every car SHALL carry a label with the driver code and lap number.

#### Scenario: Default selection
- **WHEN** a qualifying session's laps have loaded
- **THEN** the two fastest valid laps from different drivers are selected

#### Scenario: Team-mates
- **WHEN** the user selects laps from two drivers of the same team
- **THEN** the two cars have different colours and labels

### Requirement: Playback and slider
The viewer SHALL provide play/pause, playback speeds of 0.25×, 0.5×, 1×, 2× and 4×, and a slider with two modes the user can switch between:
- **Time** (the default): the slider covers 0 to the longest selected lap time. Every car is placed where it was that many seconds after its own lap start, so the gaps between cars are visible.
- **Distance**: the slider covers the track length. Every car is placed at that distance along its lap, and playback advances at the pace of the first selected lap.

Further behaviour:
- Switching modes SHALL keep the first selected car where it is.
- In time mode, a car that has finished its lap SHALL wait at the line showing its lap time.
- Keyboard shortcuts SHALL be space (play/pause), left/right arrows (1 s in time mode, 50 m in distance mode), `[`/`]` (slower/faster) and Home/End.

#### Scenario: Time mode shows the gap
- **WHEN** two laps differ by 0.2 s at turn 1 and the slider is in time mode
- **THEN** the slower car is shown behind the faster one at that moment

#### Scenario: Distance mode aligns the cars
- **WHEN** the user switches to distance mode and moves the slider to 1,850 m
- **THEN** all cars are at 1,850 m along the lap, and the live panel shows each car's values there

#### Scenario: Finished car
- **WHEN** in time mode one car has completed its lap and the others have not
- **THEN** that car waits at the line showing its lap time

### Requirement: Car motion without invented data
Cars SHALL move smoothly at display frame rate between source samples, following the track's curve instead of cutting across bends, and pointing in the direction of travel.
- Each car SHALL be placed on the track centreline at its interpolated distance along the lap, with no sideways offset, and its heading SHALL follow the centreline's tangent there. The source has no side-to-side position, so none SHALL be shown.
- A car SHALL be hidden and labelled "no data" only when its nearest position sample is more than 1.0 s away, which happens only inside gaps longer than 2 s. It SHALL NOT be placed at an invented position.
- When a car's nearest position sample has `pit_lane` true, the car SHALL be hidden and labelled "in pit lane". The viewer SHALL NOT draw pit-lane geometry.
- Wheels SHALL spin at a rate derived from the measured speed.
- Front wheels SHALL turn according to the curvature of the track at the car's position. The viewer SHALL describe this steering as decoration, not measured data.

#### Scenario: Through a hairpin
- **WHEN** a car drives through a hairpin between two position samples
- **THEN** it follows the bend on the track centreline rather than cutting across it

#### Scenario: Data gap
- **WHEN** a car's position samples have a 3-second gap
- **THEN** during the part of the gap more than 1.0 s from any sample, the car is hidden and labelled "no data"

#### Scenario: Short gap
- **WHEN** a car's position samples have a 1.5-second gap
- **THEN** the car stays visible throughout, interpolated along the centreline

#### Scenario: Pit lane
- **WHEN** a pit-in lap reaches samples flagged `pit_lane`
- **THEN** the car is hidden and labelled "in pit lane"

### Requirement: Overlapping cars
When two cars are within 6 m of each other along the track, the viewer SHALL draw both semi-transparent, so overlapping laps stay visible. Cars further apart SHALL be drawn opaque.

#### Scenario: Two laps at the same spot
- **WHEN** two cars are 3 m apart along the track
- **THEN** both are drawn semi-transparent and both remain visible

#### Scenario: Cars apart
- **WHEN** two cars are 20 m apart along the track
- **THEN** both are drawn opaque

### Requirement: Realistic car
Each lap SHALL be drawn with the same realistic, unbranded modern F1-style car model, for every season. Its body SHALL be painted in the lap's colour, with no team or sponsor logos. While the model loads, or if it fails to load, a simple stand-in car in the same colour SHALL be shown.

#### Scenario: Two teams
- **WHEN** a McLaren lap and a Ferrari lap are compared
- **THEN** both cars use the same model, painted in their team colours, with no logos

#### Scenario: Model unavailable
- **WHEN** the car model cannot be loaded
- **THEN** stand-in cars in the same colours are shown and playback works

### Requirement: Circuit environment
The viewer SHALL draw:
- a tarmac track surface from the track geometry, with its nominal width and elevation;
- the start/finish line;
- corner numbers;
- grass around the track, a sky, and sun shadows cast by the cars;
- red-and-white kerbs on the inside of each corner.

Kerbs SHALL be described as decoration placed from corner positions, not measured. Corner numbers and kerbs SHALL be omitted when the track has no corners. The viewer SHALL NOT draw grandstands, buildings or other scenery. The initial camera SHALL frame the whole circuit, oriented by `rotation_deg`.

#### Scenario: Initial view
- **WHEN** the track and laps have loaded
- **THEN** the whole circuit is visible with tarmac, grass, sky, kerbs and corner numbers, oriented like the usual track map

#### Scenario: No corners
- **WHEN** the track geometry has no corners
- **THEN** the track is drawn without corner numbers or kerbs

### Requirement: Spectator cameras
The viewer SHALL offer three cameras:
- **Orbit** (the default): the user turns and zooms freely.
- **Trackside**: the user chooses a corner. The camera stands outside the track near it, at spectator height, and turns to follow the chosen car.
- **Chase**: the camera follows behind the chosen car.

Trackside SHALL be available only when the track has corners. The chosen car defaults to the first selected lap. When the user prefers reduced motion, changes between cameras SHALL be instant.

#### Scenario: Watch from a corner
- **WHEN** the user picks the trackside camera at turn 1 during playback
- **THEN** the camera stands beside turn 1 and turns to follow the chosen car as it passes

#### Scenario: Chase a car
- **WHEN** the user picks the chase camera
- **THEN** the camera stays behind the chosen car as it moves

### Requirement: Live panel
For each car, the viewer SHALL show:
- driver, lap number and lap time so far;
- speed, gear, RPM, throttle percentage and brake on/off;
- DRS state;
- the gap to the first car at the same distance.

Values SHALL update at least 10 times per second during playback and SHALL be available as text. A channel with `available` false SHALL be shown as "not published by the source", never as zero or closed.

#### Scenario: Playback values
- **WHEN** two cars are playing
- **THEN** each car's speed, gear, RPM, throttle, brake, lap time so far and gap are shown and change at least 10 times per second

#### Scenario: 2026 DRS
- **WHEN** a 2026 session is shown
- **THEN** DRS is shown as "not published by the source"

### Requirement: Driving-event markers
The viewer SHALL draw markers on the track for each car's `brake_on`, `brake_off`, `min_speed`, `throttle_on` and `full_throttle` events, in the car's colour with a different shape per type.
- The user SHALL be able to show and hide the markers.
- Hovering or focusing a marker SHALL show its type, speed, gear, corner and uncertainty in metres.
- A visible note SHALL state that markers are accurate to about the listed metres, because positions arrive about four times per second and brake is on/off only.
- The user SHALL be able to show a line along the track coloured by a chosen car's measured speed. It SHALL follow the centreline and SHALL NOT be described as a racing line.

#### Scenario: Two drivers at turn 1
- **WHEN** the user shows markers for two laps
- **THEN** both cars' braking, slowest-point and throttle markers at turn 1 appear in their colours

#### Scenario: Marker details
- **WHEN** the user focuses a `brake_on` marker
- **THEN** its speed, gear, corner and "± N m" are shown

### Requirement: Telemetry Lab handoff
Telemetry Lab SHALL offer a "View in 3D" action. It opens 3D Track with Telemetry Lab's selected lap already chosen, plus the second lap when comparing. The action SHALL be disabled, with an explanation, when the season is before 2023 or a practice session is selected.

#### Scenario: From a comparison
- **WHEN** the user compares VER lap 12 with NOR lap 12 in Telemetry Lab and chooses "View in 3D"
- **THEN** 3D Track opens with those two laps selected

#### Scenario: Older season
- **WHEN** the 2021 season is selected
- **THEN** "View in 3D" is disabled and explains that 3D Track covers 2023 onwards

### Requirement: Loading and error states
- While data loads, the section SHALL show what it is loading.
- A 422, 404 or 503 response SHALL be shown using its `detail`, with a way to retry a 503.
- When one selected lap fails to load, the other laps SHALL still be shown, and the failed lap SHALL show its error.
- When the browser cannot create a WebGL context, the section SHALL say so instead of showing a blank canvas, and the rest of the workspace SHALL stay usable.

#### Scenario: OpenF1 outage
- **WHEN** the lap catalogue request fails with 503
- **THEN** the section shows the `detail` naming OpenF1 and a retry button

#### Scenario: No WebGL
- **WHEN** the browser cannot create a WebGL context
- **THEN** the section shows a WebGL-unavailable message

### Requirement: Performance on computers and phones
With 4 cars on a reference laptop (integrated GPU, 1080p), the viewer SHALL sustain at least 50 frames per second during 1× playback. It SHALL reduce rendering cost automatically when the frame rate drops. It SHALL stop rendering and playback while the browser tab is hidden or the section is closed. On a phone-sized screen, the section SHALL remain usable with reduced effects: no shadows and stand-in cars.

#### Scenario: Background tab
- **WHEN** the user switches to another browser tab
- **THEN** rendering and playback pause, and resume when the tab returns

#### Scenario: Phone
- **WHEN** the section is opened on a phone-sized screen
- **THEN** the laps can be selected and played, without shadows and with stand-in cars

### Requirement: Accessibility of controls
All lap, playback, slider, camera and marker controls SHALL be operable by keyboard and SHALL have accessible names. The live values SHALL be available as text, not only as graphics.

#### Scenario: Keyboard only
- **WHEN** a keyboard-only user tabs through the 3D Track controls
- **THEN** every control can be reached, its name is announced, and it can be operated

### Requirement: Attribution and data honesty
The section SHALL show:
- the response's `data_source`;
- a notice that the view is rebuilt from public timing data, not video or official telemetry;
- the precision note: positions are matched by the timing feed to a single reference line, so racing lines and side-by-side positions are not available and every car is drawn on the centreline; along the track, positions are good to about ±0.1 s, which is several metres at speed;
- the list of decorative elements: front-wheel steering, kerbs, track width and the grass and sky.

The section and its text SHALL NOT claim to show racing lines or a car's position across the track.

The About / Methodology section SHALL credit OpenF1, MultiViewer, the car model's author and licence, and the texture sources.

#### Scenario: Provenance visible
- **WHEN** laps are shown in 3D Track
- **THEN** the provider, the rebuilt-from-timing-data notice, the precision note and the decorative elements are visible in the section

#### Scenario: Precision note
- **WHEN** a user reads the precision note
- **THEN** it says positions follow a single reference line, so racing lines and side-by-side positions are not shown, and that positions along the track are good to about ±0.1 s
