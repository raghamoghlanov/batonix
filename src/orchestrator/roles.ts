import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYamlString } from "yaml";
import { z } from "zod";
import type { ProviderId } from "../adapters/types.ts";
import { FACTORY_ROOT, loadPipelineConfig } from "../config.ts";
import { FactoryError } from "./errors.ts";
import { ROLE_IDS, type RoleId } from "./role-ids.ts";

/**
 * A role is a markdown file in roles/: YAML frontmatter for the orchestrator,
 * the body is the instruction the agent receives as its system prompt.
 * pipelines/default.yaml may override provider/model/limits per role.
 */
const RoleFrontmatter = z.object({
  id: z.enum(ROLE_IDS),
  title: z.string(),
  provider: z.enum(["claude", "codex", "gemini"]),
  model: z.string().optional(),
  allowed_tools: z.array(z.string()).default([]),
  inputs: z.array(z.string()).default([]),
  outputs: z.array(z.string()).default([]),
  template: z.string().optional(),
  max_attempts: z.number().int().positive().optional(),
  timeout_minutes: z.number().positive().optional(),
});

export interface RoleSpec {
  id: RoleId;
  title: string;
  provider: ProviderId;
  model?: string;
  allowedTools: string[];
  inputs: string[];
  outputs: string[];
  template?: string;
  maxAttempts: number;
  timeoutMs: number;
  instructions: string;
}

export function loadRole(id: RoleId): RoleSpec {
  const file = join(FACTORY_ROOT, "roles", `${id}.md`);
  let raw: string;

  try {
    raw = readFileSync(file, "utf8");
  } catch {
    throw new FactoryError("Fatal", `role file not found: ${file}`);
  }

  const match = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);

  if (!match) throw new FactoryError("Fatal", `${file} has no YAML frontmatter`);

  const parsed = RoleFrontmatter.safeParse(parseYamlString(match[1] ?? ""));

  if (!parsed.success) {
    throw new FactoryError("Fatal", `invalid frontmatter in ${file}: ${parsed.error.message}`);
  }

  const fm = parsed.data;

  if (fm.id !== id) {
    throw new FactoryError("Fatal", `${file} declares id "${fm.id}", expected "${id}"`);
  }

  const config = loadPipelineConfig();
  const override = config.roles[id] ?? {};

  return {
    id: fm.id,
    title: fm.title,
    provider: override.provider ?? fm.provider,
    model: override.model ?? fm.model,
    allowedTools: fm.allowed_tools,
    inputs: fm.inputs,
    outputs: fm.outputs,
    template: fm.template,
    maxAttempts: override.max_attempts ?? fm.max_attempts ?? config.defaults.max_attempts,
    timeoutMs:
      (override.timeout_minutes ?? fm.timeout_minutes ?? config.defaults.timeout_minutes) * 60_000,
    instructions: (match[2] ?? "").trim(),
  };
}
