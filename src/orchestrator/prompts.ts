import type { RoleSpec } from "./roles.ts";

/**
 * Layer 4: the concrete instruction for one run of a role. Layers 1–3 (AGENTS.md,
 * role file, template) are delivered separately.
 */
export function taskPrompt(
  role: RoleSpec,
  opts: { feedback?: string; problems?: string[] },
): string {
  const lines = [
    `You are performing the "${role.title}" stage of an automated software factory.`,
    "The working directory is the product repo root. Shared project rules are in AGENTS.md.",
    "",
  ];

  if (role.inputs.length) {
    lines.push("First read the input documents:", ...role.inputs.map((i) => `- ${i}`), "");
  }

  if (role.outputs.length) {
    lines.push("Your output is these files:", ...role.outputs.map((o) => `- ${o}`));

    if (role.template) {
      lines.push(
        `Follow the template .factory/templates/${role.template} strictly:`,
        'keep every "## …" heading verbatim and fill in every section.',
      );
    }

    lines.push("");
  }

  if (opts.feedback) {
    lines.push(
      "IMPORTANT: the customer sent the previous version back for rework. Their comment:",
      `> ${opts.feedback.replaceAll("\n", "\n> ")}`,
      "Read the current version of the document and revise it according to the comment.",
      "",
    );
  }

  if (opts.problems?.length) {
    lines.push(
      "The previous attempt failed automatic validation:",
      ...opts.problems.map((p) => `- ${p}`),
      "",
    );
  }

  lines.push(
    "Work autonomously: there is no one to ask. Record anything unclear in the document (open questions section).",
    "At the end reply briefly (up to 5 lines): what was done and which files were created.",
  );

  return lines.join("\n");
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
