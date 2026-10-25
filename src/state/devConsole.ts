/**
 * Developer Mode's terminal: the transcript, the line being composed, and the
 * one line in flight. Shared by /developer (calibration results append here)
 * and /developer-terminal (the chat-style terminal), and kept out of both
 * components so the rules below can be tested without rendering.
 *
 * ⚠️ THE DRAFT IS THE USER'S, AND ONLY THE USER WRITES IT. On a serial monitor
 * incoming output lands in the same stream as the keystrokes and steps on
 * them - the reason Chris wanted this screen. Here `draft` changes on exactly
 * two things: setDraft (a keystroke) and a SUCCESSFUL send, which clears it.
 * A reply, a refusal, a timeout, a calibration result or a telemetry tick
 * never touches it. Tests pin that (devTerminal.test.ts).
 */
import { create } from 'zustand';
import { Command } from '../device/contract';
import { argConsoleLine, type ConsoleReplyFlags } from '../device/consoleOut';
import type { Transport } from '../device/transport';

/** How long a console line may wait for its LAST frame before the terminal gives up and unlocks. */
export const CONSOLE_REPLY_TIMEOUT_MS = 15_000;

/**
 * One transcript entry. `text` is a console reply, shown VERBATIM (the board's
 * "[ millis] " stamps included); only CRLF becomes a newline for display.
 */
export interface LogEntry {
  id: number; at: string; line: string; detail: string[]; text?: string;
  tone: 'sent' | 'changed' | 'unchanged' | 'error' | 'reply' | 'refused' | 'truncated';
}

interface DevConsoleState {
  log: LogEntry[];
  /** The line being composed. See the header: only setDraft and a successful send change it. */
  draft: string;
  /** Why the draft cannot be sent, shown under the input; cleared by the next keystroke. */
  draftError: string | null;
  /** The line whose reply has not finished (no LAST frame yet), or null. Send is locked while set. */
  awaiting: string | null;
}

export const useDevConsole = create<DevConsoleState>(() => ({ log: [], draft: '', draftError: null, awaiting: null }));

let nextId = 1;
let awaitTimer: ReturnType<typeof setTimeout> | null = null;
const clearAwaitTimer = () => { if (awaitTimer) { clearTimeout(awaitTimer); awaitTimer = null; } };

export function appendLog(e: Omit<LogEntry, 'id' | 'at'>, now: Date = new Date()): void {
  const at = now.toLocaleTimeString([], { hour12: false });
  useDevConsole.setState((s) => ({ log: [...s.log, { ...e, id: nextId++, at }] }));
}

export function clearLog(): void { useDevConsole.setState({ log: [] }); }

/** A keystroke. The only writer of `draft` besides a successful send. */
export function setDraft(v: string): void {
  useDevConsole.setState((s) => (s.draftError ? { draft: v, draftError: null } : { draft: v }));
}

/** A whole reply arrived: it ends the line in flight and goes in the transcript. Never touches the draft. */
export function receiveReply(text: string, flags: ConsoleReplyFlags): void {
  clearAwaitTimer();
  const notes: string[] = [];
  if (flags.refused) notes.push('REFUSED by the board - not run');
  if (flags.truncated) notes.push('TRUNCATED - output passed the board\'s 4 KB capture; use serial for the rest');
  if (flags.dropped > 0) notes.push(`${flags.dropped} frame${flags.dropped === 1 ? '' : 's'} missing - the reply has a gap`);
  useDevConsole.setState({ awaiting: null });
  appendLog({
    line: '< reply', detail: notes, text: text.length ? text : '(no output)',
    tone: flags.refused ? 'refused' : flags.truncated || flags.dropped > 0 ? 'truncated' : 'reply',
  });
}

/** The link dropped or the transport changed: the reply in flight is not coming. */
export function abandonAwaiting(): void {
  clearAwaitTimer();
  useDevConsole.setState({ awaiting: null });
}

/**
 * Send the draft as Command.ConsoleLine. Refused here, with the reason, if the
 * board would refuse it (and the draft is kept for editing). Ignored while a
 * reply is in flight - the board answers a line sent before the LAST frame
 * with "busy" and does not run it. The draft is cleared only once the write
 * has gone out; a failed write keeps it.
 */
export async function sendDraft(send: (cmd: Command, arg: Uint8Array) => Promise<void>, firmwareNeeded: string): Promise<void> {
  const { draft: line, awaiting } = useDevConsole.getState();
  if (awaiting != null) return;
  let arg: Uint8Array;
  try { arg = argConsoleLine(line); } catch (e: any) {
    useDevConsole.setState({ draftError: e?.message ?? String(e) });
    return;
  }
  useDevConsole.setState({ draftError: null, awaiting: line });
  appendLog({ line: `> ${line}`, detail: [], tone: 'sent' });
  clearAwaitTimer();
  awaitTimer = setTimeout(() => {
    awaitTimer = null;
    useDevConsole.setState({ awaiting: null });
    appendLog({ line, detail: [`No reply in ${CONSOLE_REPLY_TIMEOUT_MS / 1000} s. Firmware before ${firmwareNeeded} has no remote console; otherwise the link may have dropped mid-reply.`], tone: 'error' });
  }, CONSOLE_REPLY_TIMEOUT_MS);
  try {
    await send(Command.ConsoleLine, arg);
    // Cleared only if the user has not started the next line meanwhile.
    useDevConsole.setState((s) => (s.draft === line ? { draft: '' } : {}));
  } catch (e: any) {
    clearAwaitTimer();
    useDevConsole.setState({ awaiting: null });
    appendLog({ line, detail: [`failed: ${e?.message ?? String(e)}`], tone: 'error' });
  }
}

/**
 * Feed this transport's console replies into the transcript. Reference-counted
 * per transport, so /developer and /developer-terminal can both hold it while
 * mounted (the stack keeps /developer alive underneath) and a reply is never
 * delivered twice. Returns the release.
 */
let attached: { transport: Transport; off: () => void; holders: number } | null = null;
export function attachConsole(transport: Transport): () => void {
  if (attached && attached.transport !== transport) { attached.off(); attached = null; abandonAwaiting(); }
  if (!attached) attached = { transport, off: transport.subscribeConsoleOutput(receiveReply), holders: 0 };
  attached.holders++;
  const mine = attached;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (attached !== mine) return;
    if (--mine.holders === 0) { mine.off(); attached = null; abandonAwaiting(); }
  };
}

/** For tests. */
export function resetDevConsole(): void {
  clearAwaitTimer();
  attached?.off(); attached = null;
  nextId = 1;
  useDevConsole.setState({ log: [], draft: '', draftError: null, awaiting: null });
}

/** Is a scroll view showing its end (within `slack` points)? The terminal follows new output only while it is. */
export function atBottom(e: { contentOffset: { y: number }; layoutMeasurement: { height: number }; contentSize: { height: number } }, slack = 48): boolean {
  return e.contentOffset.y + e.layoutMeasurement.height >= e.contentSize.height - slack;
}
