import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parse as parseYamlString } from "yaml";
import { z } from "zod";
import { ROLE_IDS } from "./orchestrator/roles/role-ids.ts";

/** Root of the Batonix repo (roles/, templates/, pipelines/ live here). */
export const BATONIX_ROOT = resolve(import.meta.dirname, "..");

/** The installed Batonix version, from its package.json. */
export function batonixVersion(): string {
  const pkg: { version?: string } = JSON.parse(
    readFileSync(join(BATONIX_ROOT, "package.json"), "utf8"),
  );

  return pkg.version ?? "unknown";
}

const RoleOverride = z.object({
  provider: z.enum(["claude", "codex", "gemini"]).optional(),
  model: z.string().optional(),
  max_attempts: z.number().int().positive().optional(),
  timeout_minutes: z.number().positive().optional(),
});

const PipelineConfig = z.object({
  workspace: z.string().default("~/batonix-workspace"),
  defaults: z
    .object({
      max_attempts: z.number().int().positive().default(3),
      timeout_minutes: z.number().positive().default(30),
      transient_retries: z.number().int().nonnegative().default(3),
      review_rounds: z.number().int().positive().default(3),
      command_timeout_minutes: z.number().positive().default(10),
      /** The Tech Lead may write at most this many tasks; unset = no limit. */
      max_tasks: z.number().int().positive().optional(),
    })
    .default({
      max_attempts: 3,
      timeout_minutes: 30,
      transient_retries: 3,
      review_rounds: 3,
      command_timeout_minutes: 10,
    }),
  roles: z.partialRecord(z.enum(ROLE_IDS), RoleOverride).default({}),
  gates: z.record(z.string(), z.boolean()).default({}),
  /** A note added to the prompt of every stage, e.g. "keep it minimal" for a smoke run. */
  brief: z.string().optional(),
  /** Limit window → the share used (0..1) after which no new stage starts until it resets. */
  budget: z
    .record(z.string(), z.number().min(0).max(1))
    .default({ five_hour: 0.9, seven_day: 0.8 }),
});

export type PipelineConfig = z.infer<typeof PipelineConfig>;
export type RoleOverride = z.infer<typeof RoleOverride>;

let cached: PipelineConfig | undefined;

export function loadPipelineConfig(): PipelineConfig {
  if (cached) return cached;

  const file = process.env.BATONIX_PIPELINE ?? join(BATONIX_ROOT, "pipelines", "default.yaml");
  cached = parsePipelineConfig(readFileSync(file, "utf8"));

  return cached;
}

/** The text of a pipeline yaml → settings with defaults filled in; throws on invalid settings. */
export function parsePipelineConfig(yamlText: string): PipelineConfig {
  return PipelineConfig.parse(parseYamlString(yamlText) ?? {});
}

export function workspaceDir(override?: string): string {
  const raw = override ?? process.env.BATONIX_WORKSPACE ?? loadPipelineConfig().workspace;
  return resolve(raw.replace(/^~(?=$|\/)/, homedir()));
}

export function gateEnabled(gate: string): boolean {
  return loadPipelineConfig().gates[gate] ?? true;
}
