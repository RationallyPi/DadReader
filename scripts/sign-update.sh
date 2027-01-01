#!/bin/sh
# Signs an app archive and prints the latest.json that the Update button reads.
# Usage: sign-update.sh <DadReader.app.tar.gz> <version> <download url> <private key file>
set -eu
archive=$(realpath "$1") version=$2 url=$3 key=$4
(cd "$(dirname "$0")/../app" &&
  npx tauri signer sign -f "$key" -p "" --app-version "$version" "$archive" >/dev/null)
python3 - "$archive.sig" "$version" "$url" <<'PY'
import datetime, json, sys
signature, version, url = open(sys.argv[1]).read().strip(), *sys.argv[2:]
now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
platforms = {"darwin-aarch64": {"signature": signature, "url": url}}
print(json.dumps({"version": version, "pub_date": now, "platforms": platforms}, indent=2))
PY
