/// <reference types="node" />
/**
 * B4.6, the B3.3 hand-off: markCrankContext's TEMP_INVALID crank refusals and
 * detectSpike's TEMP_INVALID spikes shared one id namespace
 * (`${device}:TEMP_INVALID:${from_s}`). A spike logged in the crank's own
 * second was the same row: the second writer rewrote the first's detector and
 * params, and retracting one (the owner withdrawing the spike) withdrew the
 * other - markCrankContext's next write landed on the retracted row, and
 * nothing un-retracts.
 *
 * Now a writer outside the dq runner (DQ_SCOPED_WRITERS) appends its detector
 * name to the id. Neither rule changes what it detects. Synthetic: these are
 * rule checks, not accuracy evidence.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import {
  DQ_SCOPED_WRITERS, annotationId, annotationProblem, expectedAnnotationId, isScopedWriterRow, type DqAnnotation,
} from '../src/domain/dataQuality';
import { mergeCandidates } from '../src/lib/dq';
import { TEMP_IMPLAUSIBLE_DETECTOR, tempImplausibleAnnotation } from '../src/lib/tempHealth';
import type { DqCandidate } from '../src/lib/dq/types';

type Repo = typeof import('../src/db');
const fresh = (): Repo => {
  let DB!: Repo;
  jest.isolateModules(() => { DB = require('../src/db'); });
  return DB;
};

const DEV = '441d644f733a';
const E = 1_792_300_000;   // the crank's second, and the spike's
const NOW = E + 3600;

const crankRow = (): DqAnnotation => tempImplausibleAnnotation(DEV, { seq: 7, epochS: E, tempC: 45 }, 25, 10, NOW);
const spikeRow = (over: Partial<DqAnnotation> = {}): DqAnnotation => ({
  id: annotationId(DEV, 'TEMP_INVALID', E), device_id: DEV, kind: 'TEMP_INVALID', from_s: E, to_s: E,
  source: 'detector', detector: 'detectSpike', detector_version: 1, params: { temp_c: 45, prev_c: 25, next_c: 25 },
  note: null, retracted_at: null, created_at: NOW, updated_at: NOW, ...over,
});
const spikeCand = (over: Partial<DqCandidate> = {}): DqCandidate => ({
  kind: 'TEMP_INVALID', from_s: E, to_s: E, detector: 'detectSpike', detector_version: 1,
  params: { temp_c: 45, prev_c: 25, next_c: 25 }, ...over,
});

describe('the scoped id rule', () => {
  test('markCrankContext is the one scoped writer, and its rows carry its name', () => {
    expect(DQ_SCOPED_WRITERS).toEqual([TEMP_IMPLAUSIBLE_DETECTOR]);
    const c = crankRow();
    expect(c.id).toBe(`${DEV}:TEMP_INVALID:${E}:markCrankContext`);
    expect(annotationProblem(c)).toBeNull();
    expect(isScopedWriterRow(c)).toBe(true);
    // The two judgements of one second are two ids.
    expect(c.id).not.toBe(spikeRow().id);
  });

  test('a scoped writer must use its namespace, and nobody else may', () => {
    // markCrankContext under the plain id (the B3.3 row): refused at the door.
    expect(annotationProblem({ ...crankRow(), id: annotationId(DEV, 'TEMP_INVALID', E) })).toMatch(/id must be .*:markCrankContext$/);
    // A runner detector, an owner or an analysis row with a suffix: refused.
    expect(annotationProblem(spikeRow({ id: `${spikeRow().id}:detectSpike` }))).toMatch(/id must be/);
    expect(annotationProblem(spikeRow({ id: `${spikeRow().id}:markCrankContext` }))).toMatch(/id must be/);
    expect(annotationProblem(spikeRow({ source: 'owner', detector: 'markCrankContext', id: `${spikeRow().id}:markCrankContext` })))
      .toMatch(/id must be/);
    expect(expectedAnnotationId({ ...spikeRow(), source: 'owner', detector: 'markCrankContext' })).toBe(spikeRow().id);
  });
});

describe('the repository keeps both rows, and a retraction of one leaves the other', () => {
  test('crank refusal then a spike in the same second: two rows, neither rewritten', async () => {
    const DB = fresh();
    expect(await DB.upsertAnnotation(crankRow())).toBe(true);
    expect(await DB.upsertAnnotation(spikeRow())).toBe(true);
    const rows = await DB.listAnnotations(DEV, { includeRetracted: true });
    expect(rows.map((a) => [a.id, a.detector]).sort()).toEqual([
      [spikeRow().id, 'detectSpike'], [crankRow().id, 'markCrankContext'],
    ].sort());
    expect(rows.find((a) => a.detector === 'markCrankContext')!.params)
      .toEqual({ seq: 7, temp_c: 45, log_median_c: 25, rows: 10, rule: 'temp-implausible' });
  });

  test('the owner retracts the spike: the crank refusal stays live', async () => {
    const DB = fresh();
    await DB.upsertAnnotation(spikeRow());
    expect(await DB.retractAnnotation(spikeRow().id, NOW + 10)).toBe(true);
    // markCrankContext's write after the retraction is a new live row, not the retracted one.
    expect(await DB.upsertAnnotation(crankRow())).toBe(true);
    const live = await DB.listAnnotations(DEV);
    expect(live.map((a) => a.id)).toEqual([crankRow().id]);
    expect((await DB.listAnnotations(DEV, { includeRetracted: true })).find((a) => a.id === spikeRow().id)!.retracted_at).toBe(NOW + 10);
  });

  test('a pulled scoped row is accepted; a suffix on any other writer is skipped', async () => {
    const DB = fresh();
    await DB.insertPulledAnnotations([
      crankRow(),
      { ...spikeRow(), id: `${spikeRow().id}:detectSpike` },
      { ...crankRow(), id: annotationId(DEV, 'TEMP_INVALID', E) },
    ]);
    expect((await DB.listAnnotations(DEV, { includeRetracted: true })).map((a) => a.id)).toEqual([crankRow().id]);
  });
});

describe('the runner never merges into a scoped row', () => {
  test('a spike candidate in the crank second is written as its own row; the crank row is untouched', () => {
    const out = mergeCandidates(DEV, [spikeCand()], [crankRow()], NOW + 60);
    expect(out.map((a) => [a.id, a.detector, a.from_s, a.to_s])).toEqual([[spikeRow().id, 'detectSpike', E, E]]);
  });

  test('a snapping candidate does not adopt a scoped row (it would widen it under the runner id)', () => {
    const out = mergeCandidates(DEV, [spikeCand({ from_s: E + 2, to_s: E + 2, snapS: 5 })], [crankRow()], NOW + 60);
    expect(out.map((a) => [a.id, a.from_s, a.to_s])).toEqual([[annotationId(DEV, 'TEMP_INVALID', E + 2), E + 2, E + 2]]);
  });

  test('an extendable candidate is not hosted by a scoped row', () => {
    const out = mergeCandidates(DEV, [spikeCand({ from_s: E + 10, to_s: null, extendable: true })], [crankRow()], NOW + 60);
    expect(out.map((a) => [a.id, a.from_s, a.to_s])).toEqual([[annotationId(DEV, 'TEMP_INVALID', E + 10), E + 10, null]]);
  });
});
