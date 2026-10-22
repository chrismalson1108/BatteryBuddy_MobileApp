/** Types for sharedCanon.js (plain CommonJS so the emitter runs it under node with no transpiler). */

export const FORMATS: Readonly<{
  stretches: 'bb-shared/ocvStretchVerdicts_733a/1';
  windows: 'bb-shared/ocvWindowVectors/1';
  crankR: 'bb-shared/crankRVectors/1';
  tempStuck: 'bb-shared/tempStuckVectors/1';
  railSlice: 'bb-shared/railSliceVectors/1';
  crankGate: 'bb-shared/crankGateVectors/1';
}>;
export const FILES: Readonly<Record<string, string>>;

export function sha256(text: string): string;
export function f32hex(x: number): string;
export function fromF32hex(h: string): number;
export function canonicalText(doc: { format: string } & Record<string, any>): string;
export function canonicalSha(doc: { format: string } & Record<string, any>): string;
