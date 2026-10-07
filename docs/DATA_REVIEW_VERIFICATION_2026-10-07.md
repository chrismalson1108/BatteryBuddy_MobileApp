# Data-review implementation verification — 2026-10-07

## Starting state and plan

The retry started from app main `0b70838`, already containing review commits
`e4c2f9b` / `48d4b71` and the five app fixes. Do not reimplement or remerge
those commits. Independently rerun their tests and inspect the actual code.
No app publication, firmware flash/OTA, or production writes are authorized.

- Audit OCV selection, SOH admission and alternator alerts across store,
  domain and detail-screen callers; replay field-shaped inputs and failures.
- Audit BLE radio readiness and its subscription cleanup, connection deadline
  and scan neighbors. Strengthen mocks to model real adapter state emission.
- Audit JWT retry across every push/pull, including deletion tombstones and
  refresh failure. A found gap: tombstone update errors are ignored outside
  the failure list, so an expired JWT on deletion never triggers the new
  retry. Add a regression first, collect failures without clearing pending
  deletion, and verify retry-once and non-auth failure behavior. Preserve
  owner/RLS and watermark guards; no credentials or live requests in tests.
- Inspect firmware lost-sample counting, restart history and physical zero
  procedure; change only proven defects. Live serial evidence is not available
  in this session; do not infer a loss count from a flag or loosen rejection
  criteria without evidence.
- Verify R4 documentation against fab BOM and actual schematic, checking
  R5/R8/R9 neighbors without changing the circuit.
- Stage JS build 48 locally, run all app tests/typecheck plus relevant host
  firmware and hardware tests, record exact commits and remaining blockers.

## Results

### BLE and sync (parent lane)

- Existing BLE fix `cd1168e` verified with a fake matching ble-plx's
  asynchronous emit-current-state behavior. Added Resetting recovery, all
  terminal transitions, listener cleanup, timeout/late-event exclusion and
  retry-after-timeout cases. Existing bulk transfer and connect-error teardown
  regressions also pass. No production BLE behavior change in this follow-up.
- Found and fixed adjacent JWT gap: deletion tombstone errors previously
  bypassed the failure list and were silently reported successful. Four new
  regressions failed before the fix and passed after it (expiry recovery,
  repeated expiry, RLS rejection, failed refresh). Pending deletions survive
  refusal and cannot be restored by the pull. Refresh stays bounded to once;
  RLS refusal does not refresh. Existing owner/watermark behavior unchanged.
- Targeted run: 4 suites / 49 tests pass (jwtExpiredRetry, blePoweredOnWait,
  bleTransportRecovery, syncTransport).
- Build constant staged to 48; this is not publication or installation.

Other lanes and final full-suite results pending.
