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
  return /fetch failed|network request failed|cancell?ed|timed out|timeout|connection (was )?lost|network error|load failed|socket|unreachable/i
    .test(message);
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
