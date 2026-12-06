#!/bin/sh
# Smoke run: the whole pipeline with the REAL agents, on a cheap model and a tiny idea
# (packages/assets/pipelines/smoke.yaml, apps/cli/examples/smoke-idea.md). Uses the subscription, but little of it.
#
#   pnpm smoke                             new project from apps/cli/examples/smoke-idea.md
#   pnpm smoke resume smoke-134501         any other batonix command, with the smoke settings
#
# Exits non-zero when the pipeline did not finish.
set -e

app=$(cd "$(dirname "$0")/.." && pwd)
repo=$(cd "$app/../.." && pwd)

# pnpm runs the script in apps/cli: relative paths in the arguments are the caller's.
cd "${INIT_CWD:-.}"

export BATONIX_PIPELINE="$repo/packages/assets/pipelines/smoke.yaml"
batonix="node $app/src/cli.ts"

case "${1:-}" in
  "")
    project="smoke-$(date +%H%M%S)"
    $batonix run "$app/examples/smoke-idea.md" --name "$project" || true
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
    echo "smoke run did not finish: pnpm smoke status $project"
    exit 1
    ;;
esac
