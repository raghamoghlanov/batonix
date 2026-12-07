import { getAdapter } from "@batonix/adapters/registry";
import type { ModelOption, ProviderId } from "@batonix/core/agent";
import { loadPipelineConfig, type PipelineConfig } from "@batonix/core/config";
import { BatonixError } from "@batonix/core/errors";
import { ROLE_IDS, type RoleId } from "@batonix/core/role-ids";
import { loadRole } from "./roles.ts";

/** The agent one role runs on, and what is wrong with it, if anything. */
export interface RoleAgentCheck {
  role: RoleId;
  provider: ProviderId;
  model: string;
  effort?: string;
  problem?: string;
}

/** One listing per provider, however many roles use it. */
interface Listings {
  models: Map<ProviderId, Promise<string[] | undefined>>;
  options: Map<ProviderId, Promise<ModelOption[]>>;
}

/**
 * Checks the agent of every role before the graph runs, so a provider that is
 * not connected, or a model or effort its CLI does not offer, fails in the first
 * second, not when that role's stage comes up an hour later.
 */
export async function checkRoleAgents(
  config: PipelineConfig = loadPipelineConfig(),
): Promise<RoleAgentCheck[]> {
  const listings: Listings = { models: new Map(), options: new Map() };
  const roles = ROLE_IDS.map((id) => loadRole(id, config));

  return Promise.all(
    roles.map(async ({ id, provider, model, effort }) => ({
      role: id,
      provider,
      model,
      effort,
      problem: await agentProblem({ provider, model, effort }, listings),
    })),
  );
}

/** Throws Fatal naming every role whose agent cannot run. */
export async function assertRoleAgents(): Promise<void> {
  const failed = (await checkRoleAgents()).filter((check) => check.problem);

  if (failed.length === 0) return;

  const lines = failed.map(
    (check) => `  ${check.role} (${describeAgent(check)}): ${check.problem}`,
  );

  throw new BatonixError(
    "Fatal",
    `the pipeline gives roles agents that cannot run:\n${lines.join("\n")}`,
  );
}

/** "claude/opus, effort high". */
export function describeAgent(agent: { provider: string; model: string; effort?: string }): string {
  const effort = agent.effort ? `, effort ${agent.effort}` : "";

  return `${agent.provider}/${agent.model}${effort}`;
}

/** The providers the roles run on. */
export function usedProviders(config: PipelineConfig = loadPipelineConfig()): ProviderId[] {
  return [...new Set(ROLE_IDS.map((id) => loadRole(id, config).provider))];
}

interface RoleAgent {
  provider: ProviderId;
  model: string;
  effort?: string;
}

async function agentProblem(agent: RoleAgent, listings: Listings): Promise<string | undefined> {
  try {
    return (await modelProblem(agent, listings)) ?? (await effortProblem(agent, listings));
  } catch (error) {
    return describeFailure(error);
  }
}

async function modelProblem(
  { provider, model }: RoleAgent,
  listings: Listings,
): Promise<string | undefined> {
  const models = await once(listings.models, provider, () => getAdapter(provider).listModels());

  if (!models || models.includes(model)) return undefined;
  if (models.length === 0) return `${provider} lists no models`;

  return `${provider} has no model "${model}"; it offers: ${models.join(", ")}`;
}

/**
 * An effort is fine when an option of the model yields exactly this model and
 * effort. A model no option knows (a full Claude id) may take any effort its
 * CLI offers apart from a model id.
 */
async function effortProblem(agent: RoleAgent, listings: Listings): Promise<string | undefined> {
  const { provider, model, effort } = agent;

  if (!effort) return undefined;

  const options = await once(listings.options, provider, () => getAdapter(provider).modelOptions());
  const own = options.filter((option) => offersModel(option, model));

  if (own.length === 0 && options.some((option) => takesEffortFlag(option, effort))) {
    return undefined;
  }

  const offered = own.flatMap((option) => effortsOf(option, model));

  if (offered.includes(effort)) return undefined;
  if (offered.length === 0) return `${provider}/${model} takes no separate effort`;

  return `${provider}/${model} has no effort "${effort}"; it offers: ${offered.join(", ")}`;
}

function offersModel(option: ModelOption, model: string): boolean {
  return [undefined, ...option.efforts].some((effort) => option.choose(effort).model === model);
}

/** The efforts that run this very model with an effort flag. */
function effortsOf(option: ModelOption, model: string): string[] {
  return option.efforts.filter((effort) => {
    const choice = option.choose(effort);

    return choice.model === model && choice.effort === effort;
  });
}

function takesEffortFlag(option: ModelOption, effort: string): boolean {
  return !option.effortRequired && option.efforts.includes(effort);
}

/** "agy is not signed in: run `agy` …": the hint says what to do about it. */
function describeFailure(error: unknown): string {
  if (error instanceof BatonixError && error.hint) return `${error.message}: ${error.hint}`;

  return error instanceof Error ? error.message : String(error);
}

/** Reads a listing of a provider once, however many roles use it. */
function once<T>(
  cache: Map<ProviderId, Promise<T>>,
  provider: ProviderId,
  read: () => T | Promise<T>,
): Promise<T> {
  const known = cache.get(provider);

  if (known) return known;

  const listing = Promise.resolve().then(read);

  cache.set(provider, listing);

  return listing;
}
