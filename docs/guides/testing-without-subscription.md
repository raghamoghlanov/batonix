# Testing without a subscription

How to run the whole pipeline without spending the subscription (the fake agent), and how to
run it cheaply with real agents (the smoke run).

A real `batonix run` spends many agent runs. To test the orchestrator itself, the
end-to-end tests replace the agent CLI:

- `BATONIX_CLAUDE_BIN` tells `ClaudeAdapter` which binary to start. The tests point it at
  `packages/fake-agent/src/fake-claude.ts` (exported as `FAKE_CLAUDE_BIN` by
  `@batonix/fake-agent`), an executable script that accepts the same arguments as
  `claude -p`.
- The fake finds the role from the `# Role: …` line of `--append-system-prompt`, writes a
  canned result into its working directory (filled templates, the Product Strategist's
  draft and a reply with a question, two tasks: a setup task and a
  feature, a shell-script "test", the implementation, a review), and prints stream-json
  events like claude does.
- It logs every call to `$FAKE_CLAUDE_STATE/calls.jsonl` (role, folder, prompt, session id,
  `--resume` or not, `--model`, `--effort`), so a test can check what each agent was asked
  and on which model and effort. `--help` prints the `--effort` lines of `claude --help`,
  which `modelOptions()` reads when a role has an effort.
- `FAKE_CLAUDE_SCENARIO` turns on misbehaviours, each happening once: `review-changes`
  (the first review asks for changes), `developer-incomplete` (the first feature is not
  implemented, so its test fails), `architect-rate-limit` (the Architect hits a limit),
  `designer-credits` (the Designer fails with "Credit balance is too low"),
  `business-analyst-over-budget` / `product-strategist-over-budget` (that role reports the
  5-hour window 95% used),
  `tech-lead-too-many-tasks` (the Tech Lead writes a third task; its retry removes it).
- Every successful run reports the same usage (0.25 API-$, 3 turns, 100 output tokens) and
  limit windows (Claude 5h 10%, Claude 7d 20%), so tests can count.

The fake stands in for `claude` only. The Antigravity adapter is covered by
`packages/adapters/tests/antigravity-adapter.test.ts`, which replays the events of a
recorded real `agy` run and checks the command line, the permission rules, the quota
windows and the failure classes. The shared `CliAdapter.run()` (log file, timeout, missing
binary, exit code, failure classes, `readLog`) is covered by
`packages/adapters/tests/cli-adapter.test.ts` with a small test stream and a shell script
standing in for the CLI.
`batonix configure` is covered by `apps/cli/tests/configure.test.ts`: a scripted
`Prompter` answers the questions against mocked adapters, and the test reads back the
`config.yaml` it wrote (`$BATONIX_CONFIG` in a temp folder).

`apps/cli/tests/pipeline.test.ts` runs the real graph, runner, SQLite, git and worktrees with it:

| Scenario | What it proves |
|---|---|
| happy path | the stages run in order, both tasks are merged, the worktree is removed |
| idea discussion | `--discuss` starts with the Product Strategist and stops with its reply; an answer continues the **same** session with the answer in the prompt; accepting runs the BA and the rest |
| `review-changes` | the reviewer's findings reach the **same** developer session (`--resume`, revision prompt) |
| `developer-incomplete` | a failed `test` command comes back to the developer as a validation problem |
| `architect-rate-limit` | the graph pauses with `rate_limit` and finishes after `continue` |
| `designer-credits` | missing usage credits pause the graph with a hint instead of a reset time |
| usage ledger | every agent run is one line in `usage.jsonl`, in stage order, with the right totals |
| `business-analyst-over-budget` | the next stage does not start: a `rate_limit` pause that names the budget |
| `product-strategist-over-budget` | over the budget the idea discussion prints the budget and takes no answer |
| pipeline brief | the `brief` of the pipeline is in the prompt of every new session |
| `tech-lead-too-many-tasks` | more tasks than `max_tasks` send the Tech Lead back (same session, quality prompt) |

The test pipeline sets `max_tasks: 2` and a `brief`, the guards a smoke run relies on, and
`transient_retries: 0`, so a crashing fake fails the test at once
instead of waiting through the backoff. The whole file runs in a few seconds.

To run the flow by hand with the fake, `pnpm fake` calls `apps/cli/scripts/fake.sh`.
It sets `BATONIX_CLAUDE_BIN`, a separate workspace (`$TMPDIR/batonix-fake-ws` unless
`BATONIX_WORKSPACE` is set), `FAKE_CLAUDE_STATE` inside it, and `BATONIX_PIPELINE` to
`apps/cli/scripts/fake.yaml`: the default settings with `defaults.agent: claude/sonnet`
and no role agents, so every role runs on the fake `claude` (there is no fake `agy`). The
end-to-end tests write their own pipeline the same way. `apps/cli/tests/pipelines.test.ts`
checks every pipeline in the repo: each gives every role an agent, the default one runs
the Reviewer on Gemini, smoke stays on cheap models, fake stays on Claude. Without arguments, or with an
idea file, it starts a new project `fake-HHMMSS` with fresh scenario markers; any other
arguments are passed to `batonix` with the same environment (`pnpm fake approve
fake-134501`). Relative paths in the arguments are read from the folder `pnpm` was called
in. `FAKE_CLAUDE_SCENARIO` works here too.

## Smoke run: real agents, cheap and small

To see the real agents go through the whole pipeline without spending much,
`pnpm smoke` (`apps/cli/scripts/smoke.sh`) runs `apps/cli/examples/smoke-idea.md` (an HTTP
service with one endpoint, `GET /greet?name=…`) with `BATONIX_PIPELINE` set to
`packages/assets/pipelines/smoke.yaml`:

- `defaults.agent: claude/haiku` for every role (give one `{ agent: claude/sonnet }` there
  if haiku cannot finish it), except the Reviewer on `antigravity/gemini-4-neon-low`, as
  in the default pipeline but cheaper;
- no gates, `max_attempts: 2`, `transient_retries: 1`, `review_rounds: 1`, short timeouts;
- its own workspace, `~/batonix-smoke-ws`;
- guards against agents growing the idea: the idea itself lists hard limits; `brief` repeats
  "smallest thing, nothing more" in every stage's prompt (the Architect and Tech Lead never
  read the idea); `max_tasks: 2` makes more tasks a validation failure.

After the run the script prints `batonix status` and `batonix cost` and exits non-zero if
the pipeline did not finish. Other arguments go to `batonix` with the same settings
(`pnpm smoke resume smoke-134501`). It spends the subscription, so the tests never
run it; `packages/orchestrator/tests/roles.test.ts` only checks that `smoke.yaml` is valid.
