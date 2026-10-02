/**
 * The board's storage report (firmware 0.30.0) in words. The case it exists
 * for: 2026-10-01, Lukesmobile's flash full, a PANIC after every crank, and
 * nothing on the wire to say so.
 */
import { storageVerdict, BLOCKS_FOR_A_SAVE, LOW_BLOCKS } from '../src/domain/storageHealth';
import { SaveResult } from '../src/device/contract';

const base = { freeBlocks: 71, freeMinBlocks: 70, wavesStored: 12, lastSaveResult: SaveResult.Ok, savesRefused: 0 };

describe('storageVerdict', () => {
  test('no report (firmware before 0.30.0) is null, not "0 KB free"', () => {
    expect(storageVerdict(null)).toBeNull();
    expect(storageVerdict(undefined)).toBeNull();
  });

  test('a healthy board after the 0.30.0 split: ok, in KB, with the waveform count', () => {
    const v = storageVerdict(base)!;
    expect(v.level).toBe('ok');
    expect(v.code).toBeNull();
    expect(v.lines[0]).toBe('284 KB free of 896 KB (lowest since the board started: 280 KB).');
    expect(v.lines).toContain('12 of 12 crank waveforms stored.');
  });

  test('a refused save is bad whatever the free space says', () => {
    const v = storageVerdict({ ...base, lastSaveResult: SaveResult.RefusedSpace, savesRefused: 3 })!;
    expect(v.level).toBe('bad');
    expect(v.code).toBe('board.save_refused');
    expect(v.lines.join(' ')).toMatch(/3 writes were refused/);
  });

  test('a failed write is bad and is not blamed on space', () => {
    const v = storageVerdict({ ...base, lastSaveResult: SaveResult.WriteFailed })!;
    expect(v.code).toBe('board.save_failed');
    expect(v.lines.join(' ')).toMatch(/not a lack of space/);
  });

  test('below one save\'s worth is bad; below the low line is low', () => {
    expect(storageVerdict({ ...base, freeBlocks: BLOCKS_FOR_A_SAVE - 1 })!.code).toBe('board.storage_full');
    expect(storageVerdict({ ...base, freeBlocks: LOW_BLOCKS - 1 })!.level).toBe('low');
    expect(storageVerdict({ ...base, freeBlocks: LOW_BLOCKS })!.level).toBe('ok');
  });

  test('any refused write since boot is at least low, even with room now', () => {
    expect(storageVerdict({ ...base, savesRefused: 1 })!.level).toBe('low');
  });

  test('255 means "at least", not exactly', () => {
    expect(storageVerdict({ ...base, freeBlocks: 255 })!.lines[0]).toMatch(/^1020 KB\+ free/);
  });
});

test('the save threshold is the firmware\'s: a 9-block waveform beside the old one plus the 8-block reserve', () => {
  // FlashLayout.h: kWaveformWriteBlocks (= kSlotBlocks, 9) + kReserveBlocks (8).
  // The board refuses the waveform below this, so "too full to save" must
  // start exactly here - not one block early, not one late.
  expect(BLOCKS_FOR_A_SAVE).toBe(17);
  expect(storageVerdict({ ...base, freeBlocks: 17 })!.code).not.toBe('board.storage_full');
  expect(storageVerdict({ ...base, freeBlocks: 16 })!.code).toBe('board.storage_full');
});
