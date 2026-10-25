/**
 * The remote console over BLE (firmware 0.36.0): Command.ConsoleLine sends one
 * line, GATT.CONSOLE_OUT brings its reply back as numbered frames.
 *
 * Pure: no BLE, no React. bleTransport and simTransport feed frames in; the
 * Developer Mode screen gets one whole reply per line.
 */
import { CONSOLE_LINE_MAX, CONSOLE_OUT_TEXT_MAX, ConsoleFlag } from './contract';

/**
 * Why a typed line cannot be sent, or null when it can. The board's own rules
 * (RemoteConsole.h): 1-127 bytes, printable ASCII 0x20-0x7E only - so no CR,
 * LF, NUL or tab. Refused, never cut: a truncated line could be a different
 * command.
 */
export function consoleLineProblem(line: string): string | null {
  if (line.length === 0) return 'Type a command first.';
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i);
    if (c < 0x20 || c > 0x7e) {
      const what = c === 0x09 ? 'a tab' : c === 0x0a || c === 0x0d ? 'a line break' : c < 0x20 ? 'a control character'
        : `"${line[i]}"`;
      return `Only plain ASCII letters, digits, spaces and punctuation can be sent; this has ${what} at position ${i + 1}.`;
    }
  }
  if (line.length > CONSOLE_LINE_MAX) {
    return `The line is ${line.length} characters; the board takes at most ${CONSOLE_LINE_MAX} and refuses longer rather than cutting it.`;
  }
  return null;
}

/** The ConsoleLine argument: the line's ASCII bytes. Throws with consoleLineProblem's reason. */
export function argConsoleLine(line: string): Uint8Array {
  const problem = consoleLineProblem(line);
  if (problem) throw new RangeError(problem);
  const b = new Uint8Array(line.length);
  for (let i = 0; i < line.length; i++) b[i] = line.charCodeAt(i);
  return b;
}

export interface ConsoleReplyFlags {
  truncated: boolean;
  refused: boolean;
  /** Frames missing from the reply (a gap in seq). 0 normally. */
  dropped: number;
}

/** One CHR_CONSOLE_OUT frame, [seq u8][flags u8][text]. For the simulator and tests. */
export function encodeConsoleOutFrame(seq: number, flags: number, text: Uint8Array): Uint8Array {
  if (text.length > CONSOLE_OUT_TEXT_MAX) throw new RangeError(`console frame text ${text.length} B > ${CONSOLE_OUT_TEXT_MAX}`);
  const b = new Uint8Array(2 + text.length);
  b[0] = seq & 0xff;
  b[1] = flags & 0xff;
  b.set(text, 2);
  return b;
}

/** A whole reply as the board would send it: 128-byte frames, the flags on every one, LAST on the final. */
export function splitConsoleReply(text: string, flags: { truncated?: boolean; refused?: boolean } = {}): Uint8Array[] {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); bytes[i] = c < 0x80 ? c : 0x3f; }
  const common = (flags.truncated ? ConsoleFlag.TRUNCATED : 0) | (flags.refused ? ConsoleFlag.REFUSED : 0);
  const n = Math.max(1, Math.ceil(bytes.length / CONSOLE_OUT_TEXT_MAX));
  const out: Uint8Array[] = [];
  for (let i = 0; i < n; i++) {
    const part = bytes.subarray(i * CONSOLE_OUT_TEXT_MAX, (i + 1) * CONSOLE_OUT_TEXT_MAX);
    out.push(encodeConsoleOutFrame(i, common | (i === n - 1 ? ConsoleFlag.LAST : 0), part));
  }
  return out;
}

/**
 * Reassembles CHR_CONSOLE_OUT frames into one reply per command.
 *
 * seq 0 starts a reply (and abandons any reply still open - the board only
 * sends one at a time, so an unfinished one is never coming back). Frames are
 * placed by seq, so one that arrives out of order still lands in place; on
 * LAST the text is joined in seq order and any missing seq is counted as
 * dropped rather than papered over. A frame with no reply open (its seq 0 was
 * lost) is counted and dropped.
 */
export class ConsoleAssembler {
  private parts: (string | undefined)[] | null = null;
  private truncated = false;
  private refused = false;
  /** Frames that arrived with no reply open, since the last delivered reply. */
  private orphans = 0;

  constructor(private readonly onReply: (text: string, flags: ConsoleReplyFlags) => void) {}

  /** True while a reply has started and its LAST frame has not arrived. */
  get inFlight(): boolean { return this.parts != null; }

  push(frame: Uint8Array): void {
    if (frame.length < 2) return;
    const seq = frame[0];
    const flags = frame[1];
    if (seq === 0) { this.parts = []; this.truncated = false; this.refused = false; }
    if (!this.parts) { this.orphans++; return; }
    let text = '';
    for (let i = 2; i < frame.length; i++) text += String.fromCharCode(frame[i]);
    this.parts[seq] = text;
    if (flags & ConsoleFlag.TRUNCATED) this.truncated = true;
    if (flags & ConsoleFlag.REFUSED) this.refused = true;
    if (!(flags & ConsoleFlag.LAST)) return;

    const parts = this.parts.slice(0, seq + 1);
    let dropped = this.orphans;
    for (let i = 0; i <= seq; i++) if (parts[i] === undefined) dropped++;
    const reply = parts.map((p) => p ?? '').join('');
    const out = { truncated: this.truncated, refused: this.refused, dropped };
    this.parts = null; this.orphans = 0;
    this.onReply(reply, out);
  }

  /** Forget a reply in progress (the link dropped). */
  reset(): void { this.parts = null; this.orphans = 0; }
}
