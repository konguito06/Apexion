import { driverColors } from '../../teams';
import { formatTime } from '../../time';
import type { CatalogueLap, LapCatalogue, LapLabel, LapRef } from './types';

export const MIN_LAPS = 2;
export const MAX_LAPS = 4;

/** Colours for a second car of the same team (or the same driver twice); chosen to stay clear of the team palette. */
export const CAR_FALLBACK_COLORS = ['#f5f5f5', '#b48cff', '#ff5fa2', '#ffd400'];

export const LAP_LABEL_TEXT: Record<LapLabel, string> = {
  fastest: 'Fastest',
  personal_best: 'Personal best',
  pit_out: 'Pit out',
  pit_in: 'Pit in',
  standing_start: 'Standing start',
  safety_car: 'Safety car',
  vsc: 'VSC',
  red_flag: 'Red flag',
  deleted: 'Deleted',
  incomplete: 'Incomplete',
};

const invalid: LapLabel[] = ['deleted', 'incomplete', 'pit_in', 'pit_out'];

export const sameLap = (a: LapRef, b: LapRef) => a.driver === b.driver && a.lap === b.lap;
export const lapKey = (ref: LapRef) => `${ref.driver}|${ref.lap}`;

/** An incomplete lap has no end time, so it can't be traced or chosen. */
export const isSelectable = (lap: CatalogueLap) => !lap.labels.includes('incomplete');

/** As the lap-traces spec defines it: a lap time, and not deleted, incomplete, pit-in or pit-out. */
export const isValid = (lap: CatalogueLap) => lap.lap_time_s !== null && !lap.labels.some(label => invalid.includes(label));

const byTime = (a: CatalogueLap, b: CatalogueLap) => (a.lap_time_s ?? Infinity) - (b.lap_time_s ?? Infinity) || a.lap - b.lap;

export const findLap = (catalogue: LapCatalogue, ref: LapRef) => catalogue.laps.find(lap => sameLap(lap, ref));

/** "VER · L18": the label each car carries. */
export const carLabel = (ref: LapRef) => `${ref.driver} · L${ref.lap}`;

/** Option text for a lap: number, time, qualifying phase and labels. */
export function lapOptionText(lap: CatalogueLap): string {
  const parts = [`Lap ${lap.lap}`, formatTime(lap.lap_time_s, 3, 'No time')];
  if (lap.qualifying_phase) parts.push(`Q${lap.qualifying_phase}`);
  parts.push(...lap.labels.map(label => LAP_LABEL_TEXT[label]));
  return parts.join(' · ');
}

/** Pick the lap to show for `driver`: the fastest valid lap not already chosen, else any complete lap not already chosen. */
export function lapForDriver(catalogue: LapCatalogue, driver: string, taken: LapRef[]): LapRef | undefined {
  const own = catalogue.laps.filter(lap => lap.driver === driver && isSelectable(lap) && !taken.some(ref => sameLap(ref, lap)));
  const pick = own.filter(isValid).sort(byTime)[0] ?? own.sort(byTime)[0];
  return pick && { driver: pick.driver, lap: pick.lap };
}

/** The lap a new car gets: the fastest valid lap of a driver not yet shown, else the fastest unchosen lap. */
export function nextLap(catalogue: LapCatalogue, taken: LapRef[]): LapRef | undefined {
  const open = catalogue.laps.filter(lap => isSelectable(lap) && !taken.some(ref => sameLap(ref, lap)));
  const shown = new Set(taken.map(ref => ref.driver));
  const pick = open.filter(lap => isValid(lap) && !shown.has(lap.driver)).sort(byTime)[0]
    ?? open.filter(isValid).sort(byTime)[0]
    ?? open.sort(byTime)[0];
  return pick && { driver: pick.driver, lap: pick.lap };
}

/** The session's two fastest valid laps from different drivers, falling back to other complete laps when there aren't two such drivers. */
export function defaultSelection(catalogue: LapCatalogue): LapRef[] {
  const selection: LapRef[] = [];
  while (selection.length < MIN_LAPS) {
    const next = nextLap(catalogue, selection);
    if (!next) break;
    selection.push(next);
  }
  return selection;
}

/** One colour per car: the team colour, with distinct colours for team-mates or the same driver twice. */
export function carColors(catalogue: LapCatalogue, selection: LapRef[]): string[] {
  const slots = selection.map((_, index) => String(index));
  const driver = (index: number) => catalogue.drivers.find(row => row.code === selection[index].driver);
  const teamOf = Object.fromEntries(slots.map((slot, index) => [slot, driver(index)?.team]));
  const preferred = Object.fromEntries(slots.map((slot, index) => [slot, driver(index)?.team_color]));
  const colors = driverColors(slots, teamOf, CAR_FALLBACK_COLORS, preferred);
  return slots.map(slot => colors[slot]);
}
