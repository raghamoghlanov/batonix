import type { RoleSpec } from "./roles.ts";

/**
 * Layer 4: the concrete instruction for one run of a role. Layers 1–3 (AGENTS.md,
 * role file, template) are delivered separately.
 */
export function taskPrompt(
  role: RoleSpec,
  opts: { feedback?: string; problems?: string[] },
): string {
  return [
    `You are performing the "${role.title}" stage of an automated software factory.`,
    "The working directory is the product repo root. Shared project rules are in AGENTS.md.",
    "",
    ...inputsSection(role),
    ...outputsSection(role),
    ...feedbackSection(opts.feedback),
    ...problemsSection(opts.problems),
    "Work autonomously: there is no one to ask. Record anything unclear in the document (open questions section).",
    "At the end reply briefly (up to 5 lines): what was done and which files were created.",
  ].join("\n");
}

function inputsSection(role: RoleSpec): string[] {
  if (!role.inputs.length) return [];

  return ["First read the input documents:", ...role.inputs.map((input) => `- ${input}`), ""];
}

function outputsSection(role: RoleSpec): string[] {
  if (!role.outputs.length) return [];

  return ["Your output is:", ...role.outputs.map(describeOutput), ...templateLines(role), ""];
}

/** A path ending in "/" is a folder the role fills with one file per item. */
function describeOutput(output: string): string {
  if (output.endsWith("/")) return `- the folder ${output}: one file per item`;

  return `- ${output}`;
}

function templateLines(role: RoleSpec): string[] {
  if (!role.template) return [];

  return [
    `Follow the template .factory/templates/${role.template} strictly in every file you write:`,
    'keep every "## …" heading verbatim and fill in every section.',
  ];
}

function feedbackSection(feedback: string | undefined): string[] {
  if (!feedback) return [];

  return [
    "IMPORTANT: the customer sent the previous version back for rework. Their comment:",
    `> ${feedback.replaceAll("\n", "\n> ")}`,
    "Read the current version of your output and revise it according to the comment.",
    "",
  ];
}

function problemsSection(problems: string[] | undefined): string[] {
  if (!problems?.length) return [];

  return [
    "The previous attempt failed automatic validation:",
    ...problems.map((problem) => `- ${problem}`),
    "",
  ];
}

export function interruptedPrompt(): string {
  return [
    "Your work was interrupted (a crash or an orchestrator restart).",
    "Check what is already done in the files and finish the task.",
    "At the end reply briefly: what was done and which files were created.",
  ].join("\n");
}

export function qualityPrompt(problems: string[]): string {
  return [
    "Automatic validation of the result failed:",
    ...problems.map((p) => `- ${p}`),
    "Fix the document so that all problems are gone. Do not change anything else unless necessary.",
  ].join("\n");
}
