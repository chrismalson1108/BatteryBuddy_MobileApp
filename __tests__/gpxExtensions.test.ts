/// <reference types="node" />
/**
 * W2-077: the GPX track carries each fix's speed and accuracy.
 *
 * ⚠️ GPX 1.1 HAS NO ELEMENT FOR EITHER, SO THEY WERE DROPPED. The CSV kept
 * them, but the GPX is the file that opens in every mapping tool - and a
 * track whose fixes carry no accuracy cannot say which points are the phone
 * guessing. accuracy_m must NOT go in <hdop>: that is a unitless dilution of
 * precision, not a radius in metres. GPX's own escape hatch is <extensions>
 * with a namespace of the writer's, which is what this checks: the file is
 * well-formed, the prefix is declared, and the values are the fix's.
 */
import { buildExport, type ExportInput } from '../src/domain/exportBuilder';
import { DEFAULT_SELECTION } from '../src/domain/exportSelection';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const sax = require('sax');

const input = (): ExportInput => ({
  generatedAt: new Date('2026-10-01T12:00:00Z'), appVersion: 'test',
  vehicles: [{ id: 'v1', name: 'Mum & Dad\'s <Civic>', make: null, model: null, year: null, vin: null, plate: null, archived_at: null }],
  batteries: [], cranks: {}, waveforms: {}, ocv: {}, rollups: {}, estimator: {}, alerts: [],
  devices: [{ device_id: 'dev1', vehicle_id: 'v1', firmware: '0.28.0', transport: 'ble' }],
  samples: { dev1: [] },
  locations: { dev1: [
    { epoch_s: 1_790_000_000, lat: 40.1, lng: -80.2, accuracy_m: 4.7, speed_mps: 13.25, altitude_m: 301 },
    { epoch_s: 1_790_000_005, lat: 40.1001, lng: -80.2001, accuracy_m: null, speed_mps: null, altitude_m: null },
  ] },
} as unknown as ExportInput);

function gpx(): string {
  const es = buildExport({ ...DEFAULT_SELECTION, kinds: ['locations'] }, input());
  const e = es.find((x) => x.name.endsWith('.gpx'))!;
  return new TextDecoder().decode(e.data);
}

/** Strict, namespace-aware parse; returns every trkpt's extension values. */
function parse(xml: string): { ns: Record<string, string>; pts: Record<string, string>[] } {
  const p = sax.parser(true, { xmlns: true });
  const pts: Record<string, string>[] = [];
  let ns: Record<string, string> = {};
  let cur: Record<string, string> | null = null;
  let field: string | null = null;
  p.onerror = (e: Error) => { throw e; };
  p.onopentag = (n: any) => {
    if (n.local === 'gpx') ns = { ...n.ns };
    if (n.local === 'trkpt') cur = {};
    else if (cur && n.uri !== 'http://www.topografix.com/GPX/1/1') field = `${n.uri}#${n.local}`;
  };
  p.ontext = (t: string) => { if (cur && field) cur[field] = (cur[field] ?? '') + t; };
  p.onclosetag = (name: string) => {
    if (name === 'trkpt' && cur) { pts.push(cur); cur = null; }
    field = null;
  };
  p.write(xml).close();
  return { ns, pts };
}

test('well-formed, namespace-declared, and each fix carries its own speed and accuracy', () => {
  const xml = gpx();
  const { ns, pts } = parse(xml);           // throws on malformed XML or an unbound prefix
  const uri = Object.entries(ns).find(([k]) => k !== '')?.[1];
  expect(uri).toBeTruthy();
  expect(pts).toHaveLength(2);
  expect(pts[0][`${uri}#speed_mps`]).toBe('13.25');
  expect(pts[0][`${uri}#accuracy_m`]).toBe('4.7');
  // A fix with neither has no extension values at all - blank, never 0.
  expect(Object.keys(pts[1])).toEqual([]);
  // And accuracy is still not smuggled into hdop.
  expect(xml).not.toMatch(/<hdop>/);
});
