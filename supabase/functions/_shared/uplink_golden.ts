/**
 * ⚠️ A SHARED LITERAL, WRITTEN IN TWO REPOSITORIES. UPLINK_JSON is, byte for
 * byte, the output of the firmware's uplink::buildJson, pinned in the firmware
 * repo's test/uplinkpayload_vectors.cpp as kUplinkJson; its Telemetry frame is
 * that suite's kTelemetryParked. If either side changes it, change both, and
 * confirm the decoded numbers in uplink.test.ts still hold.
 *
 * One copy in this repo, imported by every test that needs it: the Deno tests
 * (_shared/uplink.test.ts, device-ingest/handler.test.ts) and the app's jest
 * cross-check (__tests__/wifiUplinkCloud.test.ts), which decodes the same
 * frames with src/device/codec.ts. Test data only - no function imports it.
 */

// Verbatim kUplinkJson. Do not reformat.
export const UPLINK_JSON =
  '{"v":1,"dev":"441d644f733a","fw":"0.35.0","var":1,"seq":7,"boots":42,"up":123456000,"ep":1792687796,"sync":true,"rssi":-63,"heap":81234,"fails":0,"tel":"AtIAylsH0GnAAEAr/v86BzgDAAAk+v//TwAHbA==","raw":"Af1BAQCklkUAiJ3EMzMzP83MTD/D9Wg/rkdhP3sUbj8zM3M/7FF4P6RwfT/NzEhBAACsQVCotWogHAAACLS1ag8AAAAAQBxEAzIAAFg5REFqvERBw/VEQWgiRUEBAAAAPA8AAEDiAQAAAHDDTB0AAAAANMMgHAAAAQA0gg==","st":"AgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAYADDAAAJBfAQCcKw=="}';

/** kTelemetryParked: flags 0xd2 = AT_REST | SOC_VALID | TIME_SYNCED | CONFIG_VALID. */
export const TELEMETRY_PARKED_HEX = '02d200ca5b07d069c000402bfeff3a073803000024faffff4f00076c';

/** UPLINK_JSON's `dev`: board 441d644f733a ("733a"), as the firmware golden names it. */
export const GOLDEN_DEVICE_ID = '441d644f733a';
