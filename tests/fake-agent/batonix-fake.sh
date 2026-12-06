#!/bin/sh
# Runs Batonix with the fake claude (tests/fake-agent/fake-claude.ts) instead of the
# real one: the whole flow, no subscription used. Fake projects live in their own
# workspace, apart from the real ones.
#
#   npm run fake                          new project from examples/mockidea.md
#   npm run fake -- path/to/idea.md       new project from another idea
#   npm run fake -- resume fake-134501    any other batonix command, with the same fakes
#   FAKE_CLAUDE_SCENARIO=review-changes npm run fake
set -e

repo=$(cd "$(dirname "$0")/../.." && pwd)

export BATONIX_CLAUDE_BIN="$repo/tests/fake-agent/fake-claude.ts"
export BATONIX_WORKSPACE="${BATONIX_WORKSPACE:-${TMPDIR:-/tmp}/batonix-fake-ws}"
export FAKE_CLAUDE_STATE="$BATONIX_WORKSPACE/.fake-claude"

case "${1:-}" in
  "" | *.md)
    # A new run starts with fresh scenario markers, so each misbehaviour happens once again.
    rm -rf "$FAKE_CLAUDE_STATE"
    node "$repo/src/cli.ts" run "${1:-$repo/examples/mockidea.md}" --name "fake-$(date +%H%M%S)"
    ;;
  *)
    node "$repo/src/cli.ts" "$@"
    ;;
esac

echo
echo "fake agent calls: $FAKE_CLAUDE_STATE/calls.jsonl"
echo "continue with: npm run fake -- <command> (plain batonix would run the real claude)"
