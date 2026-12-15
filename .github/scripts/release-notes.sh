#!/usr/bin/env bash
# Print Markdown release notes for a tag.
#
#   release-notes.sh <tag>
#
# The body is the annotated tag's message when there is one; otherwise it is
# built from the feat/fix/perf commits since the previous v* tag. A Full
# Changelog link is appended when a previous tag exists. Needs full history
# and tags (checkout with fetch-depth: 0, and re-fetch the tag so an
# annotated tag is not flattened to a lightweight one).
set -euo pipefail

TAG="${1:?usage: release-notes.sh <tag>}"
REPO_URL="${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-mxr612/blog-studio}"

PREV="$(git describe --tags --abbrev=0 --match 'v*' "$TAG^" 2>/dev/null || true)"

BODY=""
if [ "$(git cat-file -t "$TAG")" = "tag" ]; then
  BODY="$(git tag -l --format='%(contents:subject)%0a%0a%(contents:body)' "$TAG")"
fi

if [ -z "${BODY//[[:space:]]/}" ]; then
  RANGE="$TAG"
  [ -n "$PREV" ] && RANGE="$PREV..$TAG"
  FEAT="" FIX="" PERF=""
  re='^(feat|fix|perf)(\(([^)]*)\))?!?: (.+)$'
  while IFS= read -r subject; do
    [[ "$subject" =~ $re ]] || continue
    scope="${BASH_REMATCH[3]}"
    line="- ${scope:+**$scope:** }${BASH_REMATCH[4]}"
    case "${BASH_REMATCH[1]}" in
      feat) FEAT+="$line"$'\n' ;;
      fix) FIX+="$line"$'\n' ;;
      perf) PERF+="$line"$'\n' ;;
    esac
  done < <(git log --no-merges --reverse --format='%s' "$RANGE")

  [ -n "$FEAT" ] && BODY+="### Features"$'\n\n'"$FEAT"$'\n'
  [ -n "$FIX" ] && BODY+="### Fixes"$'\n\n'"$FIX"$'\n'
  [ -n "$PERF" ] && BODY+="### Performance"$'\n\n'"$PERF"$'\n'
fi

BODY="$(printf '%s' "$BODY")"
[ -n "${BODY//[[:space:]]/}" ] && printf '%s\n\n' "$BODY"
if [ -n "$PREV" ]; then
  printf '**Full Changelog**: %s/compare/%s...%s\n' "$REPO_URL" "$PREV" "$TAG"
fi
