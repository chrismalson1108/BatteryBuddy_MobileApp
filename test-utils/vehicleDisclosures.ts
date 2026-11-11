/**
 * Open everything the vehicle screen and the fleet cards can open (Details, How this is calculated, every section and
 * "About this chart"), so a test reads all a screen can show. ⚠️ A "never prints X" assertion on a collapsed section
 * would pass because nothing rendered, so the screen tests assert on it open; the collapsed default has its own tests
 * in screens.smoke. A no-op on any other screen, and it throws on a vehicle screen it cannot open.
 */
import { act, type ReactTestRenderer } from 'react-test-renderer';

/**
 * The sections every full vehicle screen has on its default view, whatever data it holds. E32 (Chris, 2026-11-10):
 * Battery and monitor lost its toggle and is always open, so it is required as a shown section instead, and Manage
 * this vehicle, the last drop-down on the screen, joins the required toggles.
 */
const REQUIRED = ['vehicle-gauge-details-toggle', 'vehicle-technical-toggle', 'vehicle-parked-toggle', 'vehicle-manage-toggle'];
/** Shown in full with no toggle, so its body is on the screen before anything is pressed. */
const REQUIRED_OPEN = ['vehicle-battery'];
/**
 * And the ones nested inside a group, checked once everything is open. How this is calculated sits inside Technical
 * details since Chris's 2026-11-05 redesign; it is still required, one level further in.
 */
const REQUIRED_NESTED = ['vehicle-how-calculated-toggle'];
const IS_TOGGLE = /^(vehicle|fleet-card|trips|history|rests)-.*-toggle$/;

const pressables = (tree: ReactTestRenderer) => tree.root.findAll((n) => typeof n.props?.testID === 'string'
  && IS_TOGGLE.test(n.props.testID) && typeof n.props?.onPress === 'function' && n.props?.accessibilityState != null);

/** The Pressable itself, not the DetailsToggle wrapping it (which has the same testID and onPress). */
export function vehicleToggle(tree: ReactTestRenderer, id: string) {
  return tree.root.findAll((n) => n.props?.testID === id && typeof n.props?.onPress === 'function' && n.props?.accessibilityState != null)[0];
}

export async function openVehicleDisclosures(tree: ReactTestRenderer): Promise<void> {
  // Only the full vehicle screen has this section, so "Vehicle not found" and other screens pass through.
  const fullVehicle = tree.root.findAll((n) => n.props?.title === 'Parked current').length > 0;
  if (fullVehicle) {
    for (const id of REQUIRED) {
      if (!vehicleToggle(tree, id)) throw new Error(`vehicle screen without its ${id}: its assertions would read a collapsed screen`);
    }
    for (const id of REQUIRED_OPEN) {
      if (!tree.root.findAll((n) => n.props?.testID === id).length) throw new Error(`vehicle screen without its ${id} section: its assertions would read a screen without it`);
    }
  }
  // Opening a section can reveal another toggle, so look again after every press.
  for (let guard = 0; guard < 200; guard += 1) {
    const closed = pressables(tree).find((n) => n.props.accessibilityState.expanded === false);
    if (!closed) {
      if (fullVehicle) {
        for (const id of REQUIRED_NESTED) {
          if (!vehicleToggle(tree, id)) throw new Error(`vehicle screen without its ${id}: its assertions would read a collapsed screen`);
        }
      }
      return;
    }
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { closed.props.onPress(); });
  }
  throw new Error('a disclosure would not stay open');
}
