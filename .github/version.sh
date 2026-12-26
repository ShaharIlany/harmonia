#!/bin/bash
# The version a release builds, from its tag: v2.1.3 gives VERSION=2.1.3 to the steps after this one.
set -euo pipefail
VERSION="${GITHUB_REF_NAME#v}"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Tags look like v1.2.3, not $GITHUB_REF_NAME"; exit 1; }
echo "VERSION=$VERSION" >> "$GITHUB_ENV"
