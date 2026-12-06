#!/bin/sh
# Runs Batonix with the fake claude (packages/fake-agent/src/fake-claude.ts) instead of the
# real one: the whole flow, no subscription used. Fake projects live in their own
# workspace, apart from the real ones.
#
#   pnpm fake                             new project from apps/cli/examples/mockidea.md
#   pnpm fake path/to/idea.md             new project from another idea
#   pnpm fake resume fake-134501          any other batonix command, with the same fakes
#   FAKE_CLAUDE_SCENARIO=review-changes pnpm fake
set -e

app=$(cd "$(dirname "$0")/.." && pwd)
repo=$(cd "$app/../.." && pwd)

# pnpm runs the script in apps/cli: relative paths in the arguments are the caller's.
cd "${INIT_CWD:-.}"

export BATONIX_CLAUDE_BIN="$repo/packages/fake-agent/src/fake-claude.ts"
# Every role on Claude: the default pipeline runs the Reviewer on the real agy.
export BATONIX_PIPELINE="$app/scripts/fake.yaml"
export BATONIX_WORKSPACE="${BATONIX_WORKSPACE:-${TMPDIR:-/tmp}/batonix-fake-ws}"
export FAKE_CLAUDE_STATE="$BATONIX_WORKSPACE/.fake-claude"

case "${1:-}" in
  "" | *.md)
    # A new run starts with fresh scenario markers, so each misbehaviour happens once again.
    rm -rf "$FAKE_CLAUDE_STATE"
    node "$app/src/cli.ts" run "${1:-$app/examples/mockidea.md}" --name "fake-$(date +%H%M%S)"
    ;;
  *)
    node "$app/src/cli.ts" "$@"
    ;;
esac

echo
echo "fake agent calls: $FAKE_CLAUDE_STATE/calls.jsonl"
echo "continue with: pnpm fake <command> (plain batonix would run the real claude)"
