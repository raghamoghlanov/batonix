# Agents and providers

How the orchestrator may talk to agent CLIs.

- Never require or read API keys. Child processes get an environment without them
  (`packages/core/src/child-env.ts`).
- The orchestrator talks to agent CLIs only through `AgentAdapter`
  (`packages/core/src/agent.ts`). Provider-specific code stays in
  `packages/adapters/src/<id>/<id>.ts`.
- Nodes never call `interrupt()` except the gate, discussion and pause nodes; a role node
  returns `pause` and the router sends the graph to `await_human`.
