#!/bin/bash
# A Harmonia for the UI tests to pair with: canned teammates (no Claude runs), the made-up channels of the README's
# screenshots, phone access on, and everything it writes in the folder you give. It stays in the background; its
# process id is in <folder>/pid and its log in <folder>/server.log.
#
#   iosapp/Tests/stub-mac.sh <folder>
#
# Exit code 3: this checkout's server has no phone access yet.
set -euo pipefail
cd "$(dirname "$0")/../.."
DIR="$1"
MAC="http://127.0.0.1:4776"
mkdir -p "$DIR/home"
python3 docs/screenshots/demo-data.py "$DIR/data"

env HARMONIA_STUB=1 HARMONIA_USER=Alex HARMONIA_DATA="$DIR/data" HOME="$DIR/home" PORT=4776 HARMONIA_MOBILE_PORT=4777 \
  nohup bun server.ts >"$DIR/server.log" 2>&1 &
echo $! > "$DIR/pid"
for _ in $(seq 1 60); do curl -fs "$MAC/api/state" >/dev/null && break; sleep 1; done
curl -fs "$MAC/api/state" >/dev/null || { cat "$DIR/server.log"; echo "The stub Harmonia didn't start."; exit 1; }

[ "$(curl -s -o /dev/null -w '%{http_code}' "$MAC/api/mobile")" = 200 ] || { echo "No phone access in this server."; exit 3; }
curl -fsS -X POST "$MAC/api/mobile/on" -H "Origin: $MAC" -H 'Content-Type: application/json' -d '{"on":true}' >/dev/null
curl -fsS http://127.0.0.1:4777/mobile/hello; echo
