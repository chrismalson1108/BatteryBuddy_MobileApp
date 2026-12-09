/**
 * Open everything the vehicle screen and the fleet cards can open (Details, How this is calculated, every section and
 * "About this chart"), and every drop-down of the Trips tab and the drive screen (E30, E37), so a test reads all a screen
 * can show. ⚠️ A "never prints X" assertion on a collapsed section
 * would pass because nothing rendered, so the screen tests assert on it open; the collapsed default has its own tests
 * in screens.smoke. A no-op on any other screen, and it throws on a vehicle or drive screen it cannot open.
 */
import { act, type ReactTestRenderer } from 'react-test-renderer';

/**
 * The sections every full vehicle screen has on its default view, whatever data it holds. E32 (Chris, 2026-11-10):
 * Battery and monitor lost its toggle and is always open, so it is required as a shown section instead, and Manage
 * this vehicle, the last drop-down on the screen, joins the required toggles. E52 (2026-12-05): Parked current is gone
 * (the idle draw cannot be measured), and with it vehicle-parked-toggle.
 */
const REQUIRED = ['vehicle-gauge-details-toggle', 'vehicle-technical-toggle', 'vehicle-manage-toggle'];
/** Shown in full with no toggle, so its body is on the screen before anything is pressed. */
const REQUIRED_OPEN = ['vehicle-battery'];
/**
 * And the ones nested inside a group, checked once everything is open. How this is calculated sits inside Technical
 * details since Chris's 2026-11-05 redesign; it is still required, one level further in.
 */
// E54 (Luke, 2026-12-08): Why this status, with the resistance-jump check, is one tap further inside "How sure is this?".
const REQUIRED_NESTED = ['vehicle-how-calculated-toggle', 'vehicle-status-why-toggle'];
/**
 * The drop-downs every loaded drive screen has (E37), whatever the drive: Started and Ended need the drive's story,
 * and About these numbers (inside Charge in and out) needs a caveat, so those are opened when present but not
 * required.
 */
const DRIVE_REQUIRED = ['trip-charge-toggle', 'trip-current-toggle', 'trip-route-toggle', 'trip-electrical-toggle', 'trip-starts-toggle'];
/**
 * Every screen's disclosure toggles (E46 spec B.6 item 4), so a package's new disclosures are opened by the screen
 * tests that already call openVehicleDisclosures. ⚠️ THE NAMING RULE: name every new toggle `<screen>-<thing>-toggle`;
 * a per-item toggle puts the item's id in the middle (`alerts-{id}-body-toggle`), so this matches it. A toggle named
 * otherwise is never opened here, and a "never prints X" assertion behind it passes on a collapsed screen.
 * REQUIRED, REQUIRED_OPEN, REQUIRED_NESTED and DRIVE_REQUIRED are unchanged by E46.
 */
const IS_TOGGLE = /^(vehicle|fleet-card|trips|trip|history|rests|crank|alerts|settings|diagnostics|commission)-.*-toggle$/;

const pressables = (tree: ReactTestRenderer) => tree.root.findAll((n) => typeof n.props?.testID === 'string'
  && IS_TOGGLE.test(n.props.testID) && typeof n.props?.onPress === 'function' && n.props?.accessibilityState != null);

/** The Pressable itself, not the DetailsToggle wrapping it (which has the same testID and onPress). */
export function vehicleToggle(tree: ReactTestRenderer, id: string) {
  return tree.root.findAll((n) => n.props?.testID === id && typeof n.props?.onPress === 'function' && n.props?.accessibilityState != null)[0];
}

/**
 * Whether this is the full vehicle screen: only it has the Technical details row, so "Vehicle not found" and other
 * screens pass through openVehicleDisclosures. ⚠️ E52: this was keyed on the Parked current row; when that row was
 * removed the key matched nothing and every vehicle check below went quietly off. Key it on a row every full vehicle
 * screen has, whatever its data, and keep screens.smoke's positive control (it asserts this is true) beside it.
 */
export function isFullVehicleScreen(tree: ReactTestRenderer): boolean {
  return tree.root.findAll((n) => n.props?.title === 'Technical details').length > 0;
}

export async function openVehicleDisclosures(tree: ReactTestRenderer): Promise<void> {
  const fullVehicle = isFullVehicleScreen(tree);
  if (fullVehicle) {
    for (const id of REQUIRED) {
      if (!vehicleToggle(tree, id)) throw new Error(`vehicle screen without its ${id}: its assertions would read a collapsed screen`);
    }
    for (const id of REQUIRED_OPEN) {
      if (!tree.root.findAll((n) => n.props?.testID === id).length) throw new Error(`vehicle screen without its ${id} section: its assertions would read a screen without it`);
    }
  }
  // A loaded drive (its summary card is on screen) must have its drop-downs, or its assertions read a collapsed screen.
  if (tree.root.findAll((n) => n.props?.testID === 'trip-summary').length > 0) {
    for (const id of DRIVE_REQUIRED) {
      if (!vehicleToggle(tree, id)) throw new Error(`drive screen without its ${id}: its assertions would read a collapsed screen`);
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
