#!/usr/bin/env node
/**
 * Render the backtest report (plan B1.2): <dir>/results.jsonl -> <dir>/report.json + <dir>/report.html.
 *
 *   node scripts/backtest/render-report.mjs --dir backtest-report [--manifest <MANIFEST.json>]
 *
 * It first rewrites results.jsonl in ONE canonical order (sorted by type, id, then the line itself):
 * jest appends from parallel workers, so the raw order varies run to run; the canonical file does not,
 * and two runs on the same code and fixtures give byte-identical results.jsonl, report.json and
 * report.html (run.json carries the run's own facts - sha, dirty paths, jest's exit - separately).
 *
 * Sections: summary per algorithm; metric tables, each row labelled "regression pin (in-sample)" or
 * "evidence (LOO / time-ordered / cross-board)" (or "synthetic, model-conditional"); qualifier outcomes
 * on the real data; the exclusions table; synthetic results; "What only new data can confirm"; the
 * fixture manifest.
 *
 * Exit codes: 0 rendered; 2 refused (a metric id registered twice across the suite, or an unreadable
 * line). It reads and writes only inside --dir. It never touches __tests__/backtest/baseline.json.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function arg(name, dflt) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : dflt;
}

/**
 * Plan section 9, "What only new data can confirm" (docs/PLAN_ACCURACY_2026-10-20.md). Recorded
 * 'needs-new-data' items are listed after these.
 */
export const NEEDS_NEW_DATA = [
  'The cold: the board has never been below about 15 °C. The OCV tempco on battery-case temperature, the settling bound and the 12 h / 24 h ladder below 15 °C, the CDR temperature curve below 21 °C, the current-offset slope below 19.8 °C, capacity and charge efficiency in the cold, and whether the 3-hour stuck rule false-trips in a cold garage are unvalidated, and capped at Rough there.',
  'Other batteries: both batteries are flooded 640 CCA / 50 Ah. AGM, EFB and Gel tables and relaxation, 35 Ah and 100 Ah batteries, other CCA classes and rating standards (EN, DIN), the 0.42 derate for any chemistry, and R x CCA across sizes are untested on real data. The synthetic suite shows scaling and honest refusal; it cannot show the physics is right for them.',
  'Other vehicles: one wake schedule (+0.5 / +5 / +7 / +9.5 h). The 6-hour projection on another car, smart-alternator and start-stop charging, and large-starter capture beyond the 1,200 A rail are untested.',
  'Absolute calibration (P3-P7): the voltage gain, the shunt value and current-path gain, the current zero and its tempco, and the board\'s own supply current are unknown.',
  'After the zero: how far below V(12 h) a settled value sits and how much of the 12-36 h fall is drain (P11); whether any counter beats the running-mean baseline (20 or more post-zero truths); the post-zero residual terms.',
  'The battery\'s real temperature: the lag estimate has no ground truth until the case probe (P8).',
  'Wear: no wear slope can be resolved before about 66-83 clean days with a working temperature sensor (mid to late December at the earliest).',
];

export function canonicalLines(text) {
  const lines = text.split('\n').filter((l) => l.trim());
  const keyed = lines.map((l, i) => {
    let o;
    try { o = JSON.parse(l); } catch { throw Object.assign(new Error(`results.jsonl line ${i + 1} is not JSON`), { code: 2 }); }
    return { l, k: `${o.type ?? ''}\u0000${o.id ?? ''}\u0000${l}` };
  });
  keyed.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0));
  return keyed.map((x) => x.l);
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function fmt(v) {
  if (v == null || typeof v !== 'number' || !Number.isFinite(v)) return '—';
  if (Number.isInteger(v)) return String(v);
  const a = Math.abs(v);
  return a >= 100 ? v.toFixed(1) : a >= 1 ? v.toFixed(3) : v.toPrecision(3);
}

export function buildReport(records, manifest, run) {
  const metrics = records.filter((r) => r.type === 'metric');
  const seen = new Map();
  const duplicates = [];
  for (const m of metrics) {
    if (seen.has(m.id)) duplicates.push(m.id);
    seen.set(m.id, m);
  }
  const algorithms = [...new Set(metrics.map((m) => m.algorithm))].sort();
  const summary = algorithms.map((a) => {
    const ms = metrics.filter((m) => m.algorithm === a);
    return {
      algorithm: a,
      metrics: ms.length,
      regressionPins: ms.filter((m) => m.inSample).length,
      evidence: ms.filter((m) => !m.inSample && m.evidence !== 'synthetic').length,
      synthetic: ms.filter((m) => m.evidence === 'synthetic').length,
      insufficient: ms.filter((m) => m.status === 'insufficient').length,
      notApplicable: ms.filter((m) => m.status === 'n/a').length,
      thresholdsFailed: ms.filter((m) => m.pass === false).map((m) => m.id),
      refusalsBroken: ms.filter((m) => m.role === 'refusal' && m.held === false).map((m) => m.id),
    };
  });
  const last = (type) => records.filter((r) => r.type === type);
  const exclusions = last('exclusions');
  return {
    format: 'bb-backtest-report/1',
    run: run ?? null,
    duplicates,
    summary,
    metrics: algorithms.map((a) => ({ algorithm: a, rows: metrics.filter((m) => m.algorithm === a) })),
    qualifiers: last('qualifier'),
    exclusions: exclusions.length ? exclusions[exclusions.length - 1] : null,
    synthetic: [...last('synthetic'), ...metrics.filter((m) => m.evidence === 'synthetic')],
    needsNewData: { plan: NEEDS_NEW_DATA, recorded: last('needs-new-data') },
    notes: last('note'),
    manifest: manifest ? manifest.files.map((f) => ({
      file: f.file, device: f.device, period: f.period, source: f.source, pulled_at: f.pulled_at,
      sha256: f.sha256, gz_bytes: f.gz_bytes, row_counts: f.row_counts, clock_unreliable: f.clock_unreliable,
    })) : [],
  };
}

const CSS = `
:root{--bg:#fff;--fg:#1b1d21;--muted:#5d6470;--line:#d9dde3;--pin:#eef1f5;--ev:#e6f4ea;--syn:#fdf3e1;--bad:#b3261e}
@media (prefers-color-scheme:dark){:root{--bg:#15171a;--fg:#e6e8eb;--muted:#9aa1ab;--line:#2c3036;--pin:#1f2328;--ev:#173222;--syn:#3a2d14;--bad:#f2b8b5}}
body{background:var(--bg);color:var(--fg);font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;margin:0;padding:16px;max-width:1200px}
h1{font-size:20px}h2{font-size:17px;margin-top:28px;border-bottom:1px solid var(--line);padding-bottom:4px}h3{font-size:15px}
table{border-collapse:collapse;width:100%;margin:8px 0 16px;font-variant-numeric:tabular-nums}
th,td{border:1px solid var(--line);padding:4px 6px;text-align:left;vertical-align:top}
th{background:var(--pin)}.muted{color:var(--muted)}.bad{color:var(--bad);font-weight:600}
td.pin{background:var(--pin)}td.ev{background:var(--ev)}td.syn{background:var(--syn)}
.wrap{overflow-x:auto}code{font-size:12px}
`;

function table(head, rows) {
  return `<div class="wrap"><table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${
    rows.map((r) => `<tr>${r.join('')}</tr>`).join('')}</tbody></table></div>`;
}
const td = (v, cls) => `<td${cls ? ` class="${cls}"` : ''}>${v}</td>`;

export function renderHtml(rep) {
  const parts = [];
  parts.push('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">');
  parts.push(`<title>Backtest report</title><style>${CSS}</style></head><body>`);
  parts.push('<h1>BatteryBuddy backtest report</h1>');
  const r = rep.run;
  parts.push(`<p class="muted">${r ? `Commit <code>${esc(r.sha)}</code>${r.dirtyPaths && r.dirtyPaths.length ? ` with ${r.dirtyPaths.length} uncommitted path(s)` : ''}; jest exit ${esc(r.jestExit)}${r.baselineMode ? '; baseline mode (absent entry points recorded as n/a)' : ''}.` : 'No run.json: rendered from results.jsonl alone.'} Only rows labelled evidence may be quoted as accuracy; a regression pin guards against drift and claims nothing.</p>`);
  if (rep.duplicates.length) parts.push(`<p class="bad">Metric ids registered more than once: ${rep.duplicates.map(esc).join(', ')}</p>`);

  parts.push('<h2>Summary per algorithm</h2>');
  parts.push(rep.summary.length ? table(
    ['Algorithm', 'Metrics', 'Regression pins (in-sample)', 'Evidence', 'Synthetic', 'Insufficient (n < 3)', 'n/a', 'Thresholds failed', 'Refusal pins broken'],
    rep.summary.map((s) => [td(esc(s.algorithm)), td(s.metrics), td(s.regressionPins), td(s.evidence), td(s.synthetic), td(s.insufficient), td(s.notApplicable),
      td(s.thresholdsFailed.length ? `<span class="bad">${s.thresholdsFailed.map(esc).join(', ')}</span>` : '0'),
      td(s.refusalsBroken.length ? `<span class="bad">${s.refusalsBroken.map(esc).join(', ')}</span>` : '0')]),
  ) : '<p class="muted">No metrics recorded in this run.</p>');

  parts.push('<h2>Metrics</h2>');
  for (const g of rep.metrics) {
    parts.push(`<h3>${esc(g.algorithm)}</h3>`);
    parts.push(table(['Id', 'Label', 'Value', '95 % interval', 'Unit', 'n', 'Status', 'Threshold', 'Note'],
      g.rows.map((m) => {
        const cls = m.inSample ? 'pin' : m.evidence === 'synthetic' ? 'syn' : 'ev';
        const thr = m.threshold ? `${esc(m.threshold.op)} ${fmt(m.threshold.value)}${m.pass === false ? ' <span class="bad">failed</span>' : m.pass ? ' met' : ''}` : '';
        const status = m.status === 'n/a' ? `n/a: ${esc(m.reason ?? '')}` : m.role === 'refusal' ? `${esc(m.status)}; refusal ${m.held ? 'held' : '<span class="bad">broken</span>'}` : esc(m.status);
        return [td(`<code>${esc(m.id)}</code>`), td(esc(m.label), cls), td(fmt(m.value)), td(m.ci ? `${fmt(m.ci.lo)} to ${fmt(m.ci.hi)}` : '—'),
          td(esc(m.unit)), td(m.n), td(status), td(thr), td(esc(m.note ?? ''))];
      })));
  }

  parts.push('<h2>Qualifier outcomes on the real data</h2>');
  if (rep.qualifiers.length) {
    const outcomes = [...new Set(rep.qualifiers.flatMap((q) => Object.keys(q.counts ?? {})))].sort();
    parts.push(table(['Id', 'Algorithm', 'Figure', 'Fixture', ...outcomes, 'Note'],
      rep.qualifiers.map((q) => [td(`<code>${esc(q.id)}</code>`), td(esc(q.algorithm)), td(esc(q.figure)), td(esc(q.fixture)),
        ...outcomes.map((o) => td(q.counts?.[o] ?? 0)), td(esc(q.note ?? ''))])));
  } else parts.push('<p class="muted">None recorded in this run.</p>');

  parts.push('<h2>Exclusions</h2>');
  if (rep.exclusions) {
    const ex = rep.exclusions;
    parts.push(`<p class="muted">${esc(ex.rule)}</p>`);
    const algs = ex.algorithms ?? [];
    parts.push(table(['Fault', 'Bit', 'Excluded from (purposes)', ...algs, 'Source'],
      (ex.rows ?? []).map((row) => [td(`<code>${esc(row.kind)}</code>`), td(row.bit ?? '—'), td(esc((row.purposes ?? []).join(', '))),
        ...algs.map((a) => td(esc(row.treatment?.[a] ?? ''))), td(esc(row.source ?? ''))])));
  } else parts.push('<p class="muted">No exclusions table recorded in this run.</p>');

  parts.push('<h2>Synthetic results (synthetic, model-conditional)</h2>');
  parts.push(rep.synthetic.length ? table(['Id', 'Algorithm', 'Scenario / label', 'Value', 'Unit', 'Note'],
    rep.synthetic.map((s) => [td(`<code>${esc(s.id)}</code>`), td(esc(s.algorithm)), td(esc(s.scenario ?? s.label ?? ''), 'syn'),
      td(fmt(s.value)), td(esc(s.unit)), td(esc(s.note ?? ''))])) : '<p class="muted">None recorded in this run.</p>');

  parts.push('<h2>What only new data can confirm</h2><ul>');
  for (const t of rep.needsNewData.plan) parts.push(`<li>${esc(t)}</li>`);
  for (const t of rep.needsNewData.recorded) parts.push(`<li><strong>${esc(t.algorithm)}</strong>: ${esc(t.text)}</li>`);
  parts.push('</ul>');

  if (rep.notes.length) {
    parts.push('<h2>Notes</h2><ul>');
    for (const n of rep.notes) parts.push(`<li><strong>${esc(n.algorithm)}</strong> <code>${esc(n.id)}</code>: ${esc(n.text)}</li>`);
    parts.push('</ul>');
  }

  parts.push('<h2>Fixture manifest</h2>');
  parts.push(rep.manifest.length ? table(['File', 'Device', 'Period (UTC)', 'Source', 'Pulled', 'Rows', 'gz bytes', 'sha256', 'Clock'],
    rep.manifest.map((f) => [td(`<code>${esc(f.file)}</code>`), td(esc(f.device)),
      td(`${esc(new Date(f.period.from_s * 1000).toISOString().slice(0, 16))} to ${esc(new Date(f.period.to_s * 1000).toISOString().slice(0, 16))}`),
      td(esc(f.source)), td(esc(f.pulled_at)), td(esc(f.row_counts?.samples ?? '')), td(f.gz_bytes), td(`<code>${esc(String(f.sha256).slice(0, 12))}…</code>`),
      td(f.clock_unreliable ? 'unreliable: refusal and cross-board checks only' : 'reliable')])) : '<p class="muted">No manifest.</p>');
  parts.push('</body></html>\n');
  return parts.join('\n');
}

function stable(v) {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])]));
  return v;
}

function main() {
  const dir = path.resolve(arg('--dir', process.env.BACKTEST_REPORT_DIR || 'backtest-report'));
  const manifestPath = path.resolve(arg('--manifest', path.join(ROOT, '__tests__', 'fixtures', 'backtest', 'MANIFEST.json')));
  const resultsPath = path.join(dir, 'results.jsonl');
  const text = fs.existsSync(resultsPath) ? fs.readFileSync(resultsPath, 'utf8') : '';
  let lines;
  try { lines = canonicalLines(text); } catch (e) { console.error(e.message); process.exit(2); }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(resultsPath, lines.length ? `${lines.join('\n')}\n` : '');
  const records = lines.map((l) => JSON.parse(l));
  const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : null;
  const runPath = path.join(dir, 'run.json');
  const run = fs.existsSync(runPath) ? JSON.parse(fs.readFileSync(runPath, 'utf8')) : null;
  const rep = buildReport(records, manifest, run);
  fs.writeFileSync(path.join(dir, 'report.json'), `${JSON.stringify(stable(rep), null, 1)}\n`);
  fs.writeFileSync(path.join(dir, 'report.html'), renderHtml(rep));
  console.log(`backtest report: ${records.filter((r) => r.type === 'metric').length} metrics -> ${path.join(dir, 'report.html')}`);
  if (rep.duplicates.length) {
    console.error(`refused: metric ids registered more than once: ${rep.duplicates.join(', ')}`);
    process.exit(2);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
