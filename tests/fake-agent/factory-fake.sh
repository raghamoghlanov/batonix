#!/bin/sh
# Runs the factory with the fake claude (tests/fake-agent/fake-claude.ts) instead of the
# real one: the whole flow, no subscription used. Fake projects live in their own
# workspace, apart from the real ones.
#
#   npm run fake                          new project from examples/mockidea.md
#   npm run fake -- path/to/idea.md       new project from another idea
#   npm run fake -- resume fake-134501    any other factory command, with the same fakes
#   FAKE_CLAUDE_SCENARIO=review-changes npm run fake
set -e

repo=$(cd "$(dirname "$0")/../.." && pwd)

export FACTORY_CLAUDE_BIN="$repo/tests/fake-agent/fake-claude.ts"
export FACTORY_WORKSPACE="${FACTORY_WORKSPACE:-${TMPDIR:-/tmp}/factory-fake-ws}"
export FAKE_CLAUDE_STATE="$FACTORY_WORKSPACE/.fake-claude"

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
echo "continue with: npm run fake -- <command> (plain factory would run the real claude)"
