import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { childEnv } from "@batonix/core/child-env";
import { loadPipelineConfig } from "@batonix/core/config";
import { parse as parseYamlString } from "yaml";
import { z } from "zod";

/**
 * The contract between Batonix and a product: batonix.yaml in the product
 * root names the shell commands that install dependencies, run lint and type
 * checks, and run the tests. The setup task (T-001) creates it; the
 * orchestrator runs these commands itself to decide whether a task is done.
 */
export const COMMANDS_FILE = "batonix.yaml";

const ProductCommands = z.object({
  install: z.string().optional(),
  check: z.string(),
  test: z.string(),
});

export type ProductCommands = z.infer<typeof ProductCommands>;

export type CommandName = keyof ProductCommands;

export interface CommandResult {
  ok: boolean;
  /** The last lines of stdout and stderr: enough to show an agent what failed. */
  output: string;
}

const OUTPUT_LINES = 40;

export function readProductCommands(dir: string): {
  commands?: ProductCommands;
  problems: string[];
} {
  const file = join(dir, COMMANDS_FILE);

  if (!existsSync(file)) return { problems: [`${COMMANDS_FILE} is missing in the repo root`] };

  const parsed = ProductCommands.safeParse(parseYaml(readFileSync(file, "utf8")));

  if (!parsed.success) {
    return {
      problems: [`${COMMANDS_FILE} must define "check" and "test" (and may define "install")`],
    };
  }

  return { commands: parsed.data, problems: [] };
}

/** Runs a product command through the shell, without API keys in its environment. */
export function runProductCommand(dir: string, command: string): CommandResult {
  const result = spawnSync("sh", ["-c", command], {
    cwd: dir,
    env: { ...childEnv(), CI: "true" },
    encoding: "utf8",
    timeout: loadPipelineConfig().defaults.command_timeout_minutes * 60_000,
    maxBuffer: 64 * 1024 * 1024,
  });

  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim();

  return { ok: result.status === 0, output: lastLines(output) };
}

/** A failed command as a problem an agent can act on. */
export function commandProblem(name: CommandName, command: string, result: CommandResult): string {
  return `\`${name}\` (${command}) failed:\n${result.output}`;
}

function lastLines(text: string): string {
  return text.split("\n").slice(-OUTPUT_LINES).join("\n");
}

function parseYaml(text: string): unknown {
  try {
    return parseYamlString(text);
  } catch {
    return undefined;
  }
}
