/**
 * Every Jest run uses the monitors' own zone, America/Chicago (E46 spec B.4: date ticks "under fixed TZ").
 *
 * ⚠️ THIS MUST BE A globalSetup, NOT A LINE IN A TEST FILE. Jest gives each test file its own copy of process.env, so
 * `process.env.TZ = ...` inside a test never reaches V8 and the file runs in the host's zone: green on a Mac that is
 * already on Central time, red on CI (ubuntu, UTC) - which is how PR #151's first CI run failed. Set here, before the
 * workers are spawned, every worker inherits it; with --runInBand the tests run in this process, which Node re-reads TZ
 * for when it is assigned.
 */
export default async function globalSetup(): Promise<void> {
  process.env.TZ = 'America/Chicago';
}
