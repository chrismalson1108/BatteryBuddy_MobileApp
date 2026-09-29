/**
 * The charge percentage must survive a phone that has never connected.
 *
 * ⚠️ HEALTH SURVIVED AND CHARGE DID NOT, AND THE ASYMMETRY WAS INVISIBLE.
 * Cranks sync, so state of health appears on any phone signed into the account.
 * soc_state does NOT sync - deliberately, because it is the live integrator and
 * sharing it would let whichever phone synced last overwrite the other's
 * estimate mid-drive. So the fleet card read the one thing that never arrives,
 * and showed "not measured" for ever on a second phone, after a reinstall, or
 * simply on a board this handset had never connected to - while a real,
 * device-measured OCV sat in ocv_readings, synced, unread.
 *
 * Chris, 2026-09-29: "why am I not seeing state of charge and the charge
 * percentage and the health percentage in the mobile app?"
 */
import {
  MAX_OCV_SEED_AGE_S,
  socStateFromOcv,
  socQuality,
} from '../src/domain/estimation';

const FLOODED = 0;

describe('a synced OCV is enough to show a charge percentage', () => {
  test('a rested OCV seeds an anchored state', () => {
    const s = socStateFromOcv(12.63, FLOODED, 32.6, 3900);
    expect(s.anchored).toBe(true);
    expect(s.soc).toBeGreaterThan(0.8);
    expect(socQuality(s).label).not.toBe('not measured');
  });

  test("Luke's actual reading renders a percentage, not a dash", () => {
    // ocv_readings, device 441d644f733a, 2026-09-29 06:33 CT: 12.6295 V,
    // 32.6 C, rested 3900 s. This row has existed the whole time.
    const s = socStateFromOcv(12.6295, FLOODED, 32.6, 3900);
    expect(Math.round(s.soc * 100)).toBeGreaterThanOrEqual(90);
    expect(s.anchored).toBe(true);
  });
});

describe('but a stale anchor is refused rather than aged into a guess', () => {
  test('the bound mirrors the firmware', () => {
    // SocStore.h's kMaxRestoreAgeS is 12 * 3600. The two must not drift: the
    // board refusing to restore a state the app is happily displaying is the
    // kind of disagreement nobody notices until the numbers differ.
    expect(MAX_OCV_SEED_AGE_S).toBe(12 * 3600);
  });

  test('an unanchored state reads as "not measured", never as a number', () => {
    const s = { soc: 0.5, confidence: 0.2, restedSeconds: 0,
                secondsSinceAnchor: 0, driftAh: 0, anchored: false };
    expect(socQuality(s).label).toBe('not measured');
  });
});

describe('the anchored bit is persisted, not inferred from confidence', () => {
  test('the column exists in the migrations', () => {
    // ⚠️ loadSocState HAS ALWAYS READ THIS COLUMN AND IT NEVER EXISTED, so it
    // fell back to `confidence > 0.25`. stepSoc decays confidence toward 0.1 as
    // a car sits, so a genuinely anchored estimate came back unanchored after a
    // day - and the percentage vanished on app restart.
    const { MIGRATIONS } = require('../src/db/schema');
    const sql = MIGRATIONS.join('\n');
    expect(sql).toMatch(/ALTER TABLE soc_state ADD COLUMN anchored/i);
  });

  test('saveSocState writes it', () => {
    const fs = require('fs');
    const path = require('path');
    const src = fs.readFileSync(path.join(__dirname, '..', 'src/db/index.ts'), 'utf8');
    const fn = src.slice(src.indexOf('export async function saveSocState'));
    const body = fn.slice(0, fn.indexOf('\n}'));
    expect(body).toMatch(/anchored/);
    expect(body).toMatch(/s\.anchored \? 1 : 0/);
  });

  test('the decayed-confidence fallback is kept for rows that predate it', () => {
    const fs = require('fs');
    const path = require('path');
    const src = fs.readFileSync(path.join(__dirname, '..', 'src/db/index.ts'), 'utf8');
    // An existing row cannot be known either way, so it still infers - and only
    // it does. Defaulting those to 0 would erase a real anchor; to 1 would
    // restore the old hardcoded 0.5/0.2 seed as though it had been measured.
    expect(src).toMatch(/r\.anchored != null/);
  });
});

describe('the fleet list is the surface that was missing this', () => {
  test('it seeds from ocv_readings when it holds no local state', () => {
    const fs = require('fs');
    const path = require('path');
    const src = fs.readFileSync(path.join(__dirname, '..', 'src/state/store.ts'), 'utf8');
    const fleet = src.slice(src.indexOf('socState = await DB.loadSocState'));
    const block = fleet.slice(0, 2000);
    expect(block).toMatch(/if \(!socState\)/);
    expect(block).toMatch(/DB\.listOcv/);
    expect(block).toMatch(/MAX_OCV_SEED_AGE_S/);
    expect(block).toMatch(/socStateFromOcv/);
  });
});

describe('the log\'s soc field agrees with the firmware that now writes it', () => {
  // ⚠️ THE UNITS ARE THOUSANDTHS OF A FRACTION, NOT PERCENT. The app decodes
  // `soc / 1000` into a 0..1 fraction (codec.ts), and the firmware writes
  // `g_soc.soc() * 10` where soc() is a PERCENTAGE - so 100% travels as 1000
  // and arrives as 1.0. Store.cpp wrote 0xFFFF unconditionally until firmware
  // 0.25.0, so this pairing had never once been exercised on real data; a
  // factor-of-ten slip here would put a plausible, wrong charge on the screen,
  // which is the exact failure this project's honesty rule exists to prevent.
  const { decodeLogSamples, encodeLogSamples } = require('../src/device/codec');

  test('a full battery round-trips as 100%, not 0.1% or 1000%', () => {
    const [back] = decodeLogSamples(encodeLogSamples([
      { epochS: 1790000000, volts: 12.8, amps: 0, tempC: 25, soc: 1.0 },
    ]));
    expect(back.soc).toBeCloseTo(1.0, 3);
    expect(Math.round(back.soc * 100)).toBe(100);
  });

  test('the sentinel still means "not computed", never zero percent', () => {
    const [back] = decodeLogSamples(encodeLogSamples([
      { epochS: 1790000000, volts: 12.8, amps: 0, tempC: 25, soc: null },
    ]));
    expect(back.soc).toBeNull();
    expect(back.soc).not.toBe(0);
  });

  test('the firmware\'s own arithmetic lands where the app expects', () => {
    // firmware: (uint16_t)lroundf(clamp(socPct, 0, 100) * 10.0f)
    const fw = (socPct: number) => Math.round(Math.max(0, Math.min(100, socPct)) * 10);
    for (const pct of [0, 12.5, 50, 95.5, 100]) {
      const [back] = decodeLogSamples(encodeLogSamples([
        { epochS: 1790000000, volts: 12.8, amps: 0, tempC: 25, soc: fw(pct) / 1000 },
      ]));
      expect(back.soc! * 100).toBeCloseTo(pct, 1);
    }
  });
});
