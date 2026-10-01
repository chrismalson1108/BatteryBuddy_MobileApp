/**
 * Reassembly of one bulk transfer from BULK_DATA frames, as a pure state
 * machine - so the rules that decide which frame belongs to which transfer can
 * be tested without a radio.
 *
 * ⚠️ THE BOARD FINISHES THE OLD TRANSFER BEFORE IT STARTS THE NEW ONE. The
 * bulk channel is one NOTIFY characteristic. When the app abandons a transfer
 * (a chunk that fails its CRC, a request write that failed, a stall), the
 * firmware keeps streaming to nobody, queues the next request behind it, and
 * the next subscriber receives the OLD transfer's tail first: chunks 47..91
 * and an End, every one with a valid per-frame CRC. bleTransport used to put
 * those in its map and then, on the stale End, report "incomplete - missing
 * chunk 0 of 45" about a transfer that was never at fault (W1-022, W1-064).
 *
 * "Capture the xferId from the first frame" does not fix that, because the
 * first frame IS the stale one. The rules below do:
 *
 *   1. Before a Header, every Chunk and End is stale and dropped silently.
 *   2. A Header whose xferId is not the abandoned one locks the transfer: its
 *      xferId and its chunk count. A Header carrying the abandoned id is the
 *      old transfer re-announcing itself and is dropped too.
 *   3. After the lock, a frame with any other xferId is dropped.
 *   4. An Error frame counts if no Header is locked and it is not the
 *      abandoned transfer's, or if it carries the locked xferId. The board
 *      sends every Error with a fresh ++g_xfer_id, so one for the new request
 *      can never look like the old one.
 *   5. End assembles in index order; a gap is still a gap and still fails the
 *      transfer with the index that is missing.
 *
 * The abandoned id comes from the caller, which remembers the xferId of the
 * last transfer it gave up on. Firmware 0.22-0.27 stamps xferId on every frame
 * exactly as 0.28 does, so none of this is version-gated.
 */

import { BulkFrameType } from './contract';
import type { BulkFrame } from './codec';

/**
 * What FRAME_ERROR's one payload byte means, from the shared contract:
 *   1  no crank with that seq - a REFUSAL, not a failure; the caller must not
 *      retry (the record is gone from the ring, or never existed)
 *   2  the board had no scratch buffer free - another transfer or a crank was
 *      using it; try again later
 *   3  the stored record failed validation (corrupt point count or seq) - the
 *      board refused to serve a corrupt record rather than splice one
 *   4  the ring moved under the transfer - retry ONCE; the second pass
 *      latches a fresh base. For Samples it is the log ring (a row overwrote
 *      one the transfer had not read yet); for ListCranks (firmware 0.28+) a
 *      crank landed between the probe and send passes, and listCranks
 *      replaces this text with its own (bleTransport.ts).
 * Anything else is a code this app predates, and says so.
 */
export function bulkRefusalMessage(code: number, label: string): string {
  switch (code) {
    case 1: return `${label}: the device has no record with that sequence number`;
    case 2: return `${label}: the device had no scratch buffer free (another transfer or a crank in progress)`;
    case 3: return `${label}: the device refused a corrupt record`;
    case 4: return `${label}: the device's log moved under the transfer`;
    default: return `Device refused the transfer (code ${code})`;
  }
}

/**
 * The device said no. Distinct from a transport failure so a caller can tell
 * "this crank is not on the board" (never retry) from "the link dropped".
 */
export class BulkRefusedError extends Error {
  /** How the caller should treat it: never retry, retry once, or its own call. */
  readonly retry: 'never' | 'once' | 'later';
  constructor(readonly code: number, readonly label: string) {
    super(bulkRefusalMessage(code, label));
    this.name = 'BulkRefusedError';
    this.retry = code === 1 || code === 3 ? 'never' : code === 4 ? 'once' : 'later';
  }
}

export interface BulkFeedResult {
  /** 0..1, when a Header or Chunk advanced the transfer. */
  progress?: number;
  /** The assembled blob, on a complete End. */
  done?: Uint8Array;
  /** A BulkRefusedError (the device said no) or a plain Error (a gap). */
  error?: Error;
}

export class BulkAssembler {
  /** The xferId this transfer locked on, once a Header has been accepted. */
  lockedXferId: number | null = null;
  /** The chunk count the Header announced. */
  expected = 0;
  /** Frames dropped as belonging to another transfer - surfaced on rejection messages. */
  staleFrames = 0;
  private chunks = new Map<number, Uint8Array>();

  constructor(readonly label: string, readonly abandonedXferId: number | null) {}

  /** Returns null for a frame that was not this transfer's. */
  feed(frame: BulkFrame): BulkFeedResult | null {
    const locked = this.lockedXferId != null;
    switch (frame.type) {
      case BulkFrameType.Header:
        if (locked) {
          // A second Header for the SAME transfer is harmless; any other is stale.
          if (frame.xferId !== this.lockedXferId) return this.stale();
          this.expected = frame.totalChunks;
          return { progress: 0 };
        }
        if (frame.xferId === this.abandonedXferId) return this.stale();
        this.lockedXferId = frame.xferId;
        this.expected = frame.totalChunks;
        return { progress: 0 };

      case BulkFrameType.Chunk:
        if (!locked || frame.xferId !== this.lockedXferId) return this.stale();
        this.chunks.set(frame.chunkIndex, frame.payload);
        return { progress: this.expected ? this.chunks.size / this.expected : 0 };

      case BulkFrameType.End: {
        if (!locked || frame.xferId !== this.lockedXferId) return this.stale();
        // Assemble in index order; a gap means a dropped notification. The
        // Header's count is authoritative; chunks.size is only a fallback for
        // a Header that announced 0.
        const total = this.expected || this.chunks.size;
        const parts: Uint8Array[] = [];
        for (let i = 0; i < total; i++) {
          const c = this.chunks.get(i);
          if (!c) return { error: new Error(`${this.label} incomplete — missing chunk ${i} of ${total}`) };
          parts.push(c);
        }
        const size = parts.reduce((n, p) => n + p.length, 0);
        const out = new Uint8Array(size);
        let o = 0;
        for (const p of parts) { out.set(p, o); o += p.length; }
        return { progress: 1, done: out };
      }

      case BulkFrameType.Error: {
        const mine = locked ? frame.xferId === this.lockedXferId : frame.xferId !== this.abandonedXferId;
        if (!mine) return this.stale();
        return { error: new BulkRefusedError(frame.payload[0] ?? 0, this.label) };
      }

      default:
        return this.stale();
    }
  }

  private stale(): null {
    this.staleFrames++;
    return null;
  }
}
