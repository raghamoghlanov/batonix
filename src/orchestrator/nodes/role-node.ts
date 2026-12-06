import { join } from "node:path";
import { loadPipelineConfig } from "../../config.ts";
import { validateTaskFolder } from "../artifacts/tasks.ts";
import { validateArtifact } from "../artifacts/validate.ts";
import type { NextNode } from "../graph/graph.ts";
import type { FactoryStateT, FactoryUpdate } from "../graph/state.ts";
import type { RoleId } from "../roles/role-ids.ts";
import { runStage, type Stage, stageBase } from "./stage-runner.ts";

/**
 * A document stage (BA, Designer, …, Tech Lead): the agent works in the
 * product repo, reads and writes the files named in its role file, and the
 * result is checked against the role's template.
 */
export function makeRoleNode(roleId: RoleId, nextNodeOnSuccess: NextNode) {
  return (state: FactoryStateT): Promise<FactoryUpdate> =>
    runStage(documentStage(roleId, state, nextNodeOnSuccess));
}

function documentStage(roleId: RoleId, state: FactoryStateT, nextNodeOnSuccess: NextNode): Stage {
  const base = stageBase(roleId, roleId, state);
  const { role, project } = base;
  const templatePath = role.template
    ? join(project.factoryDir, "templates", role.template)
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

/** An output ending in "/" is a folder of task files; anything else is one document. */
function validateOutput(projectDir: string, output: string, templatePath?: string): string[] {
  if (output.endsWith("/")) {
    const maxTasks = loadPipelineConfig().defaults.max_tasks;

    return validateTaskFolder(projectDir, output, templatePath, maxTasks);
  }

  return validateArtifact(projectDir, output, templatePath);
}
