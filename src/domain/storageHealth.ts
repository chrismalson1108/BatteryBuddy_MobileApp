/**
 * What the board's own storage report means (firmware 0.30.0+, RawState
 * bytes 75, 93-95, 121 under RawFlag.STORE_HEALTH).
 *
 * ⚠️ WHY. On 2026-10-01 Lukesmobile's board panicked after every crank
 * because its flash had filled (firmware docs/CRASH_2026-10-01_LFS_NOSPC.md),
 * and nothing it sent could have said so. 0.30.0 stops the panic and reports
 * its free space; this turns the report into words, used by Diagnostics and by
 * a Problems & events entry when something is wrong. Pure; tested in
 * __tests__/storageHealth.test.ts.
 */
import { SaveResult, STORAGE_TOTAL_BLOCKS, type StorageHealth } from '../device/contract';

/**
 * Free blocks a crank save needs on 0.30.0: the new ~33 KB waveform file
 * written beside the old one (9 blocks, FlashLayout.h kWaveformWriteBlocks)
 * plus littlefs's 8-block reserve (kReserveBlocks). Below this the board
 * refuses the waveform and keeps the summary.
 */
export const BLOCKS_FOR_A_SAVE = 17;
/** Below this the board is close enough to the line to say so. */
export const LOW_BLOCKS = 30;

export type StorageLevel = 'ok' | 'low' | 'bad';

export interface StorageVerdict {
  level: StorageLevel;
  /** Stable code for the problem log; null when level is 'ok'. */
  code: string | null;
  title: string;
  lines: string[];
}

const kb = (blocks: number) => `${blocks * 4} KB`;

export function storageVerdict(s: StorageHealth | null | undefined): StorageVerdict | null {
  if (!s) return null;
  const free = s.freeBlocks >= 255 ? `${kb(255)}+` : kb(s.freeBlocks);
  const lines = [
    `${free} free of ${kb(STORAGE_TOTAL_BLOCKS)} (lowest since the board started: ${kb(s.freeMinBlocks)}).`,
    `${s.wavesStored} of 12 crank waveforms stored.`,
  ];
  if (s.savesRefused > 0) {
    lines.push(`${s.savesRefused >= 255 ? '255+' : s.savesRefused} write${s.savesRefused === 1 ? ' was' : 's were'} refused for lack of space since the board started.`);
  }
  switch (s.lastSaveResult) {
    case SaveResult.RefusedSpace:
      return { level: 'bad', code: 'board.save_refused', title: 'The board had no room to save the last crank',
        lines: [...lines, 'The crank\'s summary may be stored, but its waveform is not.'] };
    case SaveResult.WriteFailed:
      return { level: 'bad', code: 'board.save_failed', title: 'The board failed to write the last crank',
        lines: [...lines, 'A flash write error, not a lack of space. If it repeats, the flash may be wearing out.'] };
    case SaveResult.SummaryRefused:
      return { level: 'low', code: 'board.summary_refused', title: 'The last crank\'s summary was not saved',
        lines: [...lines, 'Its waveform is stored; the 96-byte summary was not written (no room, or a flash write error).'] };
    default:
      break;
  }
  if (s.freeBlocks < BLOCKS_FOR_A_SAVE) {
    return { level: 'bad', code: 'board.storage_full', title: 'The board\'s storage is too full to save a crank',
      lines: [...lines, `A crank save needs about ${kb(BLOCKS_FOR_A_SAVE)} free.`] };
  }
  if (s.freeBlocks < LOW_BLOCKS || s.savesRefused > 0) {
    return { level: 'low', code: 'board.storage_low', title: 'The board\'s storage is getting full', lines };
  }
  const last = s.lastSaveResult === SaveResult.Ok ? 'The last crank saved normally.' : 'No crank saved since the board started.';
  return { level: 'ok', code: null, title: 'Board storage is healthy', lines: [...lines, last] };
}
