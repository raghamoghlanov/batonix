import { emitKeypressEvents } from "node:readline";
import { listAdapters } from "@batonix/adapters/registry";
import type { ModelOption, ProviderId } from "@batonix/core/agent";
import {
  type AgentRef,
  loadPipelineConfig,
  type PipelineConfig,
  parseAgentRef,
  resetPipelineConfigCache,
} from "@batonix/core/config";
import { BatonixError } from "@batonix/core/errors";
import { bold, dim, green, yellow } from "@batonix/core/progress";
import { ROLE_IDS, type RoleId } from "@batonix/core/role-ids";
import {
  type AgentAnswer,
  type ConfigAnswers,
  saveUserConfig,
  userConfigFile,
} from "@batonix/core/user-config";
import { describeAgent } from "@batonix/orchestrator/agent-check";
import { checkbox, confirm, input, select } from "@inquirer/prompts";

/**
 * `batonix configure`: asks for the workspace, the agent (provider, model,
 * effort) of the default and of each role, and the gates, then saves what
 * differs from the bundled default.yaml to ~/.batonix/config.yaml. The models
 * and efforts come from the agent CLIs themselves (`AgentAdapter.modelOptions`).
 *
 * Nothing is written before the human picks "Save" at the end: Ctrl+C, Ctrl+D
 * or Esc at any question, or "Quit without saving", leave the file as it was.
 */

export interface Choice<T> {
  name: string;
  value: T;
}

/** The questions the walk-through asks; tests answer them from a script. */
export interface Prompter {
  select<T>(message: string, choices: Choice<T>[], defaultValue?: T): Promise<T>;
  input(message: string, defaultValue?: string): Promise<string>;
  checkbox<T>(message: string, choices: Array<Choice<T> & { checked: boolean }>): Promise<T[]>;
  confirm(message: string, defaultValue: boolean): Promise<boolean>;
}

/** The human left the walk-through (Ctrl+C, Ctrl+D, Esc); nothing is saved. */
export class ConfigureCancelled extends Error {
  constructor() {
    super("configure cancelled");
    this.name = "ConfigureCancelled";
  }
}

/** How the walk-through ended. */
export type ConfigureOutcome = "saved" | "discarded" | "cancelled";

/** What every part of the walk-through works with; `answers` starts as the current settings. */
interface Session {
  prompter: Prompter;
  models: ModelOptions;
  answers: ConfigAnswers;
}

/** The parts asked in order, and offered again under "Change a part" before saving. */
const PARTS: ReadonlyArray<{ name: string; ask: (session: Session) => Promise<void> }> = [
  { name: "workspace folder", ask: askWorkspace },
  { name: "default agent", ask: askDefaultAgent },
  { name: "role agents", ask: askRoleAgents },
  { name: "gates", ask: askGates },
];

/** The agent a question starts from: the current one. */
interface CurrentAgent {
  agent: AgentRef;
  effort?: string;
}

/** A model typed by hand instead of picked from the list. */
const OTHER_MODEL = Symbol("other model");

/** No --effort flag: the CLI decides. */
const CLI_DEFAULT_EFFORT = Symbol("the CLI's default effort");

const USE_DEFAULT = "default";

const OWN_AGENT = "own";

/** Runs the walk-through. A cancel is an outcome, not an error: nothing was written. */
export async function configure(
  prompter: Prompter = inquirerPrompter(),
): Promise<ConfigureOutcome> {
  console.log(dim("Esc or Ctrl+C quits without saving.\n"));

  try {
    return await walkThrough(prompter);
  } catch (error) {
    if (!(error instanceof ConfigureCancelled)) throw error;

    console.log(dim("\nCancelled: nothing saved."));

    return "cancelled";
  }
}

async function walkThrough(prompter: Prompter): Promise<ConfigureOutcome> {
  const session: Session = {
    prompter,
    models: new ModelOptions(),
    answers: answersFrom(loadPipelineConfig()),
  };

  for (const part of PARTS) await part.ask(session);

  return finish(session);
}

/** Save, quit, or change a part and look at the summary again. */
async function finish(session: Session): Promise<ConfigureOutcome> {
  const file = userConfigFile();

  for (;;) {
    console.log(`\n${summary(session.answers).join("\n")}\n`);

    const next = await session.prompter.select("What now?", [
      { name: `Save to ${file}`, value: "save" },
      { name: "Change a part", value: "change" },
      { name: "Quit without saving", value: "quit" },
    ]);

    if (next === "save") return save(session.answers, file);
    if (next === "quit") return discard();

    await changeAPart(session);
  }
}

async function changeAPart(session: Session): Promise<void> {
  const part = await session.prompter.select(
    "Change which part?",
    PARTS.map((candidate) => ({ name: candidate.name, value: candidate })),
  );

  await part.ask(session);
}

function save(answers: ConfigAnswers, file: string): ConfigureOutcome {
  saveUserConfig(answers, file);
  resetPipelineConfigCache();
  console.log(`${green("✔")} saved ${file}`);

  return "saved";
}

function discard(): ConfigureOutcome {
  console.log(dim("Nothing saved."));

  return "discarded";
}

/** The current settings as answers, so every question starts from them. */
function answersFrom(config: PipelineConfig): ConfigAnswers {
  const roles: ConfigAnswers["roles"] = {};

  for (const role of ROLE_IDS) {
    const own = config.roles[role]?.agent;

    roles[role] = own ? { agent: agentText(own), effort: config.roles[role]?.effort } : {};
  }

  return {
    workspace: config.workspace,
    defaults: { agent: agentText(config.defaults.agent), effort: config.defaults.effort },
    roles,
    gates: { ...config.gates },
  };
}

function agentText(agent: AgentRef): string {
  return `${agent.provider}/${agent.model}`;
}

/** An answer back as the agent a question starts from. */
function currentAgent(answer: Partial<AgentAnswer> | undefined): CurrentAgent | undefined {
  const agent = answer?.agent ? parseAgentRef(answer.agent) : undefined;

  return agent ? { agent, effort: answer?.effort } : undefined;
}

async function askWorkspace(session: Session): Promise<void> {
  session.answers.workspace = await session.prompter.input(
    "Workspace folder (one product repo per idea)",
    session.answers.workspace,
  );
}

async function askDefaultAgent(session: Session): Promise<void> {
  const current = currentAgent(session.answers.defaults);

  session.answers.defaults = await askAgent(session, "Default agent", current);
}

// --- Agents -------------------------------------------------------------------

/** The model options of each provider, read once per walk-through. */
class ModelOptions {
  private readonly listings = new Map<ProviderId, Promise<ModelOption[]>>();

  of(provider: ProviderId): Promise<ModelOption[]> {
    const adapter = listAdapters().find((candidate) => candidate.id === provider);

    if (!adapter) throw new BatonixError("Fatal", `provider "${provider}" is not connected`);

    const known = this.listings.get(provider) ?? adapter.modelOptions();

    this.listings.set(provider, known);

    return known;
  }
}

/** Provider → model → effort. A provider whose models cannot be read is reported and asked again. */
async function askAgent(
  session: Session,
  title: string,
  current?: CurrentAgent,
): Promise<AgentAnswer> {
  const { prompter, models } = session;
  const provider = await prompter.select(
    `${title}: provider`,
    listAdapters().map((adapter) => ({ name: adapter.id, value: adapter.id })),
    current?.agent.provider,
  );
  const options = await readOptions(models, provider);

  if (!options) return askAgent(session, title, current);

  const sameProvider = current?.agent.provider === provider ? current : undefined;

  return askModel(prompter, title, provider, options, sameProvider);
}

async function readOptions(
  models: ModelOptions,
  provider: ProviderId,
): Promise<ModelOption[] | undefined> {
  try {
    return await models.of(provider);
  } catch (error) {
    console.log(`${yellow("!")} ${provider}: ${failureText(error)}`);

    return undefined;
  }
}

function failureText(error: unknown): string {
  if (error instanceof BatonixError && error.hint) return `${error.message}: ${error.hint}`;

  return error instanceof Error ? error.message : String(error);
}

async function askModel(
  prompter: Prompter,
  title: string,
  provider: ProviderId,
  options: ModelOption[],
  current?: CurrentAgent,
): Promise<AgentAnswer> {
  const option = await prompter.select<ModelOption | typeof OTHER_MODEL>(
    `${title}: ${provider} model`,
    [
      ...options.map((candidate) => ({ name: candidate.label, value: candidate })),
      { name: "other: type a model id", value: OTHER_MODEL },
    ],
    current ? currentOption(options, current.agent.model) : undefined,
  );

  if (option === OTHER_MODEL) return askTypedModel(prompter, title, provider, options, current);

  const effort = await askEffort(prompter, title, option, currentEffort(option, current));
  const choice = option.choose(effort);

  return { agent: `${provider}/${choice.model}`, effort: choice.effort };
}

/** A model the list does not show, such as a full Claude model id. */
async function askTypedModel(
  prompter: Prompter,
  title: string,
  provider: ProviderId,
  options: ModelOption[],
  current?: CurrentAgent,
): Promise<AgentAnswer> {
  const model = (
    await prompter.input(`${title}: ${provider} model id`, current?.agent.model)
  ).trim();
  const efforts = [...new Set(options.filter((o) => !o.effortRequired).flatMap((o) => o.efforts))];
  const typed: ModelOption = {
    label: model,
    efforts,
    effortRequired: false,
    choose: (effort) => ({ model, effort }),
  };
  const effort = await askEffort(prompter, title, typed, current?.effort);

  return { agent: `${provider}/${model}`, effort };
}

async function askEffort(
  prompter: Prompter,
  title: string,
  option: ModelOption,
  current?: string,
): Promise<string | undefined> {
  if (option.efforts.length === 0) return undefined;

  const choices: Array<Choice<string | typeof CLI_DEFAULT_EFFORT>> = option.efforts.map(
    (effort) => ({ name: effort, value: effort }),
  );

  if (!option.effortRequired)
    choices.push({ name: "the CLI's default", value: CLI_DEFAULT_EFFORT });

  const effort = await prompter.select(
    `${title}: ${option.label} effort`,
    choices,
    current ?? (option.effortRequired ? undefined : CLI_DEFAULT_EFFORT),
  );

  return effort === CLI_DEFAULT_EFFORT ? undefined : effort;
}

/** The option that runs `model`, with or without an effort. */
function currentOption(options: ModelOption[], model: string): ModelOption | undefined {
  return options.find((option) =>
    [undefined, ...option.efforts].some((effort) => option.choose(effort).model === model),
  );
}

/** The current effort, or the one an id like "gemini-4-neon-high" carries. */
function currentEffort(option: ModelOption, current?: CurrentAgent): string | undefined {
  if (!current) return undefined;
  // Only an id that carries its effort tells one; "sonnet" runs with any effort.
  if (current.effort || !option.effortRequired) return current.effort;

  return option.efforts.find((effort) => option.choose(effort).model === current.agent.model);
}

// --- Roles --------------------------------------------------------------------

/** Each role takes the default agent or gets its own; `{}` = the default. */
async function askRoleAgents(session: Session): Promise<void> {
  for (const role of ROLE_IDS) {
    session.answers.roles[role] = await askRoleAgent(session, role);
  }
}

async function askRoleAgent(session: Session, role: RoleId): Promise<Partial<AgentAnswer>> {
  const own = currentAgent(session.answers.roles[role]);
  const which = await session.prompter.select(
    `${bold(role)}: which agent`,
    [
      { name: `the default (${describeAnswer(session.answers.defaults)})`, value: USE_DEFAULT },
      { name: own ? `its own (now ${describeCurrent(own)})` : "its own", value: OWN_AGENT },
    ],
    own ? OWN_AGENT : USE_DEFAULT,
  );

  if (which === USE_DEFAULT) return {};

  return askAgent(session, role, own ?? currentAgent(session.answers.defaults));
}

function describeCurrent(current: CurrentAgent): string {
  return describeAgent({ ...current.agent, effort: current.effort });
}

// --- Gates and summary --------------------------------------------------------

async function askGates(session: Session): Promise<void> {
  const gates = session.answers.gates;
  const names = Object.keys(gates);
  const stopAt = await session.prompter.checkbox(
    "Gates where the pipeline waits for your approval (unchecked = auto-approve)",
    names.map((name) => ({ name, value: name, checked: gates[name] ?? true })),
  );

  session.answers.gates = Object.fromEntries(names.map((name) => [name, stopAt.includes(name)]));
}

function summary(answers: ConfigAnswers): string[] {
  const roles = ROLE_IDS.map((role) => {
    const own = answers.roles[role];
    const agent = own?.agent
      ? describeAnswer({ agent: own.agent, effort: own.effort })
      : dim("default");

    return `  ${role.padEnd(18)} ${agent}`;
  });
  const gates = Object.entries(answers.gates).map(
    ([gate, on]) => `  ${gate.padEnd(18)} ${on ? "wait for approval" : dim("auto-approve")}`,
  );

  return [
    `${bold("workspace")}  ${answers.workspace}`,
    `${bold("default")}    ${describeAnswer(answers.defaults)}`,
    bold("roles"),
    ...roles,
    bold("gates"),
    ...gates,
  ];
}

function describeAnswer(answer: AgentAnswer): string {
  const [provider = "", ...model] = answer.agent.split("/");

  return describeAgent({ provider, model: model.join("/"), effort: answer.effort });
}

// --- Terminal -----------------------------------------------------------------

/** The real terminal prompts; leaving one any way the terminal allows is a `ConfigureCancelled`. */
export function inquirerPrompter(): Prompter {
  return {
    select: (message, choices, defaultValue) =>
      ask((context) => select({ message, choices, default: defaultValue, pageSize: 15 }, context)),
    input: (message, defaultValue) =>
      ask((context) => input({ message, default: defaultValue }, context)),
    checkbox: (message, choices) => ask((context) => checkbox({ message, choices }, context)),
    confirm: (message, defaultValue) =>
      ask((context) => confirm({ message, default: defaultValue }, context)),
  };
}

/**
 * Runs one inquirer prompt. Ctrl+C and Ctrl+D (a closed input) end it with
 * `ExitPromptError`; Esc aborts it through its signal (`AbortPromptError`).
 */
async function ask<T>(prompt: (context: { signal: AbortSignal }) => Promise<T>): Promise<T> {
  const escPressed = new AbortController();
  const onKey = (_text: string, key?: { name?: string }) => {
    if (key?.name === "escape") escPressed.abort();
  };

  emitKeypressEvents(process.stdin);
  process.stdin.on("keypress", onKey);

  try {
    return await prompt({ signal: escPressed.signal });
  } catch (error) {
    throw isPromptExit(error) ? new ConfigureCancelled() : error;
  } finally {
    process.stdin.off("keypress", onKey);
  }
}

function isPromptExit(error: unknown): boolean {
  return error instanceof Error && ["ExitPromptError", "AbortPromptError"].includes(error.name);
}
