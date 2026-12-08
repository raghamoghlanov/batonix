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
  /** Set when a human reads every reply and answers it (the idea discussion). */
  conversation?: Conversation;
}

/** A stage the human talks to: each run ends with a reply the human answers. */
export interface Conversation {
  /** What the agent's final reply must contain. */
  replyFormat: string;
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
    ...feedbackSection(opts.feedback, brief.conversation),
    ...problemsSection(opts.problems),
    ...closingLines(brief.conversation, [
      "Work autonomously: there is no one to ask. Write down anything unclear in your output.",
      "At the end reply briefly (up to 5 lines): what was done and which files were changed.",
    ]),
  ].join("\n");
}

/** How a run ends: a short report, or in a conversation the reply the human answers. */
function closingLines(conversation: Conversation | undefined, report: string[]): string[] {
  if (!conversation) return report;

  return ["The customer reads your final reply and answers it.", conversation.replyFormat];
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

function feedbackSection(feedback: string | undefined, conversation?: Conversation): string[] {
  if (!feedback) return [];

  if (conversation) {
    return [
      "The customer answered your last reply:",
      quote(feedback),
      "Read the current version of your output and update it according to the answer.",
      "",
    ];
  }

  return [
    "IMPORTANT: the customer sent the previous version back for rework. Their comment:",
    quote(feedback),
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

export function interruptedPrompt(conversation?: Conversation): string {
  return [
    "Your work was interrupted (a crash or an orchestrator restart).",
    "Check what is already done in the files and finish the task.",
    ...closingLines(conversation, [
      "At the end reply briefly: what was done and which files were created.",
    ]),
  ].join("\n");
}

export function qualityPrompt(problems: string[], conversation?: Conversation): string {
  return [
    "Automatic validation of the result failed:",
    ...problems.map((p) => `- ${p}`),
    "Fix your work so that all problems are gone. Do not change anything else unless necessary.",
    ...closingLines(conversation, []),
  ].join("\n");
}

/** For a finished session whose result came back: from a gate or from the reviewer. */
export function revisionPrompt(feedback: string): string {
  return [
    "Your previous result was sent back for rework. The comment:",
    quote(feedback),
    "Revise your work according to the comment. Do not change anything else unless necessary.",
    "At the end reply briefly: what was changed.",
  ].join("\n");
}

/** For a conversation: the human answered the agent's last reply. */
export function discussionPrompt(answer: string, conversation: Conversation): string {
  return [
    "The customer answered your last reply:",
    quote(answer),
    "Update your output according to the answer. Keep everything they did not ask to change.",
    ...closingLines(conversation, []),
  ].join("\n");
}

function quote(text: string): string {
  return `> ${text.replaceAll("\n", "\n> ")}`;
}
