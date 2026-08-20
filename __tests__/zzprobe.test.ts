import { Chemistry, type CrankEvent, type Telemetry } from '../src/device/contract';
import { computeSoh, expectedNewResistance, resistanceAt25C, initialSocState, stepSoc, socQuality, R_TEMP_BETA_K } from '../src/domain/estimation';
import { evaluateAlerts } from '../src/domain/alerts';

const RATED = 600, CHEM = Chemistry.Flooded;

function crank(seq: number, rTrue25: number, tempC: number, extra: Partial<CrankEvent> = {}): CrankEvent {
  const rMeas = rTrue25 * Math.exp(R_TEMP_BETA_K * (1 / (tempC + 273.15) - 1 / 298.15));
  const iPeak = -250;
  return { seq, uptimeMs: 0, epochS: 1700000000 + seq * 86400, vRest: 12.6,
    vMin: 12.6 + iPeak * rMeas, iPeak, durationMs: 600, rInt: rMeas, ccaEst: 0,
    tempC, sampleCount: 0, flags: 0x04, ...extra };
}

it('PROBE A: raw-ambient baseline vs 25C numerator', () => {
  const rNew25 = expectedNewResistance(RATED, CHEM);
  // commissioned at -20C: store.ts:241 stores c.rInt RAW
  const coldBaselineRaw = crank(1, rNew25, -20).rInt;
  for (const trueSoh of [1, 0.67, 0.5, 0.41, 0.33, 0.27]) {
    const r = rNew25 / trueSoh;
    const res = computeSoh({ cranks: Array.from({length:10},(_,i)=>crank(i+1, r, 20)), ratedCca: RATED, chemistry: CHEM, baselineResistance: coldBaselineRaw });
    console.log(`  cold-baseline: true ${(trueSoh*100).toFixed(0)}% -> reported ${(res.soh*100).toFixed(0)}% band=${res.band} conf=${res.confidence.toFixed(2)}`);
  }
  // hot commissioning: brand new battery
  const hotBaselineRaw = crank(1, rNew25, 40).rInt;
  const res = computeSoh({ cranks: Array.from({length:10},(_,i)=>crank(i+1, rNew25, 20)), ratedCca: RATED, chemistry: CHEM, baselineResistance: hotBaselineRaw });
  console.log(`  hot-baseline NEW battery -> ${(res.soh*100).toFixed(0)}% band=${res.band} conf=${res.confidence.toFixed(2)} months=${res.monthsRemaining}`);
  const al = evaluateAlerts({ vehicleName:'X', telemetry:null, socState:null, soh:res, recentCranks:[], installedAt:null, lastSeenAt:null });
  console.log('  alerts:', al.map(a=>`${a.kind}/${a.severity}`), al[0]?.body);
});

it('PROBE B: self-referential baseline on an already-degraded battery', () => {
  const rNew25 = expectedNewResistance(RATED, CHEM);
  const rAtFit = rNew25 / 0.7;            // fitted to a battery already at 70%
  const baselineRaw = crank(1, rAtFit, 25).rInt;  // same temp, so units agree
  for (const trueSoh of [0.7, 0.5, 0.35]) {
    const res = computeSoh({ cranks: Array.from({length:10},(_,i)=>crank(i+1, rNew25/trueSoh, 25)), ratedCca: RATED, chemistry: CHEM, baselineResistance: baselineRaw });
    console.log(`  true ${(trueSoh*100).toFixed(0)}% -> reported ${(res.soh*100).toFixed(0)}% band=${res.band} basis=${res.basis} conf=${res.confidence.toFixed(2)}`);
  }
  const noBase = computeSoh({ cranks: Array.from({length:10},(_,i)=>crank(i+1, rNew25/0.5, 25)), ratedCca: RATED, chemistry: CHEM, baselineResistance: null });
  console.log(`  no baseline, true 50% -> ${(noBase.soh*100).toFixed(0)}% basis=${noBase.basis} conf=${noBase.confidence.toFixed(2)}`);
});

it('PROBE C: phantom mid-crank re-trigger records', () => {
  const rNew25 = expectedNewResistance(RATED, CHEM);
  const dying = Array.from({length:4},(_,i)=>crank(i+1, rNew25/0.45, 5));
  const phantom: CrankEvent[] = Array.from({length:6},(_,i)=>({
    seq: 100+i, uptimeMs:0, epochS: 1700900000+i, vRest: 9.62, vMin: 9.42, iPeak: -260,
    durationMs: 4000, rInt: 0.2/260, ccaEst: 0, tempC: 5, sampleCount: 0, flags: 0x04|0x08|0x10,
  }));
  const res = computeSoh({ cranks: [...phantom, ...dying], ratedCca: RATED, chemistry: CHEM, baselineResistance: null });
  console.log(`  no-start morning -> ${(res.soh*100).toFixed(0)}% band=${res.band} cca=${res.estimatedCca} conf=${res.confidence.toFixed(2)}`);
  const honest = computeSoh({ cranks: dying, ratedCca: RATED, chemistry: CHEM, baselineResistance: null });
  console.log(`  without phantoms -> ${(honest.soh*100).toFixed(0)}% band=${honest.band} cca=${honest.estimatedCca}`);
});

it('PROBE D: parasitic drain gate', () => {
  const tele = (amps: number): Telemetry => ({ volts: 12.5, amps, tempC: 20, soc: null, netAh: 0, flags: 0x02, uptimeMs: 0 } as any);
  for (const ma of [120, 400, 600, 5000]) {
    let s = initialSocState(0.8, 0.6);
    for (let i=0;i<500;i++) s = stepSoc(s, { volts:12.5, amps:-ma/1000, tempC:20, dtSeconds:60, chemistry:CHEM, capacityAh:60 });
    const al = evaluateAlerts({ vehicleName:'X', telemetry: tele(-ma/1000), socState: s, soh:null, recentCranks:[], installedAt:null, lastSeenAt:null });
    console.log(`  ${ma} mA -> restedSeconds=${s.restedSeconds} alerts=${JSON.stringify(al.map(a=>a.kind))}`);
  }
});

it('PROBE E: stuck current offset', () => {
  let s = initialSocState(0.35, 0.6);
  for (let i=0;i<200;i++) s = stepSoc(s, { volts:12.2, amps:50, tempC:20, dtSeconds:60, chemistry:CHEM, capacityAh:60 });
  console.log('  after 200 min of stuck +50A:', JSON.stringify(s), socQuality(s));
  const tele: any = { volts:12.2, amps:50, tempC:20, soc:null, netAh:0, flags:0x00, uptimeMs:0 };
  console.log('  alerts:', evaluateAlerts({ vehicleName:'X', telemetry:tele, socState:s, soh:null, recentCranks:[], installedAt:null, lastSeenAt:null }).map(a=>a.kind));
});

it('PROBE F: persisted restedSeconds resurrects a stale rest', () => {
  const persisted = { soc: 0.62, confidence: 0.72, restedSeconds: 6*3600, secondsSinceAnchor: 18*3600, driftAh: 2 };
  const next = stepSoc(persisted, { volts: 13.1, amps: -0.05, tempC: 20, dtSeconds: 60, chemistry: CHEM, capacityAh: 60 });
  console.log('  after one 60s sample:', JSON.stringify(next), socQuality(next));
});

it('PROBE G: confidence floor for large dt', () => {
  const s = stepSoc({ soc:0.5, confidence:0.8, restedSeconds:0, secondsSinceAnchor:200000, driftAh:200 }, { volts:12.4, amps:-1, tempC:20, dtSeconds:10000, chemistry:CHEM, capacityAh:60 });
  console.log('  dt=10000s ->', JSON.stringify(s));
});

it('PROBE H: zero baseline basis mislabel', () => {
  const rNew25 = expectedNewResistance(RATED, CHEM);
  const res = computeSoh({ cranks: Array.from({length:10},(_,i)=>crank(i+1, rNew25, 25)), ratedCca: RATED, chemistry: CHEM, baselineResistance: 0 });
  console.log(`  baseline=0 -> soh=${res.soh} band=${res.band} basis=${res.basis}`);
});
