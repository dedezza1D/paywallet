#!/usr/bin/env bash
# Rolls out a commit of main: checks out its Compose file and starts the images built from it.
# Usage: deploy.sh <first 12 characters of the commit>, or the same value as the deploy key's SSH command.
set -euo pipefail

home=/opt/paywallet
repo="$home/repo"

main() {
  local tag="${SSH_ORIGINAL_COMMAND:-${1:-}}"
  if [[ ! "$tag" =~ ^[0-9a-f]{12}$ ]]; then
    echo "usage: deploy.sh <first 12 characters of a commit on main>" >&2
    return 2
  fi

  git -C "$repo" fetch --quiet origin main
  local commit
  commit=$(git -C "$repo" rev-parse --verify --quiet "$tag^{commit}") || { echo "unknown commit $tag" >&2; return 1; }
  git -C "$repo" merge-base --is-ancestor "$commit" origin/main || { echo "$tag is not on main" >&2; return 1; }
  git -C "$repo" checkout --quiet --detach "$commit"

  export TAG="$tag"
  local compose=(docker compose --project-directory "$repo/deploy/vm" -f "$repo/deploy/vm/compose.yml"
                 --env-file "$home/.env")
  "${compose[@]}" pull --quiet
  "${compose[@]}" up -d --remove-orphans --wait --wait-timeout 300
  echo "$tag" > "$home/deployed"
  "${compose[@]}" ps
}

# On one line so bash has read all of it before the checkout above replaces this file.
{ main "$@"; exit $?; }
