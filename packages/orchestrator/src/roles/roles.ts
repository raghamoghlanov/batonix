import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROLES_DIR } from "@batonix/assets";
import type { ProviderId } from "@batonix/core/agent";
import {
  loadPipelineConfig,
  type PipelineConfig,
  roleAgent,
  roleEffort,
} from "@batonix/core/config";
import { BatonixError } from "@batonix/core/errors";
import { ROLE_IDS, type RoleId } from "@batonix/core/role-ids";
import { parse as parseYamlString } from "yaml";
import { z } from "zod";
import { splitFrontmatter } from "../artifacts/frontmatter.ts";

/**
 * A role is a markdown file in roles/: YAML frontmatter for the orchestrator,
 * the body is the instruction the agent receives as its system prompt. The file
 * says what the role does; which agent runs it (provider and model) is only in
 * the pipeline yaml, which may also change its limits. Strict, so a leftover
 * `provider:` or `model:` is an error instead of a value nobody reads.
 */
const RoleFrontmatter = z.strictObject({
  id: z.enum(ROLE_IDS),
  title: z.string(),
  allowed_tools: z.array(z.string()).default([]),
  inputs: z.array(z.string()).default([]),
  outputs: z.array(z.string()).default([]),
  template: z.string().optional(),
  max_attempts: z.number().int().positive().optional(),
  timeout_minutes: z.number().positive().optional(),
});

type RoleFrontmatter = z.infer<typeof RoleFrontmatter>;

export interface RoleSpec {
  id: RoleId;
  title: string;
  /** From the pipeline: `roles.<id>.agent`, else `defaults.agent`. */
  provider: ProviderId;
  model: string;
  /** From the pipeline: see `roleEffort`; undefined = the CLI's default. */
  effort?: string;
  allowedTools: string[];
  inputs: string[];
  outputs: string[];
  template?: string;
  maxAttempts: number;
  timeoutMs: number;
  instructions: string;
}

export function loadRole(id: RoleId, config = loadPipelineConfig()): RoleSpec {
  const file = join(ROLES_DIR, `${id}.md`);
  const { frontmatter, body } = requireFrontmatter(file, readRoleFile(file));
  const fm = parseFrontmatter(file, frontmatter);

  if (fm.id !== id) {
    throw new BatonixError("Fatal", `${file} declares id "${fm.id}", expected "${id}"`);
  }

  return withPipelineSettings(fm, body, config);
}

function readRoleFile(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    throw new BatonixError("Fatal", `role file not found: ${file}`);
  }
}

function requireFrontmatter(file: string, raw: string): { frontmatter: string; body: string } {
  const parts = splitFrontmatter(raw);

  if (!parts) throw new BatonixError("Fatal", `${file} has no YAML frontmatter`);

  return parts;
}

function parseFrontmatter(file: string, yaml: string): RoleFrontmatter {
  const parsed = RoleFrontmatter.safeParse(parseYamlString(yaml));

  if (!parsed.success) {
    throw new BatonixError("Fatal", `invalid frontmatter in ${file}: ${parsed.error.message}`);
  }

  return parsed.data;
}

/** The pipeline picks the agent and may override the limits. */
function withPipelineSettings(
  fm: RoleFrontmatter,
  instructions: string,
  config: PipelineConfig,
): RoleSpec {
  const agent = roleAgent(config, fm.id);
  const override = config.roles[fm.id] ?? {};
  const timeoutMinutes =
    override.timeout_minutes ?? fm.timeout_minutes ?? config.defaults.timeout_minutes;

  return {
    id: fm.id,
    title: fm.title,
    provider: agent.provider,
    model: agent.model,
    effort: roleEffort(config, fm.id),
    allowedTools: fm.allowed_tools,
    inputs: fm.inputs,
    outputs: fm.outputs,
    template: fm.template,
    maxAttempts: override.max_attempts ?? fm.max_attempts ?? config.defaults.max_attempts,
    timeoutMs: timeoutMinutes * 60_000,
    instructions,
  };
}
