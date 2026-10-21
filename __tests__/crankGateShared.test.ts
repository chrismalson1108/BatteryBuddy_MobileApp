/**
 * The crank gate's shared vector (plan B4.7 SOH-1): every crank record both boards stored, the verdict the
 * firmware's 0.34.0 CrankGate.h gives it, and the app's admission on the same record.
 *
 * __tests__/fixtures/shared/crankGateVectors.json is built by scripts/backtest/emit-firmware-vectors.mjs from
 * B1.1's two fixtures; the firmware's test/crankgate_shared_vectors.cpp runs the identical canonical rows
 * through the real gate() and declares the same sha256, and scripts/check_shared_vectors.py --app compares
 * them. It is the "#79 vector" plan B2.4 held back so that no vector ever asserted the sign-blind bug.
 *
 * IN-SAMPLE REGRESSION PINS on two boards' records, not accuracy evidence.
 */
import * as fs from 'fs';
import * as path from 'path';
import { CFlag, type CrankEvent } from '../src/device/contract';
import { isAdmissibleCrankRecord } from '../src/domain/crankAdmission';
import { canonicalSha, canonicalText, FILES, FORMATS } from '../test-support/backtest/sharedCanon';
import { readManifest } from '../test-support/backtest/load';
import { crankGate } from '../test-support/synth/vehicle';

type Rec = { device: string; seq: number; iAtVminMa: number; vRestUv: number; vMinUv: number; verdict: string; flags: number };
const DOC = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'shared', FILES[FORMATS.crankGate]), 'utf8')) as {
  format: string; sha256: string; source: { fixtures: Record<string, string> }; records: Rec[];
};

/** The record as the app holds it, from the canonical integers. */
const asCrank = (r: Rec): CrankEvent => ({
  seq: r.seq, iAtVmin: r.iAtVminMa / 1000, iPeak: r.iAtVminMa / 1000, vRest: r.vRestUv / 1e6, vMin: r.vMinUv / 1e6, flags: r.flags,
} as unknown as CrankEvent);

describe('crankGateVectors.json', () => {
  it('verifies: its sha256 is its canonical rows, and both fixtures are the ones in the manifest', () => {
    expect(DOC.format).toBe(FORMATS.crankGate);
    expect(canonicalSha(DOC)).toBe(DOC.sha256);
    const manifest = readManifest().files;
    for (const [file, sha] of Object.entries(DOC.source.fixtures)) {
      expect([file, manifest.find((f) => f.file === file)?.sha256]).toEqual([file, sha]);
    }
    expect(canonicalText(DOC).split('\n')[1]).toBe('G,733a,1,-873800,12693978,8458000,none');
  });

  it('holds every stored record: 733a #1-95 and 7402 #1-10', () => {
    expect(DOC.records.length).toBe(105);
    expect(DOC.records.filter((r) => r.device === '733a').map((r) => r.seq)).toEqual(Array.from({ length: 95 }, (_, i) => i + 1));
    expect(DOC.records.filter((r) => r.device === '7402').map((r) => r.seq)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
  });

  it('the 0.34.0 gate refuses exactly #79-84 as current into the battery and keeps every real start', () => {
    const cnd = DOC.records.filter((r) => r.verdict === 'charge-not-draw').map((r) => `${r.device}#${r.seq}`);
    expect(cnd).toEqual(['733a#79', '733a#80', '733a#81', '733a#82', '733a#83', '733a#84']);
    expect(DOC.records.filter((r) => r.verdict === 'none').length).toBe(92);   // 89 on 733a + 7402 #4, #9, #10
    expect(DOC.records.filter((r) => r.device === '7402' && r.verdict === 'none').map((r) => r.seq)).toEqual([4, 9, 10]);
    // Every refusal names a current that is either INTO the battery or too small to be a starter's.
    for (const r of DOC.records.filter((x) => x.verdict !== 'none')) {
      expect([r.seq, r.verdict === 'charge-not-draw' ? r.iAtVminMa >= 50000 : Math.abs(r.iAtVminMa) < 50000 || r.vRestUv > 13e6])
        .toEqual([r.seq, true]);
    }
  });

  it('the app keeps exactly the records the firmware keeps (isAdmissibleCrankRecord), on all 105', () => {
    const disagree = DOC.records.filter((r) => isAdmissibleCrankRecord(asCrank(r)) !== (r.verdict === 'none'));
    expect(disagree.map((r) => `${r.device}#${r.seq}`)).toEqual([]);
    // None of them is a pre-sign-fix record, so the app's one stricter departure plays no part here.
    expect(DOC.records.filter((r) => (r.flags & CFlag.PRE_SIGN_FIX) !== 0)).toEqual([]);
  });

  it('the synthetic generator\'s firmware mirror (vehicle.ts crankGate) gives the same verdict word on all 105', () => {
    const word = (w: ReturnType<typeof crankGate>) => (w == null ? 'none' : w === 'vmin-below-firmware-gate' ? 'impossible-vmin' : w);
    const disagree = DOC.records.filter((r) => word(crankGate(r.iAtVminMa / 1000, r.vRestUv / 1e6, r.vMinUv / 1e6)) !== r.verdict);
    expect(disagree.map((r) => `${r.device}#${r.seq}`)).toEqual([]);
  });
});
