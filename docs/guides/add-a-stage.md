# How to add a new stage

The steps and files a new pipeline stage needs.

Using a Security stage after the task loop as an example. Security is not built yet (a ghost,
see `docs/CONTEXT.md`), so the files below do not exist.

What a role is and what a change to it hits: [the role card](../map/objects/roles/role.md).

1. `packages/assets/roles/security.md`: frontmatter (`id`, `title`,
   `inputs: [docs/04-architecture.md]`, `outputs: [docs/reports/security-report.md]`,
   `template: security-report.md`, `allowed_tools`) + instructions. No model: the agent comes
   from `packages/assets/pipelines/default.yaml` (`roles.security.agent`, else
   `defaults.agent`).
2. `packages/assets/templates/security-report.md`: the `## …` headings the validator will require.
3. `packages/core/src/role-ids.ts`: add `"security"` to `ROLE_IDS`.
4. `packages/orchestrator/src/graph/graph.ts`:
   - add `"security"` (and a gate, if any) to `NODE_NAMES`;
   - `.addNode("security", makeRoleNode("security", END))`;
   - `addConditionalEdges("security", route, DESTINATIONS)`.
5. `pick-task-node.ts`: `finishTaskLoop` returns `next: "security"` instead of `END`.
6. A new gate also needs a line in `packages/assets/pipelines/default.yaml` → `gates:`.
7. `packages/fake-agent/src/fake-claude.ts`: a canned result for the new role (an entry in
   `DOCUMENTS` for a document stage), or the end-to-end tests fail with "unknown role".
8. `apps/cli/tests/pipeline.test.ts`: a scenario that runs through the new stage.

A document stage needs no new code beyond the graph: `makeRoleNode` builds it from the role
file. A stage with its own checks (like the task stages) builds a `Stage` with its own
`validate` and `finish` and hands it to `runStage`. The CLI, runner, adapters and journal do
not need to change.
