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
 *
 * THE VALIDATION LEDGER (plan B5.1, PRE-16, D45; docs/VALIDATION_LEDGER.md):
 *
 *   node scripts/backtest/render-report.mjs --dir backtest-report --ledger docs/VALIDATION_LEDGER.md
 *       The report as above, plus a "Validation ledger" section: every ledger row with its status, owner,
 *       scope and widening bar, and beside it the value, n and label each metric it cites has IN THIS RUN
 *       (a cited metric this run did not record is shown as missing). That is how refresh step 7 ("update
 *       the ledger rows whose evidence changed") finds the rows to touch. It reads the ledger, never writes it.
 *   node scripts/backtest/render-report.mjs --ledger-parse docs/VALIDATION_LEDGER.md
 *       Prints the parsed ledger (rows, box widenings, global resolutions, generated block) as JSON.
 *       __tests__/validationLedger.test.ts checks the ledger through this, so there is one parser.
 *   node scripts/backtest/render-report.mjs --ledger-generate <snapshot.json> --ledger docs/VALIDATION_LEDGER.md [--write]
 *       Prints the ledger's generated part from a snapshot of the PROVENANCE boxes, the assumption entries
 *       and the fixtures' content (the snapshot is written by the ledger test: LEDGER_REGENERATE=1 npx jest
 *       __tests__/validationLedger.test.ts). With --write it replaces only the text between the ledger's
 *       BEGIN GENERATED / END GENERATED markers, and touches no other file or line.
 * Ledger exit codes: 0 done; 2 refused (no ledger, a duplicate row id, missing or repeated markers).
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
      // Evidence counts only LOO / time-ordered / cross-board rows: a synthetic result and a qualitative
      // cross-board check are counted in their own columns and may not be quoted as accuracy (B5.3).
      evidence: ms.filter((m) => !m.inSample && m.evidence !== 'synthetic' && m.evidence !== 'qualitative').length,
      synthetic: ms.filter((m) => m.evidence === 'synthetic').length,
      qualitative: ms.filter((m) => m.evidence === 'qualitative').length,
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
    ['Algorithm', 'Metrics', 'Regression pins (in-sample)', 'Evidence', 'Synthetic', 'Qualitative (not evidence)', 'Insufficient (n < 3)', 'n/a', 'Thresholds failed', 'Refusal pins broken'],
    rep.summary.map((s) => [td(esc(s.algorithm)), td(s.metrics), td(s.regressionPins), td(s.evidence), td(s.synthetic), td(s.qualitative ?? 0), td(s.insufficient), td(s.notApplicable),
      td(s.thresholdsFailed.length ? `<span class="bad">${s.thresholdsFailed.map(esc).join(', ')}</span>` : '0'),
      td(s.refusalsBroken.length ? `<span class="bad">${s.refusalsBroken.map(esc).join(', ')}</span>` : '0')]),
  ) : '<p class="muted">No metrics recorded in this run.</p>');

  parts.push('<h2>Metrics</h2>');
  for (const g of rep.metrics) {
    parts.push(`<h3>${esc(g.algorithm)}</h3>`);
    parts.push(table(['Id', 'Label', 'Value', '95 % interval', 'Unit', 'n', 'Status', 'Threshold', 'Note'],
      g.rows.map((m) => {
        // A qualitative check is styled as a pin: it is not evidence and may not be quoted as accuracy (B5.3).
        const cls = m.inSample || m.evidence === 'qualitative' ? 'pin' : m.evidence === 'synthetic' ? 'syn' : 'ev';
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

  if (rep.ledger) parts.push(ledgerHtml(rep.ledger));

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

/* ------------------------------------------------------------------ the validation ledger (B5.1) */

export const LEDGER_BEGIN = '<!-- BEGIN GENERATED: node scripts/backtest/render-report.mjs --ledger-generate (do not edit by hand) -->';
export const LEDGER_END = '<!-- END GENERATED -->';
/** The fields every ledger row carries, in this order (docs/VALIDATION_LEDGER.md "How to read a row"). */
export const LEDGER_FIELDS = [
  'Claim', 'Provenance', 'Boxes', 'Metrics', 'Evidence', 'Pinned by', 'Validated box', 'Needs', 'Widen when', 'Scope', 'Owner', 'Status',
];
/** Fields whose value is a list of `backticked` items ("none" is an empty list). */
const LEDGER_LIST_FIELDS = new Set(['Provenance', 'Boxes', 'Metrics', 'Pinned by']);

const ticks = (s) => [...String(s).matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());
const refuse = (msg) => Object.assign(new Error(msg), { code: 2 });

/** The first markdown table after `heading` (a "## " line), as arrays of cells; a first cell "none" is skipped. */
function tableAfter(lines, heading) {
  const at = lines.findIndex((l) => l.trim() === heading);
  if (at < 0) return null;
  const rows = [];
  let header = null;
  for (let i = at + 1; i < lines.length; i++) {
    const l = lines[i].trim();
    if (/^#{1,3} /.test(l)) break;
    if (!l.startsWith('|')) { if (header) break; continue; }
    const cells = l.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    if (!header) { header = cells; continue; }
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
    if (/^\*?none\*?$/i.test(cells[0].replace(/`/g, ''))) continue;
    rows.push(cells);
  }
  return { header: header ?? [], rows };
}

/**
 * Parse docs/VALIDATION_LEDGER.md. A row starts at "### (id) title" and holds "- **Field:** value" lines
 * (a value may continue on lines indented by two spaces). List fields keep their backticked items.
 */
export function parseLedger(md) {
  const lines = md.split('\n');
  const rows = [];
  let cur = null;
  let field = null;
  for (const raw of lines) {
    const h = /^### \(([a-z]{1,2})\) (.+)$/.exec(raw);
    if (h) {
      cur = { id: h[1], title: h[2].trim(), fields: {}, lists: {} };
      rows.push(cur);
      field = null;
      continue;
    }
    if (/^#{1,3} /.test(raw)) { cur = null; field = null; continue; }
    if (!cur) continue;
    const f = /^- \*\*([A-Za-z ]+):\*\* ?(.*)$/.exec(raw);
    if (f) {
      field = f[1];
      if (field in cur.fields) throw refuse(`ledger row (${cur.id}) repeats the field "${field}"`);
      cur.fields[field] = f[2].trim();
      continue;
    }
    if (field && /^ {2,}\S/.test(raw)) cur.fields[field] = `${cur.fields[field]} ${raw.trim()}`.trim();
    else if (raw.trim() === '') field = null;
  }
  const ids = rows.map((r) => r.id);
  const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (dup.length) throw refuse(`ledger row ids repeated: ${[...new Set(dup)].join(', ')}`);
  for (const r of rows) for (const k of LEDGER_LIST_FIELDS) r.lists[k] = r.fields[k] == null ? null : ticks(r.fields[k]);
  const wid = tableAfter(lines, '## Box widenings');
  const res = tableAfter(lines, '## Global resolutions');
  const entry = (cells) => ({ key: ticks(cells[0])[0] ?? cells[0], from: cells[1] ?? '', to: cells[2] ?? '', fixtures: ticks(cells[3] ?? ''), row: (cells[4] ?? '').replace(/[()`]/g, '').trim(), date: cells[5] ?? '' });
  const b = lines.filter((l) => l.trim() === LEDGER_BEGIN).length;
  const e = lines.filter((l) => l.trim() === LEDGER_END).length;
  if (b > 1 || e > 1) throw refuse('the ledger holds more than one generated block');
  let generated = null;
  if (b === 1 && e === 1) {
    const i = lines.findIndex((l) => l.trim() === LEDGER_BEGIN);
    const j = lines.findIndex((l) => l.trim() === LEDGER_END);
    if (j < i) throw refuse('the ledger\'s END GENERATED marker comes before its BEGIN marker');
    generated = lines.slice(i + 1, j).join('\n');
  } else if (b + e > 0) throw refuse('the ledger has one generated-block marker without the other');
  return {
    format: 'bb-validation-ledger/1',
    rows,
    widenings: wid ? wid.rows.map(entry) : null,
    resolutions: res ? res.rows.map(entry) : null,
    generated,
  };
}

const mdCell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const mdTable = (head, rows) => [
  `| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.map(mdCell).join(' | ')} |`),
].join('\n');
const rangeText = (r) => (r == null ? 'any' : r.lo === r.hi ? `${r.lo}` : `${r.lo} to ${r.hi}`);
const listText = (xs) => (xs == null ? 'any' : xs.length ? xs.join(', ') : 'none');
const rowsCiting = (ledger, field, item) => ledger.rows.filter((r) => (r.lists[field] ?? []).includes(item)).map((r) => `(${r.id})`);
const orMissing = (xs) => (xs.length ? xs.join(' ') : '**MISSING**');

/**
 * The ledger's generated part: the validated boxes against the B4.8 perturbation range, the entries that
 * carry a box, the unvalidated (assumption / datasheet-typical) entries, the fixtures against the minimum
 * content, and the global constants the ledger holds. `snapshot` comes from the ledger test (PROVENANCE is
 * TypeScript); the "Ledger rows" columns come from the hand-written rows, so a missing row reads MISSING.
 */
export function ledgerGenerate(snapshot, ledger) {
  const out = [];
  const r = snapshot.range;
  out.push(`Generated from \`src/domain/provenance.ts\` (PROVENANCE, its boxes and its unvalidated entries), the B4.8 perturbation range (\`${r.source}\`) and the fixtures in \`__tests__/fixtures/backtest/MANIFEST.json\`. \`__tests__/validationLedger.test.ts\` fails when this block differs from what the code generates.`);
  out.push('');
  out.push(`B4.8 perturbation range: ambient temperature ${rangeText(r.tempC)} °C (the board reaches about 60 °C with heat soak; the boxes are board temperatures), CCA ${rangeText(r.cca)}, Ah ${rangeText(r.ah)}, chemistry ${listText(r.chem)}, boards ${listText(r.devices)}.`);
  out.push('');
  out.push('#### Validated boxes against the perturbation range');
  out.push('');
  out.push(mdTable(['Box', 'Board °C', 'CCA', 'Ah', 'Chemistry', 'Devices', 'Narrower than the range in', 'Used by', 'Ledger rows'],
    snapshot.boxes.map((b) => [
      `\`${b.name}\``, rangeText(b.tempC), rangeText(b.cca), rangeText(b.ah), listText(b.chem), listText(b.devices),
      b.narrower.length ? b.narrower.join(', ') : 'nothing',
      b.users.map((u) => `\`${u}\``).join(', '),
      b.narrower.map((d) => `${d}: ${orMissing(rowsCiting(ledger, 'Boxes', `${b.name}.${d}`))}`).join('; ') || '-',
    ])));
  out.push('');
  out.push('#### Entries that carry a validated box');
  out.push('');
  out.push(mdTable(['Entry', 'Kind', 'Value', 'Unit', 'n', 'Metric', 'Box', 'Ledger rows'],
    snapshot.entries.filter((e) => e.box).map((e) => [
      `\`${e.id}\``, e.kind, e.value, e.unit, e.n ?? '-', e.metric ? `\`${e.metric}\`` : '-', `\`${e.box}\``,
      orMissing(rowsCiting(ledger, 'Provenance', e.id)),
    ])));
  out.push('');
  out.push('#### Unvalidated entries (assumption and datasheet-typical)');
  out.push('');
  out.push(mdTable(['Entry', 'Kind', 'Value', 'Unit', 'To improve', 'Ledger rows'],
    snapshot.entries.filter((e) => e.unvalidated).map((e) => [
      `\`${e.id}\``, e.kind, e.value, e.unit, e.remedy ?? '-', orMissing(rowsCiting(ledger, 'Provenance', e.id)),
    ])));
  out.push('');
  out.push(`#### Fixtures against the minimum content (${snapshot.minimum.text})`);
  out.push('');
  out.push(mdTable(['Fixture', 'Device', 'Battery', 'Clock', 'Primary rests reaching 12 h', 'Of those, board < 10 °C at 12 h', 'Admitted cranks (B3.3 gate)', 'Of those, < 10 °C / < 21 °C', 'Soaked starts 0-20 °C', 'Parks of 36 h or more after a zero', 'Board °C span (valid rows)', 'Calibration rows: zeroed / v_gain_ppm not 0', 'Counts toward "validated"'],
    snapshot.fixtures.map((f) => [
      `\`${f.file}\``, f.device, `${f.battery.chem} ${f.battery.cca} CCA / ${f.battery.ah} Ah`, f.clockReliable ? 'reliable' : 'UNRELIABLE',
      f.rests12h, f.rests12hBelow10C, f.admittedCranks, `${f.cranksBelow10C} / ${f.cranksBelow21C}`, f.soakedStarts0to20C,
      f.postZeroParks36h, f.tempSpan ? `${f.tempSpan.lo} to ${f.tempSpan.hi}` : 'not recorded',
      `${f.calibrationRows}: ${f.zeroedRows} / ${f.vGainNonZeroRows}`,
      f.meetsMinimum ? 'yes' : `no: ${f.missing.join('; ')}`,
    ])));
  out.push('');
  out.push('#### Global constants the ledger holds (C23: never changed from a single-device fixture)');
  out.push('');
  out.push(mdTable(['Constant', 'Value now', 'Value on 2026-10-20', 'Loosened by', 'Ledger rows'],
    snapshot.globals.map((g) => [`\`${g.key}\``, g.value, g.baseline, g.looser, orMissing(rowsCiting(ledger, 'Provenance', g.key))])));
  return out.join('\n');
}

/** Replace the text between the markers; refuses a ledger without exactly one pair. */
export function replaceLedgerBlock(md, block) {
  const lines = md.split('\n');
  const i = lines.findIndex((l) => l.trim() === LEDGER_BEGIN);
  const j = lines.findIndex((l) => l.trim() === LEDGER_END);
  if (i < 0 || j < i) throw refuse('the ledger has no BEGIN GENERATED ... END GENERATED block to replace');
  return [...lines.slice(0, i + 1), block, ...lines.slice(j)].join('\n');
}

/** The report's view of the ledger: each row with the cited metrics' values in this run. */
export function ledgerForReport(ledger, records) {
  const byId = new Map(records.filter((x) => x.type === 'metric').map((m) => [m.id, m]));
  return ledger.rows.map((row) => ({
    id: row.id, title: row.title, status: row.fields.Status ?? '', owner: row.fields.Owner ?? '', scope: row.fields.Scope ?? '',
    widenWhen: row.fields['Widen when'] ?? '',
    metrics: (row.lists.Metrics ?? []).map((id) => {
      const m = byId.get(id);
      return m ? { id, value: m.value ?? null, n: m.n ?? null, label: m.label ?? '', status: m.status ?? '' } : { id, missing: true };
    }),
  }));
}

function ledgerHtml(rows) {
  const parts = ['<h2>Validation ledger</h2>',
    '<p class="muted">docs/VALIDATION_LEDGER.md (plan B5.1, D45). Each row says what would let its box widen; no box widens on synthetic data alone. Values are this run\'s; a cited metric this run did not record is marked missing.</p>'];
  parts.push(table(['Row', 'Claim', 'Status', 'Owner', 'Scope', 'Widen when', 'Cited metrics (this run)'],
    rows.map((r) => [td(`(${esc(r.id)})`), td(esc(r.title)), td(esc(r.status)), td(esc(r.owner)), td(esc(r.scope)), td(esc(r.widenWhen)),
      td(r.metrics.length ? r.metrics.map((m) => (m.missing ? `<code>${esc(m.id)}</code> <span class="bad">missing in this run</span>`
        : `<code>${esc(m.id)}</code> ${fmt(m.value)} (n ${esc(m.n)}; ${esc(m.label)})`)).join('<br>') : '—')])));
  return parts.join('\n');
}

function stable(v) {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])]));
  return v;
}

function readLedger(p) {
  if (!p || !fs.existsSync(p) || !fs.statSync(p).isFile()) throw refuse(`no ledger at ${p || '(none given)'}`);
  return parseLedger(fs.readFileSync(p, 'utf8'));
}

/** --ledger-parse and --ledger-generate: ledger-only modes that never touch a report directory. */
function ledgerMain() {
  const parsePath = arg('--ledger-parse', null);
  if (parsePath) {
    process.stdout.write(`${JSON.stringify(readLedger(path.resolve(parsePath)), null, 1)}\n`);
    return;
  }
  const snapPath = arg('--ledger-generate', null);
  const lp = arg('--ledger', null);
  if (!snapPath || !lp) throw refuse('--ledger-generate <snapshot.json> needs --ledger <ledger.md>');
  const ledgerPath = path.resolve(lp);
  const md = fs.existsSync(ledgerPath) && fs.statSync(ledgerPath).isFile() ? fs.readFileSync(ledgerPath, 'utf8') : null;
  if (md == null) throw refuse(`no ledger at ${ledgerPath}`);
  const ledger = parseLedger(md);
  const block = ledgerGenerate(JSON.parse(fs.readFileSync(path.resolve(snapPath), 'utf8')), ledger);
  if (process.argv.includes('--write')) {
    const next = replaceLedgerBlock(md, block);
    if (next !== md) fs.writeFileSync(ledgerPath, next);
    console.log(`ledger: generated block ${next === md ? 'unchanged' : 'rewritten'} in ${ledgerPath}`);
  } else process.stdout.write(`${block}\n`);
}

function main() {
  if (process.argv.includes('--ledger-parse') || process.argv.includes('--ledger-generate')) {
    try { ledgerMain(); } catch (e) { console.error(`refused: ${e.message}`); process.exit(e.code === 2 ? 2 : 1); }
    return;
  }
  let ledger = null;
  if (process.argv.includes('--ledger')) {
    try { ledger = readLedger(path.resolve(arg('--ledger', ''))); } catch (e) { console.error(`refused: ${e.message}`); process.exit(2); }
  }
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
  if (ledger) rep.ledger = ledgerForReport(ledger, records);
  fs.writeFileSync(path.join(dir, 'report.json'), `${JSON.stringify(stable(rep), null, 1)}\n`);
  fs.writeFileSync(path.join(dir, 'report.html'), renderHtml(rep));
  console.log(`backtest report: ${records.filter((r) => r.type === 'metric').length} metrics -> ${path.join(dir, 'report.html')}`);
  if (rep.duplicates.length) {
    console.error(`refused: metric ids registered more than once: ${rep.duplicates.join(', ')}`);
    process.exit(2);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
