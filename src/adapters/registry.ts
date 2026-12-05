import { FactoryError } from "../orchestrator/errors.ts";
import { ClaudeAdapter } from "./claude.ts";
import type { AgentAdapter, ProviderId } from "./types.ts";

/**
 * Provider id → adapter. To add Codex or Gemini later: write
 * src/adapters/<id>.ts implementing AgentAdapter and register it here.
 */
const adapters: Partial<Record<ProviderId, AgentAdapter>> = {
  claude: new ClaudeAdapter(),
};

export function getAdapter(id: ProviderId): AgentAdapter {
  const adapter = adapters[id];

  if (!adapter) {
    throw new FactoryError(
      "Fatal",
      `provider "${id}" is not connected yet. Available: ${Object.keys(adapters).join(", ")}`,
    );
  }

  return adapter;
}

export function listAdapters(): AgentAdapter[] {
  return Object.values(adapters);
}
