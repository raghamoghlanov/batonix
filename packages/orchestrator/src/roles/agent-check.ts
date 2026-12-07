import { getAdapter } from "@batonix/adapters/registry";
import type { ProviderId } from "@batonix/core/agent";
import { loadPipelineConfig, type PipelineConfig } from "@batonix/core/config";
import { BatonixError } from "@batonix/core/errors";
import { ROLE_IDS, type RoleId } from "@batonix/core/role-ids";
import { loadRole } from "./roles.ts";

/** The agent one role runs on, and what is wrong with it, if anything. */
export interface RoleAgentCheck {
  role: RoleId;
  provider: ProviderId;
  model: string;
  problem?: string;
}

type ModelLists = Map<ProviderId, Promise<string[] | undefined>>;

/**
 * Checks the agent of every role before the graph runs, so a provider that is
 * not connected or a model its CLI does not offer fails in the first second,
 * not when that role's stage comes up an hour later.
 */
export async function checkRoleAgents(
  config: PipelineConfig = loadPipelineConfig(),
): Promise<RoleAgentCheck[]> {
  const modelLists: ModelLists = new Map();
  const roles = ROLE_IDS.map((id) => loadRole(id, config));

  return Promise.all(
    roles.map(async ({ id, provider, model }) => ({
      role: id,
      provider,
      model,
      problem: await agentProblem(provider, model, modelLists),
    })),
  );
}

/** Throws Fatal naming every role whose agent cannot run. */
export async function assertRoleAgents(): Promise<void> {
  const failed = (await checkRoleAgents()).filter((check) => check.problem);

  if (failed.length === 0) return;

  const lines = failed.map(
    (check) => `  ${check.role} (${check.provider}/${check.model}): ${check.problem}`,
  );

  throw new BatonixError(
    "Fatal",
    `the pipeline gives roles agents that cannot run:\n${lines.join("\n")}`,
  );
}

/** The providers the roles run on. */
export function usedProviders(config: PipelineConfig = loadPipelineConfig()): ProviderId[] {
  return [...new Set(ROLE_IDS.map((id) => loadRole(id, config).provider))];
}

async function agentProblem(
  provider: ProviderId,
  model: string,
  modelLists: ModelLists,
): Promise<string | undefined> {
  try {
    const models = await modelsOf(provider, modelLists);

    if (!models || models.includes(model)) return undefined;
    if (models.length === 0) return `${provider} lists no models`;

    return `${provider} has no model "${model}"; it offers: ${models.join(", ")}`;
  } catch (error) {
    return describeFailure(error);
  }
}

/** "agy is not signed in: run `agy` …": the hint says what to do about it. */
function describeFailure(error: unknown): string {
  if (error instanceof BatonixError && error.hint) return `${error.message}: ${error.hint}`;

  return error instanceof Error ? error.message : String(error);
}

/** One model listing per provider, however many roles use it. */
function modelsOf(provider: ProviderId, modelLists: ModelLists): Promise<string[] | undefined> {
  const known = modelLists.get(provider);

  if (known) return known;

  const listing = Promise.resolve().then(() => getAdapter(provider).listModels());

  modelLists.set(provider, listing);

  return listing;
}
