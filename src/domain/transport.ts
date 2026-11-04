/**
 * Did a request fail to REACH the server, or did the server refuse it?
 *
 * ⚠️ THE TWO DESERVE OPPOSITE RESPONSES AND ARRIVED LOOKING IDENTICAL. A
 * rejected row - a constraint, an RLS policy, a bad value - will be rejected
 * again however many times it is sent, so retrying is a loop. A transport
 * failure is the network, and the right response is to try again shortly and
 * to say nothing alarming in the meantime.
 *
 * "cancelled" is the one that actually bit. Expo ships a NATIVE fetch
 * (expo/ios/Fetch/ExpoURLSessionTask.swift), so an interrupted URLSession task
 * surfaces as:
 *
 *   fetch failed: UnexpectedException: cancelled (at ExpoModulesCore/Promise.swift:56)
 *
 * which reached a user as a Swift stack trace, in orange, on the settings
 * screen, directly above a line reading "nothing is lost". Both were true and
 * together they were alarming nonsense.
 *
 * ⚠️ PURE, AND IN domain/ RATHER THAN lib/sync.ts, SO IT CAN BE TESTED.
 * Importing sync.ts pulls in the Supabase client and AsyncStorage, which do not
 * load under jest - so a classifier living there is one no test can reach.
 */
export function isTransportFailure(message: string): boolean {
  // ⚠️ A STATEMENT TIMEOUT IS THE SERVER REFUSING THE WORK, NOT THE NETWORK.
  // Postgres 57014 "canceling statement due to statement timeout" means the
  // query was too big for the server's budget; it will be too big next time
  // too, so retrying is a loop, and the generic /timeout/ below would have
  // classed it a blip and hidden it behind "nothing is lost" (appA:APP-06).
  if (/statement timeout|57014/i.test(message)) return false;
  return /fetch failed|network request failed|cancell?ed|timed out|timeout|connection (was )?lost|network error|load failed|socket|unreachable/i
    .test(message);
}

/**
 * R6 (field data 2026-10-06): three uploads refused "JWT expired" after the
 * app sat in the background. A THIRD class, distinct from both of the above:
 * not a network blip (retrying with the same token is a loop, same as a
 * rejected row) and not a permanent rejection either (refreshing the session
 * and sending the exact same rows again succeeds). PGRST301 is PostgREST's
 * own code for it; the literal text is what the field data actually showed.
 */
export function isAuthExpiredFailure(message: string): boolean {
  return /jwt expired|pgrst301/i.test(message);
}

/**
 * A PostgREST / Postgres error that means "this table does not exist here" -
 * a migration written but not yet pushed. Moved here from lib/sync.ts (which
 * re-exports it) so a module that only reads one table need not import the
 * whole sync, and with it the store.
 */
export function isMissingRelation(e: { message?: string | null; code?: string | null } | null | undefined): boolean {
  if (!e) return false;
  return e.code === 'PGRST205' || e.code === '42P01'
    || /could not find the table|does not exist/i.test(e.message ?? '');
}

/* ------------------------------------------------------------------ *
 * Device identity: the 12-hex id versus the 4-hex advert suffix.
 *
 * ⚠️ THE SCAN RESULT'S "deviceId" IS NOT A DEVICE ID. The firmware advertises
 * 'BBUD-%02X%02X' from mac[4] and mac[5] (Ble.cpp), so what the scanner
 * strips off the name is two bytes of MAC - '96AE' - and the real id is the
 * six-byte DeviceInfo.deviceId read AFTER connecting. The connect screen
 * compared the suffix with a 12-hex id to decide whether a board was being
 * replaced; the comparison was always true, and it retired the board that had
 * just reconnected (appB:APP-ID). These keep the two shapes apart, and the
 * sync pull keeps only isDeviceId rows (12 hex), which also skips these.
 * ------------------------------------------------------------------ */

/** True only for a 12-character hex string: a real BatteryBuddy device id. */
export function isDeviceId(s: unknown): s is string {
  return typeof s === 'string' && /^[0-9a-f]{12}$/i.test(s);
}

/** True only for a 4-character hex string: the suffix of a 'BBUD-XXXX' advert. */
export function isAdvertSuffixShaped(s: unknown): s is string {
  return typeof s === 'string' && /^[0-9a-f]{4}$/i.test(s);
}

/**
 * Retire the board being replaced only when both ids are known AND differ -
 * never on a shape mismatch, and never when the "new" board is the old one.
 */
export function shouldRetireReplaced(
  replacing: string | null | undefined,
  connectedId: string | null | undefined,
): boolean {
  return replacing != null && connectedId != null && replacing !== connectedId;
}

/**
 * Which id the commissioning screen writes to: the CONNECTED board's id if
 * there is one, else the route param when it is a well-formed device id (not a
 * '96AE' suffix), else the vehicle's existing device row, else nothing.
 * expo-router hands params over as string | string[]; the first element wins.
 */
export function commissionDeviceId(
  paramId: string | string[] | null | undefined,
  activeId: string | null | undefined,
  existingId: string | null | undefined,
): string | null {
  if (activeId) return activeId;
  const p = Array.isArray(paramId) ? paramId[0] : paramId;
  if (isDeviceId(p)) return p;
  return existingId ?? null;
}


/**
 * Should a device row from the mirror replace the one on this phone?
 *
 * ⚠️ DEVICES WERE THE ONLY SYNCED TABLE WITH NO LAST-WRITE-WINS RULE. Vehicles
 * and batteries both compare updated_at before overwriting; the device pull
 * overwrote unconditionally, and upsertDevice COALESCEs, so any non-null cloud
 * value always won.
 *
 * The symptom was a firmware version that would not move. Reflash a board to
 * 0.7.0, connect, and the connect path writes 0.7.0 locally — then the next
 * cloud pull, two minutes later, puts the stale 0.4.0 back. Live diagnostics
 * reads the characteristic directly and said 0.7.0 while every stored view
 * said 0.4.0, which reads as the app being wrong about hardware it is looking
 * straight at.
 *
 * last_seen_at is the freshness marker: whichever phone saw the device most
 * recently is the one that knows what firmware it runs. Ties go to the remote
 * so a restore onto a fresh install still works — with no local row there is
 * nothing to lose, and equal timestamps mean the same observation.
 */
export function remoteDeviceIsFresher(
  remote: { last_seen_at?: number | null } | null | undefined,
  local: { last_seen_at?: number | null } | null | undefined,
): boolean {
  if (!local) return true;
  if (!remote) return false;
  return (remote.last_seen_at ?? 0) >= (local.last_seen_at ?? 0);
}
