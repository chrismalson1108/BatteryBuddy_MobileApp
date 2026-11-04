/**
 * Open the vehicle screen's opt-in sections (Details, How this is calculated), so a test reads everything the
 * screen can show. ⚠️ A "never prints X" assertion on a collapsed section would pass because nothing rendered,
 * so the screen tests assert on it open; the collapsed default has its own tests in screens.smoke.
 * A no-op on any other screen, and it throws on a vehicle screen it cannot open.
 */
import { act, type ReactTestRenderer } from 'react-test-renderer';

const TOGGLES = ['vehicle-gauge-details-toggle', 'vehicle-how-calculated-toggle'];

/** The Pressable itself, not the DetailsToggle wrapping it (which has the same testID and onPress). */
export function vehicleToggle(tree: ReactTestRenderer, id: string) {
  return tree.root.findAll((n) => n.props?.testID === id && typeof n.props?.onPress === 'function' && n.props?.accessibilityState != null)[0];
}

export async function openVehicleDisclosures(tree: ReactTestRenderer): Promise<void> {
  // Only the full vehicle screen has this section, so "Vehicle not found" and other screens pass through.
  if (!tree.root.findAll((n) => n.props?.title === 'Parked current').length) return;
  for (const id of TOGGLES) {
    const toggle = vehicleToggle(tree, id);
    if (!toggle) throw new Error(`vehicle screen without its ${id}: its assertions would read a collapsed screen`);
    // eslint-disable-next-line no-await-in-loop
    if (!toggle.props.accessibilityState.expanded) await act(async () => { toggle.props.onPress(); });
  }
}
