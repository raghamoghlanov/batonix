import { bold, dim, green, red } from "@batonix/core/progress";
import {
  type Project,
  projectFolders,
  removeProject,
  resolveProject,
} from "@batonix/workspace/project";
import { inquirerPrompter, PromptCancelled, type Prompter } from "./prompts.ts";

/**
 * `batonix remove <project>`: deletes a project for good, the product repo
 * with its git history and .batonix/ state, and its task worktrees. Shows what
 * goes, then asks for the project's name typed back; `--yes` skips the question.
 */

/** How the command ended. */
export type RemoveOutcome = "removed" | "kept" | "cancelled";

export async function removeCommand(
  arg: string,
  opts: { yes?: boolean },
  prompter: Prompter = inquirerPrompter(),
): Promise<RemoveOutcome> {
  const project = resolveProject(arg);

  showWhatGoes(project);

  const confirmed = opts.yes ? "yes" : await askToConfirm(project, prompter);

  if (confirmed !== "yes") return confirmed;

  for (const dir of removeProject(project)) console.log(`${green("✔")} deleted ${dir}`);

  return "removed";
}

function showWhatGoes(project: Project): void {
  console.log(`${bold(project.slug)}: these folders will be deleted, with no undo:`);

  for (const dir of projectFolders(project)) console.log(`  ${red("✘")} ${dir}`);

  console.log(
    dim("  (the product code, its git history, the pipeline state and the agent logs)\n"),
  );
}

/** The name typed back, so a slip of the Enter key deletes nothing. */
async function askToConfirm(project: Project, prompter: Prompter): Promise<"yes" | RemoveOutcome> {
  try {
    const typed = await prompter.input(`Type ${bold(project.slug)} to delete it`);

    if (typed.trim() === project.slug) return "yes";

    console.log(dim("The name does not match: nothing deleted."));

    return "kept";
  } catch (error) {
    if (!(error instanceof PromptCancelled)) throw error;

    console.log(dim("\nCancelled: nothing deleted."));

    return "cancelled";
  }
}
