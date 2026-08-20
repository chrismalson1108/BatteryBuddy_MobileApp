/**
 * One-shot channel for handing a barcode result back from the scanner screen to
 * whichever screen pushed it. expo-router has no return-value mechanism, and
 * putting a transient scan into global app state would leave it lying around to
 * be re-applied on the next mount.
 */

import type { BarcodeReading } from '../domain/batteryCatalog';

type Listener = (r: BarcodeReading) => void;

let pending: Listener | null = null;

export function awaitScan(cb: Listener) { pending = cb; }
export function deliverScan(r: BarcodeReading) {
  const cb = pending;
  pending = null;
  cb?.(r);
}
export function cancelScan() { pending = null; }
