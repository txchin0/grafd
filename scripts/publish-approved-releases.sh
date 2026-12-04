#!/usr/bin/env bash
# Publishes each drafted GitHub release whose package version npm now lists. A tag's release is
# drafted while its package waits, staged, for approval on npm (publish.yaml), and npm lists a
# version only once it is approved. Needs GH_TOKEN and GH_REPO, and package.json in the working
# directory.
set -euo pipefail

package_name=$(jq -r .name package.json)

# GitHub makes a release "Latest" when it is published unless told otherwise, so an older version
# published late would take that from a newer one. Drafts are published oldest first, and each is
# made Latest only when it is newer than the release that is.
latest_tag=$(gh release view --json tagName --jq .tagName 2>/dev/null || echo v0.0.0)

is_approved_on_npm() {
  local version="${1#v}"
  [ "$(npm view "$package_name@$version" version 2>/dev/null)" = "$version" ]
}

is_newer_than_latest() {
  [ "$1" != "$latest_tag" ] && [ "$(printf '%s\n' "$latest_tag" "$1" | sort -V | tail -n 1)" = "$1" ]
}

draft_tags=$(gh release list --limit 100 --json tagName,isDraft \
  --jq '.[] | select(.isDraft and (.tagName | startswith("v"))) | .tagName' | sort -V)

for tag in $draft_tags; do
  if ! is_approved_on_npm "$tag"; then
    echo "$tag: not approved on npm yet"
    continue
  fi
  if is_newer_than_latest "$tag"; then
    gh release edit "$tag" --draft=false --latest
    latest_tag="$tag"
  else
    gh release edit "$tag" --draft=false --latest=false
  fi
  echo "$tag: published"
done
