import type { AgentAdapter, ProviderId } from "@batonix/core/agent";
import { BatonixError } from "@batonix/core/errors";
import { ClaudeAdapter } from "./claude.ts";

/**
 * Provider id → adapter. To add Codex or Gemini later: write
 * packages/adapters/src/<id>.ts implementing AgentAdapter and register it here.
 */
const adapters: Partial<Record<ProviderId, AgentAdapter>> = {
  claude: new ClaudeAdapter(),
};

export function getAdapter(id: ProviderId): AgentAdapter {
  const adapter = adapters[id];

  if (!adapter) {
    throw new BatonixError(
      "Fatal",
      `provider "${id}" is not connected yet. Available: ${Object.keys(adapters).join(", ")}`,
    );
  }

  return adapter;
}

export function listAdapters(): AgentAdapter[] {
  return Object.values(adapters);
}
