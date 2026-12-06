/**
 * What one stage run is about: the files to read, what to produce, the template
 * to follow and any notes specific to this run (a task's branch, protected
 * test files…). Document stages take it from the role file; task stages build
 * it per task.
 */
export interface StageBrief {
  inputs: string[];
  outputs: string[];
  /** Absolute path, so it works from a worktree too. */
  templatePath?: string;
  notes: string[];
}

/**
 * Layer 4: the concrete instruction for one run of a role. Layers 1–3 (AGENTS.md,
 * role file, template) are delivered separately.
 */
export function taskPrompt(
  title: string,
  brief: StageBrief,
  opts: { feedback?: string; problems?: string[]; pipelineBrief?: string },
): string {
  return [
    `You are performing the "${title}" stage of an automated software factory.`,
    "The working directory is the repo root. Shared project rules are in AGENTS.md.",
    "",
    ...inputsSection(brief),
    ...outputsSection(brief),
    ...notesSection(brief),
    ...pipelineBriefSection(opts.pipelineBrief),
    ...feedbackSection(opts.feedback),
    ...problemsSection(opts.problems),
    "Work autonomously: there is no one to ask. Write down anything unclear in your output.",
    "At the end reply briefly (up to 5 lines): what was done and which files were changed.",
  ].join("\n");
}

function inputsSection(brief: StageBrief): string[] {
  if (!brief.inputs.length) return [];

  return ["First read the input documents:", ...brief.inputs.map((input) => `- ${input}`), ""];
}

function outputsSection(brief: StageBrief): string[] {
  if (!brief.outputs.length) return [];

  return ["Your output is:", ...brief.outputs.map(describeOutput), ...templateLines(brief), ""];
}

function notesSection(brief: StageBrief): string[] {
  if (!brief.notes.length) return [];

  return [...brief.notes, ""];
}

/** The pipeline's own note for every stage (pipelines/*.yaml `brief`). */
function pipelineBriefSection(pipelineBrief: string | undefined): string[] {
  if (!pipelineBrief?.trim()) return [];

  return ["Rules of this pipeline run:", pipelineBrief.trim(), ""];
}

/** A path ending in "/" is a folder the role fills with one file per item. */
function describeOutput(output: string): string {
  if (output.endsWith("/")) return `- the folder ${output}: one file per item`;

  return `- ${output}`;
}

function templateLines(brief: StageBrief): string[] {
  if (!brief.templatePath) return [];

  return [
    `Follow the template ${brief.templatePath} strictly in every file you write:`,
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
    "Fix your work so that all problems are gone. Do not change anything else unless necessary.",
  ].join("\n");
}

/** For a finished session whose result came back: from a gate or from the reviewer. */
export function revisionPrompt(feedback: string): string {
  return [
    "Your previous result was sent back for rework. The comment:",
    `> ${feedback.replaceAll("\n", "\n> ")}`,
    "Revise your work according to the comment. Do not change anything else unless necessary.",
    "At the end reply briefly: what was changed.",
  ].join("\n");
}
