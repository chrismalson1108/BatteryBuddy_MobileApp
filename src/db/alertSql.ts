/**
 * The alert queries, in one place, because they are predicates about the same
 * fact and the last time they were written separately they disagreed.
 *
 * ⚠️ THE BUG THIS FILE EXISTS TO PREVENT. The dedupe asked
 * `snoozed_until IS NULL OR snoozed_until > now` and the inbox asked
 * `snoozed_until IS NULL OR snoozed_until <= now` — inverses, written in two
 * functions a hundred lines apart. For `snoozed_until = 0` the first is false
 * and the second is true, so an alert was invisible to the dedupe and visible
 * to the user simultaneously, and a fresh copy was raised on every sync. Chris
 * accumulated 49 identical "weak start" alerts in a day, one every two
 * minutes, and acknowledging them did nothing.
 *
 * Zero got in because upsertCloudAlert merged the snooze as
 * MAX(COALESCE(a,0), COALESCE(b,0)), which for two NULLs is 0 — so every alert
 * that round-tripped through the mirror came back corrupted. That is fixed at
 * source, but the durable lesson is the other one: these predicates belong
 * together where they can be read against each other, and tested against a
 * real SQLite rather than reasoned about.
 */

/** An alert the user should currently see. */
export const SQL_LIST_OPEN = `
  SELECT * FROM alerts
   WHERE acknowledged_at IS NULL
     AND resolved_at IS NULL
     AND (snoozed_until IS NULL OR snoozed_until <= ?)
   ORDER BY created_at DESC`;

/**
 * The kinds currently open (unresolved) for a vehicle, each once.
 *
 * ⚠️ IGNORES acknowledged_at AND snoozed_until, LIKE SQL_FIND_LIVE. It feeds
 * kindsToKeepOpen (domain/alerts.ts), which decides whether a CONDITION has
 * cleared - whether the user has seen it is a different question.
 */
export const SQL_LIST_OPEN_KINDS = `
  SELECT DISTINCT kind FROM alerts
   WHERE vehicle_id IS ? AND resolved_at IS NULL`;

/**
 * Is this condition already on the books for this vehicle?
 *
 * ⚠️ DELIBERATELY IGNORES acknowledged_at AND snoozed_until. It asks whether
 * the CONDITION is already recorded, not whether the user is currently being
 * shown it — those are different questions, and answering the second one here
 * is what made "Got it" re-arm the alert two minutes later. An acknowledgement
 * has to survive the condition persisting or it does not mean anything.
 */
export const SQL_FIND_LIVE = `
  SELECT id FROM alerts
   WHERE vehicle_id IS ? AND kind = ? AND resolved_at IS NULL`;

/**
 * Close every unresolved alert for a vehicle whose kind is not in the list.
 *
 * ⚠️ THE CALLER MUST HAVE ACTUALLY EVALUATED THAT VEHICLE. An empty list
 * resolves everything about it, so calling this for a vehicle whose monitor is
 * out of range would silently clear every warning it had raised.
 */
export function sqlResolveMissing(kindCount: number, evaluatedCount = 0): string {
  const inList = kindCount
    ? ` AND kind NOT IN (${Array.from({ length: kindCount }, () => '?').join(',')})`
    : '';
  // ⚠️ E46: AND ONLY KINDS THE CALLER EVALUATES. Parameters after the still-firing kinds: the evaluated kinds. With
  // none (evaluatedCount 0) the statement is the old one, which closes kinds this build has never heard of - a JS 80
  // phone closed JS 81's agm_undercharge that way (domain/alertKinds.ts).
  const scoped = evaluatedCount
    ? ` AND kind IN (${Array.from({ length: evaluatedCount }, () => '?').join(',')})`
    : '';
  return `UPDATE alerts SET resolved_at = ?
           WHERE vehicle_id IS ? AND resolved_at IS NULL${inList}${scoped}`;
}

/**
 * Adopt an alert from the mirror, keeping its id.
 *
 * ⚠️ NULLIF(...,0) ON THE SNOOZE, OR TWO NULLS BECOME 0 — the corruption
 * described at the top of this file. A snooze cannot legitimately be the
 * epoch, so collapsing 0 back to NULL is safe and is also the repair for rows
 * already damaged.
 *
 * Acknowledgement and resolution are merged MONOTONICALLY rather than
 * last-write-wins: both are one-way events, so taking the earliest non-null
 * stamp from either side needs no clock comparison and cannot resurrect
 * something already dismissed on another phone — the failure people actually
 * notice, because it looks like the dismissal did not work.
 */
export const SQL_UPSERT_CLOUD = `
  INSERT INTO alerts (id,vehicle_id,device_id,kind,severity,title,body,created_at,acknowledged_at,snoozed_until,notified_at,resolved_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
  ON CONFLICT(id) DO UPDATE SET
    acknowledged_at = COALESCE(MIN(alerts.acknowledged_at, excluded.acknowledged_at),
                               alerts.acknowledged_at, excluded.acknowledged_at),
    resolved_at     = COALESCE(MIN(alerts.resolved_at, excluded.resolved_at),
                               alerts.resolved_at, excluded.resolved_at),
    snoozed_until   = NULLIF(MAX(COALESCE(alerts.snoozed_until, 0),
                                 COALESCE(excluded.snoozed_until, 0)), 0),
    notified_at     = COALESCE(alerts.notified_at, excluded.notified_at)`;
