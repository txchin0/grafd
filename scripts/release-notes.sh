#!/usr/bin/env bash
# Prints the notes of the GitHub release for a version tag: every commit since the version tag
# before it, oldest first. Merge commits are left out, and so are the commits that only set the
# version, whose whole message is the version number.
#
#   bash scripts/release-notes.sh v0.2.1
set -euo pipefail

tag="$1"
previous_tag=$(git describe --tags --abbrev=0 --match 'v*' "$tag^" 2>/dev/null || true)

echo '## Commits'
echo
git log --no-merges --reverse --extended-regexp --invert-grep --grep='^[0-9]+\.[0-9]+\.[0-9]+$' \
  --format='- %s (%h)' "${previous_tag:+$previous_tag..}$tag"
