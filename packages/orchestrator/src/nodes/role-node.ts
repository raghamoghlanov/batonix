import { join } from "node:path";
import { loadPipelineConfig } from "@batonix/core/config";
import type { RoleId } from "@batonix/core/role-ids";
import { validateTaskFolder } from "../artifacts/tasks.ts";
import { validateArtifact } from "../artifacts/validate.ts";
import type { NextNode } from "../graph/graph.ts";
import type { BatonixStateT, BatonixUpdate } from "../graph/state.ts";
import { runStage, type Stage, stageBase } from "./stage-runner.ts";

/**
 * A document stage (BA, Designer, …, Tech Lead): the agent works in the
 * product repo, reads and writes the files named in its role file, and the
 * result is checked against the role's template.
 */
export function makeRoleNode(roleId: RoleId, nextNodeOnSuccess: NextNode) {
  return (state: BatonixStateT): Promise<BatonixUpdate> =>
    runStage(documentStage(roleId, state, nextNodeOnSuccess));
}

function documentStage(roleId: RoleId, state: BatonixStateT, nextNodeOnSuccess: NextNode): Stage {
  const base = stageBase(roleId, roleId, state);
  const { role, project } = base;
  const templatePath = role.template
    ? join(project.batonixDir, "templates", role.template)
    : undefined;

  return {
    ...base,
    cwd: project.dir,
    brief: { inputs: role.inputs, outputs: role.outputs, templatePath, notes: [] },
    readableDirs: [],
    validate: () =>
      role.outputs.flatMap((output) => validateOutput(project.dir, output, templatePath)),
    finish: () => ({ next: nextNodeOnSuccess }),
  };
}

/**
 * A document stage the human talks to (the Product Strategist): every run
 * updates the draft and ends with a reply, which the discussion node shows.
 */
export function makeDiscussionRoleNode(roleId: RoleId, discussionNode: NextNode) {
  return (state: BatonixStateT): Promise<BatonixUpdate> => {
    const stage = documentStage(roleId, state, discussionNode);

    return runStage({
      ...stage,
      brief: { ...stage.brief, conversation: { replyFormat: DISCUSSION_REPLY } },
      finish: (_entry, reply) => ({ next: discussionNode, discussionMessage: reply }),
    });
  };
}

const DISCUSSION_REPLY = [
  "Your final reply goes to the customer as it is, so write it for them, in their language:",
  "- what you changed in the draft, in one or two lines;",
  "- 2–4 proposals or alternatives worth considering, each with its trade-off;",
  "- up to 5 numbered questions, the most important first, each with the default you will",
  "  use if they do not answer.",
  "No preamble and no closing remarks.",
].join("\n");

/** An output ending in "/" is a folder of task files; anything else is one document. */
function validateOutput(projectDir: string, output: string, templatePath?: string): string[] {
  if (output.endsWith("/")) {
    const maxTasks = loadPipelineConfig().defaults.max_tasks;

    return validateTaskFolder(projectDir, output, templatePath, maxTasks);
  }

  return validateArtifact(projectDir, output, templatePath);
}
