/**
 * The remote console over BLE (firmware 0.36.0, PR #37 commit 2f713ff):
 * Command.ConsoleLine out, GATT.CONSOLE_OUT frames back. The board's rules are
 * in its lib/Ble/src/RemoteConsole.h; these pin the app's half.
 */
import { Command, CONSOLE_LINE_MAX, CONSOLE_OUT_TEXT_MAX, ConsoleFlag, GATT } from '../src/device/contract';
import {
  argConsoleLine, ConsoleAssembler, consoleLineProblem, encodeConsoleOutFrame, splitConsoleReply, type ConsoleReplyFlags,
} from '../src/device/consoleOut';
import { SimTransport } from '../src/device/simTransport';

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

describe('contract', () => {
  it('CONSOLE_OUT is b0a7000e, the next UUID after WIFI_SCAN', () => {
    expect(GATT.CONSOLE_OUT).toBe('b0a7000e-9e1f-4b3a-8c2d-1f4e5a6b7c8d');
  });
  it('the flag bits and sizes match RemoteConsole.h', () => {
    expect(ConsoleFlag).toEqual({ LAST: 0x01, TRUNCATED: 0x02, REFUSED: 0x04 });
    expect(CONSOLE_OUT_TEXT_MAX).toBe(128);
    expect(CONSOLE_LINE_MAX).toBe(127);
  });
});

describe('a typed line: refused with a reason, never cut', () => {
  it('sends 1-127 printable ASCII as-is', () => {
    expect(Array.from(argConsoleLine('cal volts 12.6'))).toEqual(Array.from(ascii('cal volts 12.6')));
    expect(argConsoleLine('~'.repeat(127)).length).toBe(127);
    expect(consoleLineProblem(' !~')).toBeNull();
  });
  it.each([
    ['', /Type a command/],
    ['x'.repeat(128), /128 characters.*at most 127/],
    ['help\n', /line break/],
    ['help\r', /line break/],
    ['a\tb', /a tab/],
    ['a\u0000b', /control character/],
    ['café', /"é"/],
    ['zero 🙂', /position 6/],
  ])('%j is refused', (line, why) => {
    expect(consoleLineProblem(line)).toMatch(why);
    expect(() => argConsoleLine(line)).toThrow(RangeError);
  });
  it('the denylist is NOT duplicated here: the board refuses those (REFUSED reply)', () => {
    expect(consoleLineProblem('zero force')).toBeNull();
    expect(consoleLineProblem('crash erase')).toBeNull();
  });
});

describe('ConsoleAssembler', () => {
  const collect = () => {
    const got: { text: string; flags: ConsoleReplyFlags }[] = [];
    const asm = new ConsoleAssembler((text, flags) => got.push({ text, flags }));
    return { asm, got };
  };

  it('joins frames in seq order and delivers once, on LAST', () => {
    const { asm, got } = collect();
    const text = 'x'.repeat(300) + '\r\n';
    const frames = splitConsoleReply(text);
    expect(frames.map((f) => [f[0], f[1], f.length])).toEqual([[0, 0, 130], [1, 0, 130], [2, 1, 48]]);
    asm.push(frames[0]); asm.push(frames[1]);
    expect(got).toEqual([]);
    expect(asm.inFlight).toBe(true);
    asm.push(frames[2]);
    expect(got).toEqual([{ text, flags: { truncated: false, refused: false, dropped: 0 } }]);
    expect(asm.inFlight).toBe(false);
  });

  it('a middle frame out of order still lands in place', () => {
    const { asm, got } = collect();
    const text = Array.from({ length: 5 }, (_, i) => String(i).repeat(128)).join('');
    const f = splitConsoleReply(text);
    for (const i of [0, 3, 1, 2, 4]) asm.push(f[i]);
    expect(got[0].text).toBe(text);
  });

  it('a command that prints nothing is one empty LAST frame', () => {
    const { asm, got } = collect();
    const f = splitConsoleReply('');
    expect(f.map((x) => Array.from(x))).toEqual([[0, ConsoleFlag.LAST]]);
    asm.push(f[0]);
    expect(got).toEqual([{ text: '', flags: { truncated: false, refused: false, dropped: 0 } }]);
  });

  it('TRUNCATED and REFUSED ride on every frame and are reported', () => {
    const { asm, got } = collect();
    const f = splitConsoleReply('y'.repeat(200), { truncated: true });
    expect(f.every((x) => (x[1] & ConsoleFlag.TRUNCATED) !== 0)).toBe(true);
    f.forEach((x) => asm.push(x));
    const r = splitConsoleReply('refused: not available over the remote console (console-only by design, see Console.cpp)\r\n', { refused: true });
    r.forEach((x) => asm.push(x));
    expect(got.map((g) => g.flags)).toEqual([
      { truncated: true, refused: false, dropped: 0 },
      { truncated: false, refused: true, dropped: 0 },
    ]);
  });

  it('a lost frame is counted, not papered over', () => {
    const { asm, got } = collect();
    const f = splitConsoleReply('a'.repeat(128) + 'b'.repeat(128) + 'c');
    asm.push(f[0]); asm.push(f[2]);
    expect(got[0]).toEqual({ text: 'a'.repeat(128) + 'c', flags: { truncated: false, refused: false, dropped: 1 } });
  });

  it('frames with no reply open (seq 0 lost) are counted against the next reply', () => {
    const { asm, got } = collect();
    asm.push(encodeConsoleOutFrame(1, ConsoleFlag.LAST, ascii('tail')));
    expect(got).toEqual([]);
    asm.push(encodeConsoleOutFrame(0, ConsoleFlag.LAST, ascii('ok')));
    expect(got).toEqual([{ text: 'ok', flags: { truncated: false, refused: false, dropped: 1 } }]);
  });

  it('a new seq 0 abandons an unfinished reply; reset() forgets one', () => {
    const { asm, got } = collect();
    asm.push(encodeConsoleOutFrame(0, 0, ascii('half')));
    asm.push(encodeConsoleOutFrame(0, ConsoleFlag.LAST, ascii('whole')));
    expect(got.map((g) => g.text)).toEqual(['whole']);
    asm.push(encodeConsoleOutFrame(0, 0, ascii('x')));
    asm.reset();
    expect(asm.inFlight).toBe(false);
  });

  it('refuses a frame text over 128 bytes when encoding', () => {
    expect(() => encodeConsoleOutFrame(0, 0, new Uint8Array(129))).toThrow(RangeError);
  });
});

describe('the simulator console (a canned stand-in, not Console.cpp)', () => {
  const run = async (s: SimTransport, line: string) => {
    const p = new Promise<{ text: string; flags: ConsoleReplyFlags }>((res) => {
      const off = s.subscribeConsoleOutput((text, flags) => { off(); res({ text, flags }); });
    });
    await s.sendCommand(Command.ConsoleLine, argConsoleLine(line));
    return p;
  };

  it('help comes back whole over several frames; the denylist comes back REFUSED', async () => {
    const s = new SimTransport({ deviceId: 'aabbcc010203', scenario: 'healthy', timeScale: 1 });
    const help = await run(s, 'help');
    expect(help.text.length).toBeGreaterThan(CONSOLE_OUT_TEXT_MAX * 2);
    expect(help.text).toMatch(/^\[ *\d+\] SIMULATED BOARD/);
    expect(help.flags).toEqual({ truncated: false, refused: false, dropped: 0 });
    for (const line of ['zero force', 'ZERO   Force now', 'crash erase', 'crank dump', 'log csv']) {
      const r = await run(s, line);
      expect(r.flags.refused).toBe(true);
      expect(r.text).toMatch(/^refused: /);
    }
    const shuffled = await run(s, 'sim shuffle');
    expect(shuffled.text.split('\r\n').filter(Boolean).map((l) => l.replace(/^\[ *\d+\] /, ''))).toEqual(
      Array.from({ length: 20 }, (_, i) => `frame-test line ${i}`));
    expect((await run(s, 'sim drop')).flags.dropped).toBe(1);
    expect((await run(s, 'sim truncate')).flags.truncated).toBe(true);
    expect(await run(s, 'sim silent')).toEqual({ text: '', flags: { truncated: false, refused: false, dropped: 0 } });
    s.disconnect?.();
  });

  it('a second line while a reply is going out is answered busy, after the first, never interleaved', async () => {
    const s = new SimTransport({ deviceId: 'aabbcc010203', scenario: 'healthy', timeScale: 1 });
    const got: { text: string; flags: ConsoleReplyFlags }[] = [];
    const off = s.subscribeConsoleOutput((text, flags) => got.push({ text, flags }));
    await s.sendCommand(Command.ConsoleLine, argConsoleLine('help'));
    await s.sendCommand(Command.ConsoleLine, argConsoleLine('status'));
    await new Promise((r) => setTimeout(r, 1500));
    off();
    expect(got).toHaveLength(2);
    expect(got[0].text).toMatch(/SIMULATED BOARD/);
    expect(got[0].flags.dropped).toBe(0);
    expect(got[1].flags.refused).toBe(true);
    expect(got[1].text).toMatch(/^refused: busy/);
    s.disconnect?.();
  });
});
