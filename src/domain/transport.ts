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
