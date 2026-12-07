# Roadmap

Where Batonix is and where it is going. The order of the later sections is not fixed:
feedback and real runs will move items up or down.

## ✅ 0.1: Idea to merged code on Claude Code (done)

- The `AgentAdapter` interface and its Claude Code implementation (headless `claude -p`,
  stream-json, sessions, error classification). API keys are never read and are stripped
  from the agents' environment.
- A LangGraph state machine with SQLite checkpoints and human gates through `interrupt()`.
- Document stages: Business Analyst (PRD), Designer (UX spec), Data Analyst (data model),
  Architect (architecture), Tech Lead (task files with dependencies). Each document is
  validated against its template and retried with feedback.
- Gates: `prd` and `arch` (on by default), `tasks` (off by default).
- The task loop: one task at a time, each on its own branch in its own git worktree. QA
  writes failing tests, the Developer makes them pass, and a Reviewer on another model
  approves the task or sends it back. Batonix runs the product's own install, check and
  test commands to decide when a task is done. Approved tasks are merged with `--no-ff`.
- Two-level resume: the graph continues from its last checkpoint, and an interrupted stage
  continues the same agent session (or resets git to before the stage).
- Pauses for rate limits, expired logins and blocked stages, with `resume` and `abort`.
- Usage and cost: a ledger of tokens, API-equivalent dollars and limit usage per agent run,
  `batonix cost`, and a budget stop before a subscription window runs out.
- Testing without a subscription: end-to-end tests of the whole graph with a fake agent,
  `pnpm fake`, and a cheap real-agent `pnpm smoke`.

## 🚧 0.2: Verification and security (next)

- [ ] A final verification stage: the full test suite and end-to-end checks on the merged
      product.
- [ ] Security scanners: semgrep, gitleaks, osv-scanner.
- [ ] A Security role: an LLM review against OWASP ASVS that writes `security-report.md`.
- [ ] A final merge gate.
- [ ] Open a pull request through `gh` when the product repo has a remote.
- [ ] Check with live runs the pause on a real subscription limit and on an expired login.

## 0.3: More providers

- [ ] A Codex CLI adapter (`codex exec --json`).
- [x] An Antigravity CLI adapter (`agy --print --output-format stream-json`; the Gemini CLI became the Antigravity CLI).
- [ ] A provider router: assign roles to providers in the pipeline yaml, and fall back to
      another provider when one hits its limit.
- [ ] A Reviewer on a different provider from the Developer, not only a different model.

## Later

- [ ] Parallel tasks: run independent tasks from the dependency graph at the same time.
- [ ] Triage of review findings into new task files through the Tech Lead.
- [ ] Export runs to self-hosted [Langfuse](https://langfuse.com): a trace per run, a span
      per stage or task, a generation per agent run with tokens and cost. Optionally Claude
      Code's built-in OpenTelemetry.
- [ ] LangGraph Studio support (`langgraph.json`): look at the graph and go back to an
      earlier checkpoint.
- [ ] A web dashboard for runs, gates and cost.
- [ ] Agents through ACP (Agent Client Protocol).
- [ ] A Docker sandbox for agents.
- [ ] An eval suite: a set of ideas and a way to compare pipeline versions on them.

## Ideas under discussion

Not decided yet. Open an issue if you want one of these, or have your own.

- [ ] Custom roles and pipelines without forking: look for overrides in the project folder
      or `~/.config/batonix/` before the built-in `roles/`, `templates/` and `pipelines/`.
- [ ] `batonix init`: writes a starter `idea.md` and asks a few questions to fill it in.
- [ ] Continue an existing product: add a new feature to a repo Batonix built earlier,
      starting from a short change request instead of a full idea.
- [ ] A Homebrew formula.
