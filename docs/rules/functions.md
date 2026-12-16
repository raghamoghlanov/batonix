# Writing functions

How code in this repo is shaped. The code must be easy to read top to bottom by a human.

- **Short functions.** Aim for at most ~40 lines. When a function does several things,
  split it into helpers whose names say what each step does
  (`prepareStage`, `runAgentOnce`, `reactToError`, `completeStage`).
- **Shallow nesting.** At most two levels of nested blocks inside a function. Use early
  `return` / `continue` instead of `else` chains; move inner blocks into helpers.
- **One level of abstraction per function.** A top-level function reads like a plan of
  named steps; the details live in the helpers.
- **Blank lines between logical blocks**: after guard clauses, before `return`, around
  loops and multi-line statements, between declarations and actions. Biome cannot add
  them, so add them yourself; Biome keeps them.
- **Names over comments.** Prefer a well-named helper or variable to a comment that
  explains a block. Keep comments for the *why*, not the *what*.
- **Name what a value is.** For example, a graph node name is a node, not a state:
  `nextNode`, not `nextState`.
