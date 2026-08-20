#!/usr/bin/env bash
# Fetch and decode an EAS build log.
#   ./scripts/eas-log.sh <build-id> [grep-pattern]
#
# Two traps this exists to handle:
#  - EAS surfaces "Unknown error. See logs of the <phase> build phase", which
#    names nothing. The real message is only in the log.
#  - The log has a .txt extension but is BROTLI-compressed, so reading it
#    directly shows binary garbage.
set -euo pipefail
cd "$(dirname "$0")/.."
BUILD_ID="${1:?usage: eas-log.sh <build-id> [pattern]}"
PATTERN="${2:-npm error|error:|Error:|failed|FAILED}"

npx --yes eas-cli@22 build:view "$BUILD_ID" --json 2>/dev/null > /tmp/eas_build_$$.json
URL=$(node -e "console.log(require('/tmp/eas_build_$$.json').logFiles[0])")
curl -s "$URL" -o /tmp/eas_log_$$.bin
node -e "
const fs=require('fs'), zlib=require('zlib');
const raw=fs.readFileSync('/tmp/eas_log_$$.bin');
let t; for (const f of [zlib.brotliDecompressSync, zlib.gunzipSync, (b)=>b]) {
  try { t = f(raw).toString('utf8'); break } catch {}
}
const msgs = t.split('\n').map(l => { try { return JSON.parse(l).msg ?? '' } catch { return l } });
fs.writeFileSync('/tmp/eas_log_$$.txt', msgs.join('\n'));
"
grep -iE "$PATTERN" /tmp/eas_log_$$.txt | tail -30 || echo "(no matches for: $PATTERN)"
echo "--- full log at /tmp/eas_log_$$.txt ---"
