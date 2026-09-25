/**
 * The rate line, and the distinction between a failed update and a reverted
 * one.
 *
 * ⚠️ "REVERTED" AND "FAILED" ARE DIFFERENT OUTCOMES AND MUST READ DIFFERENTLY.
 * The device runs a new image for three boots before committing it and rolls
 * back one that will not start. Reporting that as a failure sends someone
 * looking for a transfer problem that did not happen — and reporting it as a
 * success is worse, because they would believe they are on a version they are
 * not.
 */
import { readFileSync } from 'node:fs';

const SRC = readFileSync('src/app/firmware.tsx', 'utf8');

/**
 * ⚠️ THE COPY ASSERTIONS RUN AGAINST THE SOURCE WITH COMMENTS STRIPPED.
 * The comment above the "reverted" branch explains at length why it is NOT a
 * failure — and contains the word, so a naive search found it and the test
 * failed on the explanation rather than on the behaviour. A test that reads
 * the comments is testing the wrong text.
 */
const COPY = SRC
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')   // {/* JSX comments */}
  .replace(/\/\*[\s\S]*?\*\//g, '')          // /* block comments */
  .replace(/^\s*\/\/[^\n]*$/gm, '');          // // line comments

describe('the screen answers the question instead of leaving it to the user', () => {
  test('it reconnects by itself after the reboot', () => {
    // It used to stop at "restarting" and leave the user to reconnect by hand
    // and compare version numbers, having had everything needed to answer.
    expect(SRC).toContain('reconnectIfIdle');
    expect(SRC).toContain("phase: 'rebooting'");
  });

  test('it reads the version back from the board rather than assuming', () => {
    expect(SRC).toContain('readInfo()');
    expect(SRC).toMatch(/info\.firmware === rel\.version/);
  });

  test('all four outcomes are distinguishable', () => {
    for (const p of ['verified', 'reverted', 'unconfirmed', 'failed']) {
      expect(SRC).toContain(`install.phase === '${p}'`);
    }
  });

  test('a revert is not described as a failure', () => {
    const block = COPY.slice(COPY.indexOf("install.phase === 'reverted'"),
                             COPY.indexOf("install.phase === 'unconfirmed'"));
    expect(block).toMatch(/restored the previous one/i);
    expect(block).not.toMatch(/\bfailed\b/i);
  });

  test('a failed transfer says the monitor is untouched', () => {
    const block = COPY.slice(COPY.indexOf("install.phase === 'failed'"));
    expect(block).toMatch(/untouched/i);
  });
});

describe('the time it claims', () => {
  test('no fixed promise of ninety seconds anywhere', () => {
    // The original copy said "about a minute and a half". The real transfer is
    // nearer three minutes, and an estimate at half the real time turns a
    // working update into an apparent hang.
    expect(COPY).not.toMatch(/minute and a half/i);
    expect(COPY).toMatch(/two to four minutes/i);
  });

  test('the live rate is measured, and says nothing until it has enough to measure', () => {
    // Extrapolating a remaining time from three chunks produces a number that
    // swings by minutes between renders, which reads as broken.
    expect(SRC).toContain('function rateLine');
    expect(SRC).toMatch(/s\.sent < 8192/);
    expect(COPY).toContain('rateLine(install)');
  });
});
