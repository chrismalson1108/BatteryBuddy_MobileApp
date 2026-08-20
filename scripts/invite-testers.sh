#!/usr/bin/env bash
#
# Invite the Battery Buddy project teammates to App Store Connect and add them
# as internal TestFlight testers.
#
# Each is created with:
#   role                DEVELOPER  (the least-privileged role Apple permits for
#                                  an internal tester, alongside Marketing)
#   allAppsVisible      false      (scoped, so GoHustlr stays invisible)
#   visibleApps         Impulse Battery Buddy only
#   provisioningAllowed false      (no access to certificates or identifiers)
#
# Apple emails each person an invitation; they appear as PENDING until accepted.
set -uo pipefail
cd "$(dirname "$0")/.."
[ -f .env.local ] && { set -a; . ./.env.local; set +a; }

APP_ID=6803616454

invite() {
  local email="$1" first="$2" last="$3"
  echo "▸ Inviting $first $last <$email>"
  node scripts/asc-api.mjs POST /v1/userInvitations "$(cat <<JSON
{"data":{"type":"userInvitations","attributes":{
  "email":"$email","firstName":"$first","lastName":"$last",
  "roles":["DEVELOPER"],"allAppsVisible":false,"provisioningAllowed":false},
 "relationships":{"visibleApps":{"data":[{"type":"apps","id":"$APP_ID"}]}}}}
JSON
)" | head -20
  echo
}

invite harishkr424@gmail.com   Harish Kaushik
invite connorsoccer2@gmail.com Connor Mesiner
invite Lukevo3@gmail.com       Luke   Voelker

echo "▸ Current team roster:"
node scripts/asc-api.mjs GET '/v1/users?limit=50&fields[users]=username,roles,allAppsVisible' 2>/dev/null | python3 -c "
import sys,json
raw=sys.stdin.read()
d=json.loads(raw.split('\n',1)[1])
for u in d['data']:
    a=u['attributes']; print(f\"    {a['username']:34} {','.join(a.get('roles',[]))[:40]:42} allApps={a.get('allAppsVisible')}\")
"
echo "▸ Pending invitations:"
node scripts/asc-api.mjs GET '/v1/userInvitations?limit=50' 2>/dev/null | python3 -c "
import sys,json
raw=sys.stdin.read()
d=json.loads(raw.split('\n',1)[1])
for u in d.get('data',[]):
    a=u['attributes']; print(f\"    {a.get('email',''):34} {a.get('firstName','')} {a.get('lastName','')}  roles={','.join(a.get('roles',[]))}\")
if not d.get('data'): print('    (none)')
"
