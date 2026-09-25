/**
 * What an export contains, decided as data rather than by a button.
 *
 * Chris: "we should be able to select which data we're downloading, which
 * normalized values we're downloading, which images we're downloading. What
 * cranking test from what car."
 *
 * ⚠️ THE SELECTION IS A PLAIN OBJECT AND THE BUILDER IS PURE, so the file set
 * and every cell in it can be asserted without a filesystem, a share sheet or
 * a device. The old export was one function that read the database and handed
 * the OS a file; nothing about its CONTENT was checkable, which is why it
 * silently exported the demo fleet and skipped a real car for months.
 */

export type ExportKind =
  | 'vehicles' | 'batteries' | 'cranks' | 'waveforms'
  | 'ocv' | 'samples' | 'rollups' | 'alerts' | 'graphs' | 'estimator' | 'locations';

export const EXPORT_KINDS: { kind: ExportKind; label: string; hint: string }[] = [
  { kind: 'vehicles',  label: 'Vehicles',        hint: 'Name, make, model, VIN' },
  { kind: 'batteries', label: 'Batteries',       hint: 'Rating, chemistry, install date, baseline' },
  { kind: 'cranks',    label: 'Crank events',    hint: 'One row per start — raw and derived' },
  { kind: 'waveforms', label: 'Crank waveforms', hint: 'Full resolution, one file per start. Large.' },
  { kind: 'ocv',       label: 'Resting voltage', hint: 'Every settled open-circuit reading' },
  { kind: 'samples',   label: 'Slow log',        hint: 'Voltage, current, temperature over time' },
  { kind: 'rollups',   label: 'Hourly rollups',  hint: 'Min/mean/max per hour' },
  { kind: 'alerts',    label: 'Alerts',          hint: 'What was raised, when, and whether it cleared' },
  { kind: 'estimator', label: 'Raw estimator state', hint: 'Amp-seconds in/out, learned gains, the rested voltage behind each anchor' },
  { kind: 'locations', label: 'Drive routes',     hint: 'Where the vehicle went, with the current at each point. CSV and GPX.' },
  { kind: 'graphs',    label: 'Graphs (SVG)',    hint: 'Labelled charts — each crank with its values on it, plus resting voltage over time. Opens in a browser.' },
];

export interface ExportSelection {
  /** Empty means every vehicle, including archived ones. */
  vehicleIds: string[];
  kinds: ExportKind[];
  /** Epoch seconds, inclusive. null means unbounded. */
  from: number | null;
  to: number | null;
  /**
   * Specific crank sequence numbers, or null for all in range.
   *
   * ⚠️ SCOPED PER DEVICE BY THE CALLER. `seq` is only unique within a device,
   * so a bare list would silently pull crank 7 from every monitor when the
   * user picked one.
   */
  crankSeqs: number[] | null;
}

export const DEFAULT_SELECTION: ExportSelection = {
  vehicleIds: [],
  // Everything except the two that dominate the size. A first-time export
  // should be complete and quick; waveforms and graphs are opt-in because one
  // crank is 8192 points and a year of them is hundreds of megabytes.
  //
  // !! `locations` IS DELIBERATELY OFF BY DEFAULT, and not for size. An export
  // is a file that gets emailed to a professor, attached to a report, or
  // dropped in a shared folder; every other kind here describes a battery,
  // while this one describes where a person drove. Including it silently would
  // put that in the archive without the act of choosing it.
  kinds: ['vehicles', 'batteries', 'cranks', 'ocv', 'samples', 'rollups', 'alerts', 'estimator'],
  from: null,
  to: null,
  crankSeqs: null,
};

export function has(sel: ExportSelection, k: ExportKind): boolean {
  return sel.kinds.includes(k);
}

export function toggle(sel: ExportSelection, k: ExportKind): ExportSelection {
  return {
    ...sel,
    kinds: has(sel, k) ? sel.kinds.filter((x) => x !== k) : [...sel.kinds, k],
  };
}

/** Is a timestamp inside the selected window? null timestamps always pass. */
export function inRange(sel: ExportSelection, epochS: number | null | undefined): boolean {
  // ⚠️ AN UNDATED ROW IS INCLUDED, NOT DROPPED. A crank captured before the
  // device had a time sync has epochS null, and those are the EARLIEST
  // measurements on any install — exactly the ones a date filter would quietly
  // throw away while appearing to work.
  if (epochS == null || epochS === 0) return true;
  if (sel.from != null && epochS < sel.from) return false;
  if (sel.to != null && epochS > sel.to) return false;
  return true;
}

export function wantsVehicle(sel: ExportSelection, vehicleId: string | null): boolean {
  if (!sel.vehicleIds.length) return true;
  return vehicleId != null && sel.vehicleIds.includes(vehicleId);
}
