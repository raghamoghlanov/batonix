import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { DEFAULT_PIPELINE } from "@batonix/assets";
import { parse as parseYamlString } from "yaml";
import { z } from "zod";
import { PROVIDER_IDS, type ProviderId } from "./agent.ts";
import { BatonixError } from "./errors.ts";
import { ROLE_IDS, type RoleId } from "./role-ids.ts";
import {
  mergeSettings,
  readBundledSettings,
  readUserConfig,
  userConfigFile,
} from "./user-config.ts";

/** Which agent CLI runs a role, and on which of its models. */
export interface AgentRef {
  provider: ProviderId;
  model: string;
}

/**
 * "antigravity/gemini-4-neon-high": provider and model in one value, so a
 * pipeline can never change one and keep the other from somewhere else.
 */
const AgentRefText = z.string().transform((text, ctx): AgentRef => {
  const agent = parseAgentRef(text);

  if (agent) return agent;

  ctx.addIssue({
    code: "custom",
    message: `"${text}" is not "<provider>/<model>"; providers: ${PROVIDER_IDS.join(", ")}`,
  });

  return z.NEVER;
});

/** Strict: a key the schema does not know (such as an old `model:`) is an error, not ignored. */
const RoleOverride = z.strictObject({
  agent: AgentRefText.optional(),
  /** Reasoning effort ("high"); the provider decides which values exist. */
  effort: z.string().min(1).optional(),
  max_attempts: z.number().int().positive().optional(),
  timeout_minutes: z.number().positive().optional(),
});

const PipelineConfig = z.object({
  workspace: z.string().default("~/batonix-workspace"),
  defaults: z.strictObject({
    /** The agent of every role that `roles` does not give its own. */
    agent: AgentRefText,
    /** The effort of every role that takes the default agent; unset = the CLI's own default. */
    effort: z.string().min(1).optional(),
    max_attempts: z.number().int().positive().default(3),
    timeout_minutes: z.number().positive().default(30),
    transient_retries: z.number().int().nonnegative().default(3),
    review_rounds: z.number().int().positive().default(3),
    command_timeout_minutes: z.number().positive().default(10),
    /** The Tech Lead may write at most this many tasks; unset = no limit. */
    max_tasks: z.number().int().positive().optional(),
  }),
  roles: z.partialRecord(z.enum(ROLE_IDS), RoleOverride).default({}),
  gates: z.record(z.string(), z.boolean()).default({}),
  /** A note added to the prompt of every stage, e.g. "keep it minimal" for a smoke run. */
  brief: z.string().optional(),
  /** Limit window → the share used (0..1) after which no new stage starts until it resets. */
  budget: z
    .record(z.string(), z.number().min(0).max(1))
    .superRefine(rejectRenamedWindows)
    .default({ claude_five_hour: 0.9, claude_seven_day: 0.8 }),
});

export type PipelineConfig = z.infer<typeof PipelineConfig>;

/** Old budget keys: they still parse as window names, but no window has them any more. */
const RENAMED_WINDOWS: Record<string, string> = {
  five_hour: "claude_five_hour",
  seven_day: "claude_seven_day",
};

function rejectRenamedWindows(budget: Record<string, number>, ctx: z.RefinementCtx): void {
  for (const window of Object.keys(budget)) {
    const renamed = RENAMED_WINDOWS[window];

    if (renamed) ctx.addIssue({ code: "custom", path: [window], message: `renamed to ${renamed}` });
  }
}
export type RoleOverride = z.infer<typeof RoleOverride>;

let cached: PipelineConfig | undefined;

/**
 * $BATONIX_PIPELINE alone when set (tests, fake and smoke runs); else the
 * bundled default.yaml with the user's ~/.batonix/config.yaml laid over it.
 */
export function loadPipelineConfig(): PipelineConfig {
  cached ??= readPipelineConfig();

  return cached;
}

/** The next `loadPipelineConfig` reads the files again, e.g. after `batonix configure`. */
export function resetPipelineConfigCache(): void {
  cached = undefined;
}

/** The files the settings come from, in the order they are laid over each other. */
export function settingsFiles(): string[] {
  const pipeline = process.env.BATONIX_PIPELINE;

  if (pipeline) return [pipeline];

  const user = userConfigFile();

  return existsSync(user) ? [DEFAULT_PIPELINE, user] : [DEFAULT_PIPELINE];
}

function readPipelineConfig(): PipelineConfig {
  const pipeline = process.env.BATONIX_PIPELINE;

  if (pipeline) return parsePipelineConfig(readFileSync(pipeline, "utf8"), pipeline);

  const user = readUserConfig();

  if (!user) return parseSettings(readBundledSettings(), DEFAULT_PIPELINE);

  return parseSettings(mergeSettings(readBundledSettings(), user), userConfigFile());
}

/** The text of a pipeline yaml → settings with defaults filled in; throws Fatal on invalid settings. */
export function parsePipelineConfig(yamlText: string, file = "pipeline yaml"): PipelineConfig {
  return parseSettings(parseYamlString(yamlText) ?? {}, file);
}

function parseSettings(settings: unknown, file: string): PipelineConfig {
  const parsed = PipelineConfig.safeParse(settings);

  if (!parsed.success) {
    throw new BatonixError("Fatal", `invalid ${file}:\n${z.prettifyError(parsed.error)}`);
  }

  return parsed.data;
}

/** "claude/opus" → { provider: "claude", model: "opus" }; the model may contain "/" itself. */
export function parseAgentRef(text: string): AgentRef | undefined {
  const slash = text.indexOf("/");
  const provider = text.slice(0, slash);
  const model = text.slice(slash + 1).trim();

  if (slash < 0 || !model || !isProviderId(provider)) return undefined;

  return { provider, model };
}

function isProviderId(value: string): value is ProviderId {
  return (PROVIDER_IDS as readonly string[]).includes(value);
}

/** The agent of a role: its own from `roles`, else the pipeline's default. */
export function roleAgent(config: PipelineConfig, role: RoleId): AgentRef {
  return config.roles[role]?.agent ?? config.defaults.agent;
}

/**
 * The effort of a role: its own, else the default one, but only while the role
 * keeps the default agent: an effort chosen for one model says nothing about another.
 */
export function roleEffort(config: PipelineConfig, role: RoleId): string | undefined {
  const override = config.roles[role];

  if (override?.effort) return override.effort;
  if (override?.agent) return undefined;

  return config.defaults.effort;
}

export function workspaceDir(override?: string): string {
  const raw = override ?? process.env.BATONIX_WORKSPACE ?? loadPipelineConfig().workspace;
  return resolve(raw.replace(/^~(?=$|\/)/, homedir()));
}

export function gateEnabled(gate: string): boolean {
  return loadPipelineConfig().gates[gate] ?? true;
}
