/// <reference types="node" />
/**
 * E46 P7's string inventory: every screen, at 390 and 1032 with every disclosure open, and every string it prints
 * (spec C.8 P7 step 2; the E30/E37 method). Used by __tests__/e46StringInventory.test.ts, which holds the jest.mocks.
 *
 * ⚠️ THE SAME FILE RUNS ON 3f57e5b AND ON THIS TREE, OR THE COMPARISON MEANS NOTHING. The committed "before"
 * (__tests__/fixtures/e46_strings_before.json) came from a detached worktree of 3f57e5b with this file and the test copied
 * in, so nothing here may use what E46 added (test-utils/window.ts, the wide disclosure regex, a new testID): the window
 * is set on Dimensions directly, and a disclosure is anything pressable with accessibilityState.expanded === false.
 *
 * The clock is fixed before any module loads (the test's fake timers), so "Updated X ago", "Today" and the fixture's own
 * NOW are the same on every run. All data is made up; the fixture board's id is replaced by {board} in what is kept.
 */
import React from 'react';
import TestRenderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

/** 2026-12-02 18:00:00Z: noon in Chicago. */
export const FIXED_S = Date.UTC(2026, 11, 2, 18, 0, 0) / 1000;
export const WIDTHS = { phone: [390, 844], ipad: [1032, 1376] } as const;

export interface SceneStrings { text: string[]; chart: string[] }
export interface Scene {
  name: string;
  route: string;
  params?: Record<string, string>;
  /** Runs with nothing mounted, after the fixture was reset. */
  setup?: () => void | Promise<void>;
  /** After mount, before the disclosures are opened (a step, a tab). */
  go?: (tree: ReactTestRenderer) => Promise<void>;
  /** A named export to render instead of the default, with props. */
  el?: (mod: any) => React.ReactElement;
  /** Not on 3f57e5b at all (a new screen): no before to compare. */
  isNew?: true;
}

/** SVG and text host names, for what is a chart's and what is the page's. */
const SVG_TEXT = /^RNSVG(Text|TSpan)$/;

export function setWindowTo([width, height]: readonly [number, number]): void {
  const w = { width, height, scale: 2, fontScale: 1 };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('react-native/Libraries/Utilities/Dimensions').default.set({ window: w, screen: { ...w } });
}

export async function settle(n = 10): Promise<void> {
  for (let i = 0; i < n; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
}

const isHost = (n: ReactTestInstance) => typeof n.type === 'string';
function joined(n: ReactTestInstance | string): string {
  return typeof n === 'string' ? n : n.children.map(joined).join('');
}

/** Every string on the screen: each outermost Text (an inline bold run is one sentence), a field's placeholder, chart text. */
export function stringsOf(tree: ReactTestRenderer, deviceId: string): SceneStrings {
  const clean = (s: string) => s.replace(/[\s  ]+/g, ' ').trim().split(deviceId).join('{board}')
    .split(deviceId.slice(-4).toUpperCase()).join('{BOARD}').split(deviceId.slice(-4)).join('{board4}')
    // The build number moves with every update and is nobody's copy change.
    .replace(/\d+\.\d+\.\d+ \(build \d+\)/, '{version}');
  const text = new Set<string>();
  const chart = new Set<string>();
  const inText = (n: ReactTestInstance) => {
    for (let p = n.parent; p; p = p.parent) if (isHost(p) && (p.type as unknown) === 'Text') return true;
    return false;
  };
  for (const n of tree.root.findAll(isHost)) {
    const type = n.type as unknown as string;
    if (type === 'Text' && !inText(n)) text.add(clean(joined(n)));
    if (type === 'TextInput' && typeof n.props.placeholder === 'string') text.add(clean(`[field] ${n.props.placeholder}`));
    if (SVG_TEXT.test(type) && typeof n.props.content === 'string') chart.add(clean(n.props.content));
  }
  text.delete(''); chart.delete('');
  return { text: [...text].sort(), chart: [...chart].sort() };
}

/** Opens every closed disclosure, again after each press (one can reveal another). */
export async function openAll(tree: ReactTestRenderer): Promise<void> {
  for (let guard = 0; guard < 300; guard += 1) {
    const closed = tree.root.findAll((n) => typeof n.props?.onPress === 'function' && n.props?.accessibilityState?.expanded === false
      && !n.props?.disabled)[0];
    if (!closed) return;
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { closed.props.onPress({ stopPropagation() {} }); });
    if (guard % 10 === 9) await settle(2); // eslint-disable-line no-await-in-loop
  }
  throw new Error('a disclosure would not stay open');
}

/** Presses the control with this label: a Button's `label`, else a Pressable whose own text reads exactly it. */
export async function pressLabel(tree: ReactTestRenderer, label: string | RegExp): Promise<void> {
  const is = (x: string) => (typeof label === 'string' ? x === label : label.test(x));
  const can = tree.root.findAll((n) => typeof n.props?.onPress === 'function');
  const hit = can.find((n) => is(String(n.props.label ?? ''))) ?? can.filter((n) => is(joined(n).trim())).pop();
  if (!hit) throw new Error(`nothing to press called ${label}`);
  await act(async () => { await hit.props.onPress(); });
  await settle();
}

/** Mounts a scene at a width, opens everything, reads it, unmounts. */
export async function readScene(s: Scene, size: readonly [number, number], ctx: {
  reset: () => void; setParams: (p: Record<string, string>) => void; deviceId: string;
}): Promise<SceneStrings> {
  setWindowTo(size);
  ctx.reset();
  await s.setup?.();
  ctx.setParams(s.params ?? {});
  const mod = require(s.route);
  const el = s.el ? s.el(mod) : React.createElement(mod.default);
  let tree!: ReactTestRenderer;
  await act(async () => { tree = TestRenderer.create(el); });
  await settle();
  await s.go?.(tree);
  await openAll(tree);
  await settle();
  const out = stringsOf(tree, ctx.deviceId);
  await act(async () => { tree.unmount(); });
  return out;
}
