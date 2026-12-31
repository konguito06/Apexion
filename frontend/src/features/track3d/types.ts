// Response shapes of the 3D Track endpoints, matching the backend's response models (TrackResponse,
// LapCatalogueResponse and LapTraceResponse in backend/app/main.py). Distances and coordinates are metres in the F1
// timing feed's frame, z up. Where the models declare a plain `str` or `int` (width_source, elevation_source,
// corners_source, the corner side, the coordinate system, lap labels, qualifying_phase, brake and event type),
// the types here keep the narrower set of values the backend sends.

export type Provenance = { provider: string; data_source: string };

export type CentrelinePoint = { x: number; y: number; z: number; distance_m: number; /** 1/m, positive in left-hand bends */ curvature: number };

export type Corner = { number: number; letter: string; x: number; y: number; z: number; distance_m: number; angle_deg: number; side: 'left' | 'right' };

export type StartFinish = { x: number; y: number; z: number; heading_deg: number };

/** A lap the track geometry was built from. */
export type TrackSourceLap = { driver_number: number; lap_number: number; lap_time_s: number };

/** `GET /api/sessions/{year}/{event}/track?session=` */
export type TrackGeometry = Provenance & {
  year: number;
  event: string;
  session: string;
  /** Null when neither OpenF1 nor MultiViewer names the circuit. */
  circuit_name: string | null;
  coordinate_system: { units: 'm'; up: 'z'; note: string };
  /** Closed, in the direction of travel, first point on the start/finish line at distance 0, at most 2 m apart. */
  centreline: CentrelinePoint[];
  length_m: number;
  width_m: number;
  width_source: 'nominal';
  corners: Corner[];
  start_finish: StartFinish;
  rotation_deg: number;
  elevation_source: 'position_data' | 'none';
  corners_source: 'multiviewer' | 'none';
  source_laps: TrackSourceLap[];
};

export type LapLabel = 'fastest' | 'personal_best' | 'pit_out' | 'pit_in' | 'standing_start' | 'safety_car' | 'vsc' | 'red_flag' | 'deleted' | 'incomplete';

export type CatalogueDriver = { number: number; code: string; name: string | null; team: string | null; /** `#rrggbb`, or null when the source has none */ team_color: string | null };

export type SectorTimes = [number | null, number | null, number | null];

export type CatalogueLap = { driver: string; lap: number; lap_time_s: number | null; sector_times_s: SectorTimes; qualifying_phase: 1 | 2 | 3 | null; labels: LapLabel[] };

export type LapRef = { driver: string; lap: number };

/** `GET /api/sessions/{year}/{event}/lap-traces?session=` */
export type LapCatalogue = Provenance & { year: number; event: string; session: string; drivers: CatalogueDriver[]; laps: CatalogueLap[]; fastest: LapRef | null };

export type PositionSample = { t_s: number; x: number; y: number; /** null when the source has no height */ z: number | null; distance_m: number; pit_lane: boolean };

export type CarSample = { t_s: number; speed_kph: number | null; gear: number | null; throttle_pct: number | null; brake: 0 | 1 | null; rpm: number | null; drs: number | null };

export type Channel = { name: string; unit: string; available: boolean };

export type DrivingEventType = 'brake_on' | 'brake_off' | 'min_speed' | 'throttle_on' | 'full_throttle';

export type DrivingEvent = { type: DrivingEventType; t_s: number; distance_m: number; x: number; y: number; z: number | null; speed_kph: number | null; gear: number | null; corner: number | null; /** null when the speed or the car sample interval is missing */ uncertainty_m: number | null };

/** `GET /api/sessions/{year}/{event}/lap-traces/{driver}/{lap}?session=` */
export type LapTrace = Provenance & {
  year: number;
  event: string;
  session: string;
  driver: string;
  lap: number;
  lap_time_s: number | null;
  sector_times_s: SectorTimes;
  labels: LapLabel[];
  /** Source samples from 2 s before the lap start to 2 s after its end; never resampled. */
  position: PositionSample[];
  car: CarSample[];
  channels: Channel[];
  events: DrivingEvent[];
  /** Each rule's name mapped to a plain-language description. */
  detection_rules: Record<string, string>;
  /** Median intervals between position samples and between car samples. */
  sample_interval_s: { position: number | null; car: number | null };
  notes: string[];
};

/** What the section hands the 3D scene for each selected lap. `trace` is null while it loads or when it failed. */
export type SceneCar = { key: string; ref: LapRef; label: string; color: string; trace: LapTrace | null };
