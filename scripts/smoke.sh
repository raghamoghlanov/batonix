#!/bin/sh
# Smoke run: the whole pipeline with the REAL agents, on a cheap model and a tiny idea
# (pipelines/smoke.yaml, examples/smoke-idea.md). Uses the subscription, but little of it.
#
#   npm run smoke                          new project from examples/smoke-idea.md
#   npm run smoke -- resume smoke-134501   any other batonix command, with the smoke settings
#
# Exits non-zero when the pipeline did not finish.
set -e

repo=$(cd "$(dirname "$0")/.." && pwd)

export BATONIX_PIPELINE="$repo/pipelines/smoke.yaml"
batonix="node $repo/src/cli.ts"

case "${1:-}" in
  "")
    project="smoke-$(date +%H%M%S)"
    $batonix run "$repo/examples/smoke-idea.md" --name "$project" || true
    ;;
  *)
    $batonix "$@"
    exit
    ;;
esac

status=$($batonix status "$project" || true)

echo
echo "$status"
echo
$batonix cost "$project" || true

case "$status" in
  *"Pipeline finished"*) ;;
  *)
    echo
    echo "smoke run did not finish: npm run smoke -- status $project"
    exit 1
    ;;
esac
