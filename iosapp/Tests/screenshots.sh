#!/bin/bash
# Takes the pictures out of a UI test's results: iosapp/Tests/screenshots.sh build/ios/ui.xcresult <folder>
set -euo pipefail
rm -rf "$2"
xcrun xcresulttool export attachments --path "$1" --output-path "$2" >/dev/null
python3 - "$2" <<'PY'
import json, pathlib, re, sys
folder = pathlib.Path(sys.argv[1])
for test in json.loads((folder / "manifest.json").read_text()):
    for a in test["attachments"]:
        file = folder / a["exportedFileName"]
        # "5 chat_0_4F1C….png" is what xcresulttool makes of the name "5 chat".
        name = re.sub(r"_\d+_[0-9A-Fa-f-]{36}(?=\.\w+$)", "", a.get("suggestedHumanReadableName") or file.name)
        if file.exists() and not (folder / name).exists(): file.rename(folder / name)
        print(name)
(folder / "manifest.json").unlink()
PY
