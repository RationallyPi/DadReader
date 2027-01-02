#!/bin/sh
# Publishes the Mac app that GitHub built and tested, so the Update button finds it.
# Usage: release.sh <actions run id> <notes file>
# Needs the signing key. Without it, installed apps refuse the update, so keep a backup.
set -eu
run=$1 notes=$(realpath "$2") key=${DADREADER_KEY:-$HOME/.tauri/dadreader.key}
cd "$(dirname "$0")/.."
commit=$(gh run view "$run" --json headSha,jobs --jq '. as $r
  | [.jobs[] | select(.conclusion == "success").name]
  | select(contains(["Engine (Linux)", "Mac app (macos-26)"])) | $r.headSha')
[ -n "$commit" ] || { echo "Run $run did not pass." >&2; exit 1; }
version=$(git show "$commit:app/package.json" | python3 -c 'import json,sys; print(json.load(sys.stdin)["version"])')
dir=$(mktemp -d)
gh run download "$run" -n DadReader-macos-26 -D "$dir"
mv "$dir"/*.dmg "$dir/DadReader.dmg"
base=https://github.com/RationallyPi/DadReader/releases/download/v$version
scripts/sign-update.sh "$dir/DadReader.app.tar.gz" "$version" "$base/DadReader.app.tar.gz" "$key" > "$dir/latest.json"
gh release create "v$version" --target "$commit" --title "DadReader $version" --notes-file "$notes" \
  "$dir/DadReader.dmg" "$dir/DadReader.app.tar.gz" "$dir/latest.json"
